import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { replaceLocalWithCloudAtomic } from '../modules/services/DataOps.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { bindAuthOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { isCloudDownloadFenced, readDatasetReplacement, DATASET_REPLACED_LS_KEY } from '../modules/services/CrossTabDatasetGuard.js';
import { PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from '../modules/services/PrimaryCloudLocalCommit.js';
import { state,stateManager } from '../modules/core/AppState.js';

if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.crypto.subtle)Object.defineProperty(globalThis.crypto,'subtle',{value:webcrypto.subtle,configurable:true});
const old={key:'old-2025-09-01',employeeId:'old',date:'2025-09-01',hoursWorked:8};
const fresh={key:'new-2025-09-01',employeeId:'new',date:'2025-09-01',hoursWorked:5};
let db,saved;
beforeEach(async()=>{
    saved={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB,employees:state.employees,attendance:state.attendance,settings:state.settings};
    localStorage.clear();claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
    stateManager.silentSetState({isDataLoaded:true,useIndexedDB:true,employees:[{id:'old'}],attendance:{[old.key]:old},settings:{schemaVersion:0}});
    db=new IndexedDBService('primary-cloud-atomic-route-'+Math.random());await db.init();
    await db.update('employees',{id:'old',name:'Anterior'});
    await db.update('attendance',old);await db.update('settings',{key:'app',businessName:'Anterior'});
    await db.update('settings',{key:'other-setting',value:123});
    await db.update('pettyCashMovements',{id:'cash',amount:12});
});
afterEach(()=>{jest.restoreAllMocks();db.db.close();stateManager.silentSetState(saved);clearLocalOwnership();bindAuthOwner(undefined);localStorage.clear();});
function deps(){
    return {localDB:db.db,fetchFullState:jest.fn(async()=>({settings:{schemaVersion:0,businessName:'Nuevo'},employees:[{id:'new',name:'Nuevo'}]})),
        loadSettings:async()=>null,loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],
        fetchAllAttendance:async()=>({[fresh.key]:fresh}),makeLocalCommitId:()=> 'fixture-atomic-route',
        purgeBeforeWipe:jest.fn(),wipeLocal:jest.fn(),persistState:jest.fn(),reload:jest.fn(),endWipe:jest.fn()};
}
test('actual atomic candidate route commits primary dataset, verifies receipt and only then reloads',async()=>{
    const d=deps();
    expect(await replaceLocalWithCloudAtomic(d)).toEqual({ok:true,committed:true});
    expect(d.reload).toHaveBeenCalledTimes(1);
    expect(d.purgeBeforeWipe).not.toHaveBeenCalled();expect(d.wipeLocal).not.toHaveBeenCalled();expect(d.persistState).not.toHaveBeenCalled();
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
    expect(await db.get('settings','other-setting')).toEqual({key:'other-setting',value:123});
    expect(await db.get('pettyCashMovements','cash')).toEqual(expect.objectContaining({amount:12}));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({localCommitId:'fixture-atomic-route',ownerUid:'A'});
    expect(isCloudDownloadFenced()).toBe(false);
});
test('pending durable queue blocks route before source read, with prior attendance and row preserved',async()=>{
    await db.update('mainSyncOutbox',{kind:'daily',status:'pending',payload:{keep:true}});
    const before=await db.getAll('mainSyncOutbox'),d=deps(),marker=readDatasetReplacement();
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-local-pending'});
    expect(d.fetchFullState).not.toHaveBeenCalled();expect(d.reload).not.toHaveBeenCalled();
    expect(await db.getAll('mainSyncOutbox')).toEqual(before);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
    expect(readDatasetReplacement()).toBe(marker);
});
test('a later durable edit while the source is read is preserved and preparation cancelled',async()=>{
    const d=deps();
    d.fetchAllAttendance=async()=>{
        await db.update('attendance',{...old,hoursWorked:9});
        return {[fresh.key]:fresh};
    };
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:false,reason:'primary-baseline-changed'});
    expect(await db.get('attendance',old.key)).toEqual(expect.objectContaining({hoursWorked:9}));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
    expect(isCloudDownloadFenced()).toBe(false);expect(d.reload).not.toHaveBeenCalled();
});
test('a failure during the write restores the whole old dataset and cancels uncommitted preparation',async()=>{
    const d=deps(),native=IDBObjectStore.prototype.add;
    jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(value,...rest){
        if(this.name==='attendance'&&value?.employeeId==='new')throw Error('fictional storage failure');
        return native.call(this,value,...rest);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:false});
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
    expect(await db.get('employees','old')).toEqual(expect.objectContaining({id:'old'}));
    expect(await db.get('settings','app')).toEqual({key:'app',businessName:'Anterior'});
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
    expect(isCloudDownloadFenced()).toBe(false);expect(d.reload).not.toHaveBeenCalled();
});
test('a legacy local pending marker blocks before reading or discarding anything',async()=>{
    const d=deps();localStorage.setItem('asistencia_pending_cloud_deletes','fictional-legacy-record');
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-local-pending'});
    expect(d.fetchFullState).not.toHaveBeenCalled();expect(d.reload).not.toHaveBeenCalled();
    expect(localStorage.getItem('asistencia_pending_cloud_deletes')).toBe('fictional-legacy-record');
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
});
test('financial evidence not represented by the existing model requires review before preparation',async()=>{
    const d=deps(),before=readDatasetReplacement();
    d.fetchFullState=async()=>({settings:{schemaVersion:0},employees:[{id:'new',name:'Nuevo',loanAgreements:[{id:'fictional-agreement'}]}]});
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-financial-review-required'});
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
    expect(d.reload).not.toHaveBeenCalled();
});

