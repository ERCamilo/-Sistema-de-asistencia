/**
 * Read-only origin binding from a durable, completed coherent restoration.
 * No new metadata is written, no account is claimed, no permission to send
 * or change a queue is created. Only the exact published local dataset can
 * inherit the verified original server generation. A later server read
 * and an atomic remote writer guard remain separate requirements.
 */
import {ownsPrimaryDeviceAdmissionToken} from './PrimaryDeviceAdmission.js';
import {PRIMARY_CLOUD_COMMIT_RECEIPT_KEY} from './PrimaryCloudLocalCommit.js';
import {verifyCoherentSourceProofBinding} from './PrimaryCoherentSourcePlan.js';
import {validVersionedSourceProof,verifyVersionedSourceProofBinding,versionedReceiptMarkerMatches,versionedPublishedMarkerMatches,hasVersionedSourceMarker,validVersionedLocalReceiptShape,validMigratedLocalReceiptShapeForLab,validMigratedVersionedProofForLab,verifyMigratedVersionedProofBindingForLab,migratedReceiptMarkerMatchesForLab,migratedPublishedMarkerMatchesForLab} from './PrimaryVersionedSourceProof.js';
import {isCloudDownloadFenced,confirmedCloudDownloadRevision,readDatasetReplacement} from './CrossTabDatasetGuard.js';
const handles=new WeakMap();
const blocked=reason=>Object.freeze({ok:false,reason});
const text=value=>typeof value==='string'&&value.length>0;
const segment=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const receiptFields=['key','status','ownerUid','revision','replacementToken','localCommitId','payloadDigest','sourceProof','counts','sealedRevision','sealedToken','publishedToken'];
const fail=reason=>Object.assign(Error('Primary durable binding: '+reason),{code:reason});
function parse(raw){try{return JSON.parse(raw);}catch(_){return null;}}
function readReceipt(db,current,timeoutMs){
    if(!current())return Promise.reject(fail('primary-binding-context-changed'));
    return new Promise((resolve,reject)=>{
        let tx,timer,value,finished=false;
        function finish(error){
            if(finished)return;
            finished=true;clearTimeout(timer);
            if(error)reject(error);
            else if(!current())reject(fail('primary-binding-context-changed'));
            else resolve(value);
        }
        try{
            if(!db||db.version!==23||!db.objectStoreNames.contains('settings'))throw fail('primary-binding-unavailable');
            tx=db.transaction(['settings'],'readonly');
            tx.onabort=()=>finish(fail('primary-binding-unavailable'));
            tx.onerror=()=>finish(fail('primary-binding-unavailable'));
            tx.oncomplete=()=>finish();
            const store=tx.objectStore('settings');
            if(store.keyPath!=='key'){tx.abort();finish(fail('primary-binding-unavailable'));return;}
            const req=store.get(PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
            req.onsuccess=()=>{value=req.result;};
            req.onerror=()=>finish(fail('primary-binding-unavailable'));
            timer=setTimeout(()=>{try{tx.abort();}catch(_){}finish(fail('primary-binding-unavailable'));},timeoutMs);
        }catch(_){try{tx?.abort();}catch(_){}finish(fail('primary-binding-unavailable'));}
    });
}
function previousTokenMatches(raw,reason,receipt){
    const marker=parse(raw),bound=marker?.downloadContext;
    return isCloudDownloadFenced(raw)&&marker.reason===reason&&bound?.sourceRequired===true&&
        bound.uid===receipt.ownerUid&&bound.owner===receipt.ownerUid&&bound.revision===receipt.revision&&
        bound.localCommitId===receipt.localCommitId&&hash(bound.preparationDigest);
}
function receiptMatches(receipt,identity,versioned=false){
    if(!receipt||Object.keys(receipt).length!==receiptFields.length||receiptFields.some(key=>!Object.prototype.hasOwnProperty.call(receipt,key))||
        receipt.key!==PRIMARY_CLOUD_COMMIT_RECEIPT_KEY||receipt.status!=='published'||
        receipt.ownerUid!==identity.ownerUid||receipt.revision!==identity.ownerRevision||
        !text(receipt.localCommitId)||!hash(receipt.payloadDigest)||
        (versioned==='migrated'?(!validMigratedLocalReceiptShapeForLab(receipt)||!validMigratedVersionedProofForLab(receipt.sourceProof,identity.ownerUid)):
            versioned?(!validVersionedLocalReceiptShape(receipt)||!validVersionedSourceProof(receipt.sourceProof,identity.ownerUid)):
            receipt.sourceProof?.proofVersion!==2||receipt.sourceProof.generationControl?.exists!==false)||
        !receipt.counts||Object.keys(receipt.counts).length!==4||
        !['employees','positions','leaders','attendance'].every(name=>Number.isSafeInteger(receipt.counts[name])&&receipt.counts[name]>=0))
        return 'primary-generation-unverified';
    if(receipt.publishedToken!==identity.datasetRevision)return 'primary-binding-dataset-changed';
    const marker=parse(receipt.publishedToken);
    if(marker?.reason!=='full-replace'||marker.atomicCommitId!==receipt.localCommitId||!text(receipt.sealedRevision)||
        confirmedCloudDownloadRevision(receipt.publishedToken)!==receipt.sealedRevision||
        !previousTokenMatches(receipt.replacementToken,'cloud-download-preparing',receipt)||
        !previousTokenMatches(receipt.sealedToken,'cloud-download-in-progress',receipt)||
        parse(receipt.sealedToken).cloudDownloadRevision!==receipt.sealedRevision||
        parse(receipt.sealedToken).downloadContext.preparationDigest!==parse(receipt.replacementToken).downloadContext.preparationDigest)return 'primary-generation-unverified';
    if(versioned){
        const markerMatches=versioned==='migrated'?migratedReceiptMarkerMatchesForLab:versionedReceiptMarkerMatches,publishedMatches=versioned==='migrated'?migratedPublishedMarkerMatchesForLab:versionedPublishedMarkerMatches;
        if(!markerMatches(receipt,receipt.replacementToken)||!markerMatches(receipt,receipt.sealedToken)||
            !publishedMatches(receipt,receipt.publishedToken)||
            JSON.stringify(parse(receipt.replacementToken).downloadContext)!==JSON.stringify(parse(receipt.sealedToken).downloadContext))
            return 'primary-generation-unverified';
    }else if(marker.versionedSource||hasVersionedSourceMarker(parse(receipt.replacementToken).downloadContext)||
        hasVersionedSourceMarker(parse(receipt.sealedToken).downloadContext))return 'primary-generation-unverified';
    return null;
}
async function captureSourceDurablePrimaryGenerationBinding({admission,token,db,projectId,timeoutMs=10000}={},versioned=false){
    const identity=token?.identity;
    if(!identity||!segment(projectId)||!segment(identity.uid)||identity.uid!==identity.ownerUid||
        !text(identity.ownerRevision)||!text(identity.datasetRevision)||
        !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)return blocked('primary-binding-context-changed');
    const current=()=>ownsPrimaryDeviceAdmissionToken(admission,token)&&readDatasetReplacement()===identity.datasetRevision;
    if(!current())return blocked('primary-binding-context-changed');
    const root='projects/'+projectId+'/databases/(default)/documents/users/'+identity.uid;
    const now=()=>globalThis.performance?.now?.()??Date.now();
    const deadline=now()+timeoutMs;
    const remaining=()=>{const ms=deadline-now();if(ms<=0)throw fail('primary-binding-unavailable');return ms;};
    async function bounded(operation){
        let timer;
        try{return await Promise.race([operation(),new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(fail('primary-binding-unavailable')),remaining());
        })]);}finally{clearTimeout(timer);}
    }
    try{
        const first=await readReceipt(db,current,remaining());
        if(!current())return blocked('primary-binding-context-changed');
        const reason=receiptMatches(first,identity,versioned);
        if(reason)return blocked(reason);
        const fingerprint=JSON.stringify(first);
        const verified=await bounded(()=>(versioned==='migrated'?verifyMigratedVersionedProofBindingForLab:versioned?verifyVersionedSourceProofBinding:verifyCoherentSourceProofBinding)(first.sourceProof,first.payloadDigest,
            identity.ownerUid,root,{revision:first.revision,localCommitId:first.localCommitId}));
        if(!current())return blocked('primary-binding-context-changed');
        if(!verified)return blocked('primary-generation-unverified');
        const second=await readReceipt(db,current,remaining());
        if(!current())return blocked('primary-binding-context-changed');
        if(receiptMatches(second,identity,versioned)||JSON.stringify(second)!==fingerprint)return blocked('primary-binding-receipt-changed');
        // This describes the generation at original adoption, NOT whether
        // it is still active on the server. Future flushes must freshly
        // observe the control and use an atomic server-side fence.
        const control=versioned?first.sourceProof.generationControl.data:null;
        const binding=Object.freeze({verified:true,ownerUid:identity.ownerUid,ownerRevision:identity.ownerRevision,
            datasetRevision:identity.datasetRevision,generation:versioned?first.sourceProof.generation:'legacy',activeKind:versioned?'replace':'legacy',
            receiptDigest:first.sourceProof.bindingDigest,controlHash:control?.hash??null,controlRevision:control?.revision??null,controlCount:control?.count??null});
        handles.set(binding,{admission,token,revision:first.sealedRevision,fingerprint});
        return Object.freeze({ok:true,binding});
    }catch(error){return blocked(!current()?'primary-binding-context-changed':error?.code||'primary-binding-unavailable');}
}
export function captureDurablePrimaryGenerationBinding(options){return captureSourceDurablePrimaryGenerationBinding(options);}
export function captureVersionedDurablePrimaryGenerationBinding(options){return captureSourceDurablePrimaryGenerationBinding(options,true);}
export function captureMigratedDurablePrimaryGenerationBindingForLab(options){return captureSourceDurablePrimaryGenerationBinding(options,'migrated');}
/** Local process continuity of the minted historical binding only. */
export function isDurablePrimaryGenerationBindingCurrent(binding,admission,token){
    const entry=handles.get(binding);
    return !!entry&&entry.admission===admission&&entry.token===token&&
        ownsPrimaryDeviceAdmissionToken(admission,token)&&
        confirmedCloudDownloadRevision(binding.datasetRevision)===entry.revision;
}

// A queue row and its durable receipt can be read in one local transaction.
// Verify that receipt against the actual record checked by this minted binding.
export function matchesDurablePrimaryGenerationReceipt(binding,receipt,admission,token){
    try{return isDurablePrimaryGenerationBindingCurrent(binding,admission,token)&&
        JSON.stringify(receipt)===handles.get(binding).fingerprint;}
    catch(_){return false;}
}
