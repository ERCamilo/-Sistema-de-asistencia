/**
 * 🧷 CrossTabDatasetGuard.js (M2, dos pestañas)
 *
 * La época del dataset (PersistenceService) protege los guardados en vuelo de
 * ESTA pestaña. Otra pestaña abierta antes de una restauración conserva en
 * memoria el estado anterior: al guardar (debounce, pagehide) o al subir con la
 * sesión recuperada pisaría lo restaurado en IndexedDB y en la nube.
 *
 * Cada reemplazo completo del dataset (FILE, FULL, restauración desconectada,
 * reparación de propiedad) se anuncia por localStorage. Las demás pestañas
 * bloquean sus guardados implícitos y recargan desde lo restaurado. Lo mismo
 * si otra pestaña resolvió la decisión de «restauración desconectada» mientras
 * aquí seguía abierto el diálogo.
 */

import {hasVersionedSourceMarker,readVersionedSourceMarker,readMigratedSourceMarkerForLab} from './PrimaryVersionedSourceProof.js';

export const DATASET_REPLACED_LS_KEY = 'asistencia_dataset_replaced_v1';
const LOCAL_WIPE_REVISION_KEY='asistencia_local_wipe_revision_v1';
const CLOUD_DOWNLOAD_REVISION_KEY='asistencia_cloud_download_revision_v1';

const TAB_ID_KEY = Symbol.for('sa.crossTabDatasetGuard.tabId');
const tabId = globalThis[TAB_ID_KEY]
    || (globalThis[TAB_ID_KEY] = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

export function currentTabId() {
    return tabId;
}

export function readDatasetReplacement() {
    try { return globalThis.localStorage?.getItem(DATASET_REPLACED_LS_KEY) ?? null; }
    catch (_) { return undefined; }
}

/** A marker must be established at dataset load; absence is never proof of
 * continuity. A pending replacement blocks even newly loaded tabs. */
function hasValidReplacementToken(raw) {
    const info = parse(raw);
    return !!info && typeof info.tab === 'string' && !!info.tab
        && typeof info.nonce === 'string' && !!info.nonce
        && typeof info.reason === 'string' && Number.isFinite(info.at);
}

const IN_PROGRESS_REASONS=['replace-in-progress','local-wipe-in-progress','cloud-download-in-progress','cloud-download-preparing'];
const CLOUD_DOWNLOAD_REASONS=['cloud-download-preparing','cloud-download-in-progress','cloud-download-failed'];
export function isCloudDownloadFenced(raw=readDatasetReplacement()){
    return hasValidReplacementToken(raw)&&CLOUD_DOWNLOAD_REASONS.includes(parse(raw).reason);
}
export function cloudDownloadFenceOwner(raw=readDatasetReplacement()){
    return isCloudDownloadFenced(raw)?parse(raw).downloadContext?.uid??null:null;
}
export function cloudDownloadFenceMatches(raw,context){
    if(!isCloudDownloadFenced(raw))return false;
    const owner=parse(raw).downloadContext;
    return !!owner&&owner.uid===context?.auth?.expectedUid&&owner.owner===context.owner&&owner.revision===context.ownerRevision;
}
const LOCAL_WIPE_FENCE_REASONS=['local-wipe-in-progress','local-wipe-failed'];
export function isFencedLocalWipe(raw) {
    return hasValidReplacementToken(raw)&&LOCAL_WIPE_FENCE_REASONS.includes(parse(raw).reason);
}
function readCloudDownloadRevision(storage,raw){
    try{
        const target=storage??globalThis.localStorage;
        const replacement=raw===undefined?readDatasetReplacement():raw;
        return target?.getItem(CLOUD_DOWNLOAD_REVISION_KEY)||parse(replacement)?.cloudDownloadRevision||null;
    }catch(_){return undefined;}
}
// Session storage survives a page reload. Unlike the permissive runtime
// reader, an emergency copy needs proof that the separate download revision
// and the ready marker agree; an interrupted publication is not "no download".
export function currentStableCloudDownloadRevision(storage){
    try{
        storage=storage??globalThis.localStorage;
        if(!storage)return undefined;
        const marker=storage.getItem(DATASET_REPLACED_LS_KEY),revision=storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY);
        if(storage.getItem(DATASET_REPLACED_LS_KEY)!==marker||storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY)!==revision)return undefined;
        if(marker===null&&revision===null)return null;
        if(!isDatasetReplacementReady(marker))return undefined;
        const markerRevision=parse(marker).cloudDownloadRevision??null;
        if(revision===null&&markerRevision===null)return null;
        return typeof revision==='string'&&revision.length>0&&revision===markerRevision?revision:undefined;
    }catch(_){return undefined;}
}
// The separate generation key is authoritative for loaded older tabs. A
// marker alone cannot prove rotation if its second storage write failed.
export function confirmedCloudDownloadRevision(raw,storage=globalThis.localStorage){
    try{
        const info=parse(raw);
        if(!hasValidReplacementToken(raw)||!['cloud-download-in-progress','full-replace'].includes(info.reason)||
            typeof info.cloudDownloadRevision!=='string'||!info.cloudDownloadRevision||
            storage.getItem(DATASET_REPLACED_LS_KEY)!==raw||
            storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY)!==info.cloudDownloadRevision)return null;
        return info.cloudDownloadRevision;
    }catch(_){return null;}
}

