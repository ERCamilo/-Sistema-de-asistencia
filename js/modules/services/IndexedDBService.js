import {PRIMARY_GENERATION_INTENT_KIND,isProtectedPrimaryIntent} from './PrimaryGenerationIntentKind.js';
import {assertLocalWipeCurrent, assertLocalWipeTransaction, decodeLocalFallback, localStorageKeyForRevision} from './CrossTabDatasetGuard.js';
import { SA_AUDIT_STORE, pendingSaAudit, buildSaAuditEvent, completeSaAudit } from '../features/audit/SaMutationAudit.js';
import { generateUUID } from '../utils/Helpers.js';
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

// Recovery-protection metadata lives beside app settings under a separate key.
// It is not part of state.settings and therefore is neither UI configuration
// nor ordinary cloud settings. FULL replacement writes it atomically with the
// restored dataset; ordinary saves update only key:'app' and leave it intact.
export const ATTENDANCE_RECOVERY_PROTECTION_KEY = 'attendanceRecoveryProtection';

const SAVE_STATE_OWNED_STORES = new Set([
    'employees', 'positions', 'leaders', 'attendance', 'settings'
]);

// A primary-data replacement may discard ordinary mirror/attendance changes
// after explicit confirmation; never silently discard an independent ledger,
// closure, merge, historical repair or an unknown intent.
function discardableMainQueueRow(row){
    return !!row && !isProtectedPrimaryIntent(row) && ['mirror','daily','entities','settings','delete'].includes(row.kind)
        && ['pending','dead'].includes(row.status) && row.source!=='ownership-repair'
        && !(row.kind==='delete'&&(row.deletedAt!=null||row.mergedIntoId));
}

function protectedQueueWriteError(){
    return Object.assign(new Error('La operación protegida debe revisarse antes de modificarla'),{code:'primary-intent-write-protected'});
}

// Use a read inside the caller's own readwrite transaction. A separate
// preflight would let another connection replace a row between read and put.
function putOrdinaryMainQueueRow(store,row,abort,onPut=()=>{}){
    try{
        if(isProtectedPrimaryIntent(row))throw protectedQueueWriteError();
        const put=()=>{try{onPut(store.put(row));}catch(error){abort(error);}};
        if(row.key===undefined){put();return;}
        const read=store.get(row.key);
        read.onsuccess=()=>{
            if(isProtectedPrimaryIntent(read.result)){abort(protectedQueueWriteError());return;}
            put();
        };
    }catch(error){abort(error);}
}

// Explicit and generated auto-increment keys must be written in input
// order. Do not schedule unkeyed puts ahead of a prior keyed read/put.
function putOrdinaryMainQueueRows(store,rows,abort){
    let index=0;
    const next=()=>{
        if(index===rows.length)return;
        putOrdinaryMainQueueRow(store,rows[index++],abort,request=>{
            request.onsuccess=next;
        });
    };
    next();
}

function isSaveStateOwnedStore(storeName) {
    return SAVE_STATE_OWNED_STORES.has(storeName);
}

