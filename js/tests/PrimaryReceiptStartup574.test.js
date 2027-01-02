import 'fake-indexeddb/auto';
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { claimLocalOwnership, clearLocalOwnership, getLocalOwnerUid, getLocalOwnerRevision } from '../modules/services/LocalDataOwner.js';
import { announceDatasetReplaced, readDatasetReplacement, isCloudDownloadFenced, confirmedCloudDownloadRevision, isCloudDownloadStale, getPrimaryCommitStartupHold, setPrimaryCommitStartupHold, DATASET_REPLACED_LS_KEY } from '../modules/services/CrossTabDatasetGuard.js';
import { captureLocalCloudDownload, commitLocalCloudDownload, sealLocalCloudCommit, isSealedCloudCommitReceipt,
    PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from '../modules/services/PrimaryCloudLocalCommit.js';
import { inspectPrimaryCommitStartup,classifyPrimaryCommitStartup } from '../modules/services/PrimaryReceiptStartup.js';
import { finalizeAtomicCloudDownload,loadApplicationData } from '../modules/services/PersistenceService.js';
import { replaceLocalWithCloud } from '../modules/services/DataOps.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { state,stateManager } from '../modules/core/AppState.js';

if(!globalThis.structuredClone)globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.crypto.subtle)Object.defineProperty(globalThis.crypto,'subtle',{value:webcrypto.subtle,configurable:true});
let db,identity,downloadContext;
const owns=()=>getLocalOwnerUid()===identity.ownerUid&&getLocalOwnerRevision()===identity.revision;
const prepared={employees:[{id:'fictional-worker'}],positions:[],leaders:[],attendance:{},settings:{businessName:'Fictional'}};
function publish(reason,previous=readDatasetReplacement()){
    let token;expect(announceDatasetReplaced(reason,{expectedReplacementToken:previous,downloadContext,onPublished:v=>token=v})).toBe(true);
    return token;
}
beforeEach(async()=>{
    setPrimaryCommitStartupHold(null);localStorage.clear();claimLocalOwnership('A');
    identity={ownerUid:getLocalOwnerUid(),revision:getLocalOwnerRevision()};
    downloadContext={uid:'A',owner:'A',revision:identity.revision,localCommitId:'fictional-commit'};
    db=new IndexedDBService('primary-receipt-startup-'+Math.random());await db.init();
});
afterEach(()=>{setPrimaryCommitStartupHold(null);jest.restoreAllMocks();db.db.close();clearLocalOwnership();localStorage.clear();});
async function commitAndRotate(){
    const plan=await captureLocalCloudDownload({db:db.db,identity,isCurrent:owns});
    let token=publish('cloud-download-preparing');
    const result=await commitLocalCloudDownload({plan,prepared,entityScope:{enabled:false},cloudDownloadToken:token,isCurrent:owns});
    expect(result).toMatchObject({ok:true,committed:true});
    token=publish('cloud-download-in-progress',token);
    return {result,token};
}
test('durable receipt is sealed to exact successfully published generation before final marker',async()=>{
    const {result,token}=await commitAndRotate(),rev=confirmedCloudDownloadRevision(token);
    expect(finalizeAtomicCloudDownload(token,owns,result.receipt)).toBe(false);
    expect(isCloudDownloadFenced()).toBe(true);
    const sealed=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(sealed).toMatchObject({ok:true,sealed:true,receipt:{status:'ready-to-publish',sealedRevision:rev,sealedToken:token,localCommitId:'fictional-commit'}});
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toEqual(sealed.receipt);
    expect(isSealedCloudCommitReceipt({...sealed.receipt},token)).toBe(false);
    expect(isSealedCloudCommitReceipt(sealed.receipt,token)).toBe(true);
    expect(finalizeAtomicCloudDownload(token,owns,sealed.receipt)).toBe(true);
    const ready=JSON.parse(readDatasetReplacement());
    expect(ready).toMatchObject({reason:'full-replace',cloudDownloadRevision:rev,atomicCommitId:'fictional-commit'});
    expect(isCloudDownloadFenced()).toBe(false);
});
test('a pending durable queue row appearing before seal preserves receipt and fence',async()=>{
    const {token}=await commitAndRotate();
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['mainSyncOutbox'],'readwrite');
        tx.objectStore('mainSyncOutbox').add({kind:'daily',status:'pending',payload:{fictional:true}});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    expect(await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns})).toMatchObject({ok:false,sealed:false});
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({status:'local-committed'});
    expect(readDatasetReplacement()).toBe(token);
});

