/**
 * Inactive S.3 intent partition experiment, restricted to synthetic v23
 * fixture databases. A binding is an injected previously verified fixture
 * observation, NOT proof of the real server. This never drains a queue.
 */
const kinds=new Set(['mirror','daily','entities','settings','loanLedger','payrollClosure','delete']);
const valid=x=>typeof x==='string'&&x.length>0;
const generation=(g,k)=>g==='legacy'?k==='legacy':typeof g==='string'&&/^g-[A-Za-z0-9_-]{1,64}$/.test(g)&&k==='replace';
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const scopeFields=['ownerUid','ownerRevision','datasetRevision'];
const bindingFields=[...scopeFields,'generation','activeKind','receiptDigest','controlHash','controlRevision','controlCount'];
const same=(a,b,fields)=>!!a&&!!b&&fields.every(k=>a[k]===b[k]);
const fail=code=>Object.assign(Error('Primary intent fixture: '+code),{code});
const result=(matches,reason)=>Object.freeze({matches,reason});
function validBinding(b){
    return !!b&&b.verified===true&&scopeFields.every(k=>valid(b[k]))&&generation(b.generation,b.activeKind)&&digest(b.receiptDigest)&&
        (b.activeKind==='legacy'?b.controlHash===null&&b.controlRevision===null&&b.controlCount===null:
            digest(b.controlHash)&&Number.isSafeInteger(b.controlRevision)&&b.controlRevision>=1&&Number.isSafeInteger(b.controlCount)&&b.controlCount>=0);
}
function currentRemote(binding,control){
    if(!control||control.ownerUid!==binding.ownerUid||control.fromCache!==false||typeof control.exists!=='boolean')return false;
    if(binding.activeKind==='legacy')return control.exists===false&&control.data===null;
    const c=control.data;
    // Deliberately accept only a completed replacement; an abort or in-flight
    // control, unknown schema or erase requires future explicit review.
    return control.exists===true&&!!c&&c.active===binding.generation&&c.activeKind==='replace'&&
        c.phase==='idle'&&c.result==='committed'&&c.kind==='replace'&&c.target===''&&
        typeof c.operation==='string'&&/^op-[A-Za-z0-9_-]{1,64}$/.test(c.operation)&&
        c.revision===binding.controlRevision&&c.count===binding.controlCount&&c.hash===binding.controlHash;
}
/** Observation only; matching the generation is never permission to send. */
export function classifyPrimaryIntent(entry,{binding,control}={}){
    const stamp=entry?.primaryIntent;
    if(!stamp||stamp.protocol!==1||stamp.state!=='bound'||!valid(stamp.intentId)||
       entry.ownerUid!==stamp.ownerUid||!validBinding(binding)||!same(stamp,binding,bindingFields))
        return result(false,'original-intent-needs-review');
    if(!currentRemote(binding,control))return result(false,'server-generation-needs-review');
    return result(true,'original-generation-matches');
}
export function createPrimaryIntentFixture({service,admission}={}){
    const handles=new WeakMap(),seenIds=new Set();
    const lab=()=>typeof service?.dbName==='string'&&/^primary-device-intent-fixture-[0-9]+$/.test(service.dbName);
    const allowed=token=>lab()&&admission?.isCurrent(token)===true;
    function capture({token,binding,entry,intentId}={}){
        if(!allowed(token)||typeof intentId!=='string'||!/^intent-[A-Za-z0-9_-]{1,80}$/.test(intentId)||seenIds.has(intentId)||
           !entry||!kinds.has(entry.kind)||entry.status!=='pending'||!Number.isFinite(entry.ts)||
           ['key','ownerUid','primaryIntent'].some(k=>Object.prototype.hasOwnProperty.call(entry,k)))throw fail('invalid-intent-capture');
        const i=token.identity;
        if(!i||i.uid!==i.ownerUid||!scopeFields.every(k=>valid(i[k])))throw fail('invalid-intent-owner');
        // Snapshot now. Neither a later remote observation nor a new dataset
        // may relabel the operation that produced this local payload.
        const copy=structuredClone(entry),local=structuredClone(binding);
        const bound=validBinding(local)&&same(local,i,scopeFields);
        const stamp=Object.freeze({protocol:1,state:bound?'bound':'unverified',intentId,
            ownerUid:i.ownerUid,ownerRevision:i.ownerRevision,datasetRevision:i.datasetRevision,
            generation:bound?local.generation:null,activeKind:bound?local.activeKind:null,
            receiptDigest:bound?local.receiptDigest:null,controlHash:bound?local.controlHash:null,
            controlRevision:bound?local.controlRevision:null,controlCount:bound?local.controlCount:null});
        if(!allowed(token))throw fail('intent-context-changed');
        const handle=Object.freeze({stamp});
        seenIds.add(intentId);
        handles.set(handle,{token,row:{...copy,ownerUid:i.ownerUid,primaryIntent:stamp},busy:false,used:false});
        return handle;
    }
    async function append(handle){
        const record=handles.get(handle);
        if(!record||record.used||record.busy||!allowed(record.token))throw fail('intent-context-changed');
        record.busy=true;
        try{
            await service.init();
            if(!allowed(record.token)||service.db?.name!==service.dbName||service.db?.version!==23)
                throw fail('intent-context-changed');
            const row=record.row;
            // Use the real existing durable outbox transaction. No legacy,
            // unknown or other-generation row may be coalesced by this fixture.
            // Distinct same-generation intents are intentionally retained too.
            const queued=await service.coalesceMainQueue(row.kind,(_eligible,rows)=>{
                if(rows.some(x=>x?.primaryIntent?.intentId===row.primaryIntent.intentId))
                    throw fail('intent-id-already-queued');
                return {entry:row,remove:[]};
            },()=>allowed(record.token));
            if(!queued)throw fail('intent-not-confirmed');
            record.used=true;
            if(!allowed(record.token))throw fail('intent-committed-context-changed');
            return true;
        }finally{record.busy=false;}
    }
    return Object.freeze({capture,append});
}
