import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {wipeAllLocalTraces,wipeLocalDataset as actualWipeLocalDataset,wipeMainLocalTraces,captureExplicitLocalWipeContext} from '../modules/services/LocalWipeService.js';
import {claimLocalOwnership,getLocalOwnerUid,checkLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {rememberEmployeeMerge,mergedTargetOf,withoutMergedAway,EMPLOYEE_MERGE_REGISTRY_KEY} from '../modules/features/employees/EmployeeMergeRegistry.js';
import {StorageService} from 'actual/services/StorageService.js';
import {purgeAllPendingCloudWrites,enqueueCloudEmployeeDelete,clearPendingCloudDeletes} from '../modules/services/PersistenceService.js';
import {replaceLocalWithCloud,replaceCloudWithLocal,eraseCloudData} from '../modules/services/DataOps.js';
import {readDatasetReplacement,isFencedLocalWipe,isFencedReplacement,announceDatasetReplaced,isLocalWipeGenerationStale} from '../modules/services/CrossTabDatasetGuard.js';
import {bindAuthOwner,resumeForOwner,canDrainOwner} from 'actual/services/OutboxOwner.js';
if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
let db,n=0;
const wipeLocalDataset=options=>actualWipeLocalDataset({verifyClients:async()=>({ok:true,controller:'synthetic'}),verifyPrimaryEmpty:()=>db.isEmptyAfterLocalWipe(),...options});
const ownerA='fictional-owner-A',ownerB='fictional-owner-B',source='fixture-source',target='fixture-target';
const setup=async()=>{
    db=new IndexedDBService('merge-wipe-571-'+(++n));await db.init();
    claimLocalOwnership(ownerA);
    await db.update('employees',{id:target,name:'Original A',loans:[{id:'a-only',principal:123}]});
    rememberEmployeeMerge(source,target,100);
    await db.update('mainSyncOutbox',{kind:'daily',status:'pending',dateKey:'2026-12-01'});
};
const deps=overrides=>({beginWipe:()=>{},purgePendingCloudWrites:async()=>true,clearMainStorage:()=>true,
    clearIndexedDB:()=>db.clearAll({explicitLocalWipe:true}),clearVoiceStorage:async()=>true,clearFirestoreTracking:async()=>true,...overrides});
beforeEach(()=>localStorage.clear());afterEach(()=>{db?.db?.close();jest.restoreAllMocks();localStorage.clear();});
test('D6: after verified complete wipe, a new owner reusing the source ID is not hidden by former owner marker',async()=>{
    await setup();expect(mergedTargetOf(source)).toBe(target);
    const result=await wipeAllLocalTraces(deps());expect(result.ok).toBe(true);
    expect(await db.getAll('employees')).toEqual([]);expect(await db.getAll('mainSyncOutbox')).toEqual([]);
    expect(getLocalOwnerUid()).toBeNull();expect(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY)).toBeNull();
    claimLocalOwnership(ownerB);
    const fresh={id:source,name:'Original B',loans:[{id:'b-only',principal:77}]};await db.update('employees',fresh);
    expect(withoutMergedAway(await db.getAll('employees'))).toEqual([fresh]);
});
test('partial wipe must not remove marker or release owner even when storage reports false',async()=>{
    await setup();const result=await wipeAllLocalTraces(deps({clearIndexedDB:async()=>false}));
    expect(result.ok).toBe(false);expect(getLocalOwnerUid()).toBe(ownerA);
    expect(mergedTargetOf(source)).toBe(target);expect(await db.getAll('employees')).toHaveLength(1);
    expect(checkLocalOwnership(ownerB,{localHasData:true})).toBe('mismatch');
});
test('atomic clearAll must not certify clear request before commit or remove a different store on abort',async()=>{
    await setup();const real=IDBObjectStore.prototype.clear;let sawSuccess=false;
    const spy=jest.spyOn(IDBObjectStore.prototype,'clear').mockImplementation(function(...args){
        const req=real.apply(this,args);
        if(this.name==='employees')req.addEventListener('success',()=>{sawSuccess=true;this.transaction.abort();});
        return req;
    });
    let result;try{result=await wipeAllLocalTraces(deps());}finally{spy.mockRestore();}
    expect(sawSuccess).toBe(true);expect(result.ok).toBe(false);
    expect(getLocalOwnerUid()).toBe(ownerA);expect(mergedTargetOf(source)).toBe(target);
    expect(await db.getAll('employees')).toHaveLength(1);expect(await db.getAll('mainSyncOutbox')).toHaveLength(1);
});
test('if earlier step is uncertain even after IDB clear, do not release prior owner or marker',async()=>{
    await setup();const result=await wipeAllLocalTraces(deps({purgePendingCloudWrites:async()=>false}));
    expect(result.ok).toBe(false);expect(mergedTargetOf(source)).toBe(target);expect(getLocalOwnerUid()).toBe(ownerA);
});

