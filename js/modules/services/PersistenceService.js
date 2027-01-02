import {readCloudOperationRecovery,readCloudOperationEpoch,cloudOperationEpochForPage,isCloudOperationEpochStale,legacyDeleteStorageBase} from './CloudOperationRecovery.js';
import {createCrossTabLock,MAIN_OUTBOX_LOCK} from './CrossTabLock.js';
import { captureBackupDatasetGeneration, noteBackupDatasetReplacement, captureOutboxDataset, ownerStamp, canDrainOwner, belongsToDataset, canQueueInterruptedDaily } from './OutboxOwner.js';
import { createIntegrityRound } from './diagnostics/IntegrityDiagnostics.js';
/**
 * 💾 PersistenceService.js - Central de Persistencia
 * Coordina el guardado de datos entre IndexedDB, LocalStorage y Firebase.
 */

import { recordSaveTracking, recordIntegrityStartTracking, recordIntegrityTracking, firestoreTracker } from './diagnostics/FirestoreTracking.js';
import { state, stateManager, toRaw } from '../core/AppState.js';
import { buildAttendanceIndex, invalidateEmployeeStats, invalidateAllStats } from '../core/AppState.js';
import FirebaseService from './FirebaseService.js';
import { auth } from '../data/firebase.js';
import { PayrollClosureRepository } from '../features/payroll/PayrollClosureRepository.js';
import indexedDBService from './IndexedDBService.js';
import dataService from './DataService.js';
import { EmployeeRepository } from './EmployeeRepository.js';
import { PositionRepository } from './PositionRepository.js';
import { LeaderRepository } from './LeaderRepository.js';
import { unionById } from './EmployeeMerge.js';
import { backfillNestedIds } from './LoanIdBackfill.js';
import { SyncStatus } from './SyncStatus.js';
import { recordEntitiesSyncOk } from './EntitiesSyncStamp.js';
import { saveOutcomeNotifier } from './SaveOutcomeNotifier.js';
import { SYNC_PAUSE_ENABLED, isSyncPaused, isDownloadPaused } from './SyncPauseService.js';
import { shouldAttemptAutoSnapshot } from './AutoSnapshotPolicy.js';
import { MainSyncStore, initMainSyncLifecycle } from './MainSyncStore.js';
import { createMirrorCadence, getMirrorCadenceMs } from './MirrorCadence.js';
import { redactSensitiveBackup } from './BackupRedaction.js';
import { Notification as NotificationSystem } from '../components/Notification.js';
import { generateUUID, slugify } from '../utils/Helpers.js';
import { regeneratePettyCashIds } from './PettyCashIdRegen.js';
import { PettyCashStore } from '../features/pettycash/PettyCashStore.js';
import { debug } from '../utils/Debug.js';
import { stageSaAudit, clearSaAuditCandidates } from '../features/audit/SaMutationAudit.js';
import { stampAttendanceWrite, tombstoneAttendanceWrite } from '../features/attendance/AttendanceRecordWriter.js';
import { createAttendanceRangeLoader } from './AttendanceRangeLoader.js';
import { mergeAttendanceRecords } from '../features/attendance/AttendanceMerge.js';
import { ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED } from '../features/notes/NotesCenterRollout.js';
import { createAttendanceCachePruner } from './AttendanceCachePruner.js';
import { attendanceRetentionStart } from './AttendanceRetentionPolicy.js';
import { peekEntityScope, entityInScope, sameEffectiveProject, effectiveProjectId } from '../features/projects/ProjectContext.js';
import { employeeNumberIdentityKey, sameEmployeeNumber } from '../features/employees/EmployeeNumberIdentity.js';
import { sanitizeExportConfig } from './ExportConfigSanitizer.js';
import { isDetachedRestoreSyncBlocked } from './DetachedRestoreGuard.js';
import { getLocalOwnerUid, getLocalOwnerRevision } from './LocalDataOwner.js';

