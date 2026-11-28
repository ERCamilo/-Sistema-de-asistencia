// Regression: retaining locally is not permission to re-upload.
import { auth, getDoc, getDocs, onSnapshot, setDoc, runTransaction } from '../modules/data/firebase.js';
import { mergeIncomingEmployees } from '../modules/services/EmployeesIncomingMerge.js';
import { createCatalogIncomingMerge } from '../modules/services/CatalogIncomingMerge.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { PositionRepository } from '../modules/services/PositionRepository.js';
import { LeaderRepository } from '../modules/services/LeaderRepository.js';
import indexedDBService from '../modules/services/IndexedDBService.js';

const live = id => ({ id, name: 'Synthetic ' + id, updatedAt: 100 });
let queued, writes;
beforeEach(() => {
    localStorage.clear();
    auth.currentUser = { uid: 'synthetic-egress-owner' };
    FirebaseService.resetEntityUploadTrackers();
    queued = [];
    writes = [];
    indexedDBService.getAll.mockReset().mockImplementation(async () => queued.slice());
    indexedDBService.update.mockReset().mockImplementation(async (store, record) => {
        if (store === 'mainSyncOutbox') {
            const key = record.key ?? Math.max(0,...queued.map(e=>e.key))+1;
            queued = [...queued.filter(e=>e.key!==key), {...record,key}];
        }
        return 1;
    });
    indexedDBService.delete.mockReset().mockImplementation(async (store,key) => {
        if (store === 'mainSyncOutbox') queued = queued.filter(entry => entry.key !== key);
    });
    getDocs.mockReset().mockResolvedValue({forEach: () => {}});
    onSnapshot.mockClear();
    getDoc.mockReset().mockResolvedValue({ exists: () => false, data: () => null });
    setDoc.mockReset().mockImplementation(async (_ref, data) => { writes.push(data); });
    runTransaction.mockImplementation(async (_db, callback) => callback({
        get: async () => ({ exists: () => false, data: () => null }),
        set: (_ref,data) => writes.push(data)
    }));
});
afterEach(() => { auth.currentUser = null; });

const guards = () => ({
    hasSession: () => true, isApplyingRemote: () => false, isPaused: () => false,
    cloudWatermark: () => 0,
    saveEntities: (...args) => FirebaseService.saveEntities(...args),
    saveMirror: jest.fn().mockResolvedValue(undefined),
    onCloudResult: jest.fn()
});
test.each([
    ['employee', mergeIncomingEmployees, 0, EmployeeRepository],
    ['position', createCatalogIncomingMerge(), 1, PositionRepository],
    ['leader', createCatalogIncomingMerge(), 2, LeaderRepository]
])('381: %s previously downloaded and now absent stays local but must not be republished', async (_kind, merge, slot, repository) => {
    // This device downloaded the original; it never uploaded that ID.
    const original = live('retained');
    getDocs.mockResolvedValueOnce({forEach: visit => visit({data: () => original})});
    const known = merge([], await repository.loadAll());
    const retained = merge(known, []);
    expect(retained.map(e=>e.id)).toEqual(['retained']);
    const lists = [[],[],[]];
    lists[slot] = [...retained, live('new-local')];
    await MainSyncStore.enqueueEntities(...lists,3);
    const g = guards();
    await MainSyncStore.flush(g);
    // Partial success must be reported as a blocked entry, not full success.
    expect(g.onCloudResult).toHaveBeenCalledWith(false,expect.objectContaining({code:'failed-precondition',blockedCount:1}),expect.objectContaining({kind:'entities'}));
    expect(queued).toHaveLength(1);
    expect(queued[0].status).toBe('dead');
    expect(queued[0][['employees','positions','leaders'][slot]].some(record=>record.id==='retained')).toBe(true);
    expect(writes.some(record=>record.id==='new-local')).toBe(true);
    expect(writes.some(record=>record.id==='retained')).toBe(false);
});

test('durable provenance survives a fresh registry module and does not cross accounts or kinds', () => {
    const { observeCloudEntities } = require('../modules/services/ObservedEntityRegistry.js');
    observeCloudEntities('position',[live('same-id')]);
    jest.isolateModules(() => {
        const { assertObservedEntityCanWrite } = require('../modules/services/ObservedEntityRegistry.js');
        expect(() => assertObservedEntityCanWrite('position','same-id',false,'synthetic-egress-owner')).toThrow();
        expect(() => assertObservedEntityCanWrite('position','same-id',true,'synthetic-egress-owner')).not.toThrow();
        expect(() => assertObservedEntityCanWrite('leader','same-id',false,'synthetic-egress-owner')).not.toThrow();
        expect(() => assertObservedEntityCanWrite('position','same-id',false,'other-owner')).not.toThrow();
    });
});

