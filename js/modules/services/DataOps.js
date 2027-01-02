import {readCloudOperationRecovery,beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery,isCloudOperationEpochStale,readCloudOperationEpoch,adoptCloudOperationEpoch,isPrimaryEraseHeld,clearPrimaryEraseHoldAfterVerifiedReplacement} from './CloudOperationRecovery.js';
import { MAIN_OUTBOX_LOCK } from './CrossTabLock.js';
/**
 * 🔁 DataOps.js (Fase 0.5, U4-U5)
 *
 * Operaciones de REEMPLAZO total entre local y nube — la lógica, separada de
 * la UI (los modales de confirmación viven en la capa de presentación).
 *
 * Diferencia clave con los flujos de FUSIÓN del Sync Center: acá una fuente
 * REEMPLAZA a la otra por completo. Eso cambia las reglas de error:
 *   - En fusión, un fallo de lectura remota (null) se trata como "no fusionar
 *     nada" y lo local se conserva (M1).
 *   - En reemplazo, ese mismo null debe ABORTAR TODO: tratar un fallo de
 *     lectura como lista vacía borraría lo local sin reemplazo real.
 *
 * DI-friendly (mismo patrón que MainSyncStore.flush y LocalWipeService):
 * las dependencias efectosas se inyectan con defaults reales.
 */

import { state, stateManager, invalidateAllStats, buildAttendanceIndex } from '../core/AppState.js';
import { indexedDBService } from './IndexedDBService.js';
import { wipeMainLocalTraces } from './LocalWipeService.js';
// JD-F11: imports estáticos — este archivo ya importa PersistenceService en
// el grafo estático (endLocalDataWipe); los import() dinámicos que había en
// purgePending/pauseUpload eran complejidad innecesaria, no evitaban ciclo.
import {
    advanceDatasetEpoch,
    captureBackupDatasetRead,
    beginDataOperation,
    endDataOperation,
    captureAtomicDownloadAdmission,
    finalizeAtomicCloudDownload,
    finishConfirmedAtomicCloudDownload,
    endLocalDataWipe,
    purgeAllPendingCloudWrites
} from './PersistenceService.js';
import { announceDatasetReplaced, isLocalWipeGenerationStale, readDatasetReplacement, isCloudDownloadFenced, cloudDownloadFenceMatches, isCloudDownloadStale, confirmedCloudDownloadRevision, getPrimaryCommitStartupHold, retainAtomicDownloadFence, setPrimaryCommitStartupHold, retainPrimaryPreparationFence } from './CrossTabDatasetGuard.js';
import { getLocalOwnerUid, getLocalOwnerRevision } from './LocalDataOwner.js';
import { pauseCloudUpload, isDownloadPaused } from './SyncPauseService.js';
import FirebaseService from './FirebaseService.js';
import { EmployeeRepository } from './EmployeeRepository.js';
import { PositionRepository } from './PositionRepository.js';
import { LeaderRepository } from './LeaderRepository.js';
import { Employee } from '../features/employees/Employee.js';
import { Position } from '../features/employees/Position.js';
import { Leader } from '../features/employees/Leader.js';
import { sanitizeExportConfig } from './ExportConfigSanitizer.js';
import { mergeBackupAttendance } from './UnifiedBackupBuilder.js';
import { captureEntityProjectScope } from '../features/projects/EntityProjectScope.js';
import { primaryCloudIdentitiesAreDistinct } from './PrimaryCloudIdentity.js';
import { captureLocalCloudDownload, commitLocalCloudDownload, verifyLocalCloudCommit, sealLocalCloudCommit, preflightCoherentLocalCloudDownload, confirmCoherentCloudPublication, createPrimaryPreparationProof, verifyUncommittedPrimaryPreparation, matchesPrimaryPreparationGeneration, matchesPrimaryCancelledGeneration } from './PrimaryCloudLocalCommit.js';

import {captureCoherentPrimaryPlan} from './PrimaryCoherentSourcePlan.js';
import {auth} from '../data/firebase.js';
import {firebaseConfig} from '../config/Config.js';

// Metadata del doc espejo que NUNCA debe filtrarse al state (el flujo viejo
// hacía Object.assign(state, cloudState) y arrastraba estos campos).
const MIRROR_METADATA_FIELDS = ['updatedAt', 'lastDevice', 'lastChangedBy', 'deviceId'];

/**
 * Reemplaza el dataset principal local y adopta la nube como su fuente de verdad.
 * Caja Chica, comprobantes y cierres se preservan hasta que este flujo pueda
 * descargarlos con el mismo contrato de completitud.
 *
 * Orden crítico: FETCH PRIMERO (si la red falla, no se tocó nada local),
 * recién después wipe + aplicar + persistir + reload. El wipe interno
 * (wipeAllLocalTraces) ya bloquea los guardados implícitos (U2) y purga el
 * outbox + colas legacy (U1) — sin esa purga, el drenado del próximo login
 * subía datos PRE-descarga y pisaba la nube recién adoptada (bug ALTA #1).
 *
 * @param {{
 *   fetchFullState?: () => Promise<Object|null>,
 *   loadEmployees?: () => Promise<Array|null>,
 *   loadPositions?: () => Promise<Array|null>,
 *   loadLeaders?: () => Promise<Array|null>,
 *   fetchAllAttendance?: () => Promise<Object>,
 *   wipeLocal?: () => Promise<{ok: boolean, errors: Array}>,
 *   persistState?: (rawState: Object) => Promise<*>,
 *   endWipe?: () => void,
 *   reload?: () => void
 * }} deps
 * @returns {Promise<{ok: boolean, reason?: string, error?: *}>}
 */
// One non-waiting exclusive lock shared by browser tabs and explicit local
// reset. Acquire BEFORE the read/snapshot, hold until the operation settles.
// A caller without the native lock cannot start a destructive operation.
export function captureCloudOperationContext() {
    const identity=FirebaseService.captureOperationIdentity();
    return Object.freeze({
        auth: identity,
        remoteEpoch:readCloudOperationEpoch(identity?.expectedUid),
        owner: getLocalOwnerUid(),
        ownerRevision: getLocalOwnerRevision(),
        marker: readDatasetReplacement()
    });
}

function contextCurrent(context, marker = context.marker) {
    return !!context.auth?.expectedUid && FirebaseService.isOperationIdentityCurrent(context.auth)
        && context.owner === getLocalOwnerUid() && context.ownerRevision === getLocalOwnerRevision()
        && (!context.owner || !!context.ownerRevision)
        && marker !== undefined && readDatasetReplacement() === marker
        && !isLocalWipeGenerationStale();
}

export function isCloudOperationContextCurrent(context) {
    return !!context && contextCurrent(context) && context.remoteEpoch!==undefined && context.remoteEpoch===readCloudOperationEpoch(context.auth.expectedUid) && (!context.owner || context.owner===context.auth.expectedUid);
}

