import {collectPositionReferences,samePositionSnapshot,samePositionTerms} from './PositionPurgeSafety.js';
import {captureWriterAuth,_isCapturedAuthCurrent} from './WriterAuthContext.js';
import {payrollPaymentEvidence,assertPayrollPaymentEvidence} from '../features/payroll/PayrollClosureMerge.js';
import {createRestorePlan,inspectRestorePlan} from './RestorePlan.js';
import {getLocalOwnerUid} from './LocalDataOwner.js';
import { preparePettyCashBackupForRestore, sanitizePettyCashForSnapshot } from './SnapshotSanitizer.js';
import { sameMigrationCopy } from './SchemaMigration.js';
import { payrollClosureRestoreOptions, resolveRestoredPayrollClosure } from '../features/payroll/PayrollClosureBackup.js';
/**
 * 💾 INDEXEDDB SERVICE
 * Módulo para gestionar la base de datos local y asegurar integridad de datos.
 */

import { Notification } from '../components/Notification.js';
import { computeSaveStatsExtras } from './SaveStatsExtras.js';
import { dedupKeyForRecord } from './RecordKey.js';
import { captureEntityProjectScope, effectiveProjectId, DEFAULT_PROJECT_LS_KEY } from '../features/projects/EntityProjectScope.js';
import {
    deleteEmployeePhotoCache,
    ensureEmployeePhotoStore,
    getEmployeePhotoCache,
    listEmployeePhotosCache,
    putEmployeePhotoCache
} from './EmployeePhotoCache.js';

// ⏱️ Cotas de apertura de la base de datos.
// Sin límite de tiempo, un open bloqueado por otra ventana/pestaña que retiene
// una conexión vieja durante un upgrade de versión puede quedar pendiente para
// siempre: el boot (que espera init() vía loadApplicationData) se cuelga, el
// listener de auth nunca se registra y el usuario aparece deslogueado y sin
// datos con la consola limpia. Acotamos la apertura y rechazamos con errores
// tipados para que app.js pueda mostrar un diálogo accionable.
export const IDB_OPEN_TIMEOUT_MS = 8000;
export const IDB_BLOCKED_GRACE_MS = 4000;

// Unowned rows are ambiguous, not evidence that the current owner can
// discard them. Explicitly foreign rows never authorize/block this owner.
function hasCompetingRestoreWrite(rows,row,store,id){
    return rows.some(other=>other.key!==row.key&&(!other.ownerUid||other.ownerUid===row.ownerUid)&&
        ['pending','dead'].includes(other.status)&&(store==='employees'?
            (other.employees||[]).some(e=>String(e.id)===String(id))||
                (other.kind==='delete'&&other.entity==='employee'&&String(other.id)===String(id)):
            ['payrollClosure','payrollClosureBundle','payrollRecoveredClosure','restorePayroll'].includes(other.kind)&&
                String(other.closureId??other.closure?.id)===String(id)));
}

// Protect durable records, not the unadmitted candidate payload. Match
// attendance by business identity as well as primary key (legacy aliases).
function protectedRestoreRecords(rows,storeName,owner){
    const keys=new Set(),identities=new Set(),dates=new Set();
    const attendanceIdentity=record=>JSON.stringify([String(record?.employeeId??''),String(record?.date??'')]);
    for(const row of rows){
        if(!row.restoreId||!['pending','dead'].includes(row.status)||(owner&&row.ownerUid&&row.ownerUid!==owner))continue;
        if(row.kind==='entities'&&['employees','positions','leaders'].includes(storeName)){
            for(const item of row[storeName]||[])keys.add(String(item.id));
        }else if(row.kind==='daily'&&storeName==='attendance'){
            for(const [key,item] of Object.entries(row.records||{})){
                keys.add(key);identities.add(attendanceIdentity(item));
                if(typeof item?.date==='string'&&item.date)dates.add(item.date);
            }
        }else if(storeName==='settings'&&['settings','mirror'].includes(row.kind))keys.add('app');
    }
    const matches=record=>keys.has(String(storeName==='attendance'||storeName==='settings'?record.key:record.id))||
        (storeName==='attendance'&&identities.has(attendanceIdentity(record)));
    matches.active=keys.size>0||identities.size>0;
    matches.keys=keys;matches.dates=dates;
    return matches;
}

// A withheld day is admitted atomically: only missing or identical rows.
// Compare business content separately from the local primary key and
// recovery-protection marker; never clear an existing protection marker.
function inspectWithheldAttendance(tx,all,row,allowMissing,verify,onReady,onError){
    const entries=Object.entries(row.records||{});
    if(!row.dateKey||!entries.length||!row.scope||row.scope.enabled&&(!row.scope.projectId||!Object.hasOwn(row.scope,'defaultProjectId')))return;
    const ids=new Set(entries.map(([,record])=>String(record?.employeeId??'')));
    if(ids.has('')||entries.some(([key,record])=>!key||record?.date!==row.dateKey||
        (record.key!==undefined&&record.key!==key)||
        (row.scope.enabled&&effectiveProjectId(record,row.scope)!==row.scope.projectId)))return;
    const competing=all.some(other=>other.key!==row.key&&(!other.ownerUid||other.ownerUid===row.ownerUid)&&
        ['pending','dead'].includes(other.status)&&other.kind==='daily'&&other.dateKey===row.dateKey&&
        (!other.scope?.enabled||!row.scope.enabled||!other.scope.projectId||other.scope.projectId===row.scope.projectId||
            entries.some(([key])=>Object.hasOwn(other.records||{},key))));
    if(competing||[...ids].some(id=>hasCompetingRestoreWrite(all,row,'employees',id)))return;
    const clean=record=>{const {key,recoveryProtected,...content}=record;return content;};
    const originals=Object.create(null),writes=[];
    const checked=fn=>()=>{try{if(verify())fn();}catch(error){onError(error);}};
    const employees=tx.objectStore('employees'),attendance=tx.objectStore('attendance');
    const people=employees.getAll();
    people.onsuccess=checked(()=>{
        for(const id of ids){
            const matches=people.result.filter(e=>String(e.id)===id);
            if(matches.length!==1||Number.isFinite(matches[0].deletedAt)||
                (row.scope.enabled&&effectiveProjectId(matches[0],row.scope)!==row.scope.projectId))return;
        }
        const next=index=>{
            if(index===entries.length){onReady(originals,writes);return;}
            const [key,record]=entries[index],read=attendance.get(key);
            read.onsuccess=checked(()=>{
                const existing=read.result;
                if(!existing&&!allowMissing)return;
                if(existing&&(!sameMigrationCopy(clean(existing),clean(record))||(!allowMissing&&record.recoveryProtected===true&&existing.recoveryProtected!==true)))return;
                originals[key]=existing??null;
                if(!existing)writes.push({...record,key});
                else if(record.recoveryProtected===true&&existing.recoveryProtected!==true)writes.push({...existing,recoveryProtected:true});
                next(index+1);
            });
        };
        next(0);
    });
}

// Recovery-protection metadata lives beside app settings under a separate key.
// It is not part of state.settings and therefore is neither UI configuration
// nor ordinary cloud settings. FULL replacement writes it atomically with the
// restored dataset; ordinary saves update only key:'app' and leave it intact.
export const ATTENDANCE_RECOVERY_PROTECTION_KEY = 'attendanceRecoveryProtection';

const SAVE_STATE_OWNED_STORES = new Set([
    'employees', 'positions', 'leaders', 'attendance', 'settings'
]);

function isSaveStateOwnedStore(storeName) {
    return SAVE_STATE_OWNED_STORES.has(storeName);
}

export class IndexedDBService {
    constructor(dbName = 'attendance-app-db', version = 22) {
        this.dbName = dbName;
        this.version = version;
        this.db = null;
        this.isInitialized = false;
        this._epochFlightGuard = null;
        this._fullReplacementTxInFlight = false;
    }

    /** 🌐 Verificar soporte de navegador */
    isSupported() {
        return !!(window.indexedDB || window.mozIndexedDB || window.webkitIndexedDB || window.msIndexedDB);
    }

    // Inicializar base de datos
    async init() {
        if (this.isInitialized) return this.db;

        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, this.version);
            let settled = false;
            let openTimer = null;
            let blockedTimer = null;

            // Limpieza centralizada de timers: sin esto quedan timers vivos tras
            // un settle temprano (éxito/error rápido) y un rechazo tardío podría
            // dispararse sobre una promesa ya resuelta.
            const clearOpenTimers = () => {
                if (openTimer !== null) clearTimeout(openTimer);
                if (blockedTimer !== null) clearTimeout(blockedTimer);
                openTimer = null;
                blockedTimer = null;
            };