const nativeLock=()=>({request:jest.fn(async (_name,_opts,cb)=>cb({name:'fixture-lock'}))});
test('failed registry cleanup does not authorize a new owner',async()=>{
    await setup();const result=await wipeAllLocalTraces(deps({clearMergeRegistry:()=>false}));
    expect(result.ok).toBe(false);expect(getLocalOwnerUid()).toBe(ownerA);expect(mergedTargetOf(source)).toBe(target);
    // Even an empty set of visible employees is not proof the old dataset is clean.
    expect(checkLocalOwnership(ownerB,{localHasData:false})).toBe('mismatch');
});
test('a failed initial guard does not start destructive cleanup',async()=>{
    await setup();const clear=jest.fn();const result=await wipeAllLocalTraces(deps({beginWipe:()=>false,clearIndexedDB:clear}));
    expect(result.ok).toBe(false);expect(clear).not.toHaveBeenCalled();expect(getLocalOwnerUid()).toBe(ownerA);
});
test('explicit wipe requires the same native restore lock, before any changes',async()=>{
    const wipe=jest.fn();expect((await wipeLocalDataset({locks:{},wipe})).ok).toBe(false);
    const locks={request:jest.fn(async (_name,_opts,cb)=>cb(null))};
    expect((await wipeLocalDataset({locks,wipe})).ok).toBe(false);
    expect(locks.request).toHaveBeenCalledWith('sa-restore-main-dataset-v1',{mode:'exclusive',ifAvailable:true},expect.any(Function));
    expect(wipe).not.toHaveBeenCalled();expect(readDatasetReplacement()).toBe(null);
});
test('an interrupted reset stays fenced across reload; only successful explicit retry releases it',async()=>{
    await setup();const locks=nativeLock(),uid=()=>ownerA;
    bindAuthOwner(uid);expect(resumeForOwner(ownerA)).toBe(true);expect(canDrainOwner()).toBe(true);
    const result=await wipeLocalDataset({locks,wipe:async()=>{
        expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);expect(canDrainOwner()).toBe(false);
        return wipeAllLocalTraces(deps({clearIndexedDB:async()=>false}));
    }});
    expect(result.ok).toBe(false);expect(isFencedReplacement(readDatasetReplacement())).toBe(true);
    expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);
    expect(getLocalOwnerUid()).toBe(ownerA);expect(mergedTargetOf(source)).toBe(target);
    // Rebinding simulates a new app session reading the durable marker.
    bindAuthOwner(uid);expect(resumeForOwner(ownerA)).toBe(false);expect(canDrainOwner()).toBe(false);
    expect(announceDatasetReplaced('replace-in-progress')).toBe(false);
    expect((await wipeLocalDataset({locks,wipe:()=>wipeAllLocalTraces(deps())})).ok).toBe(true);
    expect(isFencedReplacement(readDatasetReplacement())).toBe(false);expect(getLocalOwnerUid()).toBeNull();
    expect(mergedTargetOf(source)).toBeNull();
});
test('changed or lost fence cannot be presented as completed reset',async()=>{
    await setup();const locks=nativeLock();
    const result=await wipeLocalDataset({locks,wipe:async()=>{
        // A hypothetical replacement marker change must not be finalized by the wrong operation.
        announceDatasetReplaced('local-wipe-in-progress');
        return {ok:true,errors:[]};
    }});
    expect(result.ok).toBe(false);expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);
});

