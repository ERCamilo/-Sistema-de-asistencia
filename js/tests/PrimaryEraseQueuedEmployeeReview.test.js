import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {EmployeesLiveSync} from '../modules/services/EmployeesLiveSync.js';
import {mergeIncomingEmployees,resetIncomingMergeBaseline} from '../modules/services/EmployeesIncomingMerge.js';
import {beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery,adoptCloudOperationEpoch,clearPrimaryEraseHoldAfterVerifiedReplacement} from '../modules/services/CloudOperationRecovery.js';
import {captureCloudOperationContext,isIncomingCloudApplyCurrent} from '../modules/services/DataOps.js';
import {isDownloadPaused} from '../modules/services/SyncPauseService.js';

test.each([false,true])('queued employee snapshot cannot apply after rebuild, admitted before erase=%s',async(beforeErase)=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);
 adoptCloudOperationEpoch(uid,null);resetIncomingMergeBaseline();EmployeesLiveSync.stop();
 const employee={id:'fixture-employee',updatedAt:1000,loans:[{id:'fictional-loan',amount:250}]};
 let local=[employee], deliver, release, callCount=0;
 const previousCommit=new Promise(r=>release=r);
 try{
  EmployeesLiveSync.start({
   subscribe: cb=>{deliver=cb;return ()=>{};},
   captureContext:captureCloudOperationContext,canApply:isIncomingCloudApplyCurrent,
   onApply: incoming=>{
    // Admission and merge are the actual functions used by app.js onApply.
    if(isDownloadPaused())return;
    local=mergeIncomingEmployees(local,incoming);
    if(++callCount===1)return previousCommit;
   }
  });
  deliver([employee]);
  expect(callCount).toBe(1);
  expect(local).toHaveLength(1);
  if(beforeErase)deliver([]);
  let erased=beginCloudOperationRecovery(uid,{kind:'erase'});
  erased=advanceCloudOperationRecovery(uid,erased,'delete');
  expect(isDownloadPaused()).toBe(true);
  if(!beforeErase)deliver([]); // Complete empty server payload received during hold.
  expect(finishCloudOperationRecovery(uid,erased)).toBe(true);
  expect(adoptCloudOperationEpoch(uid,erased.id)).toBe(true);
  let rebuilt=beginCloudOperationRecovery(uid,{kind:'replace'});
  rebuilt=advanceCloudOperationRecovery(uid,rebuilt,'upload-history');
  expect(clearPrimaryEraseHoldAfterVerifiedReplacement(uid,rebuilt)).toBe(true);
  expect(finishCloudOperationRecovery(uid,rebuilt)).toBe(true);
  expect(adoptCloudOperationEpoch(uid,rebuilt.id)).toBe(true);
  expect(isDownloadPaused()).toBe(false);
  release();for(let i=0;i<8;i++)await Promise.resolve();
  expect(callCount).toBe(1);
  expect(local).toEqual(expect.arrayContaining([expect.objectContaining({id:'fixture-employee',loans:expect.arrayContaining([expect.objectContaining({id:'fictional-loan'})])})]));
  deliver([employee]);expect(callCount).toBe(2); // Fresh generation remains accepted.
 }finally{release();EmployeesLiveSync.stop();resetIncomingMergeBaseline();auth.currentUser=null;localStorage.clear();}
});
