/**
 * Atomic local transition for a prepared primary cloud download.
 * No cloud calls, no queue deletion, no cross-device write permission.
 * Caller must hold the existing owner-bound preparation fence and verify
 * the receipt / finalize its lifecycle before normal synchronization.
 */
import { capturePrimaryLocalBaseline, PRIMARY_LOCAL_BASELINE_STORES } from './PrimaryLocalBaseline.js';
import { primaryCloudIdentitiesAreDistinct } from './PrimaryCloudIdentity.js';
import {readCoherentPrimaryPlan,assertCoherentPrimaryRelations,assertCoherentModelRepresentation,bindCoherentSourceProof,verifyCoherentSourceProof,verifyCoherentSourceProofBinding,digestPrimarySourceText} from './PrimaryCoherentSourcePlan.js';
import { getLocalOwnerUid, getLocalOwnerRevision } from './LocalDataOwner.js';
import { ownsActiveCloudDownload, cloudDownloadFenceMatches, isCloudDownloadFenced, readDatasetReplacement, confirmedCloudDownloadRevision, isDatasetReplacementReady, DATASET_REPLACED_LS_KEY } from './CrossTabDatasetGuard.js';

export const PRIMARY_CLOUD_COMMIT_RECEIPT_KEY='primaryCloudLocalCommitReceiptV1';
const stores=Object.keys(PRIMARY_LOCAL_BASELINE_STORES);
const targets=['employees','positions','leaders','attendance'];
const handles=new WeakMap();
const sealedReceipts=new WeakMap();
const publishedReceipts=new WeakMap();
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


