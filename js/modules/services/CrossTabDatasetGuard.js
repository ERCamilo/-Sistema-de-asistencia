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

export const DATASET_REPLACED_LS_KEY = 'asistencia_dataset_replaced_v1';
const LOCAL_WIPE_REVISION_KEY='asistencia_local_wipe_revision_v1';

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

const IN_PROGRESS_REASONS=['replace-in-progress','local-wipe-in-progress'];
const LOCAL_WIPE_FENCE_REASONS=['local-wipe-in-progress','local-wipe-failed'];
export function isFencedLocalWipe(raw) {
    return hasValidReplacementToken(raw)&&LOCAL_WIPE_FENCE_REASONS.includes(parse(raw).reason);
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
export function localStorageKeyForRevision(base,revision=localWipeBootRevision){
    if(revision===undefined)throw Error('No se pudo verificar la revisión local');
    return revision===null?base:base+WIPE_KEY_SUFFIX+encodeURIComponent(revision);
}
function storageFamilyKeys(base,storage){
    const keys=[];
    for(let i=0;i<storage.length;i++){
        const key=storage.key(i);
        if(key===base||key?.startsWith(base+WIPE_KEY_SUFFIX))keys.push(key);
    }
    return keys;
}
export function localStorageFamilyIsEmpty(base,storage=globalThis.localStorage){
    return storageFamilyKeys(base,storage).length===0;
}
export function clearLocalStorageRevision(base,{explicitLocalWipe=false,storage=globalThis.localStorage}={}){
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
    assertLocalWipeCurrent();
    const key=localStorageKeyForRevision(base);
    storage.removeItem(key);
    return !isLocalWipeGenerationStale()&&storage.getItem(key)===null;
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
    if(raw===undefined)return false;
    if(!isLocalWipeGenerationStale())return true;
    // A stale tab after a completed reset has no authority to delete its
    // successor dataset. Only the tab owning a still-pending reset, or a
    // newly loaded page observing that same pending generation, can retry.
    return isFencedLocalWipe(raw)&&(info.tab===tabId||
        (bootedDuringLocalWipe && readLocalWipeRevision(undefined,raw)===localWipeBootRevision));
}
export function assertLocalWipeCurrent({explicitLocalWipe=false}={}){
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
export function tagLocalFallback(serialized,revision){
    if(revision===undefined)throw Error('No se pudo verificar la revisión local');
    if(revision===null)return serialized;
    const data=JSON.parse(serialized);
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Formato de respaldo local inválido');
    return JSON.stringify({...data,[FALLBACK_REVISION_FIELD]:revision});
}
export function decodeLocalFallback(serialized){
    if(isLocalWipeGenerationStale())return null;
    const data=JSON.parse(serialized),revision=currentLocalWipeRevision();
    if(revision===undefined||(data?.[FALLBACK_REVISION_FIELD]??null)!==revision)return null;
    if(data&&typeof data==='object')delete data[FALLBACK_REVISION_FIELD];
    return data;
}

export function isFencedReplacement(raw) {
    return hasValidReplacementToken(raw) && ['replace-in-progress', 'replace-failed',...LOCAL_WIPE_FENCE_REASONS].includes(parse(raw).reason);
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
export function announceDatasetReplaced(reason = 'replace', { storage, now = Date.now(), onPublished, expectedReplacementToken } = {}) {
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
        if (isFencedReplacement(previous) && !IN_PROGRESS_REASONS.includes(reason)
            && expectedReplacementToken !== previous) return false;
        const nonce=Math.random().toString(36).slice(2);
        const localWipeRevision=reason==='local-wipe-in-progress' ? tabId+':'+nonce : readLocalWipeRevision(storage,previous);
        const token = JSON.stringify({
            at: now,
            tab: tabId,
            reason: String(reason || 'replace'),
            nonce,
            ...(localWipeRevision?{localWipeRevision}:{})
        });
        storage.setItem(DATASET_REPLACED_LS_KEY, token);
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
