const revision='fictional-wipe-revision';
function freshPageWithBackup(backup,work){
 localStorage.clear();sessionStorage.clear();
 localStorage.setItem('asistencia_local_wipe_revision_v1',revision);
 localStorage.setItem('asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture-nonce',tab:'fixture-previous-tab',at:1,localWipeRevision:revision}));
 if(backup)sessionStorage.setItem('attendance-backup',JSON.stringify(backup));
 try {
  jest.isolateModules(()=>{
   const {state}=require('../modules/core/AppState.js');
   const {restoreAutoBackup,createAutoBackup}=require('../modules/services/PersistenceService.js');
   const {isLocalWipeGenerationStale}=require('../modules/services/CrossTabDatasetGuard.js');
   state.employees=[];expect(isLocalWipeGenerationStale()).toBe(false);
   work({state,restoreAutoBackup,createAutoBackup});
  });
 } finally {localStorage.clear();sessionStorage.clear();}
}
const data={employees:[{id:'fictional-person',name:'Example',number:7,active:true}],positions:[],leaders:[],attendance:{},settings:{}};
test('fresh page after reset does not restore prior unversioned or mismatched session backup',()=>{
 for(const tag of [undefined,'previous-wipe'])freshPageWithBackup({localWipeRevision:tag,data},({state,restoreAutoBackup})=>{
  expect(restoreAutoBackup()).toBe(false);expect(state.employees).toHaveLength(0);
  expect(sessionStorage.getItem('attendance-backup')).toBeNull();
 });
});
test('current revision auto-backup remains compatible and is stamped on create',()=>{
 freshPageWithBackup({localWipeRevision:revision,data},({state,restoreAutoBackup,createAutoBackup})=>{
  expect(restoreAutoBackup()).toBe(true);expect(state.employees).toHaveLength(1);
  createAutoBackup();expect(JSON.parse(sessionStorage.getItem('attendance-backup')).localWipeRevision).toBe(revision);
 });
});

test('a fresh page rejects unversioned local fallback after explicit reset, and accepts its own stamped data',()=>{
 freshPageWithBackup(null,()=>{
  const {StorageService}=require('actual/services/StorageService.js');
  const storage=new StorageService();
  localStorage.setItem('asistencia-data',JSON.stringify({employees:[{id:'old-A'}]}));
  expect(storage.load()).toBeNull();
  const successor={employees:[{id:'fresh-B'}]};
  expect(storage.save(successor)).toBe(true);
  expect(JSON.parse(localStorage.getItem('asistencia-data:wipe:'+encodeURIComponent(revision))).__saLocalWipeRevision).toBe(revision);
  expect(JSON.parse(localStorage.getItem('asistencia-data')).employees[0].id).toBe('old-A');
  expect(storage.load()).toEqual(successor);
  expect(successor).not.toHaveProperty('__saLocalWipeRevision');
 });
});

test('late writes to previously scoped fallback and merge registry do not change successor physical keys',()=>{
 localStorage.clear();sessionStorage.clear();
 const oldRevision='fixture-old-revision',newRevision='fixture-new-revision';
 const setGeneration=revision=>{localStorage.setItem('asistencia_local_wipe_revision_v1',revision);localStorage.setItem('asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture',tab:'other',at:1,localWipeRevision:revision}));};
 setGeneration(oldRevision);
 try{jest.isolateModules(()=>{
  const {StorageService}=require('actual/services/StorageService.js');
  const {localStorageKeyForRevision}=require('../modules/services/CrossTabDatasetGuard.js');
  const storage=new StorageService(),oldKey=localStorageKeyForRevision('asistencia-data'),newKey=localStorageKeyForRevision('asistencia-data',newRevision);
  const successor=JSON.stringify({employees:[{id:'fresh-B'}],__saLocalWipeRevision:newRevision});
  const real=Storage.prototype.setItem;
  const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
   if(key===oldKey){setGeneration(newRevision);real.call(this,newKey,successor);}
   return real.call(this,key,value);
  });
  try{expect(storage.save({employees:[{id:'old-A'}]})).toBe(false);}finally{spy.mockRestore();}
  expect(localStorage.getItem(newKey)).toBe(successor);
 });
 jest.isolateModules(()=>{
  const {StorageService}=require('actual/services/StorageService.js');expect(new StorageService().load()).toEqual({employees:[{id:'fresh-B'}]});
 });}finally{localStorage.clear();sessionStorage.clear();}
});
test('fresh current page can explicitly wipe a subsequent same-owner generation',async()=>{
  localStorage.clear();sessionStorage.clear();
  localStorage.setItem('asistencia_local_wipe_revision_v1',revision);
  localStorage.setItem('asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture-previous',tab:'fixture-other',at:1,localWipeRevision:revision}));
  let services;
  jest.isolateModules(()=>{
    services={...require('../modules/services/LocalWipeService.js'),...require('../modules/services/LocalDataOwner.js'),...require('../modules/services/CrossTabDatasetGuard.js'),...require('actual/services/StorageService.js')};
  });
  try{
    services.claimLocalOwnership('fictional-B');
    expect(services.canBeginExplicitLocalWipe()).toBe(true);
    expect(new services.StorageService().save({employees:[{id:'new-B'}]})).toBe(true);
    const key=services.localStorageKeyForRevision('asistencia-data');
    const controller={};
    const result=await services.wipeLocalDataset({
      locks:{request:async (_name,_opts,callback)=>callback({name:'fake-lock'})},
      verifyClients:async()=>({ok:true,controller}), verifyPrimaryEmpty:async()=>true,
      wipe:async()=>{
        expect(services.ownsActiveLocalWipe()).toBe(true);
        expect(services.clearLocalStorageRevision('asistencia-data',{explicitLocalWipe:true})).toBe(true);
        services.clearLocalOwnership();
        return {ok:true,errors:[]};
      }
    });
    expect(result.ok).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
    expect(services.getLocalOwnerUid()).toBeNull();
    expect(services.canBeginExplicitLocalWipe()).toBe(false); // this page now outdated
  } finally{localStorage.clear();sessionStorage.clear();}
});
