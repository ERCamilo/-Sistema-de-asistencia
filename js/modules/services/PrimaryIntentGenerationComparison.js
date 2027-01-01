/**
 * Inactive read-only comparison of an exact durable original queue row to
 * a fresh server generation observation. Never sends, modifies, relabels,
 * retires, or authorizes the intent. A match only identifies its origin at
 * the observed server time; a later atomic server guard remains mandatory.
 */
import {indexedDBService} from './IndexedDBService.js';
import {ownsPrimaryDeviceAdmissionToken} from './PrimaryDeviceAdmission.js';
import {captureDurablePrimaryGenerationBinding,isDurablePrimaryGenerationBindingCurrent,matchesDurablePrimaryGenerationReceipt} from './PrimaryDurableGenerationBinding.js';
import {PRIMARY_CLOUD_COMMIT_RECEIPT_KEY} from './PrimaryCloudLocalCommit.js';
import {observeFreshPrimaryGenerationControl} from './PrimaryFreshGenerationControl.js';
import {isNewerPrimaryControlReadTime} from './PrimaryGenerationControl.js';
import {PRIMARY_GENERATION_INTENT_KIND,isKnownPrimaryOriginalKind} from './PrimaryGenerationIntentKind.js';

const fields=['ownerUid','ownerRevision','datasetRevision','generation','activeKind','receiptDigest','controlHash','controlRevision','controlCount'];
const stampFields=['protocol','state','intentId',...fields];
const rowFields=['key','kind','ownerUid','status','ts','originalKind','originalEntry','primaryIntent'];
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const shape=(value,keys)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(k=>own(value,k));
const blocked=reason=>Object.freeze({matches:false,reason,writeAuthorized:false});
const fail=code=>Object.assign(Error('Primary intent comparison: '+code),{code});
function equal(a,b,depth=0){
    if(Object.is(a,b))return true;
    if(depth>64||!a||!b||typeof a!=='object'||typeof b!=='object')return false;
    const tag=Object.prototype.toString.call(a);
    if(tag!==Object.prototype.toString.call(b))return false;
    if(tag==='[object Date]')return Object.is(a.getTime(),b.getTime());
    if(tag!=='[object Object]'&&tag!=='[object Array]')return false;
    if(Array.isArray(a)&&a.length!==b.length)return false;
    const keys=Object.keys(a).sort(),other=Object.keys(b).sort();
    return keys.length===other.length&&keys.every((k,i)=>k===other[i]&&equal(a[k],b[k],depth+1));
}
function validRow(row,key){
    return shape(row,rowFields)&&row.key===key&&row.kind===PRIMARY_GENERATION_INTENT_KIND&&row.status==='pending'&&
        Number.isFinite(row.ts)&&isKnownPrimaryOriginalKind(row.originalKind)&&row.originalEntry?.kind===row.originalKind&&
        row.originalEntry.status==='pending'&&row.originalEntry.ts===row.ts&&shape(row.primaryIntent,stampFields)&&
        row.primaryIntent.protocol===1&&row.primaryIntent.state==='bound'&&row.ownerUid===row.primaryIntent.ownerUid&&
        typeof row.primaryIntent.intentId==='string'&&/^intent-[A-Za-z0-9_-]{1,96}$/.test(row.primaryIntent.intentId);
}
function matchesBinding(row,binding){
    return binding?.verified===true&&binding.generation==='legacy'&&binding.activeKind==='legacy'&&
        /^[a-f0-9]{64}$/.test(binding.receiptDigest||'')&&binding.controlHash===null&&binding.controlRevision===null&&binding.controlCount===null&&
        fields.every(k=>row.primaryIntent[k]===binding[k]);
}
function readSnapshot(db,key,current,timeoutMs){
    return new Promise((resolve,reject)=>{
        let tx,timer,row,receipt,finished=false;
        const finish=error=>{
            if(finished)return;finished=true;clearTimeout(timer);
            if(error)reject(error);
            else if(!current())reject(fail('primary-fresh-context-changed'));
            else resolve({row,receipt});
        };
        try{
            if(!current())throw fail('primary-fresh-context-changed');
            tx=db.transaction(['mainSyncOutbox','settings'],'readonly');
            tx.onabort=()=>finish(fail('primary-fresh-local-unavailable'));
            tx.onerror=()=>finish(fail('primary-fresh-local-unavailable'));
            tx.oncomplete=()=>finish();
            const store=tx.objectStore('mainSyncOutbox');
            if(store.keyPath!=='key'||!store.autoIncrement)throw fail('primary-fresh-local-unavailable');
            const settings=tx.objectStore('settings');
            if(settings.keyPath!=='key')throw fail('primary-fresh-local-unavailable');
            const receiptRequest=settings.get(PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
            receiptRequest.onsuccess=()=>{receipt=receiptRequest.result;};
            receiptRequest.onerror=()=>finish(fail('primary-fresh-local-unavailable'));
            const request=store.get(key);
            request.onsuccess=()=>{row=request.result;};
            request.onerror=()=>finish(fail('primary-fresh-local-unavailable'));
            timer=setTimeout(()=>{try{tx.abort();}catch(_){}finish(fail('primary-fresh-timeout'));},timeoutMs);
        }catch(error){try{tx?.abort();}catch(_){}finish(error?.code?error:fail('primary-fresh-local-unavailable'));}
    });
}
export async function comparePrimaryIntentWithFreshServer({service=indexedDBService,key,projectId,admission,token,
    getUser,fetcher,timeoutMs=30000}={}){
    if(!Number.isSafeInteger(key)||key<1||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)
        return blocked('original-intent-needs-review');
    const now=()=>globalThis.performance?.now?.()??Date.now();
    const deadline=now()+timeoutMs;
    const left=()=>{const ms=Math.ceil(deadline-now());if(ms<1)throw fail('primary-fresh-timeout');return ms;};
    let db;
    const current=()=>ownsPrimaryDeviceAdmissionToken(admission,token)&&(!db||service.db===db);
    if(!current())return blocked('primary-fresh-context-changed');
    async function bounded(operation){
        let timer;
        try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('primary-fresh-timeout')),left());})]);}
        finally{clearTimeout(timer);}
    }
    const check=()=>{left();if(!current())throw fail('primary-fresh-context-changed');};
    try{
        await bounded(()=>service.init());db=service.db;
        check();
        if(db?.name!==service.dbName||db?.version!==23||!db.objectStoreNames.contains('mainSyncOutbox'))
            return blocked('primary-fresh-local-unavailable');
        const initial=await readSnapshot(db,key,current,left());check();
        const original=initial.row;
        if(!validRow(original,key)||original.ownerUid!==token.identity.ownerUid)
            return blocked('original-intent-needs-review');
        const first=await captureDurablePrimaryGenerationBinding({admission,token,db,projectId,timeoutMs:left()});
        check();
        if(!first.ok||!isDurablePrimaryGenerationBindingCurrent(first.binding,admission,token)||
            !matchesBinding(original,first.binding)||!matchesDurablePrimaryGenerationReceipt(first.binding,initial.receipt,admission,token))
            return blocked('original-intent-needs-review');
        const observed=await observeFreshPrimaryGenerationControl({projectId,admission,token,getUser,fetcher,timeoutMs:left()});
        check();
        if(!observed.ok)return blocked(observed.reason);
        if(!isNewerPrimaryControlReadTime(observed.observation.readTime,initial.receipt.sourceProof.readTime))
            return blocked('server-observation-not-newer');
        if(observed.observation.exists!==false)return blocked('server-generation-needs-review');
        // Never certify a row or a receipt that changed during the fresh
        // network observation. Reading twice still isn't an atomic write.
        const second=await captureDurablePrimaryGenerationBinding({admission,token,db,projectId,timeoutMs:left()});
        check();
        if(!second.ok||!isDurablePrimaryGenerationBindingCurrent(second.binding,admission,token)||
            !matchesBinding(original,second.binding)||!equal(first.binding,second.binding))
            return blocked('local-binding-changed');
        const final=await readSnapshot(db,key,current,left());check();
        if(!matchesDurablePrimaryGenerationReceipt(first.binding,final.receipt,admission,token)||
            !matchesDurablePrimaryGenerationReceipt(second.binding,final.receipt,admission,token))return blocked('local-binding-changed');
        const retained=final.row;
        if(!validRow(retained,key)||!equal(original,retained))
            return blocked('original-intent-changed');
        return Object.freeze({matches:true,reason:'original-generation-matches',
            readTime:observed.observation.readTime,writeAuthorized:false});
    }catch(error){
        if(!current())return blocked('primary-fresh-context-changed');
        if(error?.code==='primary-fresh-timeout'||now()>=deadline)return blocked('primary-fresh-timeout');
        return blocked('primary-fresh-local-unavailable');
    }
}