// Bind asynchronous ingress to the generation in which it was admitted.
export function isIncomingCloudApplyCurrent(context) {
    return !!context?.owner&&context.owner===context.auth?.expectedUid&&!!context.ownerRevision
        &&isCloudOperationContextCurrent(context)&&!isDownloadPaused();
}
// Shared admission prevents an in-flight mirror migration or post-apply
// persistence from overlapping an exclusive destructive dataset operation.
export async function runIncomingCloudApply(context,apply,{locks=globalThis.navigator?.locks,propagate=false}={}) {
    const run=async()=>{
        if(!isIncomingCloudApplyCurrent(context))return false;
        await apply();
        return true;
    };
    if(typeof locks?.request!=='function')return run();
    // Wait for an ordinary sync already in flight; dropping the first mirror
    // callback during startup could otherwise leave a fresh browser empty.
    // The generation is checked again after acquiring the lock.
    try{return await locks.request('sa-restore-main-dataset-v1',{mode:'shared'},async lock=>lock?run():false);}
    catch(error){if(propagate)throw error;console.warn('No se pudo aplicar el cambio remoto:',error);return false;}
}

// The UI may acknowledge a manually reviewed record, never a currently
// running operation. No cloud write, data loss claim, or auto-recovery here.
export async function acknowledgeReviewedCloudOperation(context,receipt,{locks=globalThis.navigator?.locks}={}) {
    if(receipt?.status!=='pending'||!isCloudOperationContextCurrent(context)||typeof locks?.request!=='function')return false;
    try{
        return await locks.request('sa-restore-main-dataset-v1',{mode:'exclusive',ifAvailable:true},async lock=>{
            if(!lock||!isCloudOperationContextCurrent(context))return false;
            return finishCloudOperationRecovery(context.auth.expectedUid,receipt);
        });
    }catch(_){return false;}
}
function staleOperation(partial = false, snapshotId = null) {
    return {ok:false,reason:partial?'account-changed-partial':'account-changed', ...(partial ? {snapshotId} : {})};
}

async function withDatasetOperationLock(deps,operation,{ requireOwner = false, allowUnclaimedOwner=false, allowDownloadRecovery=false,protectFinancialQueue=false,allowPrimaryRebuild=false,preservePendingLocal=false } = {}) {
    if(isLocalWipeGenerationStale())return {ok:false,reason:'stale-local-dataset'};
    const context=deps.confirmedContext ?? captureCloudOperationContext();
    if(isCloudDownloadStale()&&(!allowDownloadRecovery||!cloudDownloadFenceMatches(context.marker,context)))return {ok:false,reason:'local-download-recovery-required'};
    if(!contextCurrent(context) || context.remoteEpoch===undefined || context.remoteEpoch!==readCloudOperationEpoch(context.auth.expectedUid) || (requireOwner && context.owner !== context.auth.expectedUid && !((allowUnclaimedOwner||allowDownloadRecovery&&cloudDownloadFenceMatches(context.marker,context))&&context.owner===null)))return staleOperation();
    const locks=deps.locks??globalThis.navigator?.locks;
    if(typeof locks?.request!=='function')return {ok:false,reason:'dataset-lock-unavailable'};
    // No waiting while holding any lock: a queue flight already in progress
    // must finish first. Keep the same locks until the entire operation settles.
    const names=['sa-restore-main-dataset-v1',MAIN_OUTBOX_LOCK];
    let entered=false;
    const acquire=async index=>{
        if(index===names.length){
            if(!contextCurrent(context)||context.remoteEpoch!==readCloudOperationEpoch(context.auth.expectedUid))return staleOperation();
            const recovery=readCloudOperationRecovery(context.auth.expectedUid);
            if(recovery)return {ok:false,reason:'cloud-recovery-required',recovery};
            if(isCloudOperationEpochStale(context.auth.expectedUid))return {ok:false,reason:'cloud-operation-reload-required'};
            if(!allowPrimaryRebuild&&isPrimaryEraseHeld(context.auth.expectedUid))return {ok:false,reason:'primary-erase-rebuild-required'};
            if(protectFinancialQueue){
                const canDiscard=deps.canDiscardMainQueue??(()=>indexedDBService.mainQueueDestructionAllowed());
                try{if(!await canDiscard())return {ok:false,reason:'protected-financial-pending'};}catch(error){return {ok:false,reason:'protected-financial-pending',error};}
                if(!contextCurrent(context))return staleOperation();
            }
            let admission=null;
            if(preservePendingLocal){
                const fenced=isCloudDownloadFenced(context.marker)&&cloudDownloadFenceMatches(context.marker,context);
                const bound=fenced?JSON.parse(context.marker).downloadContext:null;
                const allowUnloadedRecovery=bound?.sourceRequired===true&&typeof bound.localCommitId==='string'&&!!bound.localCommitId;
                admission=(deps.captureAdmission??captureAtomicDownloadAdmission)({allowUnloadedRecovery});
                if(typeof admission!=='function'||!admission())return {ok:false,reason:'primary-local-pending'};
            }
            entered=true;
            beginDataOperation({preservePending:preservePendingLocal});
            try{return await operation(context,admission);}finally{endDataOperation();}
        }
        return locks.request(names[index],{mode:'exclusive',ifAvailable:true},async lock=>{
            if(!lock)return {ok:false,reason:index===0?'dataset-replacement-busy':'sync-operation-busy'};
            if(!contextCurrent(context))return staleOperation();
            return acquire(index+1);
        });
    };
    try{return await acquire(0);}
    catch(error){return {ok:false,reason:entered?'operation-failed':'dataset-lock-unavailable',error};}
}
// Explicit non-destructive sync operations must share admission with the
// destructive data actions. The operation receives a live guard for every
// subsequent read/application/write boundary.
export async function runManualCloudSync(operation,deps={}){
    return withDatasetOperationLock(deps,async context=>{
        const assertCurrent=()=>{
            if(!isCloudOperationContextCurrent(context)||readCloudOperationRecovery(context.auth.expectedUid))throw new Error('La cuenta o sus datos cambiaron durante la sincronización');
        };
        assertCurrent();
        const value=await operation(assertCurrent);
        assertCurrent();
        return {ok:true,value};
    },{requireOwner:true});
}
// Snapshot restoration enqueues and drains the ordinary main outbox, so it
// holds only the dataset lock, not the main-outbox lock (no nested deadlock).
// Explicit protected snapshot recovery may restore locally while a receipt
// pauses cloud writes, without acknowledging that receipt automatically.
export async function runSnapshotRestoreOperation(context,snapshotId,operation,{locks=globalThis.navigator?.locks}={}){
    const current=()=>isCloudOperationContextCurrent(context)&&context.owner===context.auth.expectedUid&&!isCloudDownloadStale();
    if(!current()||typeof locks?.request!=='function')return {ok:false,reason:'snapshot-restore-unavailable'};
    try{
        return await locks.request('sa-restore-main-dataset-v1',{mode:'exclusive',ifAvailable:true},async lock=>{
            if(!lock)return {ok:false,reason:'dataset-replacement-busy'};
            if(!current())return staleOperation();
            const receipt=readCloudOperationRecovery(context.auth.expectedUid);
            if(receipt&&(receipt.status!=='pending'||receipt.snapshotId&&receipt.snapshotId!==snapshotId))return {ok:false,reason:'cloud-recovery-required'};
            if(!receipt&&isCloudOperationEpochStale(context.auth.expectedUid))return {ok:false,reason:'cloud-operation-reload-required'};
            const assertCurrent=()=>{
                const now=readCloudOperationRecovery(context.auth.expectedUid);
                if(!current()||now?.id!==receipt?.id)throw new Error('Cambió la cuenta o la operación de recuperación');
            };
            assertCurrent();await operation(assertCurrent);assertCurrent();
            return {ok:true};
        });
    }catch(error){return {ok:false,reason:'snapshot-restore-failed',error};}
}
export async function replaceLocalWithCloud(deps = {}) {
    if(getPrimaryCommitStartupHold())return {ok:false,reason:'primary-local-receipt-recovery-required'};
    return withDatasetOperationLock(deps,context=>_replaceLocalWithCloud(deps,context),{requireOwner:true,allowUnclaimedOwner:deps.allowUnclaimedOwner===true,allowDownloadRecovery:true,protectFinancialQueue:true});
}