// A failed final marker publication may leave no readable marker. Restore
// only our exact previous fence, never a valid competing operation, and only
// while its separately published generation is still the verified one.
export function retainAtomicDownloadFence(raw,storage=globalThis.localStorage,expectedReadyToken){
    try{
        const info=parse(raw);
        if(!isCloudDownloadFenced(raw)||info.reason!=='cloud-download-in-progress'||
            typeof info.cloudDownloadRevision!=='string'||!info.cloudDownloadRevision||
            storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY)!==info.cloudDownloadRevision)return false;
        const current=storage.getItem(DATASET_REPLACED_LS_KEY);
        if(current===raw)return true;
        if(hasValidReplacementToken(current)&&!matchesOwnUnconfirmedReady(current,expectedReadyToken,info,storage))return false;
        storage.setItem(DATASET_REPLACED_LS_KEY,raw);
        return storage.getItem(DATASET_REPLACED_LS_KEY)===raw;
    }catch(_){return false;}
}

// A failed no-op cancellation may leave the preparing marker unreadable.
// Restore only the exact proven preparation while its original physical
// generation is still present; never replace a valid competing marker.
export function retainPrimaryPreparationFence(raw,storage){
    try{
        storage=storage??globalThis.localStorage;
        const info=parse(raw),bound=info?.downloadContext;
        if(!isCloudDownloadFenced(raw)||info.reason!=='cloud-download-preparing'||info.downloadRecovering===true||
            bound?.sourceRequired!==true||!bound.localCommitId||!/^[a-f0-9]{64}$/.test(bound.preparationDigest||'')||
            storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY)!==(info.cloudDownloadRevision??null))return false;
        const current=storage.getItem(DATASET_REPLACED_LS_KEY);
        if(current===raw)return true;
        if(hasValidReplacementToken(current))return false;
        storage.setItem(DATASET_REPLACED_LS_KEY,raw);
        return storage.getItem(DATASET_REPLACED_LS_KEY)===raw;
    }catch(_){return false;}
}

// Startup may discover a durable local commit receipt even when localStorage
// lost its marker. Block implicit writes until the receipt is reviewed.
let primaryCommitStartupHold=null;
export function setPrimaryCommitStartupHold(review){
    primaryCommitStartupHold=review?.blocked?Object.freeze({
        reason:review.reason||'primary-receipt-pending',
        localCommitId:typeof review.localCommitId==='string'?review.localCommitId:null
    }):null;
}
export function getPrimaryCommitStartupHold(){return primaryCommitStartupHold;}