test('an already-loaded page cannot recreate marker or write a new employee after a successful explicit wipe',async()=>{
    await setup();const locks=nativeLock();
    expect((await wipeLocalDataset({locks,wipe:()=>wipeAllLocalTraces(deps())})).ok).toBe(true);
    expect(isLocalWipeGenerationStale()).toBe(true);
    // A generic later marker must not erase the evidence of the explicit wipe.
    expect(announceDatasetReplaced('initialize')).toBe(true);
    expect(isLocalWipeGenerationStale()).toBe(true);
    expect(rememberEmployeeMerge(source,target,200)).toBe(false);
    expect(claimLocalOwnership(ownerA)).toBe(false);expect(getLocalOwnerUid()).toBeNull();
    await expect(db.batchUpdate('employees',[{id:source,name:'Old row'}])).rejects.toMatchObject({code:'stale-intent'});
    await expect(db.update('mainSyncOutbox',{kind:'daily'})).rejects.toMatchObject({code:'stale-intent'});
    expect(await db.getAll('employees')).toEqual([]);expect(await db.getAll('mainSyncOutbox')).toEqual([]);
    expect(mergedTargetOf(source)).toBeNull();
});

test('a reset reporting success with surviving merge metadata cannot release the fence',async()=>{
    await setup();const result=await wipeLocalDataset({locks:nativeLock(),wipe:async()=>({ok:true,errors:[]})});
    expect(result.ok).toBe(false);expect(result.errors[0].step).toBe('wipe-metadata');
    expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);
});
test('if durable wipe revision cannot be written, no destructive work begins',async()=>{
    await setup();const real=Storage.prototype.setItem;
    const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key==='asistencia_local_wipe_revision_v1')throw Error('synthetic quota');
        return real.call(this,key,value);
    });
    const wipe=jest.fn();let result;
    try{result=await wipeLocalDataset({locks:nativeLock(),wipe});}finally{spy.mockRestore();}
    expect(result.ok).toBe(false);expect(wipe).not.toHaveBeenCalled();expect(await db.getAll('employees')).toHaveLength(1);
    expect(getLocalOwnerUid()).toBe(ownerA);expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);
});
test('a delayed reset from obsolete tab must not clear successor dataset',async()=>{
    await setup();const locks=nativeLock();
    expect((await wipeLocalDataset({locks,wipe:()=>wipeAllLocalTraces(deps())})).ok).toBe(true);
    expect(isLocalWipeGenerationStale()).toBe(true);
    // Synthetic counterpart of successful new page claiming owner B and writing data.
    localStorage.setItem('asistencia_local_owner_uid',ownerB);
    await new Promise((resolve,reject)=>{const tx=db.db.transaction('employees','readwrite');tx.objectStore('employees').put({id:'fresh-B',name:'Original B'});tx.oncomplete=resolve;tx.onabort=reject;});
    const second=await wipeLocalDataset({locks,wipe:()=>wipeAllLocalTraces(deps())});
    expect(second.ok).toBe(false);
    expect(getLocalOwnerUid()).toBe(ownerB);
    expect((await db.getAll('employees')).map(x=>x.id)).toEqual(['fresh-B']);
});