/** Candidate atomic route, not connected to the normal app entry point yet.
 * Source capture/financial policy/old-device coordination are required before
 * rollout. Synthetic entry tests exercise the actual local transaction. */
export async function replaceLocalWithCloudAtomic(deps={}){
    return withDatasetOperationLock(deps,(context,admission)=>_replaceLocalWithCloud(deps,context,{admission}),
        {requireOwner:true,allowDownloadRecovery:true,preservePendingLocal:true});
}

function cloudSchema(cloud){
    return typeof cloud?.settings?.schemaVersion==='number'?cloud.settings.schemaVersion:
        (typeof cloud?.schemaVersion==='number'?cloud.schemaVersion:0);
}
function authoritativeCloudSettings(cloud,granular){
    const schema=cloudSchema(cloud);
    if(schema>=4){
        if(!granular?.settings || typeof granular.settings!=='object'||Array.isArray(granular.settings)||cloudSchema(granular)<4)
            throw new Error('No se pudo verificar la configuración de la nube');
        return granular.settings;
    }
    if(granular!==null)throw new Error('La configuración de la nube tiene una migración incompleta');
    return cloud?.settings;
}
function completeCloudAttendance(cloud,granular){
    if(!granular||typeof granular!=='object'||Array.isArray(granular))throw new Error('No se pudo verificar el historial de la nube');
    const inline=cloud?.attendance;
    if(inline==null)return granular;
    if(typeof inline!=='object'||Array.isArray(inline))throw new Error('Historial antiguo inválido');
    if(!Object.keys(inline).length)return granular;
    if(Object.keys(granular).length)throw new Error('Hay dos versiones del historial de la nube que requieren revisión');
    return inline;
}
async function _replaceLocalWithCloud(deps, context, atomic=null) {
    const {
        fetchFullState = () => FirebaseService.getFullState(),
        loadEmployees = () => EmployeeRepository.loadAll(),
        loadPositions = () => PositionRepository.loadAll(),
        loadLeaders = () => LeaderRepository.loadAll(),
        fetchAllAttendance = () => FirebaseService.getAllAttendance({strict:true}),
        loadSettings = () => FirebaseService.getSettings(),
        purgeBeforeWipe = cloudDownloadToken=>purgeAllPendingCloudWrites({cloudDownloadToken,protectFinancial:true}),
        wipeLocal = (isCurrent,cloudDownloadToken) => wipeMainLocalTraces({isCurrent,cloudDownloadToken,skipPurge:true}),
        // JD-F7: clearFirst — el wipe previo es best-effort; sin clearFirst,
        // saveState hace put() (upsert) y registros viejos que sobrevivieron a
        // un wipe parcial se MEZCLARÍAN con el dataset de la nube (merge
        // disfrazado de reemplazo).
        persistState = (raw,replacementGuard,cloudDownloadToken,entityScope) => indexedDBService.saveState(raw, { clearFirst: true,replacementGuard,cloudDownloadToken,entityScope }),
        endWipe = endLocalDataWipe,
        reload = () => location.reload()
    } = deps;

    // ── 1. FETCH PRIMERO — nada local se toca hasta tener TODO el reemplazo ──
    let cloudState, employees, positions, leaders, attendance, entityScope, prepared, cleanCloud, localPlan, sourcePlan;
    const admission=atomic?.admission;
    const ownerIdentity={ownerUid:context.owner,revision:context.ownerRevision};
    const originalSourceUser=atomic?auth.currentUser:null;
    const sourceRoot=atomic?'projects/'+firebaseConfig.projectId+'/databases/(default)/documents/users/'+context.auth?.expectedUid:null;
    const atomicOwnerCurrent=()=>!!originalSourceUser&&auth.currentUser===originalSourceUser&&!!context.auth?.expectedUid&&FirebaseService.isOperationIdentityCurrent(context.auth)&&
        context.owner===getLocalOwnerUid()&&context.ownerRevision===getLocalOwnerRevision()&&!isLocalWipeGenerationStale()&&
        context.remoteEpoch===readCloudOperationEpoch(context.auth.expectedUid)&&
        !readCloudOperationRecovery(context.auth.expectedUid)&&!isPrimaryEraseHeld(context.auth.expectedUid);
    const atomicContextCurrent=(token=context.marker)=>atomicOwnerCurrent()&&token!==undefined&&readDatasetReplacement()===token;
    let localDB=deps.localDB;
    if(atomic){
        if(!admission()||!atomicContextCurrent())return {ok:false,reason:'primary-local-pending'};
        try{
            if(!localDB){await indexedDBService.init();localDB=indexedDBService.db;}
            if(isCloudDownloadFenced(context.marker)){
                const bound=JSON.parse(context.marker).downloadContext;
                // Only a receipt from a prior operation of this route can be
                // recovered, never a legacy partial wipe or a different owner.
                if(typeof bound?.localCommitId!=='string'||!bound.localCommitId)
                    return {ok:false,reason:'local-download-recovery-required'};
                const noCommit=await verifyUncommittedPrimaryPreparation({db:localDB,identity:ownerIdentity,
                    token:context.marker,isCurrent:()=>admission()&&atomicContextCurrent(),sourceRoot});
                if(noCommit.verified&&admission()&&atomicContextCurrent()){
                    const cancelled=cancelAtomicPreparation(context.marker,noCommit.proof);
                    if(!cancelled)return {ok:false,reason:'local-download-recovery-required',committed:false};
                    // A fresh boot will verify the predecessor receipt (if
                    // any) against the restored operation binding. Never tell
                    // the user a download completed when only a no-op ended.
                    setPrimaryCommitStartupHold({blocked:true,reason:'primary-preparation-cancelled-reload',localCommitId:bound.localCommitId});
                    reload();
                    return {ok:false,reason:'primary-preparation-cancelled',committed:false};
                }
                return finishAtomicReceipt(context.marker,bound);
            }
            localPlan=await captureLocalCloudDownload({db:localDB,identity:ownerIdentity,
                isCurrent:()=>admission()&&atomicContextCurrent()});
        }catch(error){return {ok:false,reason:error?.code||'primary-local-unavailable'};}
        try{
            sourcePlan=await captureCoherentPrimaryPlan({projectId:firebaseConfig.projectId,identity:ownerIdentity,
                getUser:()=>auth.currentUser,isIdentityCurrent:()=>admission()&&atomicOwnerCurrent(),
                isReadCurrent:()=>admission()&&atomicContextCurrent(),fetcher:deps.sourceFetcher});
            entityScope=captureEntityProjectScope();
            preflightCoherentLocalCloudDownload({plan:localPlan,sourcePlan,entityScope,
                isCurrent:()=>admission()&&atomicContextCurrent()});
        }catch(error){return {ok:false,reason:error?.code||'primary-source-unavailable'};}
        return applyAtomicReplacement();
    }
    try {
        cloudState = await fetchFullState();
        if(!contextCurrent(context))return staleOperation();
        if (!cloudState) return { ok: false, reason: 'no-cloud-data' };
        const granularSettings=await loadSettings();
        if(!contextCurrent(context))return staleOperation();
        const settings=authoritativeCloudSettings(cloudState,granularSettings);
        if(settings!==undefined)cloudState={...cloudState,settings};

        const sv=cloudSchema(cloudState);
        const granularEmployees=await loadEmployees();
        if(!contextCurrent(context))return staleOperation();
        const granularPositions=await loadPositions();
        if(!contextCurrent(context))return staleOperation();
        const granularLeaders=await loadLeaders();
        if(!contextCurrent(context))return staleOperation();
        if(![granularEmployees,granularPositions,granularLeaders].every(Array.isArray))
            return {ok:false,reason:'entity-read-failed'};
        if((sv<2&&granularEmployees.length)||(sv<3&&(granularPositions.length||granularLeaders.length)))
            return {ok:false,reason:'mixed-cloud-schema'};
        employees=sv>=2?granularEmployees:(cloudState.employees||[]);
        positions=sv>=3?granularPositions:(cloudState.positions||[]);
        leaders=sv>=3?granularLeaders:(cloudState.leaders||[]);
        if(![employees,positions,leaders].every(Array.isArray))return {ok:false,reason:'entity-read-failed'};

        attendance = await fetchAllAttendance();
        if(!contextCurrent(context))return staleOperation();
        if (!attendance || typeof attendance !== 'object' || Array.isArray(attendance)) {
            return { ok: false, reason: 'attendance-read-failed' };
        }
        attendance=completeCloudAttendance(cloudState,attendance);
        entityScope=captureEntityProjectScope();
        if(!primaryCloudIdentitiesAreDistinct({employees,positions,leaders,attendance},entityScope)){
            return {ok:false,reason:'cloud-primary-identity-conflict'};
        }

        // Prepare the exact serialized payload before any marker, purge or
        // wipe. Constructors and serialization must not be allowed to fail
        // for the first time after destruction; later awaits cannot change it.
        cleanCloud={...cloudState};
        MIRROR_METADATA_FIELDS.forEach(f=>delete cleanCloud[f]);
        delete cleanCloud.employees;
        delete cleanCloud.positions;
        delete cleanCloud.leaders;
        delete cleanCloud.attendance;
        sanitizeExportConfig(cleanCloud);
        cleanCloud=JSON.parse(JSON.stringify(cleanCloud));
        prepared=JSON.parse(JSON.stringify({
            employees:employees.map(e=>e instanceof Employee?e:new Employee(e)),
            positions:positions.map(p=>p instanceof Position?p:new Position(p)),
            leaders:leaders.map(l=>l instanceof Leader?l:new Leader(l)),
            attendance,
            settings:Object.hasOwn(cleanCloud,'settings')?cleanCloud.settings:state.settings
        }));
        if(!primaryCloudIdentitiesAreDistinct(prepared,entityScope)){
            return {ok:false,reason:'cloud-primary-identity-conflict'};
        }
    } catch (error) {
        console.error('❌ replaceLocalWithCloud: fallo leyendo la nube (no se tocó nada local):', error);
        return { ok: false, reason: 'fetch-failed', error };
    }

    return applyLockedReplacement();

    async function applyAtomicReplacement(){
        // Do not present a completed download if any local work appeared
        // during the cloud read or while the original baseline was captured.
        if(!admission()||!atomicContextCurrent())return {ok:false,reason:'primary-local-pending'};
        let localCommitId;
        try{localCommitId=(deps.makeLocalCommitId??(()=>globalThis.crypto.randomUUID()))();}catch(_){}
        if(typeof localCommitId!=='string'||!localCommitId)return {ok:false,reason:'dataset-marker-failed'};
        let preparationProof;
        try{
            preparationProof=await createPrimaryPreparationProof({plan:localPlan,localCommitId,previousToken:context.marker,
                isCurrent:()=>admission()&&atomicContextCurrent(),sourceRoot});
        }catch(error){return {ok:false,reason:error?.code||'primary-preparation-proof-unavailable',committed:false};}
        if(!admission()||!atomicContextCurrent())return {ok:false,reason:'primary-local-pending',committed:false};
        let token;
        const downloadContext={uid:context.auth.expectedUid,owner:context.owner,revision:context.ownerRevision,
            localCommitId,sourceRequired:true,preparationDigest:preparationProof.digest};
        if(!announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:context.marker,downloadContext,onPublished:v=>{token=v;}}))
            return {ok:false,reason:'dataset-marker-failed'};
        const current=()=>admission()&&atomicContextCurrent(token);
        const subscribe=onStale=>{
            const check=()=>{if(!current())onStale();};
            globalThis.addEventListener?.('storage',check);
            const unsubscribe=FirebaseService.onAuthStateChanged?.(check);
            return ()=>{globalThis.removeEventListener?.('storage',check);if(typeof unsubscribe==='function')unsubscribe();};
        };
        // No destructive prewipe, no purge, no dropping ordinary queues.
        const outcome=await commitLocalCloudDownload({plan:localPlan,sourcePlan,entityScope,
            cloudDownloadToken:token,isCurrent:current,subscribe});
        if(outcome.committed===false){
            if(atomicContextCurrent(token)){
                // Rollback is proven; cancel preparation without changing the
                // cloud download revision. Do not discard any late intent.
                if(!cancelAtomicPreparation(token,preparationProof))
                    return {ok:false,reason:'local-download-recovery-required',committed:false};
            }
            return {ok:false,reason:outcome.reason,committed:false};
        }
        // A committed or uncertain transaction must keep its receipt/fence.
        if(!outcome.ok||!current())return {ok:false,reason:'local-download-recovery-required',committed:outcome.committed};
        return finishAtomicReceipt(token,downloadContext,outcome.receipt);
    }

    function cancelAtomicPreparation(token,proof){
        if(!atomicContextCurrent(token)||!matchesPrimaryPreparationGeneration(token,proof))return false;
        let published;
        const announced=announceDatasetReplaced('cloud-download-cancelled',{expectedReplacementToken:token,onPublished:value=>{published=value;}});
        if(announced&&atomicOwnerCurrent()&&matchesPrimaryCancelledGeneration(published,proof))return true;
        if(atomicOwnerCurrent()){
            setPrimaryCommitStartupHold({blocked:true,reason:'primary-receipt-pending',localCommitId:proof.localCommitId});
            retainPrimaryPreparationFence(token);
        }
        return false;
    }

    async function finishAtomicReceipt(initialToken,downloadContext,expectedReceipt=null){
        let token=initialToken;
        const current=()=>admission()&&atomicContextCurrent(token);
        const verified=await verifyLocalCloudCommit({db:localDB,identity:ownerIdentity,cloudDownloadToken:token,isCurrent:current,requireCoherentSource:true,sourceRoot});
        if(!verified.verified||!current()||(expectedReceipt&&verified.receipt.payloadDigest!==expectedReceipt.payloadDigest))
            return {ok:false,reason:'local-download-recovery-required',committed:expectedReceipt?true:null};
        const receipt=verified.receipt;
        if(JSON.parse(token).reason!=='cloud-download-in-progress'||!confirmedCloudDownloadRevision(token)){
            // Rotate the local fallback generation only after a durable commit,
            // binding the follow-up marker to the same receipt operation ID.
            if(!announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:token,downloadContext,onPublished:v=>{token=v;}}))
                return {ok:false,reason:'local-download-recovery-required',committed:true};
        }
        if(!current()||!confirmedCloudDownloadRevision(token))
            return {ok:false,reason:'local-download-recovery-required',committed:true};
        const afterRotation=await verifyLocalCloudCommit({db:localDB,identity:ownerIdentity,cloudDownloadToken:token,isCurrent:current,requireCoherentSource:true,sourceRoot});
        if(!afterRotation.verified||!current()||!confirmedCloudDownloadRevision(token)||afterRotation.receipt.payloadDigest!==receipt.payloadDigest)
            return {ok:false,reason:'local-download-recovery-required',committed:true};
        // Finalize only the verified local operation. The existing marker
        // fences modern local writers. Old-device/server protection is a
        // separate admission requirement before enabling this candidate.
        const seal=await sealLocalCloudCommit({db:localDB,identity:ownerIdentity,cloudDownloadToken:token,isCurrent:current,requireCoherentSource:true,sourceRoot});
        if(!seal.ok||!current())return {ok:false,reason:'local-download-recovery-required',committed:true};
        const ownerCurrent=()=>admission()&&atomicOwnerCurrent();
        const published=finalizeAtomicCloudDownload(token,ownerCurrent,seal.receipt);
        if(typeof published!=='string')return {ok:false,reason:'local-download-recovery-required',committed:true};
        const confirmation=await confirmCoherentCloudPublication({db:localDB,sealed:seal.receipt,token:published,isOwnerCurrent:ownerCurrent});
        if(!confirmation.ok||!finishConfirmedAtomicCloudDownload(published,ownerCurrent,confirmation.receipt)){
            if(atomicOwnerCurrent()){
                setPrimaryCommitStartupHold({blocked:true,reason:'primary-receipt-pending',localCommitId:seal.receipt.localCommitId});
                retainAtomicDownloadFence(token,undefined,published);
            }
            return {ok:false,reason:'local-download-recovery-required',committed:true};
        }
        reload();
        return {ok:true,committed:true};
    }

    async function applyLockedReplacement() {
        if(!contextCurrent(context))return staleOperation();
        // Fence the complete replacement before the first destructive await.
        // A freshly opened tab must also refuse a backup while the stores may
        // be only partially replaced. If publication fails, nothing was erased.
        let replacementToken;
        const recovering=isCloudDownloadFenced(context.marker);
        const downloadContext={uid:context.auth.expectedUid,owner:context.owner,revision:context.ownerRevision};
        // First publish a non-revision-changing preparation fence. All newer
        // clients stop writing; the atomic financial check/purge cannot race
        // a new ordinary write. A blocker leaves primary data unchanged.
        if (!context.ownerRevision || !announceDatasetReplaced('cloud-download-preparing', { expectedReplacementToken:context.marker,downloadContext,onPublished: token => { replacementToken = token; } })) {
            return {ok:false,reason:'dataset-marker-failed'};
        }
        let purged=false;
        try{purged=await purgeBeforeWipe(replacementToken);}catch(_){}
        if(!contextCurrent(context,replacementToken))return staleOperation(true);
        if(purged!==true){
            advanceDatasetEpoch(recovering?'cloud-download-failed':'cloud-download-cancelled',{expectedReplacementToken:replacementToken});
            return {ok:false,reason:'protected-financial-pending'};
        }
        if(!announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:replacementToken,downloadContext,onPublished:token=>{replacementToken=token;}})){
            return {ok:false,reason:'dataset-marker-failed'};
        }

        // ── 2. Wipe local + aplicar + persistir. Desde acá el guard de wipe (U2)
        //       bloquea todo guardado implícito; si algo falla, endWipe() lo
        //       libera para que la sesión no quede muda hasta el F5. ─────────────
        try {
            const wipeResult = await wipeLocal(()=>contextCurrent(context,replacementToken),replacementToken);
            if(!contextCurrent(context,replacementToken)){endWipe();return staleOperation(true);}
            if (!wipeResult.ok) {
                // JD-F10: el outbox tiene DOS vías de purga (la explícita y el
                // clearAll de IndexedDB, que también vacía mainSyncOutbox). Si
                // AMBAS fallaron, quedó vivo con entradas pre-descarga: continuar
                // significaría que el drenado del próximo login pise la nube
                // recién adoptada. Abortar acá es seguro — el state en memoria
                // aún no se tocó y endWipe reactiva el guardado normal, que
                // re-persiste todo en el próximo save.
                const failedSteps = wipeResult.errors.map(e => e.step);
                // A protected refusal or a wipe which explicitly stopped
                // before either clear cannot rely on the legacy second route.
                const stoppedBeforeClear=wipeResult.stoppedBeforeClear===true||
                    failedSteps.includes('protected-primary-intents');
                const outboxUnpurged = stoppedBeforeClear||(failedSteps.includes('purge-pending-cloud-writes')
                    && failedSteps.includes('clear-indexeddb'));
                if (outboxUnpurged) {
                    console.error('❌ replaceLocalWithCloud: el outbox no pudo purgarse por ninguna vía — se aborta:', wipeResult.errors);
                    // Partial wipe is not a complete dataset; keep file backups
                    // fenced until a successful explicit replacement.
                    advanceDatasetEpoch('cloud-download-failed', { expectedReplacementToken: replacementToken });
                    endWipe();
                    return { ok: false, reason: 'wipe-failed', errors: wipeResult.errors };
                }
                console.warn('⚠️ replaceLocalWithCloud: wipe parcial (se continúa):', wipeResult.errors);
            }

            // Persistencia DIRECTA (no saveApplicationData: está bloqueado por el
            // guard U2, y es correcto — no hay nada que encolar hacia la nube,
            // la nube ES la fuente).
            const replacementGuard={isCurrent:()=>contextCurrent(context,replacementToken),subscribe(onStale){
                const check=()=>{if(!contextCurrent(context,replacementToken))onStale();};
                globalThis.addEventListener?.('storage',check);
                const unsub=FirebaseService.onAuthStateChanged?.(check);
                return ()=>{globalThis.removeEventListener?.('storage',check);if(typeof unsub==='function')unsub();};
            }};
            const persisted=await persistState(prepared,replacementGuard,replacementToken,entityScope);

            if(!contextCurrent(context,replacementToken)){endWipe();return staleOperation(true);}
            if(persisted===false || persisted?.deduplicated>0 || persisted?.orphanWritesSkipped>0)throw new Error('No se confirmó el reemplazo local completo');
            // Only publish the prepared data to the UI after durable success.
            attendance=prepared.attendance;
            stateManager.batchSetState(() => {
                Object.assign(state, cleanCloud);
                state.employees=prepared.employees.map(e=>new Employee(e));
                state.positions=prepared.positions.map(p=>new Position(p));
                state.leaders=prepared.leaders.map(l=>new Leader(l));
                state.attendance = attendance;
                state.settings=prepared.settings;
                invalidateAllStats();
                buildAttendanceIndex();
            });
            advanceDatasetEpoch('full-replace', { expectedReplacementToken: replacementToken });
            if(isCloudDownloadFenced()){endWipe();return {ok:false,reason:'local-download-recovery-required'};}
            reload();
            return { ok: true };
        } catch (error) {
            // JD-F3 (CRÍTICO): en este punto lo local YA está borrado. Quedarse en
            // la sesión reportando un error (contrato viejo) era la peor opción:
            // si el usuario cerraba la pestaña, perdía todo. La recarga con local
            // vacío + sesión activa dispara la re-adopción normal de la nube — la
            // recarga ES la recuperación. endWipe antes por si reload es no-op
            // (tests/entornos raros): la sesión no debe quedar muda.
            if(!contextCurrent(context,replacementToken)){endWipe();return staleOperation(true);}
            console.error('❌ replaceLocalWithCloud: fallo aplicando el reemplazo — se recarga para re-adoptar la nube:', error);
            advanceDatasetEpoch('cloud-download-failed', { expectedReplacementToken: replacementToken });
            endWipe();
            reload();
            return { ok: false, reason: 'apply-failed', error };
        }
    }
}

