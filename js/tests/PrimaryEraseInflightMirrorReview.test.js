import fs from 'fs';
import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery,adoptCloudOperationEpoch,clearPrimaryEraseHoldAfterVerifiedReplacement} from '../modules/services/CloudOperationRecovery.js';
import {captureCloudOperationContext,isIncomingCloudApplyCurrent,runIncomingCloudApply} from '../modules/services/DataOps.js';
import {isDownloadPaused} from '../modules/services/SyncPauseService.js';
import {loadAndMigrateEmployees} from '../modules/services/EmployeeLoader.js';
test.each([false,true])('primary erase rejects an old mirror flight, even after rebuild=%s',async(rebuilt)=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const state={employees:[{id:'fixture-employee',updatedAt:1000,loans:[{id:'fixture-loan',amount:250}]}],positions:[],leaders:[],settings:{schemaVersion:4}};
 const source=fs.readFileSync('js/app.js','utf8');
 const start=source.indexOf('const loaderResult = await loadAndMigrateEmployees({',source.indexOf('async function applyRemoteData()'));
 const end=source.indexOf('state.leaders = dedup(loaderResult.leaders || remoteData.leaders || state.leaders);',start)+'state.leaders = dedup(loaderResult.leaders || remoteData.leaders || state.leaders);'.length;
 expect(start).toBeGreaterThan(0);expect(end).toBeGreaterThan(start);
 const mirrorApplyBoundary = Object.getPrototypeOf(async function(){}).constructor('scope','with(scope) { '+source.slice(start,end)+' }');
 let enter,resolve;const entered=new Promise(r=>enter=r);const deferred=new Promise(r=>resolve=r);
 const fakeFirebase={migrateIfNeeded:async()=>({migrated:false}),loadEmployeesIfMigrated:async()=>{enter();return deferred;},loadPositionsIfMigrated:async()=>[],loadLeadersIfMigrated:async()=>[]};
 const incomingContext=captureCloudOperationContext();
 const canApplyIncoming=()=>isIncomingCloudApplyCurrent(incomingContext);
 expect(canApplyIncoming()).toBe(true);
 const scope={canApplyIncoming,_applyOwner:1,_authStartupGuard:{getGeneration:()=>1},_applyMirrorTimer:null,loadAndMigrateEmployees,remoteData:{settings:{schemaVersion:4}},state,FirebaseService:fakeFirebase,_isCurrentAuthCallback:()=>true,debug:{log:()=>{}},dedup:values=>values,Employee:undefined,isDownloadPaused};
 try{
  expect(isDownloadPaused()).toBe(false);
  const applying=mirrorApplyBoundary(scope);
  await entered;
  let receipt=beginCloudOperationRecovery(uid,{kind:'erase'});receipt=advanceCloudOperationRecovery(uid,receipt,'delete');
  expect(finishCloudOperationRecovery(uid,receipt)).toBe(true);expect(adoptCloudOperationEpoch(uid,receipt.id)).toBe(true);
  expect(isDownloadPaused()).toBe(true);
  if(rebuilt){
   let replacement=beginCloudOperationRecovery(uid,{kind:'replace'});replacement=advanceCloudOperationRecovery(uid,replacement,'upload-history');
   expect(clearPrimaryEraseHoldAfterVerifiedReplacement(uid,replacement)).toBe(true);
   expect(finishCloudOperationRecovery(uid,replacement)).toBe(true);
   expect(adoptCloudOperationEpoch(uid,replacement.id)).toBe(true);
   expect(isDownloadPaused()).toBe(false);
  }
  expect(canApplyIncoming()).toBe(false);
  resolve([]);await applying;
  expect(state.employees).toEqual(expect.arrayContaining([expect.objectContaining({id:'fixture-employee',loans:expect.arrayContaining([expect.objectContaining({id:'fixture-loan'})])})]));
 }finally{resolve([]);auth.currentUser=null;localStorage.clear();}
});

test('deferred modal and timer must not enter old generation after erase and rebuild',async()=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const old=captureCloudOperationContext();
 const apply=jest.fn();
 try{
  expect(isIncomingCloudApplyCurrent(old)).toBe(true);
  let receipt=beginCloudOperationRecovery(uid,{kind:'erase'});receipt=advanceCloudOperationRecovery(uid,receipt,'delete');
  expect(finishCloudOperationRecovery(uid,receipt)).toBe(true);expect(adoptCloudOperationEpoch(uid,receipt.id)).toBe(true);
  expect(await runIncomingCloudApply(old,apply,{locks:null})).toBe(false);
  let replacement=beginCloudOperationRecovery(uid,{kind:'replace'});replacement=advanceCloudOperationRecovery(uid,replacement,'upload-history');
  expect(clearPrimaryEraseHoldAfterVerifiedReplacement(uid,replacement)).toBe(true);
  expect(finishCloudOperationRecovery(uid,replacement)).toBe(true);expect(adoptCloudOperationEpoch(uid,replacement.id)).toBe(true);
  expect(await runIncomingCloudApply(old,apply,{locks:null})).toBe(false);
  expect(apply).not.toHaveBeenCalled();
  expect(await runIncomingCloudApply(captureCloudOperationContext(),apply,{locks:null})).toBe(true);
  expect(apply).toHaveBeenCalledTimes(1);
 }finally{auth.currentUser=null;localStorage.clear();}
});