// Read-only or restorative startup check; never replace a valid competing
// marker. The caller already matched the receipt to the local owner.
function matchesOwnUnconfirmedReady(current,expectedReadyToken,fenced,storage){
    const info=parse(current);
    return typeof expectedReadyToken==='string'&&current===expectedReadyToken&&isDatasetReplacementReady(current)&&
        info.reason==='full-replace'&&typeof fenced.downloadContext?.localCommitId==='string'&&
        info.atomicCommitId===fenced.downloadContext.localCommitId&&
        confirmedCloudDownloadRevision(current,storage)===fenced.cloudDownloadRevision;
}
export function restoreReceiptStartupFence(raw,expectedRevision,storage=globalThis.localStorage,expectedReadyToken){
    try{
        const info=parse(raw);
        if(!isCloudDownloadFenced(raw)||!['cloud-download-preparing','cloud-download-in-progress'].includes(info.reason)||
            (info.cloudDownloadRevision??null)!==expectedRevision||
            storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY)!==expectedRevision)return false;
        const marker=storage.getItem(DATASET_REPLACED_LS_KEY);
        if(marker===raw)return true;
        if(hasValidReplacementToken(marker)&&!matchesOwnUnconfirmedReady(marker,expectedReadyToken,info,storage))return false;
        storage.setItem(DATASET_REPLACED_LS_KEY,raw);
        return storage.getItem(DATASET_REPLACED_LS_KEY)===raw;
    }catch(_){return false;}
}

const cloudDownloadBootRevision=readCloudDownloadRevision();
export function isCloudDownloadStale(){
    const raw=readDatasetReplacement();
    return !!primaryCommitStartupHold||isCloudDownloadFenced(raw)||readCloudDownloadRevision(undefined,raw)!==cloudDownloadBootRevision;
}
export function ownsActiveCloudDownload(token){
    const raw=readDatasetReplacement(),info=parse(raw);
    return typeof token==='string'&&raw===token&&isCloudDownloadFenced(raw)
        &&['cloud-download-preparing','cloud-download-in-progress'].includes(info.reason)&&info.tab===tabId
        &&readCloudDownloadRevision(undefined,raw)===(info.cloudDownloadRevision??null);
}
// A dedicated opaque reset revision survives subsequent replacements and
// prevents an already-loaded tab from rejoining a newly wiped dataset even
// if its storage-event callback was delayed. No record or owner ID is stored.
function readLocalWipeRevision(storage,raw) {
    try{
        const target=storage??globalThis.localStorage;
        const replacement=raw===undefined?readDatasetReplacement():raw;
        return target?.getItem(LOCAL_WIPE_REVISION_KEY) || parse(replacement)?.localWipeRevision || null;
    }catch(_){return undefined;}
}
export function currentLocalWipeRevision(){return readLocalWipeRevision();}
const localWipeBootMarker=readDatasetReplacement();
const localWipeBootRevision=readLocalWipeRevision(undefined,localWipeBootMarker);
const bootedDuringLocalWipe=isFencedLocalWipe(localWipeBootMarker);
// Keys are chosen from the page's immutable boot revision, before any
// serialization or await. A late write can only touch its own generation;
// the new dataset never reads a previous generation's shared fallback.
export function localWipeRevisionForPage(){return localWipeBootRevision;}
const WIPE_KEY_SUFFIX=':wipe:';
const DOWNLOAD_KEY_SUFFIX=':download:';
export function localStorageKeyForRevision(base,revision=localWipeBootRevision){
    if(revision===undefined)throw Error('No se pudo verificar la revisión local');
    if(cloudDownloadBootRevision===undefined)throw Error('No se pudo verificar la revisión de descarga');
    const resetKey=revision===null?base:base+WIPE_KEY_SUFFIX+encodeURIComponent(revision);
    return cloudDownloadBootRevision===null?resetKey:resetKey+DOWNLOAD_KEY_SUFFIX+encodeURIComponent(cloudDownloadBootRevision);
}
function storageFamilyKeys(base,storage){
    const keys=[];
    for(let i=0;i<storage.length;i++){
        const key=storage.key(i);
        if(key===base||key?.startsWith(base+WIPE_KEY_SUFFIX)||key?.startsWith(base+DOWNLOAD_KEY_SUFFIX)||key?.startsWith(base+':cloud:'))keys.push(key);
    }
    return keys;
}
export function localStorageFamilyIsEmpty(base,storage=globalThis.localStorage){
    return storageFamilyKeys(base,storage).length===0;
}
export function clearLocalStorageRevision(base,{explicitLocalWipe=false,cloudDownloadToken,storage=globalThis.localStorage}={}){
    // Removing every old generation is reserved for a user-confirmed full
    // wipe holding its durable fence. An ordinary old tab can never remove
    // the successor key even if the fence changes at removeItem.
    if(explicitLocalWipe&&ownsActiveLocalWipe()){
        for(const key of storageFamilyKeys(base,storage)){
            if(!ownsActiveLocalWipe())return false;
            storage.removeItem(key);
        }
        return ownsActiveLocalWipe()&&localStorageFamilyIsEmpty(base,storage);
    }
    assertLocalWipeCurrent({cloudDownloadToken});
    const key=localStorageKeyForRevision(base);
    storage.removeItem(key);
    return !isLocalWipeGenerationStale()&&(!isCloudDownloadStale()||ownsActiveCloudDownload(cloudDownloadToken))&&storage.getItem(key)===null;
}