test('a confirmation is tied to owner and revision before its dialog was accepted',async()=>{
    await setup();const context=captureExplicitLocalWipeContext();claimLocalOwnership(ownerB);
    const wipe=jest.fn();expect((await wipeLocalDataset({locks:nativeLock(),context,wipe})).ok).toBe(false);
    expect(wipe).not.toHaveBeenCalled();expect(await db.getAll('employees')).toHaveLength(1);
});
test('an obsolete session cannot purge local fallback or start cloud-data replacement',async()=>{
    await setup();const locks=nativeLock();expect((await wipeLocalDataset({locks,wipe:()=>wipeAllLocalTraces(deps())})).ok).toBe(true);
    const fallback=JSON.stringify({employees:[{id:'fresh',name:'Fictional B'}]});
    const pending=JSON.stringify({ownerUid:ownerB,employees:['fresh'],positions:[],leaders:[]});
    localStorage.setItem('asistencia-data',fallback);localStorage.setItem('asistencia_pending_cloud_deletes',pending);
    const storage=new StorageService();expect(storage.save({employees:[]})).toBe(false);expect(storage.clear()).toBe(false);
    expect(await purgeAllPendingCloudWrites()).toBe(false);enqueueCloudEmployeeDelete('old');
    expect(localStorage.getItem('asistencia-data')).toBe(fallback);expect(localStorage.getItem('asistencia_pending_cloud_deletes')).toBe(pending);
    const touched=jest.fn();
    expect((await wipeMainLocalTraces({beginWipe:touched,purgePendingCloudWrites:touched,clearMainStorage:touched})).ok).toBe(false);
    expect((await replaceLocalWithCloud({fetchFullState:touched})).ok).toBe(false);
    expect((await replaceCloudWithLocal({createSafetySnapshot:touched})).ok).toBe(false);
    expect((await eraseCloudData({}, {purgePending:touched})).ok).toBe(false);
    expect(touched).not.toHaveBeenCalled();
});
test('storage denial during module initialization does not crash the dataset guard',()=>{
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
    try{
        Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('synthetic storage denial');}});
        jest.isolateModules(()=>{
            const module=jest.requireActual('actual/services/CrossTabDatasetGuard.js');
            expect(()=>module.isLocalWipeGenerationStale()).not.toThrow();
            expect(module.canBeginExplicitLocalWipe()).toBe(false);
        });
    } finally {Object.defineProperty(globalThis,'localStorage',descriptor);}
});
test('a successor fallback remains intact when the old save is serializing while reset completes',()=>{
    const storage=new StorageService();
    const successor=JSON.stringify({employees:[{id:'fictional-B'}]});
    const old={toJSON(){
        // Model another tab finishing a reset and storing the next dataset
        // at the serialization boundary, before StorageService writes.
        localStorage.setItem('asistencia_local_wipe_revision_v1','fixture-new-revision');
        localStorage.setItem('asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture-nonce',tab:'fixture-other-tab',at:1,localWipeRevision:'fixture-new-revision'}));
        localStorage.setItem('asistencia-data',successor);
        return {employees:[{id:'fictional-A'}]};
    }};
    expect(storage.save(old)).toBe(false);
    expect(localStorage.getItem('asistencia-data')).toBe(successor);
});

test('opening a transaction across a wipe revision change aborts before data writes',async()=>{
    await setup();const actual=db.db.transaction.bind(db.db);const spy=jest.spyOn(db.db,'transaction').mockImplementation((stores,mode)=>{
        const tx=actual(stores,mode);
        if(mode==='readwrite'){
            localStorage.setItem('asistencia_local_wipe_revision_v1','another-revision');
            localStorage.setItem('asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture',tab:'other',at:1,localWipeRevision:'another-revision'}));
        }
        return tx;
    });
    try{await expect(db.update('employees',{id:'late-old-record'})).rejects.toMatchObject({code:'stale-intent'});}
    finally{spy.mockRestore();}
    expect((await db.getAll('employees')).map(e=>e.id)).toEqual([target]);
});

test('successor scoped fallback survives old write admitted immediately before setItem',()=>{
    const storage=new StorageService(),rev='fixture-new-revision',successorKey='asistencia-data:wipe:'+encodeURIComponent(rev);
    const successor=JSON.stringify({employees:[{id:'fictional-B'}],__saLocalWipeRevision:rev});
    const nativeSet=Storage.prototype.setItem;
    const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key==='asistencia-data'){
            nativeSet.call(this,'asistencia_local_wipe_revision_v1',rev);
            nativeSet.call(this,'asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture',tab:'other',at:1,localWipeRevision:rev}));
            nativeSet.call(this,successorKey,successor);
        }
        return nativeSet.call(this,key,value);
    });
    try{expect(storage.save({employees:[{id:'fictional-A'}]})).toBe(false);}finally{spy.mockRestore();}
    expect(localStorage.getItem(successorKey)).toBe(successor);
});
test('late admitted registry mutation cannot replace the new revision registry',()=>{
    const rev='fixture-new',nextKey=EMPLOYEE_MERGE_REGISTRY_KEY+':wipe:'+encodeURIComponent(rev),successor=JSON.stringify({B:{into:'destination-B',at:20}});
    const nativeSet=Storage.prototype.setItem;
    const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===EMPLOYEE_MERGE_REGISTRY_KEY){
            nativeSet.call(this,'asistencia_local_wipe_revision_v1',rev);
            nativeSet.call(this,'asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture',tab:'other',at:1,localWipeRevision:rev}));
            nativeSet.call(this,nextKey,successor);
        }
        return nativeSet.call(this,key,value);
    });
    try{rememberEmployeeMerge(source,target,10);}finally{spy.mockRestore();}
    expect(localStorage.getItem(nextKey)).toBe(successor);
    jest.isolateModules(()=>{
        const reg=require('../modules/features/employees/EmployeeMergeRegistry.js');
        expect(reg.mergedTargetOf(source)).toBeNull();expect(reg.mergedTargetOf('B')).toBe('destination-B');
    });
});
test('explicit wipe removes old fallback, backup, merge and legacy-delete physical families',async()=>{
    await setup();const previous='fixture-prior';
    for(const base of ['asistencia-data','asistencia-data-backup','asistencia_pending_cloud_deletes',EMPLOYEE_MERGE_REGISTRY_KEY])localStorage.setItem(base+':wipe:'+previous,'fixture');
    expect((await wipeLocalDataset({locks:nativeLock(),wipe:()=>wipeAllLocalTraces(deps({clearMainStorage:()=>new StorageService().clear({explicitLocalWipe:true}),purgePendingCloudWrites:()=>purgeAllPendingCloudWrites({explicitLocalWipe:true})}))})).ok).toBe(true);
    for(const base of ['asistencia-data','asistencia-data-backup','asistencia_pending_cloud_deletes',EMPLOYEE_MERGE_REGISTRY_KEY])expect(localStorage.getItem(base+':wipe:'+previous)).toBeNull();
});