// Importar clases de entidad para inflar datos
import { Employee } from '../features/employees/Employee.js';
import { withoutMergedAway } from '../features/employees/EmployeeMergeRegistry.js';
import { Position } from '../features/employees/Position.js';
import { Leader } from '../features/employees/Leader.js';
import { Attendance } from '../features/attendance/Attendance.js';
import { getDemoSeed, assertSafeToLoadDemoData } from '../data/DemoSeed.js';
import { isSealedCloudCommitReceipt, isSealedCoherentSourceCurrent, isConfirmedCoherentPublication, PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from './PrimaryCloudLocalCommit.js';
import { inspectPrimaryCommitStartup } from './PrimaryReceiptStartup.js';
import { announceDatasetReplaced, DATASET_REPLACED_LS_KEY, isLocalWipeGenerationStale, ownsActiveLocalWipe, currentLocalWipeRevision,currentStableCloudDownloadRevision,localStorageKeyForRevision,clearLocalStorageRevision, isCloudDownloadFenced, isCloudDownloadStale, readDatasetReplacement, localStorageFamilyIsEmpty, confirmedCloudDownloadRevision, retainAtomicDownloadFence, setPrimaryCommitStartupHold } from './CrossTabDatasetGuard.js';

// ⚡ Debounce de guardado: colapsa llamadas rápidas en un solo guardado
let _saveDebounceTimer = null;
let _pendingSaveOptions = {};
// Read-only admission counters for explicit atomic cloud replacement. They
// never consume, flush or change the business contents of any pending save.
let _primarySaveSequence = 0;
let _activePrimarySaves = 0;
let _activePrimaryLocalWrites = 0;
let _activePrimaryEnqueues = 0;
// Diagnostic-only opaque tokens. Never put them into business options,
// snapshots or the outbox; a mixed/unknown batch must stay unattributed.
const saveObservationContexts = new WeakMap();
const captureLogicalObservation = () => {
    try { return firestoreTracker.captureAccountContext(auth?.currentUser?.uid ?? null); }
    catch (_) { return null; }
};
const observationFor = options => saveObservationContexts.get(options) ?? null;
function inheritSaveObservation(target, source) {
    saveObservationContexts.set(target, observationFor(source));
    return target;
}
function mergeSaveObservation(target, previous, nextContext) {
    const prior=observationFor(previous);
    saveObservationContexts.set(target, !saveObservationContexts.has(previous)
        ? nextContext : firestoreTracker.sameAccountContext(prior,nextContext) ? nextContext : null);
    return target;
}
let _fullImportIsolationDepth = 0;
let _projectRepairIsolationDepth = 0;
let _fullImportDeferredPositionDeleteIds = [];
let _localDataWipeInProgress = false;
// H4: slot diferido para saves suspendidos que NO pudieron reanudarse de
// inmediato porque otra isolación de mutación del dataset seguía activa.
let _deferredSuspendedSaveOptions = null;

// ─────────────────────────────────────────────────────────────────────────────
// 🛡️ C01-NEW-1 / C01-NEW-2: época de dataset para guardados locales en vuelo y
// cargas de asistencia por rango.
// ─────────────────────────────────────────────────────────────────────────────
const _datasetEpochRef = { value: 0 };

/** Estampa la época vigente del dataset (y su referencia) en las options. */
function _stampDatasetEpoch(options) {
    if (options && typeof options === 'object') {
        options.__datasetEpochRef = _datasetEpochRef;
        options.__datasetEpoch = _datasetEpochRef.value;
    }
}

function attendanceDateForRecord(key, record) {
    const explicit = record?.date;
    if (/^\d{4}-\d{2}-\d{2}$/.test(explicit || '')) return explicit;
    const suffix = String(key).slice(-10);
    return /^\d{4}-\d{2}-\d{2}$/.test(suffix) ? suffix : null;
}

export function stampDatasetEpochOptions(options = {}) {
    _stampDatasetEpoch(options);
    return options;
}

export function advanceDatasetEpoch(reason = 'full-replace', { expectedReplacementToken } = {}) {
    _datasetEpochRef.value += 1;
    // M2: la época es por pestaña; las demás conservan en memoria el dataset
    // anterior y deben recargar antes de volver a guardarlo.
    if (!announceDatasetReplaced(reason, { onPublished: noteBackupDatasetReplacement, expectedReplacementToken })) {
        // The durable commit has already happened. Do not report it as failed.
        // Its old marker was invalidated; ask the user to reload other tabs.
        try {
            NotificationSystem.warning('Datos guardados. No se pudo avisar a las otras pestañas; ciérralas y recarga antes de crear otro respaldo.');
        } catch (_) {}
    }
    return _datasetEpochRef.value;
}

/** Finalizes the candidate atomic local download only after proving the
 * dedicated revision and the exact publication, not merely a missing fence. */
export function finalizeAtomicCloudDownload(expectedToken,isOwnerCurrent,sealedReceipt){
    try{
        const revision=confirmedCloudDownloadRevision(expectedToken);
        if(typeof isOwnerCurrent!=='function'||!isOwnerCurrent()||!revision||
            JSON.parse(expectedToken).reason!=='cloud-download-in-progress'||
            !isSealedCloudCommitReceipt(sealedReceipt,expectedToken))return false;
        _datasetEpochRef.value+=1;
        let published;
        const announced=announceDatasetReplaced('full-replace',{
            expectedReplacementToken:expectedToken,onPublished:value=>{published=value;}
        });
        if(announced&&published&&isOwnerCurrent()&&
            confirmedCloudDownloadRevision(published)===revision&&JSON.parse(published).reason==='full-replace'&&
            JSON.parse(published).atomicCommitId===sealedReceipt.localCommitId&&
            (!sealedReceipt.sourceProof||isSealedCoherentSourceCurrent(sealedReceipt))){
            if(sealedReceipt.sourceProof)return published; // durable confirmation still required
            noteBackupDatasetReplacement(published);
            setPrimaryCommitStartupHold(null);
            return true;
        }
        if(isOwnerCurrent()){
            if(sealedReceipt?.sourceProof)setPrimaryCommitStartupHold({blocked:true,reason:'primary-receipt-pending',localCommitId:sealedReceipt.localCommitId});
            retainAtomicDownloadFence(expectedToken,undefined,published);
        }
    }catch(_){}
    return false;
}

export function finishConfirmedAtomicCloudDownload(token,isOwnerCurrent,receipt){
    try{
        if(typeof isOwnerCurrent!=='function'||!isOwnerCurrent()||!isConfirmedCoherentPublication(receipt,token))return false;
        noteBackupDatasetReplacement(token);
        setPrimaryCommitStartupHold(null);
        return true;
    }catch(_){return false;}
}

function isDatasetMutationIsolationInProgress() {
    return _fullImportIsolationDepth > 0 || _projectRepairIsolationDepth > 0;
}

let _backupMutationGeneration = 0;

/** Fail closed across account changes, same-owner restores and other-tab replacements. */
export function captureBackupDatasetRead() {
    const validOwner = captureBackupDatasetGeneration();
    const epoch = _datasetEpochRef.value;
    const generation = _backupMutationGeneration;
    const readReplacement = () => globalThis.localStorage?.getItem(DATASET_REPLACED_LS_KEY) ?? null;
    const replacement = readReplacement();
    return () => {
        if (!validOwner() || epoch !== _datasetEpochRef.value || generation !== _backupMutationGeneration
            || replacement !== readReplacement() || isDatasetMutationIsolationInProgress()
            || isLocalDataWipeInProgress()) {
            const error = new Error('Los datos locales cambiaron durante el respaldo. Vuelve a intentarlo.');
            error.code = 'BACKUP_DATASET_CHANGED';
            throw error;
        }
    };
}

let _attendanceRangeLoaderEpoch = -1;
let _attendanceRangeLoader = null;

function _getAttendanceRangeLoader() {
    const currentEpoch = _datasetEpochRef.value;
    if (!_attendanceRangeLoader || _attendanceRangeLoaderEpoch !== currentEpoch) {
        _attendanceRangeLoaderEpoch = currentEpoch;
        const capturedEpoch = currentEpoch;
        const guardLocalRead=()=>{
            const uid=auth?.currentUser?.uid??null,identity=uid?FirebaseService.captureOperationIdentity():null;
            const owner=getLocalOwnerUid(),revision=getLocalOwnerRevision(),replacement=readDatasetReplacement();
            return ()=>capturedEpoch===_datasetEpochRef.value&&!isDatasetMutationIsolationInProgress()
                &&!isLocalDataWipeInProgress()&&!isLocalWipeGenerationStale()&&!isCloudDownloadStale()
                &&replacement!==undefined&&replacement===readDatasetReplacement()
                &&owner===getLocalOwnerUid()&&revision===getLocalOwnerRevision()
                &&(!uid||!owner||owner===uid)
                &&uid===(auth?.currentUser?.uid??null)&&(!identity||FirebaseService.isOperationIdentityCurrent(identity));
        };
        _attendanceRangeLoader = createAttendanceRangeLoader({
            // Hold the same dataset lock as mirror ingestion through the
            // local writes, not just the network read. A primary erase must
            // wait for an already admitted range; stale contexts never apply.
            coordinateLoad: async run=>{
                const current=guardLocalRead();
                const apply=()=>{
                    if(!current())throw new Error('Los datos locales cambiaron durante la consulta de asistencia');
                    return run();
                };
                const locks=globalThis.navigator?.locks;
                return typeof locks?.request==='function'
                    ? locks.request('sa-restore-main-dataset-v1',{mode:'shared'},lock=>{
                        if(!lock)throw new Error('No se pudo proteger la consulta de asistencia');
                        return apply();
                    })
                    : apply();
            },
            resolveFetchedRange: result=>{
                if(!result.localCurrent())throw new Error('Los datos locales cambiaron durante la consulta de asistencia');
                if(!result.remoteCurrent()){
                    if(result.localReadError)throw result.localReadError;
                    return result.local;
                }
                return mergeAttendanceRecords(result.local,result.remote);
            },
            // La retención solo libera memoria: el historial local sigue en
            // IndexedDB y puede ser la única copia (dispositivo sin sincronizar).
            // Se lee primero lo local y la nube se combina cuando responde.
            fetchRange: async (startDate, endDate) => {
                const local = {},localCurrent=guardLocalRead();
                const uid=auth?.currentUser?.uid??null;
                const owner=getLocalOwnerUid(),revision=getLocalOwnerRevision();
                const cloudEpoch=readCloudOperationEpoch(uid);
                // A login is not evidence that the local dataset has been
                // claimed by that account. Detached/unclaimed history stays
                // local until the explicit ownership decision completes.
                const remoteCurrent=()=>!!uid&&owner===uid&&!!revision&&localCurrent()
                    &&cloudEpoch!==undefined&&cloudEpoch===readCloudOperationEpoch(uid)
                    &&!isDownloadPaused()&&!isDetachedRestoreSyncBlocked();
                let localRecords = [],localReadError=null;
                try {
                    localRecords = await indexedDBService.getAttendanceByDateRange(startDate, endDate);
                } catch (error) { localReadError=error; /* sin lectura local: solo la nube si permitida */ }
                for (const record of localRecords || []) {
                    if (record?.key) local[record.key] = record;
                }
                if(!localCurrent())throw new Error('Los datos locales cambiaron durante la consulta de asistencia');
                let remote = {};
                if(remoteCurrent()){
                    try {
                        remote = await FirebaseService.getAttendanceRange(startDate, endDate);
                    } catch (error) {
                        if (remoteCurrent()&&!Object.keys(local).length) throw error;
                    }
                }
                return {local,remote,localCurrent,remoteCurrent,localReadError};
            },
            readAttendance: () => state.attendance || {},
            writeAttendance: attendance => {
                if (_datasetEpochRef.value !== capturedEpoch || isDatasetMutationIsolationInProgress() || isLocalDataWipeInProgress()) return;
                stateManager.silentSetState({ attendance });
            },
            persistRecords: records => {
                if (_datasetEpochRef.value !== capturedEpoch || isDatasetMutationIsolationInProgress() || isLocalDataWipeInProgress()) return;
                return indexedDBService.batchUpdate('attendance', records);
            },
            onApplied: () => {
                if (_datasetEpochRef.value !== capturedEpoch || isDatasetMutationIsolationInProgress() || isLocalDataWipeInProgress()) return;
                invalidateAllStats();
                buildAttendanceIndex();
            }
        });
    }
    return _attendanceRangeLoader;
}

/** Ensures an explicit date range is complete before navigation/reporting. */
export function ensureAttendanceRange(startDate, endDate) {
    return _getAttendanceRangeLoader().ensureRange(startDate, endDate);
}

export function ensureAllAttendanceHistory() {
    return _getAttendanceRangeLoader().ensureAll();
}

const _attendanceCachePruner = createAttendanceCachePruner({
    readAttendance: () => state.attendance || {},
    writeAttendance: attendance => stateManager.silentSetState({ attendance }),
    getProtectedDateKeys: () => MainSyncStore.getUnconfirmedDailyDateKeys(),
    // Historial anterior al corte restaurado desde un respaldo: la memoria no
    // conserva la marca por registro, así que se lee la lista durable.
    getProtectedRecordKeys: () => indexedDBService.getAttendanceRecoveryProtectedKeys(),
    // F1.5 (ADR-008): la retención respeta el alcance activo — nunca evicta
    // registros de otro proyecto efectivo. peekEntityScope es sync y fail-open.
    getScope: () => peekEntityScope(),
    // Solo memoria: IndexedDB conserva el historial. Sin sesión la asistencia
    // nunca entra al outbox y el login no la sube, así que borrarla aquí podía
    // destruir la única copia de un dispositivo que trabajó sin sincronizar.
    deleteRecords: async () => {},
    onPruned: () => {
        invalidateAllStats();
        buildAttendanceIndex();
    }
});

/** Removes only safe local attendance cache entries; never emits cloud writes. */
export function pruneAttendanceCache() {
    return _attendanceCachePruner.prune();
}

function _notifySyncError(e) {
    // Registra el fallo de nube en SyncStatus (lo refleja el badge de sync de
    // forma persistente). El TOAST de fallo de nube ahora lo emite el
    // SaveOutcomeNotifier — en AMARILLO ("guardado solo en este equipo"), no en
    // rojo — y solo para guardados que el usuario pidió anunciar. Así no se
    // duplica ni se spamea en cada sync de fondo.
    SyncStatus.markError(e);
}

// 🗑️ Cola de ids de empleados a borrar de la subcolección de Firebase
// la próxima vez que saveApplicationData drene (Tarea #18).
// Usada por el wizard de duplicados cuando consume un duplicado cloud-only:
// el state local ya no lo tiene, pero su doc remoto sigue en
// users/{uid}/employees/{id} y hay que limpiarlo.
const _pendingCloudDeletes = new Set();

// 🗑️ Colas análogas para CARGOS y LÍDERES (Schema v3). En el modelo
// granular, borrar un cargo/líder localmente deja huérfano su doc en
// users/{uid}/positions|leaders/{id} (saveMany solo hace upsert, nunca
// borra). Estas colas se drenan en el próximo save, solo con schemaVersion
// >= 3 (que es cuando estas entidades viven en su subcolección per-doc).
const _pendingCloudPositionDeletes = new Set();
const _pendingCloudLeaderDeletes = new Set();

// ─────────────────────────────────────────────────────────────────────────────
// 💾 Persistencia de colas de borrado en localStorage
// Las tres colas son en-memoria; sin persistencia, un page reload descartaría
// ids pendientes y sus docs en Firestore quedarían huérfanos.
// ─────────────────────────────────────────────────────────────────────────────

let deleteStamp = null;
const legacyDeleteLock=createCrossTabLock({leaseStore:indexedDBService});
function currentDeleteStamp(){
    const stamp=ownerStamp();
    return stamp.ownerUid?{...stamp,cloudEpoch:cloudOperationEpochForPage(stamp.ownerUid)}:stamp;
}
function belongsToDeleteQueue() {
    const uid=ownerStamp().ownerUid;
    return !isLocalWipeGenerationStale()&&!isCloudDownloadStale()&&!isCloudOperationEpochStale(uid)&&!readCloudOperationRecovery(uid)
        && (!deleteStamp || belongsToDataset(deleteStamp)&&(deleteStamp.cloudEpoch??null)===cloudOperationEpochForPage(uid));
}

const _PENDING_DELETES_LS_KEY = 'asistencia_pending_cloud_deletes';
// Marca DEVICE-LOCAL del último INTENTO de snapshot automático (no se mirror-ea
// a la nube, a diferencia de state.settings.lastSnapshotTimestamp). Frena la
// tormenta de reintentos cuando createSnapshot falla persistentemente.
const _SNAPSHOT_ATTEMPT_LS_KEY = 'asistencia_last_snapshot_attempt';

function _persistDeleteQueues() {
    if (typeof localStorage === 'undefined') return;
    if (!belongsToDeleteQueue()) return;
    deleteStamp = currentDeleteStamp();
    const data = {
        ...deleteStamp,
        employees: [..._pendingCloudDeletes],
        positions: [..._pendingCloudPositionDeletes],
        leaders:   [..._pendingCloudLeaderDeletes]
    };
    const total = data.employees.length + data.positions.length + data.leaders.length;
    try {
        const key=localStorageKeyForRevision(legacyDeleteStorageBase(deleteStamp?.cloudEpoch??cloudOperationEpochForPage(ownerStamp().ownerUid)));
        const previous = localStorage.getItem(key);
        if (previous && !belongsToDataset(JSON.parse(previous))) return;
        if (total === 0) {
            localStorage.removeItem(key);
        } else {
            const serialized=JSON.stringify(data);
            if(!belongsToDeleteQueue())return;
            const latest=localStorage.getItem(key);
            if(latest!==previous)return;
            localStorage.setItem(key, serialized);
        }
    } catch (e) {
        console.warn('⚠️ No se pudo persistir la cola de borrados pendientes:', e);
    }
}

/** Carga los ids pendientes desde localStorage y los agrega a los Sets en-memoria. */
export function loadDeleteQueuesFromStorage() {
    if (typeof localStorage === 'undefined') return;
    try {
        if(!belongsToDeleteQueue())return;
        const raw = localStorage.getItem(localStorageKeyForRevision(legacyDeleteStorageBase(cloudOperationEpochForPage(ownerStamp().ownerUid))));
        if (!raw) return;
        const data = JSON.parse(raw);
        if (!belongsToDataset(data)||(data.cloudEpoch??null)!==cloudOperationEpochForPage(ownerStamp().ownerUid)) return;
        deleteStamp = currentDeleteStamp();
        (data.employees || []).forEach(id => { if (id) _pendingCloudDeletes.add(String(id)); });
        (data.positions || []).forEach(id => { if (id) _pendingCloudPositionDeletes.add(String(id)); });
        (data.leaders   || []).forEach(id => { if (id) _pendingCloudLeaderDeletes.add(String(id)); });
        const total = _pendingCloudDeletes.size + _pendingCloudPositionDeletes.size + _pendingCloudLeaderDeletes.size;
        if (total > 0) {
            debug.log(`🗑️ Cola de borrados recuperada del storage: ${total} doc(s) pendiente(s)`);
        }
    } catch (e) {
        console.warn('⚠️ Error al leer la cola de borrados del storage (ignorando):', e);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 🕒 lastCloudSavedAt — persistir timestamp de la última sync exitosa
// ─────────────────────────────────────────────────────────────────────────────

let _orphanSkipNoticeAt = 0;
/**
 * Un guardado local omitió registros que habrían quedado en una obra
 * inexistente. No se reporta como "guardado" en silencio: se avisa (como
 * máximo una vez por minuto) y se remite a la revisión de pendientes.
 */
function _notifyOrphanWritesSkipped(stats) {
    const skipped = Number(stats?.orphanWritesSkipped) || 0;
    if (!skipped || Date.now() - _orphanSkipNoticeAt < 60_000) return;
    _orphanSkipNoticeAt = Date.now();
    try {
        NotificationSystem.warning(`⚠️ ${skipped} registro(s) sin obra válida no se guardaron en este dispositivo. Asígnalos en «Datos pendientes de asignación».`);
    } catch (_) { /* sin UI: queda el aviso de consola */ }
}

let _syncPersistenceUnsub = null;

/**
 * Pre-loads SyncStatus with the persisted lastCloudSavedAt timestamp so the
 * sync badge shows the correct "Sincronizado · hace Xm" text from the very
 * first render after a page reload, instead of "Aún no sincronizado".
 *
 * Safe to call multiple times (no-op when the value is missing or invalid).
 *
 * @param {object|null} settings - state.settings object (or null/undefined).
 */
export function warmUpSyncStatus(settings) {
    const ts = settings?.lastCloudSavedAt;
    if (typeof ts === 'number' && Number.isFinite(ts)) {
        SyncStatus.markSynced(ts);
    }
}

/**
 * Subscribes to SyncStatus so that every successful cloud write (markSynced)
 * stores the timestamp in state.settings.lastCloudSavedAt.
 *
 * Idempotent: calling more than once unsubscribes the previous listener
 * first, so the state is only updated once per markSynced call.
 *
 * Call this once from loadApplicationData() after state is populated.
 */
export function initSyncPersistence() {
    if (_syncPersistenceUnsub) {
        _syncPersistenceUnsub();
        _syncPersistenceUnsub = null;
    }
    _syncPersistenceUnsub = SyncStatus.subscribe(ts => {
        // null means reset() was called (e.g. logout). We intentionally
        // keep the last value so the user can still see "last sync was at…".
        if (ts === null) return;
        if (!state.settings) state.settings = {};
        state.settings.lastCloudSavedAt = ts;
    });
}

/**
 * Encolar un id de empleado para borrar del cloud en el próximo save.
 * Defensivo: ignora ids falsy.
 */
export function enqueueCloudEmployeeDelete(id) {
    if(!belongsToDeleteQueue())return;
    if (!id) return;
    const key = String(id).trim();
    if (!key) return;
    _pendingCloudDeletes.add(key);
    _persistDeleteQueues();
    // U9: TAMBIÉN encolar en el outbox durable — misma id, misma garantía
    // extra que el resto (retry en 'online' + dead-lettering). La cola
    // Set+localStorage sigue siendo el camino primario (drenado en cada
    // save); esto sólo agrega la red de seguridad del outbox en paralelo.
    MainSyncStore.enqueueDelete('employee', key, state?.settings?.schemaVersion)
        .catch(e => console.warn('⚠️ Error encolando borrado de empleado en el outbox:', e));
}

/**
 * 🪦 Encola el TOMBSTONE (soft-delete) de un empleado en el outbox durable.
 * A diferencia de enqueueCloudEmployeeDelete (hard-delete, usado por el wizard
 * de fusión), este pasa `deletedAt` para que el flush escriba una lápida en
 * vez de borrar el doc — el borrado sobrevive al multi-dispositivo y no
 * resucita desde un dispositivo que estaba offline. El `deletedAt` es el
 * momento REAL del borrado (no el del flush): el LWW lo necesita para que una
 * edición posterior pueda revivir al empleado.
 */
export function enqueueEmployeeTombstone(id, deletedAt, { mergedIntoId = null } = {}) {
    if(isLocalWipeGenerationStale())return;
    if (!id) return;
    const key = String(id).trim();
    if (!key) return;
    const ts = Number.isFinite(deletedAt) ? deletedAt : Date.now();
    _primarySaveSequence+=1;
    _activePrimaryEnqueues+=1;
    MainSyncStore.enqueueDelete('employee', key, state?.settings?.schemaVersion, { deletedAt: ts, mergedIntoId })
        .catch(e => console.warn('⚠️ Error encolando tombstone de empleado en el outbox:', e))
        .finally(()=>{_activePrimaryEnqueues-=1;});
}

/** Encola varios ids de empleados con una sola escritura a localStorage. */
export function enqueueCloudEmployeeDeleteBatch(ids) {
    if(!belongsToDeleteQueue())return;
    if (!Array.isArray(ids) || ids.length === 0) return;
    const schemaVersion = state?.settings?.schemaVersion;
    ids.forEach(id => {
        if (!id) return;
        const key = String(id).trim();
        if (!key) return;
        _pendingCloudDeletes.add(key);
        // Judgment Day #2: el wizard de duplicados fusiona varios ids a la vez
        // con este batch (no con el singular) — sin esto, esos ids sólo tenían
        // la durabilidad extra del outbox si sobrevivían hasta el próximo
        // loadApplicationData (que los siembra desde la cola legacy). Misma
        // paridad que enqueueCloudEmployeeDelete.
        MainSyncStore.enqueueDelete('employee', key, schemaVersion)
            .catch(e => console.warn('⚠️ Error encolando borrado de empleado (batch) en el outbox:', e));
    });
    _persistDeleteQueues();
}

/** Snapshot de la cola actual (copia). */
export function getPendingCloudDeletes() {
    return [..._pendingCloudDeletes];
}

/** Vacía la cola. Llamado tras drenar exitosamente o desde tests. */
export function clearPendingCloudDeletes() {
    _pendingCloudDeletes.clear();
}

/** Encolar un id de CARGO para borrar de la subcolección en el próximo save. */
export function enqueueCloudPositionDelete(id) {
    if(!belongsToDeleteQueue())return;
    if (!id) return;
    const key = String(id).trim();
    if (!key) return;
    _pendingCloudPositionDeletes.add(key);
    _persistDeleteQueues();
    // U9: ver comentario en enqueueCloudEmployeeDelete.
    MainSyncStore.enqueueDelete('position', key, state?.settings?.schemaVersion)
        .catch(e => console.warn('⚠️ Error encolando borrado de cargo en el outbox:', e));
}
export function getPendingCloudPositionDeletes() {
    return [..._pendingCloudPositionDeletes];
}
export function clearPendingCloudPositionDeletes() {
    _pendingCloudPositionDeletes.clear();
}

/**
 * Fase 0.5 (U1): purga TODO lo pendiente hacia la nube — las 3 colas legacy
 * (Sets + su clave de localStorage) y el outbox durable de MainSyncStore.
 *
 * La llaman las operaciones que adoptan una fuente de verdad nueva ("Borrar
 * Local", "Descargar y Reemplazar", "Borrar Nube"): sin esta purga, el
 * drenado del próximo login/online sube escrituras y borrados de ANTES de
 * la operación, pisando o borrando justo lo que el usuario eligió conservar
 * (bugs ALTA #1 y #2 de la auditoría 2026-07-01).
 *
 * Best-effort deliberado: las colas legacy se limpian SIEMPRE (son síncronas
 * y no pueden fallar); si la purga del outbox falla, se reporta con false
 * pero nunca se lanza — el caller decide si advertir al usuario.
 * @returns {Promise<boolean>} true si TODO se purgó; false si el outbox falló
 */
export async function purgeAllPendingCloudWrites({explicitLocalWipe=false,cloudDownloadToken,protectFinancial=false}={}) {
    if(isLocalWipeGenerationStale()&&!(explicitLocalWipe&&ownsActiveLocalWipe()))return false;
    if(protectFinancial&&!await MainSyncStore.clearAll({cloudDownloadToken,protectFinancial:true}))return false;
    // A refused primary outbox purge must not retire unrelated legacy
    // delete intentions or their persisted fallback.
    if(!protectFinancial&&!await (explicitLocalWipe||cloudDownloadToken?MainSyncStore.clearAll({explicitLocalWipe,cloudDownloadToken}):MainSyncStore.clearAll()))return false;
    const uid=ownerStamp().ownerUid;
    const recovery=readCloudOperationRecovery(uid);
    const epochs=new Set([readCloudOperationEpoch(uid),recovery?.previousEpoch??null,deleteStamp?.cloudEpoch??null]);
    deleteStamp = null;
    _pendingCloudDeletes.clear();
    _pendingCloudPositionDeletes.clear();
    _pendingCloudLeaderDeletes.clear();
    let legacyCleared=false;
    try { legacyCleared=[...epochs].every(epoch=>epoch!==undefined&&clearLocalStorageRevision(legacyDeleteStorageBase(epoch),{explicitLocalWipe,cloudDownloadToken})); } catch (_) { /* report failed cleanup */ }
    return legacyCleared;
}

/** Encolar un id de LÍDER para borrar de la subcolección en el próximo save. */
export function enqueueCloudLeaderDelete(id) {
    if(!belongsToDeleteQueue())return;
    if (!id) return;
    const key = String(id).trim();
    if (!key) return;
    _pendingCloudLeaderDeletes.add(key);
    _persistDeleteQueues();
    // U9: ver comentario en enqueueCloudEmployeeDelete.
    MainSyncStore.enqueueDelete('leader', key, state?.settings?.schemaVersion)
        .catch(e => console.warn('⚠️ Error encolando borrado de líder en el outbox:', e));
}
export function getPendingCloudLeaderDeletes() {
    return [..._pendingCloudLeaderDeletes];
}
export function clearPendingCloudLeaderDeletes() {
    _pendingCloudLeaderDeletes.clear();
}

/**
 * Drena un Set de ids borrando su doc remoto vía repo.deleteOne(id).
 * Reintentable: los ids que fallen quedan re-encolados en el mismo Set.
 */
async function _drainDeleteSet(set, repo, current) {
    if (set.size === 0) return;
    const ids = [...set];
    set.clear();
    const failed = [];
    for (const id of ids) {
        try {
            if (!current()) { failed.push(id); continue; }
            await repo.deleteOne(id);
        } catch (e) {
            console.error(`⚠️ Error borrando doc cloud ${id}, re-encolando:`, e);
            failed.push(id);
        }
    }
    failed.forEach(id => set.add(id));
    // Sync storage: remove drained ids, keep only failed ones.
    _persistDeleteQueues();
}

/**
 * Drena las colas de borrado contra sus subcolecciones remotas.
 *   - Empleados: requiere schemaVersion >= 2.
 *   - Cargos y líderes: requieren schemaVersion >= 3 (granular desde v3).
 * En cuentas por debajo del umbral es noop y los ids quedan encolados
 * para cuando la cuenta migre. Sin sesión, noop total.
 */
export async function drainPendingCloudDeletes(){
    const valid=captureOutboxDataset();
    const current=()=>valid()&&!!globalThis.currentUser&&canDrainOwner()&&belongsToDeleteQueue()&&!isSyncPaused();
    if(!current())return;
    await legacyDeleteLock.run(MAIN_OUTBOX_LOCK,async()=>{
        if(!current())return;
        const v=state?.settings?.schemaVersion;
        const vNum=typeof v==='number'?v:0;
        if(vNum>=2)await _drainDeleteSet(_pendingCloudDeletes,EmployeeRepository,current);
        if(vNum>=3&&current())await _drainDeleteSet(_pendingCloudPositionDeletes,PositionRepository,current);
        if(vNum>=3&&current())await _drainDeleteSet(_pendingCloudLeaderDeletes,LeaderRepository,current);
    });
}

/**
 * 🚚 Guards inyectados para MainSyncStore.flush() (U7 — bandeja de pendientes
 * hacia la nube). Se construyen FRESCOS en cada llamada (no una vez y
 * cacheados): sesión/pausa/estado pueden cambiar entre que una entrada se
 * encoló y el momento en que efectivamente se vacía la cola.
 */
function _mainSyncGuards() {
    const REPO_BY_ENTITY = { employee: EmployeeRepository, position: PositionRepository, leader: LeaderRepository };
    return {
        // M2: con una restauración desconectada sin decidir no sube nada.
        hasSession: () => !!globalThis.currentUser && !isDetachedRestoreSyncBlocked(),
        isApplyingRemote: () => !!globalThis._isApplyingRemoteData,
        isPaused: () => SYNC_PAUSE_ENABLED && isSyncPaused(),
        cloudWatermark: () => state._lastKnownCloudUpdatedAt || 0,
        // Fase 2 U1 (fix de regresión): saveFullState vuelve a escribir las
        // entidades por default (ver FirebaseService.saveFullState) — pero acá
        // se saltan con skipEntities:true porque la entrada 'entities' del
        // outbox (encolada aparte en _executeSave, sin gate de watermark) YA
        // las escribe por su cuenta; sin este flag se subirían dos veces.
        saveMirror: (snapshot) => FirebaseService.saveFullState(snapshot, { skipEntities: true }),
        saveDaily: (dateKey, records, scope) => FirebaseService.saveDailyAttendance(dateKey, records, { scope, requireTransaction: true }),
        saveDailyBatch: (items) => FirebaseService.saveDailyAttendanceBatch(items),
        saveEntities: (employees, positions, leaders, schemaVersion) => FirebaseService.saveEntities(employees, positions, leaders, schemaVersion),
        // Fase 2B U2: settings viaja por su propio kind del outbox
        // (MainSyncStore.enqueueSettings en _executeSave), sin gate de
        // watermark en _resolveCloudCall — mismo motivo que saveEntities:
        // FirebaseService.saveSettings ya es un full-replace LWW por
        // dispositivo.
        saveSettings: (settingsMap) => FirebaseService.saveSettings(settingsMap),
        saveLoanLedger: (ledger, uid) => EmployeeRepository.saveLoanLedger(ledger, uid),
        savePayrollEmployees: async (employees, schemaVersion) => {
            if (Number(schemaVersion) < 2) {
                throw new TypeError('Unsupported payroll employee schema');
            }
            const expectedIds = [...new Set(
                (employees || []).map(employee => String(employee?.id || '')).filter(Boolean)
            )];
            if (expectedIds.length === 0) return;
            const result = await EmployeeRepository.saveMany(employees, { mergeRemote: true });
            const savedIds = new Set((result?.saved || []).map(employee => String(employee?.id || '')));
            if (expectedIds.some(id => !savedIds.has(id))) {
                throw new Error('No se pudo sincronizar el estado de pagos de la nómina');
            }
        },
        savePayrollClosure: (closure) => PayrollClosureRepository.saveOne(closure),
        savePayrollRecoveredClosure: (closure) => PayrollClosureRepository.saveRecoveredClosure(closure),
        deleteEntity: (entity, id, deletedAt, mergedIntoId) => {
            const repo = REPO_BY_ENTITY[entity];
            if (!repo) return Promise.resolve();
            // 🪦 Empleados con deletedAt → tombstone (soft-delete robusto: no
            // resucita desde un dispositivo que estaba offline al borrar).
            // Cargos/líderes y borrados legacy sin deletedAt → hard-delete.
            if (entity === 'employee' && Number.isFinite(deletedAt) && typeof repo.tombstoneOne === 'function') {
                return repo.tombstoneOne(id, deletedAt, { mergedIntoId });
            }
            return repo.deleteOne(id);
        },
        // Feedback de UI (toast honesto y anillos de asistencia): cualquier escritura
        // al outbox reporta a SaveOutcomeNotifier. Los anillos de asistencia
        // confirman de inmediato con la subida 'daily' o con 'mirror'.
        onCloudResult: (ok, err, entry) => {
            saveOutcomeNotifier.recordCloudResult(ok, entry);
            if (entry?.kind === 'mirror' || entry?.kind === 'daily') {
                globalThis.eventBus?.emit?.('sync:mirror-result', { ok });
            }
            // Fase 2 U4: marca de agua para el badge "pendiente de subir" del
            // ledger de préstamos. Se estampa con el ts del ENQUEUE (momento
            // de la foto del snapshot), no Date.now() — lo editado después de
            // encolar no estaba en esa foto y sigue pendiente.
            if (ok && entry?.kind === 'entities') {
                recordEntitiesSyncOk(entry.ts);
            }
            // Judgment Day #3: deleteOne() y saveDailyAttendance() nunca llaman
            // a SyncStatus.markSynced() (sólo saveFullState/saveOne lo hacen),
            // así que sin esto un borrado o una asistencia granular que drena
            // bien tras un fallo previo dejaba el badge en rojo para siempre.
            // clearError() apaga el badge sin pisar lastSyncedAt (a diferencia
            // de markSynced, que sí lo actualiza a ahora).
            if (ok) SyncStatus.clearError();
            if (!ok && err) _notifySyncError(err);
        }
    };
}

/**
 * 🚚 Fuerza el drenado de la bandeja de pendientes cloud AHORA, sin esperar
 * al próximo 'online' o al próximo save. Se usa al iniciar sesión: si el
 * usuario cerró la pestaña con subidas a medio terminar y vuelve a entrar
 * (en vez de reconectar sin recargar), esto reanuda esas subidas.
 */
export function drainMainSyncOutbox() {
    return MainSyncStore.flush(_mainSyncGuards());
}

/**
 * 🔁 Drenado HASTA VACIAR (Judgment Day 2026-07-11, jueces A+B): un flush()
 * suelto puede ser un no-op silencioso — MainSyncStore.flush tiene un mutex
 * (`_flushing`) y si el drenado fire-and-forget de _executeSave lo agarró
 * primero, la llamada explícita resuelve al instante sin subir nada. La
 * restauración necesita la garantía real ("la nube ya tiene el estado
 * restaurado antes de reanudar la descarga"), así que acá se sondea
 * pendingCount entre flushes hasta que el outbox quede en 0 o se agoten los
 * intentos. Devuelve true si quedó vacío; false si quedaron pendientes (el
 * outbox es durable y reintenta solo — el caller debe AVISAR, no mentir).
 */
export async function drainMainSyncOutboxUntilEmpty({ maxAttempts = 12, delayMs = 500 } = {}) {
    for (let i = 0; i < maxAttempts; i++) {
        try {
            await MainSyncStore.flush(_mainSyncGuards());
        } catch (e) {
            console.warn('⚠️ drainMainSyncOutboxUntilEmpty: flush falló (reintenta):', e);
        }
        let pending;
        try {
            pending = await MainSyncStore.pendingCount();
            if (pending === 0 && await MainSyncStore.deadCount() > 0) return false;
        } catch (e) {
            console.warn('⚠️ drainMainSyncOutboxUntilEmpty: no se pudo leer pendingCount:', e);
            return false;
        }
        if (pending === 0) return true;
        await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    return false;
}

/**
 * 🔁 Reintento EXPLÍCITO del usuario (botón "Reintentar" del badge/toast):
 * revive primero las entradas 'dead' (agotaron MAX_FLUSH_ATTEMPTS contra un
 * error que en su momento parecía transitorio — ej. cuota de Firestore
 * agotada) y RECIÉN DESPUÉS drena. Sin esto, drainMainSyncOutbox() crudo
 * jamás las toca (flush() sólo procesa 'pending', MainSyncStore.js) — el
 * usuario podía tocar "Reintentar" para siempre sin que la subida vencida
 * volviera a intentarse, aunque la causa raíz (ej. la cuota) ya se hubiera
 * resuelto.
 *
 * Deliberadamente NO se llama desde el drenado automático (login, 'online',
 * cada guardado) — requeueDeadEntries() resetea attempts a 0, así que
 * revivir automáticamente una entrada con un error REALMENTE permanente
 * (permisos, etc.) la haría re-morir en cada ciclo pasivo para siempre. Acá
 * es una acción consciente del usuario, sabiendo que puede estar reintentando
 * algo que ya falló varias veces.
 */
export async function retryFailedCloudSync() {
    const current = MainSyncStore.captureSession();
    await MainSyncStore.requeueDeadEntries();
    if (!current()) return {verified:false};
    const guards = _mainSyncGuards();
    const observe = guards.onCloudResult;
    let confirmed = 0;
    guards.onCloudResult = (ok, error, entry) => {
        if (ok && current()) confirmed++;
        observe(ok, error, entry);
    };
    const drained = await MainSyncStore.flush(guards);
    if (!current() || drained !== true) return {verified:false};
    const totals = await MainSyncStore.summary();
    return current() ? {...totals,confirmed,verified:true} : {verified:false};
}

// 🔘 U12: cablear el botón "Reintentar" del toast honesto (SaveOutcomeNotifier)
// a retryFailedCloudSync (revive 'dead' + drena). Se hace acá (no dentro de
// SaveOutcomeNotifier.js) para evitar un import circular — SaveOutcomeNotifier.js
// no necesita saber nada de PersistenceService/MainSyncStore, sólo expone un
// setter genérico. PettyCash (que importa el mismo singleton) NUNCA llama
// setCloudRetryHandler, así que sus fallos siguen sin botón — no compite con
// este wiring.
saveOutcomeNotifier.setCloudRetryHandler(retryFailedCloudSync);

/**
 * 🌱 U9: siembra el outbox durable con los ids YA pendientes de la cola
 * legacy (Set + localStorage, rehidratada por loadDeleteQueuesFromStorage()
 * antes de esta carga). Un usuario que actualiza la app puede tener ids
 * pendientes de borrar desde ANTES de que existiera el outbox — sin esto,
 * esos ids nunca ganarían el retry-en-'online' ni el dead-lettering; sólo
 * drenarían en el próximo save (como ya hacían).
 *
 * Se llama DESPUÉS de que `state.settings` está poblado (para capturar el
 * schemaVersion real), en ambas ramas de loadApplicationData. No toca la
 * cola legacy — sólo la LEE (getPendingCloud*Deletes ya devuelve copias).
 */
function _seedMainSyncOutboxFromLegacyDeletes() {
    if (!belongsToDeleteQueue()) return;
    const schemaVersion = state?.settings?.schemaVersion;
    getPendingCloudDeletes().forEach(id =>
        MainSyncStore.enqueueDelete('employee', id, schemaVersion).catch(() => { /* noop, ya está en la cola legacy */ })
    );
    getPendingCloudPositionDeletes().forEach(id =>
        MainSyncStore.enqueueDelete('position', id, schemaVersion).catch(() => { /* noop */ })
    );
    getPendingCloudLeaderDeletes().forEach(id =>
        MainSyncStore.enqueueDelete('leader', id, schemaVersion).catch(() => { /* noop */ })
    );
}

/**
 * ⚡ SINCRONIZACIÓN CON FIREBASE (Mirror Sync)
 *
 * Change B: el primer snapshot se encola de inmediato y los siguientes se
 * coalescen durante cinco minutos. El trailing conserva sólo el estado más
 * reciente; `.flush()` lo fuerza antes de ocultar/cerrar la página.
 */
export const syncFirebaseMirrorDebounced = (function() {
    const flushOutbox = () => MainSyncStore.flush(_mainSyncGuards()).catch(e => {
        console.warn('⚠️ Error vaciando la bandeja de pendientes cloud:', e);
        return false;
    });
    const cadence = createMirrorCadence({
        intervalMs: () => getMirrorCadenceMs(state?.settings?.mirrorCadence),
        emit: ({snapshot, stamp}) => {
            const write = 'ownerUid' in stamp
                ? MainSyncStore.enqueueMirror(snapshot, stamp)
                : MainSyncStore.enqueueMirror(snapshot);
            return write.then(flushOutbox);
        },
        onError: (e) => console.warn('⚠️ Error encolando el mirror diferido:', e)
    });

    const debounced = function(state, options = {}) {
        // El guard de DataOps va ANTES del gate: una operación destructiva no
        // puede dejar un trailing que repueble el outbox después de la purga.
        if (isDataOperationInProgress()) return Promise.resolve(false);
        return cadence.offer({snapshot: state, stamp: {...options.receipt,...ownerStamp()}}, options).catch(e => {
            console.warn('⚠️ Error encolando el mirror:', e);
            return false;
        });
    };

    debounced.flush = function(state) {
        if (isDataOperationInProgress()) return Promise.resolve(false);
        // Mantener el drenado inmediato histórico aunque no haya trailing. Si
        // sí lo hay, su emit vuelve a drenar DESPUÉS de encolarlo.
        const draining = flushOutbox();
        const pending = arguments.length > 0 ? cadence.flush({snapshot: state, stamp: ownerStamp()}) : cadence.flush();
        return Promise.all([pending, draining]).then(([emitted]) => emitted).catch(e => {
            console.warn('⚠️ Error vaciando el mirror pendiente:', e);
            return false;
        });
    };
    debounced.discard = () => cadence.discard();
    debounced.hasPendingWork = () => cadence.hasPendingWork;

    return debounced;
})();

/**
 * 💾 GUARDADO SEGURO EN INDEXEDDB
 */
export async function saveToIndexedDB(options = {}) {
    _primarySaveSequence += 1;
    // 🧹 JD-F4 (ALTO): el guard U2 va en la PRIMITIVA, no sólo en sus callers.
    // El flush del BatchedSaver (app.js) llama saveToIndexedDB directo — un
    // flush ya agendado por requestIdleCallback podía dispararse dentro de la
    // ventana del wipe y re-escribir el state en memoria a IndexedDB,
    // resucitando datos recién borrados.
    if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale()
        || (isDatasetMutationIsolationInProgress() && !options.clearFirst)
        // R07 H3: un reemplazo FULL (clearFirst) NO debe ejecutarse mientras una
        // reparación de ownership de proyectos esté activa. clearFirst sigue
        // permitido DENTRO de la isolación del propio FULL import.
        || (options.clearFirst && isProjectRepairIsolationInProgress())) return false;
    _activePrimaryLocalWrites += 1;
    try {
        // Use raw (non-proxy) state to avoid DataCloneError in IndexedDB structured clone
        const rawState = stateManager.getState();
        if (options.clearFirst && _fullImportIsolationDepth > 0
            && !Array.isArray(options.recoveryProtectedAttendanceKeys)) {
            const recoveryProtectionCreatedAt = Date.now();
            const cutoffDate = attendanceRetentionStart(recoveryProtectionCreatedAt);
            const recoveryProtectedAttendanceKeys = Object.entries(rawState?.attendance || {})
                .filter(([key, record]) => {
                    const date = attendanceDateForRecord(key, record);
                    return Boolean(date && date < cutoffDate);
                })
                .map(([key]) => key);
            options = {
                ...options,
                recoveryProtectionCreatedAt,
                recoveryProtectedAttendanceKeys
            };
        }
        _stampDatasetEpoch(options);
        if (options.clearFirst && rawState?.pettyCash && !Object.prototype.hasOwnProperty.call(options, 'pettyCash') && !options.pettyCashRestore) {
            options = { ...options, pettyCash: rawState.pettyCash };
        }
        _notifyOrphanWritesSkipped(await indexedDBService.saveState(rawState, options));
        if(_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale())return false;
        // C01-NEW-1: el reemplazo FULL durable comprometió. Incrementar la
        // época compartida para que TODO guardado local no-clearFirst que
        // esté en vuelo con el estampo anterior (sus per-store transactions
        // pueden aterrizar después del commit) sea reconocido como obsoleto
        // y no resucite el dataset pre-import en los stores recién importados.
        if (options.clearFirst) advanceDatasetEpoch();
        debug.log('💾 Datos guardados en IndexedDB');
        return true;
    } catch (error) {
        console.error('❌ Error guardando en IndexedDB:', error);
        return false;
    } finally {
        _activePrimaryLocalWrites -= 1;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 🧹 Fase 0.5 (U2): guard de "borrado local en curso"
// "Borrar Local" y "Descargar y Reemplazar" limpian los stores y llaman
// location.reload(). El reload dispara pagehide → flushPendingSave() → que
// RE-PERSISTÍA el estado en memoria (BatchedSaver, debounce pendiente) y
// RE-ENCOLABA un mirror pre-borrado en el outbox recién purgado, deshaciendo
// parcialmente el borrado. Con el flag levantado, todo guardado implícito es
// un no-op hasta el reload (o hasta endLocalDataWipe, para flujos que abortan
// a mitad de camino — p.ej. red caída en "Descargar y Reemplazar").
// ─────────────────────────────────────────────────────────────────────────────
let _dataOperationDepth = 0;

/** Bloquea todo guardado implícito (debounce, pagehide) durante un borrado local. */
export function beginLocalDataWipe() {
    if(isLocalWipeGenerationStale())_datasetEpochRef.value += 1;
    _backupMutationGeneration += 1;
    clearSaAuditCandidates();
    syncFirebaseMirrorDebounced.discard();
    _localDataWipeInProgress = true;
}

/** Restaura el guardado normal — para flujos de borrado/reemplazo que abortan. */
export function endLocalDataWipe() { _localDataWipeInProgress = false; }

/** ¿Hay un borrado local en curso? (para diagnósticos y otros guards) */
export function isLocalDataWipeInProgress() { return _localDataWipeInProgress; }

/**
 * R03: suspende persistencias implícitas mientras FULL publica un estado
 * provisional que todavía no cruzó el commit atómico. Devuelve el save
 * debounced previo para poder reanudarlo si el import termina en rollback.
 */
export function beginFullImportIsolation() {
    _backupMutationGeneration += 1;
    const suspended = _saveDebounceTimer ? inheritSaveObservation({ ..._pendingSaveOptions }, _pendingSaveOptions) : null;
    if (_fullImportIsolationDepth === 0) _fullImportDeferredPositionDeleteIds = [];
    if (_saveDebounceTimer) clearTimeout(_saveDebounceTimer);
    _saveDebounceTimer = null;
    _pendingSaveOptions = {};
    syncFirebaseMirrorDebounced.discard();
    _fullImportIsolationDepth += 1;
    return suspended;
}

export function endFullImportIsolation({ commit = false } = {}) {
    _fullImportIsolationDepth = Math.max(0, _fullImportIsolationDepth - 1);
    if (_fullImportIsolationDepth === 0) {
        const deferred = [...new Set(_fullImportDeferredPositionDeleteIds)];
        _fullImportDeferredPositionDeleteIds = [];
        if (commit) {
            clearSaAuditCandidates();
            deferred.forEach(id => enqueueCloudPositionDelete(id));
        }
    }
    _onMutationIsolationReleased();
}

export function isFullImportIsolationInProgress() { return _fullImportIsolationDepth > 0; }

/**
 * R07: narrow isolation for explicit project-ownership repairs.
 * Suspends the local debounce only; unlike FULL import it does not discard the
 * pending cloud mirror or use FULL-specific deferred-position-delete state.
 */
export function beginProjectRepairIsolation() {
    _backupMutationGeneration += 1;
    const suspended = _saveDebounceTimer ? inheritSaveObservation({ ..._pendingSaveOptions }, _pendingSaveOptions) : null;
    if (_saveDebounceTimer) clearTimeout(_saveDebounceTimer);
    _saveDebounceTimer = null;
    _pendingSaveOptions = {};
    _projectRepairIsolationDepth += 1;
    return suspended;
}

export function endProjectRepairIsolation() {
    _projectRepairIsolationDepth = Math.max(0, _projectRepairIsolationDepth - 1);
    _onMutationIsolationReleased();
}

export function isProjectRepairIsolationInProgress() {
    return _projectRepairIsolationDepth > 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// 🛡️ H4: reanudación de saves suspendidos (exactly-once, merge acumulado)
//
// Un save suspendido por una isolación (FULL import o project repair) puede
// quedar "colgado" si, al liberar SU isolación, otra sigue activa (dos repairs
// solapados, o un repair que terminó mientras FULL aún publica). La reanudación
// cruda con saveApplicationData() se tragaba silenciosamente ese save. Este
// helper centraliza la reanudación: si aún queda isolación activa, MERGEA las
// options en un slot diferido; cuando TODAS las profundidades llegan a cero, se
// ejecuta el save diferido EXACTAMENTE una vez.
//
// Merge: unión de dateKey/dateKeys + announce pegajoso. Los flags destructivos/
// forzantes (clearFirst/force) NO se arrastran de una opción ajena a la otra.
// ─────────────────────────────────────────────────────────────────────────────
function _mergeSuspendedSaveOptions(base, incoming) {
    const dates = new Set([
        ...(Array.isArray(base?.dateKeys) ? base.dateKeys : []),
        ...(base?.dateKey ? [base.dateKey] : []),
        ...(Array.isArray(incoming?.dateKeys) ? incoming.dateKeys : []),
        ...(incoming?.dateKey ? [incoming.dateKey] : [])
    ]);
    const merged = mergeSaveObservation({ ...incoming }, base, observationFor(incoming));
    delete merged.clearFirst;
    delete merged.force;
    if (dates.size > 0) {
        merged.dateKeys = [...dates];
        delete merged.dateKey;
    }
    // announce es pegajoso: sobrevive a menos que el incoming fije el suyo.
    if (!merged.announce && base?.announce) merged.announce = base.announce;
    return merged;
}

function _flushDeferredSuspendedSave() {
    if (!_deferredSuspendedSaveOptions) return;
    const opts = _deferredSuspendedSaveOptions;
    _deferredSuspendedSaveOptions = null; // exactly-once: limpiar ANTES de ejecutar
    try {
        // A suspended save was already stamped when first scheduled; resuming it
        // is not a new user mutation. Avoid a second Proxy write/render while
        // preserving the original durable save exactly once.
        const pending = saveApplicationData(inheritSaveObservation({ ...opts, immediate: true, skipLocalUpdatedAtStamp: true }, opts));
        if (pending && typeof pending.catch === 'function') {
            pending.catch(e => console.warn('No se pudo reanudar el guardado suspendido diferido:', e));
        }
    } catch (e) {
        console.warn('No se pudo reanudar el guardado suspendido diferido:', e);
    }
}

function _onMutationIsolationReleased() {
    if (!isDatasetMutationIsolationInProgress()) {
        _flushDeferredSuspendedSave();
    }
}

/**
 * Reanuda un save suspendido capturado por begin*Isolation. Si todavía queda
 * otra isolación de mutación activa, lo retiene (mergeado) en el slot diferido;
 * si las profundidades ya son cero, lo ejecuta de inmediato.
 */
export function resumeSuspendedSaveOptions(suspendedSaveOptions) {
    if (!suspendedSaveOptions) return;
    _deferredSuspendedSaveOptions = _mergeSuspendedSaveOptions(_deferredSuspendedSaveOptions, suspendedSaveOptions);
    if (!isDatasetMutationIsolationInProgress()) {
        _flushDeferredSuspendedSave();
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 🛡️ C01-NEW-1: época de dataset para guardados locales en vuelo.
//
// Los re-cheques de aislamiento de _persistLocalState/_executeSave son de
// ENTRADA/CATCH: un guardado requireLocalSuccess que ya estaba volando dentro
// de indexedDBService.saveState() cuando arranca un import FULL puede
// STRADDLEAR el reemplazo atómico — sus per-store transactions aterrizan
// después del commit y el save post-commit nunca limpia (resurrección
// durable del dataset pre-import), y además _persistLocalState reportaba
// localOk=true dejando que _executeSave subiera el snapshot provisional.
//
// Mecanismo: cada reemplazo FULL durable (saveToIndexedDB clearFirst)
// incrementa el contador compartido `_datasetEpochRef.value`; todo guardado
// estampa la época vigente en SUS options (`__datasetEpoch`). El estampo
// viaja DENTRO del objeto options (que es el mismo objeto que el servicio
// real recibe al completar el vuelo), así que IndexedDBService.saveState
// puede comparar estampo vs. contador vigente sin acoplarse a este módulo.
// ─────────────────────────────────────────────────────────────────────────────

/** Bloquea escrituras cloud implícitas mientras DataOps modifica una fuente completa. */
export function beginDataOperation({preservePending=false} = {}) {
    if(!preservePending)syncFirebaseMirrorDebounced.discard();
    _dataOperationDepth += 1;
}

/** Observe a primary-data operation which validates asynchronously before
 * creating a durable row. This is local quiescence evidence only; it grants
 * no permission to write, publish, replace or bypass the existing guards. */
export async function observePrimaryDataWork(action){
    if(typeof action!=='function')throw new TypeError('Se requiere una operación de datos.');
    _primarySaveSequence+=1;
    _activePrimaryLocalWrites+=1;
    try{return await action();}finally{_activePrimaryLocalWrites-=1;}
}

/** Admission only: absence of a durable queue is insufficient while a local
 * save or legacy/trailing intent is still in memory. The caller must also
 * hold the dataset lock and compare the actual IndexedDB baseline. */
export function captureAtomicDownloadAdmission({allowUnloadedRecovery=false}={}){
    const sequence=_primarySaveSequence;
    const enqueueCurrent=MainSyncStore.captureEnqueueQuiescence?.();
    const storageCurrent=indexedDBService.capturePrimaryWriteQuiescence?.();
    if(typeof enqueueCurrent!=='function'||typeof storageCurrent!=='function')return null;
    const quiet=()=>{
        try{
            return enqueueCurrent()&&storageCurrent()&&(allowUnloadedRecovery===true||state.isDataLoaded)&&state.useIndexedDB&&!isDatasetMutationIsolationInProgress()&&
                !_localDataWipeInProgress&&!_saveDebounceTimer&&!_deferredSuspendedSaveOptions&&
                !_activePrimarySaves&&!_activePrimaryLocalWrites&&!_activePrimaryEnqueues&&
                !syncFirebaseMirrorDebounced.hasPendingWork()&&
                !_pendingCloudDeletes.size&&!_pendingCloudPositionDeletes.size&&!_pendingCloudLeaderDeletes.size&&
                localStorageFamilyIsEmpty(_PENDING_DELETES_LS_KEY)&&
                !globalThis._attendanceBatchedSaver?.isActive&&!globalThis._attendanceBatchedSaver?.pendingCount;
        }catch(_){return false;}
    };
    if(_dataOperationDepth||!quiet())return null;
    return ()=>sequence===_primarySaveSequence&&quiet();
}

/** Libera un nivel del guard; el contador tolera operaciones anidadas. */
export function endDataOperation() { _dataOperationDepth = Math.max(0, _dataOperationDepth - 1); }

/** ¿Hay una operación destructiva/reemplazo de DataOps en curso? */
export function isDataOperationInProgress() { return _dataOperationDepth > 0; }

/**
 * 💾 FUNCIÓN PRINCIPAL DE PERSISTENCIA
 * Orquesta el guardado local y la sincronización con la nube.
 */
export function saveApplicationData(options = {}) {
    _primarySaveSequence += 1;
    // 🧹 U2: durante un borrado local, NADA debe re-persistir el estado en
    // memoria — re-escribiría a IndexedDB/localStorage justo lo que el
    // usuario acaba de borrar.
    if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale() || isDatasetMutationIsolationInProgress()) return;
    const observationContext = saveObservationContexts.has(options) ? observationFor(options) : captureLogicalObservation();
    recordSaveTracking('save-request', options, observationContext);

    // ⚡ Marcar el estado local como "más reciente" DE INMEDIATO, antes del debounce.
    // Esto impide que Firebase (eco o datos de otro dispositivo) sobrescriba cambios
    // locales durante la ventana de 300 ms en que el guardado aún está en cola.
    // Sin esto, un nuevo empleado/cargo/líder añadido al state puede perderse si
    // el listener de Firebase aplica datos remotos antes de que _executeSave corra.
    if (!globalThis._isApplyingRemoteData && !options.localOnly && !options.requireLocalSuccess && !options.skipLocalUpdatedAtStamp) {
        if (!state.settings) state.settings = {};
        state.settings.localUpdatedAt = Date.now();
    }

    // Acumular opciones. Las FECHAS pendientes (dateKey/dateKeys) se UNEN, no
    // se pisan: una llamada nueva dentro de la ventana de debounce — o un save
    // inmediato que la corta — no debe cancelar la subida diaria de otra fecha
    // ya pendiente (Judgment Day R3: un purge con dateKeys+immediate pisaba el
    // dateKey debounced y esa fecha nunca subía; el mirror excluye attendance,
    // así que nada la reintentaba). Para el resto de opciones gana la última
    // llamada (mismo criterio que el overwrite original); `announce` es
    // pegajoso y se maneja aparte, abajo.
    const _pendingDates = new Set([
        ...(Array.isArray(_pendingSaveOptions.dateKeys) ? _pendingSaveOptions.dateKeys : []),
        ...(_pendingSaveOptions.dateKey ? [_pendingSaveOptions.dateKey] : []),
        ...(Array.isArray(options.dateKeys) ? options.dateKeys : []),
        ...(options.dateKey ? [options.dateKey] : [])
    ]);
    // Preservar el `announce` pegajoso ANTES del overwrite: los FLAGS
    // (immediate/clearFirst/skipValidation/force) siguen la última llamada (no
    // deben arrastrarse: p.ej. un clearFirst previo no debe colarse en un save
    // de asistencia), pero `announce` y las FECHAS sí son pegajosos.
    const previousNotice = _pendingSaveOptions.notice;
    const _prevAnnounce = _pendingSaveOptions.announce;
    const loans = new Set([...(_pendingSaveOptions.loanEmployeeIds || []), ...(options.loanEmployeeIds || [])]);
    _pendingSaveOptions = mergeSaveObservation({ ...options }, _pendingSaveOptions, observationContext);
    if (loans.size) {
        _pendingSaveOptions.loanEmployeeIds = [...loans];
        _pendingSaveOptions.requireLocalSuccess = true;
    }
    if (_pendingDates.size > 0) {
        _pendingSaveOptions.dateKeys = [..._pendingDates];
        delete _pendingSaveOptions.dateKey; // canal unificado: _executeSave lee dateKeys
    }
    // `announce` es PEGAJOSO dentro de la ventana de debounce: si CUALQUIER
    // llamada pidió anunciar el resultado, el guardado colapsado lo anuncia.
    if (options.announce) {
        _pendingSaveOptions.announce = options.announce;
        // 💬 Fase 0 del toast honesto: reconocimiento INSTANTÁNEO ("guardando…")
        // síncrono con la acción del usuario. La escritura local completa puede
        // tardar ~1s; sin esto el usuario no ve nada durante ese tiempo.
        if (state.isDataLoaded && !globalThis._isApplyingRemoteData) {
            _pendingSaveOptions.notice = saveOutcomeNotifier.recordSaveStarted({
                label: typeof options.announce === 'string' ? options.announce : null
            });
        }
    } else if (_prevAnnounce) {
        // Esta llamada no anuncia, pero una previa de la misma ventana sí:
        // conservar la etiqueta para que el guardado colapsado igual reporte su
        // resultado. NO se re-dispara recordSaveStarted (ya corrió en la 1ra).
        _pendingSaveOptions.announce = _prevAnnounce;
        _pendingSaveOptions.notice = previousNotice;
    }

    // ⚡ Immediate-save mode: bypass the 300ms debounce for critical operations
    // (e.g., creating a loan, recording a payment) where data loss on a fast F5
    // would be unacceptable. Without this, a refresh within ~300ms can discard
    // the pending save entirely.
    if (options.immediate) {
        clearTimeout(_saveDebounceTimer);
        _saveDebounceTimer = null;
        const opts = _pendingSaveOptions;
        _pendingSaveOptions = {};
        return _executeSave(opts);
    }

    clearTimeout(_saveDebounceTimer);
    _saveDebounceTimer = setTimeout(() => {
        _saveDebounceTimer = null;
        const opts = _pendingSaveOptions;
        _pendingSaveOptions = {};
        _executeSave(opts);
    }, 300);
}

/**
 * 🚿 Flush any pending debounced save synchronously. Useful before navigation
 * away (beforeunload) or after critical operations.
 */
export function flushPendingSave() {
    // 🧹 U2: durante un borrado local NO drenar nada — este es exactamente el
    // pagehide del location.reload() del borrado, y drenar acá re-persistiría
    // asistencia recién borrada y re-encolaría un mirror pre-borrado en el
    // outbox recién purgado.
    if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale()) return false;
    // A FULL import owns the pending durable replacement while its atomic
    // transaction is in flight. Treat the flush request as accepted without
    // issuing a second save over provisional state.
    if (isDatasetMutationIsolationInProgress()) return _fullImportIsolationDepth > 0;

    // R3: drenar PRIMERO el BatchedSaver de asistencia ENTRANTE (ventana idle de
    // hasta 1000ms). Esa asistencia llega de Firebase por una vía separada del
    // debounce local de 300ms y, si la pestaña se cierra dentro de la ventana, se
    // pierde de IndexedDB. Va antes del early-return porque normalmente NO hay un
    // _saveDebounceTimer pendiente cuando sólo se acumuló asistencia entrante.
    // Su saveToIndexedDB no depende de _isApplyingRemoteData, así que drena igual.
    //
    // JD#4 (best-effort honesto): flushNow() es async y NO se await-ea (no se puede:
    // los handlers de pagehide/visibilitychange son síncronos). En visibilitychange
    // (página viva) la escritura a IndexedDB completa sin problema. En un pagehide
    // de cierre duro es best-effort, igual que el _executeSave del save principal —
    // no existe un flush SÍNCRONO para IndexedDB (sendBeacon es sólo para red). Aun
    // así es estrictamente mejor que antes, cuando el BatchedSaver no se drenaba en
    // absoluto en pagehide.
    if (typeof window !== 'undefined' && window._attendanceBatchedSaver) {
        window._attendanceBatchedSaver.flushNow();
    }

    if (!_saveDebounceTimer) {
        syncFirebaseMirrorDebounced.flush();
        return false;
    }
    clearTimeout(_saveDebounceTimer);
    _saveDebounceTimer = null;
    const opts = _pendingSaveOptions;
    _pendingSaveOptions = {};
    // El save aún no ofreció su snapshot a la cadencia. Forzarlo acá garantiza
    // que pagehide/hidden encole el estado más reciente, no sólo el trailing
    // anterior.
    _executeSave(inheritSaveObservation({ ...opts, forceMirror: true }, opts));
    return true;
}

// Some writes must be durable on this device before they are eligible for
// cloud synchronization. This helper exposes the real local fallback result.
// Only received duplicate resolutions may deliberately commit their merged
// local employee/attendance state during the remote echo guard. This path
// never requests cloud synchronization or consumes an unrelated pending save.
export async function persistIncomingEmployeeMergeLocally() {
    _primarySaveSequence += 1;
    if (!state.isDataLoaded || !state.useIndexedDB || _localDataWipeInProgress || isDatasetMutationIsolationInProgress()) {
        return { localOk: false, cloudRequested: false };
    }
    const validDataset = captureOutboxDataset();
    const epoch = _datasetEpochRef.value;
    const isCurrent = () => validDataset() && epoch === _datasetEpochRef.value && !isDatasetMutationIsolationInProgress();
    if (!isCurrent()) return { localOk: false, cloudRequested: false };
    const raw = stateManager.getState();
    // Capture the exact live records, not a mutable top-level reference that
    // could be replaced while IndexedDB opens its transaction.
    const snapshot = toRaw({ employees:raw.employees, positions:raw.positions, leaders:raw.leaders,
        attendance:raw.attendance, settings:raw.settings });
    _activePrimaryLocalWrites += 1;
    try {
        const localOk = await _persistLocalState({ localOnly: true, requireLocalSuccess: true, skipValidation: true, entityScope:peekEntityScope() }, { snapshot, isCurrent });
        return { localOk:localOk&&isCurrent(), cloudRequested:false, isCurrent };
    } finally { _activePrimaryLocalWrites -= 1; }
}

async function _persistLocalState(options = {}, incomingEmployeeMerge = null) {
    if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale() || (!incomingEmployeeMerge && globalThis._isApplyingRemoteData) || isDatasetMutationIsolationInProgress() ||
        (incomingEmployeeMerge && (!state.useIndexedDB || _localDataWipeInProgress || !incomingEmployeeMerge.isCurrent()))) return false;

    let localOk = false;
    if (state.useIndexedDB) {
        try {
            // Granular saves skip the full integrity scan because they only
            // persist a bounded attendance slice.
            const isGranularSave = !!options.dateKey ||
                (Array.isArray(options.dateKeys) && options.dateKeys.length > 0);
            if (!isGranularSave && !options.skipValidation) {
                await validateDataIntegrity('local-save');
            }

            if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale() || isDatasetMutationIsolationInProgress() || (incomingEmployeeMerge && !incomingEmployeeMerge.isCurrent())) return false;
            const rawState = incomingEmployeeMerge?.snapshot ?? stateManager.getState();
            _stampDatasetEpoch(options);
            _notifyOrphanWritesSkipped(await indexedDBService.saveState(rawState, options));
            // C01-NEW-1 (b): saveState es awaited — durante esa ventana un
            // import FULL pudo activar el aislamiento y publicar estado
            // provisional importado en `state`. Reportar éxito acá dejaría a
            // _executeSave encolar ese snapshot provisional al outbox de la
            // nube ANTES del commit durable (un import que luego se revierte
            // ya habría sido subido). Re-verificar TAMBIÉN después del await.
            if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale() || isDatasetMutationIsolationInProgress()) return false;
            // C01-NEW-1 (a): una mutación durable del dataset comprometió durante el await —
            // el dataset fue reemplazado atómicamente y los writes de este
            // guardado fueron rechazados como obsoletos. No reportar éxito
            // local: el guardado post-commit del import ya persiste el
            // dataset vigente.
            if (options.__datasetEpoch < _datasetEpochRef.value) return false;
            localOk = true;
        } catch (error) {
            // OBS-R03B-1: saveState es awaited — durante esa ventana un import
            // FULL pudo activar el aislamiento y publicar estado provisional
            // importado en `state`. Re-verificar ANTES del fallback: escribir
            // ese estado provisional a localStorage ('asistencia-data') vía
            // dataService.saveAll() corrompería el respaldo local legítimo.
            if (_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale() || isDatasetMutationIsolationInProgress()) return false;
            if (error?.code === 'stale-intent' || options.__datasetEpoch < _datasetEpochRef.value
                || (options.__dailyIntent && !options.__dailyIntent.valid())
                || (options.__loanIntent && !options.__loanIntent.valid())) return false;
            // Never authorize a destructive duplicate purge from a fallback
            // copy: startup prefers IndexedDB, so the master must be there.
            if (incomingEmployeeMerge) return false;
            // Al reabrir se prefiere IndexedDB. Una copia secundaria no confirma el commit.
            if (options.__dailyIntent || options.__loanIntent) {
                NotificationSystem.error('No se pudo confirmar el guardado. Conserva la edición y vuelve a intentar.');
                return false;
            }
            const errorName = error?.name || '';
            const errorMessage = error?.message || 'Error desconocido';

            if (errorName === 'ConstraintError' || errorMessage.includes('ConstraintError')) {
                console.warn('⚡ Conflicto de integridad en IndexedDB; cayendo a localStorage para no perder el dato.');
                const fallbackOk = dataService ? dataService.saveAll() : false;
                localOk = fallbackOk === true;
                NotificationSystem.error(localOk
                    ? '⚠️ Conflicto de datos detectado — guardado en respaldo local'
                    : '❌ Conflicto de datos detectado');
            } else {
                console.error('❌ Error fatal en persistencia local:', error);
                const fallbackOk = dataService ? dataService.saveAll() : false;
                localOk = fallbackOk === true;
                if (!localOk) {
                    NotificationSystem.error('❌ Error al guardar localmente: ' + errorMessage);
                }
            }
        }
    } else {
        const fallbackOk = dataService ? dataService.saveAll() : false;
        localOk = fallbackOk === true;
    }
    return localOk;
}

function captureDailySnapshots(options) {
    const snapshots = [];
    const _dailyDateKeys = Array.isArray(options.dateKeys)
        ? options.dateKeys.filter(Boolean)
        : (options.dateKey ? [options.dateKey] : []);
    const _dailyScope = peekEntityScope();
    for (const dk of _dailyDateKeys) {
        const dayRecords = {};
        const suffixes = [`-${dk}`, `_${dk}`];
        Object.entries(state.attendance).forEach(([key, record]) => {
            if (suffixes.some(s => key.endsWith(s)) && entityInScope(record, _dailyScope)) {
                dayRecords[key] = record;
            }
        });
        if (!Object.keys(dayRecords).length) continue;
        snapshots.push({date:dk, records:JSON.parse(JSON.stringify(dayRecords)), scope:{..._dailyScope}});
    }
    return snapshots;
}

async function _executeSave(options = {}) {
    if(_localDataWipeInProgress || isLocalWipeGenerationStale() || isCloudDownloadStale())return {localOk:false,cloudRequested:false};
    if (isDatasetMutationIsolationInProgress()) {
        return {
            localOk: false,
            cloudRequested: false,
            skippedForFullImport: _fullImportIsolationDepth > 0,
            skippedForProjectRepair: _projectRepairIsolationDepth > 0
        };
    }
    if (!state.isDataLoaded) {
        console.warn('⚠️ Intento de guardado ignorado: datos aún no cargados.');
        return { localOk: false, cloudRequested: false };
    }

    _activePrimarySaves += 1;
    try {
    recordSaveTracking('save-execute', options, observationFor(options));
    const _logDates = Array.isArray(options.dateKeys) ? options.dateKeys.join(', ') : options.dateKey;
    console.log('🔵 PersistenceService: _executeSave() iniciado', _logDates ? `para fecha(s): ${_logDates}` : '');

    // ──────────────────────────────────────────────────────────
    // 🛡️ OUTGOING CONFLICT CHECK
    // Before pushing to Firebase, verify that the cloud's last-known timestamp
    // is not meaningfully newer than the local state.  If it is, another device
    // wrote to Firebase more recently and we'd silently overwrite those changes.
    // Instead: emit an event, let app.js ask the user, and skip Firebase this time.
    //
    // Grace period: 10 s absorbs Firebase's own echo latency (the same-device
    // roundtrip where cloud timestamp == local timestamp ± a few ms).
    //
    // CRITICAL: this check must share ALL the same guards as the Firebase
    // block below — otherwise it fires false positives (e.g. during
    // _isApplyingRemoteData = true, the local timestamp is intentionally NOT
    // refreshed and a stale value would trip the check on every incoming sync).
    //
    // NOTE: we read localUpdatedAt BEFORE updating it so the conflict check
    // compares the cloud's timestamp against the PREVIOUS local save, not NOW.
    // Updating localUpdatedAt first would always make _localTime >= _cloudTime.
    // ──────────────────────────────────────────────────────────
    const OUTGOING_CONFLICT_GRACE_MS = 10_000;
    // ⏸️ La pausa es POR DISPOSITIVO: isSyncPaused() lee de localStorage, no de
    // state.settings (que se sincroniza a Firebase). Así un flag viejo en la
    // nube no puede re-pausar este equipo, y pausar aquí no afecta a los demás.
    // El kill-switch SYNC_PAUSE_ENABLED permite desactivar la función entera.
    const _isPausedEffective = SYNC_PAUSE_ENABLED && isSyncPaused();
    // M2: tras «Desconectar y restaurar», nada sube hasta que el usuario decide
    // al volver a iniciar sesión (DetachedRestoreGuard).
    const _detachedRestorePending = isDetachedRestoreSyncBlocked();
    const _cloudTime = state._lastKnownCloudUpdatedAt || 0;
    // Already set in saveApplicationData(); reflects when save was requested.
    const _localTime = state.settings?.localUpdatedAt || 0;
    const _canSyncFirebase = !!globalThis.currentUser
        && canDrainOwner()
        && !globalThis._isApplyingRemoteData
        && !isDataOperationInProgress()
        && !_isPausedEffective
        && !options.localOnly
        && !_detachedRestorePending;
    const _hasOutgoingConflict = _canSyncFirebase
        && !options.force
        && _cloudTime > _localTime + OUTGOING_CONFLICT_GRACE_MS;

    // Refresh to actual execution time (after conflict check).
    if (!globalThis._isApplyingRemoteData) {
        if (!state.settings) state.settings = {};
        state.settings.localUpdatedAt = Date.now();
    }

    let _localOk = true;
    let _localConfirmed = false;
    const interruptedSave = !globalThis.currentUser && canQueueInterruptedDaily()
        && !globalThis._isApplyingRemoteData && !isDataOperationInProgress()
        && !_isPausedEffective && !options.localOnly && !_detachedRestorePending
        && !_localDataWipeInProgress && !state._outgoingConflictReviewPending;
    const initialOwner = ownerStamp();
    const sameDataset = captureOutboxDataset();
    const epoch = _datasetEpochRef.value;
    const validIntent = () => sameDataset() && epoch === _datasetEpochRef.value
        && !_localDataWipeInProgress && !isDatasetMutationIsolationInProgress()
        && !isDataOperationInProgress() && !isDetachedRestoreSyncBlocked()
        && !globalThis._isApplyingRemoteData && !(SYNC_PAUSE_ENABLED && isSyncPaused())
        && !state._outgoingConflictReviewPending;
    let dailySnapshots = [];
    let loanLedgers = [];
    let captureFailed = false;
    if (_canSyncFirebase || interruptedSave) {
        try { dailySnapshots = captureDailySnapshots(options); }
        catch { captureFailed = true; }
    }
    if ((interruptedSave || (_canSyncFirebase && initialOwner.ownerUid)) && options.loanEmployeeIds?.length) {
        const ids = new Set(options.loanEmployeeIds.map(String));
        const scope = peekEntityScope();
        try {
            const employees = state.employees.filter(emp => ids.has(String(emp.id))
                && !emp.deletedAt && entityInScope(emp,scope));
            if (employees.length !== ids.size || !(Number(state.settings?.schemaVersion) >= 2)) {
                captureFailed = true;
            } else {
                loanLedgers = employees.map(({id,projectId,updatedAt,loans,loanAgreements}) =>
                    JSON.parse(JSON.stringify({id,projectId,updatedAt,loans,loanAgreements})));
            }
        } catch { captureFailed = true; }
    }
    // Los datos y su intención de envío comparten la transacción de IndexedDB.
    // El propietario se captura antes del primer await y nunca se toma de otra sesión.
    const protect = !!initialOwner.ownerUid && !_hasOutgoingConflict
        && (interruptedSave || (_canSyncFirebase && (options.requireLocalSuccess || dailySnapshots.length > 0)));
    if (protect) options = {...options,requireLocalSuccess:true};
    const required = dailySnapshots.map(({date}) => 'daily:'+date);
    required.push('entities','settings');
    if (protect && state.useIndexedDB) {
        required.push(...loanLedgers.map(ledger => 'loanLedger:'+ledger.id));
    }
    if (!(state.settings?.schemaVersion >= 3)) required.push('mirror');
    const receiptId = options.announce && _canSyncFirebase && initialOwner.ownerUid
        ? saveOutcomeNotifier.trackSave({ownerUid:initialOwner.ownerUid,required,
            valid:() => sameDataset() && epoch === _datasetEpochRef.value && canDrainOwner(),
            started:options.notice}) : undefined;
    const receipt = receiptId ? {receiptId} : {};
    const makeIntent = entries => ({valid:validIntent, committed:false,
        entries:entries.map(entry => ({...initialOwner,...receipt,...entry,ts:Date.now(),status:'pending'}))});
    const dailyIntent = protect && dailySnapshots.length ? makeIntent(dailySnapshots.map(
        ({date,records,scope}) => ({kind:'daily',dateKey:date,records,scope}))) : null;
    const loanIntent = protect && loanLedgers.length
        ? makeIntent(loanLedgers.map(ledger => ({kind:'loanLedger',ledger}))) : null;
    const localOptions = dailyIntent || loanIntent
        ? {...options,__dailyIntent:dailyIntent,__loanIntent:loanIntent} : options;
    let queuedOffline;
    if (options.requireLocalSuccess) {
        _localOk = await _persistLocalState(localOptions);
        _localConfirmed = true;
        if (!_localOk && !globalThis._isApplyingRemoteData) {
            stateManager.batchSetState(() => {
                state.settings.localUpdatedAt = _localTime;
            });
        }
    }

    if (_hasOutgoingConflict && !state._outgoingConflictReviewPending) {
        state._outgoingConflictReviewPending = true;
        debug.log(
            `⚠️ PersistenceService: conflicto saliente detectado.` +
            ` Cloud@${new Date(_cloudTime).toISOString()} > Local@${new Date(_localTime).toISOString()}`
        );
        if (globalThis.eventBus) {
            globalThis.eventBus.emit('sync:outgoing-conflict', {
                localTime: _localTime,
                cloudTime: _cloudTime
            });
        }
    }

    // ☀️ Sincronización con Firebase
    // Skipped when not authenticated, applying remote data, paused, localOnly,
    // or an outgoing conflict is pending user review.
    // _cloudAttempted = ¿se está intentando escribir a la nube en este guardado?
    // Lo usa el toast honesto (SaveOutcomeNotifier) para saber si debe esperar
    // el resultado de la nube (verde/amarillo) o anunciar solo el local (verde).
    const _cloudAttempted = _canSyncFirebase && canDrainOwner() && sameDataset()
        && (!protect || validIntent())
        && belongsToDataset(initialOwner) && !_hasOutgoingConflict &&
        !isDatasetMutationIsolationInProgress() &&
        (!options.requireLocalSuccess || _localOk);
    if (_cloudAttempted) {
        // 1+2. U7 — Bandeja de pendientes hacia la nube (MainSyncStore) en vez
        // de llamar a Firestore directo. Si la pestaña se cierra antes de que
        // la subida termine, la entrada sigue en IndexedDB y se reintenta sola
        // al reconectar/volver a entrar (no se pierde).
        const _outboxEnqueues = [];
        // Un solo guardado puede subir VARIAS fechas (options.dateKeys, p.ej. el
        // purge de historial multi-fecha) o una sola (options.dateKey). Se
        // procesan en UN _executeSave → un daily por fecha pero UN solo mirror/
        // entities/flush, en vez de N _executeSave (Judgment Day Ronda 2: N
        // llamadas immediate encolaban N mirrors completos = write amplification).
        for (const {date, records, scope} of dailyIntent?.committed ? [] : dailySnapshots) {
            _outboxEnqueues.push(MainSyncStore.enqueueDaily(date, records, scope, ...(receiptId ? [receiptId] : [])));
        }
        // Foto INMUTABLE capturada AHORA — MainSyncStore coalesce a una sola
        // entrada 'mirror' pendiente (la última gana). Judgment Day #6:
        // enqueueMirror es async (await antes de escribir a IndexedDB), así
        // que pasarle la referencia VIVA de stateManager.getState() dejaba una
        // ventana donde una mutación posterior de state (otro guardado, otra
        // acción) podía filtrarse en lo que termina subiendo a la nube. El
        // clon JSON (mismo patrón que ya usa FirebaseService.saveFullState al
        // subir) la hace inmutable de verdad, no sólo "raw sin proxy".
        //
        // Judgment Day ronda 2 (Juez A): ese JSON.stringify corre SÍNCRONO acá,
        // sin try/catch, dentro de _executeSave (invocada fire-and-forget desde
        // el debounce/flushPendingSave, sin .catch() en la cadena). Un valor no
        // serializable (BigInt, etc.) tiraba una excepción que abortaba TODO el
        // resto de _executeSave — incluido el guardado LOCAL, que va más abajo.
        // Fallback a la referencia viva (el hueco angosto que JD#6 cerraba)
        // antes que perder el guardado local entero.
        let _mirrorSnapshot;
        try {
            _mirrorSnapshot = JSON.parse(JSON.stringify(stateManager.getState()));
            // H-05 A5: mirror egress — exportConfig transitorio nunca al outbox cloud
            sanitizeExportConfig(_mirrorSnapshot);
        } catch (_mirrorErr) {
            _mirrorSnapshot = {};
            try { Object.assign(_mirrorSnapshot, stateManager.getState()); } catch {}
            sanitizeExportConfig(_mirrorSnapshot);
            delete _mirrorSnapshot.exportConfig; // idempotent if helper already did, ensures no live mutation path missed
        }
        const mirrorReady = syncFirebaseMirrorDebounced(_mirrorSnapshot, {
            receipt, force: options.forceMirror || options.awaitOutboxEnqueue
        });

        // Judgment Day / Fase 2 U1: las entidades (empleados/puestos/líderes) se
        // encolan APARTE del mirror — mismo snapshot ya clonado (_mirrorSnapshot),
        // sin re-serializar. Este canal NO tiene el gate de watermark del mirror
        // (ver MainSyncStore._resolveCloudCall): un dispositivo que estuvo offline
        // y edita un préstamo ya no queda atrapado detrás de "la nube parece más
        // nueva" — cada entidad se mergea fino por su propio updatedAt.
        _outboxEnqueues.push(MainSyncStore.enqueueEntities(
            // El libro ya tiene su propio acuse. No reenviar la ficha completa del prestatario.
            loanIntent?.committed
                ? (_mirrorSnapshot.employees || []).filter(e => !loanLedgers.some(l => l.id === e.id))
                : _mirrorSnapshot.employees || [],
            _mirrorSnapshot.positions || [],
            _mirrorSnapshot.leaders || [],
            _mirrorSnapshot.settings?.schemaVersion, ...(loanIntent?.committed
                ? [receiptId,loanLedgers.map(l => l.id)] : receiptId ? [receiptId] : [])
        ));

        // Fase 2B U2: settings (preferencias del dispositivo) también viaja
        // APARTE del mirror, mismo motivo que 'entities' arriba — su propio
        // kind del outbox, sin gate de watermark (FirebaseService.saveSettings
        // ya es un full-replace LWW por dispositivo). Reusa el mismo
        // _mirrorSnapshot ya clonado, sin re-serializar.
        _outboxEnqueues.push(MainSyncStore.enqueueSettings(_mirrorSnapshot.settings || {}, ...(receiptId ? [receiptId] : [])));

        // Disparar el drenado recién DESPUÉS de que las entradas terminen de
        // encolarse (evita la carrera de que flush() lea el outbox antes de
        // que el enqueue haya escrito) — pero sin `await` acá: el guardado
        // LOCAL (más abajo) nunca debe esperar a la nube.
        // El espejo puede esperar a la red. Un guardado protegido solo necesita
        // esperar las escrituras locales de la cola antes de liberar el borrador.
        _activePrimaryEnqueues += 1;
        const localQueueReady = Promise.allSettled(_outboxEnqueues).then(results => {
            const failed = results.some(result => result.status === 'rejected');
            if (failed) console.warn('⚠️ No se pudo completar el encolado local');
            return !failed;
        }).finally(()=>{_activePrimaryEnqueues -= 1;});
        const _outboxReady = Promise.all([localQueueReady, mirrorReady]);
        _outboxReady.finally(() => {
            MainSyncStore.flush(_mainSyncGuards()).catch(e =>
                console.warn('⚠️ Error vaciando la bandeja de pendientes cloud:', e)
            );
        });
        // Restauración (Judgment Day 2026-07-11): el caller que va a drenar
        // hasta vaciar necesita garantía de que las entradas YA están en el
        // outbox antes de sondear pendingCount — si no, un sondeo temprano ve
        // 0 y "drena" en falso. Encolar es una escritura LOCAL a IndexedDB;
        // esperar esto NO es esperar a la nube.
        if (options.awaitOutboxEnqueue) await _outboxReady;
        if (protect || options.awaitOutboxEnqueue || receiptId) {
            const complete = await localQueueReady;
            if (!complete || captureFailed || (protect && !validIntent())) queuedOffline = false;
        }

        // 2.b Drenar la cola de borrados pendientes en la nube.
        // Ocurre solo si schemaVersion >= 2 (cuentas migradas). Es seguro
        // hacerlo en paralelo con el mirror debounced — operan sobre rutas
        // distintas (data/current vs employees/{id}).
        drainPendingCloudDeletes().catch(e =>
            console.warn('⚠️ Error drenando cola de cloud deletes (no crítico):', e)
        );

        // 3. Backup Automático (Snapshots)
        const freq = state.settings?.backupFrequency || 'none';
        if (freq !== 'none') {
            const now = Date.now();
            const lastBackup = state.settings?.lastSnapshotTimestamp || 0;
            // Cooldown DEVICE-LOCAL del último intento: sin esto, si createSnapshot
            // falla persistentemente (cuota, doc >1MB, offline), el guard de horario
            // seguía pasando en CADA save y se re-serializaba el estado completo una
            // y otra vez. No usamos state.settings (se mirror-ea a la nube y
            // suprimiría los backups de otros dispositivos).
            let lastAttempt = 0;
            try { lastAttempt = Number(localStorage.getItem(_SNAPSHOT_ATTEMPT_LS_KEY)) || 0; } catch (_) { /* noop */ }

            if (shouldAttemptAutoSnapshot({ freq, now, lastSuccess: lastBackup, lastAttempt })) {
                // Estampar el intento ANTES de la llamada (device-local), así un
                // fallo no dispara un reintento inmediato en el próximo save.
                try { localStorage.setItem(_SNAPSHOT_ATTEMPT_LS_KEY, String(now)); } catch (_) { /* noop */ }
                const rawState = stateManager.getState();
                FirebaseService.createSnapshot(rawState, 'auto', 'daily-auto').then(() => {
                    state.settings.lastSnapshotTimestamp = now;
                }).catch(e => console.error('Error en backup automático:', e));
            }
        }
    }

    // 💾 Persistencia Local. Guarded operations already completed this
    // step before any cloud enqueue; ordinary saves retain the legacy order.
    if (!_localConfirmed) {
        _localOk = await _persistLocalState(localOptions);
    }

    // Si Auth cayó o regresó durante la escritura, conservar la intención de A.
    // El fallback cubre localStorage y adaptadores sin transacción conjunta.
    if (protect && !_cloudAttempted && _localOk && (dailySnapshots.length || loanLedgers.length || captureFailed)) {
        queuedOffline = false;
        if (validIntent()) {
            const results = await Promise.allSettled([
                ...(dailyIntent?.committed ? [] : dailySnapshots).map(({date,records,scope}) =>
                    MainSyncStore.enqueueDaily(date, records, scope)),
                ...(loanIntent?.committed ? [] : loanLedgers).map(ledger => MainSyncStore.enqueueLoanLedger(ledger))
            ]);
            queuedOffline = validIntent() && !captureFailed && results.every(result => result.status === 'fulfilled');
            if (queuedOffline && canDrainOwner() && globalThis.currentUser?.uid === initialOwner.ownerUid) {
                MainSyncStore.flush(_mainSyncGuards()).catch(() => console.warn('Envío pendiente tras reconectar'));
            }
        }
    }
    if ((dailyIntent?.committed || loanIntent?.committed) && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('sa:outbox-change'));
    }
    if (_localOk && (queuedOffline === false || captureFailed)) {
        NotificationSystem.error('Cambios guardados localmente. No se pudo asegurar su envío. Revisa la sincronización.');
    }

    // 💬 Toast HONESTO del resultado (solo si el caller lo pidió con announce).
    // Éxito local → el notifier muestra el provisional y espera la nube
    // (verde local+nube / amarillo solo-local), o el verde final si no hay
    // nube. Fallo local → rojo (además del toast de error inline con el
    // detalle: el spinner de la fase 0 no puede quedarse colgado).
    if (options.announce && !globalThis._isApplyingRemoteData) {
        const _label = typeof options.announce === 'string' ? options.announce : null;
        saveOutcomeNotifier.recordLocalResult({ localOk: _localOk, cloudExpected: _cloudAttempted,
            label: _label, receiptId, started:options.notice, queuedOffline });
    }

    // 📡 Emitir evento de guardado
    if (globalThis.eventBus && _localOk) {
        globalThis.eventBus.emit('data:saved', { timestamp: Date.now() });
    }

    return { localOk: _localOk, cloudRequested: _cloudAttempted,
        ...(queuedOffline === undefined ? {} : { queuedOffline }) };
    } finally { _activePrimarySaves -= 1; }
}

/**
 * 📂 CARGA INICIAL DE DATOS
 * Maneja la migración de LocalStorage a IndexedDB si es necesario.
 */
export async function loadApplicationData() {
    // This runs before authentication listeners during application startup.
    // A missing localStorage marker must not hide a durable pending commit.
    let storageOpenFailure=null;
    const primaryStartup=await inspectPrimaryCommitStartup({readReceipt:async()=>{
        try{return await indexedDBService.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);}
        catch(error){
            if(error?.name==='IndexedDBOpenBlockedError'||error?.name==='IndexedDBOpenTimeoutError')storageOpenFailure=error;
            throw error;
        }
    }});
    // Retain the protective hold, but let the normal app startup display its
    // actionable local-storage recovery dialog. Do not report a successful
    // hydration, fall back to writable state or expose a pending receipt.
    if(primaryStartup.reason==='primary-receipt-unavailable'&&storageOpenFailure)throw storageOpenFailure;
    if(primaryStartup.blocked||isCloudDownloadStale()){
        stateManager.batchSetState(()=>{
            state.isDataLoaded = true;
            state.useIndexedDB = true;
        });
        return true;
    }
    try {
        debug.log('📂 PersistenceService: Iniciando carga de datos...');

        // 🛡️ H5: pedir almacenamiento persistente (best-effort). Sin esto el
        // navegador puede desalojar IndexedDB bajo presión de espacio (Safari
        // es agresivo) y la app caería a datos viejos o vacíos.
        try {
            if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
                navigator.storage.persist().then(granted => {
                    debug.log(`🗄️ Almacenamiento persistente: ${granted ? 'concedido' : 'denegado (best-effort)'}`);
                }).catch(() => { /* best-effort */ });
            }
        } catch (_) { /* navegadores sin soporte */ }

        // Rehidratar colas de borrado pendientes del storage para que
        // docs que quedaron sin borrar en sesiones anteriores se reintenten.
        loadDeleteQueuesFromStorage();

        // 1. Intentar cargar desde IndexedDB (Fase 2+)
        const idbData = await indexedDBService.loadFullState();
        if(isCloudDownloadStale())return false;
        
        if (idbData && (idbData.employees?.length > 0 || idbData.positions?.length > 0)) {
            debug.log('✅ Datos cargados desde IndexedDB');
            
            // Inflar datos (convertir a instancias de clase)
            const inflatedData = {
                // Una copia ya fusionada no vuelve aunque siga en IndexedDB.
                employees: withoutMergedAway(idbData.employees || []).map(e => e instanceof Employee ? e : new Employee(e)),
                positions: (idbData.positions || []).map(p => p instanceof Position ? p : new Position(p)),
                leaders: (idbData.leaders || []).map(l => l instanceof Leader ? l : new Leader(l)),
                attendance: {},
                settings: idbData.settings || {}
            };

            // Inflar asistencia
            Object.entries(idbData.attendance || {}).forEach(([key, val]) => {
                inflatedData.attendance[key] = val instanceof Attendance ? val : new Attendance(val);
            });

            // Poblar el estado global
            Object.assign(state, inflatedData);
            state.isDataLoaded = true;
            state.useIndexedDB = true;

            // 🕒 Conectar SyncStatus → state.settings.lastCloudSavedAt.
            // Idempotente: llamadas múltiples (ej. hot-reload, demos) reemplazan
            // el listener anterior en lugar de apilarlo.
            initSyncPersistence();
            // U8: armar el drenado del outbox al volver la conexión. Idempotente
            // (un solo listener 'online' real por sesión, ver MainSyncStore).
            initMainSyncLifecycle(_mainSyncGuards);
            // U9: ids de borrado pendientes de antes de esta actualización.
            _seedMainSyncOutboxFromLegacyDeletes();

            // 🟢 Pre-cargar SyncStatus con el último timestamp persistido para
            // que el badge muestre "Sincronizado · hace Xm" desde el primer
            // render, en lugar de "Aún no sincronizado".
            warmUpSyncStatus(state.settings);

            // Retención local: se ejecuta después de rehidratar el outbox para
            // proteger fechas pending/dead y antes de calcular reportes.
            try {
                const retention = await pruneAttendanceCache();
                if (retention.evicted > 0) {
                    debug.log(`🧹 Caché de asistencia: ${retention.evicted} registro(s) anterior(es) a ${retention.cutoffDate} retirado(s).`);
                }
            } catch (error) {
                console.warn('⚠️ No se pudo aplicar la retención local de asistencia:', error);
            }

            // 🛡️ Validar integridad. Si hubo correcciones, persistir en IndexedDB
            // de forma inmediata pero sin subir a Firebase todavía.
            // Se guarda un contador en state para que app.js le pregunte al
            // usuario si desea subir las correcciones a la nube después del
            // primer render (ver _checkSanitizationCloudSyncPrompt en app.js).
            const fixesOnLoad = await validateDataIntegrity('local-load');
            if (fixesOnLoad > 0) {
                debug.log(`🛡️ Persistiendo ${fixesOnLoad} corrección(es) de integridad (solo local)...`);
                // localOnly:true → escribe IndexedDB pero omite el bloque de Firebase.
                saveApplicationData({ force: true, localOnly: true });
                // Señal para la capa de UI: mostrar prompt de subida después del render.
                state._pendingSanitizationCloudSync = fixesOnLoad;
            }

            stateManager.markAttendanceDirty(); // Asegurar reconstrucción total tras carga masiva
            // Bulk load → the dirty flag covers the index lazily, but statsCache.mtd
            // is NOT cleared by it. Wholesale-clear it (load-bearing after Paso 4):
            // stale monthly stats from the previous dataset would corrupt payroll.
            invalidateAllStats();
            return true;
        }

        // 2. Fallback a LocalStorage (Migración o Legacy)
        console.log('🔄 No se detectaron datos en IndexedDB. Buscando en LocalStorage...');
        const hasDataInLS = dataService.loadAll();
        
        if (hasDataInLS) {
            debug.log('✅ Datos cargados desde LocalStorage');
            state.isDataLoaded = true;
            initSyncPersistence();
            initMainSyncLifecycle(_mainSyncGuards); // U8: mismo cableado que la rama IndexedDB
            _seedMainSyncOutboxFromLegacyDeletes(); // U9: mismo cableado que la rama IndexedDB
            warmUpSyncStatus(state.settings);

            // Si el navegador soporta IndexedDB, migramos de inmediato
            if (indexedDBService.isSupported()) {
                console.log('🚀 Migrando datos de LocalStorage a IndexedDB...');
                const legacyKey=localStorageKeyForRevision('asistencia-data');
                await indexedDBService.saveState(state);
                if(isLocalWipeGenerationStale()||isCloudDownloadStale())return false;
                state.useIndexedDB = true;
                // The IDB commit is authoritative; an optional legacy marker
                // must not turn a successful migration into a quota failure.
                try { localStorage.setItem('migrated-to-idb', 'true'); } catch (_) { /* best-effort */ }
                // 🛡️ H5: eliminar la copia legacy de localStorage. Si se queda,
                // un desalojo futuro de IndexedDB la "resucitaría" como verdad
                // (datos congelados de meses atrás) y podría subirla a la nube.
                // El saveState de arriba ya lanzó si la migración falló.
                try {
                    localStorage.removeItem(legacyKey);
                    debug.log('🧹 Copia legacy de localStorage eliminada tras migración a IndexedDB');
                } catch (_) { /* noop */ }
            }

            await validateDataIntegrity('legacy-load');
            return true;
        }

        console.log('ℹ️ No hay datos guardados para cargar');
        // loadFullState already opened/read IDB successfully. An empty database
        // is not a reason to fall back to LocalStorage for business writes.
        stateManager.batchSetState(() => { state.useIndexedDB = indexedDBService.isSupported(); });
        state.isDataLoaded = true;
        return false;

    } catch (error) {
        // 🧨 Apertura de IndexedDB acotada (bloqueada por otra ventana o
        // timeout): NO se tragan acá. Deben propagar al catch de arranque de
        // app.js, que muestra el diálogo accionable (recargar / continuar sin
        // datos locales). Tragarlos dejaría el boot "silenciosamente vacío".
        if (
            error?.name === 'IndexedDBOpenBlockedError' ||
            error?.name === 'IndexedDBOpenTimeoutError'
        ) {
            throw error;
        }
        console.error('❌ Error fatal al cargar datos:', error);
        state.isDataLoaded = true; // No bloquear la UI
        return false;
    }
}