            // ⏱️ Cota global del open: algunos navegadores dejan indexedDB.open
            // pendiente indefinidamente si otra ventana oculta retiene una
            // conexión vieja durante un upgrade de versión, sin disparar ni
            // blocked ni error. Rechazamos con error tipado para no colgar el
            // boot y dejarle a app.js la señal para mostrar el diálogo accionable.
            openTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                clearOpenTimers();
                try { if (request.cancel) request.cancel(); } catch (_) { /* noop: nunca lanzar desde el timer */ }
                const timeoutError = new Error(
                    `IndexedDB tardó más de ${IDB_OPEN_TIMEOUT_MS} ms en abrir. El almacenamiento local no responde.`
                );
                timeoutError.name = 'IndexedDBOpenTimeoutError';
                console.error('❌ IndexedDB: timeout al abrir la base de datos.', timeoutError);
                reject(timeoutError);
            }, IDB_OPEN_TIMEOUT_MS);

            request.onerror = () => {
                if (settled) return;
                settled = true;
                clearOpenTimers();
                console.error('❌ Error al abrir IndexedDB:', request.error);
                reject(request.error);
            };

            request.onblocked = () => {
                console.warn('⚠️ Upgrade de IndexedDB bloqueado: cierra otras pestañas de la app para completar la actualización.');
                // Avisar al usuario: sin cerrar la otra pestaña el upgrade no avanza
                // y el boot (que espera init()) puede quedar colgado.
                try {
                    Notification?.warning?.('Hay otra pestaña de la app abierta. Ciérrala para completar la actualización de la base de datos.');
                } catch (_) { /* Notification puede no estar disponible en algunos entornos */ }
                // Gracia corta: si el bloqueo sigue pasado ese margen, rechazamos
                // con error tipado en lugar de dejar la promesa pendiente para
                // siempre. onblocked puede dispararse más de una vez: el timer de
                // gracia se programa sólo la primera vez.
                if (blockedTimer !== null) return;
                blockedTimer = setTimeout(() => {
                    if (settled) return;
                    settled = true;
                    clearOpenTimers();
                    const blockedError = new Error(
                        'La apertura del almacenamiento local está bloqueada por otra ventana o pestaña de la aplicación. Cerrá todas las ventanas o pestañas de la app y volvé a abrir.'
                    );
                    blockedError.name = 'IndexedDBOpenBlockedError';
                    console.error('❌ IndexedDB: apertura bloqueada por otra ventana/pestaña.', blockedError);
                    reject(blockedError);
                }, IDB_BLOCKED_GRACE_MS);
            };

            request.onsuccess = () => {
                settled = true;
                clearOpenTimers();
                this.db = request.result;
                this.isInitialized = true;
                // 🔧 Si OTRA pestaña dispara un upgrade de versión (p.ej. v10→v11),
                // esta conexión abierta lo bloquearía indefinidamente y colgaría el
                // boot de la otra pestaña. onversionchange nos avisa: cerramos esta
                // conexión para cederle el paso, en vez de colgar ambas.
                this.db.onversionchange = () => {
                    console.warn('🔧 IndexedDB: otra pestaña solicitó un upgrade; cerrando esta conexión para no bloquearlo.');
                    try { this.db.close(); } catch (_) { /* noop */ }
                    this.db = null;
                    this.isInitialized = false;
                };
                resolve(this.db);
            };

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                const transaction = event.target.transaction;

                // Store: Empleados
                if (!db.objectStoreNames.contains('employees')) {
                    const empStore = db.createObjectStore('employees', { keyPath: 'id' });
                    empStore.createIndex('number', 'number', { unique: false });
                    empStore.createIndex('active', 'active', { unique: false });
                    empStore.createIndex('name', 'name', { unique: false });
                } else {
                    const empStore = transaction.objectStore('employees');
                    // Actualizar índice para que NO sea único (v8)
                    if (empStore.indexNames.contains('number')) {
                        const idx = empStore.index('number');
                        if (idx.unique) {
                            empStore.deleteIndex('number');
                            empStore.createIndex('number', 'number', { unique: false });
                        }
                    } else {
                        empStore.createIndex('number', 'number', { unique: false });
                    }
                }

                // Store: Posiciones
                if (!db.objectStoreNames.contains('positions')) {
                    const posStore = db.createObjectStore('positions', { keyPath: 'id' });
                    posStore.createIndex('name', 'name', { unique: false });
                }

                // Store: Líderes
                if (!db.objectStoreNames.contains('leaders')) {
                    const leadStore = db.createObjectStore('leaders', { keyPath: 'id' });
                    leadStore.createIndex('number', 'number', { unique: false });
                } else {
                    const leadStore = transaction.objectStore('leaders');
                    if (leadStore.indexNames.contains('code')) {
                        leadStore.deleteIndex('code');
                    }
                    // Actualizar índice para que NO sea único (v8)
                    if (leadStore.indexNames.contains('number')) {
                        const idx = leadStore.index('number');
                        if (idx.unique) {
                            leadStore.deleteIndex('number');
                            leadStore.createIndex('number', 'number', { unique: false });
                        }
                    } else {
                        leadStore.createIndex('number', 'number', { unique: false });
                    }
                }

                // Store: Asistencia
                if (!db.objectStoreNames.contains('attendance')) {
                    const attStore = db.createObjectStore('attendance', { keyPath: 'key' });
                    attStore.createIndex('employeeId', 'employeeId', { unique: false });
                    attStore.createIndex('date', 'date', { unique: false });
                    attStore.createIndex('employeeDate', ['employeeId', 'date'], { unique: true });
                }

                // Store: Settings
                if (!db.objectStoreNames.contains('settings')) {
                    db.createObjectStore('settings', { keyPath: 'key' });
                }

                // Store: Cola de sincronización
                if (!db.objectStoreNames.contains('sync_queue')) {
                    const syncStore = db.createObjectStore('sync_queue', { keyPath: 'id', autoIncrement: true });
                    syncStore.createIndex('status', 'status', { unique: false });
                    syncStore.createIndex('timestamp', 'timestamp', { unique: false });
                }

                // Store: Comprobantes de caja chica (v9) — foto local (data URL)
                // por txId, en cola para subir a Supabase vía n8n.
                if (!db.objectStoreNames.contains('pettyCashReceipts')) {
                    const rcStore = db.createObjectStore('pettyCashReceipts', { keyPath: 'txId' });
                    rcStore.createIndex('status', 'status', { unique: false });
                }

                // Stores: Caja chica datos (v10) — proyectos/periodos/movimientos
                // ahora viven en IndexedDB (no en localStorage) + outbox de
                // escrituras pendientes para no perder cambios hechos offline.
                if (!db.objectStoreNames.contains('pettyCashProjects')) {
                    db.createObjectStore('pettyCashProjects', { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains('pettyCashPeriods')) {
                    const pStore = db.createObjectStore('pettyCashPeriods', { keyPath: 'id' });
                    pStore.createIndex('projectId', 'projectId', { unique: false });
                }
                if (!db.objectStoreNames.contains('pettyCashMovements')) {
                    const mStore = db.createObjectStore('pettyCashMovements', { keyPath: 'id' });
                    mStore.createIndex('periodId', 'periodId', { unique: false });
                }
                if (!db.objectStoreNames.contains('pettyCashOutbox')) {
                    const oStore = db.createObjectStore('pettyCashOutbox', { keyPath: 'key', autoIncrement: true });
                    oStore.createIndex('status', 'status', { unique: false });
                }
                // Store: espejo privado de movimientos en Supabase (v13).
                // Usa el id del movimiento como clave para compactar múltiples
                // ediciones offline y conservar únicamente la operación final.
                if (!db.objectStoreNames.contains('pettyCashMirrorOutbox')) {
                    const mirrorStore = db.createObjectStore('pettyCashMirrorOutbox', { keyPath: 'id' });
                    mirrorStore.createIndex('status', 'status', { unique: false });
                }

                // Store: Outbox de sincronización principal (v11) — mirror snapshot,
                // asistencia diaria y cloud-deletes en cola durable con dead-lettering.
                // NO reutiliza sync_queue (keyPath 'id') porque saveState({clearFirst})
                // lo BORRA en cada restore/demo/cuenta-nueva. Espeja pettyCashOutbox.
                if (!db.objectStoreNames.contains('mainSyncOutbox')) {
                    const mStore = db.createObjectStore('mainSyncOutbox', { keyPath: 'key', autoIncrement: true });
                    mStore.createIndex('status', 'status', { unique: false });
                    mStore.createIndex('kind', 'kind', { unique: false });
                }

                // Store: leases de coordinación entre pestañas (v12). Las
                // transacciones readwrite de IndexedDB son seriales entre tabs,
                // por lo que la adquisición es un compare-and-set atómico.
                if (!db.objectStoreNames.contains('syncLocks')) {
                    db.createObjectStore('syncLocks', { keyPath: 'name' });
                }

                // Stores locales y aislados del importador Mini (v14).
                if (!db.objectStoreNames.contains('miniAttendanceAliases')) {
                    const aliasStore = db.createObjectStore('miniAttendanceAliases', { keyPath: 'aliasId' });
                    aliasStore.createIndex('scopeKey', 'scopeKey', { unique: false });
                    aliasStore.createIndex('targetEmployeeId', 'targetEmployeeId', { unique: false });
                    aliasStore.createIndex('active', 'active', { unique: false });
                }
                if (!db.objectStoreNames.contains('miniAttendanceAliasAudit')) {
                    const auditStore = db.createObjectStore('miniAttendanceAliasAudit', { keyPath: 'auditId' });
                    auditStore.createIndex('aliasId', 'aliasId', { unique: false });
                    auditStore.createIndex('scopeKey', 'scopeKey', { unique: false });
                    auditStore.createIndex('eventType', 'eventType', { unique: false });
                }
                if (!db.objectStoreNames.contains('miniAttendanceInbox')) {
                    const inboxStore = db.createObjectStore('miniAttendanceInbox', { keyPath: 'eventId' });
                    inboxStore.createIndex('status', 'status', { unique: false });
                    inboxStore.createIndex('scopeKey', 'scopeKey', { unique: false });
                    inboxStore.createIndex('receivedAt', 'receivedAt', { unique: false });
                }

                // Store: cierres históricos de Nómina (v15). Vive fuera del
                // estado global para no reescribir todo el historial en cada save.
                if (!db.objectStoreNames.contains('payrollClosures')) {
                    const closureStore = db.createObjectStore('payrollClosures', { keyPath: 'id' });
                    closureStore.createIndex('periodKey', 'periodKey', { unique: false });
                    closureStore.createIndex('closedAtId', ['closedAt', 'id'], { unique: false });
                    closureStore.createIndex(
                        'statusClosedAtId',
                        ['status', 'closedAt', 'id'],
                        { unique: false }
                    );
                    closureStore.createIndex('projectId', 'projectId', { unique: false });
                    closureStore.createIndex('projectClosedAtId', ['projectId', 'closedAt', 'id'], { unique: false });
                    closureStore.createIndex('projectStatusClosedAtId', ['projectId', 'status', 'closedAt', 'id'], { unique: false });
                } else if (event.oldVersion < 20) {
                    const closureStore = transaction.objectStore('payrollClosures');
                    if (!closureStore.indexNames.contains('projectId')) {
                        closureStore.createIndex('projectId', 'projectId', { unique: false });
                    }
                    if (!closureStore.indexNames.contains('projectClosedAtId')) {
                        closureStore.createIndex('projectClosedAtId', ['projectId', 'closedAt', 'id'], { unique: false });
                    }
                    if (!closureStore.indexNames.contains('projectStatusClosedAtId')) {
                        closureStore.createIndex('projectStatusClosedAtId', ['projectId', 'status', 'closedAt', 'id'], { unique: false });
                    }
                }

                // Store: employee avatar binaries (v16). It is intentionally
                // separate from employee state and petty-cash receipts.
                ensureEmployeePhotoStore(db);

                // Store: proyectos oficiales (v17, F1.1) — entidad raíz del
                // modelo multiproyecto (F0.3). Local-first en este slice:
                // sin outbox ni publicación cloud.
                if (!db.objectStoreNames.contains('projects')) {
                    db.createObjectStore('projects', { keyPath: 'id' });
                }

                // Store: payroll configs por proyecto (v18, F1.6-A2) — config
                // operativa/económica versionada por projectId canónico.
                // Local-only en A2 (sin outbox ni publicación cloud).
                if (!db.objectStoreNames.contains('projectPayrollConfigs')) {
                    db.createObjectStore('projectPayrollConfigs', { keyPath: 'projectId' });
                }

                // Store: inbox para attendance-submission/v1 (v21, F3.4) —
                // recepciones pendientes de Mini hacia SA, transporte-neutral.
                if (!db.objectStoreNames.contains('attendanceSubmissionInbox')) {
                    const inboxStore = db.createObjectStore('attendanceSubmissionInbox', { keyPath: 'key' });
                    inboxStore.createIndex('status', 'status', { unique: false });
                    inboxStore.createIndex('saProjectId', 'saProjectId', { unique: false });
                    inboxStore.createIndex('workDate', 'workDate', { unique: false });
                    inboxStore.createIndex('receivedAt', 'receivedAt', { unique: false });
                }


                // Store: progreso y versiones revisadas de consolidación Mini↔Mini (v22).
                // Vive separado del inbox raw: descartar/recrear un consolidado jamás
                // elimina ni reescribe attendanceSubmissionInbox.
                if (!db.objectStoreNames.contains('miniAttendanceConsolidations')) {
                    const consolidationStore = db.createObjectStore('miniAttendanceConsolidations', { keyPath: 'key' });
                    consolidationStore.createIndex('saProjectId', 'saProjectId', { unique: false });
                    consolidationStore.createIndex('status', 'status', { unique: false });
                    consolidationStore.createIndex('updatedAt', 'updatedAt', { unique: false });
                    consolidationStore.createIndex('projectStatus', ['saProjectId', 'status'], { unique: false });
                }
            };
        });
    }

    async update(storeName, data) {
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return undefined;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return undefined;
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readwrite');
            const store = transaction.objectStore(storeName);
            const request = store.put(this._serializeForIDB(data));
            if(storeName==='mainSyncOutbox'){
                transaction.oncomplete=()=>resolve(request.result);
                transaction.onabort=transaction.onerror=()=>reject(transaction.error||new Error('Outbox transaction failed'));
            }else request.onsuccess = () => resolve(request.result);
            request.onerror = () => {
                console.error(`❌ Error en put (${storeName}):`, request.error);
                reject(request.error || new Error('Error en solicitud IndexedDB (request.error es null)'));
            };
        });
    }

    // The previous rows and their replacement are one local transaction.
    // A serialization, cursor, quota or commit failure rolls everything back.
    async replacePendingOutbox(entry, canReplace, batch=null) {
        if(batch)return this.enqueueRestoreBatch(entry,batch.ownerUid,batch.restoreId,batch.localMutation);
        await this.init();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction('mainSyncOutbox','readwrite');
            const store=tx.objectStore('mainSyncOutbox');
            let key,failure;
            tx.oncomplete=()=>resolve(key);
            tx.onabort=tx.onerror=()=>reject(failure||tx.error||new Error('Outbox replacement failed'));
            let value;
            try{value=this._serializeForIDB(entry);}
            catch(error){failure=error;tx.abort();return;}
            const scan=store.openCursor();
            scan.onsuccess=()=>{
                try{
                    const cursor=scan.result;
                    if(cursor){
                        if(canReplace(cursor.value,value))cursor.delete();
                        cursor.continue();
                    }else{
                        const write=store.add(value);
                        write.onsuccess=()=>{key=write.result;};
                    }
                }catch(error){failure=error;tx.abort();}
            };
        });
    }

    // Restore admission is atomic across all its planned outbox rows.
    // ACKs replace the row with a small receipt in the same transaction.
    _withRestoreDependencies(rows){
        return createRestorePlan(rows);
    }

    async enqueueRestoreBatch(rows,ownerUid,restoreId,localMutation=null){
        if(!ownerUid||!restoreId||!Array.isArray(rows)||!rows.length)throw new TypeError('Invalid restore batch');
        rows=this._withRestoreDependencies(rows);
        if(localMutation){
            const result=await this.saveRestoreMainState(localMutation.state,{...localMutation.options,
                restoreAdmission:{rows,ownerUid,restoreId}});
            return result.admission;
        }
        await this.init();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction('mainSyncOutbox','readwrite');
            const store=tx.objectStore('mainSyncOutbox');
            const keys=new Array(rows.length);
            let failure;
            tx.oncomplete=()=>resolve({restoreId,keys});
            tx.onabort=tx.onerror=()=>reject(failure||tx.error||Error('Restore admission failed'));
            try{
                rows.forEach((row,index)=>{
                    const req=store.add(this._serializeForIDB({...row,ownerUid,restoreId,restoreIndex:index,restoreCount:rows.length,status:'pending'}));
                    req.onsuccess=()=>{keys[index]=req.result;};
                });
            }catch(error){failure=error;tx.abort();}
        });
    }

    // A decision records intent, never an upload ACK. Resume only if an
    // external reconciliation already established the exact local revision,
    // or a withheld new closure is safe to admit with verified dependencies.
    // Never replace an incompatible financial record here.
    async recordRestoreDecision(operationId,index,ownerUid,expectedVersion,decision,reason,ensureCurrent){
        if(!ownerUid||!operationId||!Number.isInteger(index)||!Number.isInteger(expectedVersion)||
            !['defer','exclude','resume-exact','reopen'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>1000||
            typeof ensureCurrent!=='function'||!ensureCurrent())return false;
        await this.init();
        if(!ensureCurrent())return false;
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(['mainSyncOutbox','employees','payrollClosures','attendance','settings','projects'],'readwrite');
            const outbox=tx.objectStore('mainSyncOutbox');
            let applied=false,failure;
            const current=()=>ensureCurrent()&&getLocalOwnerUid()===ownerUid;
            const abort=error=>{failure=error;try{tx.abort();}catch(_){}};
            tx.oncomplete=()=>resolve(applied);
            tx.onabort=tx.onerror=()=>reject(failure||tx.error||Error('No se guardó la decisión de recuperación.'));
            const read=outbox.getAll();
            read.onsuccess=()=>{
                try{
                    if(!current())return;
                    const plan=inspectRestorePlan(read.result.filter(row=>row.restoreId===operationId),ownerUid,operationId);
                    const row=plan?.byIndex.get(index),evidence=row?.restoreConflictEvidence;
                    if(decision==='reopen'){
                        if(!row||row.status!=='pending'||row.started||row.restoreLocalConflict||
                            row.restoreDecision?.kind!=='resume-exact'||evidence?.version!==expectedVersion||
                            row.kind!=='entities'||row.employees?.length!==1||row.restoreResolution?.store!=='employees'||
                            !this._sameOutboxRevision(row.employees[0],row.restoreResolution.candidate))return;
                        const candidate=row.employees[0],local=tx.objectStore('employees').get(candidate.id);
                        local.onsuccess=()=>{
                            try{
                                if(!current()||this._sameOutboxRevision(local.result,candidate))return;
                                const {restoreResolution,...retained}=row;
                                outbox.put(this._serializeForIDB({...retained,status:'dead',restoreLocalConflict:true,
                                    lastError:'La revisión local cambió antes de publicar.',restoreFailureCode:null,
                                    restoreConflictEvidence:{reason:'employee-revision',version:expectedVersion+1,original:local.result??null},
                                    restoreResolutionHistory:[...(row.restoreResolutionHistory||[]),restoreResolution],
                                    restoreDecisionHistory:[...(row.restoreDecisionHistory||[]),row.restoreDecision],
                                    restoreDecision:{kind:decision,reason:reason.trim(),at:Date.now(),by:ownerUid,reviewedVersion:expectedVersion}}));
                                applied=true;
                            }catch(error){abort(error);}
                        };
                        return;
                    }
                    if(!row||row.status!=='dead'||!row.restoreLocalConflict||row.started||
                        evidence?.version!==expectedVersion||row.restoreDecision?.kind==='exclude')return;
                    const employee=row.kind==='entities'&&row.employees?.length===1&&
                        ['employee-revision','pending-employee'].includes(evidence.reason)?row.employees[0]:null;
                    const closure=row.kind==='restorePayroll'&&(evidence.reason==='closure-revision'||(decision==='resume-exact'&&evidence.reason==='dependent-employee'))?row.closure:null;
                    if(row.kind==='daily'&&evidence.reason==='dependent-employee'&&decision==='resume-exact'){
                        if(plan.deps.get(index).some(i=>plan.byIndex.get(i).status!=='confirmed'))return;
                        const admit=()=>{
                            inspectWithheldAttendance(tx,read.result,row,true,current,(originals,writes)=>{
                                const protectedRead=tx.objectStore('settings').get(ATTENDANCE_RECOVERY_PROTECTION_KEY);
                                protectedRead.onsuccess=()=>{
                                    try{
                                        if(!current())return;
                                        const protectedKeys=new Set(protectedRead.result?.recordKeys||[]);
                                        for(const item of writes)tx.objectStore('attendance').put(this._serializeForIDB({...item,
                                            ...(protectedKeys.has(item.key)||item.recoveryProtected?{recoveryProtected:true}:{})}));
                                        outbox.put(this._serializeForIDB({...row,status:'pending',attempts:0,lastError:null,restoreFailureCode:null,restoreLocalConflict:false,
                                            restoreConflictEvidence:{...evidence,version:expectedVersion+1},
                                            restoreDecisionHistory:[...(row.restoreDecisionHistory||[]),...(row.restoreDecision?[row.restoreDecision]:[])],
                                            restoreDecision:{kind:decision,reason:reason.trim(),at:Date.now(),by:ownerUid,reviewedVersion:expectedVersion},
                                            restoreResolution:{store:'attendance',original:originals,candidate:row.records}}));
                                        applied=true;
                                    }catch(error){abort(error);}
                                };
                            },abort);
                        };
                        if(row.scope?.enabled){
                            const project=tx.objectStore('projects').get(row.scope.projectId);
                            project.onsuccess=()=>{try{if(current()&&project.result)admit();}catch(error){abort(error);}};
                        }else admit();
                        return;
                    }
                    if(!employee&&!closure)return;
                    const local=tx.objectStore(employee?'employees':'payrollClosures').get((employee||closure).id);
                    local.onsuccess=()=>{
                        try{
                            if(!current())return;
                            const candidate=employee||closure;
                            const durable=local.result??null;
                            const saveDecision=(extra={})=>{
                                if(!current())return;
                                outbox.put(this._serializeForIDB({...row,...extra,
                                    restoreConflictEvidence:{...evidence,version:expectedVersion+1},
                                    restoreDecisionHistory:[...(row.restoreDecisionHistory||[]),...(row.restoreDecision?[row.restoreDecision]:[])],
                                    restoreDecision:{kind:decision,reason:reason.trim(),at:Date.now(),by:ownerUid,reviewedVersion:expectedVersion}}));
                                applied=true;
                            };
                            if(decision!=='resume-exact'){
                                if(sameMigrationCopy(durable,evidence.original))saveDecision();
                                return;
                            }
                            if(plan.deps.get(index).some(i=>plan.byIndex.get(i).status!=='confirmed'))return;
                            // Never turn a concurrent delete or another pending financial
                            // revision into an implicit approval of this candidate.
                            if(hasCompetingRestoreWrite(read.result,row,employee?'employees':'payrollClosures',candidate.id))return;
                            const exact=this._sameOutboxRevision(durable,candidate);
                            const admitNewClosure=closure&&evidence.reason==='dependent-employee'&&durable===null&&evidence.original===null;
                            if(!exact&&!admitNewClosure)return;
                            const resume=()=>{
                                if(!current())return;
                                if(admitNewClosure){
                                    const merged=resolveRestoredPayrollClosure(null,closure);
                                    if(!this._sameOutboxRevision(merged.value,closure))return;
                                    tx.objectStore('payrollClosures').put(this._serializeForIDB(closure));
                                }
                                saveDecision({status:'pending',attempts:0,lastError:null,restoreFailureCode:null,restoreLocalConflict:false,
                                    restoreResolution:{store:employee?'employees':'payrollClosures',original:evidence.original,candidate}});
                            };
                            if(employee){resume();return;}
                            if(row.restoreEvidenceUnavailable||!Array.isArray(row.paymentEvidenceEmployees))return;
                            const people=tx.objectStore('employees').getAll();
                            people.onsuccess=()=>{
                                try{
                                    if(!current())return;
                                    const expected=payrollPaymentEvidence(closure,row.paymentEvidenceEmployees);
                                    for(const [id,refs] of expected){
                                        const matches=people.result.filter(e=>String(e.id)===id);
                                        if(matches.length!==1)return;
                                        assertPayrollPaymentEvidence(matches[0],refs);
                                        // Pending employee changes may invalidate the proof.
                                        if(hasCompetingRestoreWrite(read.result,row,'employees',id))return;
                                    }
                                    resume();
                                }catch(error){if(error?.code!=='failed-precondition')abort(error);}
                            };
                        }catch(error){abort(error);}
                    };
                }catch(error){abort(error);}
            };
        });
    }

    // Verification is repeatable by default for the operation API. Explicit
    // legacy consume retains its one-shot contract.
    async consumeRestoreReceipt(receipt,ownerUid){
        const keys=receipt?.keys;
        if(!ownerUid||!receipt?.restoreId||!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length)return false;
        await this.init();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(['mainSyncOutbox','pettyCashOutbox','pettyCashMirrorOutbox'],'readwrite');
            const store=tx.objectStore('mainSyncOutbox');
            let applied=false;
            tx.oncomplete=()=>resolve(applied);
            tx.onabort=tx.onerror=()=>reject(tx.error||Error('Restore receipt check failed'));
            const cash=tx.objectStore('pettyCashOutbox').getAll();
            cash.onsuccess=()=>{
                if(cash.result.some(row=>row.restoreId===receipt.restoreId))return;
                const mirror=tx.objectStore('pettyCashMirrorOutbox').getAll();
                mirror.onsuccess=()=>{
                    if(mirror.result.some(row=>row.restoreId===receipt.restoreId))return;
                    const all=store.getAll();
                    all.onsuccess=()=>{
                        const rows=all.result.filter(row=>row.restoreId===receipt.restoreId);
                        if(rows.length!==keys.length||!inspectRestorePlan(rows,ownerUid,receipt.restoreId))return;
                        rows.sort((a,b)=>a.restoreIndex-b.restoreIndex);
                        if(rows.some((row,index)=>row.key!==keys[index]||row.kind!=='restoreReceipt'||row.status!=='confirmed'||
                            row.ownerUid!==ownerUid||row.restoreIndex!==index||row.restoreCount!==keys.length))return;
                        if(!receipt.retainEvidence)for(const key of keys)store.delete(key);
                        applied=true;
                    };
                };
            };
        });
    }

    _ackOutboxRow(store,row){
        if(row.restoreId){
            store.put({key:row.key,kind:'restoreReceipt',status:'confirmed',ownerUid:row.ownerUid,
                restoreId:row.restoreId,restoreIndex:row.restoreIndex,restoreCount:row.restoreCount,
                ...(row.restorePlanVersion!==undefined?{restorePlanVersion:row.restorePlanVersion,restoreGroup:row.restoreGroup,
                    restoreDependencies:row.restoreDependencies}:{}),
                ...(row.restoreResolution?{restoreResolution:row.restoreResolution,restoreDecision:row.restoreDecision,
                    restoreDecisionHistory:row.restoreDecisionHistory||[],restoreResolutionHistory:row.restoreResolutionHistory||[],restoreConflictEvidence:row.restoreConflictEvidence}:{})});
        }else store.delete(row.key);
    }

    // Entity outbox replacement is atomic: a failed put never removes the
    // previous pending snapshot. Once attempted, a row is not coalescible.
    async enqueueEntityOutbox(entry) {
        await this.init();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction('mainSyncOutbox','readwrite');
            const store=tx.objectStore('mainSyncOutbox');
            let key, failure;
            tx.oncomplete=()=>resolve(key);
            tx.onabort=tx.onerror=()=>reject(failure||tx.error||new Error('Entity outbox enqueue failed'));
            const read=store.openCursor(null,'prev');
            read.onsuccess=()=>{
                try {
                    const value=this._serializeForIDB(entry);
                    // Only an identical unstarted tail is redundant. Absence,
                    // a timestamp, or a newer snapshot alone proves nothing.
                    // Do not move entries past an intervening delete or bundle.
                    const tail=read.result?.value;
                    const same=tail&&value.ownerUid&&tail.ownerUid===value.ownerUid&&
                        !tail.restoreId&&tail.kind==='entities'&&tail.status==='pending'&&!tail.started&&!tail.attempts&&
                        tail.schemaVersion===value.schemaVersion&&
                        ['employees','positions','leaders'].every(field=>JSON.stringify(tail[field])===JSON.stringify(value[field]));
                    if(same)store.delete(tail.key);
                    const put=store.add(value);
                    put.onsuccess=()=>{key=put.result;};
                } catch(error) { failure=error;tx.abort(); }
            };
        });
    }

    // Values in this store are recursively serialized plain data (plus Date).
    // Refuse an unsupported shape rather than equate different revisions.
    _sameOutboxRevision(a,b){
        if(Object.is(a,b))return true;
        if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
        if(a instanceof Date||b instanceof Date)return a instanceof Date&&b instanceof Date&&Object.is(a.getTime(),b.getTime());
        if(Array.isArray(a)!==Array.isArray(b))return false;
        if(Array.isArray(a)&&a.length!==b.length)return false;
        if(!Array.isArray(a)&&([a,b].some(x=>Object.prototype.toString.call(x)!=='[object Object]')))return false;
        const keys=Object.keys(a);
        return keys.length===Object.keys(b).length&&keys.every(key=>Object.prototype.hasOwnProperty.call(b,key)&&this._sameOutboxRevision(a[key],b[key]));
    }

    // Never put a missing row back after purge/replacement. Resolve only
    // after commit, including acknowledgement (delete) of the last result.
    async commitEntityOutbox(key,patch,ownerUid,expectedStatus='pending',lease=null,expectedRows=null) {
        await this.init();
        return new Promise((resolve,reject)=>{
            const stores=lease?['mainSyncOutbox','syncLocks']:['mainSyncOutbox'];
            if(expectedRows?.some(row=>row.restoreResolution))stores.push('employees','payrollClosures','attendance','projects');
            const tx=this.db.transaction(stores,'readwrite');
            const store=tx.objectStore('mainSyncOutbox');
            let applied=false,failure;
            tx.oncomplete=()=>resolve(applied);
            tx.onabort=tx.onerror=()=>reject(failure||tx.error||new Error('Entity outbox checkpoint failed'));
            const apply=()=>{
                // Legacy channels (including deterministic payroll keys) need
                // compare-and-swap on the exact captured row, not just its key.
                // For daily batches verify every row before modifying any.
                if(expectedRows){
                    if(!expectedRows.length)return;
                    const verified=[];
                    const next=()=>{
                        if(verified.length===expectedRows.length){
                            try{
                                for(const row of verified){
                                    if(patch===null)this._ackOutboxRow(store,row);
                                    else if(patch!==undefined)store.put(this._serializeForIDB({...row,...patch,key:row.key}));
                                }
                                applied=true;
                            }catch(error){failure=error;tx.abort();}
                            return;
                        }
                        const expected=expectedRows[verified.length];
                        const request=store.get(expected.key);
                        request.onsuccess=()=>{
                            try{
                                const row=request.result;
                                if(!row||(row.kind==='entities'&&!row.restoreId)||row.status!==expectedStatus||
                                    !this._sameOutboxRevision(row,expected))return;
                                const accept=()=>{verified.push(row);next();};
                                const resolution=row.restoreResolution;
                                if(!resolution){accept();return;}
                                if(!['employees','payrollClosures','attendance'].includes(resolution.store)||
                                    (resolution.store!=='attendance'&&!resolution.candidate?.id))return;
                                const all=store.getAll();
                                all.onsuccess=()=>{
                                    try{
                                        const plan=inspectRestorePlan(all.result.filter(item=>item.restoreId===row.restoreId),row.ownerUid,row.restoreId);
                                        if(getLocalOwnerUid()!==row.ownerUid||!plan||
                                            plan.deps.get(row.restoreIndex).some(i=>plan.byIndex.get(i).status!=='confirmed')||
                                            (resolution.store!=='attendance'&&hasCompetingRestoreWrite(all.result,row,resolution.store,resolution.candidate.id)))return;
                                        if(resolution.store==='attendance'){
                                            if(row.kind!=='daily'||!this._sameOutboxRevision(resolution.candidate,row.records))return;
                                            const verify=()=>getLocalOwnerUid()===row.ownerUid;
                                            const check=()=>inspectWithheldAttendance(tx,all.result,row,false,verify,accept,error=>{failure=error;tx.abort();});
                                            if(row.scope?.enabled){
                                                const project=tx.objectStore('projects').get(row.scope.projectId);
                                                project.onsuccess=()=>{try{if(verify()&&project.result)check();}catch(error){failure=error;tx.abort();}};
                                            }else check();
                                            return;
                                        }
                                        const local=tx.objectStore(resolution.store).get(resolution.candidate.id);
                                        local.onsuccess=()=>{
                                            try{
                                                if(getLocalOwnerUid()!==row.ownerUid||!this._sameOutboxRevision(local.result,resolution.candidate))return;
                                                if(resolution.store==='employees'){accept();return;}
                                                const expected=payrollPaymentEvidence(row.closure,row.paymentEvidenceEmployees);
                                                const people=tx.objectStore('employees').getAll();
                                                people.onsuccess=()=>{
                                                    try{
                                                        if(getLocalOwnerUid()!==row.ownerUid)return;
                                                        for(const [id,refs] of expected){
                                                            const matches=people.result.filter(e=>String(e.id)===id);
                                                            if(matches.length!==1||hasCompetingRestoreWrite(all.result,row,'employees',id))return;
                                                            assertPayrollPaymentEvidence(matches[0],refs);
                                                        }
                                                        accept();
                                                    }catch(error){if(error?.code!=='failed-precondition'){failure=error;tx.abort();}}
                                                };
                                            }catch(error){if(error?.code!=='failed-precondition'){failure=error;tx.abort();}}
                                        };
                                    }catch(error){failure=error;tx.abort();}
                                };

                            }catch(error){failure=error;tx.abort();}
                        };
                    };
                    next();return;
                }
                const read=store.get(key);
                read.onsuccess=()=>{
                    if(!ownerUid||read.result?.ownerUid!==ownerUid||read.result?.kind!=='entities'||read.result.restoreId||read.result.status!==expectedStatus)return;
                    try{
                        if(patch===null)this._ackOutboxRow(store,read.result);
                        else store.put(this._serializeForIDB({...read.result,...patch,key}));
                        applied=true;
                    }catch(error){failure=error;tx.abort();}
                };
            };
            if(lease){
                const lock=tx.objectStore('syncLocks').get(lease.name);
                lock.onsuccess=()=>{
                    const row=lock.result;
                    if(row?.ownerId===lease.ownerId&&row.expiresAt>Date.now())apply();
                };
            }else apply();
        });
    }

    // Logout/account transition is not an explicit dataset wipe. Preserve
    // owner-scoped and unowned entity work; the other legacy kinds keep their
    // existing purge policy until they have an equivalent ownership contract.
    async clearOutboxForAuthTransition() {
        // Logout is not consent to delete or adopt durable pending work.
        await this.init();
        return true;
    }

    async atomicUpdate(entries) {
        if (!Array.isArray(entries) || entries.length === 0) return true;
        await this.init();
        return new Promise((resolve, reject) => {
            const storeNames = [...new Set(entries.map(entry => entry.storeName))];
            const transaction = this.db.transaction(storeNames, 'readwrite');
            transaction.oncomplete = () => resolve(true);
            transaction.onerror = () => reject(
                transaction.error || new Error('Atomic IndexedDB update failed')
            );
            transaction.onabort = transaction.onerror;
            entries.forEach(entry => transaction.objectStore(entry.storeName)
                .put(this._serializeForIDB(entry.data)));
        });
    }

    // Employee photo binaries live only in their dedicated IndexedDB store.
    async saveEmployeePhoto(employeeId, value) {
        return putEmployeePhotoCache(this, employeeId, value);
    }

    async getEmployeePhoto(employeeId) {
        return getEmployeePhotoCache(this, employeeId);
    }

    async listEmployeePhotos() {
        return listEmployeePhotosCache(this);
    }

    async replaceEmployeePhoto(employeeId, value) {
        return putEmployeePhotoCache(this, employeeId, value);
    }

    async deleteEmployeePhoto(employeeId) {
        return deleteEmployeePhotoCache(this, employeeId);
    }

    // 🧹 clear(storeName) está definido más abajo (junto a delete/clearAll).
    // La copia duplicada que vivía aquí era código muerto (L1, auditoría
    // 2026-06-09): en una clase, la segunda definición pisa a la primera.

    // ─── Comprobantes de caja chica (fotos locales, v9) ───────────────
    /**
     * Guarda (upsert) la foto de un comprobante como data URL, en cola para
     * subir a Supabase vía n8n.
     * @param {string} txId  id del movimiento
     * @param {string} dataUrl  'data:image/jpeg;base64,...'
     * @param {string} [status] 'pending' (local, por subir) | 'uploaded'
     */
    async saveReceipt(txId, dataUrl, status = 'pending') {
        if (!txId || !dataUrl) return;
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            const req = tx.objectStore('pettyCashReceipts').put({ txId, dataUrl, status, createdAt: Date.now() });
            req.onsuccess = () => resolve(true);
            req.onerror = () => reject(req.error);
        });
    }

    /**
     * Guarda el archivo ORIGINAL de un comprobante y sus estados de trabajo.
     * Estos registros son deliberadamente `local-only`: no participan de la
     * subida heredada a Supabase hasta que el respaldo remoto sea habilitado.
     */
    async saveReceiptOriginal(txId, originalBlob, previewDataUrl = null, metadata = {}) {
        if (!txId || !originalBlob) return;
        await this.init();
        const existing = await this.getReceipt(txId);
        const now = Date.now();
        const record = {
            ...(existing || {}),
            ...metadata,
            txId,
            originalBlob,
            previewDataUrl: previewDataUrl || existing?.previewDataUrl || null,
            status: 'local-only',
            storage: 'local-only',
            queueStatus: metadata.queueStatus || existing?.queueStatus || 'queued',
            ocrStatus: metadata.ocrStatus || existing?.ocrStatus || 'pending',
            uploadStatus: 'deferred',
            attempts: Number.isFinite(Number(existing?.attempts)) ? Number(existing.attempts) : 0,
            lastError: metadata.lastError ?? existing?.lastError ?? null,
            createdAt: existing?.createdAt || now,
            updatedAt: now
        };
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            const req = tx.objectStore('pettyCashReceipts').put(record);
            req.onsuccess = () => resolve(record);
            req.onerror = () => reject(req.error);
        });
    }

    /** Actualiza estados de una captura sin reemplazar su Blob original. */
    async updateReceiptJob(txId, patch = {}) {
        if (!txId) return null;
        await this.init();
        const existing = await this.getReceipt(txId);
        if (!existing) return null;
        const record = { ...existing, ...patch, txId, updatedAt: Date.now() };
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            const req = tx.objectStore('pettyCashReceipts').put(record);
            req.onsuccess = () => resolve(record);
            req.onerror = () => reject(req.error);
        });
    }

    /**
     * Marca el respaldo remoto como verificado y libera el original local sólo
     * cuando existe una miniatura y una ruta recuperable en Supabase.
     */
    async finalizeReceiptBackup(txId, patch = {}) {
        if (!txId) return null;
        await this.init();
        const existing = await this.getReceipt(txId);
        if (!existing) return null;
        const now = Date.now();
        const record = {
            ...existing,
            ...patch,
            txId,
            status: 'uploaded',
            storage: 'supabase',
            uploadStatus: 'uploaded',
            updatedAt: now
        };
        const canPruneOriginal = !!(
            record.previewDataUrl &&
            record.remotePath &&
            Number(record.remoteVerifiedAt) > 0
        );
        if (canPruneOriginal) {
            delete record.originalBlob;
            record.localOriginalPrunedAt = now;
        }
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            const req = tx.objectStore('pettyCashReceipts').put(record);
            req.onsuccess = () => resolve(record);
            req.onerror = () => reject(req.error);
        });
    }

    /** Lista la cola durable de originales locales, opcionalmente por estado. */
    async listReceiptJobs(queueStatuses = null) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readonly');
            const req = tx.objectStore('pettyCashReceipts').getAll();
            req.onsuccess = () => {
                const wanted = Array.isArray(queueStatuses) && queueStatuses.length
                    ? new Set(queueStatuses)
                    : null;
                const jobs = (req.result || []).filter((record) =>
                    record?.originalBlob && (!wanted || wanted.has(record.queueStatus))
                );
                resolve(jobs);
            };
            req.onerror = () => reject(req.error);
        });
    }

    /** Devuelve el registro del comprobante { txId, dataUrl, status } o null. */
    async getReceipt(txId) {
        if (!txId) return null;
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readonly');
            const req = tx.objectStore('pettyCashReceipts').get(txId);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    }

    /** Borra el comprobante local de un movimiento. */
    async deleteReceipt(txId) {
        if (!txId) return;
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            const req = tx.objectStore('pettyCashReceipts').delete(txId);
            req.onsuccess = () => resolve(true);
            req.onerror = () => reject(req.error);
        });
    }

    /** Lista los comprobantes pendientes de subir (status 'pending'). */
    async listPendingReceipts() {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['pettyCashReceipts'], 'readonly');
            const idx = tx.objectStore('pettyCashReceipts').index('status');
            const req = idx.getAll('pending');
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    /**
     * 🛡️ Convierte objetos no serializables por IndexedDB (ej: Timestamp de Firestore)
     * a valores planos antes de escribir en la DB.
     * - Timestamp de Firestore {seconds, nanoseconds} → número (milisegundos)
     * - Instancias de clase → objeto plano (JSON round-trip)
     * No lanza: si un valor no puede convertirse, lo omite.
     * @param {*} value - Valor a serializar
     * @returns {*} Valor serializable
     */
    _serializeForIDB(value) {
        if (value === null || value === undefined) return value;

        // Timestamp de Firestore: tiene .toMillis() o {seconds, nanoseconds}
        if (typeof value?.toMillis === 'function') {
            return value.toMillis();
        }

        if (Array.isArray(value)) {
            return value.map(item => this._serializeForIDB(item));
        }

        if (typeof value === 'object') {
            // Instancias de Date son clonables, no tocar
            if (value instanceof Date) return value;

            const plain = {};
            for (const [k, v] of Object.entries(value)) {
                plain[k] = this._serializeForIDB(v);
            }
            return plain;
        }

        // Primitivos (string, number, boolean): clonables directamente
        return value;
    }

    /**
     * ⚡ P2-OPT: Escribe N registros en una sola transacción de IndexedDB.
     * Reduce el overhead de N transacciones a 1 transacción con N escrituras.
     * Incluye serialización defensiva para tipos no clonables (Timestamp de Firestore).
     * @param {string} storeName - Nombre del store
     * @param {Array} records - Registros a guardar
     */
    // Apply the synchronous memory projection while the readonly transaction
    // still owns the queue/store snapshot. No awaited UI work in the callback.
    // Keep admission and the synchronous integrity pass ordered across tabs.
    // Read every dependency before touching memory; never await in apply().
    async withIntegritySnapshot(apply,{isCurrent=()=>true,readProjects=false}={}){
        const identity=captureWriterAuth(),owner=getLocalOwnerUid();
        const current=()=>isCurrent()&&getLocalOwnerUid()===owner&&!this._isDatasetEpochStale()&&
            (!identity.expectedUid||!owner||identity.expectedUid===owner)&&
            (identity.expectedUid?_isCapturedAuthCurrent(identity):
                captureWriterAuth().expectedUid==null&&captureWriterAuth().expectedGeneration===identity.expectedGeneration);
        const stale=()=>Object.assign(Error('Integrity context changed'),{code:'stale-session'});
        if(!current())throw stale();
        await this.init();
        if(!current())throw stale();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(readProjects?['mainSyncOutbox','projects']:['mainSyncOutbox'],'readonly');
            let failure,result=0;
            const abort=error=>{failure=failure||error;try{tx.abort();}catch(_){}};
            tx.onabort=()=>reject(failure||tx.error||Error('Integrity snapshot aborted'));
            tx.onerror=()=>{failure=failure||tx.error;};
            tx.oncomplete=()=>resolve(result);
            const queue=tx.objectStore('mainSyncOutbox').getAll();
            queue.onerror=()=>abort(queue.error);
            queue.onsuccess=()=>{try{
                if(!current())throw stale();
                if(queue.result.some(row=>row.restoreId&&['pending','dead'].includes(row.status)&&
                    (!owner||!row.ownerUid||row.ownerUid===owner)))return;
                const publish=projects=>{
                    if(!current())throw stale();
                    const unconfirmedDateKeys=new Set(queue.result.filter(row=>row.kind==='daily'&&
                        ['pending','dead'].includes(row.status)).map(row=>row.dateKey));
                    result=apply({projects,unconfirmedDateKeys});
                    if(result&&typeof result.then==='function')throw Error('Integrity callback must be synchronous');
                };
                if(!readProjects){publish([]);return;}
                const projects=tx.objectStore('projects').getAll();
                projects.onerror=()=>abort(projects.error);
                projects.onsuccess=()=>{try{publish(projects.result);}catch(error){abort(error);}};
            }catch(error){abort(error);}};
        });
    }

    async withRemoteRestoreProjection(fields,apply,{isCurrent=()=>true,localOnly=false}={}){
        if(!Array.isArray(fields)||fields.some(field=>!['employees','positions','leaders','settings','attendance'].includes(field))||
            typeof apply!=='function')throw TypeError('Invalid remote projection');
        const identity=captureWriterAuth(),owner=getLocalOwnerUid();
        const current=()=>isCurrent()&&getLocalOwnerUid()===owner&&(!owner||owner===identity.expectedUid||localOnly&&!identity.expectedUid)&&
            (identity.expectedUid?_isCapturedAuthCurrent(identity):captureWriterAuth().expectedUid==null&&captureWriterAuth().expectedGeneration===identity.expectedGeneration);
        const stale=()=>Object.assign(Error('Remote projection session changed'),{code:'stale-session'});
        if(!current())throw stale();
        await this.init();
        if(!current())throw stale();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(['mainSyncOutbox',...new Set(fields)],'readonly');
            let failure;
            const abort=error=>{failure=error;try{tx.abort();}catch(_){}};
            tx.onabort=()=>reject(failure||tx.error||Error('Remote projection aborted'));
            tx.onerror=()=>{failure=failure||tx.error;};
            tx.oncomplete=()=>current()?resolve():reject(stale());
            const queue=tx.objectStore('mainSyncOutbox').getAll();
            queue.onerror=()=>abort(queue.error);
            queue.onsuccess=()=>{
                try{
                    if(!current())throw stale();
                    const active=queue.result.some(row=>row.restoreId&&['pending','dead'].includes(row.status)&&
                        (!owner||!row.ownerUid||row.ownerUid===owner));
                    const predicates=new Map(fields.map(field=>[field,protectedRestoreRecords(queue.result,field,owner)]));
                    const durable=new Map(),needed=[...predicates].filter(([,matches])=>matches.active);
                    let remaining=needed.length;
                    const publish=()=>{
                        if(!current())throw stale();
                        const projection={
                            active,
                            protects:(field,record)=>predicates.get(field)?.(record)===true,
                            entities:(field,local,incoming,merge=(_local,remote)=>remote,{deferIds=new Set()}={})=>{
                                const protectedRecord=predicates.get(field);
                                if(!protectedRecord)throw Error('Unrequested projection field');
                                const deferred=record=>deferIds.has(String(record?.id));
                                const safe=record=>record&&!protectedRecord(record)&&!deferred(record);
                                const merged=merge((local||[]).filter(safe),(incoming||[]).filter(safe));
                                const byId=new Map(merged.filter(safe).map(item=>[String(item.id),item]));
                                for(const item of local||[])if(deferred(item)&&!protectedRecord(item))byId.set(String(item.id),item);
                                for(const item of durable.get(field)||[])if(!Number.isFinite(item.deletedAt))byId.set(String(item.id),item);
                                return [...byId.values()];
                            },
                            attendance:(local,incoming,merge,{startDate=null,endDate=null}={})=>{
                                const protectedRecord=predicates.get('attendance');
                                if(!protectedRecord||typeof merge!=='function')throw Error('Unrequested attendance projection');
                                const inRange=(key,record)=>{
                                    const date=record?.date||String(key).slice(-10);
                                    return (!startDate||date>=startDate)&&(!endDate||date<=endDate);
                                };
                                const protectedEntry=(key,record)=>protectedRecord({...record,key});
                                const safeLocal=Object.fromEntries(Object.entries(local||{}).filter(([key,record])=>
                                    !inRange(key,record)||!protectedEntry(key,record)));
                                const safeIncoming=Object.fromEntries(Object.entries(incoming||{}).filter(([key,record])=>
                                    inRange(key,record)&&!protectedEntry(key,record)));
                                const merged=merge(safeLocal,safeIncoming);
                                // Restore from durable rows, including explicit zero-hour/tombstone
                                // records. Never display an unadmitted candidate from the queue.
                                for(const item of durable.get('attendance')||[]){
                                    if(inRange(item.key,item))merged[item.key]=item;
                                }
                                return merged;
                            },
                            settings:(local,incoming)=>{
                                if(!predicates.get('settings')?.active)return {...local,...incoming};
                                const row=durable.get('settings')?.find(item=>item.key==='app');
                                if(!row)throw Error('Protected settings missing from durable storage');
                                const {key,...settings}=row;return settings;
                            },
                            settingsProtected:predicates.get('settings')?.active===true
                        };
                        const result=apply(projection);
                        if(result&&typeof result.then==='function')throw Error('Remote projection callback must be synchronous');
                    };
                    if(!remaining){publish();return;}
                    for(const [field,matches] of needed){
                        const store=tx.objectStore(field);
                        const finish=records=>{
                            if(!current())throw stale();
                            durable.set(field,records.filter(matches));
                            if(!--remaining)publish();
                        };
                        if(field==='attendance'){
                            // Only read protected keys and affected dates (legacy aliases),
                            // never scan the complete attendance history on every snapshot.
                            const requests=[...matches.keys].map(key=>store.get(key));
                            for(const date of matches.dates)requests.push(store.index('date').getAll(date));
                            const found=new Map();let pending=requests.length;
                            if(!pending){finish([]);continue;}
                            for(const read of requests){
                                read.onerror=()=>abort(read.error);
                                read.onsuccess=()=>{try{
                                    if(!current())throw stale();
                                    const rows=Array.isArray(read.result)?read.result:[read.result];
                                    for(const item of rows)if(item)found.set(item.key,item);
                                    if(!--pending)finish([...found.values()]);
                                }catch(error){abort(error);}};
                            }
                        }else{
                            const read=store.getAll();
                            read.onerror=()=>abort(read.error);
                            read.onsuccess=()=>{try{finish(read.result);}catch(error){abort(error);}};
                        }
                    }
                }catch(error){abort(error);}
            };
        });
    }

    // Deferred remote persistence shares the restore queue transaction.
    // A read-then-write outside this transaction would race another tab's
    // recovery admission. Ordinary local edits retain their existing path.
    // Prove that the duplicate is still the same durable record and is
    // unused, while holding the same transaction as restore admission.
    async purgeMergedPositions(candidates,{isCurrent=()=>true,stillUnused=()=>true}={}){
        const identity=captureWriterAuth(),owner=getLocalOwnerUid();
        const current=()=>isCurrent()&&!this._isDatasetEpochStale()&&getLocalOwnerUid()===owner&&
            (!identity.expectedUid||!owner||identity.expectedUid===owner)&&
            (identity.expectedUid?_isCapturedAuthCurrent(identity):
                captureWriterAuth().expectedUid==null&&captureWriterAuth().expectedGeneration===identity.expectedGeneration);
        const stale=()=>Object.assign(Error('Position purge context changed'),{code:'stale-session'});
        if(!current())throw stale();
        if(!candidates.length)return [];
        await this.init();
        if(!current())throw stale();
        const ids=new Set(candidates.map(item=>String(item.position.id)));
        // Include durable history absent from the current in-memory range.
        const referenceStores=['employees','attendance','payrollClosures','settings','projectPayrollConfigs',
            'miniAttendanceInbox','miniAttendanceAliases','miniAttendanceAliasAudit','attendanceSubmissionInbox','miniAttendanceConsolidations'];
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(['positions','mainSyncOutbox',...referenceStores],'readwrite');
            const removed=[],used=new Set();
            let failure;
            const abort=error=>{failure=failure||error;try{tx.abort();}catch(_){}};
            const check=()=>{if(!current())throw stale();};
            tx.onerror=()=>{failure=failure||tx.error;};
            tx.onabort=()=>reject(failure||tx.error||Error('Position purge aborted'));
            tx.oncomplete=()=>current()?resolve(removed):reject(stale());
            const queue=tx.objectStore('mainSyncOutbox').getAll();
            queue.onerror=()=>abort(queue.error);
            queue.onsuccess=()=>{try{
                check();
                const pending=queue.result.filter(row=>['pending','dead'].includes(row.status)&&
                    (!owner||!row.ownerUid||row.ownerUid===owner));
                // Any unresolved restoration can change reference ownership.
                if(pending.some(row=>row.restoreId))return;
                collectPositionReferences(pending,ids,used);
                let remaining=referenceStores.length;
                const scanPositions=()=>{
                    check();
                    const store=tx.objectStore('positions');
                    const read=store.getAll();
                    read.onerror=()=>abort(read.error);
                    read.onsuccess=()=>{try{
                        check();
                        const byId=new Map(read.result.map(row=>[String(row.id),row]));
                        for(const {position,masterId} of candidates){
                            const id=String(position.id),master=byId.get(String(masterId)),row=byId.get(id);
                            if(!row||!master||id===String(masterId)||ids.has(String(masterId))||used.has(id)||
                                !stillUnused(id)||!samePositionSnapshot(row,this._serializeForIDB(position))||
                                row.projectId!==master.projectId||master.deletedAt!=null||!samePositionTerms(row,master)||
                                String(row.name||'').trim().toLowerCase()!==String(master.name||'').trim().toLowerCase())continue;
                            const del=store.delete(row.id);
                            del.onerror=()=>abort(del.error);
                            del.onsuccess=()=>{try{check();if(!stillUnused(id))throw Error('Position reference changed during purge');removed.push(id);}catch(error){abort(error);}};
                        }
                    }catch(error){abort(error);}};
                };
                for(const name of referenceStores){
                    const cursor=tx.objectStore(name).openCursor();
                    cursor.onerror=()=>abort(cursor.error);
                    cursor.onsuccess=()=>{try{
                        check();
                        const row=cursor.result;
                        if(row){collectPositionReferences(row.value,ids,used);row.continue();}
                        else if(!--remaining)scanPositions();
                    }catch(error){abort(error);}};
                }
            }catch(error){abort(error);}};
        });
    }

    async batchUpdateRemote(storeName,records,ensureCurrent=null){
        if(!records?.length||this._isDatasetEpochStale())return 0;
        const owner=getLocalOwnerUid();
        const check=()=>getLocalOwnerUid()===owner&&!this._isDatasetEpochStale()&&(!ensureCurrent||ensureCurrent());
        const stale=()=>Object.assign(Error('Remote persistence session changed'),{code:'stale-session'});
        if(!check())throw stale();
        await this.init();
        if(!check())throw stale();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction([storeName,'mainSyncOutbox'],'readwrite');
            let count=0,failure;
            const abort=error=>{failure=error;try{tx.abort();}catch(_){}};
            tx.onabort=()=>reject(failure||tx.error||Error('Remote persistence aborted'));
            tx.onerror=()=>{failure=failure||tx.error;};
            tx.oncomplete=()=>check()?resolve(count):reject(stale());
            const request=tx.objectStore('mainSyncOutbox').getAll();
            request.onerror=()=>abort(request.error);
            request.onsuccess=()=>{
                try{
                    if(!check())throw stale();
                    const protectedRecord=protectedRestoreRecords(request.result,storeName,owner);
                    const store=tx.objectStore(storeName);
                    for(const record of records){
                        if(protectedRecord(record))continue;
                        const write=store.put(this._serializeForIDB(record));
                        write.onsuccess=()=>{if(!check())abort(stale());};
                        write.onerror=()=>abort(write.error);
                        count++;
                    }
                }catch(error){abort(error);}
            };
        });
    }

    // Reuse #493's durable-first range merge, with restore admission in the
    // SAME transaction. The index also recovers protected legacy aliases.
    async mergeAttendanceRange(records,merge,isCurrent,{startDate=null,endDate=null}={}){
        const identity=captureWriterAuth(),owner=getLocalOwnerUid();
        const current=()=>isCurrent()&&!this._isDatasetEpochStale()&&getLocalOwnerUid()===owner&&
            (identity.expectedUid?(!owner||owner===identity.expectedUid)&&_isCapturedAuthCurrent(identity):
                captureWriterAuth().expectedUid==null&&captureWriterAuth().expectedGeneration===identity.expectedGeneration);
        const stale=()=>Object.assign(Error('Attendance range context changed'),{code:'stale-session'});
        if(!current())throw stale();
        await this.init();
        if(!current())throw stale();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(['attendance','mainSyncOutbox'],'readwrite');
            const store=tx.objectStore('attendance');
            let failure,result;
            const abort=error=>{failure=failure||error;try{tx.abort();}catch(_){}};
            tx.onabort=()=>reject(failure||tx.error||Error('Attendance range aborted'));
            tx.onerror=()=>{failure=failure||tx.error;};
            tx.oncomplete=()=>current()?resolve(result):reject(stale());
            const queue=tx.objectStore('mainSyncOutbox').getAll();
            queue.onerror=()=>abort(queue.error);
            queue.onsuccess=()=>{
                try{
                    if(!current())throw stale();
                    const protectedRecord=protectedRestoreRecords(queue.result,'attendance',owner);
                    const range=startDate&&endDate?IDBKeyRange.bound(startDate,endDate):
                        startDate?IDBKeyRange.lowerBound(startDate):endDate?IDBKeyRange.upperBound(endDate):null;
                    const read=store.index('date').getAll(range);
                    read.onerror=()=>abort(read.error);
                    read.onsuccess=()=>{try{
                        if(!current())throw stale();
                        const committed=new Map(read.result.map(row=>[row.key,row]));
                        const suppressedKeys=new Set();
                        const inRange=row=>{const day=row.date||String(row.key).slice(-10);return (!startDate||day>=startDate)&&(!endDate||day<=endDate);};
                        const incoming=records.filter(inRange);
                        // Point-read aliases with missing/invalid date index values,
                        // rather than accidentally overwriting a durable record.
                        const missing=incoming.filter(row=>!committed.has(row.key));
                        let pending=missing.length;
                        const apply=()=>{
                            if(!current())throw stale();
                            for(const row of incoming){
                                const old=committed.get(row.key);
                                if(protectedRecord(row)||old&&protectedRecord(old)){
                                    suppressedKeys.add(row.key);continue;
                                }
                                if(old&&!inRange(old))throw Error('Attendance key belongs to another range');
                                const next=merge(old,row);
                                if(!next||next.key!==row.key)throw Error('Invalid merged attendance key');
                                const write=store.put(this._serializeForIDB(next));
                                write.onerror=()=>abort(write.error);
                                write.onsuccess=()=>{if(!current())abort(stale());};
                                committed.set(row.key,next);
                            }
                            result={records:[...committed.values()].filter(inRange),suppressedKeys:[...suppressedKeys]};
                        };
                        if(!pending){apply();return;}
                        for(const row of missing){
                            const point=store.get(row.key);
                            point.onerror=()=>abort(point.error);
                            point.onsuccess=()=>{try{
                                if(!current())throw stale();
                                if(point.result)committed.set(row.key,point.result);
                                if(!--pending)apply();
                            }catch(error){abort(error);}};
                        }
                    }catch(error){abort(error);}};
                }catch(error){abort(error);}
            };
        });
    }

    async batchUpdate(storeName, records) {
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        if (!records || records.length === 0) return 0;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readwrite');
            const store = transaction.objectStore(storeName);
            let count = 0;
            transaction.oncomplete = () => resolve(count);
            transaction.onerror = () => {
                const err = transaction.error || new Error('Transacción abortada o fallida sin error explícito');
                console.error(`❌ Transacción fallida en ${storeName}:`, err);
                reject(err);
            };
            records.forEach(record => {
                // 🛡️ Saneamiento defensivo: elimina cualquier Timestamp u objeto
                // de clase de Firestore que rompería el Structured Clone Algorithm.
                store.put(this._serializeForIDB(record));
                count++;
            });
        });
    }

    /** Deletes several keys atomically in a single IndexedDB transaction. */
    async batchDelete(storeName, keys) {
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        if (!Array.isArray(keys) || keys.length === 0) return 0;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readwrite');
            const store = transaction.objectStore(storeName);
            transaction.oncomplete = () => resolve(keys.length);
            transaction.onerror = () => reject(
                transaction.error || new Error(`Batch delete failed for ${storeName}`)
            );
            transaction.onabort = () => reject(
                transaction.error || new Error(`Batch delete aborted for ${storeName}`)
            );
            keys.forEach(key => store.delete(key));
        });
    }

    async get(storeName, key) {
        await this.init();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readonly');
            const store = transaction.objectStore(storeName);
            const request = store.get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    /**
     * Reads and conditionally replaces one record inside the same transaction.
     * The mutator must be synchronous and return { write, value }.
     */
    async atomicMutate(storeName, key, mutator, { readRestoreQueue=false, ensureCurrent=null } = {}) {
        if (typeof mutator !== 'function') {
            throw new TypeError('atomicMutate requires a synchronous mutator');
        }
        const check=()=>{if(ensureCurrent)ensureCurrent();};
        check();
        await this.init();
        check();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(readRestoreQueue?[storeName,'mainSyncOutbox']:[storeName], 'readwrite');
            const store = transaction.objectStore(storeName);
            let result, existing, queued=[], mutationError=null, pending=readRestoreQueue?2:1;
            const abort=error=>{mutationError=error;try{transaction.abort();}catch(_){}};
            const ready=()=>{
                if(--pending)return;
                try {
                    check();
                    result=mutator(existing,queued);
                    if(!result||typeof result.write!=='boolean'||!('value' in result)){
                        throw new TypeError('atomicMutate mutator must return { write, value }');
                    }
                    check();
                    if(result.write){
                        const write=store.put(this._serializeForIDB(result.value));
                        write.onsuccess=()=>{try{check();}catch(error){abort(error);}};
                        write.onerror=()=>abort(write.error);
                    }
                }catch(error){abort(error);}
            };
            const request=store.get(key);
            request.onsuccess=()=>{existing=request.result;ready();};
            request.onerror=()=>abort(request.error);
            if(readRestoreQueue){
                const read=transaction.objectStore('mainSyncOutbox').getAll();
                read.onsuccess=()=>{queued=read.result;ready();};
                read.onerror=()=>abort(read.error);
            }
            transaction.oncomplete=()=>{
                try{check();resolve(result.value);}catch(error){reject(error);}
            };
            transaction.onerror=()=>reject(mutationError||transaction.error||new Error(`Atomic mutation failed for ${storeName}`));
            transaction.onabort=()=>reject(mutationError||transaction.error||new Error(`Atomic mutation aborted for ${storeName}`));
        });
    }

    /**
     * Atomically mutates one primary record and writes related record batches
     * in other stores. Used by payroll closure so its loan balances and audit
     * snapshot cannot diverge after a crash between local writes.
     */
    async atomicMutateWithBatches(storeName, key, mutator, batches = []) {
        if (typeof mutator !== 'function') {
            throw new TypeError('atomicMutateWithBatches requires a synchronous mutator');
        }
        const validBatches = (batches || []).filter(batch =>
            batch?.storeName && Array.isArray(batch.records)
        );
        await this.init();
        return new Promise((resolve, reject) => {
            const storeNames = [...new Set([storeName, ...validBatches.map(batch => batch.storeName)])];
            const transaction = this.db.transaction(storeNames, 'readwrite');
            const primaryStore = transaction.objectStore(storeName);
            const request = primaryStore.get(key);
            let result;
            let mutationError = null;

            request.onsuccess = () => {
                try {
                    result = mutator(request.result);
                    if (!result || typeof result.write !== 'boolean' || !('value' in result)) {
                        throw new TypeError('atomicMutateWithBatches mutator must return { write, value }');
                    }
                    if (result.write) {
                        const bundles=validBatches.filter(batch=>batch.storeName==='mainSyncOutbox').flatMap(batch=>batch.records).filter(row=>row.kind==='payrollClosureBundle');
                        const writeAll=()=>{
                            primaryStore.put(this._serializeForIDB(result.value));
                            for (const batch of validBatches) {
                                const relatedStore = transaction.objectStore(batch.storeName);
                                for (const record of batch.records) relatedStore.put(this._serializeForIDB(record));
                            }
                        };
                        const checkNext=index=>{
                            if(index===bundles.length){writeAll();return;}
                            const incoming=bundles[index];
                            const read=transaction.objectStore('mainSyncOutbox').get(incoming.key);
                            read.onsuccess=()=>{
                                try{
                                    const old=read.result;
                                    if(old&&(!incoming.ownerUid||old.ownerUid!==incoming.ownerUid)){
                                        throw Object.assign(Error('El cierre tiene un pendiente de propietario no verificable o diferente. Conserva ambos datos para revisión.'),{code:'failed-precondition'});
                                    }
                                    checkNext(index+1);
                                }catch(error){mutationError=error;transaction.abort();}
                            };
                        };
                        checkNext(0);
                    }
                } catch (error) {
                    mutationError = error;
                    transaction.abort();
                }
            };
            request.onerror = () => {
                mutationError = request.error;
            };
            transaction.oncomplete = () => resolve(result.value);
            transaction.onerror = () => reject(
                mutationError || transaction.error || new Error(`Atomic batch mutation failed for ${storeName}`)
            );
            transaction.onabort = () => reject(
                mutationError || transaction.error || new Error(`Atomic batch mutation aborted for ${storeName}`)
            );
        });
    }

    async getAll(storeName) {
        await this.init();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readonly');
            const store = transaction.objectStore(storeName);
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    /** Asistencia local de un rango inclusivo de fechas (todo si no hay límites). */
    async getAttendanceByDateRange(startDate, endDate) {
        await this.init();
        return new Promise((resolve, reject) => {
            const index = this.db.transaction(['attendance'], 'readonly').objectStore('attendance').index('date');
            let range = null;
            if (startDate && endDate) range = IDBKeyRange.bound(startDate, endDate);
            else if (startDate) range = IDBKeyRange.lowerBound(startDate);
            else if (endDate) range = IDBKeyRange.upperBound(endDate);
            const request = index.getAll(range);
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    async getPageByIndex(storeName, indexName, {
        limit = 20,
        direction = 'prev',
        lowerBound,
        upperBound,
        lowerOpen = false,
        upperOpen = false
    } = {}) {
        await this.init();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readonly');
            const store = transaction.objectStore(storeName);
            const index = store.index(indexName);
            let range = null;
            if (lowerBound !== undefined && upperBound !== undefined) {
                range = IDBKeyRange.bound(lowerBound, upperBound, lowerOpen, upperOpen);
            } else if (lowerBound !== undefined) {
                range = IDBKeyRange.lowerBound(lowerBound, lowerOpen);
            } else if (upperBound !== undefined) {
                range = IDBKeyRange.upperBound(upperBound, upperOpen);
            }
            const records = [];
            const request = index.openCursor(range, direction);
            request.onsuccess = event => {
                const cursor = event.target.result;
                if (!cursor || records.length >= limit) {
                    resolve(records);
                    return;
                }
                records.push(cursor.value);
                cursor.continue();
            };
            request.onerror = () => reject(request.error);
        });
    }

    async delete(storeName, key) {
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readwrite');
            const store = transaction.objectStore(storeName);
            const request = store.delete(key);
            request.onsuccess = () => resolve(true);
            request.onerror = () => reject(request.error);
        });
    }

    async clear(storeName) {
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readwrite');
            const store = transaction.objectStore(storeName);
            const request = store.clear();
            request.onsuccess = () => resolve(true);
            request.onerror = () => reject(request.error);
        });
    }

    async clearAll() {
        await this.init();
        // 🧹 H2: limpiar TODO lo que exista en la DB, no una lista hardcodeada.
        // La lista vieja omitía los stores de caja chica (v9/v10): "Borrar
        // Información Local" dejaba movimientos financieros y fotos de
        // comprobantes en el dispositivo.
        const stores = Array.from(this.db.objectStoreNames);
        const promises = stores.map(store => this.clear(store));
        await Promise.all(promises);
        console.log(`🧹 IndexedDB: ${stores.length} store(s) limpiados (${stores.join(', ')})`);
        return true;
    }

    async query(storeName, indexName, value) {
        await this.init();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readonly');
            const store = transaction.objectStore(storeName);
            
            // 🔥 SEGURIDAD: Verificar si el índice existe antes de consultarlo
            if (!store.indexNames.contains(indexName)) {
                console.warn(`⚠️ El índice "${indexName}" no existe en el store "${storeName}".`);
                resolve([]);
                return;
            }

            const index = store.index(indexName);
            const request = index.getAll(value);
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    async count(storeName) {
        await this.init();
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction([storeName], 'readonly');
            const store = transaction.objectStore(storeName);
            const request = store.count();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    /** Adquiere o renueva un lease atómico compartido por todas las pestañas. */
    async acquireLease(name, ownerId, leaseMs, now = undefined) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['syncLocks'], 'readwrite');
            const store = tx.objectStore('syncLocks');
            let acquired = false;
            const request = store.get(name);

            request.onsuccess = () => {
                const current = request.result;
                const at = now ?? Date.now();
                if (!current || current.ownerId === ownerId || current.expiresAt <= at) {
                    store.put({ name, ownerId, expiresAt: at + leaseMs });
                    acquired = true;
                }
            };
            request.onerror = () => reject(request.error);
            tx.oncomplete = () => resolve(acquired);
            tx.onerror = () => reject(tx.error || new Error('Could not acquire IndexedDB lease'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB lease transaction aborted'));
        });
    }

    /** Extiende un lease sólo si esta pestaña todavía es su propietaria. */
    async renewLease(name, ownerId, leaseMs, now = undefined) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['syncLocks'], 'readwrite');
            const store = tx.objectStore('syncLocks');
            let renewed = false;
            const request = store.get(name);

            request.onsuccess = () => {
                const current = request.result;
                const at = now ?? Date.now();
                if (current?.ownerId === ownerId && current.expiresAt > at) {
                    store.put({ name, ownerId, expiresAt: at + leaseMs });
                    renewed = true;
                }
            };
            request.onerror = () => reject(request.error);
            tx.oncomplete = () => resolve(renewed);
            tx.onerror = () => reject(tx.error || new Error('Could not renew IndexedDB lease'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB lease transaction aborted'));
        });
    }

    /** Libera el lease sin borrar el que ya haya tomado otra pestaña. */
    async releaseLease(name, ownerId) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['syncLocks'], 'readwrite');
            const store = tx.objectStore('syncLocks');
            let released = false;
            const request = store.get(name);

            request.onsuccess = () => {
                if (request.result?.ownerId === ownerId) {
                    store.delete(name);
                    released = true;
                }
            };
            request.onerror = () => reject(request.error);
            tx.oncomplete = () => resolve(released);
            tx.onerror = () => reject(tx.error || new Error('Could not release IndexedDB lease'));
            tx.onabort = () => reject(tx.error || new Error('IndexedDB lease transaction aborted'));
        });
    }

    /** Read local cash + pending writes and replace only after a synchronous merge.
     * A read/merge/write failure or stale-session guard aborts the transaction, preserving the old collection. */
    async reconcilePettyCashSnapshot(storeName, merge, { isCurrent = null, expectedUid = null } = {}) {
        if (!['pettyCashProjects', 'pettyCashPeriods', 'pettyCashMovements'].includes(storeName)) {
            throw new TypeError('Unsupported cash collection');
        }
        const staleError = () => Object.assign(new Error('Cash merge aborted: stale session'), { code: 'stale-session' });
        const restoreOwner=getLocalOwnerUid();
        await this.init();
        if ((expectedUid&&expectedUid!==restoreOwner)||getLocalOwnerUid()!==restoreOwner||
            (typeof isCurrent === 'function' && !isCurrent())) {
            throw staleError();
        }
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction([storeName, 'pettyCashOutbox','mainSyncOutbox'], 'readwrite');
            const store = tx.objectStore(storeName);
            let local, queued, restoring, result, failure;
            let pending = 3;
            const abort = error => {
                failure = error;
                try { tx.abort(); } catch (_) {}
            };
            const checkCurrent = () => {
                if ((typeof isCurrent === 'function' && !isCurrent())||getLocalOwnerUid()!==restoreOwner) {
                    abort(staleError());
                    return false;
                }
                return true;
            };
            const attachWriteGuard = (req) => {
                if (typeof req?.addEventListener === 'function') {
                    req.addEventListener('success', () => { checkCurrent(); }, { once: true });
                    req.addEventListener('error', () => { abort(req.error); }, { once: true });
                } else if (req) {
                    req.onsuccess = () => { checkCurrent(); };
                    req.onerror = () => abort(req.error);
                }
            };
            const ready = () => {
                if (--pending) return;
                try {
                    if (!checkCurrent()) return;
                    result = merge(local, queued);
                    if (!Array.isArray(result)) throw new TypeError('Cash merge must return an array');
                    // A recovery candidate may be divergent or blocked. Preserve
                    // the existing durable row, not the candidate in the outbox.
                    // Both the recovery admission and this listener read the
                    // same stores in a transaction, eliminating a TOCTOU gap.
                    const col={pettyCashProjects:'projects',pettyCashPeriods:'periods',pettyCashMovements:'movements'}[storeName];
                    const protectedIds=new Set(restoring.filter(row=>row.kind==='restoreCash'&&row.col===col&&
                        row.restoreId&&restoreOwner&&row.ownerUid===restoreOwner&&(!expectedUid||expectedUid===restoreOwner)&&['pending','dead'].includes(row.status)).map(row=>String(row.record?.id)));
                    if(protectedIds.size){
                        const merged=new Map(result.map(row=>[String(row.id),row]));
                        for(const id of protectedIds)merged.delete(id);
                        for(const row of local)if(protectedIds.has(String(row.id)))merged.set(String(row.id),row);
                        result=[...merged.values()];
                    }
                    if (!checkCurrent()) return;
                    attachWriteGuard(store.clear());
                    for (const record of result) attachWriteGuard(store.put(record));
                } catch (error) { abort(error); }
            };
            const records = store.getAll();
            const outbox = tx.objectStore('pettyCashOutbox').getAll();
            const restoreRows=tx.objectStore('mainSyncOutbox').getAll();
            records.onsuccess = () => { local = records.result; ready(); };
            outbox.onsuccess = () => { queued = outbox.result; ready(); };
            restoreRows.onsuccess=()=>{restoring=restoreRows.result;ready();};
            restoreRows.onerror=()=>abort(restoreRows.error);
            records.onerror = () => abort(records.error);
            outbox.onerror = () => abort(outbox.error);
            tx.oncomplete = () => {
                if(getLocalOwnerUid()!==restoreOwner||(typeof isCurrent==='function'&&!isCurrent()))reject(staleError());
                else resolve(result);
            };
            tx.onabort = () => reject(failure || tx.error || new Error('Cash merge aborted'));
            tx.onerror = () => { failure = failure || tx.error; };
        });
    }

    _isDatasetEpochStale() {
        if (this._fullReplacementTxInFlight) return true;
        const guard = this._epochFlightGuard;
        if (!guard || !guard.ref || typeof guard.ref.value !== 'number') return false;
        return typeof guard.epoch === 'number' && guard.ref.value > guard.epoch;
    }

    async _replaceOwnedStateAtomically(state, entityScope, stats, options = {}) {
        await this.init();
        const ownStores = ['employees', 'positions', 'leaders', 'attendance', 'settings', 'sync_queue']
            .filter(name => this.db.objectStoreNames.contains(name));
        const pettyCash = options.pettyCash || state?.pettyCash;
        const pettyCashStores = ['pettyCashProjects', 'pettyCashPeriods', 'pettyCashMovements'];
        const cashStores = pettyCash && typeof pettyCash === 'object'
            ? pettyCashStores.filter(name => this.db.objectStoreNames.contains(name))
            : [];
        const projectSurface = options.projectSurface;
        const includeProjects = Boolean(
            projectSurface && Array.isArray(projectSurface.projects)
                && this.db.objectStoreNames.contains('projects')
        );
        const projectStores = includeProjects
            ? ['projects', 'projectPayrollConfigs'].filter(name => this.db.objectStoreNames.contains(name))
            : [];
        const storesToReplace = [...ownStores, ...cashStores, ...projectStores];
        const { payrollClosures = [] } = payrollClosureRestoreOptions(options);
        // Cierres históricos: unir por identidad, nunca borrar los que faltan en el archivo.
        const transactionStores = [...storesToReplace, ...(payrollClosures.length ? ['payrollClosures'] : [])];

        const empMap = new Map();
        (state.employees || []).forEach(employee => {
            const id = String(employee?.id ?? '').trim();
            const key = id ? `id:${id}` : dedupKeyForRecord(employee, entityScope);
            if (!key) return;
            const previous = empMap.get(key);
            if (!previous || (employee.updatedAt || 0) > (previous.updatedAt || 0)) {
                if (previous) stats.deduplicated++;
                empMap.set(key, employee);
            } else {
                stats.deduplicated++;
            }
        });
        const leaderMap = new Map();
        (state.leaders || []).forEach(leader => {
            const key = dedupKeyForRecord(leader, entityScope);
            if (!key) return;
            const previous = leaderMap.get(key);
            if (!previous || (leader.updatedAt || 0) > (previous.updatedAt || 0)) {
                if (previous) stats.deduplicated++;
                leaderMap.set(key, leader);
            } else {
                stats.deduplicated++;
            }
        });

        const protectedKeys = new Set((Array.isArray(options.recoveryProtectedAttendanceKeys)
            ? options.recoveryProtectedAttendanceKeys : [])
            .map(key => String(key || '').trim()).filter(Boolean));
        const accessedAt = Number(options.recoveryProtectionCreatedAt) || 0;
        let attendance = Object.entries(state.attendance || {}).map(([key, value]) => {
            const { recoveryProtected: _ignored, ...record } = value || {};
            return {
                key,
                ...record,
                ...(accessedAt ? { lastAccessed: accessedAt } : {}),
                ...(protectedKeys.has(key) ? { recoveryProtected: true } : {})
            };
        });
        const seenAttendance = new Set();
        attendance = attendance.filter(record => {
            const identity = `${record.employeeId}-${record.date}`;
            if (seenAttendance.has(identity)) {
                stats.deduplicated++;
                return false;
            }
            seenAttendance.add(identity);
            return true;
        });

        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(transactionStores, 'readwrite');
            let operationError = null;
            let settled = false;
            const fail = () => {
                if (settled) return;
                settled = true;
                reject(operationError || tx.error || new Error('Atomic full-state replacement failed'));
            };
            tx.oncomplete = () => {
                if (settled) return;
                settled = true;
                stats.employees = empMap.size;
                stats.positions = (state.positions || []).length;
                stats.leaders = leaderMap.size;
                stats.attendance = attendance.length;
                if (pettyCash) {
                    stats.pettyCash = {
                        projects: (pettyCash.projects || []).length,
                        periods: (pettyCash.periods || []).length,
                        movements: (pettyCash.movements || []).length
                    };
                }
                if (includeProjects) {
                    stats.projects = projectSurface.projects.length;
                    stats.projectPayrollConfigs = (projectSurface.projectPayrollConfigs || []).length;
                }
                resolve(stats);
            };
            tx.onerror = fail;
            tx.onabort = fail;
            try {
                storesToReplace.forEach(name => tx.objectStore(name).clear());
                const putAll = (storeName, records) => {
                    if (!storesToReplace.includes(storeName)) return;
                    const store = tx.objectStore(storeName);
                    records.forEach(record => store.put(this._serializeForIDB(record)));
                };
                for (const closure of payrollClosures) {
                    const store = tx.objectStore('payrollClosures');
                    const request = store.get(closure.id);
                    request.onsuccess = () => {
                        try {
                            const merged = resolveRestoredPayrollClosure(request.result, closure);
                            if (merged.write) store.put(this._serializeForIDB(merged.value));
                        } catch (error) {
                            operationError = error;
                            try { tx.abort(); } catch (_) { fail(); }
                        }
                    };
                }
                putAll('employees', [...empMap.values()]);
                putAll('positions', state.positions || []);
                putAll('leaders', [...leaderMap.values()]);
                putAll('attendance', attendance);
                if (attendance.length === 0 && storesToReplace.includes('attendance')) {
                    const store = tx.objectStore('attendance');
                    store.put({ key: '__full_replace_write_probe__' });
                    store.delete('__full_replace_write_probe__');
                }
                if (storesToReplace.includes('settings')) {
                    const store = tx.objectStore('settings');
                    if (state.settings) store.put(this._serializeForIDB({ ...state.settings, key: 'app' }));
                    if (protectedKeys.size > 0) {
                        store.put(this._serializeForIDB({
                            key: ATTENDANCE_RECOVERY_PROTECTION_KEY,
                            version: 1,
                            source: 'full-import',
                            createdAt: Number(options.recoveryProtectionCreatedAt) || Date.now(),
                            recordKeys: [...protectedKeys]
                        }));
                    }
                }
                if (pettyCash) {
                    putAll('pettyCashProjects', pettyCash.projects || []);
                    putAll('pettyCashPeriods', pettyCash.periods || []);
                    putAll('pettyCashMovements', pettyCash.movements || []);
                }
                if (includeProjects) {
                    putAll('projects', projectSurface.projects || []);
                    putAll('projectPayrollConfigs', projectSurface.projectPayrollConfigs || []);
                }
            } catch (error) {
                operationError = error;
                try { tx.abort(); } catch (_) { fail(); }
            }
        });
    }

    /**
     * 🛡️ GUARDADO SEGURO CON DEDUPLICACIÓN PROACTIVA
     * Procesa el estado y lo guarda en IndexedDB resolviendo conflictos de índices únicos
     * tanto en los datos entrantes como contra los registros existentes en la DB.
     * 
     * @param {Object} state - El estado global de la aplicación
     * @param {Object} options - Opciones (ej. { clearFirst: false })
     */
    // A snapshot restore is not a granular attendance edit. Commit all
    // included main records together; no clear() and no silent deduplication.
    // Explicit financial restore contract. Not used by ordinary save/import;
    // the snapshot UI must not opt in until remote financial receipts are wired.
    _prepareSnapshotFinancialRestore(surface){
        if(!surface||typeof surface!=='object'||Array.isArray(surface))throw Error('Superficie financiera inválida.');
        const result=payrollClosureRestoreOptions(surface);
        if(surface.pettyCash!==undefined){
            const cash=surface.pettyCash;
            if(!cash||typeof cash!=='object'||Array.isArray(cash))throw Error('Caja Chica incompleta.');
            for(const col of ['projects','periods','movements']){
                if(!Array.isArray(cash[col]))throw Error('Colección de Caja Chica incompleta.');
                const seen=new Set();
                for(const row of cash[col]){
                    if(!row||typeof row!=='object'||Array.isArray(row)||typeof row.id!=='string'||!row.id.trim()||
                        row.id!==row.id.trim()||row.id.includes('/')||row.id==='.'||row.id==='..'||seen.has(row.id)){
                        throw Error('Identidad de Caja Chica inválida o duplicada.');
                    }
                    seen.add(row.id);
                }
            }
            const prepared=preparePettyCashBackupForRestore(cash);
            result.pettyCash=prepared.pettyCash;
            result.rawPettyCash=sanitizePettyCashForSnapshot(cash);
            result.unrecoverableReceiptCount=prepared.unrecoverableReceiptCount;
        }
        return result;
    }

    _mergeSnapshotFinancialRestore(tx,plan,verifyContext,fail,onDone=()=>{}){
        const tasks=[];
        const safe=fn=>()=>{try{verifyContext();fn();}catch(error){fail(error);}};
        const read=(store,key,callback)=>{
            const request=tx.objectStore(store).get(key);
            request.onsuccess=safe(()=>callback(request.result));
        };
        const all=(store,callback)=>{
            const request=tx.objectStore(store).getAll();
            request.onsuccess=safe(()=>callback(request.result||[]));
        };
        const conflict=()=>Object.assign(Error('La restauración financiera requiere revisar registros divergentes o pendientes.'),{code:'failed-precondition'});
        let cursor=0;
        const next=()=>{verifyContext();const task=tasks[cursor++];if(task)task(next);else onDone();};
        const blocked=new Set();
        const key=(col,id)=>JSON.stringify([col,String(id)]);
        const block=(col,id,reason='financial-conflict',original=undefined)=>{
            if(!plan.isolate)throw conflict();
            const k=key(col,id);
            blocked.add(k);
            plan.conflicts.add(k);
            if(!plan.evidence.has(k))plan.evidence.set(k,{reason,original:original??null});
        };
        if(plan.payrollClosures?.length){
            tasks.push(done=>all('mainSyncOutbox',pending=>{
                const ids=new Set(plan.payrollClosures.map(c=>c.id));
                for(const row of pending){
                    if(!['pending','dead'].includes(row.status)||!['payrollClosure','payrollClosureBundle','payrollRecoveredClosure','restorePayroll'].includes(row.kind))continue;
                    const id=row.closureId??row.closure?.id;
                    if(ids.has(id))block('payrollClosures',id,'pending-closure');
                }
                done();
            }));
            for(const closure of plan.payrollClosures)tasks.push(done=>read('payrollClosures',closure.id,existing=>{
                const k=key('payrollClosures',closure.id);
                const prior=plan.evidence.get(k);
                if(blocked.has(k)||plan.unverifiedClosureIds?.has(String(closure.id))||plan.dependentClosureIds?.has(String(closure.id))){
                    block('payrollClosures',closure.id,prior?.reason|| (plan.dependentClosureIds?.has(String(closure.id))?'dependent-employee':'missing-payment-evidence'),existing);
                    plan.evidence.set(k,{...plan.evidence.get(k),original:existing??null});
                    return done();
                }
                let merged;
                try{merged=resolveRestoredPayrollClosure(existing,closure);}
                catch(error){
                    if(!plan.isolate||error?.name!=='PayrollClosureConflictError')throw error;
                    block('payrollClosures',closure.id,'closure-revision',existing);return done();
                }
                if(plan.requireExactAdmission&&!sameMigrationCopy(merged.value,closure)){
                    block('payrollClosures',closure.id,'closure-revision',existing);return done();
                }
                if(merged.write)tx.objectStore('payrollClosures').put(this._serializeForIDB(merged.value));
                done();
            }));
        }
        if(plan.pettyCash){
            const mapping={projects:'pettyCashProjects',periods:'pettyCashPeriods',movements:'pettyCashMovements'};
            const ids=new Set(Object.keys(mapping).flatMap(col=>plan.pettyCash[col].map(row=>JSON.stringify([col,row.id]))));
            tasks.push(done=>all('mainSyncOutbox',pending=>{
                for(const row of pending)if(row.kind==='restoreCash'&&['pending','dead'].includes(row.status)&&ids.has(key(row.col,row.record?.id)))
                    block(row.col,row.record.id,'pending-restore-cash');
                done();
            }));
            tasks.push(done=>all('pettyCashMirrorOutbox',pending=>{
                for(const row of pending)if(['pending','dead'].includes(row.status)&&ids.has(key('movements',row.id)))block('movements',row.id);
                done();
            }));
            tasks.push(done=>all('pettyCashOutbox',pending=>{
                for(const row of pending)if(['pending','dead'].includes(row.status)&&ids.has(key(row.col,row.id)))block(row.col,row.id);
                done();
            }));
            for(const [col,store] of Object.entries(mapping)){
                for(let i=0;i<plan.pettyCash[col].length;i++){
                    const row=plan.pettyCash[col][i],original=plan.rawPettyCash[col][i];
                    tasks.push(done=>{
                        const rejectRecord=()=>{block(col,row.id);done();};
                        if(blocked.has(key(col,row.id)))return done();
                        if((col!=='projects'&&blocked.has(key('projects',row.projectId)))||
                           (col==='movements'&&blocked.has(key('periods',row.periodId))))return rejectRecord();
                        const merge=()=>read(store,row.id,existing=>{
                            if(existing){
                                // Identical backups are idempotent; never replace an
                                // existing financial revision or erase a local attachment.
                                const comparable=sanitizePettyCashForSnapshot({[col]:[existing]})[col][0];
                                const stripRecovery=value=>{const {receiptRecovery,...rest}=value;return rest;};
                                if(!sameMigrationCopy(stripRecovery(comparable),stripRecovery(original))){block(col,row.id,'cash-revision',comparable);return done();}
                            }else tx.objectStore(store).put(this._serializeForIDB(row));
                            done();
                        });
                        if(col==='projects')merge();
                        else{
                            if(typeof row.projectId!=='string'||!row.projectId)return rejectRecord();
                            read(mapping.projects,row.projectId,project=>{
                                if(!project)return rejectRecord();
                                if(col==='periods')merge();
                                else{
                                    if(typeof row.periodId!=='string'||!row.periodId)return rejectRecord();
                                    read(mapping.periods,row.periodId,period=>{
                                        if(!period||period.projectId!==row.projectId)return rejectRecord();
                                        merge();
                                    });
                                }
                            });
                        }
                    });
                }
            }
        }
        safe(next)();
    }

    async saveRestoreMainState(state,options){
        const scope=options.entityScope||captureEntityProjectScope();
        if(options.restoreFinancialSurface!==undefined&&(typeof options.ensureRestoreCurrent!=='function'||!options.ensureRestoreCurrent()))throw Error('No se verificó el contexto de restauración financiera.');
        const financial=options.restoreFinancialSurface===undefined?null:this._prepareSnapshotFinancialRestore(options.restoreFinancialSurface);
        if(financial){
            financial.requireExactAdmission=!!options.restoreAdmission;
            financial.isolate=!!options.restoreAdmission&&options.restoreConflictPolicy==='isolate';
            financial.conflicts=new Set();
            financial.evidence=new Map();
            financial.dependentClosureIds=new Set();
            financial.unverifiedClosureIds=new Set((options.restoreAdmission?.rows||[]).filter(row=>row.kind==='restorePayroll'&&row.restoreEvidenceUnavailable===true).map(row=>String(row.closure?.id)));
        }
        await this.init();
        const fields=['employees','positions','leaders','attendance','settings'];
        const stores=scope.enabled?[...fields,'projects']:fields;
        if(financial?.payrollClosures?.length)stores.push('payrollClosures');
        if(financial||options.restoreAdmission)stores.push('mainSyncOutbox');
        if(financial?.pettyCash)stores.push('pettyCashProjects','pettyCashPeriods','pettyCashMovements','pettyCashOutbox','pettyCashMirrorOutbox');
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(stores,'readwrite');
            let failure;
            const isolate=!!options.restoreAdmission&&options.restoreConflictPolicy==='isolate';
            const employeeConflicts=new Map(),blockedGroups=new Map();
            const batchRows=options.restoreAdmission?.rows||[];
            const result={employees:state.employees.length,positions:state.positions.length,leaders:state.leaders.length,
                attendance:Object.keys(state.attendance).length,deduplicated:0,orphanWritesSkipped:0};
            if(financial)result.financialRestore={localOnly:true,unrecoverableReceiptCount:financial.unrecoverableReceiptCount||0};
            const fail=error=>{failure=error;try{tx.abort();}catch(_){}};
            tx.oncomplete=()=>resolve(result);
            tx.onabort=tx.onerror=()=>reject(failure||tx.error||Error('Restauración local incompleta.'));
            const verifyContext=()=>{
                if(options.ensureRestoreCurrent&&!options.ensureRestoreCurrent())throw Error('La sesión cambió durante la restauración local.');
                if(options.__datasetEpochRef&&options.__datasetEpoch<options.__datasetEpochRef.value)throw Error('La restauración local quedó obsoleta.');
            };
            const admit=()=>{
                try{
                    verifyContext();
                    const batch=options.restoreAdmission;
                    if(!batch)return;
                    if(isolate){
                        result.employees-=employeeConflicts.size;
                        result.attendance-=batchRows.filter((row,index)=>row.kind==='daily'&&blockedGroups.has(index))
                            .reduce((sum,row)=>sum+Object.keys(row.records||{}).length,0);
                    }
                    const keys=new Array(batch.rows.length);
                    const cashKey=row=>JSON.stringify([row.col,String(row.record?.id)]);
                    const payrollKey=row=>JSON.stringify(['payrollClosures',String(row.closure?.id)]);
                    result.admission={restoreId:batch.restoreId,keys};
                    batch.rows.forEach((row,index)=>{
                        const evidence=blockedGroups.get(index)||
                            (row.kind==='restoreCash'?financial?.evidence.get(cashKey(row)):row.kind==='restorePayroll'?financial?.evidence.get(payrollKey(row)):null);
                        const blocked=!!evidence;
                        const request=tx.objectStore('mainSyncOutbox').add(this._serializeForIDB({...row,ownerUid:batch.ownerUid,
                            restoreId:batch.restoreId,restoreIndex:index,restoreCount:batch.rows.length,status:blocked?'dead':'pending',
                            ...(blocked?{restoreLocalConflict:true,restoreConflictEvidence:{version:1,...evidence},lastError:'La revisión local requiere reconciliación explícita.'}:{})}));
                        request.onsuccess=()=>{keys[index]=request.result;};
                    });
                }catch(error){fail(error);}
            };
            const apply=validProjects=>{
                try{
                    verifyContext();
                    const verifyProject=row=>{
                        if(scope.enabled&&!validProjects.has(String(effectiveProjectId(row,scope)??'')))throw Error('La obra del respaldo no está disponible localmente.');
                    };
                    // Scope validation applies even to withheld candidates.
                    for(const field of ['employees','positions','leaders']){
                        for(const row of state[field]){
                            verifyProject(row);
                            if(field==='employees'&&employeeConflicts.has(String(row.id)))continue;
                            tx.objectStore(field).put(this._serializeForIDB(row));
                        }
                    }
                    const withheldAttendance=new Set();
                    if(isolate){
                        batchRows.forEach((row,index)=>{
                            if(row.kind==='entities'){
                                const affected=(row.employees||[]).filter(e=>employeeConflicts.has(String(e.id)));
                                if(affected.length){
                                    // The progressive producer uses one employee per group.
                                    if(affected.length!==row.employees.length||row.positions?.length||row.leaders?.length||affected.length!==1)throw Error('Grupo de empleados no aislable.');
                                    blockedGroups.set(index,employeeConflicts.get(String(affected[0].id)));
                                }
                            }
                        });
                        batchRows.forEach((row,index)=>{
                            const depends=(row.restoreDependencies||[]).some(i=>blockedGroups.has(i));
                            if(!depends)return;
                            if(row.kind==='daily'){
                                Object.keys(row.records||{}).forEach(key=>withheldAttendance.add(key));
                                blockedGroups.set(index,{reason:'dependent-employee',original:null});
                            }
                            if(row.kind==='restorePayroll')financial?.dependentClosureIds.add(String(row.closure?.id));
                        });
                    }
                    const protectedRead=tx.objectStore('settings').get(ATTENDANCE_RECOVERY_PROTECTION_KEY);
                    protectedRead.onsuccess=()=>{
                        try{
                            verifyContext();
                            const keys=new Set(protectedRead.result?.recordKeys||[]);
                            for(const [key,row] of Object.entries(state.attendance)){
                                verifyProject(row);
                                if(withheldAttendance.has(key))continue;
                                tx.objectStore('attendance').put(this._serializeForIDB({...row,key,...(keys.has(key)||row.recoveryProtected?{recoveryProtected:true}:{})}));
                            }
                            tx.objectStore('settings').put(this._serializeForIDB({...state.settings,key:'app'}));
                            if(financial)this._mergeSnapshotFinancialRestore(tx,financial,verifyContext,fail,admit);else admit();
                        }catch(error){fail(error);}
                    };
                }catch(error){fail(error);}
            };
            const start=()=>{
                if(scope.enabled){
                    const req=tx.objectStore('projects').getAll();
                    req.onsuccess=()=>apply(new Set((req.result||[]).map(row=>String(row.id))));
                }else apply(new Set());
            };
            if(financial||options.restoreAdmission){
                const incoming=new Map(state.employees.map(row=>[String(row.id),row]));
                const economic=row=>Object.fromEntries(['loans','advances','bonuses','deductions','loanAgreements','deletedItemIds'].map(key=>[key,row?.[key]??null]));
                const req=tx.objectStore('mainSyncOutbox').getAll();
                req.onsuccess=()=>{
                    try{
                        verifyContext();
                        for(const pending of req.result){
                            if(!['pending','dead'].includes(pending.status))continue;
                            for(const employee of pending.employees||[]){
                                const restored=incoming.get(String(employee.id));
                                if(restored&&(pending.restoreId||!sameMigrationCopy(economic(employee),economic(restored)))){
                                    if(!isolate)throw Error('Hay una revisión financiera pendiente incompatible con el respaldo.');
                                    employeeConflicts.set(String(employee.id),{reason:'pending-employee',original:null});
                                }
                            }
                        }
                        if(options.restoreAdmission){
                            const current=tx.objectStore('employees').getAll();
                            current.onsuccess=()=>{
                                try{
                                    verifyContext();
                                    for(const employee of current.result){
                                        const restored=incoming.get(String(employee.id));
                                        if(restored&&(!sameMigrationCopy(economic(employee),economic(restored))||employeeConflicts.has(String(employee.id)))){
                                            if(!isolate)throw Error('La revisión económica local requiere reconciliación explícita.');
                                            employeeConflicts.set(String(employee.id),{reason:employeeConflicts.get(String(employee.id))?.reason||'employee-revision',original:employee});
                                        }
                                    }
                                    start();
                                }catch(error){fail(error);}
                            };
                        }else start();
                    }catch(error){fail(error);}
                };
            }else start();
        });
    }

    _captureSaveBatchWriter(options){
        if(!options.remoteApply)return (store,records)=>this.batchUpdate(store,records);
        if(options.clearFirst||options.clearAttendance||options.restoreAllProjects)throw Error('Remote persistence cannot clear local stores or admit a restore');
        const identity=captureWriterAuth(),owner=getLocalOwnerUid();
        const current=()=>getLocalOwnerUid()===owner&&(!owner||owner===identity.expectedUid)&&
            (identity.expectedUid?_isCapturedAuthCurrent(identity):captureWriterAuth().expectedUid==null)&&
            (!options.ensureRemoteCurrent||options.ensureRemoteCurrent());
        return (store,records)=>this.batchUpdateRemote(store,records,current);
    }

    async saveState(state, options = {}) {
        const writeBatch=this._captureSaveBatchWriter(options);
        if(options.restoreAllProjects===true)return this.saveRestoreMainState(state,options);
        const stats = { employees: 0, positions: 0, leaders: 0, attendance: 0, deduplicated: 0, orphanWritesSkipped: 0 };
        const orphanWriteExclusions = { employees: new Set(), positions: new Set(), leaders: new Set(), attendance: new Set() };
        const writable = (storeName, keyOf) => record => !orphanWriteExclusions[storeName].has(keyOf(record));
        const entityScope = options.entityScope || captureEntityProjectScope();
        const previousEpochFlightGuard = this._epochFlightGuard;
        try {
            // Granular = una fecha (dateKey) o un lote de fechas (dateKeys, el
            // canal unificado multi-fecha del purge). Sin reconocer dateKeys,
            // esos guardados degradaban a completo (dedup + reescritura de
            // todos los stores en cada purge).
            const _granularDates = Array.isArray(options.dateKeys)
                ? options.dateKeys.filter(Boolean)
                : (options.dateKey ? [options.dateKey] : []);
            const isGranular = _granularDates.length > 0;
            if(options.attendanceOnly&&(!options.remoteApply||!isGranular||options.clearFirst||options.clearAttendance))
                throw Error('Attendance-only remote persistence requires explicit dates');
            const granularSuffixes = isGranular
                ? _granularDates.flatMap(dateKey => [`-${dateKey}`, `_${dateKey}`])
                : [];
            const isGranularAttendanceKey = key => granularSuffixes.some(suffix => key.endsWith(suffix));

            if (options.clearFirst) {
                if (isGranular) {
                    const ownStores = ['employees', 'positions', 'leaders', 'attendance', 'settings', 'sync_queue'];
                    await this.init();
                    await Promise.all(
                        ownStores
                            .filter(store => this.db.objectStoreNames.contains(store))
                            .map(store => this.clear(store))
                    );
                }
            }

            // 🛡️ C01-NEW-1: barrera de obsolescencia de dataset. PersistenceService
            // estampa la época vigente en las options (__datasetEpochRef +
            // __datasetEpoch) al lanzar un guardado. Si un reemplazo FULL
            // durable (import) comprometió mientras este guardado volaba, el
            // estampo quedó atrás del contador compartido: los per-store
            // transactions de este guardado upsertarían el dataset pre-import
            // en los stores recién importados, y el save post-commit nunca
            // limpia (resurrección durable). Rechazar la escritura completa.
            // Exento: los guardados clearFirst (reemplazos completos — su
            // transacción atómica es autocontenida y nunca resucita nada).
            const _epochRef = options && options.__datasetEpochRef;
            if (!options.clearFirst && _epochRef && typeof _epochRef.value === 'number') {
                if (typeof options.__datasetEpoch !== 'number') {
                    options.__datasetEpoch = _epochRef.value;
                }
                if (options.__datasetEpoch < _epochRef.value) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — una mutación durable del dataset comprometió durante su vuelo; escritura rechazada para no resucitar el dataset anterior.');
                    return stats;
                }
            }

            // 🛡️ C02-NEW-1: publicar el contexto de época de ESTE vuelo para
            // que las primitivas de escritura (batchUpdate/update) re-verifiquen
            // la obsolescencia EN EL PUNTO DE ESCRITURA — el chequeo de arriba
            // es sólo de entrada, y un guardado puede quedar suspendido dentro
            // de una primitiva (p.ej. el caller gatea batchUpdate) justo cuando
            // el reemplazo FULL compromete. Sólo vuelos no-clearFirst: los
            // reemplazos FULL son atómicos y autocontenidos. Se libera en finally.
            if (!options.clearFirst && _epochRef && typeof _epochRef.value === 'number') {
                this._epochFlightGuard = { ref: _epochRef, epoch: options.__datasetEpoch };
            }

            // R04: ordinary writes under Projects ON must resolve to a durable project.
            // FULL clearFirst replacements are validated with their incoming catalog and
            // committed atomically below, so they intentionally bypass this pre-guard.
            if (entityScope.enabled && !options.clearFirst && !isGranular) {
                const catalog = this.db?.objectStoreNames?.contains('projects')
                    ? await this.getAll('projects')
                    : [];
                const validProjectIds = new Set(
                    (catalog || []).map(project => String(project?.id ?? '').trim()).filter(Boolean)
                );
                let resolvedDefault = String(entityScope?.defaultProjectId ?? '').trim();
                if ((!resolvedDefault || !validProjectIds.has(resolvedDefault)) && validProjectIds.size === 1) {
                    resolvedDefault = validProjectIds.values().next().value;
                    try { localStorage.setItem(DEFAULT_PROJECT_LS_KEY, resolvedDefault); } catch (_) {}
                }
                const validationScope = { ...entityScope, defaultProjectId: resolvedDefault || null };
                const projectOwnedRecords = [
                    ...(state.employees || []),
                    ...(state.positions || []),
                    ...(state.leaders || []),
                    ...Object.values(state.attendance || {})
                ].filter(record => record && typeof record === 'object');
                // Solo se omite lo que CREARÍA una relación huérfana: un registro
                // nuevo o cuya obra cambió a una inexistente. Lo que ya estaba
                // guardado así se reescribe igual (no cambia su obra) y el resto
                // se guarda. Antes cualquier huérfano bloqueaba TODO el guardado
                // en silencio y las ediciones se perdían al recargar.
                const ownerOf = record => String(effectiveProjectId(record, validationScope) ?? '').trim();
                // Solo cuenta una obra EXPLÍCITA que no existe. Un registro antiguo
                // sin obra (cuenta anterior a multi-obra, o un dispositivo nuevo
                // cuyo catálogo aún no cargó) no es un huérfano nuevo: se guarda y
                // lo asigna «Datos pendientes de asignación». Antes se omitían
                // todos (1847 asistencias en un dispositivo recién iniciado).
                const isInvalid = record => {
                    if (String(record?.projectId ?? '').trim() === '') return false;
                    const pid = ownerOf(record);
                    return !pid || !validProjectIds.has(pid);
                };
                const collections = [
                    ['employees', state.employees || [], record => record?.id],
                    ['positions', state.positions || [], record => record?.id],
                    ['leaders', state.leaders || [], record => record?.id],
                    ['attendance', Object.entries(state.attendance || {}).map(([key, value]) => ({ ...value, key })), record => record?.key]
                ];
                for (const [storeName, records, keyOf] of collections) {
                    for (const record of records) {
                        if (!record || typeof record !== 'object' || !isInvalid(record)) continue;
                        const key = keyOf(record);
                        const durable = key != null ? await this.get(storeName, key).catch(() => null) : null;
                        if (durable && ownerOf(durable) === ownerOf(record)) continue;
                        orphanWriteExclusions[storeName].add(key);
                        stats.orphanWritesSkipped++;
                    }
                }
                if (stats.orphanWritesSkipped > 0) {
                    console.warn(`IndexedDB: ${stats.orphanWritesSkipped} registro(s) sin obra válida no se guardaron para no crear relaciones huérfanas; el resto se guardó.`);
                }
            }

            if (options.clearFirst && !isGranular) {
                const inflightEpochRef = this._epochFlightGuard?.ref;
                if (inflightEpochRef && typeof inflightEpochRef.value === 'number') {
                    inflightEpochRef.value += 1;
                }
                const previousReplacementInFlight = this._fullReplacementTxInFlight;
                this._fullReplacementTxInFlight = true;
                try {
                    await this._replaceOwnedStateAtomically(state, entityScope, stats, options);
                } finally {
                    this._fullReplacementTxInFlight = previousReplacementInFlight;
                }
                const extras = computeSaveStatsExtras(state);
                stats.loans = extras.loans;
                if (!options.pettyCash) stats.pettyCash = extras.pettyCash;
                console.log('📊 IndexedDB Atomic Full Save Stats:', stats);
                return stats;
            }

            // ⚡ P1-OPT: No clonar todo el estado (evita 500ms+ de CPU)
            // Solo procesamos lo necesario según si es granular o completo

            if (!isGranular) {
                // 1. DEDUPLICACIÓN INTERNA (Solo en guardado completo)
                // 🔑 H1: la clave es number || id (dedupKeyForRecord). Antes,
                // un registro sin número se descartaba en silencio y nunca
                // llegaba a IndexedDB — pérdida de datos local tras un F5.
                const empMap = new Map();
                (state.employees || []).forEach(emp => {
                    const key = dedupKeyForRecord(emp, entityScope);
                    if (!key) return; // sin number NI id: nada que persistir
                    const existing = empMap.get(key);
                    if (!existing || (emp.updatedAt || 0) > (existing.updatedAt || 0)) {
                        if (existing) stats.deduplicated++;
                        empMap.set(key, emp);
                    } else {
                        stats.deduplicated++;
                    }
                });

                const leadMap = new Map();
                (state.leaders || []).forEach(l => {
                    const key = dedupKeyForRecord(l, entityScope);
                    if (!key) return;
                    const existing = leadMap.get(key);
                    if (!existing || (l.updatedAt || 0) > (existing.updatedAt || 0)) {
                        if (existing) stats.deduplicated++;
                        leadMap.set(key, l);
                    } else {
                        stats.deduplicated++;
                    }
                });

                // GUARDADO DE METADATOS
                stats.employees = await writeBatch('employees', [...empMap.values()].filter(writable('employees', e => e?.id)));
                // 🛡️ C02-NEW-1: re-verificar la época tras CADA await — si un
                // mutación durable del dataset comprometió durante el vuelo, no emitir los
                // writes restantes (silencioso, sin lanzar: un throw caería al
                // fallback localStorage de _persistLocalState y persistiría el
                // dataset pre-import).
                if (this._isDatasetEpochStale()) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (employees).');
                    return stats;
                }
                stats.positions = await writeBatch('positions', (state.positions || []).filter(writable('positions', p => p?.id)));
                if (this._isDatasetEpochStale()) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (positions).');
                    return stats;
                }
                stats.leaders = await writeBatch('leaders', [...leadMap.values()].filter(writable('leaders', l => l?.id)));
                if (this._isDatasetEpochStale()) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (leaders).');
                    return stats;
                }
            }

            // 2. GUARDADO DE ASISTENCIA (Incremental si hay dateKey)
            // ⚡ FIX: Si clearAttendance está activo, limpiar toda la store antes de reescribir.
            // Esto elimina registros huérfanos que causan ConstraintError tras fusiones.
            if (options.clearAttendance) {
                await this.clear('attendance');
                console.log('🧹 Store attendance limpiada antes de reescritura completa');
                if (this._isDatasetEpochStale()) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (clearAttendance).');
                    return stats;
                }
            }

            const recoveryProtectedAttendanceKeys = await this.getAttendanceRecoveryProtectedKeys();
            if (this._isDatasetEpochStale()) {
                console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió mientras se leía la protección de recuperación.');
                return stats;
            }

            const durableAttendanceRecord = (key, value) => {
                const wasRecoveryProtected = value?.recoveryProtected === true;
                const { recoveryProtected: _staleRecoveryFlag, ...record } = value || {};
                const mustRemainProtected = recoveryProtectedAttendanceKeys.has(key) || wasRecoveryProtected;
                return {
                    key,
                    ...record,
                    ...(mustRemainProtected ? { recoveryProtected: true } : {})
                };
            };
            let attToSave = [];
            if (isGranular) {
                attToSave = Object.entries(state.attendance || {})
                    .filter(([key]) => isGranularAttendanceKey(key))
                    .map(([key, value]) => durableAttendanceRecord(key, value));
            } else {
                attToSave = Object.entries(state.attendance || {}).map(([key, value]) => ({
                    ...durableAttendanceRecord(key, value)
                }));
            }

            // 🛡️ BARRERA DE PROTECCIÓN: Deduplicar forzosamente (employeeId, date)
            // Asegura que no rompa el Unique Index (employeeDate) si el JS state se desincronizó o corrompió.
            const seenAttendance = new Set();
            attToSave = attToSave.filter(record => {
                // Usar formato canónico (guion) para la clave de deduplicación interna
                const empDateKey = `${record.employeeId}-${record.date}`;
                if (seenAttendance.has(empDateKey)) {
                    console.warn(`🛡️ Purgado registro IDB huérfano para evitar ConstraintError: ${empDateKey}`);
                    return false;
                }
                seenAttendance.add(empDateKey);
                return true;
            });

            stats.attendance = await writeBatch('attendance', attToSave.filter(writable('attendance', r => r?.key)));

            // 🛡️ C02-NEW-1: misma re-verificación de época antes de pisar
            // settings — es el upsert final del vuelo y el más persistente
            // (el save post-commit nunca limpia la fila key:'app').
            if (this._isDatasetEpochStale()) {
                console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (attendance/settings).');
                return stats;
            }
            if (state.settings && !options.attendanceOnly) {
                // L3: key:'app' va DESPUÉS del spread para que un eventual
                // state.settings.key no pise el keyPath del store.
                if(options.remoteApply)await writeBatch('settings',[{...state.settings,key:'app'}]);
                else await this.update('settings', { ...state.settings, key: 'app' });
            }

            const extras = computeSaveStatsExtras(state);
            stats.loans = extras.loans;
            stats.pettyCash = extras.pettyCash;
            console.log(`📊 IndexedDB ${isGranular ? 'Granular' : 'Full'} Save Stats:`, stats);
            return stats;
        } catch (error) {
            console.error('❌ Error en saveState (IndexedDB):', error);
            throw error;
        } finally {
            this._epochFlightGuard = previousEpochFlightGuard;
        }
    }

    async getAttendanceRecoveryProtectedKeys() {
        try {
            const record = await this.get('settings', ATTENDANCE_RECOVERY_PROTECTION_KEY);
            return new Set((Array.isArray(record?.recordKeys) ? record.recordKeys : [])
                .map(key => String(key || '').trim()).filter(Boolean));
        } catch (_) {
            return new Set();
        }
    }

    // One read-only transaction provides a coherent local financial surface.
    // A read failure is never treated as an empty ledger.
    async readSnapshotFinancialSurface(){
        await this.init();
        const mapping={projects:'pettyCashProjects',periods:'pettyCashPeriods',movements:'pettyCashMovements',payrollClosures:'payrollClosures',employees:'employees'};
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(Object.values(mapping),'readonly');
            const result={pettyCash:{}};
            tx.oncomplete=()=>resolve(result);
            tx.onabort=tx.onerror=()=>reject(tx.error||Error('No se pudo leer el respaldo financiero local.'));
            for(const [field,store] of Object.entries(mapping)){
                const request=tx.objectStore(store).getAll();
                request.onsuccess=()=>{
                    if(field==='payrollClosures'||field==='employees')result[field]=request.result;
                    else result.pettyCash[field]=request.result;
                };
            }
        });
    }

    // Exportar toda la DB
    async exportDB() {
        const data = {
            employees: await this.getAll('employees'),
            positions: await this.getAll('positions'),
            leaders: await this.getAll('leaders'),
            attendance: await this.getAll('attendance'),
            settings: await this.getAll('settings'),
            // 💵 M3: la caja chica también es parte de la DB local — sin esto
            // el dump estaba incompleto y una restauración la perdía.
            pettyCashProjects: await this.getAll('pettyCashProjects').catch(() => []),
            pettyCashPeriods: await this.getAll('pettyCashPeriods').catch(() => []),
            pettyCashMovements: await this.getAll('pettyCashMovements').catch(() => []),
            payrollClosures: await this.getAll('payrollClosures'),
            projectPayrollConfigs: await this.getAll('projectPayrollConfigs').catch(() => []),
            exportedAt: new Date().toISOString(),
            version: this.version
        };
        return data;
    }

    /**
     * 📂 CARGAR ESTADO COMPLETO
     * Lee todas las tablas y reconstruye el objeto de estado.
     */
    async loadFullState() {
        try {
            await this.init();
            
            const [employees, positions, leaders, attendance, settings] = await Promise.all([
                this.getAll('employees'),
                this.getAll('positions'),
                this.getAll('leaders'),
                this.getAll('attendance'),
                this.getAll('settings')
            ]);

            // Convertir el array de asistencia back to object
            const attendanceObj = {};
            attendance.forEach(record => {
                if (record.key) {
                    const { key, ...data } = record;
                    attendanceObj[key] = data;
                }
            });

            // Obtener settings (es un store tipo key-value, buscamos 'app')
            const appSettings = settings.find(s => s.key === 'app') || {};

            return {
                employees: employees || [],
                positions: positions || [],
                leaders: leaders || [],
                attendance: attendanceObj,
                settings: appSettings.key ? appSettings : (settings[0] || {})
            };
        } catch (error) {
            console.error('❌ Error al cargar estado desde IndexedDB:', error);
            throw error;
        }
    }

    // Importar DB completa
    async importDB(data) {
        try {
            await this.clear('employees');
            await this.clear('positions');
            await this.clear('leaders');
            await this.clear('attendance');
            await this.clear('settings');
            await this.clear('payrollClosures');
            await this.clear('projectPayrollConfigs').catch(() => {});

            // L5: escritura por lotes (batchUpdate) en vez de update() uno-por-uno;
            // mucho más rápido al restaurar backups grandes.
            if (Array.isArray(data.employees)) await this.batchUpdate('employees', data.employees);
            if (Array.isArray(data.positions)) await this.batchUpdate('positions', data.positions);
            if (Array.isArray(data.leaders))   await this.batchUpdate('leaders', data.leaders);
            if (Array.isArray(data.attendance)) await this.batchUpdate('attendance', data.attendance);
            if (Array.isArray(data.settings))  await this.batchUpdate('settings', data.settings);
            if (Array.isArray(data.payrollClosures)) {
                await this.batchUpdate('payrollClosures', data.payrollClosures);
            }
            if (Array.isArray(data.projectPayrollConfigs)) {
                await this.batchUpdate('projectPayrollConfigs', data.projectPayrollConfigs);
            }

            return true;
        } catch (error) {
            console.error('❌ Error al importar datos:', error);
            return false;
        }
    }

    // Migrar desde localStorage
    async migrateFromLocalStorage(storageKey = 'asistencia-data') {
        try {
            const oldData = localStorage.getItem(storageKey);
            if (!oldData) return false;

            const parsed = JSON.parse(oldData);
            const data = parsed.data || parsed;

            // Usamos saveState para asegurar que la deduplicación proactiva se aplique
            // El formato de data de localStorage coincide con el que espera saveState
            await this.saveState(data, { clearFirst: true });

            localStorage.setItem(storageKey + '-backup', oldData);
            return true;
        } catch (error) {
            console.error('❌ Error en migración:', error);
            return false;
        }
    }
}
export const indexedDBService = new IndexedDBService();
export default indexedDBService;