/**
 * Colecciones del dataset PRINCIPAL — lo que "Subir y Reemplazar" borra y
 * re-sube. Caja chica (projects/cashPeriods/pettyCash) queda FUERA a
 * propósito: tiene su propio ciclo de sync (PettyCashStore) y este flujo no
 * la re-sube — borrarla sin reemplazo sería pérdida de datos en la nube.
 */
export const MAIN_DATA_COLLECTIONS = ['employees', 'positions', 'leaders', 'attendance'];

/**
 * 🛟 JD-F2 (CRÍTICO): respaldo de LO QUE HAY EN LA NUBE antes de destruirla.
 *
 * El "snapshot de seguridad" original hacía createSnapshot(state, ...) — una
 * copia redundante del state LOCAL (lo que se estaba por subir), no de la
 * nube (lo que se estaba por borrar). La promesa "recuperable" era falsa en
 * el caso real: un dispositivo con datos viejos fuerza "Subir y Reemplazar"
 * y los datos buenos de la nube desaparecían sin respaldo restaurable.
 *
 * Lee el estado actual de la nube (doc espejo + entidades per-doc en cuentas
 * migradas + asistencia completa) y lo guarda como snapshot. Nube vacía →
 * skipped (no hay nada que proteger). Una lectura de entidades fallida LANZA:
 * un respaldo incompleto no es un respaldo, y el caller debe abortar.
 *
 * @returns {Promise<{skipped: boolean}>}
 */