export function isLocalWipeGenerationStale(){
    const raw=readDatasetReplacement();
    return bootedDuringLocalWipe || isFencedLocalWipe(raw) || readLocalWipeRevision(undefined,raw)!==localWipeBootRevision;
}
export function ownsActiveLocalWipe(){
    const raw=readDatasetReplacement(),info=parse(raw);
    try{return isFencedLocalWipe(raw)&&info.reason==='local-wipe-in-progress'&&info.tab===tabId&&
        !!info.localWipeRevision&&globalThis.localStorage.getItem(LOCAL_WIPE_REVISION_KEY)===info.localWipeRevision;}
    catch(_){return false;}
}
export function canBeginExplicitLocalWipe(){
    const raw=readDatasetReplacement(),info=parse(raw);
    if(raw===undefined||isCloudDownloadStale()&&!isCloudDownloadFenced(raw))return false;
    if(!isLocalWipeGenerationStale())return true;
    // A stale tab after a completed reset has no authority to delete its
    // successor dataset. Only the tab owning a still-pending reset, or a
    // newly loaded page observing that same pending generation, can retry.
    return isFencedLocalWipe(raw)&&(info.tab===tabId||
        (bootedDuringLocalWipe && readLocalWipeRevision(undefined,raw)===localWipeBootRevision));
}
export function assertLocalWipeCurrent({explicitLocalWipe=false,cloudDownloadToken}={}){
    if(isCloudDownloadStale()&&!ownsActiveCloudDownload(cloudDownloadToken))
        throw Object.assign(new Error('La descarga local está incompleta o cambió en otra pestaña. Revisa la recuperación.'),{code:'stale-intent'});
    if(isLocalWipeGenerationStale()&&!(explicitLocalWipe&&ownsActiveLocalWipe()))
        throw Object.assign(new Error('Los datos locales se están borrando o cambiaron en otra pestaña. Recarga antes de continuar.'),{code:'stale-intent'});
}

