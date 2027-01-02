/**
 * Inactive trusted-handler planning boundary. A future authenticated server
 * adapter must read every snapshot in its actual transaction. A caller
 * passing plain objects does NOT prove authentication or authorize writes.
 * This function verifies the original canonical intent, resolves an exact
 * proposed day from supplied snapshots, and returns immutable evidence only.
 */
import {verifyPrimaryAttendanceIntent} from './PrimaryCanonicalAttendanceIntent.js';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from './PrimaryIntentCanonicalCodec.js';
import {mergeAttendanceRecords} from '../features/attendance/AttendanceMerge.js';
const plain=value=>!!value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const exact=(value,keys)=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(k=>own(value,k));
const id=value=>typeof value==='string'&&value.length>0&&value.length<=256&&value.trim()===value&&
    !/[\/\u0000-\u001f\u007f]/.test(value)&&!value.startsWith('legacy-unresolved:');
const timestamp=value=>Number.isSafeInteger(value)&&value>=0;
const positive=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const receiptTime=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(?:\d{3}|\d{6}|\d{9}))?Z$/.test(value)&&
    !value.startsWith('0000-')&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,19)===value.slice(0,19);
const blocked=reason=>Object.freeze({ok:false,reason,writeAuthorized:false});
const fail=reason=>{throw Object.assign(Error('Trusted attendance plan: '+reason),{code:reason});};
const same=(a,b)=>encodePrimaryCanonicalValue(a)===encodePrimaryCanonicalValue(b);
function knownActiveProject(project,key){
    return project?.id===key&&project.status==='active'&&project.deletedAt==null&&
        !project.deleted&&!project.mergedIntoId&&project.deletionRequestedAt==null;
}
function belongs(entity,projectId,defaultId){
    return !!entity&&(entity.projectId??defaultId??null)===projectId;
}
function validateWire(value,depth=0){
    if(depth>64)fail('attendance-wire-review');
    if(value===null||typeof value==='string'||typeof value==='boolean')return;
    if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
    if(Array.isArray(value)){for(const v of value)validateWire(v,depth+1);return;}
    if(plain(value)){for(const v of Object.values(value))validateWire(v,depth+1);return;}
    // No implicit Date conversion, dropping undefined, or other lossy wire
    // normalization. The exact original stays in the queue for review.
    fail('attendance-wire-review');
}
function core(record){
    const {notes,noteUpdatedAt,noteCard,voiceNoteRequests,...rest}=record;
    return rest;
}
function sameRevisionReview(local,remote){
    if(local.updatedAt===remote.updatedAt&&!same(core(local),core(remote)))fail('same-generation-conflict');
    if(Number.isSafeInteger(local.noteUpdatedAt)&&local.noteUpdatedAt===remote.noteUpdatedAt&&
        !same([local.notes??'',local.voiceNoteRequests??null],[remote.notes??'',remote.voiceNoteRequests??null]))
        fail('same-generation-conflict');
    if(local.noteCard&&remote.noteCard&&local.noteCard.updatedAt===remote.noteCard.updatedAt&&
        !same(local.noteCard,remote.noteCard))fail('same-generation-conflict');
}
function validateRemoteRecord(record,key,day,{targeted=false}={}){
    if(!plain(record)||!id(record.employeeId)||record.date!==day||key!==record.employeeId+'-'+day||
        !timestamp(record.updatedAt)||(record.projectId!=null&&!id(record.projectId))||
        (record.deletedAt!=null&&!timestamp(record.deletedAt)))fail('remote-attendance-review');
    validateWire(record);
    if(targeted){
        if(record.deletedAt==null&&(typeof record.present!=='boolean'||!positive(record.hoursWorked)||!positive(record.overtimeHours)))
            fail('remote-attendance-review');
        if(own(record,'present')&&typeof record.present!=='boolean')fail('remote-attendance-review');
        if(record.deletedAt!=null&&record.present===true)fail('remote-attendance-review');
        for(const field of ['hoursWorked','overtimeHours'])if(own(record,field)&&!positive(record[field]))fail('remote-attendance-review');
        if(own(record,'noteUpdatedAt')&&!timestamp(record.noteUpdatedAt))fail('remote-attendance-review');
        for(const field of ['multiPosition','isHoliday'])if(own(record,field)&&typeof record[field]!=='boolean')fail('remote-attendance-review');
        if(own(record,'notes')&&typeof record.notes!=='string')fail('remote-attendance-review');
        if(own(record,'selectedPosition')&&record.selectedPosition!==null&&!id(record.selectedPosition))fail('remote-attendance-review');
        if(own(record,'positionHours')&&(!Array.isArray(record.positionHours)||record.positionHours.some(item=>!plain(item)||!id(item.positionId))))
            fail('remote-attendance-review');
    }
}
function validateBusiness(record,employee,positions,scope,{prior}={}){
    validateWire(record);
    const tombstone=record.deletedAt!=null;
    if(tombstone&&record.present===true)fail('attendance-content-review');
    if(!tombstone&&record.present===false&&(record.hoursWorked>0||record.overtimeHours>0))fail('attendance-content-review');
    // Financial assignments and remote voice request semantics require a
    // separate authoritative policy; do not silently drop or re-price them.
    if(record.positionAssignments!=null&&(!plain(record.positionAssignments)||
        (Object.keys(record.positionAssignments).length&&(!prior||!same(record.positionAssignments,prior.positionAssignments)))))
        fail('attendance-financial-metadata-review');
    if(record.voiceNoteRequests!=null&&(!Array.isArray(record.voiceNoteRequests)||
        (record.voiceNoteRequests.length&&(!prior||!same(record.voiceNoteRequests,prior.voiceNoteRequests)))))
        fail('attendance-note-metadata-review');
    if(record.noteCard!=null&&(!exact(record.noteCard,['folder','pinned','updatedAt'])||
        !['active','archive','trash'].includes(record.noteCard.folder)||typeof record.noteCard.pinned!=='boolean'||
        !timestamp(record.noteCard.updatedAt)))fail('attendance-note-metadata-review');
    const positionIds=new Set();
    if(record.selectedPosition!=null)positionIds.add(record.selectedPosition);
    const allocated=new Set();
    let hours=0,extras=0;
    if(own(record,'positionHours')&&!Array.isArray(record.positionHours))fail('attendance-content-review');
    for(const part of record.positionHours||[]){
        if(!plain(part)||!id(part.positionId)||!positive(part.hours)||
            (own(part,'overtimeHours')&&!positive(part.overtimeHours))||allocated.has(part.positionId))
            fail('attendance-content-review');
        allocated.add(part.positionId);positionIds.add(part.positionId);
        hours+=part.hours;extras+=part.overtimeHours??0;
    }
    if(record.multiPosition===true&&(!allocated.size||!Number.isFinite(hours)||!Number.isFinite(extras)||
        Math.abs(hours-record.hoursWorked)>1e-8||Math.abs(extras-record.overtimeHours)>1e-8))
        fail('attendance-content-review');
    for(const positionId of positionIds){
        const position=positions?.[positionId];
        if(!position||position.id!==positionId||position.deletedAt!=null||position.mergedIntoId||
            !belongs(position,scope.projectId,scope.defaultProjectId)||
            !Array.isArray(employee.positions)||!employee.positions.includes(positionId))
            fail('attendance-catalog-review');
    }
}
function receiptState(snapshot,stamp,digest,day){
    const receipt=snapshot.receipt;
    if(!receipt||receipt.intentId!==stamp.intentId||typeof receipt.exists!=='boolean')fail('trusted-attendance-input-review');
    if(!receipt.exists){if(receipt.data!==null)fail('trusted-attendance-input-review');return false;}
    const data=receipt.data,reservation=snapshot.reservation;
    if(!exact(data,['intentId','kind','date','generation','revision','operation','payloadDigest','committedAt'])||
        data.intentId!==stamp.intentId||data.kind!=='daily'||data.date!==day||
        data.generation!==stamp.generation||data.revision!==stamp.controlRevision||
        !id(data.operation)||data.payloadDigest!==digest||!receiptTime(data.committedAt)||
        !exact(reservation,['generation','revision','operation'])||reservation.generation!==stamp.generation||
        reservation.revision!==stamp.controlRevision||reservation.operation!==data.operation)
        fail('intent-receipt-conflict');
    // A future trusted reader must authenticate this receipt and its exact
    // path. Even a match here cannot retire a queue row by itself.
    return true;
}
function controlMatches(snapshot,stamp){
    const c=snapshot.control,r=snapshot.reservation;
    return exact(c,['active','activeKind','phase','kind','result','target','operation','revision','hash','count'])&&
        stamp.generation!=='legacy'&&stamp.activeKind==='replace'&&c.active===stamp.generation&&
        c.activeKind==='replace'&&c.phase==='idle'&&c.kind==='replace'&&c.result==='committed'&&c.target===''&&
        typeof c.operation==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(c.operation)&&
        c.revision===stamp.controlRevision&&c.hash===stamp.controlHash&&c.count===stamp.controlCount&&
        exact(r,['generation','revision','operation'])&&r.generation===c.active&&r.revision===c.revision&&r.operation===c.operation;
}