export async function snapshotCloudBeforeDestroy(deps = {}) {
    const context=deps.context;
    const assertCurrent=()=>{if(context && !contextCurrent(context))throw new Error("Cambió la cuenta durante el respaldo");};
    assertCurrent();
    const {
        fetchFullState = () => FirebaseService.getFullState(),
        fetchAllAttendance = () => FirebaseService.getAllAttendance({strict:true}),
        loadSettings = () => FirebaseService.getSettings(),
        loadEmployees = () => EmployeeRepository.loadAll({includeDeleted:true}),
        loadPositions = () => PositionRepository.loadAll(),
        loadLeaders = () => LeaderRepository.loadAll(),
        snapshot = (data, type, reason) => FirebaseService.createSnapshot(data, type, reason, {expectedIdentity:context?.auth})
    } = deps;

    const cloud = await fetchFullState();
    assertCurrent();
    const granularSettings=await loadSettings();assertCurrent();
    if (!cloud) {
        // A missing mirror can coexist with granular records (for example,
        // after an interrupted old replacement). It is not proof of emptiness.
        const employees = await loadEmployees(); assertCurrent();
        const positions = await loadPositions(); assertCurrent();
        const leaders = await loadLeaders(); assertCurrent();
        const attendance = await fetchAllAttendance(); assertCurrent();
        if (![employees,positions,leaders].every(Array.isArray)
            || !attendance || typeof attendance !== 'object' || Array.isArray(attendance)) {
            throw new Error('backup-read-failed: missing mirror');
        }
        if(granularSettings!==null || employees.length || positions.length || leaders.length || Object.keys(attendance).length) {
            throw new Error('backup-read-failed: missing mirror with granular data');
        }
        return { skipped: true };
    }

    const sv=cloudSchema(cloud);
    const settings=authoritativeCloudSettings(cloud,granularSettings);
    const granularEmployees=await loadEmployees();assertCurrent();
    const granularPositions=await loadPositions();assertCurrent();
    const granularLeaders=await loadLeaders();assertCurrent();
    if(![granularEmployees,granularPositions,granularLeaders].every(Array.isArray))throw new Error('backup-read-failed: entities');
    // A partially migrated collection may contain additional financial data.
    // Refuse to call its old inline mirror a complete backup.
    if((sv<2&&granularEmployees.length)||(sv<3&&(granularPositions.length||granularLeaders.length)))
        throw new Error('backup-read-failed: incomplete schema migration');
    const employees=sv>=2?granularEmployees:(cloud.employees||[]);
    const positions=sv>=3?granularPositions:(cloud.positions||[]);
    const leaders=sv>=3?granularLeaders:(cloud.leaders||[]);
    if(![employees,positions,leaders].every(Array.isArray))throw new Error('backup-read-failed: legacy entities');
    const rawAttendance=await fetchAllAttendance();assertCurrent();
    const attendance=completeCloudAttendance(cloud,rawAttendance);

    // R2-1: tipo 'pre-restore' (protegido) — con 'auto' este respaldo era
    // borrable por eraseCloudData({alsoSnapshots}) y por 'Borrar Todos los
    // Autos'. Una red de seguridad borrable no es una red de seguridad.
    const id = await snapshot(
        { ...cloud, settings, employees, positions, leaders, attendance },
        'pre-restore',
        'pre-replace-cloud-backup'
    );
    assertCurrent();
    if(context && !id) throw new Error("No se confirmó el respaldo");
    return { skipped: false, ...(id ? {id} : {}) };
}

