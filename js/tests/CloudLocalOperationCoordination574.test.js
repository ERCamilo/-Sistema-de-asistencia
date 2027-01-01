// Synthetic adapter tests only. No real service calls or account data.
import { replaceCloudWithLocal, eraseCloudData, replaceLocalWithCloud } from '../modules/services/DataOps.js';
import { wipeLocalDataset } from '../modules/services/LocalWipeService.js';
import {adoptCloudOperationEpoch} from '../modules/services/CloudOperationRecovery.js';
import { claimLocalOwnership, getLocalOwnerUid } from '../modules/services/LocalDataOwner.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
function mutex(){
 const held=new Set();
 return {request:jest.fn(async(name,options,task)=>{
  if(held.has(name))return task(null);
  held.add(name);try{return await task({name});}finally{held.delete(name);}
 })};
}
const proof=async()=>({ok:true,controller:'fixture-worker'});
let locks;
beforeEach(()=>{localStorage.clear();adoptCloudOperationEpoch('A',null);claimLocalOwnership('A');locks=mutex();});
afterEach(()=>{localStorage.clear();jest.restoreAllMocks();});
function replaceDeps(extra={}){return {locks,captureRead:()=>()=>{},createSafetySnapshot:jest.fn(async()=>({skipped:false,id:'fixture-snapshot'})),purgePending:jest.fn(async()=>true),deleteCloud:jest.fn(async()=>({deleted:1})),uploadFullState:jest.fn(async()=>true),uploadHistory:jest.fn(async()=>true),...extra};}
function eraseDeps(extra={}){return {locks,purgePending:jest.fn(async()=>true),deleteCloud:jest.fn(async()=>({deleted:1})),deleteSnapshotsOfType:jest.fn(async()=>true),pauseUpload:jest.fn(async()=>true),...extra};}
async function assertBlockedByCloud(start){
 const entered=deferred(),finish=deferred();
 const operation=start(async()=>{entered.resolve();await finish.promise;return {deleted:1};});
 await entered.promise;
 const destructiveLocalWipe=jest.fn(async()=>({ok:false,errors:[{step:'fixture',error:'no real wipe'}]}));
 try{
  const result=await wipeLocalDataset({locks,verifyClients:proof,verifyPrimaryEmpty:async()=>true,wipe:destructiveLocalWipe});
  expect(result.ok).toBe(false);
  expect(destructiveLocalWipe).not.toHaveBeenCalled();
  expect(result.errors[0]).toMatchObject({step:'wipe-lock',error:'busy'});
 }finally{finish.resolve();await operation;}
}
test('a cloud replacement already deleting cannot overlap with an explicit local reset',async()=>{
 await assertBlockedByCloud(deleteCloud=>replaceCloudWithLocal(replaceDeps({deleteCloud})));
});
test('an ongoing cloud erase cannot overlap with an explicit local reset',async()=>{
 await assertBlockedByCloud(deleteCloud=>eraseCloudData({},eraseDeps({deleteCloud})));
});
test('a cloud destructive operation may not start while another tab owns the same data-operation lock',async()=>{
 const deps=replaceDeps(),entered=deferred(),release=deferred();
 const other=locks.request('sa-restore-main-dataset-v1',{mode:'exclusive'},async()=>{entered.resolve();await release.promise;});
 await entered.promise;
 try{
  const result=await replaceCloudWithLocal(deps);
  expect(result.ok).toBe(false);
  expect(deps.createSafetySnapshot).not.toHaveBeenCalled();expect(deps.deleteCloud).not.toHaveBeenCalled();
 }finally{release.resolve();await other;}
});

