// Reuse the #381 egress acceptance cases with #454's owner/fence/checkpoint
// contracts. Actual repositories, merge functions, service and IDB outbox;
// simulated Firestore transport, no network.
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { auth, getDocs, runTransaction, onSnapshot } from '../modules/data/firebase.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { PositionRepository } from '../modules/services/PositionRepository.js';
import { LeaderRepository } from '../modules/services/LeaderRepository.js';
import { mergeIncomingEmployees } from '../modules/services/EmployeesIncomingMerge.js';
import { createCatalogIncomingMerge } from '../modules/services/CatalogIncomingMerge.js';
import FirebaseService, { _testResetAuthGeneration } from 'actual/services/FirebaseService.js';
if (!globalThis.structuredClone) globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const A='egress-a',B='egress-b',O='mainSyncOutbox';
const live=id=>({id,name:'Synthetic '+id,updatedAt:100});
const snapshot=records=>({metadata:{fromCache:false,hasPendingWrites:false},forEach:visit=>records.forEach(data=>visit({metadata:{hasPendingWrites:false},data:()=>data}))});
let db,seq=0,writes,remote;
const methods=['getAll','get','update','delete','clear','atomicMutate','replacePendingOutbox','enqueueRestoreBatch','consumeRestoreReceipt','recordRestoreDecision','commitEntityOutbox','clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease','enqueueEntityOutbox'];
function bind(){for(const m of methods)if(indexedDBService[m]?.mockImplementation)indexedDBService[m].mockImplementation((...args)=>db[m](...args));}
function guards(){return {hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,
    captureEntityContext:()=>FirebaseService.captureEntitySyncContext(),isEntityContextCurrent:c=>FirebaseService.isEntitySyncContextCurrent(c),
    saveEntities:(...args)=>FirebaseService.saveEntities(...args),onCloudResult:jest.fn()};}
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:A};claimLocalOwnership(A);_testResetAuthGeneration();FirebaseService.resetEntityUploadTrackers();
    db=new IndexedDBService('egress381-'+(++seq));await db.init();bind();
    writes=[];remote=null;
    getDocs.mockReset().mockResolvedValue(snapshot([]));
    runTransaction.mockReset().mockImplementation(async(_db,fn)=>fn({get:async()=>({exists:()=>remote!==null,data:()=>remote}),set:(_ref,data)=>writes.push(data)}));
});
afterEach(()=>{db.db?.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});
test.each([
    ['employees',mergeIncomingEmployees,0,EmployeeRepository],
    ['positions',createCatalogIncomingMerge(),1,PositionRepository],
    ['leaders',createCatalogIncomingMerge(),2,LeaderRepository]
])('retained %s never automatically recreates a previously observed absent document; independent new ID succeeds',async(field,merge,slot,repo)=>{
    getDocs.mockResolvedValueOnce(snapshot([live('retained')]));
    const retained=merge(merge([],await repo.loadAll()),[]);
    expect(retained.map(e=>e.id)).toEqual(['retained']);
    const lists=[[],[],[]];lists[slot]=[...retained,live('new-local')];
    await MainSyncStore.enqueueEntities(...lists,3,A);
    const g=guards();await MainSyncStore.flush(g);
    expect(writes.map(e=>e.id)).toEqual(['new-local']);
    const rows=await db.getAll(O);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ownerUid:A,status:'dead',[field]:[live('retained')]});
    expect(g.onCloudResult).toHaveBeenCalledWith(false,expect.objectContaining({code:'failed-precondition',failedCount:1}),expect.objectContaining({kind:'entities'}));
});
test('queued before observation is revalidated at drain; confirmed present entity remains editable',async()=>{
    await MainSyncStore.enqueueEntities([],[live('old')],[],3,A);
    getDocs.mockResolvedValueOnce(snapshot([live('old')]));
    await PositionRepository.loadAll();
    await MainSyncStore.flush(guards());
    expect(writes).toEqual([]);
    expect(await db.getAll(O)).toMatchObject([{status:'dead',positions:[live('old')]}]);
    remote=live('old');
    await PositionRepository.saveOne({...live('old'),name:'New',updatedAt:200},{mergeRemote:true});
    expect(writes).toEqual([expect.objectContaining({id:'old',name:'New',updatedAt:200})]);
});
test('same ID in another account or family is not a reason to block new records',async()=>{
    getDocs.mockResolvedValueOnce(snapshot([live('same')]));
    await PositionRepository.loadAll();
    await LeaderRepository.saveOne(live('same'),{mergeRemote:true});
    auth.currentUser={uid:B};claimLocalOwnership(B);
    await PositionRepository.saveOne(live('same'),{mergeRemote:true});
    expect(writes.map(x=>x.id)).toEqual(['same','same']);
});
test('confirmed tombstone, even filtered on load, is evidence against recreating a missing document',async()=>{
    getDocs.mockResolvedValueOnce(snapshot([{...live('deleted'),deletedAt:200,updatedAt:200}]));
    expect(await EmployeeRepository.loadAll()).toEqual([]);
    await expect(EmployeeRepository.saveOne(live('deleted'),{mergeRemote:true})).rejects.toMatchObject({code:'failed-precondition'});
    expect(writes).toHaveLength(0);
});
test('cached local pending record is not proof of a previous confirmed cloud document',async()=>{
    getDocs.mockResolvedValueOnce({metadata:{fromCache:true,hasPendingWrites:true},forEach:visit=>visit({metadata:{hasPendingWrites:true},data:()=>live('pending')})});
    await EmployeeRepository.loadAll();
    await EmployeeRepository.saveOne(live('pending'),{mergeRemote:true});
    expect(writes.map(x=>x.id)).toEqual(['pending']);
});
test('a newly confirmed granular write becomes observed before the listener arrives',async()=>{
    await PositionRepository.saveOne(live('new'),{mergeRemote:true});
    writes=[];
    await expect(PositionRepository.saveOne(live('new'),{mergeRemote:true})).rejects.toMatchObject({code:'failed-precondition'});
    expect(writes).toEqual([]);
});
test('confirmed evidence survives fresh registry module, and unavailable storage does not authorize recreation',async()=>{
    const {observeCloudEntities,assertObservedEntityCanWrite}=require('../modules/services/ObservedEntityRegistry.js');
    observeCloudEntities('leader',[live('known')],A);
    jest.isolateModules(()=>{
        const {assertObservedEntityCanWrite:check}=require('../modules/services/ObservedEntityRegistry.js');
        expect(()=>check('leader','known',false,A)).toThrow();
        expect(()=>check('leader','known',true,A)).not.toThrow();
        expect(()=>check('leader','known',false,B)).not.toThrow();
    });
    const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw Error('quota');});
    try {
        observeCloudEntities('employee',[live('quota')],'quota-owner');
        expect(()=>assertObservedEntityCanWrite('employee','quota',false,'quota-owner')).toThrow();
        expect(()=>assertObservedEntityCanWrite('employee','quota',true,'quota-owner')).not.toThrow();
    } finally {spy.mockRestore();}
});
test('obsolete listener after A-B-A does not contribute evidence or deliver the old snapshot',()=>{
    const cb=jest.fn();PositionRepository.subscribe(cb);
    const callback=onSnapshot.mock.calls.at(-1)[1];
    auth.currentUser={uid:B};auth.currentUser={uid:A};
    callback(snapshot([live('obsolete')]));
    expect(cb).not.toHaveBeenCalled();
    const {assertObservedEntityCanWrite}=require('../modules/services/ObservedEntityRegistry.js');
    expect(()=>assertObservedEntityCanWrite('position','obsolete',false,A)).not.toThrow();
});
test('explicit full wipe clears registry and invalidates its already-captured listener',async()=>{
    const {observeCloudEntities,assertObservedEntityCanWrite}=require('../modules/services/ObservedEntityRegistry.js');
    const {wipeAllLocalTraces}=require('../modules/services/LocalWipeService.js');
    observeCloudEntities('leader',[live('old')],A);
    const cb=jest.fn();LeaderRepository.subscribe(cb);
    const callback=onSnapshot.mock.calls.at(-1)[1];
    const result=await wipeAllLocalTraces({beginWipe:()=>{},purgePendingCloudWrites:async()=>true,
        clearMainStorage:()=>true,clearIndexedDB:async()=>true,clearVoiceStorage:async()=>true,
        clearFirestoreTracking:async()=>true,clearOwnership:()=>{}});
    expect(result.ok).toBe(true);
    callback(snapshot([live('old')]));
    expect(cb).not.toHaveBeenCalled();
    expect(()=>assertObservedEntityCanWrite('leader','old',false,A)).not.toThrow();
});
test.each([
    ['employees',EmployeeRepository],
    ['positions',PositionRepository],
    ['leaders',LeaderRepository]
])('mixed server snapshot of %s records preserves confirmed provenance without treating pending local IDs as confirmed',async(_kind,repo)=>{
    // Query metadata includes a pending write elsewhere in the collection.
    // The independent server-confirmed document still has valid provenance.
    const mixed={
        metadata:{fromCache:false,hasPendingWrites:true},
        forEach:visit=>{
            visit({id:'confirmed',metadata:{fromCache:false,hasPendingWrites:false},data:()=>live('confirmed')});
            visit({id:'pending',metadata:{fromCache:false,hasPendingWrites:true},data:()=>live('pending')});
        }
    };
    getDocs.mockResolvedValueOnce(mixed);
    expect((await repo.loadAll()).map(x=>x.id)).toEqual(['confirmed','pending']);
    await expect(repo.saveOne(live('confirmed'),{mergeRemote:true})).rejects.toMatchObject({code:'failed-precondition',reviewReason:'observed-missing'});
    await repo.saveOne(live('pending'),{mergeRemote:true});
    expect(writes.map(x=>x.id)).toEqual(['pending']);
});