/**
 * Borra el dataset principal de la nube y lo sustituye por los datos locales
 * — reemplazo REAL, no el merge del flujo viejo (merge:true nunca borraba lo
 * que sólo existía en la nube).
 *
 * Contrato de seguridad (el orden ES el contrato):
 *   1. Snapshot de seguridad — si falla, se aborta: nunca destruir la nube
 *      sin red de seguridad (los snapshots sobreviven al borrado).
 *   2. Purga de pendientes — una entrada stale del outbox drenando DESPUÉS
 *      degradaría el estado recién subido.
 *   3. Borrado acotado a MAIN_DATA_COLLECTIONS + doc espejo.
 *   4. Subida completa (saveFullState empuja entidades per-doc en cuentas
 *      migradas; syncHistory sube todos los días). Sobre nube vacía, el
 *      merge:true interno equivale a un reemplazo limpio.
 *
 * No toca nada local: un fallo en cualquier paso deja lo local intacto y
 * reintentar la operación entera es seguro (idempotente).
 *
 * @param {{
 *   createSafetySnapshot?: () => Promise<*>,
 *   purgePending?: () => Promise<boolean>,
 *   deleteCloud?: (collections: string[]) => Promise<*>,
 *   uploadFullState?: () => Promise<*>,
 *   uploadHistory?: () => Promise<*>
 * }} deps
 * @returns {Promise<{ok: boolean, reason?: string, error?: *}>}
 */