const readReceipt=()=>db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
const inspect=()=>inspectPrimaryCommitStartup({readReceipt});
test('verified absence leaves ordinary startup unchanged; unreadable receipt holds instead of starting sync',async()=>{
    expect(await inspect()).toMatchObject({blocked:false,state:'none'});
    expect(getPrimaryCommitStartupHold()).toBeNull();
    expect(await inspectPrimaryCommitStartup({readReceipt:async()=>{throw Error('fictional storage error');}}))
        .toMatchObject({blocked:true,reason:'primary-receipt-unavailable'});
    expect(isCloudDownloadStale()).toBe(true);
    expect(await inspect()).toMatchObject({blocked:false,state:'none'});
    expect(getPrimaryCommitStartupHold()).toBeNull();
});
test('sealed and correctly published generation is accepted on startup; missing final marker restores exact fence',async()=>{
    const {token}=await commitAndRotate();
    const seal=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(seal.ok).toBe(true);
    expect(finalizeAtomicCloudDownload(token,owns,seal.receipt)).toBe(true);
    expect(await inspect()).toMatchObject({blocked:false,state:'ready'});
    localStorage.removeItem(DATASET_REPLACED_LS_KEY);
    expect(await inspect()).toMatchObject({blocked:true,reason:'primary-receipt-pending',fenceRestored:true});
    expect(getPrimaryCommitStartupHold()).toMatchObject({reason:'primary-receipt-pending'});
    expect(readDatasetReplacement()).toBe(token);
    expect(isCloudDownloadStale()).toBe(true);
});
test('an unrelated valid marker is never overwritten by startup recovery',async()=>{
    const {token}=await commitAndRotate();
    const seal=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(finalizeAtomicCloudDownload(token,owns,seal.receipt)).toBe(true);
    const competing=JSON.stringify({...JSON.parse(readDatasetReplacement()),atomicCommitId:'different-operation',nonce:'different-nonce'});
    localStorage.setItem(DATASET_REPLACED_LS_KEY,competing);
    expect(await inspect()).toMatchObject({blocked:true,reason:'primary-receipt-pending',fenceRestored:false});
    expect(readDatasetReplacement()).toBe(competing);
});
test('undecided committed receipt with missing preparing marker stays protected',async()=>{
    const plan=await captureLocalCloudDownload({db:db.db,identity,isCurrent:owns});
    const token=publish('cloud-download-preparing');
    expect((await commitLocalCloudDownload({plan,prepared,entityScope:{enabled:false},cloudDownloadToken:token,isCurrent:owns})).ok).toBe(true);
    localStorage.removeItem(DATASET_REPLACED_LS_KEY);
    expect(await inspect()).toMatchObject({blocked:true,reason:'primary-receipt-pending',fenceRestored:true});
    expect(readDatasetReplacement()).toBe(token);
});
test('unreadable receipt storage marker cannot authorize normal startup',async()=>{
    const {token}=await commitAndRotate();
    const seal=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(finalizeAtomicCloudDownload(token,owns,seal.receipt)).toBe(true);
    const native=Storage.prototype.getItem;
    const spy=jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key){
        if(key===DATASET_REPLACED_LS_KEY)throw Error('fictional unavailable marker');
        return native.call(this,key);
    });
    try{
        expect(await inspect()).toMatchObject({blocked:true,reason:'primary-marker-unavailable'});
        expect(isCloudDownloadStale()).toBe(true);
    }finally{spy.mockRestore();}
});

test('a pending read holds admission before it can report verified absence',async()=>{
    let release;
    const read=new Promise(resolve=>release=resolve);
    const pending=inspectPrimaryCommitStartup({readReceipt:()=>read});
    expect(isCloudDownloadStale()).toBe(true);
    expect(getPrimaryCommitStartupHold()).toMatchObject({reason:'primary-receipt-checking'});
    release(null);expect(await pending).toEqual({blocked:false,state:'none'});
    expect(getPrimaryCommitStartupHold()).toBeNull();
});
test('invalid receipt and wrong owner are not silently mistaken for normal startup',async()=>{
    expect(await inspectPrimaryCommitStartup({readReceipt:async()=>({key:PRIMARY_CLOUD_COMMIT_RECEIPT_KEY,status:'unknown'})}))
        .toMatchObject({blocked:true,reason:'primary-receipt-invalid'});
    setPrimaryCommitStartupHold(null);
    const {result,token}=await commitAndRotate();
    expect(classifyPrimaryCommitStartup({receipt:result.receipt,marker:token,revision:confirmedCloudDownloadRevision(token),ownerUid:'other',ownerRevision:'other-revision'}))
        .toMatchObject({blocked:true,reason:'primary-receipt-other-owner',fenceRestored:false});
});
test('legacy destructive download cannot bypass the durable startup hold',async()=>{
    await inspectPrimaryCommitStartup({readReceipt:async()=>{throw Error('fictional read failure');}});
    const fetchFullState=jest.fn(),wipeLocal=jest.fn();
    expect(await replaceLocalWithCloud({fetchFullState,wipeLocal})).toMatchObject({ok:false,reason:'primary-local-receipt-recovery-required'});
    expect(fetchFullState).not.toHaveBeenCalled();expect(wipeLocal).not.toHaveBeenCalled();
});
test('actual application hydration holds without reading or presenting primary state if receipt lookup fails',async()=>{
    const saved={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB};
    const load=jest.spyOn(indexedDBService,'loadFullState');load.mockClear();
    jest.spyOn(indexedDBService,'get').mockRejectedValueOnce(Error('fictional receipt read failure'));
    try{
        expect(await loadApplicationData()).toBe(true);
        expect(getPrimaryCommitStartupHold()).toMatchObject({reason:'primary-receipt-unavailable'});
        expect(isCloudDownloadStale()).toBe(true);expect(load).not.toHaveBeenCalled();
    }finally{stateManager.silentSetState(saved);}
});