test('an outbox entry queued before the observation is checked again at flush', async () => {
    await MainSyncStore.enqueueEntities([], [live('old-queued')], [], 3);
    getDocs.mockResolvedValueOnce({forEach: visit => visit({data: () => live('old-queued')})});
    await PositionRepository.loadAll();
    const g = guards(); await MainSyncStore.flush(g);
    expect(writes).toHaveLength(0);
    expect(g.onCloudResult).toHaveBeenCalledWith(false,expect.objectContaining({blockedCount:1}),expect.any(Object));
    expect(queued[0].status).toBe('dead');
});

test('a previously observed record may be updated when its server document exists; stale catalog fields do not win', async () => {
    getDocs.mockResolvedValueOnce({forEach: visit => visit({data: () => live('present')})});
    await PositionRepository.loadAll();
    runTransaction.mockImplementation(async (_db, callback) => callback({
        get: async () => ({ exists: () => true, data: () => ({id:'present',name:'Remote newer',updatedAt:300}) }),
        set: (_ref,data) => writes.push(data)
    }));
    await FirebaseService.saveEntities([], [live('present')], [], 3);
    expect(writes).toEqual([expect.objectContaining({id:'present', name:'Remote newer',updatedAt:300})]);
});

test('a failed transaction does not report full success or discard pending work', async () => {
    runTransaction.mockRejectedValueOnce(Object.assign(new Error('offline'),{code:'unavailable'}));
    await MainSyncStore.enqueueEntities([], [live('offline')], [], 3);
    const g = guards(); await MainSyncStore.flush(g);
    expect(writes).toHaveLength(0);
    expect(g.onCloudResult).toHaveBeenCalledWith(false,expect.objectContaining({code:'unavailable'}),expect.any(Object));
    expect(queued[0].status).toBe('pending');
});

test('a storage failure does not authorize recreating an unverified ID', () => {
    const { observeCloudEntities,assertObservedEntityCanWrite } = require('../modules/services/ObservedEntityRegistry.js');
    const spy = jest.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw Error('quota');});
    try {
        observeCloudEntities('employee',[live('quota')],'quota-user');
        expect(() => assertObservedEntityCanWrite('employee','quota',false,'quota-user')).toThrow();
        expect(() => assertObservedEntityCanWrite('employee','quota',true,'quota-user')).not.toThrow();
    } finally { spy.mockRestore(); }
});

test('a successful new granular write becomes observed even before a listener arrives', async () => {
    await FirebaseService.saveEntities([], [live('newly-uploaded')], [], 3);
    FirebaseService.resetEntityUploadTrackers();
    writes = [];
    await expect(FirebaseService.saveEntities([], [live('newly-uploaded')], [], 3))
        .rejects.toMatchObject({code:'failed-precondition',blockedCount:1});
    expect(writes).toHaveLength(0);
});

test('legacy inline lists do not acquire granular provenance merely by merging', () => {
    const { assertObservedEntityCanWrite } = require('../modules/services/ObservedEntityRegistry.js');
    mergeIncomingEmployees([], [live('legacy')]);
    createCatalogIncomingMerge()([], [live('legacy')]);
    expect(() => assertObservedEntityCanWrite('employee','legacy',false)).not.toThrow();
    expect(() => assertObservedEntityCanWrite('position','legacy',false)).not.toThrow();
});

test('a late subscription from a different account is ignored and cannot taint the new account', () => {
    const { assertObservedEntityCanWrite } = require('../modules/services/ObservedEntityRegistry.js');
    const callback = jest.fn(), stop = PositionRepository.subscribe(callback);
    const listener = onSnapshot.mock.calls.at(-1)[1];
    auth.currentUser = {uid:'other-owner'};
    listener({forEach: visit => visit({data: () => live('late')})});
    expect(callback).not.toHaveBeenCalled();
    expect(() => assertObservedEntityCanWrite('position','late',false,'other-owner')).not.toThrow();
    stop();
});

test('filtered-out employee tombstones still record the observed cloud identity', async () => {
    const { assertObservedEntityCanWrite } = require('../modules/services/ObservedEntityRegistry.js');
    getDocs.mockResolvedValueOnce({forEach: visit => visit({data: () => ({...live('deleted'),deletedAt:200})})});
    expect(await EmployeeRepository.loadAll()).toEqual([]);
    expect(() => assertObservedEntityCanWrite('employee','deleted',false)).toThrow();
});
