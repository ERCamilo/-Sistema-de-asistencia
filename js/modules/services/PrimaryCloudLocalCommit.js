/**
 * Atomic local transition for a prepared primary cloud download.
 * No cloud calls, no queue deletion, no cross-device write permission.
 * Caller must hold the existing owner-bound preparation fence and verify
 * the receipt / finalize its lifecycle before normal synchronization.
 */
import { capturePrimaryLocalBaseline, PRIMARY_LOCAL_BASELINE_STORES } from './PrimaryLocalBaseline.js';
import { primaryCloudIdentitiesAreDistinct } from './PrimaryCloudIdentity.js';
import {readCoherentPrimaryPlan,readVersionedCoherentPrimaryPlan,readMigratedCoherentPrimaryPlanForLab,verifyVersionedCoherentSourceProof,verifyMigratedCoherentSourceProofForLab,assertCoherentPrimaryRelations,assertCoherentModelRepresentation,bindCoherentSourceProof,verifyCoherentSourceProof,verifyCoherentSourceProofBinding,digestPrimarySourceText} from './PrimaryCoherentSourcePlan.js';
import {bindVersionedSourceProof,verifyVersionedProjectionDigest,versionedSourceMarker,readVersionedSourceMarker,hasVersionedSourceMarker,versionedSourceMarkersMatch,versionedReceiptMarkerMatches,versionedPublishedMarkerMatches,verifyVersionedSourceProofBinding,validVersionedLocalReceiptShape,bindMigratedVersionedProofForLab,verifyMigratedVersionedProofBindingForLab,migratedSourceMarkerForLab,readMigratedSourceMarkerForLab,migratedSourceMarkersMatchForLab,migratedPreparationDigestForLab,migratedReceiptMarkerMatchesForLab,migratedPublishedMarkerMatchesForLab,validMigratedLocalReceiptShapeForLab} from './PrimaryVersionedSourceProof.js';
import { getLocalOwnerUid, getLocalOwnerRevision } from './LocalDataOwner.js';
import { ownsActiveCloudDownload, cloudDownloadFenceMatches, isCloudDownloadFenced, readDatasetReplacement, confirmedCloudDownloadRevision, isDatasetReplacementReady, retainPrimaryPreparationFence,retainAtomicDownloadFence,announceMigratedDatasetReadyForLab,setPrimaryCommitStartupHold, DATASET_REPLACED_LS_KEY } from './CrossTabDatasetGuard.js';