// IDB serializes a reset against already-open write transactions. Recheck
// after opening so a transaction admitted on an obsolete generation cannot
// start after the reset's clear transaction completed.
export function assertLocalWipeTransaction(tx,options){
    try{assertLocalWipeCurrent(options);}catch(error){try{tx.abort();}catch(_){}throw error;}
}
// A legacy emergency copy belongs to a pre-reset dataset. Tag newly saved
// fallbacks in the same JSON record so a read never adopts an older revision.
const FALLBACK_REVISION_FIELD='__saLocalWipeRevision';
const FALLBACK_DOWNLOAD_FIELD='__saCloudDownloadRevision';
export function tagLocalFallback(serialized,revision){
    if(revision===undefined)throw Error('No se pudo verificar la revisión local');
    if(cloudDownloadBootRevision===undefined)throw Error('No se pudo verificar la revisión de descarga');
    if(revision===null&&cloudDownloadBootRevision===null)return serialized;
    const data=JSON.parse(serialized);
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Formato de respaldo local inválido');
    return JSON.stringify({...data,[FALLBACK_REVISION_FIELD]:revision,[FALLBACK_DOWNLOAD_FIELD]:cloudDownloadBootRevision});
}
export function decodeLocalFallback(serialized){
    if(isLocalWipeGenerationStale()||isCloudDownloadStale())return null;
    const data=JSON.parse(serialized),revision=currentLocalWipeRevision();
    if(revision===undefined||(data?.[FALLBACK_REVISION_FIELD]??null)!==revision||(data?.[FALLBACK_DOWNLOAD_FIELD]??null)!==cloudDownloadBootRevision)return null;
    if(data&&typeof data==='object'){delete data[FALLBACK_REVISION_FIELD];delete data[FALLBACK_DOWNLOAD_FIELD];}
    return data;
}

export function isFencedReplacement(raw) {
    return hasValidReplacementToken(raw) && ['replace-in-progress', 'replace-failed',...LOCAL_WIPE_FENCE_REASONS,...CLOUD_DOWNLOAD_REASONS].includes(parse(raw).reason);
}

export function isDatasetReplacementReady(raw) {
    return hasValidReplacementToken(raw) && !isFencedReplacement(raw);
}

export function ensureDatasetReplacement() {
    const raw = readDatasetReplacement();
    if (hasValidReplacementToken(raw)) return raw;
    announceDatasetReplaced('initialize');
    return readDatasetReplacement();
}

