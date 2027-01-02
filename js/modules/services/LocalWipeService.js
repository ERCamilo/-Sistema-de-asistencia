import {isProtectedPrimaryIntent} from './PrimaryGenerationIntentKind.js';
import {readCloudOperationRecovery,isPrimaryEraseHeld} from './CloudOperationRecovery.js';
/**
 * 🧹 LocalWipeService.js (Fase 0.5, U3)
 *
 * Borrado local REAL — todo rastro. El reset() histórico de DataService sólo
 * limpiaba la clave principal de localStorage + IndexedDB + 2 flags: la cola
 * de borrados pendientes (asistencia_pending_cloud_deletes) sobrevivía y,
 * tras re-login, ejecutaba borrados viejos EN LA NUBE — rompiendo la promesa
 * de la UI "Los datos en la nube NO se borrarán" (bug ALTA #2, auditoría
 * 2026-07-01).
 *
 * Secuencia (el orden importa):
 *   1. beginLocalDataWipe()  — bloquea guardados implícitos (debounce,
 *      pagehide del reload) para que nada re-persista a mitad del borrado.
 *   2. purgeAllPendingCloudWrites() — vacía outbox + colas legacy, para que
 *      el próximo login no suba/borre nada de ANTES del borrado.
 *   3. Confirmar IndexedDB antes de limpiar otros rastros locales.
 *
 * Si la cola o la limpieza principal se rechazan, detenerse antes de
 * eliminar otros rastros. Los pasos secundarios siguen reportando fallos parciales. No recarga la página: eso lo decide el caller (la UI).
 */

import { verifyLocalWipeClient } from './LocalWipeClientAdmission.js';
import { INTEGRITY_KEY_STORAGE } from './diagnostics/IntegrityDiagnostics.js';
import { firestoreTracker } from './diagnostics/FirestoreTracking.js';
import { clearVoiceLocalData } from '../features/voice/VoiceStore.js';
import { VOICE_ENDPOINT_PREFIX } from '../features/voice/VoiceCore.js';
import { indexedDBService } from './IndexedDBService.js';
import { storageService } from './StorageService.js';
import { clearLocalOwnership, LOCAL_OWNER_LS_KEY, getLocalOwnerRevision, getLocalOwnerUid } from './LocalDataOwner.js';
import { EMPLOYEE_MERGE_REGISTRY_KEY } from '../features/employees/EmployeeMergeRegistry.js';
import { announceDatasetReplaced, readDatasetReplacement, canBeginExplicitLocalWipe, isLocalWipeGenerationStale, ownsActiveLocalWipe,isCloudDownloadFenced,clearLocalStorageRevision,localStorageFamilyIsEmpty } from './CrossTabDatasetGuard.js';
import { beginLocalDataWipe, purgeAllPendingCloudWrites } from './PersistenceService.js';
import { CANONICAL_CACHE_PREFIX, ALIAS_CACHE_PREFIX } from '../features/projects/ProjectRegistry.js';

/**
 * Manifiesto explícito de TODO rastro local conocido fuera de la clave
 * principal ('asistencia-data', que limpia storageService.clear()).
 * Si agregás una clave nueva de persistencia en la app, sumala acá —
 * LocalWipeServiceTests documenta y verifica este inventario.
 */
export const LOCAL_TRACE_KEYS = [
    INTEGRITY_KEY_STORAGE, // F04 local pseudonym key, never exported
    'asistencia_pending_cloud_deletes',   // colas de borrado hacia la nube (bug ALTA #2)
    'asistencia-data-backup',             // respaldo pre-migración que escribe IndexedDBService
    'migrated-to-idb',                    // flag de migración localStorage→IndexedDB
    'onboardingCompleted',                // flag del tour inicial
    'asistencia_last_snapshot_attempt',   // cooldown device-local de snapshots
    'asistencia_cloud_upload_paused',     // pausa de subida (device-local)
    'asistencia_cloud_download_paused',   // pausa de descarga (device-local)
    '_pettycash_local_v2',                // caché legacy de caja chica
    '_pettycash_sel_v1',                  // selección de UI de caja chica
    'icon-set',                           // JD-F9: set de íconos elegido — es un AJUSTE del usuario (app.js ICON_SET_STORAGE_KEY)
    'asistencia_default_project_id',      // G1: puntero default local (DEP-SA-004 A0.5)
    'asistencia_active_project_id',       // G1: puntero active local (DEP-SA-004 A0.5)
    'migration.projectAdoption.v1',       // G1: marker de adopción canónica (separado de migration.projectStamp.v1)
    'asistencia_detached_restore_v1'      // M2: restauración desconectada sin decidir (DetachedRestoreGuard)
];

