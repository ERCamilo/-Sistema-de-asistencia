import {sameMigrationCopy} from './SchemaMigration.js';
/**
 * MainSyncStore.js — bandeja de pendientes para la nube (asistencia/empleados/
 * puestos/líderes/settings). Copia el patrón ya probado de PettyCashStore.js:
 * cada escritura que debía ir directo a Firestore se encola primero en
 * IndexedDB (store 'mainSyncOutbox', durable), y flush() la vacía hacia la
 * nube — al guardar, al iniciar sesión y al volver la conexión. Si la
 * pestaña se cierra antes de que termine de subir, la entrada sigue en el
 * outbox y se reintenta sola cuando vuelve la conexión (no se pierde).
 *
 * Reutiliza el guardado local de IndexedDB (fuente de verdad) — este store
 * SOLO gestiona qué falta empujar a Firestore, no reemplaza saveState().
 */

import { indexedDBService } from './IndexedDBService.js';
import {sanitizePettyCashForSnapshot} from './SnapshotSanitizer.js';
import {captureRestorePayrollEmployees} from '../features/payroll/PayrollClosureMerge.js';
import {inspectRestorePlan,restoreProgress} from './RestorePlan.js';
import {getLocalOwnerUid} from './LocalDataOwner.js';
import {captureWriterAuth,_isCapturedAuthCurrent} from './WriterAuthContext.js';
import { nextEntryState, entityReviewReason,entityFailureCode } from './SyncErrorClassifier.js';
import { createCrossTabLock } from './CrossTabLock.js';

const OUTBOX = 'mainSyncOutbox';

// Judgment Day #1 (CRÍTICO): flush() se dispara desde guardado normal, 'online'
// y login/retry manual — pueden coincidir en el tiempo. Sin este guard, dos
// flush() concurrentes leen el mismo pending y suben la MISMA entrada dos
// veces; ante un fallo compartido, cada uno hace put() (last-write-wins) sobre
// `attempts` con su propia copia stale y uno de los dos incrementos se pierde,
// debilitando el dead-lettering. Mismo patrón que PettyCashStore ya usa.
let _flushing = false;
const _crossTabLock = createCrossTabLock({ leaseStore: indexedDBService, failClosed:true });
const OUTBOX_LOCK = 'attendance-app-main-sync-outbox';

// JD-F5 (ALTO): flush() lee la lista pending a memoria UNA vez y la itera
// awaiteando la red por entrada. clearAll() incrementa esta generación; el
// bucle la re-chequea entre entradas y corta si cambió — sin esto, una purga
// disparada a mitad de un flush en vuelo (usuario tocó Borrar Local /
// Descargar y Reemplazar) vaciaba el store pero la copia stale en memoria
// seguía subiéndose, re-creando exactamente lo que la purga debía impedir.
let _purgeGeneration = 0;

// A0.5: bump dedicado para cortar flush en vuelo durante adopción (sin purgar).
export function bumpGeneration() { _purgeGeneration++; }
export function _testBumpGeneration() { _purgeGeneration++; }
// Espeja PettyCashStore.MAX_FLUSH_ATTEMPTS: tras este número de intentos
// fallidos, la entrada pasa a 'dead' y deja de bloquear el resto de la cola.
export const MAX_FLUSH_ATTEMPTS = 5;

// Mismo margen que el chequeo de conflicto saliente en PersistenceService
// (_executeSave): si la nube es "más nueva" que el snapshot por menos que
// esto, se considera ruido de reloj/latencia y se sube igual.
const OUTGOING_CONFLICT_GRACE_MS = 10_000;

// Requisitos de esquema para que el doc per-entidad exista en la nube
// (mismos umbrales que FirebaseService.saveFullState). Bajo el umbral, el
// path es "muerto" — nada lee ese doc todavía — y el borrado debe esperar.
const DELETE_SCHEMA_MIN = { employee: 2, position: 3, leader: 3 };

// A review marker is meaningful only if its array still aligns with the
// original retained data. Never expose payload or foreign review details.
function entityReviewSummary(entry){
    let total=0,review=0;
    const reasons={};
    for(const field of ['employees','positions','leaders']){
        const items=Array.isArray(entry[field])?entry[field]:[];
        total+=items.length;
        const marks=entry.entityReview?.[field];
        if(!Array.isArray(marks)||marks.length!==items.length)continue;
        for(const mark of marks){
            const reason=entityReviewReason(mark);
            if(reason){review++;reasons[reason]=(reasons[reason]||0)+1;}
        }
    }
    return {total,review,reasons};
}
// Keep the existing full-snapshot replacement policy for legacy channels,
// but never discard an attempted row or a row explicitly owned by another
// account. Missing owner metadata does not establish account provenance.
function replaceablePending(old,next){
    return !!old&&!old.restoreId&&old.kind===next.kind&&old.status==='pending'&&!old.started&&!old.attempts&&
        (old.ownerUid??null)===(next.ownerUid??null)&&!!old.ownershipUnverified===!!next.ownershipUnverified;
}

function ownerFields(ownerUid){return ownerUid===undefined?{}:{ownerUid:ownerUid||null,ownershipUnverified:!ownerUid};}

function sameDailyScope(a,b){
    if(a==null||b==null)return a==null&&b==null;
    return a.enabled===b.enabled&&a.projectId===b.projectId&&a.defaultProjectId===b.defaultProjectId;
}

/** Lee todas las entradas del outbox (defensivo ante error). */
async function _getAll() {
    try { return (await indexedDBService.getAll(OUTBOX)) || []; }
    catch { return []; }
}

/**
 * Decide qué llamar a la nube para una entrada, según su `kind`, aplicando
 * los gates que NO son errores (watermark del mirror, schemaVersion del
 * delete). Separado de `flush()` para mantener el bucle simple.
 * @returns {(() => Promise)|null} el thunk a ejecutar, o null si hay que
 *   diferir esta entrada (dejarla pending sin tocarla ni contarla como fallo).
 */
