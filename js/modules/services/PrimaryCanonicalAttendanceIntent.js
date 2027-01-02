/**
 * Inactive content-validation boundary for one original attendance intent.
 * This validates the known data shape and exact canonical transmitted
 * content. The expected account must come from authenticated server context
 * in a future trusted handler; this module does not authenticate or write.
 * Project catalogue/employee ownership and same-generation merge policy are
 * deliberately separate. Unknown/ambiguous scope is held, not normalized.
 */
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue,canonicalPrimaryDigest} from './PrimaryIntentCanonicalCodec.js';
import {PRIMARY_GENERATION_INTENT_KIND} from './PrimaryGenerationIntentKind.js';
const fail=reason=>Object.assign(Error('Primary attendance intent: '+reason),{code:reason});
const invalid=()=>{throw fail('primary-attendance-content-review');};
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const plain=value=>!!value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const exact=(value,keys)=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(k=>own(value,k));
const segment=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const text=value=>typeof value==='string'&&value.length>0&&value.length<=16384;
const id=value=>typeof value==='string'&&value.length>0&&value.length<=256&&
    value.trim()===value&&!/[\/\u0000-\u001f\u007f]/.test(value)&&!value.startsWith('legacy-unresolved:');
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const nonnegative=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const timestamp=value=>Number.isSafeInteger(value)&&value>=0;
const protocol='primary-attendance-intent-v1';
const rowKeys=['key','kind','ownerUid','status','ts','originalKind','originalEntry','primaryIntent'];
const stampKeys=['protocol','state','intentId','ownerUid','ownerRevision','datasetRevision','generation','activeKind',
    'receiptDigest','controlHash','controlRevision','controlCount'];
const entryRequired=['kind','dateKey','records','scope','ts','status'];
const entryAllowed=[...entryRequired,'receiptId'];
const blocked=reason=>Object.freeze({ok:false,reason,writeAuthorized:false});