/** Anuncia a las otras pestañas que el dataset local fue reemplazado. Nunca lanza. */
export function announceDatasetReplaced(reason='replace',options={}){
    return announceReplacement(reason,options,false);
}
// Explicit lab-only marker transition. This is never a durable publication
// authorization; the local commit capability and receipt must confirm it.
export function announceMigratedDatasetReadyForLab(options={}){
    try{
        const storage=options.storage??globalThis.localStorage,raw=storage.getItem(DATASET_REPLACED_LS_KEY),info=parse(raw),hold=getPrimaryCommitStartupHold();
        if(typeof options.expectedReplacementToken!=='string'||raw!==options.expectedReplacementToken||!isCloudDownloadFenced(raw)||
            info.reason!=='cloud-download-in-progress'||!readMigratedSourceMarkerForLab(info.downloadContext)||
            hold?.reason!=='primary-migrated-publication-pending'||typeof info.downloadContext.localCommitId!=='string'||
            hold.localCommitId!==info.downloadContext.localCommitId||!confirmedCloudDownloadRevision(raw,storage))return false;
        return announceReplacement('full-replace',{...options,storage},true);
    }catch(_){return false;}
}
function announceReplacement(reason='replace',{storage,now=Date.now(),onPublished,expectedReplacementToken,downloadContext}={},migrationLab=false){
    let previous, publishedFence=false;
    try {
        storage=storage??globalThis.localStorage;
        if(!storage)return false;
        previous = storage.getItem(DATASET_REPLACED_LS_KEY);
        // Only the operation holding the particular fence may finalize it.
        // A new explicitly locked replacement can recover a failed fence.
        if (expectedReplacementToken !== undefined && previous !== expectedReplacementToken) return false;
        // A partial explicit reset may only be retried by the explicit reset
        // itself, not released by a main-only restore that preserves other stores.
        if (isFencedLocalWipe(previous) && reason === 'replace-in-progress') return false;
        if(!isCloudDownloadFenced(previous)&&readCloudDownloadRevision(storage,previous)!==cloudDownloadBootRevision)return false;
        if(isCloudDownloadFenced(previous)){
            // Only a specifically verified cloud download can retry or close
            // its fence. Generic file restore and ordinary reset must not
            // silently bless a partially adopted dataset.
            if(expectedReplacementToken!==previous || !['cloud-download-preparing','cloud-download-in-progress','cloud-download-failed','cloud-download-cancelled','full-replace'].includes(reason))return false;
            if(reason==='cloud-download-cancelled'&&(parse(previous).reason!=='cloud-download-preparing'||parse(previous).downloadRecovering===true))return false;
            const bound=parse(previous).downloadContext;
            // A versioned preparation can only be cancelled by the checked
            // no-op recovery path, which restores its exact prior marker.
            if(reason==='cloud-download-cancelled'&&hasVersionedSourceMarker(bound))return false;
            if(['cloud-download-preparing','cloud-download-in-progress'].includes(reason) && JSON.stringify(downloadContext)!==JSON.stringify(bound))return false;
            if(reason==='cloud-download-failed')downloadContext=bound;
        }
        if(['cloud-download-preparing','cloud-download-in-progress'].includes(reason)&&(!downloadContext?.uid||!downloadContext.revision))return false;
        if(reason==='cloud-download-failed'&&!isCloudDownloadFenced(previous))return false;
        if(isFencedLocalWipe(previous)&&['cloud-download-preparing','cloud-download-in-progress'].includes(reason))return false;
        if (isFencedReplacement(previous) && !IN_PROGRESS_REASONS.includes(reason)
            && expectedReplacementToken !== previous) return false;
        const nonce=Math.random().toString(36).slice(2);
        const cloudDownloadRevision=reason==='cloud-download-in-progress'?tabId+':'+nonce:readCloudDownloadRevision(storage,previous);
        const localWipeRevision=reason==='local-wipe-in-progress' ? tabId+':'+nonce : readLocalWipeRevision(storage,previous);
        // Bind completion to the sealed receipt's operation. Ordinary same-
        // generation marker updates carry the binding; a new cloud download
        // or full local wipe must start without a predecessor's binding.
        const previousInfo=parse(previous);
        const sameDownloadRevision=(previousInfo?.cloudDownloadRevision??null)===(cloudDownloadRevision??null);
        // A new preparation has not changed the generation or written a
        // receipt. Carry the prior completed binding separately, so only a
        // proven no-op cancellation can restore it; never use it for a new
        // generation or its successful publication.
        const previousCompleted=reason==='cloud-download-preparing'&&sameDownloadRevision
            ? (isDatasetReplacementReady(previous)?previousInfo?.atomicCommitId
                : previousInfo?.reason==='cloud-download-preparing'&&previousInfo.downloadRecovering!==true
                    ? previousInfo?.previousAtomicCommitId:null)
            : null;
        const atomicCommitId=reason==='cloud-download-cancelled'&&sameDownloadRevision&&
            previousInfo?.reason==='cloud-download-preparing'&&previousInfo.downloadRecovering!==true
            ? previousInfo.previousAtomicCommitId
            : reason==='full-replace'&&isCloudDownloadFenced(previous)
                ? previousInfo?.downloadContext?.localCommitId
                : (!CLOUD_DOWNLOAD_REASONS.includes(reason)&&!LOCAL_WIPE_FENCE_REASONS.includes(reason)&&
                    reason!=='local-wipe-complete'&&sameDownloadRevision
                    ? previousInfo?.atomicCommitId:null);
        // A full publication originating in an explicitly versioned
        // fence carries the exact source identity; old ready markers remain
        // unchanged. The durable receipt is still needed for confirmation.
        let versionedSource=null;
        if(reason==='full-replace'&&isCloudDownloadFenced(previous)&&hasVersionedSourceMarker(previousInfo?.downloadContext)){
            versionedSource=(migrationLab?readMigratedSourceMarkerForLab:readVersionedSourceMarker)(previousInfo.downloadContext);
            if(!versionedSource)return false;
        }
        if(migrationLab&&!versionedSource)return false;
        const token = JSON.stringify({
            at: now,
            tab: tabId,
            reason: String(reason || 'replace'),
            nonce,
            ...(localWipeRevision?{localWipeRevision}:{}),
            ...(cloudDownloadRevision?{cloudDownloadRevision}:{}),
            ...(typeof atomicCommitId==='string'&&atomicCommitId?{atomicCommitId}:{}),
            ...(versionedSource?{versionedSource}:{}),
            ...(typeof previousCompleted==='string'&&previousCompleted?{previousAtomicCommitId:previousCompleted}:{}),
            ...(downloadContext&&CLOUD_DOWNLOAD_REASONS.includes(reason)?{downloadContext,downloadRecovering:isCloudDownloadFenced(previous)&&(parse(previous).reason!=='cloud-download-preparing'||parse(previous).downloadRecovering===true)}:{})
        });
        storage.setItem(DATASET_REPLACED_LS_KEY, token);
        if(CLOUD_DOWNLOAD_REASONS.includes(reason)&&storage.getItem(DATASET_REPLACED_LS_KEY)!==token)return false;
        if(reason==='cloud-download-in-progress'){
            publishedFence=true;
            storage.setItem(CLOUD_DOWNLOAD_REVISION_KEY,cloudDownloadRevision);
            if(storage.getItem(CLOUD_DOWNLOAD_REVISION_KEY)!==cloudDownloadRevision)return false;
        }
        // Publish the full fence first, then persist its revision separately
        // before giving the caller permission to start destructive work.
        if(reason==='local-wipe-in-progress'){
            publishedFence=true;
            storage.setItem(LOCAL_WIPE_REVISION_KEY,localWipeRevision);
            if(storage.getItem(LOCAL_WIPE_REVISION_KEY)!==localWipeRevision)return false;
        }
        onPublished?.(token);
        return true;
    } catch (_) {
        // Quota may forbid the new token. Remove the old evidence instead
        // of letting another tab certify a replacement using a stale token.
        // Never remove the active/failed fence: after a destructive failure
        // a fresh tab must still see it even if quota prevents final publication.
        if (!publishedFence && !isFencedReplacement(previous)) {
            try { storage.removeItem(DATASET_REPLACED_LS_KEY); } catch (_) {}
        }
        return false;
    }
}

