/**
 * Atomic local transition for a prepared primary cloud download.
 * No cloud calls, no queue deletion, no cross-device write permission.
 * Caller must hold the existing owner-bound preparation fence and verify
 * the receipt / finalize its lifecycle before normal synchronization.
 */
import { capturePrimaryLocalBaseline, PRIMARY_LOCAL_BASELINE_STORES } from './PrimaryLocalBaseline.js';
import { primaryCloudIdentitiesAreDistinct } from './PrimaryCloudIdentity.js';
import { getLocalOwnerUid, getLocalOwnerRevision } from './LocalDataOwner.js';
import { ownsActiveCloudDownload, cloudDownloadFenceMatches, isCloudDownloadFenced, readDatasetReplacement, confirmedCloudDownloadRevision } from './CrossTabDatasetGuard.js';

export const PRIMARY_CLOUD_COMMIT_RECEIPT_KEY='primaryCloudLocalCommitReceiptV1';
const stores=Object.keys(PRIMARY_LOCAL_BASELINE_STORES);
const targets=['employees','positions','leaders','attendance'];
const handles=new WeakMap();
const sealedReceipts=new WeakSet();
const fail=code=>Object.assign(new Error('Local cloud download: '+code),{code});
const map=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const text=x=>typeof x==='string'&&x.length>0;

function same(a,b,depth=0,seenA=new WeakSet(),seenB=new WeakSet()){
    if(Object.is(a,b))return true;
    if(depth>64||!a||!b||typeof a!=='object'||typeof b!=='object')return false;
    const type=Object.prototype.toString.call(a);
    if(type!==Object.prototype.toString.call(b))return false;
    if(type==='[object Date]')return Object.is(Date.prototype.getTime.call(a),Date.prototype.getTime.call(b));
    if(type!=='[object Array]'&&type!=='[object Object]')return false;
    if(seenA.has(a)||seenB.has(b))return false;
    seenA.add(a);seenB.add(b);
    if(Array.isArray(a)&&a.length!==b.length)return false;
    const keys=Object.keys(a),other=Object.keys(b);
    return keys.length===other.length&&keys.every((key,i)=>key===other[i]&&same(a[key],b[key],depth+1,seenA,seenB));
}
// Conservative admission for the independent financial-recovery workstream:
// the local transaction cannot silently remove or replace an embedded ledger.
// Missing and empty arrays mean no evidence; any nonempty difference needs
// separate reconciliation before this route is enabled.
const financeFields=['loans','loanAgreements','advances','bonuses','deductions'];
export function primaryEmbeddedFinanceMatches(before,after){
    if(!Array.isArray(before)||!Array.isArray(after))return false;
    const collect=rows=>{
        const ids=new Map();
        for(const row of rows){
            const id=String(row?.id??'').trim();
            if(!id||ids.has(id))return null;
            ids.set(id,row);
        }
        return ids;
    };
    const a=collect(before),b=collect(after);
    if(!a||!b)return false;
    const evidence=value=>value==null||(Array.isArray(value)&&value.length===0)?null:value;
    for(const id of new Set([...a.keys(),...b.keys()])){
        for(const key of financeFields){
            if(!same(evidence(a.get(id)?.[key]),evidence(b.get(id)?.[key])))return false;
        }
    }
    return true;
}
function owns(identity){
    return text(identity?.ownerUid)&&text(identity?.revision)&&
        getLocalOwnerUid()===identity.ownerUid&&getLocalOwnerRevision()===identity.revision;
}
function fenceIsCurrent(identity,token,isCurrent){
    try{
        return owns(identity)&&typeof isCurrent==='function'&&isCurrent(identity)===true&&
            ownsActiveCloudDownload(token)&&JSON.parse(token).reason==='cloud-download-preparing'&&
            cloudDownloadFenceMatches(token,{auth:{expectedUid:identity.ownerUid},owner:identity.ownerUid,ownerRevision:identity.revision});
    }catch(_){return false;}
}
function operationFromFence(token){
    try{
        const info=JSON.parse(token);
        const operation=info?.downloadContext?.localCommitId;
        return text(operation)?operation:null;
    }catch(_){return null;}
}
function result(reason,committed=false,receipt){
    return {ok:false,committed,reason,...(receipt?{receipt}:{})};
}