export async function replaceCloudWithLocal(deps = {}) {
    return withDatasetOperationLock(deps,context=>_replaceCloudWithLocal(deps,context),{requireOwner:true,protectFinancialQueue:true,allowPrimaryRebuild:true});
}

async function _replaceCloudWithLocal(deps, context) {
    const {
        captureRead = captureBackupDatasetRead,
        readAttendanceRecords = () => indexedDBService.getAll('attendance'),
        createSafetySnapshot = () => snapshotCloudBeforeDestroy({context}),
        purgePending = () => purgeAllPendingCloudWrites({protectFinancial:true}),
        deleteCloud = (collections) => FirebaseService.deleteCloudData({ collections, expectedIdentity:context.auth,operationId:recovery.id }),
        uploadFullState = (frozenState) => FirebaseService.saveFullState(frozenState,{expectedIdentity:context.auth,operationId:recovery.id}),
        uploadHistory = (frozenAttendance) => FirebaseService.syncHistory(frozenAttendance,{expectedIdentity:context.auth,wholeAccountReplacement:true,operationId:recovery.id})
    } = deps;

    // 🧊 JD-F1 (CRÍTICO): FOTO CONGELADA de lo que se va a subir, capturada
    // ANTES de tocar la nube. deleteCloudData borra los docs per-entidad y
    // los listeners en vivo (EmployeeRepository.subscribe y compañía NO
    // filtran ecos propios) rebotan ese borrado a state.employees = [] antes
    // de que la subida corra — leyendo el state VIVO se subían listas vacías
    // con éxito falso y la nube quedaba vaciada permanentemente.
    // R2-4 (ronda 2): con try/catch propio — el JSON.stringify del state
    // completo es síncrono y un valor no serializable lanzaba ANTES del try
    // de la función; la promesa rechazaba y el caller (sin try/catch) dejaba
    // el loader colgado para siempre en una operación destructiva.
    const sourceSignature=()=>{
        const {lastCloudSavedAt:_,...settings}=state.settings||{};
        return JSON.stringify({employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance,settings,tempAssignments:state.tempAssignments,dayHoursConfig:state.dayHoursConfig});
    };
    let frozen, assertRead, original, initialDurable;
    const durableSignature=records=>JSON.stringify([...records].sort((a,b)=>String(a?.key).localeCompare(String(b?.key))));
    const durableUnchanged=async()=>{const rows=await readAttendanceRecords();assertRead();return durableSignature(rows)===initialDurable;};
    try {
        assertRead = captureRead();
        assertRead();
        const scope=captureEntityProjectScope();
        const records=await readAttendanceRecords();
        assertRead();
        if(!contextCurrent(context))return staleOperation();
        const afterScope=captureEntityProjectScope();
        if(scope.enabled!==afterScope.enabled || scope.defaultProjectId!==afterScope.defaultProjectId)throw new Error('Cambió el catálogo de obras');
        original=sourceSignature();
        initialDurable=durableSignature(records);
        const attendance=mergeBackupAttendance(state.attendance||{},records,scope);
        frozen = JSON.parse(JSON.stringify({
            ...state, attendance,
            snapshots: undefined, isLoadingSnapshots: undefined, currentUser: undefined
        }));
        // H-05 A5: egress local→cloud — exportConfig transitorio nunca a la nube
        sanitizeExportConfig(frozen);
    } catch (error) {
        console.error('❌ replaceCloudWithLocal: no se pudo congelar el estado local — no se tocó la nube:', error);
        return { ok: false, reason: 'freeze-failed', error };
    }

    let backup;
    try {
        backup = await createSafetySnapshot();
        if(!contextCurrent(context))return staleOperation();
        assertRead();
        if(sourceSignature()!==original || !await durableUnchanged() || !contextCurrent(context) || sourceSignature()!==original)return {ok:false,reason:'source-changed'};
    } catch (error) {
        console.error('❌ replaceCloudWithLocal: snapshot de seguridad falló — se aborta sin tocar la nube:', error);
        return { ok: false, reason: 'snapshot-failed', error };
    }

    let recovery;
    const uid=context.auth.expectedUid;
    try{
        if(!contextCurrent(context))return staleOperation();
        recovery=beginCloudOperationRecovery(uid,{kind:'replace',snapshotId:backup?.id??null});
    }catch(error){return {ok:false,reason:'recovery-record-failed',error};}
    try {
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        const purged=await purgePending();
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        if(purged===false)return {ok:false,reason:'purge-failed',needsRecovery:true};
    } catch (error) {
        // La purga legacy no puede fallar; el outbox reporta con boolean. Un
        // throw acá sería excepcional — mejor abortar que arriesgar un drain
        // stale sobre la nube recién reemplazada.
        console.error('❌ replaceCloudWithLocal: purga de pendientes falló:', error);
        return { ok: false, reason: 'purge-failed', error,needsRecovery:true };
    }

    try {
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        assertRead();
        if(sourceSignature()!==original || !await durableUnchanged() || !contextCurrent(context) || sourceSignature()!==original)return {ok:false,reason:'source-changed',needsRecovery:true};
        recovery=advanceCloudOperationRecovery(uid,recovery,'delete');
        if(await deleteCloud(MAIN_DATA_COLLECTIONS)===false)throw new Error('No se confirmó el borrado');
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
    } catch (error) {
        console.error('❌ replaceCloudWithLocal: borrado de nube falló — no se sube nada sobre un borrado a medias:', error);
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        return { ok: false, reason: 'delete-failed', error,needsRecovery:true,snapshotId:backup?.id??null };
    }

    try {
        recovery=advanceCloudOperationRecovery(uid,recovery,'upload-state');
        if(await uploadFullState(frozen)===false)throw new Error('No se confirmó la subida principal');
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        recovery=advanceCloudOperationRecovery(uid,recovery,'upload-history');
        if(await uploadHistory(frozen.attendance || {})===false)throw new Error('No se confirmó el historial');
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        if(sourceSignature()!==original || !await durableUnchanged() || !contextCurrent(context) || sourceSignature()!==original)return {ok:false,reason:'source-changed-partial',needsRecovery:true,snapshotId:backup?.id??null};
        if(!clearPrimaryEraseHoldAfterVerifiedReplacement(uid,recovery))return {ok:false,reason:'recovery-record-failed',needsRecovery:true};
        if(!finishCloudOperationRecovery(uid,recovery)||!adoptCloudOperationEpoch(uid,recovery.id))return {ok:false,reason:'recovery-record-failed',needsRecovery:true};
        return { ok: true };
    } catch (error) {
        console.error('❌ replaceCloudWithLocal: la subida falló — tus datos locales están intactos; reintentá la operación:', error);
        if(!contextCurrent(context))return staleOperation(true,backup?.id);
        return { ok: false, reason: 'upload-failed', error,needsRecovery:true,snapshotId:backup?.id??null };
    }
}