/**
 * 🌱 CARGAR DATOS DEMO EN LA BASE DE DATOS
 * Limpia la base de datos actual e inyecta la semilla de prueba.
 */
export async function loadDemoDataIntoDB() {
    try {
        console.log('🌱 PersistenceService: Iniciando carga de datos DEMO...');
        const hasSession = Boolean(globalThis.currentUser?.uid);
        const existingEmployees = typeof indexedDBService?.getAll === 'function'
            ? await indexedDBService.getAll('employees').catch(() => [])
            : (Array.isArray(state?.employees) ? state.employees : []);
        const existingProjects = typeof indexedDBService?.getAll === 'function'
            ? await indexedDBService.getAll('projects').catch(() => [])
            : [];
        assertSafeToLoadDemoData({ hasSession, existingEmployees, existingProjects });

        const seed = getDemoSeed();
        
        // 1. Guardar en IndexedDB limpiando primero
        await indexedDBService.saveState(seed.data, { clearFirst: true });
        
        // 2. Recargar el estado global desde la base de datos recién poblada
        await loadApplicationData();
        
        // 3. Marcar como modo demo
        state.usingDemoData = true;
        
        console.log('✅ Datos DEMO cargados y persistidos correctamente');
        return true;
    } catch (error) {
        console.error('❌ Error cargando datos demo:', error);
        throw error;
    }
}

