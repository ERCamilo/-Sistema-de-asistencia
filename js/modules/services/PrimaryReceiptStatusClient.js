/**
 * Inactive client-side diagnostic adapter for the future receipt service.
 * No default network transport, no UI/runtime caller, no sending attendance,
 * changing queue rows, relabeling generations, or retirement. The injected
 * transport is not inherently trusted; all results are diagnostic only.
 */
import {indexedDBService} from './IndexedDBService.js';
import {ownsPrimaryDeviceAdmissionToken,isPrimaryDeviceAdmissionUser} from './PrimaryDeviceAdmission.js';
import {preparePrimaryAttendanceIntent} from './PrimaryCanonicalAttendanceIntent.js';
import {encodePrimaryCanonicalValue,decodePrimaryCanonicalValue} from './PrimaryIntentCanonicalCodec.js';

const statuses=new Set(['same-generation-observation','retained-candidate','superseded-needs-review','excluded-needs-review','unknown-needs-review']);
const perms={writeAuthorized:false,resendAuthorized:false,retirementAuthorized:false};
const held=()=>Object.freeze({status:'held',items:Object.freeze([]),...perms});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>own(o,k));
const validKey=k=>Number.isSafeInteger(k)&&k>0;
const failure=()=>Error('Primary receipt status unavailable');

function readRows(db,keys,current,remaining){
    return new Promise((resolve,reject)=>{
        let tx,timer,finished=false;
        const rows=new Array(keys.length);
        const finish=error=>{
            if(finished)return;
            finished=true;clearTimeout(timer);
            if(error||!current())reject(error||failure());
            else resolve(rows);
        };
        try{
            if(!current())throw failure();
            tx=db.transaction(['mainSyncOutbox'],'readonly');
            tx.onabort=()=>finish(failure());tx.onerror=()=>finish(failure());
            tx.oncomplete=()=>finish();
            const store=tx.objectStore('mainSyncOutbox');
            if(store.keyPath!=='key'||!store.autoIncrement)throw failure();
            keys.forEach((key,index)=>{
                const req=store.get(key);
                req.onsuccess=()=>{rows[index]=req.result;};
                req.onerror=()=>finish(failure());
            });
            timer=setTimeout(()=>{try{tx.abort();}catch(_){}finish(failure());},remaining());
        }catch(error){try{tx?.abort();}catch(_){}finish(error);}
    });
}

/**
 * Looks up original protected daily intents even if their original dataset
 * revision is older than the currently admitted local dataset. That is
 * essential for historical review; it is NOT a new binding or permission.
 * Query contains only intent IDs and digests, not employee/attendance data.
 */
export async function inspectPrimaryReceiptStatusesForLab({service=indexedDBService,admission,token,getUser,keys,invokeStatus,timeoutMs=10000}={}){
    if(!Array.isArray(keys)||keys.length<1||keys.length>20||
        typeof getUser!=='function'||typeof invokeStatus!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)return held();
    // Capture caller's requested local keys before any await.
    try{keys=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(keys,{maxBytes:4096}));}catch(_){return held();}
    if(!keys.every(validKey)||new Set(keys).size!==keys.length)return held();
    let user;
    try{user=getUser();}catch(_){return held();}
    if(!isPrimaryDeviceAdmissionUser(admission,token,user))return held();
    const owner=token.identity.ownerUid,clock=()=>globalThis.performance?.now?.()??Date.now(),deadline=clock()+timeoutMs;
    const controller=new AbortController();
    let db,timer;
    const current=()=>{
        try{return !controller.signal.aborted&&clock()<deadline&&ownsPrimaryDeviceAdmissionToken(admission,token)&&getUser()===user&&
            isPrimaryDeviceAdmissionUser(admission,token,user)&&(!db||service.db===db);}
        catch(_){return false;}
    };
    const check=()=>{if(!current())throw failure();};
    const remaining=()=>{check();return Math.max(1,Math.ceil(deadline-clock()));};
    const expiry=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(held());},timeoutMs);});
    const inspect=async()=>{
        try{
            check();db=service.db;check(); // diagnostic cannot initialize or upgrade a store
            if(db?.name!==service.dbName||db?.version!==23||!db.objectStoreNames.contains('mainSyncOutbox'))return held();
            const rows=await readRows(db,keys,current,remaining);check();
            const snapshots=[],items=[],seen=new Set();let bytes=0;
            for(let index=0;index<rows.length;index++){
                const row=rows[index];
                if(!row||row.key!==keys[index]||row.ownerUid!==owner)return held();
                const canonicalRow=encodePrimaryCanonicalValue(row,{maxBytes:512*1024});
                bytes+=new TextEncoder().encode(canonicalRow).byteLength;
                if(bytes>4*1024*1024)return held();
                const stable=decodePrimaryCanonicalValue(canonicalRow);
                const prepared=await preparePrimaryAttendanceIntent({row:stable,expectedOwnerUid:owner});check();
                if(!prepared.ok||stable.primaryIntent?.state!=='bound'||!/^g-[A-Za-z0-9_-]{1,64}$/.test(stable.primaryIntent.generation||'')||stable.primaryIntent.activeKind!=='replace'||stable.originalEntry?.scope?.enabled!==true||seen.has(stable.primaryIntent.intentId))return held();
                seen.add(stable.primaryIntent.intentId);
                snapshots.push(canonicalRow);
                items.push(Object.freeze({intentId:stable.primaryIntent.intentId,payloadDigest:prepared.digest}));
            }
            const body=Object.freeze({items:Object.freeze(items)});
            const raw=await invokeStatus(body,{user,signal:controller.signal});check();
            const response=decodePrimaryCanonicalValue(encodePrimaryCanonicalValue(raw,{maxBytes:32*1024}));
            if(!exact(response,['status','items'])||response.status!=='diagnostic-only'||!Array.isArray(response.items)||response.items.length!==items.length)return held();
            for(let i=0;i<items.length;i++){
                const answer=response.items[i];
                if(!exact(answer,['intentId','status'])||answer.intentId!==items[i].intentId||!statuses.has(answer.status))return held();
            }
            // Never report a diagnostic for a row changed while the service
            // was consulted, or following a changed owner/session/dataset.
            const final=await readRows(db,keys,current,remaining);check();
            if(final.some((row,i)=>!row||encodePrimaryCanonicalValue(row,{maxBytes:512*1024})!==snapshots[i]))return held();
            return Object.freeze({status:'diagnostic-only',items:Object.freeze(response.items.map((answer,i)=>
                Object.freeze({key:keys[i],intentId:answer.intentId,status:answer.status}))),...perms});
        }catch(_){return held();}
    };
    try{return await Promise.race([inspect(),expiry]);}
    finally{clearTimeout(timer);controller.abort();}
}