test('legacy or multiple tabs cannot start the explicit wipe, even holding the native lock',async()=>{
    await setup();const wipe=jest.fn();
    for(const reason of ['other-clients','worker-version','worker-unavailable']){
        const result=await wipeLocalDataset({locks:nativeLock(),wipe,verifyClients:async()=>({ok:false,reason})});
        expect(result).toMatchObject({ok:false,errors:[{step:'wipe-client',error:reason}]});
    }
    expect(wipe).not.toHaveBeenCalled();expect(await db.getAll('employees')).toHaveLength(1);expect(getLocalOwnerUid()).toBe(ownerA);
});
test('a new page appearing before final verification leaves the explicit wipe fenced',async()=>{
    await setup();let calls=0;
    const result=await wipeLocalDataset({locks:nativeLock(),wipe:()=>wipeAllLocalTraces(deps()),verifyClients:async()=>++calls===1?{ok:true,controller:'synthetic'}:{ok:false,reason:'other-clients'}});
    expect(result).toMatchObject({ok:false,errors:[{step:'wipe-client-postflight',error:'other-clients'}]});expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);
});
test('a surviving primary row after the clear cannot be reported as a successful reset',async()=>{
    await setup();const result=await wipeLocalDataset({locks:nativeLock(),wipe:()=>wipeAllLocalTraces(deps()),verifyPrimaryEmpty:async()=>false});
    expect(result).toMatchObject({ok:false,errors:[{step:'wipe-data-postflight',error:'not-empty'}]});expect(isFencedLocalWipe(readDatasetReplacement())).toBe(true);
});

test('an old admitted legacy delete write cannot overwrite the new scoped queue',()=>{
    clearPendingCloudDeletes();claimLocalOwnership(ownerA);bindAuthOwner(()=>ownerA);resumeForOwner(ownerA);
    const rev='queue-next-revision',base='asistencia_pending_cloud_deletes',nextKey=base+':wipe:'+encodeURIComponent(rev);
    const successor=JSON.stringify({ownerUid:ownerB,employees:['new-B'],positions:[],leaders:[]});
    const nativeSet=Storage.prototype.setItem;
    const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===base){
            nativeSet.call(this,'asistencia_local_wipe_revision_v1',rev);
            nativeSet.call(this,'asistencia_dataset_replaced_v1',JSON.stringify({reason:'local-wipe-complete',nonce:'fixture',tab:'other',at:1,localWipeRevision:rev}));
            nativeSet.call(this,nextKey,successor);
        }
        return nativeSet.call(this,key,value);
    });
    try{enqueueCloudEmployeeDelete('old-A');}finally{spy.mockRestore();}
    expect(localStorage.getItem(nextKey)).toBe(successor);
    expect(JSON.parse(localStorage.getItem(base)).employees).toContain('old-A');
    clearPendingCloudDeletes();
});