// The returned handle keeps the exact original rows private, preventing a
// caller from modifying or substituting the comparison after the read.
export async function captureLocalCloudDownload({db,identity,isCurrent,maxRows=100000,timeoutMs=15000}={}){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    const current=()=>{try{return owns(owner)&&typeof isCurrent==='function'&&isCurrent(owner)===true;}catch(_){return false;}};
    if(!current())throw fail('primary-context-changed');
    const baseline=await capturePrimaryLocalBaseline({db,context:owner,isCurrent:current,maxRows,timeoutMs});
    if(!current())throw fail('primary-context-changed');
    if(baseline.stores.mainSyncOutbox.length||baseline.stores.sync_queue.length)throw fail('primary-local-pending');
    if(baseline.stores.settings.some(row=>row.key==='attendanceRecoveryProtection')||
        baseline.stores.attendance.some(row=>row.value?.recoveryProtected===true))throw fail('primary-local-protected-attendance');
    if(isCloudDownloadFenced(readDatasetReplacement())&&
        baseline.stores.settings.some(row=>row.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY))throw fail('primary-receipt-review-required');
    const handle=Object.freeze({});
    handles.set(handle,{db,owner,baseline});
    return handle;
}

function prepareRows(input,entityScope){
    // The actual DataOps preflight produces JSON. Do not silently normalize
    // unsupported values if another caller invokes this transaction directly.
    const json=JSON.stringify(input);
    const copy=JSON.parse(json);
    if(!same(input,copy)||!map(copy)||!Array.isArray(copy.employees)||!Array.isArray(copy.positions)||
        !Array.isArray(copy.leaders)||!map(copy.attendance)||!map(copy.settings)||
        !primaryCloudIdentitiesAreDistinct(copy,entityScope))throw fail('primary-invalid-plan');
    const attendance=Object.entries(copy.attendance).map(([key,value])=>{
        const {recoveryProtected:_localOnly,...record}=value;
        return {key,...record};
    });
    return {employees:copy.employees,positions:copy.positions,leaders:copy.leaders,attendance,
        settings:{...copy.settings,key:'app'}};
}
// Stable across source row order and IndexedDB cursor order. Preserve scalar
// values and all record fields; sorting is only for the receipt representation.
function stableJSON(value){
    if(Array.isArray(value))return '['+value.map(stableJSON).join(',')+']';
    if(map(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stableJSON(value[k])).join(',')+'}';
    const encoded=JSON.stringify(value);
    if(typeof encoded!=='string'||(typeof value==='number'&&!Number.isFinite(value)))throw fail('primary-invalid-receipt-data');
    return encoded;
}
async function digestRows(rows){
    // DB primary keys can be strings or numbers; use IndexedDB's own ordering.
    const ordered=Object.fromEntries(targets.map(name=>[name,[...rows[name]].sort((a,b)=>
        indexedDB.cmp(a[PRIMARY_LOCAL_BASELINE_STORES[name]],b[PRIMARY_LOCAL_BASELINE_STORES[name]]))]));
    ordered.settings=rows.settings;
    const bytes=new TextEncoder().encode(stableJSON(ordered));
    const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
}

// onabort is the only definitive proof an opened transaction did not commit.
// An uncertain/post-commit context change must leave the caller's fence held.
export async function commitLocalCloudDownload({plan,prepared,entityScope,cloudDownloadToken,isCurrent,subscribe,timeoutMs=15000}={}){
    const entry=handles.get(plan);
    if(!entry)return result('primary-invalid-plan');
    handles.delete(plan);
    const {db,owner,baseline}=entry;
    const current=()=>fenceIsCurrent(owner,cloudDownloadToken,isCurrent);
    if(!current())return result('primary-context-changed');
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)return result('primary-invalid-plan');
    let rows,receipt;
    try{
        rows=prepareRows(prepared,entityScope);
        if(!primaryEmbeddedFinanceMatches(baseline.stores.employees.map(row=>row.value),rows.employees))
            return result('primary-financial-review-required');
        const payloadDigest=await digestRows(rows);
        receipt={key:PRIMARY_CLOUD_COMMIT_RECEIPT_KEY,status:'local-committed',ownerUid:owner.ownerUid,
            revision:owner.revision,replacementToken:cloudDownloadToken,
            localCommitId:operationFromFence(cloudDownloadToken),payloadDigest,
            counts:Object.fromEntries(targets.map(name=>[name,rows[name].length]))};
    }catch(error){return result(error?.code||'primary-plan-unavailable');}
    if(!current())return result('primary-context-changed');
    return new Promise(resolve=>{
        let tx,problem=null,settled=false,pending=stores.length,timer,uncertainTimer,unsubscribe;
        const finish=value=>{
            if(settled)return;
            settled=true;clearTimeout(timer);clearTimeout(uncertainTimer);
            try{unsubscribe?.();}catch(_){}
            resolve(value);
        };
        function abort(reason){
            problem=problem||reason;
            try{tx.abort();}catch(_){/* transaction may already be completing */}
        }
        function check(){
            if(settled)return false;
            if(!current()){abort('primary-context-changed');return false;}
            return !problem;
        }
        function watch(req){
            req.addEventListener('success',check,{once:true});
            return req;
        }
        function verified(){
            if(--pending||!check())return;
            try{
                for(const name of targets){
                    const store=tx.objectStore(name);
                    watch(store.clear());
                    for(const row of rows[name])watch(store.add(row));
                }
                const settings=tx.objectStore('settings');
                watch(settings.put(rows.settings));watch(settings.put(receipt));
                // Projects, project config, other settings and both queues are
                // never cleared; all independent domains remain untouched.
            }catch(_){abort('primary-write-failed');}
        }
        try{
            tx=db.transaction(stores,'readwrite');
        }catch(_){finish(result('primary-transaction-unavailable'));return;}
        tx.onabort=()=>finish(result(problem||'primary-transaction-aborted'));
        tx.onerror=()=>{problem=problem||'primary-transaction-failed';};
        tx.oncomplete=()=>{
            if(problem||!current())finish(result(problem||'primary-committed-context-changed',true,receipt));
            else finish({ok:true,committed:true,receipt});
        };
        timer=setTimeout(()=>{
            abort('primary-transaction-timeout');
            uncertainTimer=setTimeout(()=>finish(result('primary-transaction-uncertain',null)),1000);
        },timeoutMs);
        try{
            if(typeof subscribe==='function')unsubscribe=subscribe(()=>{if(!current())abort('primary-context-changed');});
            if(!check())return;
            for(const name of stores){
                const store=tx.objectStore(name);
                if(store.keyPath!==PRIMARY_LOCAL_BASELINE_STORES[name]){abort('primary-schema-mismatch');return;}
                const expected=baseline.stores[name];let i=0;
                const req=store.openCursor();
                req.onsuccess=()=>{
                    try{
                        if(!check())return;
                        const cursor=req.result;
                        if(!cursor){
                            if(i!==expected.length){abort('primary-baseline-changed');return;}
                            verified();return;
                        }
                        const row=expected[i++];
                        if(!row||!same(cursor.primaryKey,row.key)||!same(cursor.value,row.value)){
                            abort('primary-baseline-changed');return;
                        }
                        cursor.continue();
                    }catch(_){abort('primary-read-failed');}
                };
            }
        }catch(_){abort('primary-read-failed');}
    });
}


