import { getLocalOwnerUid } from './LocalDataOwner.js';

// La identidad de los datos de esta pestaña queda fijada hasta validar otro login.
// Leer localStorage para reasignarla en cada escritura mezclaría pestañas.
let readSession;
let datasetUid = null;
let admitted = null;
let interrupted = null;
let explicitLogout = false;

export function markExplicitLogout(value) { explicitLogout = value; }

export function canQueueInterruptedDaily() {
    return !!interrupted && !explicitLogout && !readSession?.()
        && interrupted === datasetUid && interrupted === getLocalOwnerUid();
}

export function bindAuthOwner(readUid) {
    interrupted = null;
    explicitLogout = false;
    readSession = readUid;
    datasetUid = getLocalOwnerUid();
    admitted = null;
}

export function pauseOwner() {
    interrupted = readSession?.() || explicitLogout ? null : (admitted || interrupted);
    admitted = null;
}

export function resumeForOwner(uid) {
    admitted = null;
    if (!uid || readSession?.() !== uid || getLocalOwnerUid() !== uid) return false;
    explicitLogout = false;
    interrupted = null;
    admitted = datasetUid = uid;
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