// A protected original intent is not disposable through an ordinary local
// reset. Check every owner and every kind, including malformed lookalikes.
async function verifyPrimaryIntentQueueClear(){
    const rows=await indexedDBService.getAll('mainSyncOutbox');
    return Array.isArray(rows)&&!rows.some(isProtectedPrimaryIntent);
}
async function protectedIntentPreflight(verify){
    try{return await verify()===true;}catch(_){return false;}
}
function protectedIntentFailure(){
    return {ok:false,stoppedBeforeClear:true,errors:[{step:'protected-primary-intents',error:'review-required'}]};
}

const SESSION_TRACE_KEYS = [
    'attendance-backup' // auto-backup redactado (salarios/préstamos) de sessionStorage
];

// MC1 WARNING-2: purge canonical/alias prefix caches (unbounded legacyId set)
function purgePrefixCaches(prefixes) {
    try {
        if (typeof localStorage === 'undefined' || !localStorage) return;
        const keys = Object.keys(localStorage);
        for (const k of keys) {
            for (const p of prefixes) {
                if (k.startsWith(p)) {
                    try { localStorage.removeItem(k); } catch (_) { /* best-effort */ }
                    break;
                }
            }
        }
    } catch (_) { /* best-effort */ }
}

/**
 * Elimina todo rastro local de datos de la aplicación.
 *
 * @param {{
 *   beginWipe?: () => void,
 *   purgePendingCloudWrites?: () => Promise<boolean>,
 *   clearMainStorage?: () => boolean,
 *   clearIndexedDB?: () => Promise<boolean>,
 *   clearOwnership?: () => void
 * }} deps - inyectables para test (mismo patrón que los guards de
 *   MainSyncStore.flush); por defecto usan los servicios reales.
 * @returns {Promise<{ok: boolean, errors: Array<{step: string, error: *}>}>}
 */
export async function wipeAllLocalTraces(deps = {}) {
    const {
        beginWipe = beginLocalDataWipe,
        verifyNoProtectedIntents=verifyPrimaryIntentQueueClear,
        purgePendingCloudWrites = () => purgeAllPendingCloudWrites({explicitLocalWipe:true}),
        clearMainStorage = () => storageService.clear({explicitLocalWipe:true}),
        clearIndexedDB = () => indexedDBService.clearAll({explicitLocalWipe:true}),
        clearVoiceStorage = clearVoiceLocalData,
        clearFirestoreTracking = () => firestoreTracker.clear(),
        clearOwnership = () => {
            clearLocalOwnership();
            // The legacy helper is best effort; a failed read is not proof.
            return localStorage.getItem(LOCAL_OWNER_LS_KEY) === null;
        },
        clearMergeRegistry = () => clearLocalStorageRevision(EMPLOYEE_MERGE_REGISTRY_KEY,{explicitLocalWipe:true})
    } = deps;

    const errors = [];
    if(isLocalWipeGenerationStale()&&!ownsActiveLocalWipe())return {ok:false,errors:[{step:'wipe-context',error:'stale'}]};
    const attempt = async (step, fn) => {
        if(isLocalWipeGenerationStale()&&!ownsActiveLocalWipe()){errors.push({step,error:'stale-wipe-context'});return;}
        try {
            const r = await fn();
            // purga U1 reporta false si el outbox falló — es un fallo parcial
            if (r === false) errors.push({ step, error: 'reported-false' });
        } catch (error) {
            console.warn(`⚠️ wipeAllLocalTraces: paso "${step}" falló (se continúa):`, error);
            errors.push({ step, error });
        }
    };

    if(!await protectedIntentPreflight(verifyNoProtectedIntents))return protectedIntentFailure();
    // 1. Bloquear guardados implícitos ANTES de tocar nada.
    await attempt('begin-wipe', () => beginWipe());
    if(errors.length)return {ok:false,errors};

    // Recheck after the durable fence / scheduling pause, before any
    // destructive action. Never continue a purge that hasn't committed.
    if(!await protectedIntentPreflight(verifyNoProtectedIntents))return protectedIntentFailure();
    await attempt('purge-pending-cloud-writes', () => purgePendingCloudWrites());
    if(errors.length)return {ok:false,errors};

    // Commit the primary-store clear before independent local storage,
    // session and voice traces; if IDB refuses, those must stay untouched.
    await attempt('clear-indexeddb', async () => (await clearIndexedDB()) === true);
    if(errors.length)return {ok:false,errors};

    // Stop telemetry before deleting its secret; an in-flight integrity
    // validation must not regenerate the key after local wipe.
    await attempt('clear-firestore-tracking', () => clearFirestoreTracking());

    // 3a. Clave principal de localStorage.
    await attempt('clear-main-storage', () => clearMainStorage());

    // 3b. Manifiesto de claves sueltas.
    for (const key of LOCAL_TRACE_KEYS) {
        await attempt(`localStorage:${key}`, () => {
            if (key==='asistencia-data-backup'||key==='asistencia_pending_cloud_deletes')return clearLocalStorageRevision(key,{explicitLocalWipe:true});
            if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
        });
    }

    // 3b-bis. MC1 WARNING-2: purge canonical/alias prefix caches (global, uid-isolated via prefix)
    await attempt('localStorage:prefix-canonical-alias', () => {
        purgePrefixCaches([CANONICAL_CACHE_PREFIX, ALIAS_CACHE_PREFIX, VOICE_ENDPOINT_PREFIX]);
    });

    // 3c. Respaldo de sessionStorage.
    for (const key of SESSION_TRACE_KEYS) {
        await attempt(`sessionStorage:${key}`, () => {
            if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key);
        });
    }

    await attempt('clear-voice-storage', () => clearVoiceStorage());

    // 3e. The old dataset can still exist if any step failed. Retain its
    // identity and merge evidence rather than hide a future owner's rows or
    // revive a previously retired employee in a partially cleared dataset.
    if(!errors.length)await attempt('clear-employee-merge-registry', () => clearMergeRegistry());
    if(!errors.length)await attempt('clear-ownership', () => clearOwnership());

    return { ok: errors.length === 0, errors };
}