/**
 * Borra únicamente los datos principales de la nube.
 *
 * Agujeros del flujo viejo que este contrato cierra:
 *   - Sin purga previa, los pendientes del outbox/colas legacy drenaban en
 *     el próximo save/online/login y RE-CREABAN datos en la nube recién
 *     borrada ("la nube no se borra de verdad").
 *   - No ofrecía pausar la subida — sin pausa, el
 *     próximo guardado ordinario re-sube el estado local completo (por
 *     diseño del save loop; la UI debe decirlo y ofrecer la pausa).
 *
 * @param {{alsoSnapshots?: boolean, pauseUpload?: boolean}} options
 * @param {{
 *   purgePending?: () => Promise<boolean>,
 *   deleteCloud?: () => Promise<*>,
 *   deleteSnapshotsOfType?: (type: string) => Promise<*>,
 *   pauseUpload?: () => void
 * }} deps
 * @returns {Promise<{ok: boolean, reason?: string, error?: *, deleted?: number}>}
 */
export async function eraseCloudData(options = {}, deps = {}) {
    if(options.alsoSnapshots)return {ok:false,reason:'unsupported-snapshot-delete'};
    return withDatasetOperationLock(deps,context=>_eraseCloudData(options,deps,context),{requireOwner:true,protectFinancialQueue:true});
}

async function _eraseCloudData(options, deps, context) {
    const {
        purgePending = () => purgeAllPendingCloudWrites({protectFinancial:true}),
        deleteCloud = () => FirebaseService.deleteCloudData({collections:MAIN_DATA_COLLECTIONS,expectedIdentity:context.auth,operationId:recovery.id}),
        pauseUpload = () => pauseCloudUpload('Nube borrada por el usuario.')
    } = deps;

    // Purga PRIMERO: un flush disparado durante el borrado (online/login)
    // subiría pendientes viejos a la nube recién vaciada.
    let recovery;
    const uid=context.auth.expectedUid;
    try{
        if(!contextCurrent(context))return staleOperation();
        recovery=beginCloudOperationRecovery(uid,{kind:'erase'});
    }catch(error){return {ok:false,reason:'recovery-record-failed',error};}
    try {
        if(!contextCurrent(context))return staleOperation(true);
        const purged=await purgePending();
        if(!contextCurrent(context))return staleOperation(true);
        if(purged===false)return {ok:false,reason:'purge-failed',needsRecovery:true};
    } catch (error) {
        console.error('❌ eraseCloudData: purga de pendientes falló:', error);
        return { ok: false, reason: 'purge-failed', error,needsRecovery:true };
    }

    // JD-F8: la pausa va ANTES del borrado, no después. El borrado recorre
    // hasta 7 colecciones (getDocs + batches — puede tardar segundos); con la
    // pausa al final, un guardado concurrente en esa ventana re-subía el
    // mirror y repoblaba la nube recién vaciada. Si el borrado luego falla,
    // la pausa QUEDA puesta: es el estado más seguro tras una operación
    // destructiva fallida, y reanudar es un click.
    if (options.pauseUpload) {
        try {
            if(await pauseUpload()===false)return {ok:false,reason:'pause-failed',needsRecovery:true};
        } catch (error) { return {ok:false,reason:'pause-failed',error,needsRecovery:true}; }
    }

    let deleted;
    try {
        if(!contextCurrent(context))return staleOperation(true);
        recovery=advanceCloudOperationRecovery(uid,recovery,'delete');
        const r = await deleteCloud();
        if(r===false)throw new Error('No se confirmó el borrado');
        if(!contextCurrent(context))return staleOperation(true);
        deleted = r?.deleted;
    } catch (error) {
        console.error('❌ eraseCloudData: borrado de nube falló:', error);
        if(!contextCurrent(context))return staleOperation(true);
        return { ok: false, reason: 'delete-failed', error,needsRecovery:true };
    }

    // Snapshots, payroll history and Caja Chica are deliberately outside
    // the primary erase path. Their deletion requires a separate workflow.
    if(!finishCloudOperationRecovery(uid,recovery)||!adoptCloudOperationEpoch(uid,recovery.id))return {ok:false,reason:'recovery-record-failed',needsRecovery:true};
    return { ok: true, deleted };
}

export default { replaceLocalWithCloud, replaceCloudWithLocal, eraseCloudData, snapshotCloudBeforeDestroy, MAIN_DATA_COLLECTIONS };