export async function prepareTrustedPrimaryAttendancePlan({canonical,digest,authenticatedOwnerUid,snapshot}={}){
    try{
        // Capture the supplied server snapshot before asynchronous digest
        // verification. It still requires a trusted, same-transaction adapter.
        const observed=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(snapshot));
        if(!plain(observed)||observed.ownerUid!==authenticatedOwnerUid)fail('trusted-attendance-input-review');
        const verified=await verifyPrimaryAttendanceIntent({canonical,digest,expectedOwnerUid:authenticatedOwnerUid});
        if(!verified.ok)return blocked(verified.reason);
        const envelope=decodePrimaryCanonicalValue(verified.canonical),entry=envelope.originalEntry,stamp=envelope.primaryIntent;
        const scope=entry.scope;
        if(!scope.enabled||!id(scope.projectId))fail('attendance-scope-review');
        if(receiptState(observed,stamp,verified.digest,entry.dateKey)){
            return Object.freeze({ok:true,status:'already-recorded',digest:verified.digest,writeAuthorized:false});
        }
        if(!controlMatches(observed,stamp))fail('server-generation-needs-review');
        if(observed.defaultProjectId!==scope.defaultProjectId||!knownActiveProject(observed.projects?.[scope.projectId],scope.projectId)||
            !plain(observed.employees)||!plain(observed.positions))fail('attendance-catalog-review');
        const day=observed.currentDay;
        if(!plain(day)||day.generation!==stamp.generation||day.dateKey!==entry.dateKey||typeof day.exists!=='boolean'||
            (day.exists&&!plain(day.records))||(!day.exists&&day.records!==null))
            fail('trusted-attendance-input-review');
        const remote=day.records||{};
        for(const [key,record] of Object.entries(remote))validateRemoteRecord(record,key,entry.dateKey);
        const result={...remote};
        let changed=0,keptRemote=0,added=0;
        for(const [key,record] of Object.entries(entry.records)){
            const employee=observed.employees[record.employeeId];
            if(!employee||employee.id!==record.employeeId||employee.deletedAt!=null||employee.mergedIntoId||
                !belongs(employee,scope.projectId,scope.defaultProjectId)||
                !belongs(record,scope.projectId,scope.defaultProjectId))
                fail('attendance-catalog-review');
            validateBusiness(record,employee,observed.positions,scope);
            const prior=remote[key];
            if(prior){
                if(!belongs(prior,scope.projectId,scope.defaultProjectId))fail('cross-project-attendance-review');
                validateRemoteRecord(prior,key,entry.dateKey,{targeted:true});
                validateBusiness(prior,employee,observed.positions,scope,{prior});
                sameRevisionReview(record,prior);
                const merged=mergeAttendanceRecords({[key]:record},{[key]:prior},scope)[key];
                // Never erase an authoritative assignment merely because
                // the caller supplied an older/different attendance shape.
                if(prior.positionAssignments!=null&&!same(prior.positionAssignments,merged.positionAssignments))
                    fail('attendance-financial-metadata-review');
                if(prior.miniImportAudit!=null&&merged.miniImportAudit==null)fail('attendance-audit-metadata-review');
                // The ordinary Mini import explicitly keeps historic
                // worksite override evidence when the audit itself changes.
                if(prior.miniImportAudit?.worksiteOverride!=null&&
                    !same(prior.miniImportAudit.worksiteOverride,merged.miniImportAudit?.worksiteOverride))
                    fail('attendance-audit-metadata-review');
                if(prior.noteCard!=null&&merged.noteCard==null)fail('attendance-note-metadata-review');
                if(prior.voiceNoteRequests?.length&&!same(prior.voiceNoteRequests,merged.voiceNoteRequests))
                    fail('attendance-note-metadata-review');
                validateRemoteRecord(merged,key,entry.dateKey,{targeted:true});
                validateBusiness(merged,employee,observed.positions,scope,{prior});
                result[key]=merged;
                if(same(merged,prior))keptRemote++;else changed++;
            }else{result[key]=record;changed++;added++;}
        }
        const plan={ownerUid:authenticatedOwnerUid,generation:stamp.generation,revision:stamp.controlRevision,
            operation:observed.control.operation,intentId:stamp.intentId,payloadDigest:verified.digest,
            dateKey:entry.dateKey,records:result};
        const summary=Object.freeze({received:Object.keys(entry.records).length,changed,keptRemote,added,
            untouched:Object.keys(remote).filter(key=>!own(entry.records,key)).length});
        return Object.freeze({ok:true,status:'prepared',planCanonical:encodePrimaryCanonicalValue(plan),
            summary,writeAuthorized:false});
    }catch(error){
        return blocked(typeof error?.code==='string'&&/^(attendance-|remote-attendance-review|same-generation-conflict|cross-project-attendance-review|server-generation-needs-review|intent-receipt-conflict|trusted-attendance-input-review)/.test(error.code)
            ?error.code:'trusted-attendance-input-review');
    }
}