test('switching owner while original cloud replacement delete is in flight must never upload frozen A to B',async()=>{
 const entered=deferred(),release=deferred();
 const deps=replaceDeps({deleteCloud:jest.fn(async()=>{entered.resolve();await release.promise;return {deleted:4};})});
 const operation=replaceCloudWithLocal(deps);await entered.promise;
 claimLocalOwnership('B');release.resolve();
 const result=await operation;
 expect(getLocalOwnerUid()).toBe('B');
 expect(deps.uploadFullState).not.toHaveBeenCalled();expect(deps.uploadHistory).not.toHaveBeenCalled();
 expect(result.ok).toBe(false);
});
test('owner switch during original safety snapshot must not purge or delete next account',async()=>{
 const entered=deferred(),release=deferred();
 const deps=replaceDeps({createSafetySnapshot:jest.fn(async()=>{entered.resolve();await release.promise;return {id:'snapshot-A'};})});
 const operation=replaceCloudWithLocal(deps);await entered.promise;claimLocalOwnership('B');release.resolve();
 const result=await operation;
 expect(deps.purgePending).not.toHaveBeenCalled();expect(deps.deleteCloud).not.toHaveBeenCalled();expect(result.ok).toBe(false);
});
test('owner switch during primary cloud erase stops further work and retains snapshots',async()=>{
 const entered=deferred(),release=deferred();
 const deps=eraseDeps({deleteCloud:jest.fn(async()=>{entered.resolve();await release.promise;return {deleted:4};})});
 const operation=eraseCloudData({},deps);await entered.promise;claimLocalOwnership('B');release.resolve();
 const result=await operation;
 expect(deps.deleteSnapshotsOfType).not.toHaveBeenCalled();expect(result.ok).toBe(false);
});
test('owner switch while reading cloud data must not apply A dataset to B local storage',async()=>{
 const entered=deferred(),release=deferred();
 const deps={locks,fetchFullState:jest.fn(async()=>{entered.resolve();await release.promise;return {employees:[{id:'fixture-A'}],settings:{schemaVersion:1}};}),fetchAllAttendance:jest.fn(async()=>({})),wipeLocal:jest.fn(async()=>({ok:true,errors:[]})),persistState:jest.fn(async()=>true),reload:jest.fn(),endWipe:jest.fn()};
 const operation=replaceLocalWithCloud(deps);await entered.promise;claimLocalOwnership('B');release.resolve();
 const result=await operation;
 expect(deps.wipeLocal).not.toHaveBeenCalled();expect(deps.persistState).not.toHaveBeenCalled();expect(result.ok).toBe(false);
});
test('owner ABA invalidates already accepted confirmation before any effect',async()=>{
 const {captureCloudOperationContext}=await import('../modules/services/DataOps.js');
 const confirmedContext=captureCloudOperationContext();
 claimLocalOwnership('B');claimLocalOwnership('A');
 const deps=replaceDeps({confirmedContext});
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false,reason:'account-changed'});
 expect(deps.createSafetySnapshot).not.toHaveBeenCalled();expect(deps.purgePending).not.toHaveBeenCalled();expect(deps.deleteCloud).not.toHaveBeenCalled();
});
test('partial account interruption carries the original protected snapshot reference',async()=>{
 const entered=deferred(),release=deferred();
 const deps=replaceDeps({deleteCloud:jest.fn(async()=>{entered.resolve();await release.promise;return {deleted:1};})});
 const p=replaceCloudWithLocal(deps);await entered.promise;claimLocalOwnership('B');release.resolve();
 expect(await p).toMatchObject({ok:false,reason:'account-changed-partial',snapshotId:'fixture-snapshot'});
});
test('cloud replacement includes previously unloaded durable attendance and aborts on unavailable local history',async()=>{
 const {state}=await import('../modules/core/AppState.js');
 const before=state.attendance;state.attendance={'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'P1'}};
 try{
  const deps=replaceDeps({readAttendanceRecords:async()=>[{key:'e2-2025-01-01',employeeId:'e2',date:'2025-01-01',projectId:'P2'}]});
  expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:true});
  expect(deps.uploadHistory.mock.calls[0][0]).toEqual(expect.objectContaining({'e1-2026-12-01':expect.any(Object),'e2-2025-01-01':expect.any(Object)}));
  const failing=replaceDeps({readAttendanceRecords:async()=>{throw Error('fixture unavailable');}});
  expect(await replaceCloudWithLocal(failing)).toMatchObject({ok:false});
  expect(failing.deleteCloud).not.toHaveBeenCalled();
 }finally{state.attendance=before;}
});
test('missing mirror with granular attendance cannot be called an empty protected cloud',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn();
 const deps={fetchFullState:async()=>null,loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01'}}),snapshot};
 await expect(snapshotCloudBeforeDestroy(deps)).rejects.toThrow();
 expect(snapshot).not.toHaveBeenCalled();
});
test('unavailable cloud attendance is not accepted as an empty snapshot',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn();
 await expect(snapshotCloudBeforeDestroy({fetchFullState:async()=>({settings:{schemaVersion:0}}),fetchAllAttendance:async()=>null,snapshot})).rejects.toThrow();
 expect(snapshot).not.toHaveBeenCalled();
});
test('the actual primary wipe must stop scheduling later local clears once its operation is stale',async()=>{
 const {wipeMainLocalTraces}=await import('../modules/services/LocalWipeService.js');
 const entered=deferred(),release=deferred();
 let current=true;
 const clearStore=jest.fn(async()=>true),clearMainStorage=jest.fn(async()=>true);
 const p=wipeMainLocalTraces({isCurrent:()=>current,beginWipe:async()=>true,purgePendingCloudWrites:async()=>{entered.resolve();await release.promise;return true;},clearMainStorage,clearStore});
 await entered.promise;current=false;release.resolve();
 expect(await p).toMatchObject({ok:false});
 expect(clearMainStorage).not.toHaveBeenCalled();expect(clearStore).not.toHaveBeenCalled();
});
test.each(['attendance-app-main-sync-outbox'])('cloud destructive operation must refuse while %s is sending',async name=>{
 const entered=deferred(),release=deferred();
 const held=locks.request(name,{mode:'exclusive'},async()=>{entered.resolve();await release.promise;});
 await entered.promise;
 try{
  const replace=replaceDeps();
  expect(await replaceCloudWithLocal(replace)).toMatchObject({ok:false});
  expect(replace.createSafetySnapshot).not.toHaveBeenCalled();
  expect(replace.purgePending).not.toHaveBeenCalled();
  const erase=eraseDeps();
  expect(await eraseCloudData({},erase)).toMatchObject({ok:false});
  expect(erase.deleteCloud).not.toHaveBeenCalled();
 }finally{release.resolve();await held;}
});
test.each(['attendance-app-petty-cash-outbox','attendance-app-petty-cash-mirror-outbox'])('main-only erase does not lock independent %s',async name=>{
 const entered=deferred(),release=deferred();
 const held=locks.request(name,{mode:'exclusive'},async()=>{entered.resolve();await release.promise;});
 await entered.promise;
 try{
  const erase=eraseDeps();
  expect(await eraseCloudData({},erase)).toMatchObject({ok:true});
  expect(erase.deleteCloud).toHaveBeenCalledTimes(1);
  expect(erase.deleteSnapshotsOfType).not.toHaveBeenCalled();
 }finally{release.resolve();await held;}
});
test('a main outbox cannot start while replacement is deleting',async()=>{
 const entered=deferred(),release=deferred();
 const operation=replaceCloudWithLocal(replaceDeps({deleteCloud:async()=>{entered.resolve();await release.promise;return {deleted:1};}}));
 await entered.promise;
 try{
  const flush=jest.fn();
  await locks.request('attendance-app-main-sync-outbox',{mode:'exclusive',ifAvailable:true},async lock=>{if(lock)await flush();});
  expect(flush).not.toHaveBeenCalled();
 }finally{release.resolve();await operation;}
});
test('a partial cloud replacement cannot blindly retry and overwrite the protected recovery point',async()=>{
 const first=replaceDeps({uploadHistory:jest.fn(async()=>{throw Error('fixture transport interruption');})});
 expect(await replaceCloudWithLocal(first)).toMatchObject({ok:false});
 const next=replaceDeps();
 expect(await replaceCloudWithLocal(next)).toMatchObject({ok:false,reason:'cloud-recovery-required'});
 expect(next.createSafetySnapshot).not.toHaveBeenCalled();expect(next.deleteCloud).not.toHaveBeenCalled();
});
test('a partially interrupted cloud erase cannot trigger another destructive operation without review',async()=>{
 const first=eraseDeps({deleteCloud:jest.fn(async()=>{throw Error('fixture partial batch');})});
 expect(await eraseCloudData({},first)).toMatchObject({ok:false});
 const next=replaceDeps();
 expect(await replaceCloudWithLocal(next)).toMatchObject({ok:false,reason:'cloud-recovery-required'});
 expect(next.createSafetySnapshot).not.toHaveBeenCalled();
});
test('explicit refusal from delete adapter never triggers upload or reports success',async()=>{
 const deps=replaceDeps({deleteCloud:jest.fn(async()=>false)});
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false});
 expect(deps.uploadFullState).not.toHaveBeenCalled();expect(deps.uploadHistory).not.toHaveBeenCalled();
});
test('explicit refusal from full-state uploader never starts history or reports success',async()=>{
 const deps=replaceDeps({uploadFullState:jest.fn(async()=>false)});
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false});
 expect(deps.uploadHistory).not.toHaveBeenCalled();
});
test('explicit refusal from history uploader is not success',async()=>{
 const deps=replaceDeps({uploadHistory:jest.fn(async()=>false)});
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false});
});
test('recovery record quota failure aborts before purging or deleting anything',async()=>{
 const native=Storage.prototype.setItem;
 jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
  if(key.startsWith('asistencia_cloud_operation_recovery_v1:'))throw new DOMException('fixture quota','QuotaExceededError');
  return native.call(this,key,value);
 });
 const deps=replaceDeps();
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false,reason:'recovery-record-failed'});
 expect(deps.purgePending).not.toHaveBeenCalled();expect(deps.deleteCloud).not.toHaveBeenCalled();
});
test('an edit during safety snapshot aborts the replacement before clearing pending writes',async()=>{
 const {state}=await import('../modules/core/AppState.js');
 const before=state.attendance;
 state.attendance={'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',hoursWorked:8}};
 try{
  const deps=replaceDeps({createSafetySnapshot:async()=>{
   state.attendance['e1-2026-12-01'].hoursWorked=9;
   return {id:'fixture-snapshot'};
  }});
  expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false,reason:'source-changed'});
  expect(deps.purgePending).not.toHaveBeenCalled();expect(deps.deleteCloud).not.toHaveBeenCalled();
 }finally{state.attendance=before;}
});
test('an incomplete cloud operation keeps original local dataset from being explicitly wiped',async()=>{
 const {beginCloudOperationRecovery}=await import('../modules/services/CloudOperationRecovery.js');
 beginCloudOperationRecovery('A',{kind:'replace',snapshotId:'fixture-snapshot'});
 const wipe=jest.fn();
 expect(await wipeLocalDataset({locks,verifyClients:proof,verifyPrimaryEmpty:async()=>true,wipe})).toMatchObject({ok:false,errors:[{step:'wipe-cloud-recovery',error:'review-required'}]});
 expect(wipe).not.toHaveBeenCalled();
});
test('manual review cannot clear the active operation from another tab or after identity change',async()=>{
 const {captureCloudOperationContext,acknowledgeReviewedCloudOperation}=await import('../modules/services/DataOps.js');
 const {readCloudOperationRecovery}=await import('../modules/services/CloudOperationRecovery.js');
 const entered=deferred(),release=deferred();
 const p=replaceCloudWithLocal(replaceDeps({deleteCloud:async()=>{entered.resolve();await release.promise;throw Error('fixture');}}));
 await entered.promise;
 const context=captureCloudOperationContext(),record=readCloudOperationRecovery('A');
 try{
  expect(await acknowledgeReviewedCloudOperation(context,record,{locks})).toBe(false);
 }finally{release.resolve();await p;}
 claimLocalOwnership('B');
 expect(await acknowledgeReviewedCloudOperation(context,record,{locks})).toBe(false);
 expect(readCloudOperationRecovery('A')).toMatchObject({id:record.id});
 claimLocalOwnership('A');
 expect(await acknowledgeReviewedCloudOperation(captureCloudOperationContext(),record,{locks})).toBe(true);
 expect(readCloudOperationRecovery('A')).toBeNull();
});
test('successful full replacement clears the account recovery record',async()=>{
 const {readCloudOperationRecovery}=await import('../modules/services/CloudOperationRecovery.js');
 expect(await replaceCloudWithLocal(replaceDeps())).toMatchObject({ok:true});
 expect(readCloudOperationRecovery('A')).toBeNull();
});
test('an unloaded durable historical row changed by another tab during snapshot cannot silently be replaced by its earlier version',async()=>{
 const {state}=await import('../modules/core/AppState.js');
 const previous=state.attendance;state.attendance={};
 let durable={key:'e-old-2025-01-01',employeeId:'e-old',date:'2025-01-01',projectId:'P2',hoursWorked:8,updatedAt:1};
 try{
  const deps=replaceDeps({readAttendanceRecords:jest.fn(async()=>[{...durable}]),createSafetySnapshot:async()=>{
   durable={...durable,hoursWorked:11,updatedAt:2};
   return {id:'fixture-snapshot'};
  }});
  const result=await replaceCloudWithLocal(deps);
  expect(result.ok).toBe(false);
  expect(deps.deleteCloud).not.toHaveBeenCalled();
 }finally{state.attendance=previous;}
});