function _resolveCloudCall(entry, guards) {
    if(entry.kind==='restoreCash'||entry.kind==='restorePayroll'){
        return async (_progress,_context,fence)=>{
            const writer=entry.kind==='restoreCash'?guards.saveRestoreCash:guards.saveRestorePayroll;
            if(typeof writer!=='function')throw Object.assign(Error('Falta escritor financiero verificado.'),{code:'failed-precondition'});
            if(entry.kind==='restoreCash')await writer(entry.col,entry.record,fence);
            else await writer(entry.closure,fence,entry.paymentEvidenceEmployees);
        };
    }
    if(entry.restoreId&&entry.kind==='daily'&&entry.restoreResolution?.store==='attendance'){
        return (_p,_c,fence)=>{
            if(typeof guards.saveRestoreDaily!=='function')throw Object.assign(Error('Falta escritor exacto de asistencia.'),{code:'failed-precondition'});
            return guards.saveRestoreDaily(entry.dateKey,entry.records,entry.scope,fence,{exact:true});
        };
    }
    if(entry.restoreId&&guards.requireVerifiedOwner){
        if(entry.kind==='daily')return (_p,_c,fence)=>guards.saveRestoreDaily(entry.dateKey,entry.records,entry.scope,fence);
        if(entry.kind==='settings')return (_p,_c,fence)=>guards.saveRestoreSettings(entry.settings,fence,false);
        if(entry.kind==='mirror')return (_p,_c,fence)=>guards.saveRestoreSettings(entry.snapshot.settings,fence,true);
        if(entry.kind==='entities')return (progress,context,fence)=>guards.saveRestoreEntities(entry.employees,entry.positions,entry.leaders,entry.schemaVersion,context,progress,entry.entityReview,fence);
    }
    if (entry.kind === 'mirror') {
        const localTs = entry.snapshot?.settings?.localUpdatedAt || 0;
        // Diferir, NO es un fallo: la nube ya tiene algo más nuevo que este
        // snapshot. No incrementar attempts ni tocar la entrada.
        if (guards.cloudWatermark() > localTs + OUTGOING_CONFLICT_GRACE_MS) return null;
        return (_p,_c,fence) => guards.saveMirrorGuarded?guards.saveMirrorGuarded(entry.snapshot,fence):guards.saveMirror(entry.snapshot);
    }
    if (entry.kind === 'daily') {
        // Sin gate de watermark: es un merge granular por día, no un
        // overwrite wholesale que el watermark tenga que proteger.
        // F1.5: tercer argumento = scope del remitente estampado al encolar.
        return (_p,_c,fence) => guards.saveDailyGuarded?guards.saveDailyGuarded(entry.dateKey,entry.records,entry.scope,fence):guards.saveDaily(entry.dateKey, entry.records, entry.scope);
    }
    if (entry.kind === 'entities') {
        // Sin gate de watermark: cada saveOne per-entidad hace su propio LWW por
        // updatedAt — el gate grueso del espejo no debe frenar estos writes.
        return (progress, context, fence) => guards.saveEntities(entry.employees, entry.positions, entry.leaders, entry.schemaVersion, context, progress, entry.entityReview, fence);
    }
    if (entry.kind === 'settings') {
        // Sin gate de watermark: saveSettings() hace su propio read-compare-write
        // LWW por localUpdatedAt (Fase 2B JD-B1, ver FirebaseService.saveSettings +
        // SettingsWriteGuard.shouldWriteSettings) — igual que 'entities', el gate
        // grueso del espejo no debe frenar este write; la comparación fina ya
        // vive dentro del propio writer.
        return (_p,_c,fence) => guards.saveSettingsGuarded?guards.saveSettingsGuarded(entry.settings,fence):guards.saveSettings(entry.settings);
    }
    if (entry.kind === 'payrollRecoveredClosure') return (_p,_c,fence) => guards.savePayrollRecoveredClosureGuarded?guards.savePayrollRecoveredClosureGuarded(entry.closure,fence):guards.savePayrollRecoveredClosure(entry.closure);
    if (entry.kind === 'payrollClosure') {
        return (_p,_c,fence) => guards.savePayrollClosureGuarded?guards.savePayrollClosureGuarded(entry.closure,fence):guards.savePayrollClosure(entry.closure);
    }
    if (entry.kind === 'payrollClosureBundle') {
        return async (_progress,_context,fence) => {
            const schemaVersion = Number(entry.schemaVersion) || 0;
            if (schemaVersion < 2) {
                throw new TypeError('Unsupported payroll employee schema in sync bundle');
            }
            if (typeof guards.savePayrollEmployees !== 'function') {
                throw new TypeError('Payroll employee sync guard is required');
            }
            if(fence&&!await fence())throw Object.assign(Error('Payroll context changed'),{code:'aborted'});
            if(guards.savePayrollEmployeesGuarded)await guards.savePayrollEmployeesGuarded(entry.employees || [],schemaVersion,fence,entry.closure);
            else await guards.savePayrollEmployees(entry.employees || [], schemaVersion);
            if(fence&&!await fence())throw Object.assign(Error('Payroll context changed'),{code:'aborted'});
            if(guards.savePayrollClosureGuarded)await guards.savePayrollClosureGuarded(entry.closure,fence,entry.employees || []);
            else await guards.savePayrollClosure(entry.closure);
        };
    }
    if (entry.kind === 'delete') {
        const minSchema = DELETE_SCHEMA_MIN[entry.entity];
        // Cuenta legacy: el doc per-entidad no existe todavía. Dejar
        // pendiente hasta que la cuenta migre — no es un fallo.
        if (!minSchema || (entry.schemaVersion || 0) < minSchema) return null;
        // deletedAt (opcional): si viene, el borrado es un tombstone (soft) en
        // vez de un hard-delete — el guard decide según la entidad. Empleados
        // usan tombstone (no resucitan); cargos/líderes siguen con hard-delete.
        return () => guards.deleteEntity(entry.entity, entry.id, entry.deletedAt, entry.mergedIntoId);
    }
    return null; // kind desconocido — no debería pasar; no tocar la entrada
}