test.each(['cloud-download-in-progress','full-replace'])(
    'committed receipt can finish after interrupted %s publication without fetching or purging again',async reason=>{
        const d=deps(),native=Storage.prototype.setItem;
        const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason===reason)throw Error('fictional storage interruption');
            return native.call(this,key,value);
        });
        expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
        expect(d.reload).not.toHaveBeenCalled();expect(isCloudDownloadFenced()).toBe(true);
        expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
        expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({localCommitId:'fixture-atomic-route'});
        interrupted.mockRestore();
        const retry=deps();
        expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
        expect(retry.fetchFullState).not.toHaveBeenCalled();expect(retry.wipeLocal).not.toHaveBeenCalled();
        expect(retry.purgeBeforeWipe).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
        expect(isCloudDownloadFenced()).toBe(false);
    }
);
test('a changed record after interrupted finalization cannot be blessed by a retry',async()=>{
    const d=deps(),native=Storage.prototype.setItem;
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='cloud-download-in-progress')throw Error('fictional interruption');
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true});
    interrupted.mockRestore();
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['attendance'],'readwrite');
        tx.objectStore('attendance').put({...fresh,hoursWorked:7});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    const retry=deps(),before=readDatasetReplacement();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(retry.fetchFullState).not.toHaveBeenCalled();expect(retry.reload).not.toHaveBeenCalled();
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.get('attendance',fresh.key)).toEqual(expect.objectContaining({hoursWorked:7}));
});
test('a revision publication interruption never certifies the previous generation on retry',async()=>{
    const d=deps(),native=Storage.prototype.setItem,revisionKey='asistencia_cloud_download_revision_v1';
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===revisionKey){
            native.call(this,revisionKey,'fictional-previous-revision');
            throw Error('fictional revision write failure');
        }
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true});
    interrupted.mockRestore();
    expect(JSON.parse(readDatasetReplacement()).reason).toBe('cloud-download-in-progress');
    expect(localStorage.getItem(revisionKey)).toBe('fictional-previous-revision');
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
    const final=JSON.parse(readDatasetReplacement());
    expect(final.reason).toBe('full-replace');
    expect(final.cloudDownloadRevision).not.toBe('fictional-previous-revision');
    expect(localStorage.getItem(revisionKey)).toBe(final.cloudDownloadRevision);
    expect(retry.fetchFullState).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
});
test('an invalid final marker cannot masquerade as a completed publication',async()=>{
    const d=deps(),native=Storage.prototype.setItem;
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='full-replace'){
            // The simulated storage layer reports success but fails to retain
            // the marker. The primary receipt stays durable.
            native.call(this,key,'');
            return;
        }
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
    expect(d.reload).not.toHaveBeenCalled();
    expect(isCloudDownloadFenced()).toBe(true);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
    interrupted.mockRestore();
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
    expect(retry.fetchFullState).not.toHaveBeenCalled();
    expect(retry.reload).toHaveBeenCalledTimes(1);
});