function parse(raw) {
    try {
        const value = JSON.parse(raw);
        return value && typeof value === 'object' ? value : null;
    } catch (_) {
        return null;
    }
}

/**
 * Escucha los anuncios de otras pestañas.
 * @param {{ win?: Window, onReplaced: (info) => void,
 *           onReplacing?: (info) => void, detachedKey?: string, isDetachedDecisionPending?: () => boolean,
 *           onDetachedDecidedElsewhere?: () => void }} options
 * @returns {() => void} desuscribir
 */
export function installCrossTabDatasetGuard({
    win = globalThis.window,
    onReplaced,
    onReplacing = onReplaced,
    detachedKey = null,
    isDetachedDecisionPending = () => false,
    onDetachedDecidedElsewhere = null
} = {}) {
    if (!win || typeof win.addEventListener !== 'function') return () => {};
    const listener = (event) => {
        if (event?.key === DATASET_REPLACED_LS_KEY) {
            const info = parse(event.newValue);
            if (info && info.tab !== tabId) {
                if (isFencedReplacement(event.newValue)) {
                    if (typeof onReplacing === 'function') onReplacing(info);
                } else if (typeof onReplaced === 'function') onReplaced(info);
            }
            // Removal of an established token means the new generation could
            // not be published. The browser only delivers this to other tabs.
            if (!event.newValue && hasValidReplacementToken(event.oldValue)
                && typeof onReplaced === 'function') {
                onReplaced({ reason: 'replacement-marker-invalidated' });
            }
            return;
        }
        if (detachedKey && event?.key === detachedKey && !event.newValue
            && isDetachedDecisionPending() && typeof onDetachedDecidedElsewhere === 'function') {
            onDetachedDecidedElsewhere();
        }
    };
    win.addEventListener('storage', listener);
    return () => win.removeEventListener('storage', listener);
}

export default {
    DATASET_REPLACED_LS_KEY,
    currentTabId,
    announceDatasetReplaced,
    installCrossTabDatasetGuard
};