/**
 * 🪦 Fase 1 (U2d): ventana de retención de tombstones de asistencia. Más larga
 * que cualquier desconexión razonable de un dispositivo — si se compactara
 * antes, un equipo que vuelve tras una ausencia larga podría revivir un
 * borrado que todavía no terminó de propagarse a todos los dispositivos.
 */
export const TOMBSTONE_RETENTION_MS = 60 * 24 * 60 * 60 * 1000; // 60 días

/**
 * 🛡️ VALIDACIÓN DE INTEGRIDAD
 * Limpia referencias huérfanas para evitar crashes en la UI.
 */
export async function validateDataIntegrity(source='manual') {
    let fixes = 0;
    const observationContext=captureLogicalObservation();
    recordIntegrityStartTracking(observationContext);
    const trace=createIntegrityRound(source,{isActive:firestoreTracker.isActive});
    const scopeForTrace=peekEntityScope();
    const sample=(category,action,owner,ref,entity,date)=>trace.sample(category,action,owner,ref,effectiveProjectId(entity,scopeForTrace),date);

    // 0. Backfill missing ids in loans / advances / bonuses / deductions
    //    and their nested payments / installments. Items without ids are
    //    silently dropped by unionById during cloud merge, causing data loss.
    //    This must run before any merge cycle touches the data.
    const backfilled = backfillNestedIds(state.employees);
    if (backfilled > 0) {
        console.log(`🔑 PersistenceService: ${backfilled} id(s) asignado(s) a ítems sin id (préstamos/pagos/cuotas).`);
        fixes += backfilled;
        trace.fix('nested-id',backfilled);
    }

    const positionIds = new Set(state.positions.map(p => p.id));
    const leaderIds = new Set(state.leaders.map(l => l.id));

    // 🛑 Guardia anti-masacre (incidente de campo 2026-07-11): un catálogo
    // vacío o a medio cargar (restauración, LiveSync que reemplaza la lista
    // entera, merge parcial) hacía que esta limpieza tratara a TODOS los
    // empleados como huérfanos: vaciaba positions, estampaba
    // positionsUpdatedAt=now y ese borrado GANABA el LWW y se propagaba a la
    // nube y a todos los dispositivos. La limpieza es para huérfanos
    // AISLADOS; si el daño sería masivo, la señal es "catálogo incompleto"
    // y NO se toca nada hasta que el catálogo esté sano. Umbrales (Judgment
    // Day, jueces A+B — el piso de ">=3" dejaba sin guardia a las empresas
    // chicas):
    //   a) catálogo vacío con referencias;
    //   b) ≥2 empleados afectados que además son ≥25% de los que tienen
    //      puestos;
    //   c) CUALQUIER empleado que quedaría en CERO posiciones — esa es la
    //      firma de la masacre, no de un huérfano (deletePosition bloquea
    //      puestos activos/asignados/con historial, así que perder el único
    //      puesto por limpieza legítima es casi imposible). Mejor un huérfano
    //      visible que un borrado propagado.
    const _empWithPositions = state.employees.filter(e => (e.positions || []).length > 0);
    const _empAffected = _empWithPositions.filter(e => e.positions.some(pid => !positionIds.has(pid)));
    const _empLosingAll = _empAffected.filter(e => e.positions.every(pid => !positionIds.has(pid)));
    const positionsCatalogSuspicious =
        (positionIds.size === 0 && _empAffected.length > 0) ||
        (_empAffected.length >= 2 && _empAffected.length * 4 >= _empWithPositions.length) ||
        (_empLosingAll.length > 0);
    if (positionsCatalogSuspicious) {
        trace.guard('guard-employee',_empAffected.length);
        console.error(
            `🛑 validateDataIntegrity: limpieza de puestos OMITIDA — ${_empAffected.length}/${_empWithPositions.length} ` +
            `empleado(s) perderían puestos con un catálogo de ${positionIds.size}. Esto es señal de catálogo ` +
            `incompleto (carga/merge/restauración parcial), no de huérfanos reales.`
        );
    }

    // Misma guardia para líderes, con rama proporcional (Judgment Day, juez
    // B): la corrupción PARCIAL del catálogo (queda 1 líder de 6) también
    // anulaba leaderId de casi todas las posiciones, estampaba y propagaba.
    const _posWithLeader = state.positions.filter(p => p.leaderId);
    const _posAffectedLeaders = _posWithLeader.filter(p => !leaderIds.has(p.leaderId));
    const leadersCatalogSuspicious =
        (leaderIds.size === 0 && _posWithLeader.length > 0) ||
        (_posAffectedLeaders.length >= 2 && _posAffectedLeaders.length * 4 >= _posWithLeader.length);
    if (leadersCatalogSuspicious) {
        trace.guard('guard-leader',_posAffectedLeaders.length);
        console.error(
            `🛑 validateDataIntegrity: limpieza de líderes OMITIDA — ${_posAffectedLeaders.length}/` +
            `${_posWithLeader.length} posición(es) perderían su líder con un catálogo de ${leaderIds.size}. ` +
            `Señal de catálogo incompleto, no de huérfanos reales.`
        );
    }

    // 1. Limpiar posiciones en empleados
    // 🔁 Fix del bucle de sanitización (test de campo 2026-07-06): TODA
    // corrección dentro de un empleado/puesto DEBE estampar updatedAt (la
    // misma regla del choke point de préstamos). Sin la estampa,
    // EntityUploadTracker filtra el registro ("nada cambió"), la corrección
    // nunca sube, la nube queda sucia, y el merge entrante (mergePositions es
    // UNIÓN, no LWW) resucita el huérfano → corregir → guardar → espejo →
    // el otro dispositivo valida → corrige → ... ping-pong infinito quemando
    // cuota. La estampa hace que la corrección gane el merge y converja.
    // Y la inversa importa igual: si NO hubo corrección, NO estampar —
    // estampar de más re-subiría a todos los empleados en cada validación.
    if (!positionsCatalogSuspicious) state.employees.forEach(emp => {
        let empFixed = false;
        if (emp.positions) {
            const validPositions = emp.positions.filter(pid => positionIds.has(pid));
            if (validPositions.length !== emp.positions.length) {
                for(const pid of emp.positions)if(!positionIds.has(pid))sample('employee-positions','remove',emp.id,pid,emp);
                trace.fix('employee-positions');
                emp.positions = validPositions;
                fixes++;
                empFixed = true;
            }
        }

        // 2. Limpiar positionSalaries con IDs que ya no existen
        if (emp.positionSalaries) {
            Object.keys(emp.positionSalaries).forEach(posId => {
                if (!positionIds.has(posId)) {
                    sample('employee-salary','remove',emp.id,posId,emp);
                    trace.fix('employee-salary');
                    delete emp.positionSalaries[posId];
                    fixes++;
                    empFixed = true;
                }
            });
        }

        if (empFixed) {
            const now = Date.now();
            emp.updatedAt = now;
            // El fix tocó positions/positionSalaries → estampar también la
            // frescura fina de puestos, para que el LWW de puestos en
            // EmployeeMerge reconozca la corrección como la más reciente y el
            // huérfano no resucite en el próximo merge.
            emp.positionsUpdatedAt = now;
        }
    });

    // 3. Limpiar líderes en posiciones. F1.4: con flag ON, un líder presente
    //    pero de OTRO proyecto efectivo también es huérfano — la referencia
    //    cross-proyecto no sobrevive (F0.4 §2: ausente ⇒ predeterminado).
    //    La guardia anti-masacre de arriba sigue protegiendo ambos caminos.
    const _entityScope = peekEntityScope();
    // Solo es "de otra obra" si ambas obras efectivas existen localmente. Una
    // obra inexistente (p. ej. la de un respaldo restaurado) es propiedad
    // pendiente: la decide el asistente de asignación, no esta limpieza.
    // Sin catálogo legible no se desvincula nada.
    let _knownProjectIds = null;
    if (_entityScope.enabled && !leadersCatalogSuspicious) {
        try {
            _knownProjectIds = new Set((await indexedDBService.getAll('projects') || [])
                .map(project => String(project?.id ?? '').trim()).filter(Boolean));
        } catch (_) {
            _knownProjectIds = null;
        }
    }
    const _hasKnownProject = item => Boolean(_knownProjectIds)
        && _knownProjectIds.has(String(effectiveProjectId(item, _entityScope) ?? '').trim());
    if (!leadersCatalogSuspicious) state.positions.forEach(pos => {
        if (!pos.leaderId) return;
        let orphan = !leaderIds.has(pos.leaderId);
        let crossProject = false;
        if (!orphan && _entityScope.enabled) {
            const leader = state.leaders.find(l => l.id === pos.leaderId);
            crossProject = Boolean(leader) && !sameEffectiveProject(leader, pos, _entityScope)
                && _hasKnownProject(leader) && _hasKnownProject(pos);
            orphan = crossProject || !leader;
        }
        if (orphan) {
            // R07 A2c-3 H8: un líder PRESENTE pero de otro proyecto efectivo no
            // es un huérfano a destruir — preservar la referencia para
            // reconciliación/diagnóstico explícito en lugar de nullearla en
            // silencio. El líder genuinamente ausente se sigue nulleando (sin
            // referencia pendiente), conservando el comportamiento legacy.
            const category=crossProject?'cross-project-leader':'position-leader';
            sample(category,crossProject?'preserve':'unlink',pos.id,pos.leaderId,pos);
            trace.fix(category);
            if (crossProject) pos.crossProjectLeaderId = pos.leaderId;
            pos.leaderId = null;
            pos.updatedAt = Date.now(); // misma regla — sin estampa no sube ni converge
            fixes++;
        }
    });

    // 4. Limpiar positionHours en asistencia.
    //    Un id viejo de un puesto ya fusionado por nombre («albanil»,
    //    «albañil-1769317018450») se pasa al puesto actual del mismo nombre en
    //    vez de borrarse: la fusión remapea la asistencia solo en el dispositivo
    //    que la hizo y un dispositivo nuevo recibía los ids viejos y perdía el
    //    puesto de cada día (miles de «correcciones»). Si aun así la limpieza
    //    tocaría una gran parte de la asistencia, el catálogo está incompleto y
    //    no se toca nada.
    // A name match is a recovery heuristic, not evidence of deletion.
    // Explicit ownership must agree even while the project feature is off:
    // restored datasets can already carry projectId. Never infer the owner
    // of a historical attendance from the currently selected/default work.
    const explicitOwner = item => typeof item?.projectId === 'string' && item.projectId.trim() ? item.projectId.trim() : null;
    const scopedCatalog = scopeForTrace.enabled || state.positions.some(pos => explicitOwner(pos));
    const positionsBySlug = new Map();
    for (const pos of state.positions) {
        const slug = slugify(pos?.name || '');
        if (!slug || !pos.id) continue;
        const candidates = positionsBySlug.get(slug) || [];
        candidates.push(pos);
        positionsBySlug.set(slug, candidates);
    }
    const resolveLegacyPosition = (pid, att) => {
        if (!pid || positionIds.has(pid)) return { target: pid, preserve: false };
        const owner = explicitOwner(att);
        const candidates = positionsBySlug.get(slugify(String(pid).replace(/-\d{10,}$/, '').replace(/-/g, ' '))) || [];
        if (scopedCatalog || owner) {
            // A recorded assignment is keyed by the historical position ID.
            // A name match alone cannot transfer its payer or salary terms.
            // Keep that ID so payroll can still use the captured snapshot.
            if (att?.positionAssignments?.[pid]?.schemaVersion === 1) return { target: null, preserve: true };
            // No owner, unknown candidate owner, ambiguous match, or absent
            // catalog entry: leave the original ID and hours intact for review.
            if (!owner || candidates.some(p => !explicitOwner(p))) return { target: null, preserve: true };
            const matches = candidates.filter(p => explicitOwner(p) === owner);
            return matches.length === 1
                ? { target: matches[0].id, preserve: false }
                : { target: null, preserve: true };
        }
        // Legacy single-work mode: keep the established unique-name repair
        // and existing absent-reference behavior, but never guess duplicates.
        return candidates.length === 1
            ? { target: candidates[0].id, preserve: false }
            : { target: null, preserve: candidates.length > 1 };
    };
    const attendanceWithPositions = Object.values(state.attendance || {}).filter(att => att?.positionHours?.length || att?.selectedPosition);
    const attendanceLosing = attendanceWithPositions.filter(att =>
        (att.positionHours || []).some(ph => !resolveLegacyPosition(ph.positionId, att).target)
        || (att.selectedPosition && !resolveLegacyPosition(att.selectedPosition, att).target && !(att.selectedPosition.length > 10 && !isNaN(att.selectedPosition))));
    const attendanceCatalogSuspicious = attendanceLosing.length >= 5 && attendanceLosing.length * 4 >= attendanceWithPositions.length;
    if (attendanceCatalogSuspicious) {
        trace.guard('guard-attendance',attendanceLosing.length);
        console.error(`🛑 validateDataIntegrity: limpieza de puestos en asistencia OMITIDA — ${attendanceLosing.length}/${attendanceWithPositions.length} registro(s) tienen referencias sin equivalencia segura. Posible catálogo incompleto.`);
    }
    if (!positionsCatalogSuspicious && !attendanceCatalogSuspicious) Object.entries(state.attendance).forEach(([recordKey,att]) => {
        let deferred = false;
        if (att.positionHours) {
            let remapped = false;
            const preserved = new Set();
            const mapped = att.positionHours.map(ph => {
                const {target,preserve} = resolveLegacyPosition(ph.positionId, att);
                if (preserve) { preserved.add(ph); deferred = true; return ph; }
                if (target && target !== ph.positionId) { sample('attendance-hours','remap',recordKey,ph.positionId,att,att.date); remapped = true; return { ...ph, positionId: target }; }
                if(!positionIds.has(ph.positionId))sample('attendance-hours','remove',recordKey,ph.positionId,att,att.date);
                return ph;
            });
            const validPh = mapped.filter(ph => positionIds.has(ph.positionId) || preserved.has(ph));
            if (remapped || validPh.length !== att.positionHours.length) {
                trace.fix('attendance-hours');
                att.positionHours = validPh;
                fixes++;
            }
        }
        if (att.selectedPosition && !positionIds.has(att.selectedPosition)) {
            const legacyId = att.selectedPosition;
            const {target,preserve} = resolveLegacyPosition(legacyId, att);
            if (preserve) deferred = true;
            if (target) {
                sample('attendance-selected','remap',recordKey,legacyId,att,att.date);
                trace.fix('attendance-selected');
                att.selectedPosition = target;
                fixes++;
            } else if (!preserve && !(legacyId.length > 10 && !isNaN(legacyId))) {
                // Preserve long numeric legacy IDs for the other sanitization
                // path, and retain uncertain scoped references for review.
                sample('attendance-selected','remove',recordKey,legacyId,att,att.date);
                trace.fix('attendance-selected');
                att.selectedPosition = null;
                fixes++;
            }
        }
        if (deferred) trace.guard('guard-uncertain-position',1);
    });

    // 5. Compactar tombstones de asistencia vencidos (Fase 1, U2d). Solo borra
    //    la copia LOCAL — el field en la nube no se toca acá (fuera de
    //    alcance de esta fase; para entonces ya se propagó a todos los
    //    dispositivos que estuvieran conectados dentro de la ventana).
    // Judgment Day Fase 1 R1: NO compactar un tombstone cuya subida diaria
    // sigue pendiente/muerta en el outbox — borrarlo ahí destruiría la única
    // evidencia local del borrado antes de que llegara a propagarse a la nube.
    // #409: pause the destructive local compaction, not its safety guards.
    // Keep all tombstones and avoid the outbox scan/compaction save cycle.
    if (ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED) {
        const now = Date.now();
        const unconfirmedDateKeys = await MainSyncStore.getUnconfirmedDailyDateKeys();
        let compactedTombstones = 0;
        stateManager.batchSetState(() => {
            Object.entries(state.attendance).forEach(([key, att]) => {
                if (att.deletedAt != null && (now - att.deletedAt) > TOMBSTONE_RETENTION_MS) {
                    if (Number.isFinite(att.noteUpdatedAt) || Number.isFinite(att.noteCard?.updatedAt)) return; // La nota tiene su propio ciclo de vida.
                    if (unconfirmedDateKeys.has(att.date)) return; // subida sin confirmar — no compactar todavía
                    delete state.attendance[key];
                    compactedTombstones++;
                }
            });
            if (compactedTombstones > 0) {
                buildAttendanceIndex(); // el índice no debe referenciar claves ya compactadas
            }
        });
        if (compactedTombstones > 0) {
            fixes += compactedTombstones;
            trace.fix('tombstone',compactedTombstones);
        }
    }

    if (fixes > 0) {
        recordIntegrityTracking(fixes, observationContext);
        console.log(`🛡️ PersistenceService: ${fixes} referencia(s) huérfana(s) corregida(s)`);
    }
    // Signing is outside the business critical path; no network or extra await.
    void trace.finish(fixes).then(round=>firestoreTracker.recordIntegrityRound(round)).catch(()=>{});
    return fixes;
}