// Conservative equality of persisted queue data. Treat unfamiliar structured
// clones, cycles and deep values as different instead of discarding an intent.
function sameQueueData(a, b, depth = 0, seenA = new WeakSet(), seenB = new WeakSet()) {
    if (Object.is(a, b)) return true;
    if (depth >= 64 || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const tag = Object.prototype.toString.call(a);
    if (tag !== Object.prototype.toString.call(b)) return false;
    if (tag === '[object Date]') return Object.is(Date.prototype.getTime.call(a), Date.prototype.getTime.call(b));
    if (tag !== '[object Object]' && tag !== '[object Array]') return false;
    if (seenA.has(a) || seenB.has(b)) return false;
    seenA.add(a); seenB.add(b);
    if (Array.isArray(a) && a.length !== b.length) return false;
    const keys = Object.keys(a), other = Object.keys(b);
    return keys.length === other.length && keys.every((key, i) =>
        key === other[i] && sameQueueData(a[key], b[key], depth + 1, seenA, seenB));
}

function sameQueueIntent(a, b) {
    const {key: aKey, ts: aTs, ...aData} = a;
    const {key: bKey, ts: bTs, ...bData} = b;
    return sameQueueData(aData, bData);
}

export class IndexedDBService {
    constructor(dbName = 'attendance-app-db', version = 23) {
        this.dbName = dbName;
        this.version = version;
        this.db = null;
        this.isInitialized = false;
        this._epochFlightGuard = null;
        this._fullReplacementTxInFlight = false;
        this._primaryWriteSequence=0;
        this._primaryWritesInFlight=0;
        this._primaryWriteObservationUnavailable=false;
    }

    // Observational only: start before init()/await so an uncommitted
    // operation is visible to the primary-download admission.
    _beginPrimaryWrite(stores){
        if(!stores.some(name=>PRIMARY_DOWNLOAD_WRITE_STORES.has(name)))return ()=>{};
        this._primaryWriteSequence+=1;this._primaryWritesInFlight+=1;
        let ended=false;
        return ()=>{if(!ended){ended=true;this._primaryWritesInFlight-=1;}};
    }
    async _trackPrimaryWrite(stores,action){
        const release=this._beginPrimaryWrite(stores);
        try{return await action();}finally{release();}
    }
    _watchPrimaryWriteTransaction(tx,stores){
        if(!stores.some(name=>PRIMARY_DOWNLOAD_WRITE_STORES.has(name)))return;
        if(typeof tx.addEventListener!=='function'){
            // Unsupported transaction adapters cannot prove the new
            // admission. Keep their existing writes, but never certify quiet.
            this._primaryWriteObservationUnavailable=true;return;
        }
        const release=this._beginPrimaryWrite(stores);
        tx.addEventListener('complete',release,{once:true});
        tx.addEventListener('abort',release,{once:true});
    }
    capturePrimaryWriteQuiescence(){
        if(this._primaryWriteObservationUnavailable||this._primaryWritesInFlight)return null;
        const sequence=this._primaryWriteSequence;
        return ()=>!this._primaryWriteObservationUnavailable&&this._primaryWritesInFlight===0&&this._primaryWriteSequence===sequence;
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


                // v23: audit events are local-only and survive normal state replacement.
                if (!db.objectStoreNames.contains(SA_AUDIT_STORE)) {
                    const audit = db.createObjectStore('saAuditOutbox', { keyPath: 'eventId' });
                    audit.createIndex('actorProject', ['actor.uid', 'projectId'], { unique: false });
                    audit.createIndex('actorProjectDelivery', ['actor.uid', 'projectId', 'deliveryTarget'], { unique: false });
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
        return this._trackPrimaryWrite([storeName],async()=>{
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return undefined;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return undefined;
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const transaction = this.db.transaction([storeName], 'readwrite');
            this._watchPrimaryWriteTransaction(transaction,[storeName]);
            assertLocalWipeTransaction(transaction);
            const store = transaction.objectStore(storeName);
            if(storeName==='mainSyncOutbox'){
                let failure,result;
                const abort=error=>{failure=error;try{transaction.abort();}catch(_){reject(error);}};
                transaction.onabort=()=>reject(failure||transaction.error||Error('Outbox transaction aborted'));
                transaction.oncomplete=()=>resolve(result);
                putOrdinaryMainQueueRow(store,this._serializeForIDB(data),abort,request=>{
                    request.onsuccess=()=>{result=request.result;};
                });
                return;
            }
            const request = store.put(this._serializeForIDB(data));
            // #511: el put puede tener éxito y la transacción abortar después.
            // La cola retira la versión anterior solo tras confirmar el commit.
            if (['mainSyncOutbox', 'pettyCashOutbox', 'pettyCashMirrorOutbox'].includes(storeName)) {
                transaction.oncomplete = () => resolve(request.result);
                transaction.onabort = () => reject(transaction.error || new Error('Outbox transaction aborted'));
                return;
            }
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => {
                console.error(`❌ Error en put (${storeName}):`, request.error);
                reject(request.error || new Error('Error en solicitud IndexedDB (request.error es null)'));
            };
        });
        });
    }

    /** Explicit FILE restore queue: replacement and cloud intent are indivisible.
     * A stale account/dataset aborts the whole transaction, without changing other restores. */
    async enqueueRestoredPettyCash(tasks, { isCurrent, subscribe, matchesOwner, replace = false }) {
        const staleError = () => new Error('Cambió la cuenta o los datos durante la cola de restauración');
        await this.init();
        if (!isCurrent()) throw staleError();
        const names = { projects: 'pettyCashProjects', periods: 'pettyCashPeriods', movements: 'pettyCashMovements' };
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const tx = this.db.transaction([...Object.values(names), 'pettyCashOutbox'], 'readwrite');
            assertLocalWipeTransaction(tx);
            const outbox = tx.objectStore('pettyCashOutbox');
            const result = { queued: 0, skipped: 0 };
            let failure;
            const abort = error => {
                failure = error;
                try { tx.abort(); } catch (_) { /* already completing */ }
            };
            const unsubscribe = subscribe?.(() => abort(staleError())) || (() => {});
            const assertCurrent = () => { if (!isCurrent()) throw staleError(); };
            const guard = req => {
                req.addEventListener('success', () => { if (!isCurrent()) abort(staleError()); }, { once: true });
                return req;
            };
            tx.oncomplete = () => { unsubscribe(); resolve(result); };
            tx.onabort = () => { unsubscribe(); reject(failure || tx.error || new Error('Cola de restauración abortada')); };
            tx.onerror = () => { failure = failure || tx.error; };
            try {
                assertCurrent();
                const pending = guard(outbox.getAll());
                pending.onsuccess = () => {
                    try {
                        assertCurrent();
                        const queued = new Set((pending.result || [])
                            .filter(entry => ['pending', 'dead'].includes(entry?.status) && matchesOwner(entry))
                            .map(entry => JSON.stringify([entry.col, String(entry.id)])));
                        for (const task of tasks) {
                            assertCurrent();
                            const key = JSON.stringify([task.col, String(task.id)]);
                            if (queued.has(key)) { result.skipped++; continue; }
                            if (replace) guard(tx.objectStore(names[task.col]).put(this._serializeForIDB(task.data)));
                            guard(outbox.add(this._serializeForIDB(task)));
                            queued.add(key);
                            result.queued++;
                        }
                    } catch (error) { abort(error); }
                };
            } catch (error) { abort(error); }
        });
    }

    // La baja necesita leer la versión previa dentro del mismo bloqueo de escritura.
    async commitPettyCash(storeName, entry, mirror, valid) {
        if(!['pettyCashProjects','pettyCashPeriods','pettyCashMovements'].includes(storeName))
            throw new TypeError('Unsupported cash collection');
        const task = this._serializeForIDB(entry);
        const replica = this._serializeForIDB(mirror);
        await this.init();
        if (!valid()) throw Error('Cambió la cuenta de caja chica');
        return new Promise((resolve,reject) => {
            const stores = [storeName,'pettyCashOutbox'];
            if (replica) stores.push('pettyCashMirrorOutbox');
            if (task.receiptToken) stores.push('pettyCashReceipts');
            assertLocalWipeCurrent();
            const tx = this.db.transaction(stores,'readwrite');
            assertLocalWipeTransaction(tx);
            tx.oncomplete = () => resolve(true);
            tx.onabort = () => reject(tx.error || Error('Caja chica sin confirmar'));
            if (task.receiptToken) {
                const receipt = tx.objectStore('pettyCashReceipts').get(task.id);
                receipt.onsuccess = () => {
                    if (receipt.result?.remoteUploadToken !== task.receiptToken
                        || receipt.result.ownerUid !== task.ownerUid) tx.abort();
                };
            }
            const local = tx.objectStore(storeName);
            const read = local.get(task.id);
            read.onsuccess = () => {
                try {
                    if (!valid()) throw Error('Cambió la cuenta');
                    if (task.op === 'delete') {
                        if (replica && read.result) replica.data = read.result;
                        task.expectedUpdatedAt = read.result?.updatedAt || read.result?.createdAt || null;
                        task.expectedOperationId = read.result?.cashOperationId || null;
                        local.delete(task.id);
                    } else {
                        if (task.receiptToken) {
                            if (!read.result) throw Error('Movimiento eliminado');
                            const {receiptStatus,receiptStorage,receiptUrl,updatedAt} = task.data;
                            task.data = {...read.result,receiptStatus,receiptStorage,receiptUrl,updatedAt};
                        }
                        if (read.result?.updatedAt > task.data.updatedAt) throw Error('Movimiento obsoleto');
                        task.data.updatedAt ||= task.ts;
                        task.data.cashOperationId = task.operationId;
                        if (replica) replica.data = task.data;
                        local.put(task.data);
                    }
                    tx.objectStore('pettyCashOutbox').add(task);
                    if (replica) tx.objectStore('pettyCashMirrorOutbox').put(replica);
                } catch { tx.abort(); }
            };
        });
    }

    // Solo se retiran las revisiones leídas antes de salir a la red, nunca altas posteriores.
    async retireCashGroup(entries, valid) {
        await this.init();
        return new Promise((resolve,reject) => {
            assertLocalWipeCurrent();
            const tx = this.db.transaction(['pettyCashOutbox'],'readwrite');
            assertLocalWipeTransaction(tx);
            const store = tx.objectStore('pettyCashOutbox');
            tx.oncomplete = () => resolve(true);
            tx.onabort = () => reject(tx.error || Error('Cierre de caja pendiente'));
            for (const entry of entries) {
                const read = store.get(entry.key);
                read.onsuccess = () => {
                    const row = read.result;
                    if (!valid() || !row || row.ownerUid !== entry.ownerUid
                        || row.operationId !== entry.operationId || row.ts !== entry.ts
                        || row.id !== entry.id || row.op !== entry.op || row.col !== entry.col) {
                        tx.abort();
                        return;
                    }
                    store.delete(entry.key);
                };
            }
        });
    }

    async atomicUpdate(entries) {
        return this._trackPrimaryWrite(Array.isArray(entries)?entries.map(entry=>entry?.storeName):[],async()=>{
        if (!Array.isArray(entries) || entries.length === 0) return true;
        await this.init();
        return new Promise((resolve, reject) => {
            const storeNames = [...new Set(entries.map(entry => entry.storeName))];
            assertLocalWipeCurrent();
            const transaction = this.db.transaction(storeNames, 'readwrite');
            assertLocalWipeTransaction(transaction);
            let failure;
            const abort=error=>{failure ||= error;try{transaction.abort();}catch(_){reject(failure);}};
            transaction.oncomplete = () => resolve(true);
            transaction.onerror = () => reject(
                failure || transaction.error || new Error('Atomic IndexedDB update failed')
            );
            transaction.onabort = transaction.onerror;
            try{
                const queueRows=[];
                for(const entry of entries){
                    const row=this._serializeForIDB(entry.data);
                    if(entry.storeName==='mainSyncOutbox')queueRows.push(row);
                    else transaction.objectStore(entry.storeName).put(row);
                }
                if(queueRows.length)putOrdinaryMainQueueRows(transaction.objectStore('mainSyncOutbox'),queueRows,abort);
            }catch(error){abort(error);}
        });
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
            assertLocalWipeCurrent();
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            assertLocalWipeTransaction(tx);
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
        const now = Date.now();
        return this._mutateReceipt(txId, existing => ({
            ...existing, ...metadata, txId, originalBlob,
            originalId: globalThis.crypto?.randomUUID?.() || generateUUID(),
            previewDataUrl,
            status: 'local-only', storage: 'local-only',
            queueStatus: metadata.queueStatus || 'queued',
            ocrStatus: metadata.ocrStatus || 'pending',
            userConfirmedAt: metadata.userConfirmedAt || null,
            uploadStatus: 'deferred', uploadAttempts: 0, nextUploadRetryAt: 0,
            remoteVersion: null, remotePath: null, remoteUploadToken: null,
            remoteVerifiedAt: null, localOriginalPrunedAt: null,
            attempts: 0, lastError: metadata.lastError ?? null,
            createdAt: existing?.createdAt || now, updatedAt: now
        }));
    }

    // Conservar el Blob nativo. null indica ausencia y false una versión sustituida.
    async _mutateReceipt(txId, mutate) {
        await this.init();
        return new Promise((resolve,reject) => {
            assertLocalWipeCurrent();
            const tx = this.db.transaction(['pettyCashReceipts'],'readwrite');
            assertLocalWipeTransaction(tx);
            const store = tx.objectStore('pettyCashReceipts');
            const read = store.get(txId);
            let result;
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(tx.error || Error('Comprobante sin confirmar'));
            read.onsuccess = () => {
                try {
                    result = mutate(read.result);
                    if (result) store.put(result);
                } catch (error) { tx.abort(); reject(error); }
            };
        });
    }

    _sameReceipt(existing, expected) {
        return !!expected.ownerUid && existing.ownerUid === expected.ownerUid
            && existing.originalId === expected.originalId
            && existing.userConfirmedAt === expected.userConfirmedAt
            && existing.queueStatus === 'confirmed' && existing.uploadStatus !== 'uploaded'
            && !!existing.originalBlob && expected.valid();
    }

    async updateReceiptJob(txId, patch = {}, expected = null) {
        if (!txId) return null;
        return this._mutateReceipt(txId, existing => {
            if (!existing) return null;
            if (expected && !this._sameReceipt(existing,expected)) return false;
            return {...existing,...patch,txId,updatedAt:Date.now()};
        });
    }

    async finalizeReceiptBackup(txId, patch = {}) {
        if (!txId) return null;
        const {expected,...remote} = patch;
        return this._mutateReceipt(txId, existing => {
            if (!existing) return null;
            if (!expected || !this._sameReceipt(existing,expected)
                || !remote.remoteVersion || !remote.remoteUploadToken
                || remote.remoteUploadToken !== (existing.originalId || expected.token)
                || remote.remotePath !== [existing.ownerUid,txId,remote.remoteUploadToken].join('/')
                || !(remote.remoteVerifiedAt > 0)) return false;
            const now = Date.now();
            const record = {...existing,...remote,txId,status:'uploaded',storage:'supabase',
                uploadStatus:'uploaded',updatedAt:now};
            if (record.previewDataUrl && record.remotePath && record.remoteVerifiedAt > 0) {
                delete record.originalBlob;
                record.localOriginalPrunedAt = now;
            }
            return record;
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
            assertLocalWipeCurrent();
            const tx = this.db.transaction(['pettyCashReceipts'], 'readwrite');
            assertLocalWipeTransaction(tx);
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
    async batchUpdate(storeName, records, intent = null) {
        return this._trackPrimaryWrite([storeName,...(intent?['mainSyncOutbox']:[])],async()=>{
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        if (!records || records.length === 0) {
            if (intent) throw Error('Sin registros para el envío protegido');
            return 0;
        }
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        return new Promise((resolve, reject) => {
            if (intent && !intent.valid()) {
                reject(Object.assign(new Error('Guardado interrumpido por cambio de contexto'), {code:'stale-intent'}));
                return;
            }
            const queue = !!intent;
            const stores = queue ? [storeName, 'mainSyncOutbox'] : [storeName];
            if (intent?.loan) stores.push('employees');
            const candidates = new Map();
            if (this.db.objectStoreNames.contains(SA_AUDIT_STORE)) {
                for (const [name, rows] of [[storeName, records], ['employees', intent?.loan ? intent.employees : []]]) {
                    if (name !== 'attendance' && name !== 'employees') continue;
                    for (const row of rows || []) {
                        const item = pendingSaAudit(name, row);
                        if (item) candidates.set(`${name}:${name === 'attendance' ? row.key : row.id}`, item);
                    }
                }
                if (candidates.size) stores.push(SA_AUDIT_STORE);
            }
            const captured = [];
            assertLocalWipeCurrent();
            const transaction = this.db.transaction(stores, 'readwrite');
            assertLocalWipeTransaction(transaction);
            const store = transaction.objectStore(storeName);
            let count = 0,failure;
            const abort=error=>{failure=error;try{transaction.abort();}catch(_){reject(error);}};
            transaction.onabort = () => reject(failure || transaction.error || new Error('Guardado cancelado'));
            transaction.oncomplete = () => {
                if (queue) intent.committed = true;
                if (intent?.loan) intent.loan.committed = true;
                for (const [name, row, item] of captured) completeSaAudit(name, row, item);
                resolve(count);
            };
            transaction.onerror = () => {
                const err = transaction.error || new Error('Transacción abortada o fallida sin error explícito');
                console.error(`❌ Transacción fallida en ${storeName}:`, err);
                reject(err);
            };
            try {
                // El último valor local y la tarea salen de la misma copia serializada.
                // Las lecturas y los put comparten transacción para excluir otra pestaña.
                const write = (target, rows, plan) => {
                    if(target.name==='mainSyncOutbox'){
                        if(plan)throw Error('No se admite una cola como registro de origen');
                        putOrdinaryMainQueueRows(target,rows.map(row=>this._serializeForIDB(row)),abort);
                        return;
                    }
                    const byKey = new Map();
                    for (const record of rows) {
                        const row = this._serializeForIDB(record);
                        byKey.set(row[target.keyPath], row);
                        const audit = candidates.get(`${target.name}:${row[target.keyPath]}`);
                        if (!plan && !audit) { target.put(row); continue; }
                        const read = target.get(row[target.keyPath]);
                        read.onsuccess = () => {
                            const old = read.result;
                            if (plan && (!plan.valid() || this._isDatasetEpochStale()
                                || Number(old?.updatedAt || 0) > Number(row.updatedAt || 0)
                                || Number(old?.noteUpdatedAt || 0) > Number(row.noteUpdatedAt || 0)
                                || (old?.deletedAt && !row.deletedAt && old.deletedAt >= (row.updatedAt || 0)))) {
                                transaction.abort();
                                return;
                            }
                            if (plan && old?.recoveryProtected && target.name === 'attendance') row.recoveryProtected = true;
                            if (audit && !this._isDatasetEpochStale()) {
                                const event = buildSaAuditEvent(audit, old, row);
                                if (event) transaction.objectStore(SA_AUDIT_STORE).add(event);
                                captured.push([target.name, row, audit]);
                            }
                            target.put(row);
                        };
                    }
                    if (!plan) return;
                    const outbox = transaction.objectStore('mainSyncOutbox');
                    for (const entry of plan.entries) {
                        if(isProtectedPrimaryIntent(entry))throw protectedQueueWriteError();
                        if (entry.kind === 'daily') {
                            const payload = {};
                            for (const key of Object.keys(entry.records)) {
                                const row = byKey.get(key);
                                if (!row || row.employeeId !== entry.records[key].employeeId
                                    || row.date !== entry.records[key].date
                                    || row.projectId !== entry.records[key].projectId) throw Error('Cambió el alcance del día');
                                const {key: localKey, recoveryProtected, ...data} = row;
                                payload[key] = data;
                            }
                            outbox.add(this._serializeForIDB({...entry,records:payload}));
                        } else {
                            const row = byKey.get(entry.ledger.id);
                            if (!row || row.deletedAt || row.projectId !== entry.ledger.projectId
                                || JSON.stringify(row.loans) !== JSON.stringify(entry.ledger.loans)
                                || JSON.stringify(row.loanAgreements) !== JSON.stringify(entry.ledger.loanAgreements))
                                throw Error('Cambió el libro de préstamos');
                            outbox.add(this._serializeForIDB(entry));
                        }
                    }
                };
                write(store, records, intent);
                count = records.length;
                if (intent?.loan) write(transaction.objectStore('employees'), intent.employees, intent.loan);
            } catch (error) {
                abort(failure||error);
            }
        });
        });
    }

    /** Deletes several keys atomically in a single IndexedDB transaction. */
    async batchDelete(storeName, keys) {
        return this._trackPrimaryWrite([storeName],async()=>{
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        if (!Array.isArray(keys) || keys.length === 0) return 0;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return 0;
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const transaction = this.db.transaction([storeName], 'readwrite');
            assertLocalWipeTransaction(transaction);
            const store = transaction.objectStore(storeName);
            let failure;
            transaction.oncomplete = () => resolve(keys.length);
            transaction.onerror = () => reject(
                transaction.error || new Error(`Batch delete failed for ${storeName}`)
            );
            transaction.onabort = () => reject(
                failure || transaction.error || new Error(`Batch delete aborted for ${storeName}`)
            );
            if(storeName==='mainSyncOutbox'){
                for(const key of keys){
                    const read=store.get(key);
                    read.onsuccess=()=>{
                        if(isProtectedPrimaryIntent(read.result)){
                            failure=protectedQueueWriteError();transaction.abort();return;
                        }
                        store.delete(key);
                    };
                }
            }else keys.forEach(key => store.delete(key));
        });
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
    async atomicMutate(storeName, key, mutator) {
        return this._trackPrimaryWrite([storeName],async()=>{
        if (typeof mutator !== 'function') {
            throw new TypeError('atomicMutate requires a synchronous mutator');
        }
        await this.init();
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const transaction = this.db.transaction([storeName], 'readwrite');
            assertLocalWipeTransaction(transaction);
            const store = transaction.objectStore(storeName);
            const request = store.get(key);
            let result;
            let mutationError = null;

            request.onsuccess = () => {
                try {
                    const protectedOriginal=storeName==='mainSyncOutbox'&&isProtectedPrimaryIntent(request.result);
                    result = mutator(request.result);
                    if (!result || typeof result.write !== 'boolean' || !('value' in result)) {
                        throw new TypeError('atomicMutate mutator must return { write, value }');
                    }
                    if(protectedOriginal&&(result.remove===true||result.write))throw protectedQueueWriteError();
                    if (result.remove === true && !result.write) {
                        store.delete(key);
                    } else if (result.write) {
                        const row=this._serializeForIDB(result.value);
                        if(storeName==='mainSyncOutbox'){
                            putOrdinaryMainQueueRow(store,row,error=>{mutationError=error;transaction.abort();});
                        }else store.put(row);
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
                mutationError || transaction.error || new Error(`Atomic mutation failed for ${storeName}`)
            );
            transaction.onabort = () => reject(
                mutationError || transaction.error || new Error(`Atomic mutation aborted for ${storeName}`)
            );
        });
        });
    }

    /**
     * Atomically mutates one primary record and writes related record batches
     * in other stores. Used by payroll closure so its loan balances and audit
     * snapshot cannot diverge after a crash between local writes.
     */
    async atomicMutateWithBatches(storeName, key, mutator, batches = []) {
        return this._trackPrimaryWrite([storeName,...(Array.isArray(batches)?batches.map(batch=>batch?.storeName):[])],async()=>{
        if (typeof mutator !== 'function') {
            throw new TypeError('atomicMutateWithBatches requires a synchronous mutator');
        }
        const validBatches = (batches || []).filter(batch =>
            batch?.storeName && Array.isArray(batch.records)
        );
        await this.init();
        return new Promise((resolve, reject) => {
            const storeNames = [...new Set([storeName, ...validBatches.map(batch => batch.storeName)])];
            assertLocalWipeCurrent();
            const transaction = this.db.transaction(storeNames, 'readwrite');
            assertLocalWipeTransaction(transaction);
            const primaryStore = transaction.objectStore(storeName);
            const request = primaryStore.get(key);
            let result;
            let mutationError = null;
            const abort=error=>{mutationError ||= error;try{transaction.abort();}catch(_){reject(mutationError);}};

            request.onsuccess = () => {
                try {
                    const protectedOriginal=storeName==='mainSyncOutbox'&&isProtectedPrimaryIntent(request.result);
                    result = mutator(request.result);
                    if (!result || typeof result.write !== 'boolean' || !('value' in result)) {
                        throw new TypeError('atomicMutateWithBatches mutator must return { write, value }');
                    }
                    if(protectedOriginal&&result.write)throw protectedQueueWriteError();
                    const queueRows=[];
                    const put=(target,value)=>{
                        const row=this._serializeForIDB(value);
                        if(target.name==='mainSyncOutbox')queueRows.push(row);
                        else target.put(row);
                    };
                    if (result.write) {
                        put(primaryStore,result.value);
                        for (const batch of validBatches) {
                            const relatedStore = transaction.objectStore(batch.storeName);
                            for (const record of batch.records) {
                                put(relatedStore,record);
                            }
                        }
                        if(queueRows.length)putOrdinaryMainQueueRows(transaction.objectStore('mainSyncOutbox'),queueRows,abort);
                    }
                } catch (error) {
                    abort(error);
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
        });
    }

    /**
     * Exact queue selection over the existing V23 kind/status indexes.
     * Multi-value queries share ONE readonly snapshot and preserve primary
     * key order. Older stores without the index get a filtered full read;
     * storage errors/aborts never return a misleading empty selection.
     */
    async readMainQueueIndex(indexName, values) {
        const selection = Array.isArray(values) ? Array.from(values) : [];
        if (!['kind', 'status'].includes(indexName) ||
            !selection.length || selection.some(value => typeof value !== 'string' || !value)) {
            throw new TypeError('Selección de cola inválida');
        }
        const unique = [...new Set(selection)];
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['mainSyncOutbox'], 'readonly');
            const store = tx.objectStore('mainSyncOutbox');
            const candidate = store.indexNames.contains(indexName) ? store.index(indexName) : null;
            // A legacy index with the right NAME is not proof of the right
            // definition, or the right primary-key field. Do not interpret a
            // malformed index as an empty queue or sort on the wrong key.
            const index = store.keyPath === 'key' && store.autoIncrement &&
                candidate?.keyPath === indexName && !candidate.multiEntry && !candidate.unique
                ? candidate : null;
            const requests = index ? unique.map(value => index.getAll(value)) : [store.getAll()];
            let readError = null;
            for (const request of requests) {
                request.onerror = () => { readError = request.error; };
            }
            tx.onabort = () => reject(readError || tx.error || new Error('Lectura de cola cancelada'));
            tx.onerror = () => reject(readError || tx.error || new Error('No se pudo consultar la cola'));
            tx.oncomplete = () => {
                try {
                    const rows = requests.flatMap(request => request.result || [])
                        .filter(row => unique.includes(row?.[indexName]));
                    if (index && unique.length > 1) rows.sort((a, b) => indexedDB.cmp(a.key, b.key));
                    resolve(rows);
                } catch (error) { reject(error); }
            };
        });
    }

    /**
     * Observe candidates, then revalidate and replace in ONE readwrite
     * transaction. Concurrent distinct snapshots are not assumed to contain
     * each other's edits. The planner may retire only unchanged observed rows;
     * it sees all current rows separately to detect equivalent deletions.
     * Never report success before the durable commit.
     */
    async coalesceMainQueue(kind, planner, isCurrent = () => true) {
        return this._trackPrimaryWrite(['mainSyncOutbox'],async()=>{
        if (typeof kind !== 'string' || !kind || typeof planner !== 'function') {
            throw new TypeError('Consolidación de cola inválida');
        }
        // Ordinary queue work must not initialize the inactive producer.
        // Resolve the read-only predicate before opening the transaction,
        // avoiding a startup module cycle and awaits inside IndexedDB.
        const isAdmittedPrimaryIntentAppend=kind===PRIMARY_GENERATION_INTENT_KIND
            ? (await import('./PrimaryGenerationIntentOutbox.js')).isAdmittedPrimaryIntentAppend
            : ()=>false;
        if (!isCurrent()) throw new Error('Cambió la sesión durante la consolidación');
        await this.init();
        if (!isCurrent()) throw new Error('Cambió la sesión durante la consolidación');
        const observed = await this.readMainQueueIndex('kind', [kind]);
        if (!isCurrent()) throw new Error('Cambió la sesión durante la consolidación');
        const primitiveKeys = new Map(observed.filter(row => typeof row.key === 'string' || typeof row.key === 'number')
            .map(row => [row.key, row]));
        const findObserved = row => typeof row.key === 'string' || typeof row.key === 'number'
            ? primitiveKeys.get(row.key)
            : observed.find(old => indexedDB.cmp(old.key, row.key) === 0);
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const tx = this.db.transaction(['mainSyncOutbox'], 'readwrite');
            assertLocalWipeTransaction(tx);
            const store = tx.objectStore('mainSyncOutbox');
            let failure = null;
            let queued = false;
            const abort = err => {
                failure = err;
                try { tx.abort(); } catch (_) { /* already aborted */ }
            };
            const assertCurrent = () => {
                if (!isCurrent()) throw new Error('Cambió la sesión durante la consolidación');
            };
            const watch = request => {
                request.onerror = () => { failure = request.error; };
                request.onsuccess = () => {
                    try { assertCurrent(); } catch (error) { abort(error); }
                };
            };
            tx.onabort = () => reject(failure || tx.error || new Error('Consolidación de cola cancelada'));
            tx.onerror = () => { if (!failure) failure = tx.error; };
            tx.oncomplete = () => resolve(queued);
            try {
                // Noncanonical primary keys cannot be safely retired by row.key.
                // Fail closed for writes; readMainQueueIndex still supports legacy reads.
                if (store.keyPath !== 'key' || !store.autoIncrement) {
                    throw new Error('Clave de cola incompatible; no se modificaron los pendientes');
                }
                const candidate = store.indexNames.contains('kind') ? store.index('kind') : null;
                const index = candidate?.keyPath === 'kind' && !candidate.multiEntry && !candidate.unique
                    ? candidate : null;
                // Globally last primary key, without cloning unrelated payloads.
                // A nonnumeric last key cannot certify enqueue chronology.
                let lastKey;
                const last = store.openKeyCursor(null, 'prev');
                last.onerror = () => { failure = last.error; };
                last.onsuccess = () => { lastKey = last.result?.primaryKey; };
                const request = index ? index.getAll(kind) : store.getAll();
                request.onerror = () => { failure = request.error; };
                request.onsuccess = () => {
                    try {
                        assertCurrent();
                        const rows = (request.result || []).filter(row => row?.kind === kind);
                        const eligible = rows.filter(row => sameQueueData(findObserved(row), row));
                        const eligibleSet = new Set(eligible);
                        const lastOfQueue = typeof lastKey === 'number'
                            ? rows.find(row => Object.is(row.key, lastKey)) : undefined;
                        const plan = planner(eligible, rows, lastOfQueue);
                        if (plan === null) return;
                        if (!plan?.entry || plan.entry.kind !== kind || 'key' in plan.entry ||
                            (isProtectedPrimaryIntent(plan.entry)&&!(kind===PRIMARY_GENERATION_INTENT_KIND&&isAdmittedPrimaryIntentAppend(plan.entry))) ||
                            !Array.isArray(plan.remove) || Array.from(plan.remove).some(row => !eligibleSet.has(row) || isProtectedPrimaryIntent(row))) {
                            throw new TypeError('Plan de consolidación inválido');
                        }
                        const next = this._serializeForIDB(plan.entry);
                        // A→B→A is not A,B. Never skip a repeated intent if a
                        // different operation of ANY kind is between the two.
                        if (lastOfQueue && !eligibleSet.has(lastOfQueue) &&
                            sameQueueIntent(lastOfQueue, next)) return;
                        // add rather than put: an unrelated row can never be overwritten.
                        watch(store.add(next));
                        for (const row of new Set(plan.remove)) watch(store.delete(row.key));
                        queued = true;
                    } catch (error) { abort(error); }
                };
            } catch (error) { abort(error); }
        });
        });
    }

    async mainQueueDestructionAllowed(){
        await this.init();
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(['mainSyncOutbox'],'readonly');
            let allowed=true;
            tx.onabort=()=>reject(tx.error||new Error('No se pudo revisar la cola principal'));
            tx.oncomplete=()=>resolve(allowed);
            const request=tx.objectStore('mainSyncOutbox').openCursor();
            request.onsuccess=()=>{
                const cursor=request.result;if(!cursor)return;
                if(!discardableMainQueueRow(cursor.value)){allowed=false;return;}
                cursor.continue();
            };
        });
    }

    async clearMainQueueForDataOperation({cloudDownloadToken}={}){
        return this._trackPrimaryWrite(['mainSyncOutbox'],async()=>{
        await this.init();
        return new Promise((resolve,reject)=>{
            assertLocalWipeCurrent({cloudDownloadToken});
            const tx=this.db.transaction(['mainSyncOutbox'],'readwrite');
            assertLocalWipeTransaction(tx,{cloudDownloadToken});
            const store=tx.objectStore('mainSyncOutbox');
            let blocked=false,error=null;
            tx.onabort=()=>blocked?resolve(false):reject(error||tx.error||new Error('No se confirmó la purga protegida'));
            tx.oncomplete=()=>resolve(true);
            const request=store.openCursor();
            request.onsuccess=()=>{
                try{
                    assertLocalWipeCurrent({cloudDownloadToken});
                    const cursor=request.result;
                    if(cursor){
                        if(!discardableMainQueueRow(cursor.value)){blocked=true;tx.abort();return;}
                        cursor.continue();return;
                    }
                    store.clear();
                }catch(e){error=e;try{tx.abort();}catch(_){}}
            };
        });
        });
    }

    // Una sola vista consistente. No retener fotos, fichas ni copias completas en el indicador.
    async queueMetadata() {
        await this.init();
        const stores = ['mainSyncOutbox','pettyCashOutbox','pettyCashMirrorOutbox','pettyCashReceipts'];
        return new Promise((resolve,reject) => {
            const tx = this.db.transaction(stores,'readonly');
            const rows = [];
            tx.onabort = () => reject(tx.error || Error('No se pudo leer la cola'));
            tx.oncomplete = () => resolve(rows);
            for (const name of stores) {
                const request = tx.objectStore(name).openCursor();
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor) return;
                    const r = cursor.value;
                    if (name === 'pettyCashReceipts') {
                        if (r.queueStatus === 'confirmed' && r.originalBlob && r.userConfirmedAt > 0
                            && r.uploadStatus !== 'uploaded') {
                            rows.push({ownerUid:r.ownerUid,status:'pending',retryAt:r.nextUploadRetryAt});
                        }
                    } else if (r.status === 'pending' || r.status === 'dead') {
                        const {ownerUid,status,operationId,kind,entity,id} = r;
                        rows.push({ownerUid,status,operationId,kind,entity,id,retryAt:r.retryAt || r.nextRetryAt});
                    }
                    cursor.continue();
                };
            }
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
        return this._trackPrimaryWrite([storeName],async()=>{
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const transaction = this.db.transaction([storeName], 'readwrite');
            this._watchPrimaryWriteTransaction(transaction,[storeName]);
            assertLocalWipeTransaction(transaction);
            const store = transaction.objectStore(storeName);
            if (storeName==='mainSyncOutbox') {
                let blocked=false;
                const read=store.get(key);
                read.onsuccess=()=>{
                    if(isProtectedPrimaryIntent(read.result)){blocked=true;return;}
                    store.delete(key);
                };
                transaction.oncomplete=()=>resolve(!blocked);
                transaction.onabort=()=>reject(transaction.error||Error('No se pudo retirar el envío'));
                return;
            }
            const request = store.delete(key);
            if (['mainSyncOutbox','pettyCashOutbox','pettyCashMirrorOutbox'].includes(storeName)) {
                transaction.oncomplete = () => resolve(true);
                transaction.onabort = () => reject(transaction.error || Error('No se pudo retirar el envío'));
                return;
            }
            request.onsuccess = () => resolve(true);
            request.onerror = () => reject(request.error);
        });
        });
    }

    async clear(storeName,{explicitLocalWipe=false,cloudDownloadToken}={}) {
        return this._trackPrimaryWrite([storeName],async()=>{
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        await this.init();
        if (isSaveStateOwnedStore(storeName) && this._isDatasetEpochStale()) return false;
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent({explicitLocalWipe,cloudDownloadToken});
            const transaction = this.db.transaction([storeName], 'readwrite');
            assertLocalWipeTransaction(transaction,{explicitLocalWipe,cloudDownloadToken});
            const store = transaction.objectStore(storeName);
            let blocked=false;
            transaction.oncomplete = () => resolve(!blocked);
            transaction.onabort = () => reject(transaction.error || new Error('Borrado local cancelado'));
            const remove=()=>{store.clear();};
            if(storeName==='mainSyncOutbox'){
                const scan=store.openCursor();
                scan.onsuccess=()=>{
                    const cursor=scan.result;
                    if(!cursor){remove();return;}
                    if(isProtectedPrimaryIntent(cursor.value)){blocked=true;return;}
                    cursor.continue();
                };
            }else remove();
        });
        });
    }

    async isEmptyAfterLocalWipe(){
        assertLocalWipeCurrent({explicitLocalWipe:true});
        await this.init();
        assertLocalWipeCurrent({explicitLocalWipe:true});
        const stores=Array.from(this.db.objectStoreNames);
        return new Promise((resolve,reject)=>{
            const tx=this.db.transaction(stores,'readonly');
            let empty=true;
            tx.onabort=()=>reject(tx.error||new Error('No se pudo verificar el borrado'));
            tx.onerror=()=>reject(tx.error||new Error('No se pudo verificar el borrado'));
            tx.oncomplete=()=>{
                try{assertLocalWipeCurrent({explicitLocalWipe:true});resolve(empty);}catch(error){reject(error);}
            };
            for(const name of stores){
                const request=tx.objectStore(name).count();
                request.onsuccess=()=>{if(request.result!==0)empty=false;};
            }
        });
    }

    async clearAll({explicitLocalWipe=false}={}) {
        return this._trackPrimaryWrite(['employees'],async()=>{
        await this.init();
        // Explicit local reset: all stores commit or abort together. The
        // request's success event does not prove the transaction committed.
        if (this._isDatasetEpochStale()) return false;
        const stores = Array.from(this.db.objectStoreNames);
        return new Promise((resolve,reject)=>{
            assertLocalWipeCurrent({explicitLocalWipe});
            const tx=this.db.transaction(stores,'readwrite');
            assertLocalWipeTransaction(tx,{explicitLocalWipe});
            let failure,blocked=false;
            tx.onabort=()=>reject(failure||tx.error||new Error('Borrado local cancelado'));
            tx.onerror=()=>{failure ||= tx.error;};
            tx.oncomplete=()=>resolve(!blocked);
            const remove=()=>{
                try {
                    for(const name of stores){
                        const request=tx.objectStore(name).clear();
                        request.onerror=()=>{failure ||= request.error;};
                    }
                }catch(error){failure=error;try{tx.abort();}catch(_){reject(error);}}
            };
            if(stores.includes('mainSyncOutbox')){
                const scan=tx.objectStore('mainSyncOutbox').openCursor();
                scan.onsuccess=()=>{
                    const cursor=scan.result;
                    if(!cursor){remove();return;}
                    if(isProtectedPrimaryIntent(cursor.value)){blocked=true;return;}
                    cursor.continue();
                };
            }else remove();
        });
        });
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
    async acquireLease(name, ownerId, leaseMs, now = Date.now()) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['syncLocks'], 'readwrite');
            const store = tx.objectStore('syncLocks');
            let acquired = false;
            const request = store.get(name);

            request.onsuccess = () => {
                const current = request.result;
                if (!current || current.ownerId === ownerId || current.expiresAt <= now) {
                    store.put({ name, ownerId, expiresAt: now + leaseMs });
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
    async renewLease(name, ownerId, leaseMs, now = Date.now()) {
        await this.init();
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(['syncLocks'], 'readwrite');
            const store = tx.objectStore('syncLocks');
            let renewed = false;
            const request = store.get(name);

            request.onsuccess = () => {
                const current = request.result;
                if (current?.ownerId === ownerId) {
                    store.put({ name, ownerId, expiresAt: now + leaseMs });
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
    async reconcilePettyCashSnapshot(storeName, merge, { isCurrent = null } = {}) {
        if (!['pettyCashProjects', 'pettyCashPeriods', 'pettyCashMovements'].includes(storeName)) {
            throw new TypeError('Unsupported cash collection');
        }
        const staleError = () => Object.assign(new Error('Cash merge aborted: stale session'), { code: 'stale-session' });
        await this.init();
        if (typeof isCurrent === 'function' && !isCurrent()) {
            throw staleError();
        }
        return new Promise((resolve, reject) => {
            assertLocalWipeCurrent();
            const tx = this.db.transaction([storeName, 'pettyCashOutbox'], 'readwrite');
            assertLocalWipeTransaction(tx);
            const store = tx.objectStore(storeName);
            let local, queued, result, failure;
            let pending = 2;
            const abort = error => {
                failure = error;
                try { tx.abort(); } catch (_) {}
            };
            const checkCurrent = () => {
                if (typeof isCurrent === 'function' && !isCurrent()) {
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
                    if (!checkCurrent()) return;
                    attachWriteGuard(store.clear());
                    for (const record of result) attachWriteGuard(store.put(record));
                } catch (error) { abort(error); }
            };
            const records = store.getAll();
            const outbox = tx.objectStore('pettyCashOutbox').getAll();
            records.onsuccess = () => { local = records.result; ready(); };
            outbox.onsuccess = () => { queued = outbox.result; ready(); };
            records.onerror = () => abort(records.error);
            outbox.onerror = () => abort(outbox.error);
            tx.oncomplete = () => resolve(result);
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
        const cashRestore = options.pettyCashRestore;
        const replacementGuard=options.replacementGuard;
        const guards=[cashRestore,replacementGuard].filter(Boolean);
        const current=()=>guards.every(guard=>guard.isCurrent());
        const staleRestore = () => Object.assign(new Error('Cambió la cuenta o los datos durante la restauración local'), { code: 'stale-session' });
        if (!current()) throw staleRestore();
        const pettyCash = cashRestore?.data ?? (Object.prototype.hasOwnProperty.call(options, 'pettyCash')
            ? options.pettyCash : state?.pettyCash);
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
        const transactionStores = [...storesToReplace, ...(payrollClosures.length ? ['payrollClosures'] : []),
            ...(cashRestore ? ['pettyCashOutbox'] : [])];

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
            assertLocalWipeCurrent(options);
            if(!current())throw staleRestore();
            const tx = this.db.transaction(transactionStores, 'readwrite');
            assertLocalWipeTransaction(tx,options);
            let operationError = null;
            let settled = false;
            const abortStale = () => {
                operationError = staleRestore();
                try { tx.abort(); } catch (_) { /* already completing */ }
            };
            const subscriptions=guards.map(guard=>guard.subscribe?.(abortStale)).filter(fn=>typeof fn==='function');
            const unsubscribe=()=>subscriptions.forEach(fn=>fn());
            const assertCurrent = () => {
                if (!current()) throw staleRestore();
            };
            const guardRequest = req => {
                if (guards.length) req.addEventListener('success', () => {
                    if (!current()) abortStale();
                }, { once: true });
                return req;
            };
            const fail = () => {
                if (settled) return;
                settled = true;
                unsubscribe();
                reject(operationError || tx.error || new Error('Atomic full-state replacement failed'));
            };
            tx.oncomplete = () => {
                if (settled) return;
                settled = true;
                unsubscribe();
                if(!current()){reject(staleRestore());return;}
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
                assertCurrent();
                storesToReplace.filter(name => !cashRestore || !cashStores.includes(name)).forEach(name => guardRequest(tx.objectStore(name).clear()));
                const putAll = (storeName, records) => {
                    if (!storesToReplace.includes(storeName)) return;
                    const store = tx.objectStore(storeName);
                    records.forEach(record => guardRequest(store.put(this._serializeForIDB(record))));
                };
                for (const closure of payrollClosures) {
                    const store = tx.objectStore('payrollClosures');
                    const request = guardRequest(store.get(closure.id));
                    request.onsuccess = () => {
                        try {
                            assertCurrent();
                            const merged = resolveRestoredPayrollClosure(request.result, closure);
                            if (merged.write) guardRequest(store.put(this._serializeForIDB(merged.value)));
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
                    guardRequest(store.put({ key: '__full_replace_write_probe__' }));
                    guardRequest(store.delete('__full_replace_write_probe__'));
                }
                if (storesToReplace.includes('settings')) {
                    const store = tx.objectStore('settings');
                    if (state.settings) guardRequest(store.put(this._serializeForIDB({ ...state.settings, key: 'app' })));
                    if (protectedKeys.size > 0) {
                        guardRequest(store.put(this._serializeForIDB({
                            key: ATTENDANCE_RECOVERY_PROTECTION_KEY,
                            version: 1,
                            source: 'full-import',
                            createdAt: Number(options.recoveryProtectionCreatedAt) || Date.now(),
                            recordKeys: [...protectedKeys]
                        })));
                    }
                }
                if (cashRestore) {
                    const queued = guardRequest(tx.objectStore('pettyCashOutbox').getAll());
                    queued.onsuccess = () => {
                        try {
                            assertCurrent();
                            for (const [index, col] of ['projects', 'periods', 'movements'].entries()) {
                                const name = pettyCashStores[index];
                                const store = tx.objectStore(name);
                                const local = guardRequest(store.getAll());
                                local.onsuccess = () => {
                                    try {
                                        assertCurrent();
                                        const merged = cashRestore.merge(col, local.result, queued.result);
                                        const prepared = cashRestore.queueForCollection
                                            ? cashRestore.queueForCollection(col, merged, queued.result)
                                            : { records: merged, tasks: [] };
                                        assertCurrent();
                                        guardRequest(store.clear());
                                        putAll(name, prepared.records);
                                        for (const task of prepared.tasks) {
                                            guardRequest(tx.objectStore('pettyCashOutbox').add(this._serializeForIDB(task)));
                                        }
                                    } catch (error) {
                                        operationError = error;
                                        try { tx.abort(); } catch (_) { fail(); }
                                    }
                                };
                            }
                        } catch (error) {
                            operationError = error;
                            try { tx.abort(); } catch (_) { fail(); }
                        }
                    };
                } else if (pettyCash) {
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
    async saveState(state, options = {}) {
        return this._trackPrimaryWrite(['employees'],async()=>{
        assertLocalWipeCurrent(options);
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
                stats.employees = await this.batchUpdate('employees', [...empMap.values()].filter(writable('employees', e => e?.id)), options.__loanIntent);
                // 🛡️ C02-NEW-1: re-verificar la época tras CADA await — si un
                // mutación durable del dataset comprometió durante el vuelo, no emitir los
                // writes restantes (silencioso, sin lanzar: un throw caería al
                // fallback localStorage de _persistLocalState y persistiría el
                // dataset pre-import).
                if (this._isDatasetEpochStale()) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (employees).');
                    return stats;
                }
                stats.positions = await this.batchUpdate('positions', (state.positions || []).filter(writable('positions', p => p?.id)));
                if (this._isDatasetEpochStale()) {
                    console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (positions).');
                    return stats;
                }
                stats.leaders = await this.batchUpdate('leaders', [...leadMap.values()].filter(writable('leaders', l => l?.id)));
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

            const daily = options.__dailyIntent;
            if (isGranular && (options.__loanIntent || options.loanEmployeeIds?.length)) {
                const ids = new Set((options.loanEmployeeIds || options.__loanIntent.entries.map(e => e.ledger.id)).map(String));
                const employees = (state.employees || []).filter(e => ids.has(String(e.id)))
                    .filter(writable('employees', e => e?.id));
                if (employees.length !== ids.size) throw Error('Falta un empleado del abono');
                if (daily && options.__loanIntent) {
                    daily.loan = options.__loanIntent;
                    daily.employees = employees;
                } else {
                    stats.employees = await this.batchUpdate('employees', employees, options.__loanIntent);
                }
            }
            stats.attendance = await this.batchUpdate('attendance', attToSave.filter(writable('attendance', r => r?.key)), daily);
            if (daily?.loan?.committed) stats.employees = daily.employees.length;

            // 🛡️ C02-NEW-1: misma re-verificación de época antes de pisar
            // settings — es el upsert final del vuelo y el más persistente
            // (el save post-commit nunca limpia la fila key:'app').
            if (this._isDatasetEpochStale()) {
                console.warn('🛡️ IndexedDB: guardado local obsoleto — mutación durable del dataset comprometió durante el vuelo; se detiene el guardado (attendance/settings).');
                return stats;
            }
            if (state.settings) {
                // L3: key:'app' va DESPUÉS del spread para que un eventual
                // state.settings.key no pise el keyPath del store.
                await this.update('settings', { ...state.settings, key: 'app' });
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
        });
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
        return this._trackPrimaryWrite(['employees'],async()=>{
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
        });
    }

    // Migrar desde localStorage
    async migrateFromLocalStorage(storageKey = 'asistencia-data') {
        return this._trackPrimaryWrite(['employees'],async()=>{
        try {
            assertLocalWipeCurrent();
            const key=localStorageKeyForRevision(storageKey),backupKey=localStorageKeyForRevision(storageKey+'-backup');
            const oldData = localStorage.getItem(key);
            if (!oldData) return false;

            const parsed = decodeLocalFallback(oldData);
            if(!parsed)return false;
            const data = parsed.data || parsed;

            // Usamos saveState para asegurar que la deduplicación proactiva se aplique
            // El formato de data de localStorage coincide con el que espera saveState
            await this.saveState(data, { clearFirst: true });
            assertLocalWipeCurrent();
            localStorage.setItem(backupKey, oldData);
            assertLocalWipeCurrent();
            return true;
        } catch (error) {
            console.error('❌ Error en migración:', error);
            return false;
        }
        });
    }
}
const PRIMARY_DOWNLOAD_WRITE_STORES=new Set([...SAVE_STATE_OWNED_STORES,'mainSyncOutbox','sync_queue',
    'projects','projectPayrollConfigs','payrollClosures']);
export const indexedDBService = new IndexedDBService();
export default indexedDBService;