// A preparation proof is not a source or commit receipt. It permits only
// closing a no-op fence when all originally compared local rows are still
// exactly represented, the original owner/generation and predecessor agree,
// and the operation has not reached the next marker stage.
function preparationMarkerEvidence(raw,preparing){
    try{
        if(readDatasetReplacement()!==raw)return null;
        const storage=globalThis.localStorage;
        const dedicated=storage.getItem('asistencia_cloud_download_revision_v1');
        const info=raw===null?null:JSON.parse(raw);
        if(raw===null){
            return !preparing&&dedicated===null?{revision:null,previousAtomicCommitId:null}:null;
        }
        if(preparing){
            if(!isCloudDownloadFenced(raw)||info.reason!=='cloud-download-preparing'||info.downloadRecovering===true)return null;
        }else if(!isDatasetReplacementReady(raw))return null;
        const revision=info.cloudDownloadRevision??null,previousAtomicCommitId=(preparing?info.previousAtomicCommitId:info.atomicCommitId)??null;
        if((revision!==null&&!text(revision))||dedicated!==revision||
            (previousAtomicCommitId!==null&&!text(previousAtomicCommitId))||
            storage.getItem(DATASET_REPLACED_LS_KEY)!==raw||
            storage.getItem('asistencia_cloud_download_revision_v1')!==dedicated)return null;
        return {revision,previousAtomicCommitId};
    }catch(_){return null;}
}
function equalPreparationEvidence(a,b){
    return !!a&&!!b&&a.revision===b.revision&&a.previousAtomicCommitId===b.previousAtomicCommitId;
}
async function previousReceiptAgrees(baseline,evidence,owner,operationId,sourceRoot){
    const prior=baseline.stores.settings.find(row=>row.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)?.value;
    if(!prior)return evidence.previousAtomicCommitId===null;
    if(prior.status!=='published'||prior.ownerUid!==owner.ownerUid||prior.revision!==owner.revision||
        prior.localCommitId!==evidence.previousAtomicCommitId||prior.localCommitId===operationId||
        prior.sealedRevision!==evidence.revision||!prior.sourceProof)return false;
    const published=JSON.parse(prior.publishedToken);
    if(!isDatasetReplacementReady(prior.publishedToken)||published.reason!=='full-replace'||
        published.atomicCommitId!==prior.localCommitId||published.cloudDownloadRevision!==prior.sealedRevision)return false;
    return await verifyCoherentSourceProofBinding(prior.sourceProof,prior.payloadDigest,owner.ownerUid,sourceRoot,
        {revision:owner.revision,localCommitId:prior.localCommitId});
}
async function preparationDigest(baseline,evidence,operationId){
    // IndexedDB may contain data which JSON cannot represent without loss.
    // Do not certify an original snapshot by a normalizing hash in that case.
    const serialized=JSON.stringify(baseline);
    if(typeof serialized!=='string'||serialized.length>64*1024*1024||
        !same(baseline,JSON.parse(serialized)))throw fail('primary-preparation-baseline-unrepresentable');
    return await digestPrimarySourceText(stableJSON({kind:'primary-preparation-v1',operationId,
        evidence,baseline}));
}
export async function createPrimaryPreparationProof({plan,localCommitId,previousToken,isCurrent,sourceRoot,timeoutMs=15000}={}){
    const entry=handles.get(plan);
    if(!entry||!text(localCommitId)||typeof isCurrent!=='function'||
        !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw fail('primary-invalid-plan');
    const {db,owner,baseline}=entry,evidence=preparationMarkerEvidence(previousToken,false);
    const current=()=>owns(owner)&&isCurrent()===true&&equalPreparationEvidence(evidence,preparationMarkerEvidence(previousToken,false));
    if(!current())throw fail('primary-context-changed');
    if(!await previousReceiptAgrees(baseline,evidence,owner,localCommitId,sourceRoot))throw fail('primary-receipt-review-required');
    const digest=await preparationDigest(baseline,evidence,localCommitId);
    if(!await recheckBaseline(db,baseline,current,timeoutMs)||!current())throw fail('primary-baseline-changed');
    const proof=Object.freeze({...evidence,localCommitId,digest});
    entry.preparationProof=proof;
    return proof;
}
export function matchesPrimaryPreparationGeneration(token,proof){
    try{
        const bound=JSON.parse(token).downloadContext;
        return !!proof&&bound?.sourceRequired===true&&bound.localCommitId===proof.localCommitId&&
            bound.preparationDigest===proof.digest&&equalPreparationEvidence(proof,preparationMarkerEvidence(token,true));
    }catch(_){return false;}
}
export function matchesPrimaryCancelledGeneration(token,proof){
    try{return JSON.parse(token).reason==='cloud-download-cancelled'&&
        equalPreparationEvidence(proof,preparationMarkerEvidence(token,false));}
    catch(_){return false;}
}
export async function verifyUncommittedPrimaryPreparation({db,identity,token,isCurrent,sourceRoot,timeoutMs=15000}={}){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    try{
        const evidence=preparationMarkerEvidence(token,true);
        const bound=JSON.parse(token).downloadContext;
        if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||!evidence||bound?.sourceRequired!==true||!text(bound.localCommitId)||!/^[a-f0-9]{64}$/.test(bound.preparationDigest||'')||
            !cloudDownloadFenceMatches(token,{auth:{expectedUid:owner.ownerUid},owner:owner.ownerUid,ownerRevision:owner.revision}))
            return {verified:false,reason:'primary-preparation-proof-unavailable'};
        const proof=Object.freeze({...evidence,localCommitId:bound.localCommitId,digest:bound.preparationDigest});
        const current=()=>owns(owner)&&typeof isCurrent==='function'&&isCurrent()===true&&matchesPrimaryPreparationGeneration(token,proof);
        if(!current())return {verified:false,reason:'primary-context-changed'};
        const baseline=await capturePrimaryLocalBaseline({db,context:owner,isCurrent:current,timeoutMs});
        if(baseline.stores.mainSyncOutbox.length||baseline.stores.sync_queue.length||
            !await previousReceiptAgrees(baseline,evidence,owner,bound.localCommitId,sourceRoot))
            return {verified:false,reason:'primary-preparation-baseline-changed'};
        if(await preparationDigest(baseline,evidence,bound.localCommitId)!==proof.digest||
            !await recheckBaseline(db,baseline,current,timeoutMs)||!current())
            return {verified:false,reason:'primary-preparation-baseline-changed'};
        return {verified:true,proof};
    }catch(error){return {verified:false,reason:error?.code||'primary-preparation-proof-unavailable'};}
}
// Preliminary check is performed before publishing the destructive marker.
export function preflightCoherentLocalCloudDownload({plan,sourcePlan,entityScope,isCurrent}={}){
    const entry=handles.get(plan);
    if(!entry||!owns(entry.owner)||typeof isCurrent!=='function'||!isCurrent())throw fail('primary-context-changed');
    const source=readCoherentPrimaryPlan(sourcePlan,entry.owner);
    assertCoherentPrimaryRelations(source.plan,entry.baseline,entityScope);
    const rows=prepareRows(source.plan.prepared,entityScope);
    if(!primaryEmbeddedFinanceMatches(entry.baseline.stores.employees.map(row=>row.value),rows.employees))
        throw fail('primary-financial-review-required');
    assertCoherentModelRepresentation(source.plan.prepared);
}

