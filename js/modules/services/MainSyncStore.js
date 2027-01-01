import {PRIMARY_GENERATION_INTENT_KIND,isProtectedPrimaryIntent,isKnownPrimaryOriginalKind} from './PrimaryGenerationIntentKind.js';
import {readCloudOperationRecovery,isCloudOperationEpochStale,cloudOperationEpochForPage,legacyDeleteStorageBase} from './CloudOperationRecovery.js';
import {isLocalWipeGenerationStale,localStorageKeyForRevision} from './CrossTabDatasetGuard.js';
import {
    bindAuthOwner, pauseOwner, resumeForOwner, canDrainOwner, ownerStamp, belongsToDataset
} from './OutboxOwner.js';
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
import { nextEntryState } from './SyncErrorClassifier.js';
import { createCrossTabLock, MAIN_OUTBOX_LOCK } from './CrossTabLock.js';

const OUTBOX = 'mainSyncOutbox';
const INCOMPLETE_CLOUD_CALL = Symbol('incomplete-cloud-call');

// Judgment Day #1 (CRÍTICO): flush() se dispara desde guardado normal, 'online'
// y login/retry manual — pueden coincidir en el tiempo. Sin este guard, dos
// flush() concurrentes leen el mismo pending y suben la MISMA entrada dos
// veces; ante un fallo compartido, cada uno hace put() (last-write-wins) sobre
// `attempts` con su propia copia stale y uno de los dos incrementos se pierde,
// debilitando el dead-lettering. Mismo patrón que PettyCashStore ya usa.
let _flushing = false;
const _crossTabLock = createCrossTabLock({ leaseStore: indexedDBService });
const OUTBOX_LOCK = MAIN_OUTBOX_LOCK;

// JD-F5 (ALTO): flush() lee la lista pending a memoria UNA vez y la itera
// awaiteando la red por entrada. clearAll() incrementa esta generación; el
// bucle la re-chequea entre entradas y corta si cambió — sin esto, una purga
// disparada a mitad de un flush en vuelo (usuario tocó Borrar Local /
// Descargar y Reemplazar) vaciaba el store pero la copia stale en memoria
// seguía subiéndose, re-creando exactamente lo que la purga debía impedir.
let _purgeGeneration = 0;
// An auth transition stops cloud draining, but must not discard an already
// captured local intent from the old owner (#511). Explicit purges/adoption
// additionally invalidate an unfinished local consolidation.
let _enqueueGeneration = 0;
// Admission observes intent from request start, not only once IndexedDB
// contains its row. This is separate from the existing invalidation epoch.
let _enqueueSequence = 0;
let _enqueueInFlight = 0;
function beginEnqueueObservation(){
    _enqueueSequence += 1;
    _enqueueInFlight += 1;
    return ()=>{_enqueueInFlight -= 1;};
}

// A0.5: bump dedicado para cortar flush en vuelo durante adopción (sin purgar).
export function bumpGeneration(invalidateEnqueue = true) {
    cancelRetry();
    _purgeGeneration++;
    if (invalidateEnqueue) _enqueueGeneration++;
}

const retryDelays = [5000, 15000, 45000, 120000];
let timer = null;
let scheduledAt = 0;
function cancelRetry() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    scheduledAt = 0;
}

// Una sola alarma por pestaña. La fecha en IndexedDB protege también frente
// a sondeos, recargas y otras pestañas que obtengan el candado más tarde.
function scheduleRetry(at, guards, generation) {
    if (generation !== _purgeGeneration || !canDrainOwner()) return;
    if (timer !== null && scheduledAt <= at) return;
    cancelRetry();
    scheduledAt = at;
    timer = setTimeout(async () => {
        timer = null;
        scheduledAt = 0;
        if (generation !== _purgeGeneration || !canDrainOwner() ||
            !guards.hasSession() || guards.isPaused() || globalThis.navigator?.onLine === false) return;
        if (_flushing || guards.isApplyingRemote()) {
            scheduleRetry(Date.now() + 5000, guards, generation);
            return;
        }
        try { await MainSyncStore.flush(guards); }
        catch { console.warn('No se pudo revisar la cola de sincronización.'); }
    }, Math.max(0, at - Date.now()));
}

function notifyQueueChange() {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('sa:outbox-change'));
}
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