// The digest is asynchronous, so recheck the exact baseline under one
// readonly transaction after it finishes. This is still snapshot evidence:
// a separate finalization guard must cover the later publication boundary.
function recheckBaseline(db,baseline,current,timeoutMs){
    if(!current())return Promise.resolve(false);
    return new Promise(resolve=>{
        let tx,done=false,timer,pending=stores.length;
        function finish(value){if(done)return;done=true;clearTimeout(timer);resolve(value);}
        function abort(){try{tx.abort();}catch(_){}finish(false);}
        try{tx=db.transaction(stores,'readonly');}catch(_){finish(false);return;}
        tx.onabort=()=>finish(false);
        tx.onerror=()=>finish(false);
        tx.oncomplete=()=>finish(pending===0&&current());
        timer=setTimeout(abort,timeoutMs);
        try{
            for(const name of stores){
                const store=tx.objectStore(name);
                if(store.keyPath!==PRIMARY_LOCAL_BASELINE_STORES[name]){abort();return;}
                const expected=baseline.stores[name];let n=0;
                const req=store.openCursor();
                req.onsuccess=()=>{
                    try{
                        if(done)return;
                        if(!current()){abort();return;}
                        const cursor=req.result;
                        if(!cursor){
                            if(n!==expected.length){abort();return;}
                            pending--;return;
                        }
                        const row=expected[n++];
                        if(!row||!same(cursor.primaryKey,row.key)||!same(cursor.value,row.value)){abort();return;}
                        cursor.continue();
                    }catch(_){abort();}
                };
            }
        }catch(_){abort();}
    });
}