/** Máximo de fechas por transacción agrupada (lejos del límite de 500 escrituras de Firestore). */
export const MAX_DAILY_BATCH = 20;

/**
 * Grupo de entradas 'daily' consecutivas desde `start`, con fechas distintas
 * y hasta MAX_DAILY_BATCH. Consecutivas para no alterar el orden respecto de
 * otras entradas de la cola (p.ej. un empleado que debe subir antes que su
 * asistencia). Sin guard de lote ⇒ grupo vacío (camino de a una).
 */
function _dailyBatchAt(pending, start, guards, allowed=()=>true) {
    if (typeof guards.saveDailyBatch !== 'function') return [];
    const group = [];
    const dates = new Set();
    for (let i = start; i < pending.length && group.length < MAX_DAILY_BATCH; i++) {
        const entry = pending[i];
        if (!entry || entry.restoreId || !allowed(entry) || entry.kind !== 'daily' || !entry.dateKey || dates.has(entry.dateKey) || (entry.ownerUid??null)!==(pending[start].ownerUid??null)) break;
        dates.add(entry.dateKey);
        group.push(entry);
    }
    return group;
}

export const MainSyncStore = {

    /**
     * Encola el espejo de estado completo. Coalescing: sólo queda UNA entrada
     * 'mirror' pendiente a la vez (la más reciente reemplaza a la anterior),
     * así la cola no crece sin límite con guardados en ráfaga.
     *
     * `snapshot` debe ser una foto INMUTABLE capturada por el caller (p.ej.
     * `stateManager.getState()`, el estado raw sin proxy) — este módulo no
     * lee `state` directamente.
     */
    // Explicit restore only: never coalesce or infer success from absence.
    async enqueueRestoreBatch(snapshot,scope,ownerUid,localMutation=null){
        if(!ownerUid)throw Object.assign(Error('No se verificó el propietario de la restauración.'),{code:'failed-precondition'});
        const groups=new Map();
        const ts=Date.now(),schemaVersion=snapshot?.settings?.schemaVersion;
        if(!Number.isFinite(schemaVersion)||schemaVersion<3)throw Object.assign(Error('Completa la migración antes de restaurar en la nube.'),{code:'failed-precondition'});
        for(const [key,record] of Object.entries(snapshot.attendance||{})){
            const dateKey=record.date;
            const projectId=scope?.enabled?(record.projectId??scope.defaultProjectId):null;
            if(!dateKey||(scope?.enabled&&(!projectId||typeof projectId!=='string'||!projectId.trim()))){
                throw Object.assign(Error('Asistencia sin fecha u obra verificable.'),{code:'failed-precondition'});
            }
            const groupKey=JSON.stringify([dateKey,projectId]);
            if(!groups.has(groupKey))groups.set(groupKey,{kind:'daily',dateKey,scope:{...scope,projectId},records:{},ts});
            groups.get(groupKey).records[key]=record;
        }
        const progressive=localMutation?.options?.restoreConflictPolicy==='isolate';
        if(progressive)for(const group of groups.values())group.restoreProgressive=true;
        const entityRows=progressive?
            [{kind:'entities',employees:[],positions:snapshot.positions||[],leaders:snapshot.leaders||[],schemaVersion,ts},
                ...(snapshot.employees||[]).map(employee=>({kind:'entities',employees:[employee],positions:[],leaders:[],schemaVersion,ts}))]:
            [{kind:'entities',employees:snapshot.employees||[],positions:snapshot.positions||[],leaders:snapshot.leaders||[],schemaVersion,ts}];
        const rows=[...groups.values(),...entityRows,
            {kind:'settings',settings:snapshot.settings||{},ts},{kind:'mirror',snapshot:{settings:snapshot.settings||{}},schemaVersion,ts}];
        const financial=localMutation?.options?.restoreFinancialSurface;
        if(financial){
            const cash=sanitizePettyCashForSnapshot(financial.pettyCash);
            for(const col of ['projects','periods','movements']){
                for(const record of cash?.[col]||[]){
                    if(record.localDraft===true)throw Object.assign(Error('El respaldo contiene borradores locales que requieren revisión.'),{code:'failed-precondition'});
                    rows.push({kind:'restoreCash',col,record,ts});
                }
            }
            for(const closure of financial.payrollClosures||[]){
                try{
                    const paymentEvidenceEmployees=captureRestorePayrollEmployees(closure,snapshot.employees||[]);
                    rows.push({kind:'restorePayroll',closure,paymentEvidenceEmployees,ts});
                }catch(error){
                    if(localMutation?.options?.restoreConflictPolicy!=='isolate'||error?.code!=='failed-precondition')throw error;
                    // Never certify a closure for which the backup cannot prove
                    // its referenced payments. Preserve the candidate for review.
                    rows.push({kind:'restorePayroll',closure,restoreEvidenceUnavailable:true,ts});
                }
            }
        }
        const random=globalThis.crypto;
        if(!random?.getRandomValues)throw Error('No se pudo generar identidad de restauración.');
        const restoreId=Array.from(random.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
        return indexedDBService.replacePendingOutbox(rows,null,{ownerUid,restoreId,localMutation});
    },

    async confirmRestoreOperation(operationId,ownerUid){
        if(typeof operationId!=='string'||!operationId||!ownerUid)return false;
        try{
            const all=await indexedDBService.getAll(OUTBOX);
            if(!Array.isArray(all))return false;
            const rows=all.filter(row=>row?.restoreId===operationId&&row.ownerUid===ownerUid);
            if(!inspectRestorePlan(all.filter(row=>row.restoreId===operationId),ownerUid,operationId)||rows.some(row=>row.kind!=='restoreReceipt'||row.status!=='confirmed'))return false;
            rows.sort((a,b)=>a.restoreIndex-b.restoreIndex);
            if(rows.some((row,index)=>row.restoreIndex!==index))return false;
            return await this.consumeRestoreReceipt({restoreId:operationId,keys:rows.map(row=>row.key),retainEvidence:true},ownerUid);
        }catch(_){return false;}
    },

    // Count/state projection for recovery UI. Never expose another owner's
    // group identities or any financial payload through this API.
    async getRestoreProgress(operationId,ownerUid){
        try{
            const context=captureWriterAuth();
            const current=()=>ownerUid&&context.expectedUid===ownerUid&&_isCapturedAuthCurrent(context)&&getLocalOwnerUid()===ownerUid;
            if(!current())return {verified:false};
            const all=await indexedDBService.getAll(OUTBOX);
            if(!Array.isArray(all)||!current())return {verified:false};
            const plan=inspectRestorePlan(all.filter(row=>row.restoreId===operationId),ownerUid,operationId);
            if(!plan)return {verified:false};
            const report=restoreProgress(plan);
            if(report.complete){
                report.complete=await this.confirmRestoreOperation(operationId,ownerUid);
                if(!report.complete)report.verificationBlocked=true;
            }
            return current()?report:{verified:false};
        }catch(_){return {verified:false};}
    },

    async getRestoreReview(operationId,index,ownerUid){
        const context=captureWriterAuth();
        const current=()=>ownerUid&&context.expectedUid===ownerUid&&_isCapturedAuthCurrent(context)&&getLocalOwnerUid()===ownerUid;
        if(!current()||!Number.isInteger(index))return {verified:false};
        try{
            const all=await indexedDBService.getAll(OUTBOX);
            if(!current()||!Array.isArray(all))return {verified:false};
            const plan=inspectRestorePlan(all.filter(r=>r.restoreId===operationId),ownerUid,operationId);
            const row=plan?.byIndex.get(index);
            const evidence=row?.restoreConflictEvidence;
            const rechecking=row?.status==='pending'&&!row.started&&row.restoreResolution?.store==='employees'&&row.restoreDecision?.kind==='resume-exact';
            if(!row||(!rechecking&&(row.status!=='dead'||!row.restoreLocalConflict))||!evidence||!Number.isInteger(evidence.version))return {verified:false};
            const employee=row.kind==='entities'&&row.employees?.length===1&&
                ['employee-revision','pending-employee'].includes(evidence.reason)?row.employees[0]:null;
            const closure=row.kind==='restorePayroll'&&['closure-revision','dependent-employee'].includes(evidence.reason)?row.closure:null;
            if(!employee&&!closure)return {verified:false};
            const candidate=employee||closure;
            const durable=await indexedDBService.get(employee?'employees':'payrollClosures',candidate.id);
            if(!current())return {verified:false};
            const latest=await indexedDBService.get(OUTBOX,row.key);
            if(!current()||!sameMigrationCopy(latest,row))return {verified:false};
            const stale=!sameMigrationCopy(durable??null,evidence.original);
            if(rechecking)return {verified:true,version:evidence.version,reason:evidence.reason,original:evidence.original,
                candidate,stale,canDecide:false,canResumeExact:false,canReopen:!sameMigrationCopy(durable??null,candidate),
                decision:row.restoreDecision};
            const eligible=!row.started&&row.restoreDecision?.kind!=='exclude';
            const dependenciesReady=plan.deps.get(index).every(i=>plan.byIndex.get(i).status==='confirmed');
            return {verified:true,version:evidence.version,reason:evidence.reason,original:evidence.original,
                candidate,stale,canDecide:!stale&&eligible&&evidence.reason!=='dependent-employee',
                canResumeExact:eligible&&dependenciesReady&&sameMigrationCopy(durable??null,candidate),
                canRevalidateDependent:eligible&&dependenciesReady&&evidence.reason==='dependent-employee'&&durable==null&&evidence.original===null,
                decision:row.restoreDecision??null};
        }catch(_){return {verified:false};}
    },

    async recordRestoreDecision(operationId,index,ownerUid,expectedVersion,decision,reason){
        const context=captureWriterAuth();
        const current=()=>ownerUid&&context.expectedUid===ownerUid&&_isCapturedAuthCurrent(context)&&getLocalOwnerUid()===ownerUid;
        if(!current())return false;
        try{
            return await indexedDBService.recordRestoreDecision(operationId,index,ownerUid,expectedVersion,decision,reason,current)&&current();
        }catch(_){return false;}
    },

    async retryRestoreGroup(operationId,index,ownerUid){
        const context=captureWriterAuth();
        const current=()=>ownerUid&&context.expectedUid===ownerUid&&_isCapturedAuthCurrent(context)&&getLocalOwnerUid()===ownerUid;
        if(!current())return false;
        try{
            const all=await indexedDBService.getAll(OUTBOX);
            if(!current()||!Array.isArray(all))return false;
            const plan=inspectRestorePlan(all.filter(row=>row.restoreId===operationId),ownerUid,operationId);
            const row=plan?.byIndex.get(index);
            if(!row||row.status!=='dead'||row.restoreLocalConflict||
                !['unavailable','deadline-exceeded','resource-exhausted','aborted','cancelled','internal'].includes(row.restoreFailureCode))return false;
            if(plan.deps.get(index).some(i=>plan.byIndex.get(i).status!=='confirmed'))return false;
            // CAS exact row; entity groups also need a revision check here.
            // No change to candidate or business evidence, and no network call.
            const patch={status:'pending',attempts:0,lastError:null,restoreFailureCode:null};
            const applied=await indexedDBService.commitEntityOutbox(null,patch,null,'dead',null,[row]);
            return current()&&applied;
        }catch(_){return false;}
    },

    async consumeRestoreReceipt(receipt,ownerUid){
        try{return await indexedDBService.consumeRestoreReceipt(receipt,ownerUid);}
        catch(_){return false;}
    },

    async enqueueMirror(snapshot, ownerUid=undefined) {
        const schemaVersion = snapshot?.settings?.schemaVersion;
        await indexedDBService.replacePendingOutbox({
            kind: 'mirror', snapshot, schemaVersion, ...ownerFields(ownerUid), ts: Date.now(), status: 'pending'
        },replaceablePending);
    },

    /**
     * Encola la asistencia de un día puntual. Coalescing por dateKey: una
     * nueva entrada para el MISMO día reemplaza a la anterior; días distintos
     * conviven en la cola sin pisarse.
     *
     * `records` = mapa congelado {claveCanonica: registro} SOLO de ese día
     * (el caller ya filtra por dateKey, igual que hoy hace _executeSave).
     *
     * F1.5: `scope` es el estampa del remitente capturado AL ENCOLAR
     * ({enabled, projectId, defaultProjectId}). Viaja en la entrada hasta el
     * guard para que saveDailyAttendance filtre con el scope DEL REMITENTE y
     * no con el scope vivo del flush (el usuario pudo cambiar de proyecto
     * entre ambas — filtrar con el vivo perdería ediciones del anterior).
     */
    async enqueueDaily(dateKey, records, scope = null, ownerUid=undefined) {
        // Only replace a same-day snapshot in the same captured scope.
        // Ownership-repair patches and already attempted rows are independent.
        await indexedDBService.replacePendingOutbox({
            kind: 'daily', dateKey, records, scope: scope || null, ...ownerFields(ownerUid), ts: Date.now(), status: 'pending'
        },(old,next)=>replaceablePending(old,next)&&old.dateKey===next.dateKey&&
            old.source!=='ownership-repair'&&sameDailyScope(old.scope,next.scope));
    },

    /**
     * R07 A2c-2 — encole durable de un patch de reparación de ownership de
     * asistencia. Reutiliza el kind 'daily' (mismo camino flush → saveDailyAttendance)
     * pero marca `source: 'ownership-repair'` y NO coalesce NI borra entradas
     * daily normales pendientes de la misma fecha. Una fecha con cambios para
     * varios projectIds debe encolarse como entradas separadas con el scope del
     * remitente correspondiente (el caller agrupa por dateKey + projectId).
     *
     * `records` = mapa congelado {claveCanonica: registro} SOLO de los registros
     * reparados de ese día (nunca el día completo).
     */
    async enqueueDailyRepairPatch(dateKey, records, scope = null, ownerUid=undefined) {
        await indexedDBService.update(OUTBOX, {
            kind: 'daily',
            source: 'ownership-repair',
            ...ownerFields(ownerUid),
            dateKey,
            records,
            scope: scope || null,
            ts: Date.now(),
            status: 'pending'
        });
    },

    /**
     * Encola las entidades (empleados/puestos/líderes) para su escritura
     * per-doc, DESACOPLADA del espejo. Sólo compactar una cola final idéntica,
     * no iniciada y del mismo dueño. Sin propietario, retener sin subir.
     *
     * A diferencia de 'mirror', esta entrada NO se gatea por el watermark en
     * _resolveCloudCall — cada saveOne/saveMany per-entidad ya hace su propio
     * LWW por updatedAt (ver PositionRepository.saveOne), así que el gate
     * grueso del espejo sólo difería en silencio ediciones (p.ej. préstamos)
     * que el merge fino ya sabe resolver bien.
     *
     * `employees`/`positions`/`leaders` deben ser arrays INMUTABLES ya
     * clonados por el caller (mismo contrato que `enqueueMirror`).
     */
    async enqueueEntities(employees, positions, leaders, schemaVersion, ownerUid = null) {
        await indexedDBService.enqueueEntityOutbox({
            kind: 'entities', employees, positions, leaders, schemaVersion, ownerUid: ownerUid || null, ts: Date.now(), status: 'pending'
        });
    },

    /**
     * Fase 2B U1: encola el mapa de settings completo para su escritura en el
     * doc per-registro (users/{uid}/data/settings), DESACOPLADA del espejo.
     * Coalescing: sólo queda UNA entrada 'settings' pendiente a la vez (la
     * más reciente reemplaza a la anterior), mismo patrón que 'entities'.
     *
     * A diferencia de 'mirror', esta entrada NO se gatea por el watermark en
     * _resolveCloudCall — FirebaseService.saveSettings ya es un full-replace
     * LWW por dispositivo, así que el gate grueso del espejo no aplica acá.
     *
     * `settingsMap` debe ser un objeto INMUTABLE ya clonado por el caller
     * (mismo contrato que `enqueueMirror`/`enqueueEntities`).
     */
    async enqueueSettings(settingsMap, ownerUid=undefined) {
        await indexedDBService.replacePendingOutbox({
            kind: 'settings', settings: settingsMap, ...ownerFields(ownerUid), ts: Date.now(), status: 'pending'
        },replaceablePending);
    },

    /**
     * Encola un cierre histórico en su documento independiente. La identidad
     * determinista vuelve cada reintento idempotente; el estado más reciente
     * reemplaza únicamente pendientes no intentados del mismo cierre y obra.
     * Los intentos fallidos se conservan para revisión.
     */
    async enqueuePayrollClosure(closure, ownerUid=undefined) {
        const closureId = String(closure?.id || '').trim();
        if (!closureId) throw new TypeError('Payroll closure id is required');
        await indexedDBService.replacePendingOutbox({
            kind: 'payrollClosure', closureId, closure, ...ownerFields(ownerUid), ts: Date.now(), status: 'pending'
        },(old,next)=>replaceablePending(old,next)&&old.closureId===next.closureId&&
            (old.closure?.projectId??null)===(next.closure?.projectId??null));
    },

    /**
     * Encola el borrado de una entidad en la nube. Dedup: si ya hay un
     * borrado pendiente para la MISMA entidad+id, no duplica.
     *
     * `schemaVersion` se captura AHORA (al enqueuear) para que flush() pueda
     * gatear el drenado sin depender del estado en vivo en ese momento futuro.
     */
    async enqueueDelete(entity, id, schemaVersion, opts = {}) {
        const all = await _getAll();
        const dup = all.some(e => e && e.kind === 'delete' && e.status === 'pending' && e.entity === entity && e.id === id && (e.ownerUid??null)===(opts.ownerUid??null) && e.deletedAt===opts.deletedAt && (e.mergedIntoId??null)===(opts.mergedIntoId??null));
        if (dup) return;

        // deletedAt (opcional): marca el borrado como tombstone durable (soft).
        // Persistido en la entrada para que el flush escriba el tombstone con
        // el ts del BORRADO (no el del flush) — el LWW necesita el momento real
        // para que una edición posterior pueda revivir al empleado.
        const entry = {
            kind: 'delete', entity, id, schemaVersion, ...ownerFields(opts.ownerUid), ts: Date.now(), status: 'pending'
        };
        if (Number.isFinite(opts.deletedAt)) entry.deletedAt = opts.deletedAt;
        // Fusión de duplicados: la lápida dice en quién se fusionó (por id).
        if (typeof opts.mergedIntoId === 'string' && opts.mergedIntoId.trim()) entry.mergedIntoId = opts.mergedIntoId.trim();
        await indexedDBService.update(OUTBOX, entry);
    },

    /**
     * Vacía el outbox hacia la nube. TODOS los chequeos de seguridad se
     * re-evalúan ACÁ, al momento de vaciar — no alcanza con haber sido válidos
     * cuando se encoló la entrada, porque puede haber pasado tiempo (landmine
     * #2): sesión cerrada, sincronización pausada, un apply remoto en curso,
     * o la nube haber avanzado más que el snapshot que se iba a subir.
     *
     * @param {{
     *   hasSession: () => boolean,
     *   isApplyingRemote: () => boolean,
     *   isPaused: () => boolean,
     *   cloudWatermark: () => number,
     *   saveMirror: (snapshot) => Promise,
     *   saveDaily: (dateKey, records, scope) => Promise,
     *   saveDailyBatch?: (items: {dateKey, records, scope}[]) => Promise,
     *   saveEntities: (employees, positions, leaders, schemaVersion) => Promise,
     *   saveSettings: (settingsMap) => Promise,
     *   savePayrollEmployees: (employees, schemaVersion) => Promise,
     *   savePayrollClosure: (closure) => Promise,
     *   deleteEntity: (entity, id) => Promise,
     *   onCloudResult: (ok) => void
     * }} guards - inyectado por el caller (PersistenceService), evaluado en
     *   vivo — este módulo no lee `state`/`globalThis` directamente.
     */
    async flush(guards) {
        if (_flushing) return; // otro flush ya está en vuelo — evita duplicar subidas
        if (!guards.hasSession() || guards.isApplyingRemote() || guards.isPaused()) return;

        // Capture before waiting for the shared lock; never rebind a flush
        // initiated by A to B (including A→B→A).
        const entityContext = guards.captureEntityContext?.() ?? null;
        const generationAtStart = _purgeGeneration;
        const entityContextCurrent = () => !!entityContext?.expectedUid && guards.isEntityContextCurrent?.(entityContext) === true;
        const allowed=entry=>entry.ownerUid?entityContextCurrent()&&entry.ownerUid===entityContext.expectedUid:
            !guards.requireVerifiedOwner&&!Object.prototype.hasOwnProperty.call(entry,'ownerUid')&&!entry.ownershipUnverified&&!['entities','delete'].includes(entry.kind);
        _flushing = true;
        try {
            return await _crossTabLock.run(OUTBOX_LOCK, async lock => {
                // Los guards pudieron cambiar mientras esta pestaña esperaba el
                // turno de otra. Revalidarlos dentro del lock evita subir tras
                // logout, pausa o una aplicación remota iniciada en la espera.
                if (!guards.hasSession() || guards.isApplyingRemote() || guards.isPaused()) return false;

                if(generationAtStart!==_purgeGeneration||!await lock.isCurrent())return false;
                const all = await indexedDBService.getAll(OUTBOX) || [];
                const pending = all
                    .filter(e => e && e.status === 'pending')
                    .sort((a, b) => (a.key || 0) - (b.key || 0));

                // Only reorder slots belonging to one operation. Ordinary
                // queued writes retain their positions and other owners are
                // never admitted by this scheduling pass.
                const operations=new Map();
                for(const row of all)if(row.restoreId){
                    if(!operations.has(row.restoreId))operations.set(row.restoreId,[]);
                    operations.get(row.restoreId).push(row);
                }
                const slots=new Map();
                pending.forEach((row,index)=>{
                    if(!row.restoreId)return;
                    if(!slots.has(row.restoreId))slots.set(row.restoreId,[]);
                    slots.get(row.restoreId).push(index);
                });
                for(const [operationId,indices] of slots){
                    const plan=inspectRestorePlan(operations.get(operationId),entityContext?.expectedUid,operationId);
                    if(!plan)continue;
                    const ordered=plan.order.map(i=>plan.byIndex.get(i)).filter(row=>row.status==='pending');
                    indices.forEach((slot,i)=>{pending[slot]=ordered[i];});
                }

                // Subida agrupada: fechas de asistencia consecutivas en la cola
                // viajan en una sola transacción, en su lugar de la cola. Si el
                // lote falla, esas entradas siguen el camino normal de a una,
                // así el reintento y el error quedan en la fecha que falla.
                let retryOneByOneUntil = -1;
                for (let index = 0; index < pending.length; index++) {
                    // JD-F5: si hubo una purga desde que arrancó este flush, la
                    // lista en memoria es stale — cortar sin subir nada más.
                    if (!await lock.isCurrent() || generationAtStart !== _purgeGeneration || !guards.hasSession() || guards.isApplyingRemote() || guards.isPaused() || (entityContext && !entityContextCurrent())) break;
                    const contextCurrent=()=>generationAtStart===_purgeGeneration&&guards.hasSession()&&!guards.isApplyingRemote()&&!guards.isPaused()&&(!entityContext||entityContextCurrent());
                    const current=async()=>contextCurrent()&&await lock.isCurrent()&&contextCurrent();
                    const cas=(rows,patch,status='pending')=>indexedDBService.commitEntityOutbox(null,patch,null,status,lock.lease,rows);
                    const group = index > retryOneByOneUntil ? _dailyBatchAt(pending, index, guards, allowed) : [];
                    if (group.length >= 2) {
                        const claim={started:true};
                        if(await cas(group,claim)){
                            const claimed=group.map(row=>({...row,...claim}));
                            for(let j=0;j<claimed.length;j++)pending[index+j]=claimed[j];
                            if(!await current())break;
                            try {
                                const items=claimed.map(e=>({dateKey:e.dateKey,records:e.records,scope:e.scope||null}));
                                if(guards.saveDailyBatchGuarded)await guards.saveDailyBatchGuarded(items,async()=>await current()&&await cas(claimed,undefined));
                                else await guards.saveDailyBatch(items);
                            } catch(err){
                                console.warn('⚠️ Subida agrupada falló; se reintenta fecha por fecha:',err);
                                retryOneByOneUntil=index+group.length-1;
                            }
                            if(!await current())break;
                            if(retryOneByOneUntil<index){
                                if(!await cas(claimed,null)||!await current())break;
                                for(const e of claimed)guards.onCloudResult(true,null,e);
                                index+=group.length-1;
                                continue;
                            }
                        }else retryOneByOneUntil=index+group.length-1;
                    }

                    const entry = pending[index];
                    const cloudCall = _resolveCloudCall(entry, guards);
                    if (!cloudCall) continue; // diferido (watermark/schemaVersion) — no es un fallo

                    const entityEntry=entry.kind==='entities';
                    const exactEntity=entityEntry&&!!entry.restoreId;
                    // Foreign rows and explicitly unverified rows stay local.
                    // Historical non-destructive rows retain their legacy policy.
                    if(!allowed(entry))continue;
                    let claimed=entry;
                    try {
                        if(entry.restoreId){
                            if(entry.restoreLocalConflict)continue;
                            let operationRows;try{operationRows=await indexedDBService.getAll(OUTBOX);}catch(_){break;}
                            if(!Array.isArray(operationRows))break;
                            const plan=inspectRestorePlan(operationRows.filter(row=>row.restoreId===entry.restoreId),entry.ownerUid,entry.restoreId);
                            if(!plan||plan.deps.get(entry.restoreIndex).some(i=>plan.byIndex.get(i).status!=='confirmed'))continue;
                        }
                        if(entityEntry&&!exactEntity){
                            if(!await indexedDBService.commitEntityOutbox(entry.key,{started:true},entry.ownerUid,'pending',lock.lease))continue;
                        }else{
                            if(!await cas([entry],{started:true}))continue;
                            claimed={...entry,started:true};
                        }
                        if(!await current())break;
                        const reviewState={...entry.entityReview};
                        await cloudCall(entityEntry?async (field,remaining,reasons=null)=>{
                            reviewState[field]=reasons;
                            const patch={[field]:remaining,entityReview:{...reviewState}};
                            if(!await lock.isCurrent()||generationAtStart!==_purgeGeneration||!entityContextCurrent()||
                                !(exactEntity?await cas([claimed],patch):await indexedDBService.commitEntityOutbox(entry.key,patch,entry.ownerUid,'pending',lock.lease))){
                                throw Object.assign(new Error('El pendiente cambió durante la sincronización.'),{code:'aborted'});
                            }
                            if(exactEntity)claimed={...claimed,...patch};
                        }:undefined, entityEntry?entityContext:undefined, entityEntry&&!exactEntity?async()=>await current()&&entityContextCurrent():async()=>await current()&&allowed(claimed)&&await cas([claimed],undefined)&&await current());
                        if(!await current())break;
                        if(entityEntry&&!exactEntity){
                            if(generationAtStart!==_purgeGeneration||!entityContextCurrent()||!await indexedDBService.commitEntityOutbox(entry.key,null,entry.ownerUid,'pending',lock.lease))break;
                            if(!entityContextCurrent())break;
                        }else if(!await cas([claimed],null)||!await current())break;
                        // El 3er argumento (entry) es sólo CONTEXTO para que el caller
                        // decida qué hacer según el `kind` — MainSyncStore no conoce esa
                        // lógica de negocio (toasts, eventos de UI), sólo la reenvía.
                        if(!entry.restoreId)guards.onCloudResult(true, null, entry);
                    } catch (err) {
                        if(!await current())break;
                        // ☠️ M2 (mismo criterio que PettyCashStore): cada fallo suma un
                        // intento y guarda lastError. Un error PERMANENTE (permisos,
                        // argumento inválido) dead-letterea de inmediato sin gastar los
                        // MAX_FLUSH_ATTEMPTS — nunca se va a resolver reintentando.
                        // R2-5 (ronda 2): si hubo una purga mientras esta entrada
                        // estaba en vuelo, NO re-escribirla — el update la
                        // resucitaría en el store recién vaciado y el próximo
                        // flush subiría exactamente lo que la purga debía impedir.
                        if (generationAtStart !== _purgeGeneration) break;
                        const next = nextEntryState(entry, err, MAX_FLUSH_ATTEMPTS);
                        if(entry.restoreId)next.restoreFailureCode=entityFailureCode(err);
                        if(entityEntry&&!exactEntity){
                            if(!await indexedDBService.commitEntityOutbox(entry.key,next,entry.ownerUid,'pending',lock.lease))break;
                        }else if(!await cas([claimed],next))break;
                        if(!await current())break;
                        guards.onCloudResult(false,err,entry);
                        if (next.status === 'dead') continue; // envenenada: la cola sigue con la próxima
                        break; // fallo transitorio: cortar el ciclo para no martillar la red
                    }
                }
                return true;
            });
        } finally {
            _flushing = false;
        }
    },

    // Counts only; never return foreign payloads or identifiers in a report.
    async getQueueStatus(ownerUid=null) {
        try {
            const all=await indexedDBService.getAll(OUTBOX);
            if(!Array.isArray(all))throw Error('Outbox read not verified');
            const result={pending:0,runnable:0,blockedForeign:0,blockedUnowned:0,dead:0,reviewEntities:0,reviewReasons:{},verified:true};
            const operationRows=new Map(),plans=new Map();
            for(const row of all)if(row.restoreId){
                if(!operationRows.has(row.restoreId))operationRows.set(row.restoreId,[]);
                operationRows.get(row.restoreId).push(row);
            }
            for(const [operationId,rows] of operationRows)plans.set(operationId,inspectRestorePlan(rows,ownerUid,operationId));
            for(const row of all){
                if(!row||!['pending','dead'].includes(row.status))continue;
                if(row.status==='pending')result.pending++;else result.dead++;
                if(!row.ownerUid)result.blockedUnowned++;
                else if(row.ownerUid&&row.ownerUid!==ownerUid)result.blockedForeign++;
                else {
                    if(row.status==='pending'){
                        const plan=plans.get(row.restoreId);
                        if(!row.restoreId||(plan&&!row.restoreLocalConflict&&plan.deps.get(row.restoreIndex).every(i=>plan.byIndex.get(i).status==='confirmed')))result.runnable++;
                    }
                    if(row.kind==='entities'){
                        const summary=entityReviewSummary(row);
                        result.reviewEntities+=summary.review;
                        for(const [reason,count] of Object.entries(summary.reasons))result.reviewReasons[reason]=(result.reviewReasons[reason]||0)+count;
                    }
                }
            }
            return result;
        } catch(_) {
            return {pending:null,runnable:null,blockedForeign:null,blockedUnowned:null,dead:null,reviewEntities:null,reviewReasons:null,verified:false};
        }
    },

    async clearForAuthTransition() {
        _purgeGeneration++;
        try { return await indexedDBService.clearOutboxForAuthTransition(); }
        catch(_) { return false; }
    },

    /** ¿Cuántas escrituras quedan pendientes? (para UI/diagnóstico) */
    async pendingCount() {
        const all = await _getAll();
        return all.filter(e => e && e.status === 'pending').length;
    },

    /** ¿Cuántas entradas quedaron muertas (descartadas tras N intentos o permanentes)? */
    async deadCount() {
        const all = await _getAll();
        return all.filter(e => e && e.status === 'dead').length;
    },

    /**
     * Judgment Day Fase 1 R1: fechas de asistencia con una subida diaria todavía
     * sin confirmar en la nube (pending o dead). U2d (compactación de
     * tombstones) debe consultar esto antes de borrar un tombstone vencido —
     * si su fecha está acá, borrarlo destruiría la única evidencia local del
     * borrado antes de que llegara a propagarse.
     */
    async getUnconfirmedDailyDateKeys() {
        const all = await _getAll();
        return new Set(
            all.filter(e => e && e.kind === 'daily' && (e.status === 'pending' || e.status === 'dead'))
               .map(e => e.dateKey)
        );
    },

    /**
     * Vacía el outbox COMPLETO (pending + dead). Fase 0.5: las operaciones
     * que adoptan una fuente de verdad nueva ("Descargar y Reemplazar",
     * "Borrar Local", "Borrar Nube") deben purgar los pendientes viejos —
     * si no, el drenado del próximo login/online sube datos de ANTES de la
     * operación y pisa/borra justo lo que el usuario eligió conservar.
     * @returns {Promise<boolean>} true si purgó; false si IndexedDB falló
     *   (nunca lanza — el caller decide si advertir, pero no debe reventar).
     */
    async clearAll() {
        // JD-F5: incrementar la generación ANTES de limpiar, para que un flush
        // en vuelo corte su iteración stale aunque el clear tarde o falle.
        _purgeGeneration++;
        try {
            await indexedDBService.clear(OUTBOX);
            return true;
        } catch (e) {
            console.warn('⚠️ No se pudo vaciar el outbox de sync:', e);
            return false;
        }
    },

    /**
     * Revive las entradas 'dead' (attempts en cero) para reintentarlas — p.ej.
     * después de corregir reglas de Firestore o migrar la cuenta. NO dispara
     * flush por sí mismo (flush necesita `guards`, que este método no recibe);
     * el caller decide cuándo llamar a flush(guards) después.
     * @returns {Promise<number>} cuántas revivió
     */
    async requeueDeadEntries(ownerUid=null) {
        const all = await _getAll();
        let revived = 0;
        for (const e of all) {
            if (!e || e.status !== 'dead' || e.restoreLocalConflict) continue;
            if(e.restoreId&&!['unavailable','deadline-exceeded','resource-exhausted','aborted','cancelled','internal'].includes(e.restoreFailureCode))continue;
            try {
                const patch={status:'pending',attempts:0,lastError:null};
                if(e.restoreId){
                    if(!ownerUid||e.ownerUid!==ownerUid||!await this.retryRestoreGroup(e.restoreId,e.restoreIndex,ownerUid))continue;
                }else if(e.kind==='entities'){
                    const summary=entityReviewSummary(e);
                    if(summary.review>0&&summary.review===summary.total)continue;
                    if(!ownerUid||e.ownerUid!==ownerUid||
                        !await indexedDBService.commitEntityOutbox(e.key,patch,ownerUid,'dead'))continue;
                }else{
                    if(!ownerUid||e.ownerUid!==ownerUid)continue;
                    if(!await indexedDBService.commitEntityOutbox(null,patch,null,'dead',null,[e]))continue;
                }
                revived++;
            } catch { /* noop */ }
        }
        return revived;
    }

};

// A0.5 MC2: expose generation bump on store object so adoptProject can cut flush in flight (also spyable)
MainSyncStore.bumpGeneration = bumpGeneration;
MainSyncStore._testBumpGeneration = _testBumpGeneration;

let _lifecycleInitialized = false;

/**
 * Cablea el drenado del outbox al volver la conexión. `guardsFactory` se
 * llama en CADA evento 'online' (no una sola vez al init) para tomar guards
 * frescos — session/estado pueden cambiar entre que se cablea esto y que
 * efectivamente se reconecta.
 *
 * Idempotente: llamarlo más de una vez (p.ej. loadApplicationData corre en
 * dos ramas) no debe duplicar el listener, o un solo 'online' dispararía
 * flush() dos veces en paralelo.
 *
 * @param {() => Object} guardsFactory - construye el objeto `guards` de flush()
 */
export function initMainSyncLifecycle(guardsFactory) {
    if (_lifecycleInitialized) return;
    _lifecycleInitialized = true;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('online', () => {
        try { MainSyncStore.flush(guardsFactory()); } catch { /* noop */ }
    });
}

export default MainSyncStore;