// Only load the kinds/statuses required for a local lookup. Synch flush
// and retries still read the full queue and retain existing ordering/guards.
async function _readMatching(index, values) {
    const rows = await (indexedDBService.readMainQueueIndex?.(index, values) ?? indexedDBService.getAll(OUTBOX));
    return (rows || []).filter(entry => values.includes(entry?.[index]));
}

async function _getMatching(stamp, index, values) {
    return (await _readMatching(index, values)).filter(entry => belongsToDataset(entry, stamp));
}

async function _getAll(stamp = ownerStamp()) {
    const rows = await indexedDBService.getAll(OUTBOX);
    return (rows || []).filter(entry => belongsToDataset(entry, stamp));
}

// Replace only unchanged, previously observed candidates. A concurrent
// snapshot can contain different changes from another tab, so preserving it
// is safer than assuming the later enqueue contains those changes.
async function _coalesce(stamp, kind, buildEntry, selectStale) {
    const release=beginEnqueueObservation();
    try {
    const generation = _enqueueGeneration;
    const admitted=()=>!readCloudOperationRecovery(stamp.ownerUid)&&!isCloudOperationEpochStale(stamp.ownerUid);
    if(!admitted())throw new Error('La nube está en recuperación o cambió el conjunto de datos');
    return await indexedDBService.coalesceMainQueue(kind, (rows, current, last) => {
        const all = rows.filter(entry => belongsToDataset(entry, stamp) && !isProtectedPrimaryIntent(entry));
        const currentOwned = current.filter(entry => belongsToDataset(entry, stamp) && !isProtectedPrimaryIntent(entry));
        const stale = selectStale(all, currentOwned, currentOwned.includes(last) ? last : undefined);
        return stale === null ? null : {entry:buildEntry(), remove:stale};
    }, () => generation === _enqueueGeneration&&admitted());
    } finally { release(); }
}

/**
 * Decide qué llamar a la nube para una entrada, según su `kind`, aplicando
 * los gates que NO son errores (watermark del mirror, schemaVersion del
 * delete). Separado de `flush()` para mantener el bucle simple.
 * @returns {(() => Promise)|null} el thunk a ejecutar, o null si hay que
 *   diferir esta entrada (dejarla pending sin tocarla ni contarla como fallo).
 */