/**
 * User-confirmed explicit reset. Use the same exclusive native lock as
 * restore, announce a durable cross-tab pause before destructive work,
 * and only release that exact pause after a complete reset. A failed wipe
 * intentionally remains fenced until another explicit reset succeeds.
 */
export function captureExplicitLocalWipeContext(){
    try{
        const token=readDatasetReplacement(),owner=localStorage.getItem(LOCAL_OWNER_LS_KEY),revision=getLocalOwnerRevision();
        if(token===undefined||!canBeginExplicitLocalWipe()||(owner!==null&&!revision))return ()=>false;
        return ()=>{
            try{return canBeginExplicitLocalWipe()&&token===readDatasetReplacement()&&
                owner===localStorage.getItem(LOCAL_OWNER_LS_KEY)&&revision===getLocalOwnerRevision();}
            catch(_){return false;}
        };
    }catch(_){return ()=>false;}
}
export async function wipeLocalDataset({locks=globalThis.navigator?.locks,
    wipe=wipeAllLocalTraces,announce=announceDatasetReplaced,context=captureExplicitLocalWipeContext(),
    verifyClients=verifyLocalWipeClient,verifyNoProtectedIntents=verifyPrimaryIntentQueueClear,verifyPrimaryEmpty=()=>indexedDBService.isEmptyAfterLocalWipe()}={}) {
    const failure=(step,error)=>({ok:false,errors:[{step,error}]});
    const current=()=>canBeginExplicitLocalWipe()&&context();
    if(!current())return failure('wipe-context','stale');
    if(typeof locks?.request!=='function')return failure('wipe-lock','unavailable');
    try {
        return await locks.request('sa-restore-main-dataset-v1',{mode:'exclusive',ifAvailable:true},async lock=>{
            if(!lock)return failure('wipe-lock','busy');
            if(!current())return failure('wipe-context','stale');
            if(isCloudDownloadFenced()||readCloudOperationRecovery(getLocalOwnerUid())||isPrimaryEraseHeld(getLocalOwnerUid()))return failure('wipe-cloud-recovery','review-required');
            let admitted;
            try{admitted=await verifyClients();}catch(_){return failure('wipe-client','worker-unavailable');}
            if(admitted?.ok!==true)return failure('wipe-client',admitted?.reason||'worker-unavailable');
            // The user may have left the confirmed dataset while the worker replied.
            if(!current())return failure('wipe-context','stale');
            if(!await protectedIntentPreflight(verifyNoProtectedIntents))return protectedIntentFailure();
            if(!current())return failure('wipe-context','stale');
            let token;
            if(!announce('local-wipe-in-progress',{onPublished:value=>{token=value;}})||!token)
                return failure('wipe-marker','not-published');
            let result;
            try{result=await wipe();}catch(error){result=failure('wipe',error);}
            if(result?.ok!==true){
                announce('local-wipe-failed',{expectedReplacementToken:token});
                return result||failure('wipe','unverified');
            }
            // Check the final metadata again before releasing other tabs.
            // A reintroduced marker or owner is not a completed wipe.
            try {
                if(!ownsActiveLocalWipe()||localStorage.getItem(LOCAL_OWNER_LS_KEY)!==null||![EMPLOYEE_MERGE_REGISTRY_KEY,'asistencia-data','asistencia-data-backup','asistencia_pending_cloud_deletes'].every(key=>localStorageFamilyIsEmpty(key))){
                    announce('local-wipe-failed',{expectedReplacementToken:token});
                    return failure('wipe-metadata','not-empty');
                }
            }catch(error){
                announce('local-wipe-failed',{expectedReplacementToken:token});
                return failure('wipe-metadata',error);
            }
            // A late-opened page or an unexpected surviving write must not
            // lead to a successful reset. Current pages are generation-fenced;
            // checking again also catches a client that opened during cleanup.
            try{
                const checked=await verifyClients();
                if(checked?.ok!==true||checked.controller!==admitted.controller){
                    announce('local-wipe-failed',{expectedReplacementToken:token});
                    return failure('wipe-client-postflight',checked?.reason||'worker-version');
                }
                if(await verifyPrimaryEmpty()!==true){
                    announce('local-wipe-failed',{expectedReplacementToken:token});
                    return failure('wipe-data-postflight','not-empty');
                }
                if(!ownsActiveLocalWipe()||localStorage.getItem(LOCAL_OWNER_LS_KEY)!==null||
                    ![EMPLOYEE_MERGE_REGISTRY_KEY,'asistencia-data','asistencia-data-backup','asistencia_pending_cloud_deletes'].every(key=>localStorageFamilyIsEmpty(key))){
                    announce('local-wipe-failed',{expectedReplacementToken:token});
                    return failure('wipe-metadata','not-empty');
                }
            }catch(error){announce('local-wipe-failed',{expectedReplacementToken:token});return failure('wipe-data-postflight',error);}
            if(!announce('local-wipe-complete',{expectedReplacementToken:token}))
                return failure('wipe-marker','not-finalized');
            return result;
        });
    }catch(error){return failure('wipe-lock',error);}
}