test('a legacy mirror with existing granular employee data cannot be advertised as a complete pre-replacement backup without reading those records',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn(async()=> 'snapshot-fixture');
 const loadEmployees=jest.fn(async()=>[{id:'only-granular',loans:[{id:'loan-fixture',principal:103}]}]);
 const deps={fetchFullState:async()=>({employees:[{id:'inline-A'}],settings:{schemaVersion:1}}),loadEmployees,loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({}),snapshot};
 const result=await snapshotCloudBeforeDestroy(deps).catch(()=>({failed:true}));
 if(result.failed)return;
 expect(loadEmployees).toHaveBeenCalled();
 expect(snapshot.mock.calls[0][0].employees.map(x=>x.id)).toContain('only-granular');
});

test('declined local persistence cannot certify a completed cloud-to-device replacement',async()=>{
 const deps={locks,fetchFullState:jest.fn(async()=>({employees:[{id:'fixture-A'}],settings:{schemaVersion:1}})),fetchAllAttendance:jest.fn(async()=>({})),wipeLocal:jest.fn(async()=>({ok:true,errors:[]})),persistState:jest.fn(async()=>false),reload:jest.fn(),endWipe:jest.fn()};
 const result=await replaceLocalWithCloud(deps);
 expect(result.ok).toBe(false);
});