function _resolveCloudCall(entry, guards, canContinue) {
    if (isProtectedPrimaryIntent(entry)) return null;
    if (entry.kind === 'mirror') {
        const localTs = entry.snapshot?.settings?.localUpdatedAt || 0;
        // Diferir, NO es un fallo: la nube ya tiene algo más nuevo que este
        // snapshot. No incrementar attempts ni tocar la entrada.
        if (guards.cloudWatermark() > localTs + OUTGOING_CONFLICT_GRACE_MS) return null;
        return () => guards.saveMirror(entry.snapshot);
    }
    if (entry.kind === 'daily') {
        // Sin gate de watermark: es un merge granular por día, no un
        // overwrite wholesale que el watermark tenga que proteger.
        // F1.5: tercer argumento = scope del remitente estampado al encolar.
        return () => guards.saveDaily(entry.dateKey, entry.records, entry.scope);
    }
    if (entry.kind === 'entities') {
        // Sin gate de watermark: cada saveOne per-entidad hace su propio LWW por
        // updatedAt — el gate grueso del espejo no debe frenar estos writes.
        return () => guards.saveEntities(entry.employees, entry.positions, entry.leaders, entry.schemaVersion);
    }
    if (entry.kind === 'settings') {
        // Sin gate de watermark: saveSettings() hace su propio read-compare-write
        // LWW por localUpdatedAt (Fase 2B JD-B1, ver FirebaseService.saveSettings +
        // SettingsWriteGuard.shouldWriteSettings) — igual que 'entities', el gate
        // grueso del espejo no debe frenar este write; la comparación fina ya
        // vive dentro del propio writer.
        return () => guards.saveSettings(entry.settings);
    }
    if (entry.kind === 'loanLedger') {
        return () => guards.saveLoanLedger(entry.ledger, entry.ownerUid);
    }
    if (entry.kind === 'payrollRecoveredClosure') return () => guards.savePayrollRecoveredClosure(entry.closure);
    if (entry.kind === 'payrollClosure') {
        return () => guards.savePayrollClosure(entry.closure);
    }
    if (entry.kind === 'payrollClosureBundle') {
        return async () => {
            const schemaVersion = Number(entry.schemaVersion) || 0;
            if (schemaVersion < 2) {
                throw new TypeError('Unsupported payroll employee schema in sync bundle');
            }
            if (typeof guards.savePayrollEmployees !== 'function') {
                throw new TypeError('Payroll employee sync guard is required');
            }
            await guards.savePayrollEmployees(entry.employees || [], schemaVersion);
            // Returning normally here would acknowledge a bundle whose
            // closure was never sent if the temporary pause clears before
            // flush() resumes. Report incompletion independently of guards.
            if (!canContinue()) return INCOMPLETE_CLOUD_CALL;
            await guards.savePayrollClosure(entry.closure);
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
function validProtectedDailyDate(dateKey){
    if(typeof dateKey!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)||dateKey.startsWith('0000'))return false;
    const date=new Date(dateKey+'T00:00:00Z');
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===dateKey;
}
function _dailyBatchAt(pending, start, guards) {
    if (typeof guards.saveDailyBatch !== 'function') return [];
    const group = [];
    const dates = new Set();
    for (let i = start; i < pending.length && group.length < MAX_DAILY_BATCH; i++) {
        const entry = pending[i];
        if (entry?.retryAt > Date.now()) break;
        if (!entry || isProtectedPrimaryIntent(entry) || entry.kind !== 'daily' || !entry.dateKey || dates.has(entry.dateKey)) break;
        dates.add(entry.dateKey);
        group.push(entry);
    }
    return group;
}

export const MainSyncStore = {
    bindAuthOwner(readUid) {
        bumpGeneration(false);
        bindAuthOwner(readUid);
    },
    pauseForAuthChange() {
        bumpGeneration(false);
        pauseOwner();
    },
    resumeForOwner,
    captureSession() {
        const generation = _purgeGeneration;
        return () => generation === _purgeGeneration && canDrainOwner();
    },
    captureEnqueueQuiescence(){
        if(_enqueueInFlight)return null;
        const sequence=_enqueueSequence;
        return ()=>_enqueueInFlight===0&&_enqueueSequence===sequence;
    },
    async summary({forReplacement = false} = {}) {
        const generation = _purgeGeneration;
        const tasks = indexedDBService.queueMetadata
            ? await indexedDBService.queueMetadata()
            : (await Promise.all([OUTBOX,'pettyCashOutbox','pettyCashMirrorOutbox']
                .map(name => indexedDBService.getAll(name)))).flat();
        const legacy = !isLocalWipeGenerationStale() && typeof localStorage !== 'undefined' && localStorage.getItem(localStorageKeyForRevision(legacyDeleteStorageBase(cloudOperationEpochForPage(ownerStamp().ownerUid))));
        if (legacy) {
            const {ownerUid,employees=[],positions=[],leaders=[]} = JSON.parse(legacy);
            for (const [entity,ids] of [['employee',employees],['position',positions],['leader',leaders]]) {
                for (const id of ids) tasks.push({ownerUid,kind:'delete',entity,id,status:'pending'});
            }
        }
        // Un movimiento y su réplica pertenecen a la misma operación. Un fallo
        // prevalece sobre un pendiente. Las tareas antiguas sin identidad van aparte.
        const operations = new Map();
        for (const row of tasks) {
            if (!row || !['pending','dead'].includes(row.status)) continue;
            const key = row.kind === 'delete' && row.entity && row.id != null
                ? JSON.stringify([row.ownerUid,row.entity,String(row.id)])
                : row.operationId ? JSON.stringify([row.ownerUid,row.operationId]) : row;
            if (!operations.has(key) || row.status === 'dead') operations.set(key,row);
        }
        const rows = operations.values();
        if (generation !== _purgeGeneration) throw new Error('Cambió la sesión');
        const totals = {pending:0, failed:0, unassigned:0, retryAt:0};
        for (const row of rows || []) {
            if (!row || !['pending','dead'].includes(row.status)) continue;
            if (!row.ownerUid) { totals.unassigned++; continue; }
            if (!belongsToDataset(row)) {
                if (forReplacement) throw new Error('Existen envíos de otra cuenta');
                continue;
            }
            if (row.status === 'dead') totals.failed++;
            else {
                totals.pending++;
                if (row.retryAt > Date.now() && (!totals.retryAt || row.retryAt < totals.retryAt)) {
                    totals.retryAt = row.retryAt;
                }
            }
        }
        return totals;
    },
    async unassignedCount() {
        const rows = await _readMatching('status', ['pending', 'dead']);
        return rows.filter(e => e && !e.ownerUid && ['pending', 'dead'].includes(e.status)).length;
    },

    /**
     * Encola el espejo de estado completo. Coalescing: sólo queda UNA entrada
     * 'mirror' pendiente a la vez (la más reciente reemplaza a la anterior),
     * así la cola no crece sin límite con guardados en ráfaga.
     *
     * `snapshot` debe ser una foto INMUTABLE capturada por el caller (p.ej.
     * `stateManager.getState()`, el estado raw sin proxy) — este módulo no
     * lee `state` directamente.
     */
    async enqueueMirror(snapshot, stamp = ownerStamp()) {
        const schemaVersion = snapshot?.settings?.schemaVersion;
        await _coalesce(stamp, 'mirror', () => ({
            ...stamp, kind: 'mirror', snapshot, schemaVersion, ts: Date.now(), status: 'pending'
        }), all => all.filter(e => e && e.kind === 'mirror' && e.status === 'pending'));
    },

    /**
     * Encola la asistencia de un día puntual. Coalescing por fecha y alcance: una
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
    async enqueueDaily(dateKey, records, scope = null, receiptId) {
        const stamp = { ...ownerStamp(), ...(receiptId ? {receiptId} : {}) };
        // Never retire ownership-repair patches, other scopes, or dead rows.
        await _coalesce(stamp, 'daily', () => ({
            ...stamp, kind: 'daily', dateKey, records, scope: scope || null, ts: Date.now(), status: 'pending'
        }), all => all.filter(e => e && e.kind === 'daily' && e.status === 'pending'
            && e.dateKey === dateKey && e.source !== 'ownership-repair'
            && !!e.scope?.enabled === !!scope?.enabled
            && (e.scope?.projectId ?? null) === (scope?.projectId ?? null)
            && (e.scope?.defaultProjectId ?? null) === (scope?.defaultProjectId ?? null)));
    },

    async enqueueLoanLedger(ledger) {
        const release=beginEnqueueObservation();
        try {
        const stamp = ownerStamp();
        if (!stamp.ownerUid) throw new Error('Cuenta del préstamo sin verificar');
        await indexedDBService.update(OUTBOX, {
            ...stamp, kind:'loanLedger', ledger, ts:Date.now(), status:'pending'
        });
        notifyQueueChange();
        } finally { release(); }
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
    async enqueueDailyRepairPatch(dateKey, records, scope = null) {
        const release=beginEnqueueObservation();
        try {
        const stamp = ownerStamp();
        await indexedDBService.update(OUTBOX, {
            ...stamp,
            kind: 'daily',
            source: 'ownership-repair',
            dateKey,
            records,
            scope: scope || null,
            ts: Date.now(),
            status: 'pending'
        });
        } finally { release(); }
    },

    /**
     * Encola las entidades (empleados/puestos/líderes) para su escritura
     * per-doc, DESACOPLADA del espejo. Coalescing: sólo queda UNA entrada
     * 'entities' pendiente a la vez (la más reciente reemplaza a la anterior).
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
    async enqueueEntities(employees, positions, leaders, schemaVersion, receiptId, protectedIds = []) {
        const stamp = { ...ownerStamp(), ...(receiptId ? {receiptId} : {}) };
        // An earlier pending entity can be the employee creation required by a ledger entry.
        await _coalesce(stamp, 'entities', () => ({
            ...stamp, kind: 'entities', employees, positions, leaders, schemaVersion, ts: Date.now(), status: 'pending'
        }), all => all.filter(e => e && e.kind === 'entities' && e.status === 'pending'
            && !e.employees?.some(emp => protectedIds.includes(emp.id))));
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
    async enqueueSettings(settingsMap, receiptId) {
        const stamp = { ...ownerStamp(), ...(receiptId ? {receiptId} : {}) };
        await _coalesce(stamp, 'settings', () => ({
            ...stamp, kind: 'settings', settings: settingsMap, ts: Date.now(), status: 'pending'
        }), all => all.filter(e => e && e.kind === 'settings' && e.status === 'pending'));
    },

    /**
     * Encola un cierre histórico en su documento independiente. La identidad
     * determinista vuelve cada reintento idempotente; el estado más reciente
     * reemplaza cualquier intento pendiente o muerto del mismo cierre.
     */
    async enqueuePayrollClosure(closure) {
        const stamp = ownerStamp();
        const closureId = String(closure?.id || '').trim();
        if (!closureId) throw new TypeError('Payroll closure id is required');
        await _coalesce(stamp, 'payrollClosure', () => ({
            ...stamp, kind: 'payrollClosure', closureId, closure, ts: Date.now(), status: 'pending'
        }), all => all.filter(entry => entry && entry.kind === 'payrollClosure'
            && entry.closureId === closureId && (entry.status === 'pending' || entry.status === 'dead')));
    },

    /**
     * Encola el borrado de una entidad en la nube. Dedup: si ya hay un
     * borrado pendiente con el MISMO efecto, no duplica. Distintos tombstones
     * o esquemas se conservan en orden.
     *
     * `schemaVersion` se captura AHORA (al enqueuear) para que flush() pueda
     * gatear el drenado sin depender del estado en vivo en ese momento futuro.
     */
    async enqueueDelete(entity, id, schemaVersion, opts = {}) {
        const stamp = ownerStamp();
        // deletedAt (opcional): marca el borrado como tombstone durable (soft).
        // Persistido en la entrada para que el flush escriba el tombstone con
        // el ts del BORRADO (no el del flush) — el LWW necesita el momento real
        // para que una edición posterior pueda revivir al empleado.
        const entry = {
            ...stamp,
            kind: 'delete', entity, id, schemaVersion, ts: Date.now(), status: 'pending'
        };
        if (Number.isFinite(opts.deletedAt)) entry.deletedAt = opts.deletedAt;
        // Fusión de duplicados: la lápida dice en quién se fusionó (por id).
        if (typeof opts.mergedIntoId === 'string' && opts.mergedIntoId.trim()) entry.mergedIntoId = opts.mergedIntoId.trim();
        await _coalesce(stamp, 'delete', () => entry, (_observed, _current, last) =>
            last?.kind === 'delete' && last.status === 'pending' &&
                last.entity === entity && last.id === id && last.schemaVersion === entry.schemaVersion &&
                last.deletedAt === entry.deletedAt && last.mergedIntoId === entry.mergedIntoId
                ? null : []);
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
        if (!canDrainOwner() || readCloudOperationRecovery(ownerStamp().ownerUid) || isCloudOperationEpochStale(ownerStamp().ownerUid) || globalThis.navigator?.onLine === false) return;
        const generationAtStart = _purgeGeneration;
        if (_flushing) return; // otro flush ya está en vuelo — evita duplicar subidas
        if (!guards.hasSession() || guards.isApplyingRemote() || guards.isPaused()) return;

        _flushing = true;
        try {
            return await _crossTabLock.run(OUTBOX_LOCK, async () => {
                // Los guards pudieron cambiar mientras esta pestaña esperaba el
                // turno de otra. Revalidarlos dentro del lock evita subir tras
                // logout, pausa o una aplicación remota iniciada en la espera.
                if (!guards.hasSession() || guards.isApplyingRemote() || guards.isPaused()) return false;

                if (generationAtStart !== _purgeGeneration || !canDrainOwner() || readCloudOperationRecovery(ownerStamp().ownerUid) || isCloudOperationEpochStale(ownerStamp().ownerUid)) return false;
                const canContinue = () => generationAtStart === _purgeGeneration
                    && canDrainOwner() && !readCloudOperationRecovery(ownerStamp().ownerUid) && !isCloudOperationEpochStale(ownerStamp().ownerUid) && guards.hasSession() && !guards.isPaused() && !guards.isApplyingRemote();
                const all = await _getAll();
                const pending = all
                    .filter(e => e && e.status === 'pending' && !isProtectedPrimaryIntent(e))
                    .sort((a, b) => (a.key || 0) - (b.key || 0));

                // Subida agrupada: fechas de asistencia consecutivas en la cola
                // viajan en una sola transacción, en su lugar de la cola. Si el
                // lote falla, esas entradas siguen el camino normal de a una,
                // así el reintento y el error quedan en la fecha que falla.
                if (!canContinue()) return false;
                cancelRetry();
                let retryOneByOneUntil = -1;
                for (let index = 0; index < pending.length; index++) {
                    // JD-F5: si hubo una purga desde que arrancó este flush, la
                    // lista en memoria es stale — cortar sin subir nada más.
                    if (!canContinue()) break;
                    const entry = pending[index];
                    if (entry.retryAt > Date.now()) {
                        scheduleRetry(entry.retryAt, guards, generationAtStart);
                        break;
                    }
                    const group = index > retryOneByOneUntil ? _dailyBatchAt(pending, index, guards) : [];
                    if (group.length >= 2) {
                        try {
                            await guards.saveDailyBatch(group.map(e => ({
                                dateKey: e.dateKey, records: e.records, scope: e.scope || null
                            })));
                        } catch (err) {
                            // La sesión puede cambiar mientras responde el lote.
                            if (!canContinue()) break;
                            console.warn(`⚠️ Subida agrupada de ${group.length} fecha(s) falló; se reintenta fecha por fecha:`, err);
                            retryOneByOneUntil = index + group.length - 1;
                        }
                        if (retryOneByOneUntil < index) {
                            for (const e of group) {
                                if (!canContinue()) return false;
                                try {
                                    if(await indexedDBService.delete(OUTBOX,e.key)===false){
                                        if(canContinue())scheduleRetry(Date.now()+5000,guards,generationAtStart);
                                        return false;
                                    }
                                }
                                catch (error) {
                                    if (canContinue()) {
                                        guards.onCloudResult(false,error,e);
                                        scheduleRetry(Date.now()+5000,guards,generationAtStart);
                                    }
                                    return false;
                                }
                                if (canContinue()) guards.onCloudResult(true, null, e);
                            }
                            index += group.length - 1;
                            continue;
                        }
                    }

                    const cloudCall = _resolveCloudCall(entry, guards, canContinue);
                    if (!cloudCall) continue; // diferido (watermark/schemaVersion) — no es un fallo

                    try {
                        const outcome=await cloudCall();
                        if (outcome===INCOMPLETE_CLOUD_CALL) {
                            // No error, no attempt consumed, no successful ack.
                            // When the transient pause already cleared, use
                            // the existing retry timer; otherwise normal
                            // connection/resume lifecycle will drain later.
                            if (canContinue()) scheduleRetry(Date.now()+5000,guards,generationAtStart);
                            break;
                        }
                        if (!canContinue()) break;
                        if (entry.kind === 'payrollClosureBundle' && entry.revision) {
                            const removed = await indexedDBService.atomicMutate(OUTBOX, entry.key, current => {
                                const same = canContinue() && !isProtectedPrimaryIntent(current) && current?.revision === entry.revision
                                    && current.ownerUid === entry.ownerUid;
                                return {write:false, remove:same, value:same};
                            });
                            if (!removed) {
                                if (canContinue()) scheduleRetry(Date.now()+5000, guards, generationAtStart);
                                break;
                            }
                        } else {
                            if(await indexedDBService.delete(OUTBOX,entry.key)===false){
                                if(canContinue())scheduleRetry(Date.now()+5000,guards,generationAtStart);
                                break;
                            }
                            if (!canContinue()) break;
                        }
                        // El 3er argumento (entry) es sólo CONTEXTO para que el caller
                        // decida qué hacer según el `kind` — MainSyncStore no conoce esa
                        // lógica de negocio (toasts, eventos de UI), sólo la reenvía.
                        guards.onCloudResult(true, null, entry);
                    } catch (err) {
                        // ☠️ M2 (mismo criterio que PettyCashStore): cada fallo suma un
                        // intento y guarda lastError. Un error PERMANENTE (permisos,
                        // argumento inválido) dead-letterea de inmediato sin gastar los
                        // MAX_FLUSH_ATTEMPTS — nunca se va a resolver reintentando.
                        if (!canContinue()) break;
                        guards.onCloudResult(false, err, entry);
                        // R2-5 (ronda 2): si hubo una purga mientras esta entrada
                        // estaba en vuelo, NO re-escribirla — el update la
                        // resucitaría en el store recién vaciado y el próximo
                        // flush subiría exactamente lo que la purga debía impedir.
                        if (generationAtStart !== _purgeGeneration) break;
                        const next = nextEntryState(entry, err, MAX_FLUSH_ATTEMPTS);
                        if (entry.ownerUid) {
                            next.retryAt = next.status === 'pending'
                                ? Date.now() + retryDelays[next.attempts - 1] : 0;
                            const saved = await indexedDBService.atomicMutate(OUTBOX, entry.key, current => {
                                if (!canContinue() || !current || isProtectedPrimaryIntent(current) || current.status !== 'pending' ||
                                    current.ownerUid !== entry.ownerUid || current.ts !== entry.ts || current.revision !== entry.revision) {
                                    return {write:false, value:null};
                                }
                                return {write:true, value:{...current, ...next}};
                            });
                            if (!saved) {
                                if (canContinue()) scheduleRetry(Date.now()+5000, guards, generationAtStart);
                                break;
                            }
                            if (saved.retryAt) scheduleRetry(saved.retryAt, guards, generationAtStart);
                        } else {
                            await indexedDBService.update(OUTBOX, { ...entry, ...next });
                        }
                        if (next.status === 'dead') continue; // envenenada: la cola sigue con la próxima
                        break; // fallo transitorio: cortar el ciclo para no martillar la red
                    }
                }
                return true;
            });
        } finally {
            _flushing = false;
            notifyQueueChange();
        }
    },

    /** ¿Cuántas escrituras quedan pendientes? (para UI/diagnóstico) */
    async pendingCount() {
        const all = await _getMatching(ownerStamp(), 'status', ['pending']);
        return all.filter(e => e && e.status === 'pending').length;
    },

    /** ¿Cuántas entradas quedaron muertas (descartadas tras N intentos o permanentes)? */
    async deadCount() {
        const all = await _getMatching(ownerStamp(), 'status', ['dead']);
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
        // Una fecha sin dueño verificable tampoco se puede descartar.
        const all = (await _readMatching('kind', ['daily', PRIMARY_GENERATION_INTENT_KIND])).filter(e => !e?.ownerUid || belongsToDataset(e));
        const dates = new Set();
        for (const entry of all) {
            if (!entry || !['pending','dead'].includes(entry.status)) continue;
            const protectedRow=isProtectedPrimaryIntent(entry);
            let source=entry;
            if (entry.kind===PRIMARY_GENERATION_INTENT_KIND) {
                if (!isKnownPrimaryOriginalKind(entry.originalKind)||entry.originalEntry?.kind!==entry.originalKind)
                    throw Error('No se puede verificar la fecha de una operación protegida');
                source=entry.originalEntry;
            }
            if(source.kind!=='daily')continue;
            if(protectedRow&&!validProtectedDailyDate(source.dateKey))
                throw Error('No se puede verificar la fecha de una operación protegida');
            dates.add(source.dateKey);
        }
        return dates;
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
    async clearAll({explicitLocalWipe=false,cloudDownloadToken,protectFinancial=false}={}) {
        // JD-F5: incrementar la generación ANTES de limpiar, para que un flush
        // en vuelo corte su iteración stale aunque el clear tarde o falle.
        bumpGeneration();
        try {
            const cleared=protectFinancial?await indexedDBService.clearMainQueueForDataOperation({cloudDownloadToken}):explicitLocalWipe||cloudDownloadToken?await indexedDBService.clear(OUTBOX,{explicitLocalWipe,cloudDownloadToken}):await indexedDBService.clear(OUTBOX);
            return cleared!==false;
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
    async requeueDeadEntries() {
        const generation = _purgeGeneration;
        const all = await _getAll();
        let revived = 0;
        for (const e of all) {
            if (!e || e.status !== 'dead' || isProtectedPrimaryIntent(e)) continue;
            try {
                const reset = {status:'pending', attempts:0, lastError:null, retryAt:0};
                if (e.ownerUid) {
                    const saved = await indexedDBService.atomicMutate(OUTBOX, e.key, current => {
                        if (generation !== _purgeGeneration || !canDrainOwner() ||
                            isProtectedPrimaryIntent(current) || current?.status !== 'dead' || current.ownerUid !== e.ownerUid || current.ts !== e.ts || current.revision !== e.revision) {
                            return {write:false, value:null};
                        }
                        return {write:true, value:{...current, ...reset}};
                    });
                    if (!saved) continue;
                } else {
                    await indexedDBService.update(OUTBOX, {...e, ...reset});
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
