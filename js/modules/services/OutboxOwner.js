import { getLocalOwnerUid, getLocalOwnerRevision, ensureLocalOwnerRevision, LOCAL_OWNER_LS_KEY } from './LocalDataOwner.js';
import { readDatasetReplacement, ensureDatasetReplacement, isDatasetReplacementReady, isLocalWipeGenerationStale, isCloudDownloadStale, DATASET_REPLACED_LS_KEY } from './CrossTabDatasetGuard.js';

// La identidad de los datos de esta pestaña queda fijada hasta validar otro login.
// Leer localStorage para reasignarla en cada escritura mezclaría pestañas.
let readSession;
let datasetUid = null;
let datasetOwnerRevision = null;
let datasetReplacement;
let admitted = null;
let interrupted = null;
let explicitLogout = false;
let datasetGeneration = 0;

// A local file restore is explicit and also allowed on a clean detached device.
const localRestoreWatchers = new Set();
function notifyLocalRestoreIdentity() {
    for (const check of localRestoreWatchers) check();
}

function datasetReplacementToken() {
    try { return globalThis.localStorage?.getItem(DATASET_REPLACED_LS_KEY); }
    catch (_) { return undefined; }
}

export function captureLocalRestoreIdentity() {
    const generation = datasetGeneration;
    const owner = datasetUid;
    const localOwner = getLocalOwnerUid();
    const session = readSession;
    const uid = session?.() ?? null;
    const logout = explicitLogout;
    const token = datasetReplacementToken();
    const revision = getLocalOwnerRevision();
    // The app binds its dataset at startup. Use the same revision and ready
    // replacement fence as portable exports, including signed-out tabs.
    // The unbound service can be used directly for local-only transactions;
    // it must not run under an active/invalid shared replacement marker.
    const validDataset = session ? captureBackupDatasetGeneration()
        : () => token === null || isDatasetReplacementReady(token);
    const ownedSession = uid === null || (uid === owner && uid === localOwner);
    // Session interruption alone must abort the FILE transaction, but it
    // does not necessarily replace the local dataset. Separate continuity
    // of the prior memory from authorization to continue the transaction.
    const isLocalDatasetCurrent = () => ownedSession && generation === datasetGeneration && owner === datasetUid
        && localOwner === getLocalOwnerUid() && session === readSession && logout === explicitLogout
        && revision === getLocalOwnerRevision()
        && token !== undefined && datasetReplacementToken() === token
        && (!session || (owner === localOwner && !!revision && revision === datasetOwnerRevision
            && isDatasetReplacementReady(token) && token === datasetReplacement
            && (!(readSession?.() ?? null) || readSession() === owner)))
        && (session || token === null || isDatasetReplacementReady(token));
    const isCurrent = () => isLocalDatasetCurrent() && validDataset() && uid === (readSession?.() ?? null);
    return {
        isCurrent,
        isLocalDatasetCurrent,
        subscribe(onStale) {
            const check = () => { if (!isCurrent()) onStale(); };
            const storageChanged = event => {
                if ((event.key === DATASET_REPLACED_LS_KEY && event.newValue !== token)
                    || (event.key === LOCAL_OWNER_LS_KEY && event.newValue !== localOwner)) onStale();
                else check();
            };
            localRestoreWatchers.add(check);
            globalThis.addEventListener?.('storage', storageChanged);
            return () => {
                localRestoreWatchers.delete(check);
                globalThis.removeEventListener?.('storage', storageChanged);
            };
        }
    };
}

// Una reconexión del mismo usuario conserva el vuelo. A → B → A lo invalida.
export function captureOutboxDataset() {
    const generation = datasetGeneration;
    const owner = datasetUid;
    return () => !isLocalWipeGenerationStale() && !isCloudDownloadStale() && generation === datasetGeneration && owner === datasetUid
        && (!readSession || (!!owner && owner === getLocalOwnerUid() && !explicitLogout
            && (!readSession() || readSession() === owner)));
}

/** Read-only backup identity. Stable signed-out datasets remain exportable. */
export function captureBackupDatasetGeneration() {
    const generation = datasetGeneration;
    const owner = datasetUid;
    const uid = readSession?.() || null;
    const localOwner = getLocalOwnerUid();
    const revision = getLocalOwnerRevision();
    const replacement = readDatasetReplacement();
    return () => !isCloudDownloadStale() && generation === datasetGeneration && owner === datasetUid
        && uid === (readSession?.() || null) && localOwner === getLocalOwnerUid()
        && owner === localOwner && !!revision && revision === datasetOwnerRevision
        && revision === getLocalOwnerRevision()
        && isDatasetReplacementReady(replacement) && replacement === datasetReplacement
        && replacement === readDatasetReplacement()
        && (!uid || uid === owner);
}

export function markExplicitLogout(value) {
    if (value) datasetGeneration++;
    explicitLogout = value;
    notifyLocalRestoreIdentity();
}

export function canQueueInterruptedDaily() {
    return !isLocalWipeGenerationStale() && !!interrupted && !explicitLogout && !readSession?.()
        && interrupted === datasetUid && interrupted === getLocalOwnerUid();
}

export function bindAuthOwner(readUid) {
    interrupted = null;
    explicitLogout = false;
    datasetGeneration++;
    readSession = readUid;
    datasetUid = getLocalOwnerUid();
    datasetOwnerRevision = ensureLocalOwnerRevision();
    datasetReplacement = ensureDatasetReplacement();
    admitted = null;
    notifyLocalRestoreIdentity();
}

export function pauseOwner() {
    const uid = readSession?.();
    if (uid && uid !== datasetUid) datasetGeneration++;
    interrupted = uid || explicitLogout ? null : (admitted || interrupted);
    admitted = null;
    notifyLocalRestoreIdentity();
}

export function resumeForOwner(uid) {
    admitted = null;
    if (isLocalWipeGenerationStale() || !uid || readSession?.() !== uid || getLocalOwnerUid() !== uid) return false;
    explicitLogout = false;
    interrupted = null;
    if (datasetUid !== uid) {
        datasetGeneration++;
        datasetOwnerRevision = ensureLocalOwnerRevision();
    }
    admitted = datasetUid = uid;
    notifyLocalRestoreIdentity();
    return true;
}

// Called only when this tab committed a replacement and published its token.
export function noteBackupDatasetReplacement(token) {
    datasetReplacement = token;
}

export function canDrainOwner() {
    if (isLocalWipeGenerationStale()||isCloudDownloadStale()) return false;
    if (!readSession) return true;
    return !!admitted && admitted === readSession() && admitted === getLocalOwnerUid();
}

export function ownerStamp() {
    return readSession ? { ownerUid: datasetUid } : {};
}

export function belongsToDataset(entry, stamp = ownerStamp()) {
    if (!readSession) return !entry?.ownerUid;
    return !!stamp.ownerUid && entry?.ownerUid === stamp.ownerUid;
}

export function payrollQueueKey(id, stamp) {
    return readSession ? JSON.stringify(['payroll', stamp.ownerUid, id]) : 'payroll:' + id;
}


// Una operación financiera sin sesión solo puede atribuirse tras una
// interrupción de una sesión ya verificada en esta pestaña.
export function financialStamp() {
    if (!readSession) return {};
    return {ownerUid: canDrainOwner() || canQueueInterruptedDaily() ? datasetUid : null};
}
