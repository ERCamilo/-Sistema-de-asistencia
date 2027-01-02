/** Startup receipt admission for the candidate atomic local-download route.
 * Never infer a successful operation from absence or unreadable storage.
 * Does not authorize a cloud write, erase data or finalize a receipt.
 */
import { PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from './PrimaryCloudLocalCommit.js';
import {validCoherentSourceProof,verifyCoherentSourceProofBinding} from './PrimaryCoherentSourcePlan.js';
import {validVersionedSourceProof,verifyVersionedSourceProofBinding,hasVersionedSourceMarker,versionedReceiptMarkerMatches,versionedPublishedMarkerMatches,validVersionedLocalReceiptShape,verifyMigratedVersionedProofBindingForLab,migratedReceiptMarkerMatchesForLab,migratedPublishedMarkerMatchesForLab,validMigratedLocalReceiptShapeForLab} from './PrimaryVersionedSourceProof.js';
import { getLocalOwnerUid,getLocalOwnerRevision } from './LocalDataOwner.js';
import { DATASET_REPLACED_LS_KEY,isDatasetReplacementReady,isCloudDownloadFenced,
    restoreReceiptStartupFence,setPrimaryCommitStartupHold } from './CrossTabDatasetGuard.js';

const REVISION_KEY='asistencia_cloud_download_revision_v1';
const text=x=>typeof x==='string'&&x.length>0;
const parse=raw=>{try{const value=JSON.parse(raw);return value&&typeof value==='object'&&!Array.isArray(value)?value:null;}catch(_){return null;}};
const block=(reason,localCommitId=null)=>({blocked:true,reason,localCommitId,fenceRestored:false});
function receiptTokenMatches(raw,receipt,reason){
    const info=parse(raw),context=info?.downloadContext;
    return isCloudDownloadFenced(raw)&&info.reason===reason&&
        context?.uid===receipt.ownerUid&&context.owner===receipt.ownerUid&&
        context.revision===receipt.revision&&context.localCommitId===receipt.localCommitId;
}
function validReceipt(receipt,migrated=false){
    if(!receipt||receipt.key!==PRIMARY_CLOUD_COMMIT_RECEIPT_KEY||
        !['local-committed','ready-to-publish','published'].includes(receipt.status)||
        !text(receipt.ownerUid)||!text(receipt.revision)||!text(receipt.localCommitId)||
        !/^[a-f0-9]{64}$/.test(receipt.payloadDigest||'')||
        !['employees','positions','leaders','attendance'].every(name=>Number.isSafeInteger(receipt.counts?.[name])&&receipt.counts[name]>=0)||
        !receiptTokenMatches(receipt.replacementToken,receipt,'cloud-download-preparing'))return false;
    const context=parse(receipt.replacementToken)?.downloadContext,versioned=receipt.sourceProof?.proofVersion===3;
    if(migrated!==(receipt.sourceProof?.proofVersion===4))return false;
    if(migrated){
        if(!validMigratedLocalReceiptShapeForLab(receipt)||!migratedReceiptMarkerMatchesForLab(receipt,receipt.replacementToken))return false;
    }else if(versioned){
        if(!validVersionedLocalReceiptShape(receipt)||!validVersionedSourceProof(receipt.sourceProof,receipt.ownerUid)||
            !versionedReceiptMarkerMatches(receipt,receipt.replacementToken))return false;
    }else if(hasVersionedSourceMarker(context)||((context?.sourceRequired===true||receipt.sourceProof)&&
        !validCoherentSourceProof(receipt.sourceProof,receipt.ownerUid)))return false;
    if(['ready-to-publish','published'].includes(receipt.status)){
        if(!text(receipt.sealedRevision)||!receiptTokenMatches(receipt.sealedToken,receipt,'cloud-download-in-progress')||
            parse(receipt.sealedToken).cloudDownloadRevision!==receipt.sealedRevision||
            ((versioned||migrated)&&(!(migrated?migratedReceiptMarkerMatchesForLab:versionedReceiptMarkerMatches)(receipt,receipt.sealedToken)||
                JSON.stringify(parse(receipt.sealedToken).downloadContext)!==JSON.stringify(context))))return false;
        if(receipt.status==='published'){
            const info=parse(receipt.publishedToken);
            return !!receipt.sourceProof&&isDatasetReplacementReady(receipt.publishedToken)&&info.reason==='full-replace'&&
                info.atomicCommitId===receipt.localCommitId&&info.cloudDownloadRevision===receipt.sealedRevision&&
                (migrated?migratedPublishedMarkerMatchesForLab(receipt,receipt.publishedToken):versioned?versionedPublishedMarkerMatches(receipt,receipt.publishedToken):!info.versionedSource);
        }
        return true;
    }
    return true;
}
function classifyStartup({receipt,marker,revision,ownerUid,ownerRevision}={},migrated=false){
    if(receipt===null||receipt===undefined){
        const info=parse(marker);
        // A versioned marker is never proof of a completed local adoption
        // without its durable receipt, even when it looks ready.
        if(migrated||info?.versionedSource||hasVersionedSourceMarker(info?.downloadContext))
            return block('primary-versioned-receipt-missing',info?.atomicCommitId??info?.downloadContext?.localCommitId);
        return {blocked:false,state:'none'};
    }
    if(!validReceipt(receipt,migrated))return block('primary-receipt-invalid');
    const operation=receipt.localCommitId;
    if(ownerUid!==receipt.ownerUid||ownerRevision!==receipt.revision)return block('primary-receipt-other-owner',operation);
    const info=parse(marker);
    const readyMatch=isDatasetReplacementReady(marker)&&info.atomicCommitId===operation&&
        info.cloudDownloadRevision===receipt.sealedRevision&&revision===receipt.sealedRevision&&
        ((migrated||receipt.sourceProof?.proofVersion===3)?(migrated?migratedPublishedMarkerMatchesForLab:versionedPublishedMarkerMatches)(receipt,marker)&&
            (receipt.status!=='published'||receipt.publishedToken===marker):!info.versionedSource);
    if(readyMatch&&(receipt.status==='published'||receipt.status==='ready-to-publish'&&!receipt.sourceProof))
        return {blocked:false,state:'ready',localCommitId:operation};

    const pending=block('primary-receipt-pending',operation);
    if(isCloudDownloadFenced(marker))return pending;
    const sealed=['ready-to-publish','published'].includes(receipt.status);
    const raw=sealed?receipt.sealedToken:receipt.replacementToken;
    const expected=sealed?receipt.sealedRevision:(parse(raw)?.cloudDownloadRevision??null);
    const expectedReadyToken=receipt.sourceProof&&receipt.status==='ready-to-publish'&&readyMatch&&info.reason==='full-replace'?marker:undefined;
    return {...pending,restoreToken:raw,expectedRevision:expected,expectedReadyToken};
}

export function classifyPrimaryCommitStartup(options){return classifyStartup(options,false);}
// Explicit lab-only migrated classification; ordinary startup never selects it.
export function classifyMigratedPrimaryCommitStartupForLab(options){return classifyStartup(options,true);}

// A temporary in-page hold also covers a failed IDB read. Verified absence
// is allowed; read failure is not absence. No receipt fields are shown to UI.
let inspectionSequence=0;
async function inspectReceiptStartup({readReceipt,storage,timeoutMs=10000,locks=globalThis.navigator?.locks,expectedRoot}={},migrated=false){
    const sequence=++inspectionSequence;
    setPrimaryCommitStartupHold(block('primary-receipt-checking'));
    const finish=review=>{
        if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
        setPrimaryCommitStartupHold(review);
        return review;
    };
    const start=Date.now();
    async function bounded(operation){
        let timer;
        try{
            const remaining=timeoutMs-(Date.now()-start);
            if(typeof readReceipt!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000||remaining<=0)
                throw Error('No se pudo comprobar el recibo');
            return await Promise.race([
                Promise.resolve().then(operation),
                new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Tiempo de lectura agotado')),remaining);})
            ]);
        }finally{clearTimeout(timer);}
    }
    const boundedRead=()=>bounded(readReceipt);
    async function proofValid(receipt){
        if(!receipt?.sourceProof)return !migrated;
        // Verify the immutable receipt binding, not present-day rows or
        // alias cache: legitimate work after publication may change those.
        try{
            const versioned=receipt.sourceProof?.proofVersion===3;
            if(migrated!==(receipt.sourceProof?.proofVersion===4))return false;
            if(migrated&&(typeof expectedRoot!=='string'||receipt.sourceProof.root!==expectedRoot||!migratedReceiptMarkerMatchesForLab(receipt,receipt.replacementToken)))return false;
            if(versioned&&!versionedReceiptMarkerMatches(receipt,receipt.replacementToken))return false;
            return await bounded(()=>(migrated?verifyMigratedVersionedProofBindingForLab:versioned?verifyVersionedSourceProofBinding:verifyCoherentSourceProofBinding)(receipt.sourceProof,receipt.payloadDigest,
                receipt.ownerUid,migrated?expectedRoot:versioned?receipt.sourceProof.root:undefined,{revision:receipt.revision,localCommitId:receipt.localCommitId}));
        }
        catch(_){return false;}
    }
    function classify(receipt){
        const target=storage??globalThis.localStorage;
        return classifyStartup({receipt,
            marker:target.getItem(DATASET_REPLACED_LS_KEY),revision:target.getItem(REVISION_KEY),
            ownerUid:getLocalOwnerUid(),ownerRevision:getLocalOwnerRevision()},migrated);
    }
    function restore(receipt,review){
        if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
        if(!review.restoreToken)return finish(review);
        // Never repair a receipt for a different owner, generation, or
        // a marker already belonging to another valid operation.
        if(getLocalOwnerUid()!==receipt.ownerUid||getLocalOwnerRevision()!==receipt.revision)
            return finish(block('primary-receipt-other-owner',review.localCommitId));
        const target=storage??globalThis.localStorage;
        const restored=restoreReceiptStartupFence(review.restoreToken,review.expectedRevision,target,review.expectedReadyToken);
        const result=block(review.reason,review.localCommitId);result.fenceRestored=restored;
        return finish(result);
    }
    let receipt;
    try{receipt=await boundedRead();}
    catch(_){return finish(block('primary-receipt-unavailable'));}
    if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
    let fingerprint=null;
    try{if(migrated||receipt?.sourceProof?.proofVersion===3)fingerprint=JSON.stringify(receipt);}catch(_){return finish(block('primary-receipt-invalid'));}
    if(!await proofValid(receipt))return finish(block('primary-receipt-invalid'));
    if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
    try{
        const review=classify(receipt);
        const versionedReady=(migrated||receipt?.sourceProof?.proofVersion===3)&&review.blocked===false&&review.state==='ready';
        if((!review.restoreToken&&!versionedReady)||!receipt?.sourceProof)return restore(receipt,review);
        // A previous observation can become stale while the other tab is
        // between ready-marker publication and durable confirmation. Only
        // review/restore a coherent receipt under the SAME exclusive lock
        // as DataOps, and obtain a new durable read after acquiring it.
        // Busy/unavailable browsers hold without writing localStorage.
        if(typeof locks?.request!=='function')return finish(block('primary-receipt-lock-unavailable',review.localCommitId));
        return await locks.request('sa-restore-main-dataset-v1',{mode:'exclusive',ifAvailable:true},async lock=>{
            if(!lock)return finish(block('primary-receipt-operation-busy',review.localCommitId));
            if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
            let latest;
            try{latest=await boundedRead();}catch(_){return finish(block('primary-receipt-unavailable'));}
            if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
            // An disappeared receipt is not completion of the observed
            // operation; do not open a ready-looking marker on that basis.
            if(latest==null)return finish(block('primary-receipt-unavailable',review.localCommitId));
            if(!await proofValid(latest))return finish(block('primary-receipt-invalid'));
            if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
            const classified=classify(latest);
            // A ready v3 marker alone may not reopen the app on evidence
            // replaced during the first asynchronous verification.
            if(versionedReady&&(JSON.stringify(latest)!==fingerprint||classified.blocked||classified.state!=='ready'))
                return finish(block('primary-receipt-changed',review.localCommitId));
            return restore(latest,classified);
        });
    }catch(_){return finish(block('primary-marker-unavailable'));}
}

export function inspectPrimaryCommitStartup(options){return inspectReceiptStartup(options,false);}
export function inspectMigratedPrimaryCommitStartupForLab(options){return inspectReceiptStartup(options,true);}
