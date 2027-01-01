import { auth } from '../modules/data/firebase.js';
import {beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery,adoptCloudOperationEpoch} from '../modules/services/CloudOperationRecovery.js';
import {pauseCloudUpload,isDownloadPaused} from '../modules/services/SyncPauseService.js';
import {mergeIncomingEmployees,resetIncomingMergeBaseline} from '../modules/services/EmployeesIncomingMerge.js';
test('an empty remote employee snapshot after primary erase must not remove previously synced local employee and loan',async()=>{
 const uid='fixture-primary-erase';localStorage.clear();auth.currentUser={uid};
 resetIncomingMergeBaseline();
 const employee={id:'fixture-employee',updatedAt:1000,loans:[{id:'fixture-loan',amount:250}]};
 try {
  const local=mergeIncomingEmployees([employee],[employee]);
  expect(local).toHaveLength(1);
  let receipt=beginCloudOperationRecovery(uid,{kind:'erase'});
  expect(await pauseCloudUpload('fixture')).toBe(true);
  receipt=advanceCloudOperationRecovery(uid,receipt,'delete');
  expect(isDownloadPaused()).toBe(true);
  expect(finishCloudOperationRecovery(uid,receipt)).toBe(true);
  expect(adoptCloudOperationEpoch(uid,receipt.id)).toBe(true);
  // The real app.js EmployeesLiveSync.onApply admission + actual merge.
  const after=isDownloadPaused()?local:mergeIncomingEmployees(local,[]);
  expect(after).toEqual(expect.arrayContaining([expect.objectContaining({id:'fixture-employee',loans:expect.arrayContaining([expect.objectContaining({id:'fixture-loan'})])})]));
 }finally{resetIncomingMergeBaseline();auth.currentUser=null;localStorage.clear();}
});
test('erase without pausing upload still preserves the local download hold after reload',async()=>{
 const uid='fixture-no-pause';localStorage.clear();auth.currentUser={uid};
 const {isPrimaryEraseHeld}=await import('../modules/services/CloudOperationRecovery.js');
 const {isSyncPaused,resumeCloudDownload}=await import('../modules/services/SyncPauseService.js');
 try{
  let receipt=beginCloudOperationRecovery(uid,{kind:'erase'});
  receipt=advanceCloudOperationRecovery(uid,receipt,'delete');
  expect(finishCloudOperationRecovery(uid,receipt)).toBe(true);expect(adoptCloudOperationEpoch(uid,receipt.id)).toBe(true);
  expect(isPrimaryEraseHeld(uid)).toBe(true);expect(isSyncPaused()).toBe(false);
  expect(await resumeCloudDownload()).toBe(false);expect(isDownloadPaused()).toBe(true);
  let fresh;jest.isolateModules(()=>{fresh=require('../modules/services/CloudOperationRecovery.js');});
  expect(fresh.isPrimaryEraseHeld(uid)).toBe(true);
  expect(fresh.isPrimaryEraseHeld('other-fixture')).toBe(false);
 }finally{auth.currentUser=null;localStorage.clear();}
});
