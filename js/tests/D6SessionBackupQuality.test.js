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

const downloadRevision='fixture-current-download';
const downloadKey='asistencia_cloud_download_revision_v1';
const markerKey='asistencia_dataset_replaced_v1';
function freshCloudPageWithBackup(backup,work,{dedicated=downloadRevision,markerRevision=downloadRevision}={}){
 localStorage.clear();sessionStorage.clear();
 localStorage.setItem('asistencia_local_wipe_revision_v1',revision);
 if(dedicated!==null)localStorage.setItem(downloadKey,dedicated);
 const marker={reason:'full-replace',nonce:'fixture-download-nonce',tab:'fixture-other-tab',at:1,localWipeRevision:revision};
 if(markerRevision!==null)marker.cloudDownloadRevision=markerRevision;
 localStorage.setItem(markerKey,JSON.stringify(marker));
 if(backup)sessionStorage.setItem('attendance-backup',JSON.stringify(backup));
 try{
  jest.isolateModules(()=>{
   const {state}=require('../modules/core/AppState.js');
   const {restoreAutoBackup,createAutoBackup}=require('../modules/services/PersistenceService.js');
   const {isCloudDownloadStale}=require('../modules/services/CrossTabDatasetGuard.js');
   state.employees=[];expect(isCloudDownloadStale()).toBe(false); // fresh page, not the stale page guard
   work({state,restoreAutoBackup,createAutoBackup});
  });
 }finally{localStorage.clear();sessionStorage.clear();}
}

test.each([undefined,'fixture-previous-download'])('fresh page after cloud replacement refuses previous session emergency backup (%s)',tag=>{
 freshCloudPageWithBackup({localWipeRevision:revision,cloudDownloadRevision:tag,data},({state,restoreAutoBackup})=>{
  expect(restoreAutoBackup()).toBe(false);
  expect(state.employees).toHaveLength(0);
  expect(sessionStorage.getItem('attendance-backup')).not.toBeNull(); // preserved, never adopted automatically
 });
});
test('a same-generation session backup is accepted and the full backup stamps both revisions',()=>{
 freshCloudPageWithBackup({localWipeRevision:revision,cloudDownloadRevision:downloadRevision,data},({state,restoreAutoBackup,createAutoBackup})=>{
  expect(restoreAutoBackup()).toBe(true);expect(state.employees).toHaveLength(1);
  createAutoBackup();
  expect(JSON.parse(sessionStorage.getItem('attendance-backup'))).toMatchObject({localWipeRevision:revision,cloudDownloadRevision:downloadRevision});
 });
});
test('the quota fallback emergency backup also stamps both revisions',()=>{
 freshCloudPageWithBackup(null,({state,createAutoBackup})=>{
  state.employees=data.employees;
  const native=Storage.prototype.setItem;let throws=true;
  const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
   if(key==='attendance-backup'&&throws){throws=false;throw new DOMException('fixture quota','QuotaExceededError');}
   return native.call(this,key,value);
  });
  try{createAutoBackup();}finally{spy.mockRestore();}
  expect(JSON.parse(sessionStorage.getItem('attendance-backup'))).toMatchObject({reduced:true,localWipeRevision:revision,cloudDownloadRevision:downloadRevision});
 });
});
test.each([
 {dedicated:downloadRevision,markerRevision:'different-marker'},
 {dedicated:null,markerRevision:downloadRevision},
 {dedicated:downloadRevision,markerRevision:null}
])('an inconsistent separate generation and marker never authorize an emergency backup',options=>{
 freshCloudPageWithBackup({localWipeRevision:revision,cloudDownloadRevision:downloadRevision,data},({state,restoreAutoBackup,createAutoBackup})=>{
  const original=sessionStorage.getItem('attendance-backup');
  expect(restoreAutoBackup()).toBe(false);expect(state.employees).toHaveLength(0);
  expect(createAutoBackup()).toBe(false);
  expect(sessionStorage.getItem('attendance-backup')).toBe(original);
 },options);
});
test('legacy emergency copy remains usable before any cloud replacement',()=>{
 freshCloudPageWithBackup({localWipeRevision:revision,data},({state,restoreAutoBackup,createAutoBackup})=>{
  expect(restoreAutoBackup()).toBe(true);expect(state.employees).toHaveLength(1);
  createAutoBackup();expect(JSON.parse(sessionStorage.getItem('attendance-backup')).cloudDownloadRevision).toBeNull();
 },{dedicated:null,markerRevision:null});
});

function rotateDownload(nativeSet=Storage.prototype.setItem){
 const marker=JSON.parse(localStorage.getItem(markerKey));
 marker.cloudDownloadRevision='fixture-newer-download';marker.nonce='fixture-newer-nonce';
 nativeSet.call(localStorage,downloadKey,marker.cloudDownloadRevision);
 nativeSet.call(localStorage,markerKey,JSON.stringify(marker));
}
test('if the cloud generation changes during session read, no old employees appear',()=>{
 freshCloudPageWithBackup({localWipeRevision:revision,cloudDownloadRevision:downloadRevision,data},({state,restoreAutoBackup})=>{
  const nativeGet=Storage.prototype.getItem,nativeSet=Storage.prototype.setItem;
  const spy=jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key){
   const value=nativeGet.call(this,key);
   if(this===sessionStorage&&key==='attendance-backup')rotateDownload(nativeSet);
   return value;
  });
  try{expect(restoreAutoBackup()).toBe(false);}finally{spy.mockRestore();}
  expect(state.employees).toHaveLength(0);
 });
});
test('a generation change while writing the full backup cannot create a reduced copy in the new context',()=>{
 freshCloudPageWithBackup({localWipeRevision:revision,cloudDownloadRevision:downloadRevision,data},({state,createAutoBackup})=>{
  state.employees=data.employees;
  const previous=sessionStorage.getItem('attendance-backup');
  const native=Storage.prototype.setItem;
  const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
   if(this===sessionStorage&&key==='attendance-backup'){rotateDownload(native);throw new DOMException('fixture quota','QuotaExceededError');}
   return native.call(this,key,value);
  });
  try{expect(createAutoBackup()).toBe(false);}finally{spy.mockRestore();}
  expect(sessionStorage.getItem('attendance-backup')).toBe(previous);
 });
});
test('a generation change triggered by application of a restored roster leaves the prior in-memory roster intact',()=>{
 freshCloudPageWithBackup({localWipeRevision:revision,cloudDownloadRevision:downloadRevision,data},({state,restoreAutoBackup})=>{
  let roster=state.employees,changed=false;
  const native=Storage.prototype.setItem;
  Object.defineProperty(state,'employees',{configurable:true,enumerable:true,get(){return roster;},set(value){
   roster=value;
   if(!changed&&value.length){changed=true;rotateDownload(native);}
  }});
  expect(restoreAutoBackup()).toBe(false);
  expect(changed).toBe(true);expect(state.employees).toHaveLength(0);
 });
});
