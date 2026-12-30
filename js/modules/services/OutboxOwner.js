import { getLocalOwnerUid, getLocalOwnerRevision, ensureLocalOwnerRevision } from './LocalDataOwner.js';
import { readDatasetReplacement, ensureDatasetReplacement, isDatasetReplacementReady } from './CrossTabDatasetGuard.js';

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

// Una reconexión del mismo usuario conserva el vuelo. A → B → A lo invalida.
export function captureOutboxDataset() {
    const generation = datasetGeneration;
    const owner = datasetUid;
    return () => generation === datasetGeneration && owner === datasetUid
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
    return () => generation === datasetGeneration && owner === datasetUid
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
    datasetOwnerRevision = ensureLocalOwnerRevision();
    datasetReplacement = ensureDatasetReplacement();
    admitted = null;
}

export function pauseOwner() {
    const uid = readSession?.();
    if (uid && uid !== datasetUid) datasetGeneration++;
    interrupted = uid || explicitLogout ? null : (admitted || interrupted);
    admitted = null;
}

export function resumeForOwner(uid) {
    admitted = null;
    if (!uid || readSession?.() !== uid || getLocalOwnerUid() !== uid) return false;
    explicitLogout = false;
    interrupted = null;
    if (datasetUid !== uid) {
        datasetGeneration++;
        datasetOwnerRevision = ensureLocalOwnerRevision();
    }
    admitted = datasetUid = uid;
    return true;
}

// Called only when this tab committed a replacement and published its token.
export function noteBackupDatasetReplacement(token) {
    datasetReplacement = token;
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
