/** Startup receipt admission for the candidate atomic local-download route.
 * Never infer a successful operation from absence or unreadable storage.
 * Does not authorize a cloud write, erase data or finalize a receipt.
 */
import { PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from './PrimaryCloudLocalCommit.js';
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
function validReceipt(receipt){
    if(!receipt||receipt.key!==PRIMARY_CLOUD_COMMIT_RECEIPT_KEY||
        !['local-committed','ready-to-publish'].includes(receipt.status)||
        !text(receipt.ownerUid)||!text(receipt.revision)||!text(receipt.localCommitId)||
        !/^[a-f0-9]{64}$/.test(receipt.payloadDigest||'')||
        !['employees','positions','leaders','attendance'].every(name=>Number.isSafeInteger(receipt.counts?.[name])&&receipt.counts[name]>=0)||
        !receiptTokenMatches(receipt.replacementToken,receipt,'cloud-download-preparing'))return false;
    if(receipt.status==='ready-to-publish'){
        return text(receipt.sealedRevision)&&receiptTokenMatches(receipt.sealedToken,receipt,'cloud-download-in-progress')&&
            parse(receipt.sealedToken).cloudDownloadRevision===receipt.sealedRevision;
    }
    return true;
}
export function classifyPrimaryCommitStartup({receipt,marker,revision,ownerUid,ownerRevision}={}){
    if(receipt===null||receipt===undefined)return {blocked:false,state:'none'};
    if(!validReceipt(receipt))return block('primary-receipt-invalid');
    const operation=receipt.localCommitId;
    if(ownerUid!==receipt.ownerUid||ownerRevision!==receipt.revision)return block('primary-receipt-other-owner',operation);
    const info=parse(marker);
    if(receipt.status==='ready-to-publish'&&isDatasetReplacementReady(marker)&&
        info.atomicCommitId===operation&&info.cloudDownloadRevision===receipt.sealedRevision&&revision===receipt.sealedRevision)
        return {blocked:false,state:'ready',localCommitId:operation};

    const pending=block('primary-receipt-pending',operation);
    if(isCloudDownloadFenced(marker))return pending;
    const raw=receipt.status==='ready-to-publish'?receipt.sealedToken:receipt.replacementToken;
    const expected=receipt.status==='ready-to-publish'?receipt.sealedRevision:(parse(raw)?.cloudDownloadRevision??null);
    return {...pending,restoreToken:raw,expectedRevision:expected};
}

// A temporary in-page hold also covers a failed IDB read. Verified absence
// is allowed; read failure is not absence. No receipt fields are shown to UI.
let inspectionSequence=0;
export async function inspectPrimaryCommitStartup({readReceipt,storage,timeoutMs=10000}={}){
    const sequence=++inspectionSequence;
    setPrimaryCommitStartupHold(block('primary-receipt-checking'));
    const finish=review=>{
        if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
        setPrimaryCommitStartupHold(review);
        return review;
    };
    let receipt,review,timer;
    try{
        if(typeof readReceipt!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)
            throw Error('No se pudo comprobar el recibo');
        receipt=await Promise.race([
            Promise.resolve().then(()=>readReceipt()),
            new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Tiempo de lectura agotado')),timeoutMs);})
        ]);
    }catch(_){return finish(block('primary-receipt-unavailable'));}
    finally{clearTimeout(timer);}
    if(sequence!==inspectionSequence)return block('primary-receipt-check-superseded');
    if(receipt===null||receipt===undefined)return finish({blocked:false,state:'none'});
    try{
        const target=storage??globalThis.localStorage;
        review=classifyPrimaryCommitStartup({receipt,
            marker:target.getItem(DATASET_REPLACED_LS_KEY),
            revision:target.getItem(REVISION_KEY),
            ownerUid:getLocalOwnerUid(),ownerRevision:getLocalOwnerRevision()});
        if(review.restoreToken){
            // Never repair a receipt for a different owner, generation, or
            // a marker already belonging to another valid operation.
            if(getLocalOwnerUid()!==receipt.ownerUid||getLocalOwnerRevision()!==receipt.revision)
                return finish(block('primary-receipt-other-owner',review.localCommitId));
            const restored=restoreReceiptStartupFence(review.restoreToken,review.expectedRevision,target);
            review=block(review.reason,review.localCommitId);review.fenceRestored=restored;
        }
    }catch(_){review=block('primary-marker-unavailable');}
    return finish(review);
}