/**
 * 🔄 REGENERACIÓN DE IDs PARA CLONADO
 * Genera nuevos UUIDs para todos los datos locales para poder 
 * subirlos a una cuenta nueva de Firebase/Supabase sin conflictos.
 */
export async function prepareDataForNewAccount() {
    console.log('🔄 Iniciando regeneración de IDs para nueva cuenta...');
    
    try {
        await indexedDBService.clear('leaders');
        await indexedDBService.clear('positions');
        await indexedDBService.clear('employees');
        await indexedDBService.clear('attendance');
        console.log('Sweep: Almacenes de IndexedDB limpiados');
    } catch (clearError) {
        console.warn('⚠️ Error limpiando stores:', clearError);
    }

    const idMap = new Map();
    const now = Date.now();

    // 1. Líderes
    state.leaders.forEach(l => {
        const oldId = l.id;
        l.id = generateUUID();
        l.updatedAt = now;
        idMap.set(oldId, l.id);
    });

    // 2. Posiciones
    state.positions.forEach(p => {
        const oldId = p.id;
        p.id = generateUUID();
        p.updatedAt = now;
        if (p.leaderId && idMap.has(p.leaderId)) {
            p.leaderId = idMap.get(p.leaderId);
        }
        idMap.set(oldId, p.id);
    });

    // 3. Empleados
    state.employees.forEach(e => {
        const oldId = e.id;
        e.id = generateUUID();
        e.updatedAt = now;
        if (e.positions) {
            e.positions = e.positions.map(pid => idMap.has(pid) ? idMap.get(pid) : pid);
        }
        idMap.set(oldId, e.id);
    });

    // 4. Asistencia
    const newAttendance = {};
    Object.entries(state.attendance).forEach(([oldKey, att]) => {
        const oldEmpId = att.employeeId || oldKey.split('-')[0];
        const newEmpId = idMap.get(oldEmpId) || oldEmpId;
        const newKey = `${newEmpId}-${att.date}`;
        
        att.id = generateUUID();
        att.employeeId = newEmpId;
        att.updatedAt = now;
        if (att.selectedPosition && idMap.has(att.selectedPosition)) {
            att.selectedPosition = idMap.get(att.selectedPosition);
        }
        if (att.positionHours) {
            att.positionHours.forEach(ph => {
                if (idMap.has(ph.positionId)) ph.positionId = idMap.get(ph.positionId);
            });
        }
        newAttendance[newKey] = att;
    });
    state.attendance = newAttendance;
    // Full key rewrite (every empId/date key changed) → total index rebuild +
    // wholesale stats clear: the old empIds' monthly stats are now meaningless.
    invalidateAllStats();
    buildAttendanceIndex();

    // 5. 🧾 Caja chica (L7): la cuenta clonada no debe conservar los ids de la
    // cuenta anterior. Regeneramos ids (con referencias cruzadas remapeadas),
    // re-encadenamos los comprobantes locales al id nuevo, limpiamos la outbox
    // vieja (sus entradas referencian ids/cuenta anteriores) y re-encolamos
    // todo vía PettyCashStore.save — así la outbox lo sube al entrar a la
    // cuenta nueva. Best-effort: un fallo aquí no aborta el clonado de nómina.
    try {
        const localPC = await PettyCashStore.loadLocal();
        const hasPC = localPC.projects.length || localPC.periods.length || localPC.movements.length;
        if (hasPC) {
            const regen = regeneratePettyCashIds(localPC, generateUUID);

            // Re-encadenar comprobantes (fotos locales) al id nuevo del movimiento.
            for (const mov of localPC.movements) {
                const newId = regen.idMap.get(mov?.id);
                if (!newId || !mov?.receiptStatus) continue;
                try {
                    const rec = await indexedDBService.getReceipt(mov.id);
                    if (rec?.dataUrl) {
                        await indexedDBService.saveReceipt(newId, rec.dataUrl, rec.status || 'pending');
                        await indexedDBService.deleteReceipt(mov.id);
                    }
                } catch { /* best-effort: el comprobante queda huérfano, no bloquea */ }
            }

            await indexedDBService.clear('pettyCashProjects');
            await indexedDBService.clear('pettyCashPeriods');
            await indexedDBService.clear('pettyCashMovements');
            await indexedDBService.clear('pettyCashOutbox');

            for (const p of regen.projects) await PettyCashStore.save('projects', p);
            for (const p of regen.periods) await PettyCashStore.save('periods', p);
            for (const m of regen.movements) await PettyCashStore.save('movements', m);

            // Reflejar en el estado en memoria si la pestaña ya está cargada.
            if (state.pettyCash && typeof state.pettyCash === 'object') {
                state.pettyCash.projects = regen.projects;
                state.pettyCash.periods = regen.periods;
                state.pettyCash.movements = regen.movements;
            }
            console.log(`🧾 Caja chica preparada para cuenta nueva: ${regen.projects.length} proyecto(s), ${regen.movements.length} movimiento(s) con ids nuevos re-encolados`);
        }
    } catch (e) {
        console.warn('⚠️ No se pudo preparar la caja chica para la cuenta nueva:', e);
    }

    await saveApplicationData();
    console.log('✅ IDs regenerados exitosamente');
    return true;
}

