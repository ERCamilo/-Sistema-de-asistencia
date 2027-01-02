import { beginDataOperation,endDataOperation,captureAtomicDownloadAdmission,syncFirebaseMirrorDebounced,
    saveApplicationData,saveToIndexedDB,flushPendingSave,enqueueEmployeeTombstone,clearPendingCloudDeletes,clearPendingCloudPositionDeletes,clearPendingCloudLeaderDeletes
} from '../modules/services/PersistenceService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { state } from '../modules/core/AppState.js';
import { claimLocalOwnership,clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { bindAuthOwner,resumeForOwner } from '../modules/services/OutboxOwner.js';
let previous;
const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
beforeEach(()=>{
    previous={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB,settings:state.settings};
    state.isDataLoaded=true;state.useIndexedDB=true;state.settings={schemaVersion:4};
    localStorage.clear();syncFirebaseMirrorDebounced.discard();
    clearPendingCloudDeletes();clearPendingCloudPositionDeletes();clearPendingCloudLeaderDeletes();
    globalThis._isApplyingRemoteData=false;
    indexedDBService.saveState.mockResolvedValue(true);
    jest.spyOn(MainSyncStore,'enqueueMirror').mockResolvedValue(undefined);
    jest.spyOn(MainSyncStore,'flush').mockResolvedValue(undefined);
});
afterEach(async()=>{
    flushPendingSave();await tick();
    syncFirebaseMirrorDebounced.discard();endDataOperation();
    Object.assign(state,previous);localStorage.clear();jest.restoreAllMocks();
});
test('quiet local state yields a live admission check',()=>{
    const valid=captureAtomicDownloadAdmission();
    expect(typeof valid).toBe('function');
    expect(valid()).toBe(true);
});
test('a debounced save remains pending; the admission does not consume it',async()=>{
    const valid=captureAtomicDownloadAdmission();
    expect(valid()).toBe(true);
    saveApplicationData({localOnly:true,skipValidation:true});
    expect(captureAtomicDownloadAdmission()).toBeNull();
    expect(valid()).toBe(false);
    flushPendingSave();await tick();
    expect(indexedDBService.saveState).toHaveBeenCalled();
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
    expect(valid()).toBe(false);
});
test('a trailing mirror remains available and prevents replacement',async()=>{
    await syncFirebaseMirrorDebounced({revision:1});
    await syncFirebaseMirrorDebounced({revision:2});
    expect(captureAtomicDownloadAdmission()).toBeNull();
    expect(MainSyncStore.enqueueMirror).toHaveBeenCalledTimes(1);
    beginDataOperation({preservePending:true});endDataOperation();
    await syncFirebaseMirrorDebounced.flush();
    expect(MainSyncStore.enqueueMirror).toHaveBeenCalledTimes(2);
    expect(MainSyncStore.enqueueMirror).toHaveBeenLastCalledWith({revision:2});
});
test('an emitted but not yet durable mirror also prevents replacement',async()=>{
    let release;
    MainSyncStore.enqueueMirror.mockImplementationOnce(()=>new Promise(resolve=>release=resolve));
    const sent=syncFirebaseMirrorDebounced({revision:1});
    expect(captureAtomicDownloadAdmission()).toBeNull();
    release();await sent;
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
});
test('an old pending deletion marker is preserved, not purged or interpreted',()=>{
    localStorage.setItem('asistencia_pending_cloud_deletes','fictional-pending');
    expect(captureAtomicDownloadAdmission()).toBeNull();
    expect(localStorage.getItem('asistencia_pending_cloud_deletes')).toBe('fictional-pending');
});
test('a direct local write in flight prevents replacement and invalidates earlier admission',async()=>{
    const valid=captureAtomicDownloadAdmission();
    let release;indexedDBService.saveState.mockImplementationOnce(()=>new Promise(resolve=>release=resolve));
    const saved=saveToIndexedDB({skipValidation:true});
    expect(valid()).toBe(false);
    expect(captureAtomicDownloadAdmission()).toBeNull();
    release(true);await saved;
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
    expect(valid()).toBe(false);
});
test('an active batched attendance flush prevents replacement',()=>{
    const previousSaver=window._attendanceBatchedSaver;
    try {
        window._attendanceBatchedSaver={isActive:true,pendingCount:1};
        expect(captureAtomicDownloadAdmission()).toBeNull();
    }finally{window._attendanceBatchedSaver=previousSaver;}
});

test('an employee tombstone requested but not yet written invalidates local admission',async()=>{
    const prior=captureAtomicDownloadAdmission();let release;
    jest.spyOn(MainSyncStore,'enqueueDelete').mockImplementationOnce(()=>new Promise(resolve=>release=resolve));
    enqueueEmployeeTombstone('fictional-employee',1234);
    expect(captureAtomicDownloadAdmission()).toBeNull();expect(prior()).toBe(false);
    release();await tick();
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
});
test('a direct main queue enqueue is tracked before its durable write finishes',async()=>{
    const prior=captureAtomicDownloadAdmission();let release;
    jest.spyOn(indexedDBService,'coalesceMainQueue').mockImplementationOnce(()=>new Promise(resolve=>release=resolve));
    const write=MainSyncStore.enqueueDaily('2025-01-01',{'fictional-employee-2025-01-01':{hoursWorked:4}});
    expect(captureAtomicDownloadAdmission()).toBeNull();expect(prior()).toBe(false);
    release(true);await write;
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
});

test.each([
    ['mirror',()=>MainSyncStore.enqueueMirror({settings:{schemaVersion:4}})],
    ['entities',()=>MainSyncStore.enqueueEntities([],[],[],4)],
    ['settings',()=>MainSyncStore.enqueueSettings({schemaVersion:4})],
    ['closure',()=>MainSyncStore.enqueuePayrollClosure({id:'fictional-closure'})],
    ['delete',()=>MainSyncStore.enqueueDelete('employee','fictional',4)]
])('direct %s enqueue is observed before it becomes durable',async (_name,invoke)=>{
    if(_name==='mirror')MainSyncStore.enqueueMirror.mockRestore();
    const prior=captureAtomicDownloadAdmission();let release;
    indexedDBService.coalesceMainQueue.mockImplementationOnce(()=>new Promise(resolve=>release=resolve));
    const write=invoke();
    try {
        expect(typeof release).toBe('function');
        expect(captureAtomicDownloadAdmission()).toBeNull();expect(prior()).toBe(false);
    } finally { release?.(true);await write; }
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
});

test.each([
    ['loan ledger',()=>MainSyncStore.enqueueLoanLedger({id:'fictional-employee',loans:[]})],
    ['repair patch',()=>MainSyncStore.enqueueDailyRepairPatch('2025-01-01',{},null)]
])('direct non-coalesced %s enqueue is tracked until durable completion',async (_name,invoke)=>{
    claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
    try{
        const prior=captureAtomicDownloadAdmission();let release;
        indexedDBService.update.mockImplementationOnce(()=>new Promise(resolve=>release=resolve));
        const write=invoke();
        try{
            expect(typeof release).toBe('function');
            expect(captureAtomicDownloadAdmission()).toBeNull();expect(prior()).toBe(false);
        }finally{release?.(true);await write;}
        expect(typeof captureAtomicDownloadAdmission()).toBe('function');
    }finally{clearLocalOwnership();bindAuthOwner(undefined);}
});