export const PRIMARY_CLOUD_COMMIT_RECEIPT_KEY='primaryCloudLocalCommitReceiptV1';
const stores=Object.keys(PRIMARY_LOCAL_BASELINE_STORES);
const targets=['employees','positions','leaders','attendance'];
const handles=new WeakMap();
const sealedReceipts=new WeakMap();
const publishedReceipts=new WeakMap();
const verifiedVersionedCancellations=new WeakMap();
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
async function previousReceiptAgrees(baseline,evidence,owner,operationId,sourceRoot,mode=false){
    const prior=baseline.stores.settings.find(row=>row.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)?.value;
    if(!prior)return evidence.previousAtomicCommitId===null;
    if(prior.status!=='published'||prior.ownerUid!==owner.ownerUid||prior.revision!==owner.revision||
        prior.localCommitId!==evidence.previousAtomicCommitId||prior.localCommitId===operationId||
        prior.sealedRevision!==evidence.revision||!prior.sourceProof)return false;
    const published=JSON.parse(prior.publishedToken);
    if(!isDatasetReplacementReady(prior.publishedToken)||published.reason!=='full-replace'||
        published.atomicCommitId!==prior.localCommitId||published.cloudDownloadRevision!==prior.sealedRevision)return false;
    if(prior.sourceProof.proofVersion===4){
        if(mode!=='migrated'||!validMigratedLocalReceiptShapeForLab(prior)||!migratedReceiptMarkerMatchesForLab(prior,prior.replacementToken)||
            !migratedReceiptMarkerMatchesForLab(prior,prior.sealedToken)||!migratedPublishedMarkerMatchesForLab(prior,prior.publishedToken))return false;
        return await verifyMigratedVersionedProofBindingForLab(prior.sourceProof,prior.payloadDigest,owner.ownerUid,sourceRoot,
            {revision:owner.revision,localCommitId:prior.localCommitId});
    }
    if(prior.sourceProof.proofVersion===3){
        if(!validVersionedLocalReceiptShape(prior)||!versionedReceiptMarkerMatches(prior,prior.replacementToken)||!versionedReceiptMarkerMatches(prior,prior.sealedToken)||
            !versionedPublishedMarkerMatches(prior,prior.publishedToken))return false;
        return await verifyVersionedSourceProofBinding(prior.sourceProof,prior.payloadDigest,owner.ownerUid,sourceRoot,
            {revision:owner.revision,localCommitId:prior.localCommitId});
    }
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
async function createBasePreparationProof({plan,localCommitId,previousToken,isCurrent,sourceRoot,timeoutMs=15000}={},mode=false){
    const entry=handles.get(plan);
    if(!entry||!text(localCommitId)||typeof isCurrent!=='function'||
        !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw fail('primary-invalid-plan');
    const {db,owner,baseline}=entry,evidence=preparationMarkerEvidence(previousToken,false);
    const current=()=>owns(owner)&&isCurrent()===true&&equalPreparationEvidence(evidence,preparationMarkerEvidence(previousToken,false));
    if(!current())throw fail('primary-context-changed');
    if(!await previousReceiptAgrees(baseline,evidence,owner,localCommitId,sourceRoot,mode))throw fail('primary-receipt-review-required');
    const prior=baseline.stores.settings.find(row=>row.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)?.value;
    if((prior?.sourceProof?.proofVersion===3||prior?.sourceProof?.proofVersion===4)&&prior.publishedToken!==previousToken)throw fail('primary-receipt-review-required');
    const digest=await preparationDigest(baseline,evidence,localCommitId);
    if(!await recheckBaseline(db,baseline,current,timeoutMs)||!current())throw fail('primary-baseline-changed');
    const proof=Object.freeze({...evidence,localCommitId,digest});
    entry.preparationProof=proof;
    return proof;
}
export function createPrimaryPreparationProof(options){return createBasePreparationProof(options,false);}
// Deliberately separate preparation: bind the selected v3 source to the
// same fenced local operation, without changing the baseline digest.
function samePriorReadyToken(raw,evidence){
    if(raw===null)return evidence.revision===null&&evidence.previousAtomicCommitId===null;
    if(typeof raw!=='string'||raw.length>32768)return false;
    try{
        const info=JSON.parse(raw);
        return isDatasetReplacementReady(raw)&&(info.cloudDownloadRevision??null)===evidence.revision&&
            (info.atomicCommitId??null)===evidence.previousAtomicCommitId;
    }catch(_){return false;}
}
async function versionedPreparationDigest(baseDigest,previousReadyToken,versionedContext){
    return digestPrimarySourceText(stableJSON({kind:'primary-preparation-versioned-v1',baseDigest,previousReadyToken,versionedContext}));
}
const sourceReader=mode=>mode==='migrated'?readMigratedCoherentPrimaryPlanForLab:mode?readVersionedCoherentPrimaryPlan:readCoherentPrimaryPlan;
const markerReader=mode=>mode==='migrated'?readMigratedSourceMarkerForLab:readVersionedSourceMarker;
const markerBuilder=mode=>mode==='migrated'?migratedSourceMarkerForLab:versionedSourceMarker;
const markerMatches=mode=>mode==='migrated'?migratedSourceMarkersMatchForLab:versionedSourceMarkersMatch;
async function createVersionedPreparation({plan,sourcePlan,localCommitId,previousToken,isCurrent,sourceRoot,timeoutMs=15000}={},mode=true){
    const entry=handles.get(plan);
    if(!entry)throw fail('primary-invalid-plan');
    const reader=sourceReader(mode),source=reader(sourcePlan,entry.owner);
    const versionedContext=markerBuilder(mode)(source.plan.proof,entry.owner.ownerUid);
    if(source.plan.proof.root!==sourceRoot)throw fail('primary-source-proof-invalid');
    const proof=await createBasePreparationProof({plan,localCommitId,previousToken,isCurrent,sourceRoot,timeoutMs},mode);
    if(!samePriorReadyToken(previousToken,proof))throw fail('primary-preparation-proof-unavailable');
    const digest=await (mode==='migrated'?migratedPreparationDigestForLab:versionedPreparationDigest)(proof.digest,previousToken,versionedContext);
    if(reader(sourcePlan,entry.owner)!==source||!isCurrent()||readDatasetReplacement()!==previousToken)throw fail('primary-context-changed');
    const result=Object.freeze({...proof,digest,versionedContext,previousReadyToken:previousToken});
    entry.preparationProof=result;
    return result;
}
export function createVersionedPrimaryPreparationProof(options){return createVersionedPreparation(options,true);}
export function createMigratedPrimaryPreparationProofForLab(options){return createVersionedPreparation(options,'migrated');}
export function matchesPrimaryPreparationGeneration(token,proof){
    try{
        const bound=JSON.parse(token).downloadContext;
        return !!proof&&bound?.sourceRequired===true&&bound.localCommitId===proof.localCommitId&&
            bound.preparationDigest===proof.digest&&equalPreparationEvidence(proof,preparationMarkerEvidence(token,true))&&
            (proof.versionedContext?(markerMatches(proof.versionedContext.sourceKind==='versioned-migrated'?'migrated':true)(proof.versionedContext,markerReader(proof.versionedContext.sourceKind==='versioned-migrated'?'migrated':true)(bound))&&
                bound.sourcePreviousReadyToken===proof.previousReadyToken&&samePriorReadyToken(proof.previousReadyToken,proof)):!hasVersionedSourceMarker(bound));
    }catch(_){return false;}
}
export function matchesPrimaryCancelledGeneration(token,proof){
    try{return JSON.parse(token).reason==='cloud-download-cancelled'&&
        equalPreparationEvidence(proof,preparationMarkerEvidence(token,false));}
    catch(_){return false;}
}
async function verifyPreparation({db,identity,token,isCurrent,sourceRoot,timeoutMs=15000}={},requestedMode=false){
    const owner=Object.freeze({ownerUid:identity?.ownerUid,revision:identity?.revision});
    try{
        const evidence=preparationMarkerEvidence(token,true);
        const bound=JSON.parse(token).downloadContext;
        if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||!evidence||bound?.sourceRequired!==true||!text(bound.localCommitId)||!/^[a-f0-9]{64}$/.test(bound.preparationDigest||'')||
            !cloudDownloadFenceMatches(token,{auth:{expectedUid:owner.ownerUid},owner:owner.ownerUid,ownerRevision:owner.revision}))
            return {verified:false,reason:'primary-preparation-proof-unavailable'};
        const versionedContext=markerReader(requestedMode)(bound);
        if(requestedMode==='migrated'&&!versionedContext)return {verified:false,reason:'primary-preparation-proof-unavailable'};
        if(hasVersionedSourceMarker(bound)&&(!versionedContext||typeof sourceRoot!=='string'||!versionedContext.sourceGenerationRoot.startsWith(sourceRoot+'/primaryGenerationsV1/')))
            return {verified:false,reason:'primary-preparation-proof-unavailable'};
        if(versionedContext&&!samePriorReadyToken(bound.sourcePreviousReadyToken,evidence))return {verified:false,reason:'primary-preparation-proof-unavailable'};
        const proof=Object.freeze({...evidence,localCommitId:bound.localCommitId,digest:bound.preparationDigest,
            ...(versionedContext?{versionedContext,previousReadyToken:bound.sourcePreviousReadyToken}:{})});
        const current=()=>owns(owner)&&typeof isCurrent==='function'&&isCurrent()===true&&matchesPrimaryPreparationGeneration(token,proof);
        if(!current())return {verified:false,reason:'primary-context-changed'};
        const baseline=await capturePrimaryLocalBaseline({db,context:owner,isCurrent:current,timeoutMs});
        if(baseline.stores.mainSyncOutbox.length||baseline.stores.sync_queue.length||
            !await previousReceiptAgrees(baseline,evidence,owner,bound.localCommitId,sourceRoot,requestedMode))
            return {verified:false,reason:'primary-preparation-baseline-changed'};
        const prior=baseline.stores.settings.find(row=>row.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)?.value;
        if(versionedContext&&(prior?.sourceProof?.proofVersion===3||prior?.sourceProof?.proofVersion===4)&&prior.publishedToken!==proof.previousReadyToken)
            return {verified:false,reason:'primary-preparation-baseline-changed'};
        const baseDigest=await preparationDigest(baseline,evidence,bound.localCommitId);
        const digest=versionedContext?await (requestedMode==='migrated'?migratedPreparationDigestForLab:versionedPreparationDigest)(baseDigest,proof.previousReadyToken,versionedContext):baseDigest;
        if(digest!==proof.digest||!await recheckBaseline(db,baseline,current,timeoutMs)||!current())
            return {verified:false,reason:'primary-preparation-baseline-changed'};
        if(versionedContext)verifiedVersionedCancellations.set(proof,{db,baseline,owner,current,token,timeoutMs,mode:requestedMode==='migrated'?'migrated':true});
        return {verified:true,proof};
    }catch(error){return {verified:false,reason:error?.code||'primary-preparation-proof-unavailable'};}
}
export function verifyUncommittedPrimaryPreparation(options){return verifyPreparation(options,false);}
export function verifyUncommittedMigratedPreparationForLab(options){return verifyPreparation(options,'migrated');}
// Cancellation is only possible with a freshly verified no-op capability.
// Restore the exact prior ready marker (including prior v3 evidence), not a
// new token that could detach the previous persisted receipt. No data write.
async function cancelCheckedPreparation({proof}={},mode=true){
    const checked=verifiedVersionedCancellations.get(proof);
    if(!checked||checked.mode!==mode)return {ok:false,reason:'primary-preparation-proof-unavailable'};
    verifiedVersionedCancellations.delete(proof);
    const {db,baseline,owner,current,token,timeoutMs}=checked;
    try{
        if(!current()||!await recheckBaseline(db,baseline,current,timeoutMs)||!current()||
            !matchesPrimaryPreparationGeneration(token,proof)||!owns(owner))return {ok:false,reason:'primary-preparation-baseline-changed'};
        const storage=globalThis.localStorage;
        if(storage.getItem(DATASET_REPLACED_LS_KEY)!==token)return {ok:false,reason:'primary-context-changed'};
        if(proof.previousReadyToken===null)storage.removeItem(DATASET_REPLACED_LS_KEY);
        else storage.setItem(DATASET_REPLACED_LS_KEY,proof.previousReadyToken);
        if(readDatasetReplacement()!==proof.previousReadyToken||!owns(owner)||
            !equalPreparationEvidence(proof,preparationMarkerEvidence(proof.previousReadyToken,false))){
            retainPrimaryPreparationFence(token);
            return {ok:false,reason:'primary-cancellation-unverified'};
        }
        return {ok:true,token:proof.previousReadyToken};
    }catch(_){retainPrimaryPreparationFence(token);return {ok:false,reason:'primary-cancellation-unverified'};}
}
export function cancelVersionedUncommittedPreparation(options){return cancelCheckedPreparation(options,true);}
export function cancelMigratedUncommittedPreparationForLab(options){return cancelCheckedPreparation(options,'migrated');}
// Preliminary check is performed before publishing the destructive marker.
function preflightSourcePlan({plan,sourcePlan,entityScope,isCurrent}={},versioned=false){
    const entry=handles.get(plan);
    if(!entry||!owns(entry.owner)||typeof isCurrent!=='function'||!isCurrent())throw fail('primary-context-changed');
    const source=sourceReader(versioned)(sourcePlan,entry.owner);
    assertCoherentPrimaryRelations(source.plan,entry.baseline,entityScope);
    const rows=prepareRows(source.plan.prepared,entityScope);
    if(!primaryEmbeddedFinanceMatches(entry.baseline.stores.employees.map(row=>row.value),rows.employees))
        throw fail('primary-financial-review-required');
    assertCoherentModelRepresentation(source.plan.prepared);
}

export function preflightCoherentLocalCloudDownload(options){return preflightSourcePlan(options);}
export function preflightVersionedLocalCloudDownload(options){return preflightSourcePlan(options,true);}
export function preflightMigratedLocalCloudDownloadForLab(options){return preflightSourcePlan(options,'migrated');}

// onabort is the only definitive proof an opened transaction did not commit.
// An uncertain/post-commit context change must leave the caller's fence held.
async function commitSourcePlan({plan,prepared,sourcePlan,entityScope,cloudDownloadToken,isCurrent,subscribe,timeoutMs=15000}={},versioned=false){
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
        const context=JSON.parse(cloudDownloadToken).downloadContext,sourceRequired=context?.sourceRequired===true;
        if(versioned?(!sourceRequired||!markerReader(versioned)(context)||!entry.preparationProof?.versionedContext):hasVersionedSourceMarker(context))
            throw fail('primary-source-proof-invalid');
        if(sourceRequired||sourcePlan){
            if(sourceRequired&&!matchesPrimaryPreparationGeneration(cloudDownloadToken,entry.preparationProof))
                throw fail('primary-preparation-proof-unavailable');
            if(prepared!==undefined)throw fail('primary-source-substitution');
            source=sourceReader(versioned)(sourcePlan,owner,{consume:true});
            if(versioned&&(!markerMatches(versioned)(markerBuilder(versioned)(source.plan.proof,owner.ownerUid),markerReader(versioned)(context))||
                !await verifyVersionedProjectionDigest(source.plan.proof,source.plan)||!current()))throw fail('primary-source-proof-invalid');
            assertCoherentPrimaryRelations(source.plan,baseline,entityScope);
        }
        rows=prepareRows(source?source.plan.prepared:prepared,entityScope);
        if(!primaryEmbeddedFinanceMatches(baseline.stores.employees.map(row=>row.value),rows.employees))
            return result('primary-financial-review-required');
        if(source)assertCoherentModelRepresentation(source.plan.prepared);
        const payloadDigest=await digestRows(rows);
        const sourceProof=source?await (versioned==='migrated'?bindMigratedVersionedProofForLab:versioned?bindVersionedSourceProof:bindCoherentSourceProof)(source.plan.proof,payloadDigest,owner.ownerUid,{revision:owner.revision,localCommitId:operationFromFence(cloudDownloadToken)}):null;
        receipt={key:PRIMARY_CLOUD_COMMIT_RECEIPT_KEY,status:'local-committed',ownerUid:owner.ownerUid,
            revision:owner.revision,replacementToken:cloudDownloadToken,
            localCommitId:operationFromFence(cloudDownloadToken),payloadDigest,
            ...(sourceProof?{sourceProof}:{}),
            counts:Object.fromEntries(targets.map(name=>[name,rows[name].length]))};
        if(versioned==='migrated'&&!validMigratedLocalReceiptShapeForLab(receipt))throw fail('primary-source-proof-invalid');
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
export async function commitLocalCloudDownload(options){return commitSourcePlan(options);}
export async function commitVersionedLocalCloudDownload(options){return commitSourcePlan(options,true);}
// Explicit lab-only first local transaction. Ordinary sealing/publication and startup remain held.
export async function commitMigratedLocalCloudDownloadForLab(options){return commitSourcePlan(options,'migrated');}

async function verifyLocalCloudCommitEvidence({db,identity,cloudDownloadToken,isCurrent,maxRows=100000,timeoutMs=15000,requireCoherentSource=false,sourceRoot}={},mode=false){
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
            const migrated=mode==='migrated',versioned=receipt.sourceProof?.proofVersion===3;
            if(migrated!== (receipt.sourceProof?.proofVersion===4))return {verified:false,reason:'primary-source-proof-invalid'};
            if(migrated?(!validMigratedLocalReceiptShapeForLab(receipt)||!migratedReceiptMarkerMatchesForLab(receipt,cloudDownloadToken)||
                !same(JSON.parse(receipt.replacementToken).downloadContext,JSON.parse(cloudDownloadToken).downloadContext)||
                (receipt.status!=='local-committed'&&(receipt.sealedToken!==cloudDownloadToken||receipt.sealedRevision!==confirmedCloudDownloadRevision(cloudDownloadToken)))):
            versioned?(!validVersionedLocalReceiptShape(receipt)||!versionedReceiptMarkerMatches(receipt,cloudDownloadToken)||
                !same(JSON.parse(receipt.replacementToken).downloadContext,JSON.parse(cloudDownloadToken).downloadContext)||
                (receipt.status!=='local-committed'&&(receipt.sealedToken!==cloudDownloadToken||
                    receipt.sealedRevision!==confirmedCloudDownloadRevision(cloudDownloadToken)))):
                (hasVersionedSourceMarker(JSON.parse(receipt.replacementToken).downloadContext)||hasVersionedSourceMarker(JSON.parse(cloudDownloadToken).downloadContext)))
                return {verified:false,reason:'primary-source-proof-invalid'};
            const guard=await (migrated?verifyMigratedCoherentSourceProofForLab:versioned?verifyVersionedCoherentSourceProof:verifyCoherentSourceProof)(receipt.sourceProof,digest,owner.ownerUid,sourceRoot,{revision:owner.revision,localCommitId:receipt.localCommitId});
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
export async function verifyMigratedLocalCloudCommitForLab(options){
    const evidence=await verifyLocalCloudCommitEvidence({...options,requireCoherentSource:true},'migrated');
    return evidence.verified?{verified:true,snapshotOnly:true,receipt:evidence.receipt,writeAuthorized:false,adoptionAuthorized:false}:evidence;
}

/** A verified seal is an in-memory capability bound to the durable receipt
 * and its exact in-progress generation, not a caller-supplied object. */
const receiptMode=receipt=>receipt?.sourceProof?.proofVersion===4?'migrated':receipt?.sourceProof?.proofVersion===3?true:false;
const receiptMarkerMatches=mode=>mode==='migrated'?migratedReceiptMarkerMatchesForLab:versionedReceiptMarkerMatches;
function isSealedSourceReceipt(receipt,token,versioned){
    const capability=sealedReceipts.get(receipt);
    return !!receipt&&!!capability&&capability.versioned===versioned&&capability.current()&&receipt.status==='ready-to-publish'&&
        receipt.sealedToken===token&&receipt.sealedRevision===confirmedCloudDownloadRevision(token)&&
        receipt.localCommitId===operationFromFence(token)&&(!versioned||receiptMarkerMatches(versioned)(receipt,token));
}
export function isSealedCloudCommitReceipt(receipt,token){return isSealedSourceReceipt(receipt,token,false);}
export function isSealedVersionedCloudCommitReceipt(receipt,token){return isSealedSourceReceipt(receipt,token,true);}
export function isSealedMigratedCloudCommitReceiptForLab(receipt,token){return isSealedSourceReceipt(receipt,token,'migrated');}

/** Seal only the receipt, in a second compare-and-write transaction while
 * the owner-bound protection is still held. Startup can distinguish a
 * committed-but-not-published download from a completed one. */
async function sealSourceLocalCloudCommit(options={},versioned=false){
    const {db,cloudDownloadToken,timeoutMs=15000}=options;
    try{
        const context=JSON.parse(cloudDownloadToken).downloadContext;
        if(versioned?!markerReader(versioned)(context):hasVersionedSourceMarker(context))
            return {ok:false,sealed:false,reason:'primary-versioned-publication-review'};
    }catch(_){return {ok:false,sealed:false,reason:'primary-receipt-generation-unverified'};}
    const revision=confirmedCloudDownloadRevision(cloudDownloadToken);
    const operation=operationFromFence(cloudDownloadToken);
    if(!revision||!operation||JSON.parse(cloudDownloadToken).reason!=='cloud-download-in-progress')
        return {ok:false,sealed:false,reason:'primary-receipt-generation-unverified'};
    const evidence=await verifyLocalCloudCommitEvidence(options,versioned==='migrated'?'migrated':false);
    if(!evidence.verified)return {ok:false,sealed:false,reason:evidence.reason};
    const {baseline,receipt}=evidence;
    if(versioned!==receiptMode(receipt))return {ok:false,sealed:false,reason:'primary-source-proof-invalid'};
    const current=()=>evidence.current()&&confirmedCloudDownloadRevision(cloudDownloadToken)===revision;
    if(!current()||receipt.localCommitId!==operation)return {ok:false,sealed:false,reason:'primary-context-changed'};
    const {publishedToken:_previousPublication,...unsealed}=receipt;
    const sealed=Object.freeze({...unsealed,status:'ready-to-publish',sealedRevision:revision,sealedToken:cloudDownloadToken,
        counts:Object.freeze({...receipt.counts})});
    if(versioned==='migrated'&&!validMigratedLocalReceiptShapeForLab(sealed))return {ok:false,sealed:false,reason:'primary-source-proof-invalid'};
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
            sealedReceipts.set(sealed,{current,sourceCacheCurrent:evidence.sourceCacheCurrent,baseline,owner:evidence.owner,db,versioned});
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


export async function sealLocalCloudCommit(options){return sealSourceLocalCloudCommit(options);}
export async function sealVersionedLocalCloudCommit(options){return sealSourceLocalCloudCommit(options,true);}
export async function sealMigratedLocalCloudCommitForLab(options){return sealSourceLocalCloudCommit(options,'migrated');}

// Unlike the prepublication guard, this cache comparison survives the exact
// intended marker transition. It is not permission to replace another marker.
function sealedSourceCurrent(receipt,versioned){
    const capability=sealedReceipts.get(receipt);
    try{return !!capability&&capability.versioned===versioned&&!!receipt.sourceProof&&owns(capability.owner)&&capability.sourceCacheCurrent()&&
        (!versioned||receiptMarkerMatches(versioned)(receipt,receipt.sealedToken));}
    catch(_){return false;}
}
export function isSealedCoherentSourceCurrent(receipt){return sealedSourceCurrent(receipt,false);}
export function isSealedVersionedSourceCurrent(receipt){return sealedSourceCurrent(receipt,true);}
export function isSealedMigratedSourceCurrentForLab(receipt){return sealedSourceCurrent(receipt,'migrated');}
function readyPublicationMatches(receipt,token){
    try{
        const info=JSON.parse(token);
        return info.reason==='full-replace'&&info.atomicCommitId===receipt.localCommitId&&
            confirmedCloudDownloadRevision(token)===receipt.sealedRevision&&
            (receiptMode(receipt)==='migrated'?migratedPublishedMarkerMatchesForLab(receipt,token):receiptMode(receipt)===true?versionedPublishedMarkerMatches(receipt,token):!info.versionedSource);
    }catch(_){return false;}
}
function confirmedSourcePublication(receipt,token,versioned){
    try{return !!receipt&&receipt.status==='published'&&receiptMode(receipt)===versioned&&receipt.publishedToken===token&&
        publishedReceipts.has(receipt)&&publishedReceipts.get(receipt)()&&readyPublicationMatches(receipt,token);}
    catch(_){return false;}
}
export function isConfirmedCoherentPublication(receipt,token){return confirmedSourcePublication(receipt,token,false);}
export function isConfirmedVersionedPublication(receipt,token){return confirmedSourcePublication(receipt,token,true);}
export function isConfirmedMigratedPublicationForLab(receipt,token){return confirmedSourcePublication(receipt,token,'migrated');}
// Only an exact locally sealed private capability can propose a ready marker.
// If the marker or owner changes, retain the sealed fence where possible.
export function publishMigratedReadyMarkerForLab({sealed,token,isOwnerCurrent}={}){
    let ready=null;
    try{
        if(typeof isOwnerCurrent!=='function'||isOwnerCurrent()!==true||!isSealedMigratedCloudCommitReceiptForLab(sealed,token)||!isSealedMigratedSourceCurrentForLab(sealed))
            return {ok:false,reason:'primary-publication-context-changed'};
        // Keep the in-page write hold continuously from the verified seal
        // through the unconfirmed ready marker. Only explicit startup review
        // of the durable confirmation may later release it.
        setPrimaryCommitStartupHold({blocked:true,reason:'primary-migrated-publication-pending',localCommitId:sealed.localCommitId});
        if(!announceMigratedDatasetReadyForLab({expectedReplacementToken:token,onPublished:v=>{ready=v;}})||
            !ready||isOwnerCurrent()!==true||!isSealedMigratedSourceCurrentForLab(sealed)||!readyPublicationMatches(sealed,ready)){
            retainAtomicDownloadFence(token,globalThis.localStorage,ready??undefined);
            return {ok:false,reason:'primary-publication-context-changed'};
        }
        return {ok:true,token:ready,confirmed:false};
    }catch(_){if(ready)retainAtomicDownloadFence(token,globalThis.localStorage,ready);return {ok:false,reason:'primary-publication-context-changed'};}
}
// A ready-looking localStorage marker is insufficient: the coherent route
// records a separate durable publication confirmation only after the exact
// marker exists and the original catalog remains verified. Fresh startup
// holds ready-to-publish receipts until this transaction succeeds.
async function confirmSourceCloudPublication({db,sealed,token,isOwnerCurrent,timeoutMs=15000}={},versioned=false){
    const capability=sealedReceipts.get(sealed);
    const current=()=>{
        try{return !!capability&&capability.versioned===versioned&&(!versioned||capability.db===db)&&typeof isOwnerCurrent==='function'&&isOwnerCurrent()===true&&
            sealedSourceCurrent(sealed,versioned)&&readyPublicationMatches(sealed,token);}
        catch(_){return false;}
    };
    if(!current())return {ok:false,reason:'primary-publication-context-changed'};
    const published=Object.freeze({...sealed,status:'published',publishedToken:token});
    if(versioned==='migrated'&&!validMigratedLocalReceiptShapeForLab(published))return {ok:false,reason:'primary-source-proof-invalid'};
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

export async function confirmCoherentCloudPublication(options){return confirmSourceCloudPublication(options);}
export async function confirmVersionedCloudPublication(options){return confirmSourceCloudPublication(options,true);}
export async function confirmMigratedCloudPublicationForLab(options){return confirmSourceCloudPublication(options,'migrated');}