test('receipt lookup timeout leaves the protective hold in place',async()=>{
    const result=await inspectPrimaryCommitStartup({readReceipt:()=>new Promise(()=>{}),timeoutMs:10});
    expect(result).toMatchObject({blocked:true,reason:'primary-receipt-unavailable'});
    expect(isCloudDownloadStale()).toBe(true);
});
test('a late old inspection cannot clear the newer blocked review',async()=>{
    let release;const oldRead=new Promise(resolve=>release=resolve);
    const old=inspectPrimaryCommitStartup({readReceipt:()=>oldRead});
    expect(await inspectPrimaryCommitStartup({readReceipt:async()=>{throw Error('fictional read failure');}}))
        .toMatchObject({blocked:true,reason:'primary-receipt-unavailable'});
    release(null);
    expect(await old).toMatchObject({blocked:true,reason:'primary-receipt-check-superseded'});
    expect(getPrimaryCommitStartupHold()).toMatchObject({reason:'primary-receipt-unavailable'});
});
test('later ordinary ready markers retain the same completed operation binding',async()=>{
    const {token}=await commitAndRotate();
    const seal=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(finalizeAtomicCloudDownload(token,owns,seal.receipt)).toBe(true);
    const ready=readDatasetReplacement();
    // Reloaded page observes the new generation and can run ordinary
    // same-generation marker operations without losing the receipt binding.
    jest.isolateModules(()=>{
        const guard=require('../modules/services/CrossTabDatasetGuard.js');
        expect(guard.announceDatasetReplaced('project-repair',{expectedReplacementToken:ready})).toBe(true);
    });
    expect(JSON.parse(readDatasetReplacement()).atomicCommitId).toBe('fictional-commit');
    expect(await inspect()).toMatchObject({blocked:false,state:'ready'});
});
test('a later proven no-op cancellation preserves an earlier completed atomic receipt binding',async()=>{
    const {token}=await commitAndRotate();
    const seal=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(finalizeAtomicCloudDownload(token,owns,seal.receipt)).toBe(true);
    const ready=readDatasetReplacement(),priorRevision=confirmedCloudDownloadRevision(ready);
    jest.isolateModules(()=>{
        const guard=require('../modules/services/CrossTabDatasetGuard.js');
        expect(guard.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:ready,
            downloadContext:{uid:'A',owner:'A',revision:identity.revision,localCommitId:'second-fictional-commit'}})).toBe(true);
        expect(guard.announceDatasetReplaced('cloud-download-cancelled',{expectedReplacementToken:guard.readDatasetReplacement()})).toBe(true);
    });
    const cancelled=JSON.parse(readDatasetReplacement());
    expect(cancelled).toMatchObject({reason:'cloud-download-cancelled',cloudDownloadRevision:priorRevision,atomicCommitId:'fictional-commit'});
    expect(await inspect()).toMatchObject({blocked:false,state:'ready'});
});
test('a new generation does not inherit the completed atomic binding of the previous generation',async()=>{
    const {token}=await commitAndRotate();
    const seal=await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:owns});
    expect(finalizeAtomicCloudDownload(token,owns,seal.receipt)).toBe(true);
    const ready=readDatasetReplacement(),nextContext={uid:'A',owner:'A',revision:identity.revision,localCommitId:'second-fictional-commit'};
    jest.isolateModules(()=>{
        const guard=require('../modules/services/CrossTabDatasetGuard.js');
        expect(guard.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:ready,downloadContext:nextContext})).toBe(true);
        expect(guard.announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:guard.readDatasetReplacement(),downloadContext:nextContext})).toBe(true);
        expect(guard.announceDatasetReplaced('full-replace',{expectedReplacementToken:guard.readDatasetReplacement()})).toBe(true);
    });
    const next=JSON.parse(readDatasetReplacement());
    expect(next.atomicCommitId).toBe('second-fictional-commit');
    // Synthetic control has no second receipt, so the first is not sufficient.
    expect(await inspect()).toMatchObject({blocked:true,reason:'primary-receipt-pending'});
});

test.each(['IndexedDBOpenBlockedError','IndexedDBOpenTimeoutError'])('startup preserves the original actionable local storage error %s and protective hold',async name=>{
    const saved={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB};
    const failure=Object.assign(new Error('fictional local storage unavailable'),{name});
    const load=jest.spyOn(indexedDBService,'loadFullState');load.mockClear();
    jest.spyOn(indexedDBService,'get').mockRejectedValueOnce(failure);
    try{
        await expect(loadApplicationData()).rejects.toBe(failure);
        expect(getPrimaryCommitStartupHold()).toMatchObject({reason:'primary-receipt-unavailable'});
        expect(isCloudDownloadStale()).toBe(true);expect(load).not.toHaveBeenCalled();
        expect(state.isDataLoaded).toBe(saved.isDataLoaded);expect(state.useIndexedDB).toBe(saved.useIndexedDB);
    }finally{stateManager.silentSetState(saved);}
});
