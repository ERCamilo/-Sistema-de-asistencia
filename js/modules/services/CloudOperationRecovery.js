/**
 * Account-bound, device-local evidence of an incomplete destructive cloud
 * operation. Stores only a phase and protected snapshot reference, never the
 * frozen payroll/attendance payload. This is NOT a distributed server lease.
 */
const PREFIX='asistencia_cloud_operation_recovery_v1:';
const EPOCH_PREFIX='asistencia_cloud_operation_epoch_v1:';
const pageEpochs=new Map();
const epochKey=uid=>EPOCH_PREFIX+encodeURIComponent(uid);
export function readCloudOperationEpoch(uid,storage){
    if(typeof uid!=='string'||!uid)return null;
    try{storage=storage??globalThis.localStorage;return storage?storage.getItem(epochKey(uid)):undefined;}catch(_){return undefined;}
}
export function cloudOperationEpochForPage(uid){
    if(typeof uid!=='string'||!uid)return null;
    if(!pageEpochs.has(uid))pageEpochs.set(uid,readCloudOperationEpoch(uid));
    return pageEpochs.get(uid);
}
export function isCloudOperationEpochStale(uid){
    const current=readCloudOperationEpoch(uid);
    return current===undefined||cloudOperationEpochForPage(uid)!==current;
}
// Only a verified operation completed by this page may adopt the new epoch.
export function adoptCloudOperationEpoch(uid,id){
    if(readCloudOperationRecovery(uid)!==null||readCloudOperationEpoch(uid)!==id)return false;
    pageEpochs.set(uid,id);return true;
}
export function legacyDeleteStorageBase(epoch){
    return 'asistencia_pending_cloud_deletes'+(typeof epoch==='string'&&epoch?':cloud:'+encodeURIComponent(epoch):'');
}
// A successful primary cloud erase is intentional on the server, not a
// permission for a later empty listener snapshot to erase this device.
// Hold inbound reconciliation until a verified complete local->cloud rebuild.
const PRIMARY_ERASE_HOLD_PREFIX='asistencia_primary_erase_hold_v1:';
const primaryHoldKey=uid=>PRIMARY_ERASE_HOLD_PREFIX+encodeURIComponent(uid);
export function isPrimaryEraseHeld(uid,storage){
    if(typeof uid!=='string'||!uid)return false;
    try{storage=storage??globalThis.localStorage;return storage?storage.getItem(primaryHoldKey(uid))!==null:true;}catch(_){return true;}
}
function setPrimaryEraseHold(uid,id,storage){
    storage=storage??globalThis.localStorage;
    storage.setItem(primaryHoldKey(uid),id);
    if(storage.getItem(primaryHoldKey(uid))!==id)throw new Error('No se pudo proteger la descarga tras borrar la nube');
}
export function clearPrimaryEraseHoldAfterVerifiedReplacement(uid,receipt,storage){
    if(!isPrimaryEraseHeld(uid,storage))return true;
    if(receipt?.kind!=='replace'||receipt.stage!=='upload-history'||!matches(uid,receipt,storage)||readCloudOperationEpoch(uid,storage)!==receipt.id)return false;
    try{storage=storage??globalThis.localStorage;storage.removeItem(primaryHoldKey(uid));return storage.getItem(primaryHoldKey(uid))===null;}catch(_){return false;}
}
const KINDS=['replace','erase'];
const STAGES=['purge','delete','upload-state','upload-history'];
const keyFor=uid=>PREFIX+encodeURIComponent(uid);
const invalid=()=>({status:'unreadable'});
const valid=value=>value && value.version===1 && KINDS.includes(value.kind)
    && STAGES.includes(value.stage) && typeof value.id==='string' && !!value.id
    && Number.isFinite(value.startedAt)
    && (value.previousEpoch===null||typeof value.previousEpoch==='string')
    && (value.snapshotId===null || (typeof value.snapshotId==='string' && !!value.snapshotId));
export function readCloudOperationRecovery(uid,storage){
    if(typeof uid!=='string'||!uid)return null;
    try{
        storage=storage??globalThis.localStorage;
        if(!storage)return invalid();
        const raw=storage.getItem(keyFor(uid));
        if(raw===null)return null;
        const value=JSON.parse(raw);
        return valid(value)?{...value,status:'pending'}:invalid();
    }catch(_){return invalid();}
}
function writeVerified(uid,value,storage){
    storage=storage??globalThis.localStorage;
    const raw=JSON.stringify(value);
    storage.setItem(keyFor(uid),raw);
    if(storage.getItem(keyFor(uid))!==raw)throw new Error('No se pudo verificar el registro de recuperación');
}
export function beginCloudOperationRecovery(uid,{kind,snapshotId=null},storage){
    if(typeof uid!=='string'||!uid||!KINDS.includes(kind)||readCloudOperationRecovery(uid,storage)!==null)throw new Error('Hay una operación anterior sin revisar');
    const previousEpoch=readCloudOperationEpoch(uid,storage);
    if(previousEpoch===undefined)throw new Error('No se pudo verificar la generación de nube');
    cloudOperationEpochForPage(uid);
    const value={version:1,previousEpoch,id:globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
        kind,stage:'purge',snapshotId,startedAt:Date.now()};
    if(!valid(value))throw new Error('Registro de recuperación inválido');
    writeVerified(uid,value,storage);
    storage=storage??globalThis.localStorage;
    storage.setItem(epochKey(uid),value.id);
    if(storage.getItem(epochKey(uid))!==value.id)throw new Error('No se pudo verificar la nueva generación de nube');
    return value;
}
function matches(uid,expected,storage){
    const current=readCloudOperationRecovery(uid,storage);
    return current?.status==='pending'&&current.id===expected?.id&&current.kind===expected.kind
        && current.stage===expected.stage&&current.snapshotId===expected.snapshotId&&current.startedAt===expected.startedAt&&current.previousEpoch===expected.previousEpoch;
}
export function advanceCloudOperationRecovery(uid,expected,stage,storage){
    if(!STAGES.includes(stage)||!matches(uid,expected,storage))throw new Error('Cambió el registro de recuperación');
    const next={...expected,stage};
    writeVerified(uid,next,storage);
    if(next.kind==='erase'&&stage==='delete')setPrimaryEraseHold(uid,next.id,storage);
    return next;
}
// Only an operation holding its original context and shared lock can finish.
// A separately confirmed manual review may call this exact compare/remove
// helper; it does not certify that the cloud data was restored.
export function finishCloudOperationRecovery(uid,expected,storage){
    if(!matches(uid,expected,storage))return false;
    try{storage=storage??globalThis.localStorage;storage.removeItem(keyFor(uid));return storage.getItem(keyFor(uid))===null;}catch(_){return false;}
}