/**
 * Prepara una adopción nube→local del dataset principal sin borrar dominios
 * que todavía no puede rehidratar DataOps (Caja Chica, comprobantes y cierres).
 * El guard y la purga siguen siendo necesarios para que un outbox viejo no
 * vuelva a escribir datos principales durante la recarga.
 */
export async function wipeMainLocalTraces(deps = {}) {
    const {
        isCurrent = () => true,
        cloudDownloadToken,
        skipPurge=false,
        beginWipe = beginLocalDataWipe,
        verifyNoProtectedIntents=verifyPrimaryIntentQueueClear,
        purgePendingCloudWrites = purgeAllPendingCloudWrites,
        clearMainStorage = () => storageService.clear({cloudDownloadToken}),
        clearStore = (store) => indexedDBService.clear(store,{cloudDownloadToken})
    } = deps;
    const errors = [];
    if(isLocalWipeGenerationStale() || !isCurrent())return {ok:false,stoppedBeforeClear:true,errors:[{step:'wipe-context',error:'stale'}]};
    const attempt = async (step, fn) => {
        if(isLocalWipeGenerationStale() || !isCurrent()){errors.push({step,error:'stale-wipe-context'});return;}
        try {
            const result = await fn();
            if(!isCurrent()){errors.push({step,error:"stale-wipe-context"});return;}
            if (result === false) errors.push({ step, error: 'reported-false' });
        } catch (error) {
            console.warn(`⚠️ wipeMainLocalTraces: paso "${step}" falló:`, error);
            errors.push({ step, error });
        }
    };
    if(!await protectedIntentPreflight(verifyNoProtectedIntents))return protectedIntentFailure();
    await attempt('begin-wipe', () => beginWipe());
    if(errors.length)return {ok:false,stoppedBeforeClear:true,errors};
    if(isLocalWipeGenerationStale() || !isCurrent())return {ok:false,stoppedBeforeClear:true,errors:[{step:'wipe-context',error:'stale'}]};
    if(!await protectedIntentPreflight(verifyNoProtectedIntents))return protectedIntentFailure();
    if(!skipPurge)await attempt('purge-pending-cloud-writes', () => purgePendingCloudWrites({cloudDownloadToken}));
    if(errors.length)return {ok:false,stoppedBeforeClear:true,errors};
    await attempt('clear-main-storage', () => clearMainStorage());
    // MC1: also purge prefix caches here (safe global purge, keeps unrelated LS keys)
    await attempt('localStorage:prefix-canonical-alias', () => {
        purgePrefixCaches([CANONICAL_CACHE_PREFIX, ALIAS_CACHE_PREFIX]);
    });
    for (const store of ['employees', 'positions', 'leaders', 'attendance', 'settings', 'sync_queue', 'mainSyncOutbox']) {
        if(skipPurge&&store==='mainSyncOutbox')continue;
        await attempt('clear-indexeddb', () => clearStore(store));
    }
    return { ok: errors.length === 0, errors };
}

export default { wipeAllLocalTraces, wipeLocalDataset, wipeMainLocalTraces, LOCAL_TRACE_KEYS };