/**
 * 💾 SISTEMA DE AUTO-BACKUP (sessionStorage)
 */
function sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision){
    return wipeRevision!==undefined&&cloudDownloadRevision!==undefined&&
        !isLocalWipeGenerationStale()&&!isCloudDownloadStale()&&
        currentLocalWipeRevision()===wipeRevision&&currentStableCloudDownloadRevision()===cloudDownloadRevision;
}
export function createAutoBackup() {
    if(isLocalWipeGenerationStale()||isCloudDownloadStale())return false;
    const wipeRevision=currentLocalWipeRevision(),cloudDownloadRevision=currentStableCloudDownloadRevision();
    if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
    try {
        // 🔒 Redactar campos financieros/PII: el auto-backup es una red de
        // emergencia que puede quedar legible en sessionStorage en un equipo
        // compartido. Guardamos sólo la forma de la UI; salarios/préstamos/
        // adelantos/teléfonos se rehidratan desde IndexedDB / la nube.
        const backupData = {
            version: '1.0.0',
            timestamp: new Date().toISOString(),
            localWipeRevision:wipeRevision,cloudDownloadRevision,
            data: redactSensitiveBackup({
                employees: state.employees,
                positions: state.positions,
                leaders: state.leaders,
                attendance: state.attendance,
                settings: state.settings
            })
        };
        const serialized=JSON.stringify(backupData);
        if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
        sessionStorage.setItem('attendance-backup', serialized);
        if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
    } catch (error) {
        // L8: con estados grandes el backup completo puede exceder la cuota de
        // sessionStorage (~5 MB). Antes el catch genérico lo tragaba EN SILENCIO
        // y la sesión quedaba sin red de seguridad. Ahora: ante error de cuota
        // reintentamos un respaldo REDUCIDO (sin asistencia, que es lo más
        // pesado y lo más recuperable desde la nube) y avisamos por consola.
        const isQuota = error?.name === 'QuotaExceededError' || error?.code === 22;
        if (isQuota) {
            try {
                const reduced = {
                    version: '1.0.0',
                    timestamp: new Date().toISOString(),
                    reduced: true,
                    localWipeRevision:wipeRevision,cloudDownloadRevision,
                    data: redactSensitiveBackup({
                        employees: state.employees,
                        positions: state.positions,
                        leaders: state.leaders,
                        settings: state.settings
                    })
                };
                const serialized=JSON.stringify(reduced);
                if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
                sessionStorage.setItem('attendance-backup', serialized);
                if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
                console.warn('⚠️ Auto-backup: cuota de sessionStorage excedida — se guardó un respaldo REDUCIDO (sin asistencia).');
                return;
            } catch (_) { /* ni el reducido cupo: cae al reporte de abajo */ }
        }
        console.error('❌ Error en auto-backup:', error);
    }
}

