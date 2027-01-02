/**
 * Inactive S.3 read-only bridge to SA's actual admitted local dataset.
 * No production caller, network access, ownership claim or durable writes.
 * An opaque capture proves local session continuity, not server generation,
 * authorization to apply a dataset, or authorization to drain a queue.
 */
import FirebaseService from './FirebaseService.js';
import {MainSyncStore} from './MainSyncStore.js';
import {captureBackupDatasetGeneration} from './OutboxOwner.js';
import {getLocalOwnerUid,getLocalOwnerRevision} from './LocalDataOwner.js';
import {readDatasetReplacement,isDatasetReplacementReady,isLocalWipeGenerationStale,isCloudDownloadStale} from './CrossTabDatasetGuard.js';
import {DETACHED_RESTORE_LS_KEY} from './DetachedRestoreGuard.js';
import {readCloudOperationRecovery,readCloudOperationEpoch,isCloudOperationEpochStale,isPrimaryEraseHeld} from './CloudOperationRecovery.js';

let instanceSerial=0;
const verifiedAdmissions=new WeakSet();
const admittedUsers=new WeakMap();
const valid=value=>typeof value==='string'&&value.length>0;
export function createPrimaryDeviceAdmission({readUser,authService=FirebaseService}={}){
    const instance=++instanceSerial;
    let serial=0;
    const captures=new WeakMap();
    function verify(hold){
        if(!hold?.active)return false;
        const i=hold.identity;
        try{
            if(typeof readUser!=='function'||readUser()!==hold.user||hold.user.uid!==i.uid||
               !authService.isOperationIdentityCurrent(hold.authIdentity)||
               !hold.sessionCurrent()||!hold.datasetCurrent()||getLocalOwnerUid()!==i.ownerUid||
               getLocalOwnerRevision()!==i.ownerRevision||readDatasetReplacement()!==i.datasetRevision||
               !isDatasetReplacementReady(i.datasetRevision)||isLocalWipeGenerationStale()||
               isCloudDownloadStale()||globalThis.localStorage?.getItem(DETACHED_RESTORE_LS_KEY)!==null||
               readCloudOperationRecovery(i.uid)!==null||
               isPrimaryEraseHeld(i.uid)||isCloudOperationEpochStale(i.uid)||
               readCloudOperationEpoch(i.uid)!==i.localCloudEpoch){
                hold.active=false;return false;
            }
            return true;
        }catch(_){hold.active=false;return false;}
    }
    function capture(){
        try{
            if(typeof readUser!=='function')return null;
            const user=readUser(),uid=user?.uid,authIdentity=authService.captureOperationIdentity();
            const ownerUid=getLocalOwnerUid(),ownerRevision=getLocalOwnerRevision(),datasetRevision=readDatasetReplacement();
            const localCloudEpoch=readCloudOperationEpoch(uid);
            if(!valid(uid)||uid!==ownerUid||authIdentity.expectedUid!==uid||!valid(ownerRevision)||
               !isDatasetReplacementReady(datasetRevision)||localCloudEpoch===undefined)return null;
            const identity=Object.freeze({uid,ownerUid,ownerRevision,datasetRevision,localCloudEpoch,
                sessionRevision:instance+':'+(++serial)});
            const hold={user,authIdentity,identity,active:true,
                sessionCurrent:MainSyncStore.captureSession(),datasetCurrent:captureBackupDatasetGeneration()};
            if(!verify(hold))return null;
            const token=Object.freeze({identity});
            captures.set(token,hold);
            admittedUsers.set(token,user);
            return token;
        }catch(_){return null;}
    }
    const admission=Object.freeze({capture,isCurrent:token=>verify(captures.get(token))});
    verifiedAdmissions.add(admission);
    return admission;
}


// Do not accept a caller-constructed lookalike returning true. This brands
// the local session admission only, never the remote generation or a permit.
export function ownsPrimaryDeviceAdmissionToken(admission,token){
    try{return !!admission&&verifiedAdmissions.has(admission)&&admission.isCurrent(token)===true;}
    catch(_){return false;}
}

// Compare against the actual user object captured by the admission. A
// caller presenting a different object with the same UID is not equivalent.
export function isPrimaryDeviceAdmissionUser(admission,token,user){
    try{return !!user&&ownsPrimaryDeviceAdmissionToken(admission,token)&&admittedUsers.get(token)===user;}
    catch(_){return false;}
}
