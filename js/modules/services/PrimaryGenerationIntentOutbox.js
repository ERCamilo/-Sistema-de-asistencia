/**
 * Inactive actual durable outbox admission. Wraps an original local intent
 * before any await; no writer authority, automatic generation change,
 * source read, cloud drain or UI caller is installed here. The existing
 * transaction serializes durable uniqueness across all wrapped kinds.
 */
import {indexedDBService} from './IndexedDBService.js';
import {ownsPrimaryDeviceAdmissionToken} from './PrimaryDeviceAdmission.js';
import {isDurablePrimaryGenerationBindingCurrent} from './PrimaryDurableGenerationBinding.js';
import {PRIMARY_GENERATION_INTENT_KIND,isKnownPrimaryOriginalKind} from './PrimaryGenerationIntentKind.js';
// Only the actual capture can mint this capability, and only while its
// own append is in flight with the original admission still current.
// The storage boundary can ask but not manufacture an admission.
const admittedRows=new WeakMap();
export function isAdmittedPrimaryIntentAppend(row){
    try{return admittedRows.get(row)?.()===true;}catch(_){return false;}
}
const fail=code=>Object.assign(Error('Primary generation intent: '+code),{code});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const validId=x=>typeof x==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(x);
const text=x=>typeof x==='string'&&x.length>0;
const plain=x=>x!==null&&typeof x==='object'&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
function copyValue(value,depth=0,seen=new WeakSet()){
    if(depth>64)throw fail('primary-intent-payload-unrepresentable');
    if(value===null||value===undefined||typeof value==='string'||typeof value==='boolean')return value;
    if(typeof value==='number'&&Number.isFinite(value))return value;
    if(typeof value!=='object'||seen.has(value))throw fail('primary-intent-payload-unrepresentable');
    seen.add(value);
    if(value instanceof Date){
        if(!Number.isFinite(value.getTime()))throw fail('primary-intent-payload-unrepresentable');
        seen.delete(value);return new Date(value.getTime());
    }
    if(Object.getOwnPropertySymbols(value).length)throw fail('primary-intent-payload-unrepresentable');
    let result;
    if(Array.isArray(value)){
        if(Object.keys(value).length!==value.length)throw fail('primary-intent-payload-unrepresentable');
        result=[];
        for(let index=0;index<value.length;index++){
            const descriptor=Object.getOwnPropertyDescriptor(value,index);
            if(!descriptor||!own(descriptor,'value'))throw fail('primary-intent-payload-unrepresentable');
            result.push(copyValue(descriptor.value,depth+1,seen));
        }
    }else if(plain(value)){
        result=Object.fromEntries(Object.keys(value).map(key=>{
            if(['__proto__','constructor','prototype'].includes(key))throw fail('primary-intent-payload-unrepresentable');
            const descriptor=Object.getOwnPropertyDescriptor(value,key);
            if(!own(descriptor,'value'))throw fail('primary-intent-payload-unrepresentable');
            return [key,copyValue(descriptor.value,depth+1,seen)];
        }));
    }else throw fail('primary-intent-payload-unrepresentable');
    seen.delete(value);
    return Object.freeze(result);
}
function equal(a,b,depth=0){
    if(Object.is(a,b))return true;
    if(depth>64||!a||!b||typeof a!=='object'||typeof b!=='object'||
        Object.prototype.toString.call(a)!==Object.prototype.toString.call(b))return false;
    if(Object.prototype.toString.call(a)==='[object Date]')return Object.is(a.getTime(),b.getTime());
    if(!['[object Array]','[object Object]'].includes(Object.prototype.toString.call(a)))return false;
    if(Array.isArray(a)&&a.length!==b.length)return false;
    const keys=Object.keys(a).sort(),others=Object.keys(b).sort();
    return keys.length===others.length&&keys.every((key,i)=>key===others[i]&&equal(a[key],b[key],depth+1));
}
function outcome(ok,committed,duplicate,intentId,reason){
    return Object.freeze({ok,committed,duplicate,intentId,...(reason?{reason}:{})});
}
export function createPrimaryGenerationIntentOutbox({service=indexedDBService,admission}={}){
    const handles=new WeakMap();
    const current=token=>ownsPrimaryDeviceAdmissionToken(admission,token);
    function capture({token,entry,intentId,binding}={}){
        if(!current(token))throw fail('primary-intent-context-changed');
        if(intentId===undefined){
            try{intentId='intent-'+globalThis.crypto.randomUUID();}catch(_){throw fail('primary-intent-id-unavailable');}
        }
        if(!validId(intentId)||!plain(entry)||['key','ownerUid','primaryIntent','originalKind','originalEntry'].some(key=>own(entry,key)))
            throw fail('primary-intent-invalid');
        const originalEntry=copyValue(entry);
        if(!isKnownPrimaryOriginalKind(originalEntry.kind)||originalEntry.status!=='pending'||!Number.isFinite(originalEntry.ts))
            throw fail('primary-intent-invalid');
        const identity=token.identity;
        if(identity?.uid!==identity?.ownerUid||!text(identity?.ownerRevision)||!text(identity?.datasetRevision))
            throw fail('primary-intent-context-changed');
        const bound=isDurablePrimaryGenerationBindingCurrent(binding,admission,token);
        const stamp=Object.freeze({protocol:1,state:bound?'bound':'unverified',intentId,
            ownerUid:identity.ownerUid,ownerRevision:identity.ownerRevision,datasetRevision:identity.datasetRevision,
            generation:bound?binding.generation:null,activeKind:bound?binding.activeKind:null,
            receiptDigest:bound?binding.receiptDigest:null,controlHash:bound?binding.controlHash:null,
            controlRevision:bound?binding.controlRevision:null,controlCount:bound?binding.controlCount:null});
        if(!current(token))throw fail('primary-intent-context-changed');
        const handle=Object.freeze({stamp});
        const row=Object.freeze({kind:PRIMARY_GENERATION_INTENT_KIND,ownerUid:identity.ownerUid,
            status:'pending',ts:originalEntry.ts,originalKind:originalEntry.kind,originalEntry,primaryIntent:stamp});
        const captured={token,row,busy:false,used:false};
        admittedRows.set(row,()=>captured.busy&&!captured.used&&current(token));
        handles.set(handle,captured);
        return handle;
    }
    async function append(handle){
        const captured=handles.get(handle);
        if(!captured||captured.used||captured.busy||!current(captured.token))throw fail('primary-intent-context-changed');
        if(typeof service?.coalesceMainQueue!=='function')throw fail('primary-intent-storage-unavailable');
        captured.busy=true;
        let duplicate=false;
        const row=captured.row;
        try{
            // Enter the actual tracked IDB outbox transaction immediately.
            // All original kinds share this index partition: uniqueness is
            // durable across connections, kinds and page restarts.
            const queued=await service.coalesceMainQueue(PRIMARY_GENERATION_INTENT_KIND,(_eligible,rows)=>{
                if(!current(captured.token)||service.db?.version!==23||service.db?.name!==service.dbName)
                    throw fail('primary-intent-context-changed');
                const matches=rows.filter(existing=>existing?.primaryIntent?.intentId===row.primaryIntent.intentId);
                if(matches.length){
                    const {key:_key,...existing}=matches[0];
                    if(matches.length!==1||!equal(existing,row))throw fail('primary-intent-id-conflict');
                    duplicate=true;return null;
                }
                return {entry:row,remove:[]};
            },()=>current(captured.token));
            if(!queued&&!duplicate)throw fail('primary-intent-not-confirmed');
            captured.used=true;
            return current(captured.token)?outcome(true,true,duplicate,row.primaryIntent.intentId):
                outcome(false,true,duplicate,row.primaryIntent.intentId,'primary-intent-committed-context-changed');
        }finally{captured.busy=false;}
    }
    return Object.freeze({capture,append});
}