// Read-only recovery: a freshly opened page can inspect a prior commit while
// the exact owner-bound preparation marker remains visible. A receipt is not
// permission to finalize a marker, write to the cloud or discard a later row.
async function verifyLocalCloudCommitEvidence({db,identity,cloudDownloadToken,isCurrent,maxRows=100000,timeoutMs=15000}={}){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    const current=()=>{
        try{return owns(owner)&&typeof isCurrent==='function'&&isCurrent(owner)===true&&
            readDatasetReplacement()===cloudDownloadToken&&isCloudDownloadFenced(cloudDownloadToken)&&
            cloudDownloadFenceMatches(cloudDownloadToken,{auth:{expectedUid:owner.ownerUid},owner:owner.ownerUid,ownerRevision:owner.revision});}
        catch(_){return false;}
    };
    if(!current())return {verified:false,reason:'primary-context-changed'};
    try{
        const baseline=await capturePrimaryLocalBaseline({db,context:owner,isCurrent:current,maxRows,timeoutMs});
        const receipt=baseline.stores.settings.find(row=>row.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)?.value;
        // A new marker for the same explicit operation can follow the original
        // preparation token. Only the exact operation ID and owner binding can
        // link the local receipt across that publication.
        const sameOperation=receipt?.replacementToken===cloudDownloadToken||
            (text(receipt?.localCommitId)&&operationFromFence(cloudDownloadToken)===receipt.localCommitId&&
            operationFromFence(receipt.replacementToken)===receipt.localCommitId&&
            cloudDownloadFenceMatches(receipt.replacementToken,{auth:{expectedUid:owner.ownerUid},owner:owner.ownerUid,ownerRevision:owner.revision}));
        if(!receipt||!['local-committed','ready-to-publish'].includes(receipt.status)||receipt.ownerUid!==owner.ownerUid||
            receipt.revision!==owner.revision||!sameOperation||
            !/^[a-f0-9]{64}$/.test(receipt.payloadDigest||''))return {verified:false,reason:'primary-receipt-mismatch'};
        if(baseline.stores.mainSyncOutbox.length||baseline.stores.sync_queue.length)
            return {verified:false,reason:'primary-local-pending'};
        if(baseline.stores.settings.some(row=>row.key==='attendanceRecoveryProtection')||
            baseline.stores.attendance.some(row=>row.value?.recoveryProtected===true))
            return {verified:false,reason:'primary-local-protected-attendance'};
        const rows=Object.fromEntries(targets.map(name=>[name,baseline.stores[name].map(row=>row.value)]));
        rows.settings=baseline.stores.settings.find(row=>row.key==='app')?.value;
        if(!map(rows.settings)||targets.some(name=>receipt.counts?.[name]!==rows[name].length))
            return {verified:false,reason:'primary-receipt-mismatch'};
        // Reject unknown non-JSON structured values rather than allowing their
        // normalized spelling to masquerade as the original committed record.
        if(!same(rows,JSON.parse(JSON.stringify(rows))))return {verified:false,reason:'primary-receipt-mismatch'};
        const digest=await digestRows(rows);
        if(!current())return {verified:false,reason:'primary-context-changed'};
        if(digest!==receipt.payloadDigest)return {verified:false,reason:'primary-receipt-mismatch'};
        if(!await recheckBaseline(db,baseline,current,timeoutMs))return {verified:false,reason:'primary-baseline-changed'};
        if(!current())return {verified:false,reason:'primary-context-changed'};
        return {verified:true,snapshotOnly:true,receipt,baseline,owner,current};
    }catch(error){return {verified:false,reason:error?.code||'primary-receipt-unavailable'};}
}