export function restoreAutoBackup() {
    if(isLocalWipeGenerationStale()||isCloudDownloadStale())return false;
    try {
        const backup = sessionStorage.getItem('attendance-backup');
        if (backup) {
            const parsed = JSON.parse(backup);
            const wipeRevision=currentLocalWipeRevision(),cloudDownloadRevision=currentStableCloudDownloadRevision();
            // If either protection is unverifiable, preserve the stored
            // emergency copy and do not apply it to the newly loaded state.
            if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
            // sessionStorage is per-tab and survives reload. A completed
            // device reset must not adopt another tab's older emergency copy.
            if((parsed.localWipeRevision??null)!==wipeRevision){
                sessionStorage.removeItem('attendance-backup');
                return false;
            }
            // Older copies without a download tag are admissible only when
            // the verified current generation still has no cloud download.
            // Keep a mismatched cloud copy quarantined in sessionStorage;
            // never silently adopt it into a different dataset.
            if((parsed.cloudDownloadRevision??null)!==cloudDownloadRevision)return false;
            if (parsed.data && state.employees.length === 0) {
                // JD#2: reinflar por constructor ANTES del Object.assign. El
                // auto-backup viene REDACTADO (sin loans/advances/positionSalaries/
                // salaryConfig...), así que un Object.assign crudo dejaría esos
                // campos en `undefined` y un loans.reduce()/advances.forEach()
                // posterior petaría justo en el escenario de emergencia. Los
                // constructores restituyen los defaults ([]/{}); los datos sensibles
                // se rehidratan luego desde la nube. Inflamos sobre parsed.data para
                // no introducir escrituras directas a `state` (1 sola asignación vía
                // Object.assign, igual que antes).
                const d = parsed.data;
                if (Array.isArray(d.employees)) {
                    d.employees = d.employees.map(e => e instanceof Employee ? e : new Employee(e));
                }
                if (Array.isArray(d.positions)) {
                    d.positions = d.positions.map(p => p instanceof Position ? p : new Position(p));
                }
                if (Array.isArray(d.leaders)) {
                    d.leaders = d.leaders.map(l => l instanceof Leader ? l : new Leader(l));
                }
                const previous=Object.fromEntries(Object.keys(d).map(key=>[key,state[key]]));
                if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision))return false;
                Object.assign(state, d);
                // Bulk replace → explicit coherence (this site had NONE before, and
                // Object.assign bypasses the proxy): total index rebuild + stats clear.
                invalidateAllStats();
                buildAttendanceIndex();
                if(!sessionBackupGenerationCurrent(wipeRevision,cloudDownloadRevision)){
                    // The guard changed during the synchronous application.
                    // Keep the prior in-memory references and never report
                    // success for the old generation.
                    stateManager.batchSetState(raw=>{Object.assign(raw,previous);});
                    invalidateAllStats();
                    buildAttendanceIndex();
                    return false;
                }
                NotificationSystem.success('✅ Sesión anterior restaurada');
                return true;
            }
        }
    } catch (error) {
        console.error('❌ Error restaurando backup:', error);
    }
    return false;
}

/**
 * 🧪 PRUEBA DE RESOLUCIÓN DE CONFLICTOS
 * Simula la restauración de un backup "sucio" con duplicados intencionales.
 */
export async function testConflictedRestore() {
    console.log('🧪 Iniciando prueba de restauración con CONFLICTOS...');
    
    try {
        // 1. Generar semilla con conflictos
        const conflictedSeed = getDemoSeed({ includeConflicts: true });
        console.log('📦 Backup de prueba generado (con duplicados intencionales)');
        
        // 2. Intentar restaurar usando IndexedDB
        // clearFirst: true simula una restauración limpia desde un archivo externo
        const stats = await indexedDBService.saveState(conflictedSeed.data, { clearFirst: true });
        
        // 3. Ejecutar saneamiento de puestos (donde unificamos por slug)
        const currentData = await indexedDBService.loadFullState();
        sanitizePositions(currentData);
        await indexedDBService.saveState(currentData);
        
        // 4. Recargar estado UI
        await loadApplicationData();
        
        NotificationSystem.success(`✅ Prueba completada: ${stats.deduplicated} conflictos resueltos`);
        console.log('✅ Resultado de la prueba:', stats);
        return stats;
    } catch (error) {
        console.error('❌ Error en prueba de conflictos:', error);
        NotificationSystem.error('Error en prueba de conflictos');
    }
}

// Puestos fusionados por nombre cuyo registro local aún existe en IndexedDB.
// El guardado normal solo escribe (no borra), así que sin esta purga el
// duplicado volvía en cada arranque y se fusionaba y encolaba otra vez.
const _mergedPositionIdsPendingLocalDelete = new Set();

/**
 * Borra de IndexedDB los puestos ya fusionados. Solo después de guardar el
 * remapeo, y solo si nada en memoria los sigue usando.
 * @returns {Promise<number>} cuántos se borraron
 */
export async function purgeMergedPositionsFromLocalStore() {
    if (_mergedPositionIdsPendingLocalDelete.size === 0) return 0;
    const inUse = new Set((state.positions || []).map(pos => String(pos?.id)));
    for (const emp of state.employees || []) {
        for (const id of emp?.positions || []) inUse.add(String(id));
        for (const id of Object.keys(emp?.positionSalaries || {})) inUse.add(String(id));
    }
    let removed = 0;
    for (const id of [..._mergedPositionIdsPendingLocalDelete]) {
        if (inUse.has(id)) continue;
        try {
            await indexedDBService.delete('positions', id);
            _mergedPositionIdsPendingLocalDelete.delete(id);
            removed++;
        } catch (error) {
            console.warn(`⚠️ No se pudo borrar el puesto fusionado ${id} del dispositivo:`, error?.message || error);
        }
    }
    if (removed) debug.log(`🧹 ${removed} puesto(s) duplicado(s) ya fusionado(s) borrado(s) del dispositivo.`);
    return removed;
}

/**
 * 🧹 sanitizePositions() - Unifica puestos duplicados y migra IDs a Slugs
 * Este proceso es vital para evitar errores de cálculo de nómina.
 */
export function sanitizePositions(state) {
    if (!state.positions || state.positions.length === 0) return false;

    debug.log('🧹 Iniciando sanitización de posiciones...');
    // ⚡ Opción A (IDs estables): los puestos tienen un id INMUTABLE que NO
    // se deriva del nombre. sanitize ya NO convierte ids a slug (eso hacía
    // que renombrar cambiara el id → documento nuevo + huérfano en la nube
    // per-doc). Aquí solo: (1) deduplicamos puestos con el MISMO nombre,
    // conservando el id del primero (master) y migrando referencias, y
    // (2) asignamos un id a puestos que no tengan ninguno.
    const idMap = new Map();          // ID_viejo (duplicado) -> ID_master estable
    const uniquePositions = [];
    const masterIdByKey = new Map();  // clave de dedup -> ID_master estable
    let hasChanges = false;
    // F1.4: con flag ON la identidad de dedup es `proyectoEfectivo::slug`
    // — homónimos en proyectos distintos conviven (mismo patrón que
    // analyzeConflicts). Flag OFF: slug crudo → paridad legacy exacta.
    const _dedupScope = peekEntityScope();

    state.positions.forEach(pos => {
        const slug = slugify(pos.name);
        if (!slug) return;

        // Garantizar un id estable: si falta, asignar UUID (una sola vez).
        if (!pos.id) {
            pos.id = generateUUID();
            hasChanges = true;
        }

        const dedupKey = _dedupScope.enabled
            ? `${effectiveProjectId(pos, _dedupScope)}::${slug}`
            : slug;
        if (!masterIdByKey.has(dedupKey)) {
            // Primer puesto con este nombre (en su proyecto efectivo) → master.
            masterIdByKey.set(dedupKey, pos.id);
            idMap.set(pos.id, pos.id); // identidad (no migra)
            uniquePositions.push(pos);
        } else {
            // Duplicado por NOMBRE → fusionar al master, conservando el id
            // estable del master. El doc del duplicado queda obsoleto → encolar
            // su borrado de la subcolección remota (positions/{id}).
            const masterId = masterIdByKey.get(dedupKey);
            idMap.set(pos.id, masterId);
            if (pos.id && pos.id !== masterId) {
                enqueueCloudPositionDelete(pos.id);
                _mergedPositionIdsPendingLocalDelete.add(String(pos.id));
            }
            hasChanges = true;
            console.log(`🔗 Fusionando duplicado por nombre: ${pos.name} (${pos.id} -> ${masterId})`);
        }
    });

    if (!hasChanges) {
        debug.log('✨ No se encontraron duplicados ni IDs desactualizados.');
        return false;
    }

    // 1. Actualizar la lista oficial de puestos
    state.positions = uniquePositions;

    // 2. Actualizar empleados (sus arreglos de positions)
    if (state.employees) {
        state.employees.forEach(emp => {
            let empRemapped = false;
            if (Array.isArray(emp.positions)) {
                const mapped = emp.positions.map(pid => idMap.get(pid) || pid);
                const unique = [...new Set(mapped)];
                if (JSON.stringify(emp.positions) !== JSON.stringify(unique)) {
                    emp.positions = unique;
                    hasChanges = true;
                    empRemapped = true;
                }
            }
            // También actualizar positionSalaries si existen (solo si algo se
            // remapeó de verdad — reasignar sin cambios no debe estampar).
            if (emp.positionSalaries) {
                const newSalaries = {};
                let salariesRemapped = false;
                Object.entries(emp.positionSalaries).forEach(([pid, val]) => {
                    const newId = idMap.get(pid) || pid;
                    if (newId !== pid) salariesRemapped = true;
                    newSalaries[newId] = val;
                });
                if (salariesRemapped) {
                    emp.positionSalaries = newSalaries;
                    hasChanges = true;
                    empRemapped = true;
                }
            }

            // Especial: Sueldo por posición en el sistema viejo. idMap tiene
            // entradas IDENTIDAD para cada master, así que solo se marca
            // remapeado si el id REALMENTE cambia (si no, estampar de más
            // dispara un positionsUpdatedAt espurio que pisa el LWW real).
            if (emp.positionId) {
                const newPositionId = idMap.get(emp.positionId);
                if (newPositionId !== undefined && newPositionId !== emp.positionId) {
                    emp.positionId = newPositionId;
                    empRemapped = true;
                }
            }

            // 🕐 Misma disciplina de choke-point que validateDataIntegrity: la
            // corrección DEBE estampar updatedAt (sin él, EntityUploadTracker la
            // filtra y nunca sube) Y positionsUpdatedAt (sin él, pierde el LWW
            // fino de puestos contra un sello stale del otro dispositivo). Solo
            // en los empleados realmente tocados — estampar de más re-sube todo.
            if (empRemapped) {
                const now = Date.now();
                emp.updatedAt = now;
                emp.positionsUpdatedAt = now;
            }
        });
    }

    // 3. Actualizar registros de asistencia (Attendance)
    if (state.attendance) {
        Object.values(state.attendance).forEach(att => {
            if (att.positionHours) {
                att.positionHours.forEach(ph => {
                    if (idMap.has(ph.positionId)) {
                        ph.positionId = idMap.get(ph.positionId);
                    }
                });
            }
            if (att.selectedPosition && idMap.has(att.selectedPosition)) {
                att.selectedPosition = idMap.get(att.selectedPosition);
            }
            // En algunos casos el record individual tiene positionId
            if (att.records) {
                Object.values(att.records).forEach(rec => {
                    if (rec.positionId && idMap.has(rec.positionId)) {
                        rec.positionId = idMap.get(rec.positionId);
                    }
                });
            }
        });
    }

    console.log('✅ Sanitización completada.');
    return true;
}

// 🛟 Flush del guardado pendiente cuando la pestaña se oculta o se cierra.
// Sin esto, un guardado en debounce (300 ms) muere silenciosamente si el usuario
// cierra rápido la pestaña, manda la PWA a segundo plano o navega. `pagehide` es
// más fiable que `beforeunload` en móvil y PWAs; `visibilitychange` cubre el caso
// de cambio a otra app sin cerrar.
if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => { flushPendingSave(); });
    // visibilitychange se dispara en `document` por spec — escucharlo ahí
    // (en window solo llega por burbujeo, y no es fiable en todos los entornos).
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') flushPendingSave();
        });
    }
}

// Inicializar alias globales (Legacy compatibility)
globalThis.saveApplicationData = saveApplicationData;
globalThis.loadApplicationData = loadApplicationData;
globalThis.validateDataIntegrity = validateDataIntegrity;
globalThis.prepareDataForNewAccount = prepareDataForNewAccount;
globalThis.createAutoBackup = createAutoBackup;
globalThis.restoreAutoBackup = restoreAutoBackup;
globalThis.sanitizePositions = sanitizePositions; // NUEVO
globalThis.saveToLocalStorage = saveApplicationData;
globalThis.loadFromLocalStorage = loadApplicationData;
globalThis.loadDemoDataIntoDB = loadDemoDataIntoDB;
globalThis.testConflictedRestore = testConflictedRestore;