test('a cloud-to-device operation refuses a different recorded owner without the explicit owner-mismatch wipe flow',async()=>{
 claimLocalOwnership('B');
 const deps={locks,fetchFullState:jest.fn(async()=>({employees:[{id:'fixture-A'}],settings:{schemaVersion:1}})),fetchAllAttendance:jest.fn(async()=>({})),wipeLocal:jest.fn(async()=>({ok:true,errors:[]})),persistState:jest.fn(async()=>true),reload:jest.fn(),endWipe:jest.fn()};
 const result=await replaceLocalWithCloud(deps);
 expect(result.ok).toBe(false);expect(deps.wipeLocal).not.toHaveBeenCalled();
});
test('snapshot of v4 data retains authoritative granular settings instead of obsolete mirror settings',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn(async()=> 'snapshot-fixture');
 await snapshotCloudBeforeDestroy({fetchFullState:async()=>({settings:{schemaVersion:4,marker:'old-mirror'}}),
  loadSettings:async()=>({settings:{schemaVersion:4,marker:'new-granular'}}),loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({}),snapshot});
 expect(snapshot.mock.calls[0][0].settings.marker).toBe('new-granular');
});
test('missing mirror plus authoritative standalone settings cannot be certified empty',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn();
 await expect(snapshotCloudBeforeDestroy({fetchFullState:async()=>null,loadSettings:async()=>({settings:{schemaVersion:4,marker:'present'}}),
  loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({}),snapshot})).rejects.toThrow();
 expect(snapshot).not.toHaveBeenCalled();
});
test('legacy inline attendance is kept in protected snapshot if no granular copy exists',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn(async()=> 'snapshot-fixture');
 const inline={'e1-2025-01-01':{employeeId:'e1',date:'2025-01-01',hoursWorked:9}};
 await snapshotCloudBeforeDestroy({fetchFullState:async()=>({settings:{schemaVersion:1},attendance:inline}),loadSettings:async()=>null,
  loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({}),snapshot});
 expect(snapshot.mock.calls[0][0].attendance).toEqual(inline);
});
test('mixed inline and granular attendance cannot be certified without reconciling them',async()=>{
 const {snapshotCloudBeforeDestroy}=await import('../modules/services/DataOps.js');
 const snapshot=jest.fn();
 await expect(snapshotCloudBeforeDestroy({fetchFullState:async()=>({settings:{schemaVersion:1},attendance:{'e1-2025-01-01':{hoursWorked:8}}}),
 loadSettings:async()=>null,loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({'e1-2025-01-01':{hoursWorked:9}}),snapshot})).rejects.toThrow();
 expect(snapshot).not.toHaveBeenCalled();
});
test('schema v4 authoritative settings must be readable prior to local replacement',async()=>{
 const deps={locks,fetchFullState:async()=>({settings:{schemaVersion:4}}),loadSettings:async()=>null,
  loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],fetchAllAttendance:async()=>({}),wipeLocal:jest.fn(),persistState:jest.fn(),reload:jest.fn()};
 expect(await replaceLocalWithCloud(deps)).toMatchObject({ok:false});expect(deps.wipeLocal).not.toHaveBeenCalled();
});
test('a manual read/apply/write flight is exclusive with a subsequent cloud replacement',async()=>{
 const {runManualCloudSync}=await import('../modules/services/DataOps.js');
 const entered=deferred(),release=deferred();
 const p=runManualCloudSync(async check=>{entered.resolve();await release.promise;check();},{locks});
 await entered.promise;
 try{
  const deps=replaceDeps();expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false});
  expect(deps.createSafetySnapshot).not.toHaveBeenCalled();
 }finally{release.resolve();await p;}
});
test('manual sync guard stops effects after an account transition',async()=>{
 const {runManualCloudSync}=await import('../modules/services/DataOps.js');
 const entered=deferred(),release=deferred(),effect=jest.fn();
 const p=runManualCloudSync(async check=>{entered.resolve();await release.promise;check();effect();},{locks});
 await entered.promise;claimLocalOwnership('B');release.resolve();
 expect(await p).toMatchObject({ok:false});expect(effect).not.toHaveBeenCalled();
});
test('a failed download must keep a distinct durable fence through reload and allow only the same account to retry',async()=>{
 const {readDatasetReplacement,announceDatasetReplaced}=await import('../modules/services/CrossTabDatasetGuard.js');
 const deps={locks,fetchFullState:async()=>({employees:[{id:'fixture-A'}],settings:{schemaVersion:1}}),fetchAllAttendance:async()=>({}),wipeLocal:async()=>({ok:true,errors:[]}),persistState:async()=>false,reload:jest.fn(),endWipe:jest.fn()};
 expect(await replaceLocalWithCloud(deps)).toMatchObject({ok:false});
 const marker=JSON.parse(readDatasetReplacement());
 expect(marker.reason).toBe('cloud-download-failed');
 expect(announceDatasetReplaced('replace-in-progress')).toBe(false);
 const {isSyncPaused,isDownloadPaused}=await import('../modules/services/SyncPauseService.js');
 expect(isSyncPaused()).toBe(true);expect(isDownloadPaused()).toBe(true);
 const unsafe=replaceDeps();
 expect(await replaceCloudWithLocal(unsafe)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
 expect(unsafe.deleteCloud).not.toHaveBeenCalled();
 expect(await replaceLocalWithCloud({...deps,persistState:async()=>true})).toMatchObject({ok:true});
 expect(isSyncPaused()).toBe(true);expect(isDownloadPaused()).toBe(true); // stale page must reload
 let fresh;jest.isolateModules(()=>{fresh=require('../modules/services/SyncPauseService.js');});
 expect(fresh.isSyncPaused()).toBe(false);expect(fresh.isDownloadPaused()).toBe(false);
});
test('an interrupted cloud download fences ordinary local saves and local reset until verified retry',async()=>{
 const {state}=await import('../modules/core/AppState.js');
 const {saveToIndexedDB}=await import('../modules/services/PersistenceService.js');
 const deps={locks,fetchFullState:async()=>({employees:[{id:'fixture-A'}],settings:{schemaVersion:1}}),fetchAllAttendance:async()=>({}),wipeLocal:async()=>({ok:true,errors:[]}),persistState:async()=>false,reload:jest.fn(),endWipe:jest.fn()};
 const previous=state.employees;
 try{
  expect(await replaceLocalWithCloud(deps)).toMatchObject({ok:false});
  expect(await saveToIndexedDB()).toBe(false);
  const wipe=jest.fn();
  expect(await wipeLocalDataset({locks,verifyClients:proof,verifyPrimaryEmpty:async()=>true,wipe})).toMatchObject({ok:false});
  expect(wipe).not.toHaveBeenCalled();
 }finally{state.employees=previous;}
});
test('old page cannot write the new local dataset after successful cloud download, even with no storage event',async()=>{
 const {state}=await import('../modules/core/AppState.js');
 const before=state.employees;
 try{
  const deps={locks,fetchFullState:async()=>({employees:[{id:'fixture-A'}],settings:{schemaVersion:1}}),fetchAllAttendance:async()=>({}),wipeLocal:async()=>({ok:true,errors:[]}),persistState:async()=>true,reload:jest.fn(),endWipe:jest.fn()};
  expect(await replaceLocalWithCloud(deps)).toMatchObject({ok:true});
  const {isCloudDownloadStale}=await import('../modules/services/CrossTabDatasetGuard.js');
  expect(isCloudDownloadStale()).toBe(true);
  let fresh;
  jest.isolateModules(()=>{fresh=require('../modules/services/CrossTabDatasetGuard.js');});
  expect(fresh.isCloudDownloadStale()).toBe(false);
 }finally{state.employees=before;}
});
test('mixed legacy cloud download must not silently discard granular-only employees while claiming exact replacement',async()=>{
 const deps={locks,fetchFullState:async()=>({employees:[{id:'inline-A'}],settings:{schemaVersion:1}}),loadSettings:async()=>null,
 loadEmployees:jest.fn(async()=>[{id:'only-granular',loans:[{id:'loan-fixture',principal:103}]}]),loadPositions:async()=>[],loadLeaders:async()=>[],
 fetchAllAttendance:async()=>({}),wipeLocal:jest.fn(async()=>({ok:true,errors:[]})),persistState:jest.fn(async()=>true),reload:jest.fn(),endWipe:jest.fn()};
 const result=await replaceLocalWithCloud(deps);
 if(!result.ok){expect(deps.wipeLocal).not.toHaveBeenCalled();return;}
 expect(deps.loadEmployees).toHaveBeenCalled();
 expect(deps.persistState.mock.calls[0][0].employees.map(e=>e.id)).toContain('only-granular');
});
test('pending financial operations cannot be silently discarded by primary cloud replacement',async()=>{
 const deps=replaceDeps({canDiscardMainQueue:async()=>false});
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false,reason:'protected-financial-pending'});
 expect(deps.createSafetySnapshot).not.toHaveBeenCalled();expect(deps.deleteCloud).not.toHaveBeenCalled();
});
test('attempted download cannot clear the old local dataset when protected work arrives during queue admission',async()=>{
 const {readDatasetReplacement,isCloudDownloadFenced,isCloudDownloadStale}=await import('../modules/services/CrossTabDatasetGuard.js');
 const deps={locks,fetchFullState:async()=>({employees:[{id:'fixture-A'}],settings:{schemaVersion:1}}),
 fetchAllAttendance:async()=>({}),canDiscardMainQueue:async()=>true,purgeBeforeWipe:async()=>false,
 wipeLocal:jest.fn(),persistState:jest.fn(),reload:jest.fn(),endWipe:jest.fn()};
 expect(await replaceLocalWithCloud(deps)).toMatchObject({ok:false,reason:'protected-financial-pending'});
 expect(deps.wipeLocal).not.toHaveBeenCalled();expect(deps.persistState).not.toHaveBeenCalled();
 expect(isCloudDownloadFenced(readDatasetReplacement())).toBe(false);expect(isCloudDownloadStale()).toBe(false);
});
test('snapshot restore holds dataset admission without nesting the main outbox lock',async()=>{
 const {captureCloudOperationContext,runSnapshotRestoreOperation}=await import('../modules/services/DataOps.js');
 const entered=deferred(),release=deferred();
 const p=runSnapshotRestoreOperation(captureCloudOperationContext(),'fixture-snap',async check=>{entered.resolve();await release.promise;check();},{locks});
 await entered.promise;
 try {
  const deps=replaceDeps();expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false});
  const available=await locks.request('attendance-app-main-sync-outbox',{mode:'exclusive',ifAvailable:true},lock=>!!lock);
  expect(available).toBe(true);
 }finally{release.resolve();expect(await p).toMatchObject({ok:true});}
});
test('cloud operation completed by the same page invalidates older confirmations',async()=>{
 const {captureCloudOperationContext}=await import('../modules/services/DataOps.js');
 const old=captureCloudOperationContext();
 expect(await replaceCloudWithLocal(replaceDeps())).toMatchObject({ok:true});
 const deps=replaceDeps({confirmedContext:old});
 expect(await replaceCloudWithLocal(deps)).toMatchObject({ok:false});expect(deps.deleteCloud).not.toHaveBeenCalled();
});
test('primary erase holds inbound data and only a verified primary rebuild releases that hold',async()=>{
 const {isPrimaryEraseHeld}=await import('../modules/services/CloudOperationRecovery.js');
 expect(await eraseCloudData({},eraseDeps())).toMatchObject({ok:true});
 expect(isPrimaryEraseHeld('A')).toBe(true);
 const d={locks,fetchFullState:jest.fn(),wipeLocal:jest.fn()};
 expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'primary-erase-rebuild-required'});
 expect(d.fetchFullState).not.toHaveBeenCalled();expect(d.wipeLocal).not.toHaveBeenCalled();
 expect(await replaceCloudWithLocal(replaceDeps())).toMatchObject({ok:true});
 expect(isPrimaryEraseHeld('A')).toBe(false);
});
test('local reset cannot erase the only retained primary dataset while an erase download hold is active',async()=>{
 const {isPrimaryEraseHeld}=await import('../modules/services/CloudOperationRecovery.js');
 expect(await eraseCloudData({},eraseDeps())).toMatchObject({ok:true});
 expect(isPrimaryEraseHeld('A')).toBe(true);
 const wipe=jest.fn();
 expect(await wipeLocalDataset({locks,verifyClients:proof,verifyPrimaryEmpty:async()=>true,wipe})).toMatchObject({ok:false});
 expect(wipe).not.toHaveBeenCalled();
});