// onabort is the only definitive proof an opened transaction did not commit.
// An uncertain/post-commit context change must leave the caller's fence held.
export async function commitLocalCloudDownload({plan,prepared,sourcePlan,entityScope,cloudDownloadToken,isCurrent,subscribe,timeoutMs=15000}={}){
    const entry=handles.get(plan);
    if(!entry)return result('primary-invalid-plan');
    handles.delete(plan);
    const {db,owner,baseline}=entry;
    let source=null;
    const current=()=>fenceIsCurrent(owner,cloudDownloadToken,isCurrent)&&(!source||source.stillCurrent());
    if(!current())return result('primary-context-changed');
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)return result('primary-invalid-plan');
    let rows,receipt;
    try{
        const sourceRequired=JSON.parse(cloudDownloadToken).downloadContext?.sourceRequired===true;
        if(sourceRequired||sourcePlan){
            if(sourceRequired&&!matchesPrimaryPreparationGeneration(cloudDownloadToken,entry.preparationProof))
                throw fail('primary-preparation-proof-unavailable');
            if(prepared!==undefined)throw fail('primary-source-substitution');
            source=readCoherentPrimaryPlan(sourcePlan,owner,{consume:true});
            assertCoherentPrimaryRelations(source.plan,baseline,entityScope);
        }
        rows=prepareRows(source?source.plan.prepared:prepared,entityScope);
        if(!primaryEmbeddedFinanceMatches(baseline.stores.employees.map(row=>row.value),rows.employees))
            return result('primary-financial-review-required');
        if(source)assertCoherentModelRepresentation(source.plan.prepared);
        const payloadDigest=await digestRows(rows);
        const sourceProof=source?await bindCoherentSourceProof(source.plan.proof,payloadDigest,owner.ownerUid,{revision:owner.revision,localCommitId:operationFromFence(cloudDownloadToken)}):null;
        receipt={key:PRIMARY_CLOUD_COMMIT_RECEIPT_KEY,status:'local-committed',ownerUid:owner.ownerUid,
            revision:owner.revision,replacementToken:cloudDownloadToken,
            localCommitId:operationFromFence(cloudDownloadToken),payloadDigest,
            ...(sourceProof?{sourceProof}:{}),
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
async function verifyLocalCloudCommitEvidence({db,identity,cloudDownloadToken,isCurrent,maxRows=100000,timeoutMs=15000,requireCoherentSource=false,sourceRoot}={}){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    let sourceCacheCurrent=()=>true;
    const current=()=>{
        try{return sourceCacheCurrent()&&owns(owner)&&typeof isCurrent==='function'&&isCurrent(owner)===true&&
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
        if(!receipt||!['local-committed','ready-to-publish','published'].includes(receipt.status)||receipt.ownerUid!==owner.ownerUid||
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
        const sourceRequired=requireCoherentSource||JSON.parse(cloudDownloadToken).downloadContext?.sourceRequired===true;
        if(sourceRequired||receipt.sourceProof){
            const guard=await verifyCoherentSourceProof(receipt.sourceProof,digest,owner.ownerUid,sourceRoot,{revision:owner.revision,localCommitId:receipt.localCommitId});
            if(!guard)return {verified:false,reason:'primary-source-proof-invalid'};
            sourceCacheCurrent=guard;
        }
        if(!await recheckBaseline(db,baseline,current,timeoutMs))return {verified:false,reason:'primary-baseline-changed'};
        if(!current())return {verified:false,reason:'primary-context-changed'};
        return {verified:true,snapshotOnly:true,receipt,baseline,owner,current,sourceCacheCurrent};
    }catch(error){return {verified:false,reason:error?.code||'primary-receipt-unavailable'};}
}


export async function verifyLocalCloudCommit(options){
    const evidence=await verifyLocalCloudCommitEvidence(options);
    return evidence.verified?{verified:true,snapshotOnly:true,receipt:evidence.receipt}:evidence;
}

/** A verified seal is an in-memory capability bound to the durable receipt
 * and its exact in-progress generation, not a caller-supplied object. */
export function isSealedCloudCommitReceipt(receipt,token){
    return !!receipt&&sealedReceipts.has(receipt)&&sealedReceipts.get(receipt).current()&&receipt.status==='ready-to-publish'&&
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
    const {publishedToken:_previousPublication,...unsealed}=receipt;
    const sealed=Object.freeze({...unsealed,status:'ready-to-publish',sealedRevision:revision,sealedToken:cloudDownloadToken,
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
            sealedReceipts.set(sealed,{current,sourceCacheCurrent:evidence.sourceCacheCurrent,baseline,owner:evidence.owner});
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


// Unlike the prepublication guard, this cache comparison survives the exact
// intended marker transition. It is not permission to replace another marker.
export function isSealedCoherentSourceCurrent(receipt){
    const capability=sealedReceipts.get(receipt);
    try{return !!capability&&!!receipt.sourceProof&&owns(capability.owner)&&capability.sourceCacheCurrent();}
    catch(_){return false;}
}
function readyPublicationMatches(receipt,token){
    try{
        const info=JSON.parse(token);
        return info.reason==='full-replace'&&info.atomicCommitId===receipt.localCommitId&&
            confirmedCloudDownloadRevision(token)===receipt.sealedRevision;
    }catch(_){return false;}
}
export function isConfirmedCoherentPublication(receipt,token){
    try{return !!receipt&&receipt.status==='published'&&receipt.publishedToken===token&&
        publishedReceipts.has(receipt)&&publishedReceipts.get(receipt)()&&readyPublicationMatches(receipt,token);}
    catch(_){return false;}
}
// A ready-looking localStorage marker is insufficient: the coherent route
// records a separate durable publication confirmation only after the exact
// marker exists and the original catalog remains verified. Fresh startup
// holds ready-to-publish receipts until this transaction succeeds.
export async function confirmCoherentCloudPublication({db,sealed,token,isOwnerCurrent,timeoutMs=15000}={}){
    const capability=sealedReceipts.get(sealed);
    const current=()=>{
        try{return !!capability&&typeof isOwnerCurrent==='function'&&isOwnerCurrent()===true&&
            isSealedCoherentSourceCurrent(sealed)&&readyPublicationMatches(sealed,token);}
        catch(_){return false;}
    };
    if(!current())return {ok:false,reason:'primary-publication-context-changed'};
    const published=Object.freeze({...sealed,status:'published',publishedToken:token});
    const {baseline}=capability;
    return new Promise(resolve=>{
        let tx,done=false,timer,uncertainTimer,problem=null,pending=stores.length;
        function finish(value){if(done)return;done=true;clearTimeout(timer);clearTimeout(uncertainTimer);resolve(value);}
        function abort(reason){problem=problem||reason;try{tx.abort();}catch(_){}}
        function check(){if(done)return false;if(!current()){abort('primary-publication-context-changed');return false;}return !problem;}
        function verified(){
            if(--pending||!check())return;
            try{tx.objectStore('settings').put(published).addEventListener('success',check,{once:true});}
            catch(_){abort('primary-publication-receipt-failed');}
        }
        try{tx=db.transaction(stores,'readwrite');}catch(_){finish({ok:false,reason:'primary-transaction-unavailable'});return;}
        tx.onabort=()=>finish({ok:false,reason:problem||'primary-transaction-aborted'});
        tx.onerror=()=>{problem=problem||'primary-transaction-failed';};
        tx.oncomplete=()=>{
            if(problem||!current()){finish({ok:false,reason:problem||'primary-publication-context-changed'});return;}
            publishedReceipts.set(published,current);finish({ok:true,receipt:published});
        };
        timer=setTimeout(()=>{abort('primary-transaction-timeout');uncertainTimer=setTimeout(()=>finish({ok:false,reason:'primary-transaction-uncertain'}),1000);},timeoutMs);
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
                        if(!cursor){if(index!==expected.length){abort('primary-baseline-changed');return;}verified();return;}
                        const row=expected[index++];
                        const value=name==='settings'&&row?.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY?sealed:row?.value;
                        if(!row||!same(cursor.primaryKey,row.key)||!same(cursor.value,value)){abort('primary-baseline-changed');return;}
                        cursor.continue();
                    }catch(_){abort('primary-read-failed');}
                };
            }
        }catch(_){abort('primary-read-failed');}
    });
}