function calendarDay(value){
    return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!value.startsWith('0000-')&&
        Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
}
function validStamp(stamp,owner){
    if(!exact(stamp,stampKeys)||stamp.protocol!==1||stamp.state!=='bound'||stamp.ownerUid!==owner||
        typeof stamp.intentId!=='string'||!/^intent-[A-Za-z0-9_-]{1,96}$/.test(stamp.intentId)||!text(stamp.ownerRevision)||
        !text(stamp.datasetRevision)||!hash(stamp.receiptDigest))return false;
    if(stamp.generation==='legacy')return stamp.activeKind==='legacy'&&stamp.controlHash===null&&
        stamp.controlRevision===null&&stamp.controlCount===null;
    return typeof stamp.generation==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(stamp.generation)&&
        stamp.activeKind==='replace'&&hash(stamp.controlHash)&&Number.isSafeInteger(stamp.controlRevision)&&
        stamp.controlRevision>0&&Number.isSafeInteger(stamp.controlCount)&&stamp.controlCount>=0;
}
function validateScope(scope){
    if(!exact(scope,['enabled','projectId','defaultProjectId'])||typeof scope.enabled!=='boolean')invalid();
    if(!scope.enabled){if(scope.projectId!==null||scope.defaultProjectId!==null)invalid();return;}
    if(!id(scope.projectId)||(scope.defaultProjectId!==null&&!id(scope.defaultProjectId)))invalid();
}
function validateRecord(key,record,day,scope,projects){
    if(!plain(record)||!id(record.employeeId)||record.date!==day||key!==record.employeeId+'-'+day||
        !timestamp(record.updatedAt)||(record.projectId!=null&&!id(record.projectId)))invalid();
    const tombstone=record.deletedAt!=null;
    if(tombstone&&!timestamp(record.deletedAt))invalid();
    if(!tombstone&&(typeof record.present!=='boolean'||!nonnegative(record.hoursWorked)||!nonnegative(record.overtimeHours)))invalid();
    if(own(record,'present')&&typeof record.present!=='boolean')invalid();
    for(const field of ['hoursWorked','overtimeHours'])if(own(record,field)&&!nonnegative(record[field]))invalid();
    for(const field of ['noteUpdatedAt'])if(own(record,field)&&!timestamp(record[field]))invalid();
    for(const field of ['isHoliday','multiPosition'])if(own(record,field)&&typeof record[field]!=='boolean')invalid();
    if(own(record,'notes')&&typeof record.notes!=='string')invalid();
    if(own(record,'selectedPosition')&&record.selectedPosition!==null&&!id(record.selectedPosition))invalid();
    if(own(record,'positionHours')){
        if(!Array.isArray(record.positionHours))invalid();
        for(const item of record.positionHours){
            if(!plain(item)||!id(item.positionId)||!nonnegative(item.hours)||
                (own(item,'overtimeHours')&&!nonnegative(item.overtimeHours)))invalid();
        }
    }
    const effective=record.projectId??scope.defaultProjectId??null;
    if(scope.enabled&&effective!==scope.projectId)invalid();
    if(effective!==null)projects.add(effective);
}
function validateEnvelope(envelope,owner){
    if(!segment(owner)||!exact(envelope,['protocol','ownerUid','primaryIntent','originalEntry'])||envelope.protocol!==protocol||
        envelope.ownerUid!==owner||!validStamp(envelope.primaryIntent,owner))invalid();
    const entry=envelope.originalEntry;
    if(!plain(entry)||!entryRequired.every(k=>own(entry,k))||Object.keys(entry).some(k=>!entryAllowed.includes(k))||
        entry.kind!=='daily'||entry.status!=='pending'||!calendarDay(entry.dateKey)||!timestamp(entry.ts)||
        !plain(entry.records)||(own(entry,'receiptId')&&!id(entry.receiptId)))invalid();
    validateScope(entry.scope);
    const projects=new Set();
    for(const [key,record] of Object.entries(entry.records))validateRecord(key,record,entry.dateKey,entry.scope,projects);
    // Unscoped single-worksite data has explicit legacy mode only. A
    // cross-project mixture needs review, never fallback to live scope.
    if(!entry.scope.enabled&&projects.size>1)invalid();
    return true;
}
export async function preparePrimaryAttendanceIntent({row,expectedOwnerUid}={}){
    try{
        // Snapshot every field synchronously before asynchronous hashing.
        // Reject unsupported values/accessors without executing them.
        const frozenInput=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(row));
        if(!exact(frozenInput,rowKeys)||frozenInput.kind!==PRIMARY_GENERATION_INTENT_KIND||frozenInput.status!=='pending'||
            frozenInput.originalKind!=='daily'||!Number.isSafeInteger(frozenInput.key)||frozenInput.key<1||
            frozenInput.ownerUid!==expectedOwnerUid||frozenInput.ts!==frozenInput.originalEntry?.ts)invalid();
        const envelope={protocol,ownerUid:frozenInput.ownerUid,primaryIntent:frozenInput.primaryIntent,originalEntry:frozenInput.originalEntry};
        validateEnvelope(envelope,expectedOwnerUid);
        const canonical=encodePrimaryCanonicalValue(envelope);
        const digest=await canonicalPrimaryDigest(canonical);
        return Object.freeze({ok:true,canonical,digest,writeAuthorized:false});
    }catch(error){return blocked(error?.code==='primary-canonical-invalid'?'primary-canonical-invalid':'primary-attendance-content-review');}
}
export async function verifyPrimaryAttendanceIntent({canonical,digest,expectedOwnerUid}={}){
    try{
        if(!hash(digest))invalid();
        const envelope=decodePrimaryCanonicalValue(canonical);
        validateEnvelope(envelope,expectedOwnerUid);
        const actual=await canonicalPrimaryDigest(canonical);
        if(actual!==digest)return blocked('primary-content-digest-mismatch');
        // Return immutable evidence, not a mutable decoded object that
        // could be changed after its digest was checked.
        return Object.freeze({ok:true,digest:actual,canonical,writeAuthorized:false});
    }catch(error){return blocked(error?.code==='primary-canonical-invalid'?'primary-canonical-invalid':'primary-attendance-content-review');}
}