export async function verifyLocalCloudCommit(options){
    const evidence=await verifyLocalCloudCommitEvidence(options);
    return evidence.verified?{verified:true,snapshotOnly:true,receipt:evidence.receipt}:evidence;
}

/** A verified seal is an in-memory capability bound to the durable receipt
 * and its exact in-progress generation, not a caller-supplied object. */
export function isSealedCloudCommitReceipt(receipt,token){
    return !!receipt&&sealedReceipts.has(receipt)&&receipt.status==='ready-to-publish'&&
        receipt.sealedToken===token&&receipt.sealedRevision===confirmedCloudDownloadRevision(token)&&
        receipt.localCommitId===operationFromFence(token);
}

/** Seal only the receipt, in a second compare-and-write transaction while
 * the owner-bound protection is still held. Startup can distinguish a
 * committed-but-not-published download from a completed one. */
export async function sealLocalCloudCommit(options={}){
    const {db,cloudDownloadToken,timeoutMs=15000}=options;
    const revision=confirmedCloudDownloadRevision(cloudDownloadToken);
    const operation=operationFromFence(cloudDownloadToken);
    if(!revision||!operation||JSON.parse(cloudDownloadToken).reason!=='cloud-download-in-progress')
        return {ok:false,sealed:false,reason:'primary-receipt-generation-unverified'};
    const evidence=await verifyLocalCloudCommitEvidence(options);
    if(!evidence.verified)return {ok:false,sealed:false,reason:evidence.reason};
    const {baseline,receipt}=evidence;
    const current=()=>evidence.current()&&confirmedCloudDownloadRevision(cloudDownloadToken)===revision;
    if(!current()||receipt.localCommitId!==operation)return {ok:false,sealed:false,reason:'primary-context-changed'};
    const sealed=Object.freeze({...receipt,status:'ready-to-publish',sealedRevision:revision,sealedToken:cloudDownloadToken,
        counts:Object.freeze({...receipt.counts})});
    return new Promise(resolve=>{
        let tx,done=false,timer,uncertainTimer,problem=null,pending=stores.length;
        function finish(value){if(done)return;done=true;clearTimeout(timer);clearTimeout(uncertainTimer);resolve(value);}
        function abort(reason){
            problem=problem||reason;
            try{tx.abort();}catch(_){}
        }
        function check(){if(done)return false;if(!current()){abort('primary-context-changed');return false;}return !problem;}
        function verified(){
            if(--pending||!check())return;
            try{tx.objectStore('settings').put(sealed).addEventListener('success',check,{once:true});}
            catch(_){abort('primary-receipt-seal-failed');}
        }
        try{tx=db.transaction(stores,'readwrite');}catch(_){finish({ok:false,sealed:false,reason:'primary-transaction-unavailable'});return;}
        tx.onabort=()=>finish({ok:false,sealed:false,reason:problem||'primary-transaction-aborted'});
        tx.onerror=()=>{problem=problem||'primary-transaction-failed';};
        tx.oncomplete=()=>{
            if(problem||!current()){finish({ok:false,sealed:true,receipt:sealed,reason:problem||'primary-context-changed'});return;}
            sealedReceipts.add(sealed);
            finish({ok:true,sealed:true,receipt:sealed});
        };
        timer=setTimeout(()=>{
            abort('primary-transaction-timeout');
            uncertainTimer=setTimeout(()=>finish({ok:false,sealed:null,reason:'primary-transaction-uncertain'}),1000);
        },timeoutMs);
        try{
            for(const name of stores){
                const store=tx.objectStore(name);
                if(store.keyPath!==PRIMARY_LOCAL_BASELINE_STORES[name]){abort('primary-schema-mismatch');return;}
                const expected=baseline.stores[name];let index=0;
                const request=store.openCursor();
                request.onsuccess=()=>{
                    try{
                        if(!check())return;
                        const cursor=request.result;
                        if(!cursor){
                            if(index!==expected.length){abort('primary-baseline-changed');return;}
                            verified();return;
                        }
                        const row=expected[index++];
                        if(!row||!same(cursor.primaryKey,row.key)||!same(cursor.value,row.value)){
                            abort('primary-baseline-changed');return;
                        }
                        cursor.continue();
                    }catch(_){abort('primary-read-failed');}
                };
            }
        }catch(_){abort('primary-read-failed');}
    });
}
