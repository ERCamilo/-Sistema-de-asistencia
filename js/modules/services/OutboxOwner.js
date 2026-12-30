import { getLocalOwnerUid, LOCAL_OWNER_LS_KEY } from './LocalDataOwner.js';
import { DATASET_REPLACED_LS_KEY } from './CrossTabDatasetGuard.js';

// La identidad de los datos de esta pestaña queda fijada hasta validar otro login.
// Leer localStorage para reasignarla en cada escritura mezclaría pestañas.
let readSession;
let datasetUid = null;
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
    // A clean/disconnected device may restore locally. A signed-in tab
    // awaiting ownership resolution must not overwrite a different owner.
    const ownedSession = uid === null || (uid === owner && uid === localOwner);
    const isCurrent = () => ownedSession && generation === datasetGeneration && owner === datasetUid
        && localOwner === getLocalOwnerUid() && session === readSession
        && uid === (readSession?.() ?? null) && logout === explicitLogout
        && token !== undefined && datasetReplacementToken() === token;
    return {
        isCurrent,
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
    return () => generation === datasetGeneration && owner === datasetUid
        && (!readSession || (!!owner && owner === getLocalOwnerUid() && !explicitLogout
            && (!readSession() || readSession() === owner)));
}

export function markExplicitLogout(value) {
    if (value) datasetGeneration++;
    explicitLogout = value;
    notifyLocalRestoreIdentity();
}

export function canQueueInterruptedDaily() {
    return !!interrupted && !explicitLogout && !readSession?.()
        && interrupted === datasetUid && interrupted === getLocalOwnerUid();
}

export function bindAuthOwner(readUid) {
    interrupted = null;
    explicitLogout = false;
    datasetGeneration++;
    readSession = readUid;
    datasetUid = getLocalOwnerUid();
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
    if (!uid || readSession?.() !== uid || getLocalOwnerUid() !== uid) return false;
    explicitLogout = false;
    interrupted = null;
    if (datasetUid !== uid) datasetGeneration++;
    admitted = datasetUid = uid;
    notifyLocalRestoreIdentity();
    return true;
}

export function canDrainOwner() {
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