/**
 * 🔍 analyzeConflicts() - Detecta empleados duplicados por número de ficha.
 *
 * Si se pasa opts.cloudEmployees (lista de docs de users/{uid}/employees/),
 * los une con state.employees antes de agrupar, y marca cada miembro con
 * _source: 'local' | 'cloud' | 'both' para que la UI sepa de dónde viene
 * y la lógica de merge sepa si tiene que borrar el doc de la nube.
 *
 * Si un mismo id aparece en ambos lados, gana el de updatedAt mayor.
 *
 * @param {{cloudEmployees?: Array}} [opts]
 * @returns {Array} Lista de grupos de conflictos
 */
export function analyzeConflicts(opts = {}) {
    const localEmps = Array.isArray(state.employees) ? state.employees : [];
    const cloudEmps = Array.isArray(opts.cloudEmployees) ? opts.cloudEmployees : [];

    if (localEmps.length === 0 && cloudEmps.length === 0) return [];

    // 1. Unir local + cloud, deduplicar por id. Si un id está en ambos,
    //    gana el de mayor updatedAt y se marca _source: 'both'.
    const byId = new Map();
    localEmps.forEach(emp => {
        if (!emp || !emp.id || !emp.number) return;
        byId.set(String(emp.id), { ...emp, _source: 'local' });
    });
    cloudEmps.forEach(emp => {
        if (!emp || !emp.id || !emp.number) return;
        const key = String(emp.id);
        const existing = byId.get(key);
        if (!existing) {
            byId.set(key, { ...emp, _source: 'cloud' });
            return;
        }
        // Colisión por id: gana el de mayor updatedAt. _source pasa a 'both'.
        const existingTs = typeof existing.updatedAt === 'number' ? existing.updatedAt : 0;
        const incomingTs = typeof emp.updatedAt === 'number' ? emp.updatedAt : 0;
        const winner = incomingTs > existingTs ? emp : existing;
        byId.set(key, { ...winner, _source: 'both' });
    });

    // 2. Agrupar por número (igual que antes, pero sobre el set unido).
    //    F1.4: con flag ON la colisión sólo cuenta dentro del mismo proyecto
    //    efectivo — Proyecto A #12 y Proyecto B #12 conviven sin conflicto.
    //    Flag OFF: clave idéntica a antes (paridad legacy exacta).
    const _conflictScope = peekEntityScope();
    const groups = new Map();
    byId.forEach((emp) => {
        const numberKey = employeeNumberIdentityKey(emp.number) || `s:${String(emp.number).trim()}`;
        const key = _conflictScope.enabled
            ? `${effectiveProjectId(emp, _conflictScope)}::${numberKey}`
            : numberKey;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(emp);
    });

    const conflicts = [];
    groups.forEach((members, number) => {
        if (members.length > 1) {
            const conflictGroup = members.map(emp => {
                // Calcular metadatos para ayudar en la decisión
                const idPrefix = `${emp.id}-`;
                const attendanceKeys = Object.keys(state.attendance || {}).filter(k => k.startsWith(idPrefix));
                
                let lastDate = 'Nunca';
                if (attendanceKeys.length > 0) {
                    const sortedDates = attendanceKeys.map(k => k.substring(idPrefix.length)).sort();
                    lastDate = sortedDates[sortedDates.length - 1];
                }

                // Calcular completitud del perfil (0-100)
                const fields = ['phone', 'email', 'salary', 'dailyRate', 'entryDate'];
                const filled = fields.filter(f => emp[f] && emp[f] !== '').length;
                const completeness = Math.round((filled / fields.length) * 100);

                return {
                    ...emp,
                    attendanceCount: attendanceKeys.length,
                    lastAttendance: lastDate,
                    completeness: completeness
                };
            });
            // Keep the original display formatting from the first member
            // while grouping by canonical numeric identity (001 == 01 == 1).
            conflicts.push({ number: members[0]?.number ?? number, members: conflictGroup });
        }
    });

    return conflicts;
}

/**
 * 🤝 mergeEmployees() - Fusiona un registro duplicado en un registro maestro
 * ⚠️ NO guarda automáticamente. El caller debe llamar saveApplicationData() al terminar.
 */
/**
 * 🔁 Intercambia el número de ficha de dos empleados. Usado por la
 * resolución inline de conflicto de número (editar Pedro y darle el número
 * de Juan → "Intercambiar"). Marca ambos como modificados para que se
 * propaguen a la nube.
 * @returns {boolean} true si el intercambio se realizó.
 */
export function swapEmployeeNumbers(idA, idB) {
    if (idA === idB) return false;
    const a = state.employees.find(e => e.id === idA);
    const b = state.employees.find(e => e.id === idB);
    if (!a || !b) return false;
    const tmp = a.number;
    a.number = b.number;
    b.number = tmp;
    const ts = Date.now();
    a.updatedAt = ts; b.updatedAt = ts;
    a._isDirty = true; b._isDirty = true;
    stageSaAudit('employees', a); stageSaAudit('employees', b);
    return true;
}

export function mergeEmployees(masterId, duplicateId) {
    const master = state.employees.find(e => e.id === masterId);
    const duplicate = state.employees.find(e => e.id === duplicateId);

    // Protección contra auto-fusión y existencias
    if (!master || !duplicate || masterId === duplicateId) {
        console.warn(`⚠️ Fusión abortada: ${!master ? 'Maestro no existe' : !duplicate ? 'Duplicado no existe' : 'Son el mismo ID'}`);
        return false;
    }

    console.log(`🤝 Fusionando: ${duplicate.name} -> ${master.name}`);

    // 1. Remapear Asistencia
    // Judgment Day Fase 1 R3: el remapeo multi-clave va en UN batch — todas
    // las escrituras a la raíz de state.attendance quedan gestionadas (un solo
    // repintado; la coherencia explícita corre después del loop, como siempre).
    // batchSetState es reentrante (guarda/restaura _silent), así que los tests
    // que envuelven mergeEmployees en un batch externo no se ven afectados.
    const idPrefix = `${duplicateId}-`;
    const touchedDateKeys = new Set(); // Judgment Day Fase 1 R1: para reencolar la subida granular
    stateManager.batchSetState(() => {
        Object.keys(state.attendance || {}).forEach(oldKey => {
            if (oldKey.startsWith(idPrefix)) {
                const datePart = oldKey.substring(idPrefix.length);
                touchedDateKeys.add(datePart);
                const newKey = `${masterId}-${datePart}`;
                const oldRecord = state.attendance[oldKey];
                const existingRecord = state.attendance[newKey];
                // Fase 1 U2b: foto ANTES de la mutación in-place de abajo — si tombstoneáramos oldKey
                // con el objeto ya mutado, el tombstone heredaría employeeId=masterId (la clave vieja
                // quedaría con datos del master). El tombstone debe reflejar el registro tal como
                // estaba bajo oldKey.
                const oldRecordSnapshot = { ...oldRecord };

                if (!existingRecord) {
                    // Simplemente mover
                    oldRecord.employeeId = masterId;
                    oldRecord.key = newKey;
                    state.attendance[newKey] = stampAttendanceWrite(oldRecord);
                } else {
                    // Fusionar inteligentemente
                    existingRecord.present = existingRecord.present || oldRecord.present;
                    existingRecord.hoursWorked = Math.max(existingRecord.hoursWorked || 0, oldRecord.hoursWorked || 0);
                    if (oldRecord.note && (!existingRecord.note || !existingRecord.note.includes(oldRecord.note))) {
                        existingRecord.note = existingRecord.note ? `${existingRecord.note} | ${oldRecord.note}` : oldRecord.note;
                    }
                    // Fusionar horas por posición si existen
                    if (oldRecord.positionHours) {
                        existingRecord.positionHours = existingRecord.positionHours || [];
                        oldRecord.positionHours.forEach(oph => {
                            const existingPh = existingRecord.positionHours.find(eph => eph.positionId === oph.positionId);
                            if (existingPh) {
                                existingPh.hours = Math.max(existingPh.hours, oph.hours);
                            } else {
                                existingRecord.positionHours.push(oph);
                            }
                        });
                    }
                    // Judgment Day Fase 1 R1: el merge recién cambió el contenido de
                    // existingRecord — debe pasar por el choke point para frescura (LWW) y
                    // para que revivir (present:true) limpie un deletedAt viejo si el
                    // master estaba tombstoneado (si no, queda present:true + deletedAt
                    // seteado — contradictorio: nómina lo paga, todo el resto lo ghostea).
                    state.attendance[newKey] = stampAttendanceWrite(existingRecord);
                }
                state.attendance[oldKey] = tombstoneAttendanceWrite(oldRecordSnapshot);
            }
        });
    });

    // Key remap spanning multiple dates (assign + delete) touched master's
    // hoursWorked/positionHours → explicit coherence after the loop: total index
    // rebuild + invalidate BOTH employees' monthly stats (master changed, duplicate gone).
    buildAttendanceIndex();
    invalidateEmployeeStats(masterId);
    invalidateEmployeeStats(duplicateId);

    // Judgment Day Fase 1 R3 (endurecimiento): los pasos 2-7 van en un try
    // cuyo finally reencola las fechas tocadas. Tras reubicar el reencolado al
    // final (R2-1), una excepción en cualquiera de estos pasos abortaba la
    // función ANTES del forEach — y la asistencia ya remapeada/tombstoneada en
    // el paso 1 quedaba solo-local para siempre (el borrado nunca llegaba a la
    // nube). La excepción se sigue propagando (el caller debe enterarse); solo
    // se garantiza que la subida granular no se pierda. Si el finally corre por
    // una excepción, el mirror que dispara _executeSave refleja el estado a
    // medio fusionar — correcto: ES el estado local real en ese momento.
    try {
        // 2. Fusionar arreglos "log" del empleado usando unionById:
        //    - Loans, advances, bonuses, deductions → unión por id (en colisión
        //      gana el de mayor updatedAt). Items sin id reciben uno sintético
        //      y se preservan (defensa en profundidad sobre el fix de unionById).
        //    - Antes solo se concatenaban advances/bonuses/deductions y se
        //      perdían los loans del duplicate. El caso real del usuario:
        //      master(5 asist, 0 préstamos, [a,b]) absorbiendo
        //      duplicate(0 asist, 3 préstamos, [a,c]) ahora termina como
        //      (5 asist, 3 préstamos, [a,b,c]).
        master.loans      = unionById(master.loans,      duplicate.loans);
        master.advances   = unionById(master.advances,   duplicate.advances);
        master.bonuses    = unionById(master.bonuses,    duplicate.bonuses);
        master.deductions = unionById(master.deductions, duplicate.deductions);

        // 3. Posiciones (lista de strings) → unión deduplicada
        {
            const set = new Set();
            (Array.isArray(master.positions) ? master.positions : []).forEach(p => { if (p) set.add(p); });
            (Array.isArray(duplicate.positions) ? duplicate.positions : []).forEach(p => { if (p) set.add(p); });
            master.positions = [...set];
        }

        // 4. positionSalaries (mapa por positionId) → unión por clave.
        //    Master gana en colisión (el usuario lo eligió como verdad);
        //    las claves que solo existen en el duplicate se traen al master.
        if (duplicate.positionSalaries && typeof duplicate.positionSalaries === 'object') {
            const ms = (master.positionSalaries && typeof master.positionSalaries === 'object')
                ? master.positionSalaries : {};
            const merged = { ...duplicate.positionSalaries, ...ms };
            master.positionSalaries = merged;
        }

        if (duplicate.positionAssignments) master.positionAssignments = {
            ...duplicate.positionAssignments, ...(master.positionAssignments || {})
        };

        // 5. Completar campos del maestro si están vacíos
        ['phone', 'email', 'entryDate', 'salary', 'dailyRate'].forEach(field => {
            if (!master[field] && duplicate[field]) master[field] = duplicate[field];
        });

        // 6. Refrescar updatedAt para que el siguiente saveMany propague el
        //    estado fusionado al doc remoto del master. También
        //    positionsUpdatedAt: la unión de puestos del paso 3-4 debe ganar el
        //    LWW fino de puestos (sin el sello, un positionsUpdatedAt stale del
        //    otro dispositivo la pisaría en el próximo merge).
        const _mergeNow = Date.now();
        master.updatedAt = _mergeNow;
        master.positionsUpdatedAt = _mergeNow;
        master._isDirty = true;

        // 7. Eliminar el duplicado del estado
        state.employees = state.employees.filter(e => e.id !== duplicateId);
    } finally {
        // Judgment Day Fase 1 R2 (2026-07-03): este bloque estaba ANTES de los
        // pasos 2-7 (loans/posiciones/positionSalaries/duplicado). Como
        // saveApplicationData({ immediate: true }) corre _executeSave()
        // SÍNCRONAMENTE hasta su primer await propio (que no llega antes de
        // capturar el snapshot completo del mirror), disparar esto antes de
        // terminar el merge subía una foto a mitad de camino: con el duplicate
        // todavía en state.employees y los loans/posiciones del master sin
        // fusionar. Se reubica acá, después del paso 7, para que el snapshot
        // refleje el estado YA fusionado.
        //
        // Judgment Day Fase 1 R1: sin esto, la asistencia fusionada queda
        // solo-local — el save wholesale de los callers (sin dateKey) no sube
        // el campo attendance (el mirror lo excluye) y nadie encola la subida
        // granular por día. Fire-and-forget: mergeEmployees es síncrona.
        //
        // Judgment Day Fase 2A Ronda 3: antes esto era un
        // saveApplicationData({dateKey, immediate}) POR fecha — cada uno
        // encolaba un mirror COMPLETO (write amplification, el mismo patrón
        // que el purge de historial ya corrigió). El canal dateKeys sube TODO
        // el lote en un solo _executeSave: un 'daily' por fecha, un solo
        // mirror/entities. `immediate: true` sigue siendo necesario (el camino
        // debounced no retorna Promise y el guardado no debe perderse en un
        // F5). saveApplicationData también puede retornar `undefined` (p.ej.
        // borrado local en curso), así que `.catch()` se encadena solo si es
        // realmente una promesa (Judgment Day Fase 1 R2 — ningún caller de
        // mergeEmployees envuelve esto en try/catch).
        // touchedDateKeys es un Set → convertir a array (dateKeys espera Array;
        // Array.isArray(Set) es false y .length es undefined).
        const _touchedDates = [...touchedDateKeys];
        if (_touchedDates.length > 0) {
            // En cuentas legacy (schema < 2) las entidades todavía viajan en el
            // mirror. Este merge no puede quedar detrás de la cadencia normal.
            const savePromise = saveApplicationData({
                dateKeys: _touchedDates,
                immediate: true,
                forceMirror: true
            });
            if (savePromise && typeof savePromise.catch === 'function') {
                savePromise.catch(e => console.error('Error subiendo asistencia fusionada:', e));
            }
        }
    }

    return true;
}

/**
 * 🔤 Normaliza un nombre para comparación (sin acentos, minúsculas, sin espacios extra)
 */
function normalizeName(name) {
    return (name || '').toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ').trim();
}

/**
 * 🔍 Determina si dos nombres son suficientemente similares para considerarlos la misma persona
 */
function areSamePerson(nameA, nameB) {
    const a = normalizeName(nameA);
    const b = normalizeName(nameB);
    if (a === b) return true;
    // Si uno contiene al otro (ej: "Juan" vs "Juan Perez")
    if (a.includes(b) || b.includes(a)) return true;
    return false;
}

/**
 * ⚡ executeAutoRepair() - Ejecuta limpieza automática basada en puntuación
 * Separa conflictos en dos categorías:
 *   - Misma persona (nombres similares) → fusión automática
 *   - Personas distintas (nombres diferentes) → pendientes de reasignación
 * @returns {{ success, fixed, pendingReassignments }}
 */
export async function executeAutoRepair() {
    const conflicts = analyzeConflicts();
    if (conflicts.length === 0) {
        NotificationSystem.info('✨ No se encontraron duplicados.');
        return { success: true, fixed: 0, pendingReassignments: [] };
    }

    let fixedCount = 0;
    const pendingReassignments = [];
    const autoMerges = [];

    conflicts.forEach(group => {
        // Verificar si todos los miembros son la misma persona
        const firstMember = group.members[0];
        const allSamePerson = group.members.every(m => areSamePerson(m.name, firstMember.name));

        if (!allSamePerson) {
            // Personas distintas: no fusionar, acumular para reasignación
            console.log(`⚠️ Ficha ${group.number}: nombres diferentes detectados, omitiendo fusión automática`);
            pendingReassignments.push(group);
            return;
        }

        // Misma persona: fusionar automáticamente
        const sorted = [...group.members].sort((a, b) => {
            if (b.attendanceCount !== a.attendanceCount) return b.attendanceCount - a.attendanceCount;
            const timeA = new Date(a.updatedAt || 0).getTime();
            const timeB = new Date(b.updatedAt || 0).getTime();
            if (timeB !== timeA) return timeB - timeA;
            return b.completeness - a.completeness;
        });

        const master = sorted[0];
        const duplicates = sorted.slice(1);
        autoMerges.push({ masterId: master.id, duplicateIds: duplicates.map(dup => dup.id), members: group.members });
    });

    // Mismo camino que el resto de pantallas: lápida con mergedIntoId y
    // limpieza de la copia en el dispositivo.
    if (autoMerges.length > 0) {
        const duplicates = await import('../features/employees/EmployeeDuplicateService.js');
        for (const item of autoMerges) fixedCount += duplicates.mergeDuplicateEmployees(item).merged;
        if (fixedCount > 0) await duplicates.persistDuplicateResolution({ skipValidation: false, clearAttendance: true });
    }

    if (pendingReassignments.length > 0) {
        NotificationSystem.info(`⚡ ${fixedCount} duplicados fusionados. ${pendingReassignments.length} conflicto(s) requieren reasignación manual.`);
    } else {
        NotificationSystem.success(`⚡ Limpieza automática completada. Se eliminaron ${fixedCount} duplicados.`);
    }

    if (globalThis.render) globalThis.render();
    
    return { success: true, fixed: fixedCount, pendingReassignments };
}

/**
 * 🔄 reassignEmployeeNumber() - Cambia el número de ficha de un empleado
 * También actualiza las claves de asistencia para mantener coherencia.
 *
 * Por defecto rechaza la reasignación si el nuevo número ya está en uso
 * por otro empleado (comportamiento clásico, seguro para llamadas desde
 * UI ad-hoc).
 *
 * Con `opts.allowCollision === true` aplica la reasignación aunque deje
 * dos (o más) empleados con el mismo número, creando un conflicto
 * temporal. Usado por el wizard manual de saneamiento: la cascada de
 * re-análisis (applyManualGroup paso 4) detectará el nuevo grupo y
 * lo añadirá a la cola para que el usuario lo resuelva a continuación.
 * Sin este opt, el wizard se quedaba atascado en cascadas tipo
 * "ficha 501 con 3 personas, una va a ficha 500 ya ocupada".
 *
 * ⚠️ NO guarda automáticamente. El caller debe llamar saveApplicationData().
 */
export function reassignEmployeeNumber(employeeId, newNumber, opts = {}) {
    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return false;

    if (!opts.allowCollision) {
        // Verificar que el nuevo número no esté en uso
        const conflict = state.employees.find(e => sameEmployeeNumber(e.number, newNumber) && e.id !== employeeId);
        if (conflict) {
            console.warn(`⚠️ Número ${newNumber} ya en uso por ${conflict.name}`);
            return false;
        }
    }

    const oldNumber = emp.number;
    emp.number = newNumber;
    emp.updatedAt = Date.now();
    emp._isDirty = true;

    stageSaAudit('employees', emp);
    const tail = opts.allowCollision && state.employees.some(e => sameEmployeeNumber(e.number, newNumber) && e.id !== employeeId)
        ? ' [conflicto temporal — el wizard lo resolverá en el siguiente paso]'
        : '';
    console.log(`🔄 Ficha reasignada: ${emp.name} (${oldNumber} → ${newNumber})${tail}`);
    return true;
}

// Inicializar alias globales
globalThis.analyzeConflicts = analyzeConflicts;
globalThis.mergeEmployees = mergeEmployees;
globalThis.executeAutoRepair = executeAutoRepair;
globalThis.reassignEmployeeNumber = reassignEmployeeNumber;
