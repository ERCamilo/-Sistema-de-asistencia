// Independent acceptance/regression tests for PR #454, base 2feaedb9.
// Fixtures only: actual IndexedDBService over fake-indexeddb, mocked Firebase.
// The proposed contracts for incomplete restore and batch feedback are explicit.
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { createEntityUploadTracker } from '../modules/services/EntityUploadTracker.js';
import { auth, setDoc } from '../modules/data/firebase.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { PositionRepository } from '../modules/services/PositionRepository.js';
import { LeaderRepository } from '../modules/services/LeaderRepository.js';
import { SyncStatus } from '../modules/services/SyncStatus.js';
import FirebaseService, { _testResetAuthGeneration } from 'actual/services/FirebaseService.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const OUTBOX = 'mainSyncOutbox';
const LOCK = 'attendance-app-main-sync-outbox';
const OWNER = 'fixture-A';
const OTHER = 'fixture-B';
const employee = (id, name = id, updatedAt = 1000) => ({ id, name, updatedAt });
const success = items => ({ written: items.length, saved: items, failed: [] });
const error = (code = 'unavailable') => Object.assign(Error('synthetic failure'), { code });
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
const snapshot = employees => ({ employees, positions: [], leaders: [], settings: { schemaVersion: 3, localUpdatedAt: 1000 } });
const clone = value => JSON.parse(JSON.stringify(value));
let db, dbName, sequence = 0;

function bind(service) {
    for (const method of ['getAll','get','update','delete','clear','atomicMutate','commitEntityOutbox',
        'clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease','enqueueEntityOutbox']) {
        indexedDBService[method].mockImplementation((...args) => service[method](...args));
    }
}
function guards() {
    return {
        hasSession: () => !!auth.currentUser,
        isApplyingRemote: () => false,
        isPaused: () => false,
        cloudWatermark: () => 0,
        captureEntityContext: () => FirebaseService.captureEntitySyncContext(),
        isEntityContextCurrent: c => FirebaseService.isEntitySyncContextCurrent(c),
        saveEntities: (...args) => FirebaseService.saveEntities(...args),
        onCloudResult: jest.fn()
    };
}
function switchAccount(uid) {
    auth.currentUser = { uid };
    claimLocalOwnership(uid);
}
function mockCatalogs() {
    return [EmployeeRepository, PositionRepository, LeaderRepository].map(repo =>
        jest.spyOn(repo, 'saveMany').mockImplementation(async items => success(items)));
}
function mockRestore(cloud = []) {
    return {
        load: jest.spyOn(EmployeeRepository, 'loadAll').mockResolvedValue(cloud),
        remove: jest.spyOn(EmployeeRepository, 'deleteOne').mockResolvedValue(undefined),
        upload: jest.spyOn(EmployeeRepository, 'saveMany').mockImplementation(async items => success(items)),
        settings: jest.spyOn(FirebaseService, 'saveSettings').mockResolvedValue(undefined)
    };
}
const trackerOptions = owner => ({
    getOwner: owner, cryptoProvider: () => webcrypto,
    encode: value => new TextEncoder().encode(value)
});

beforeEach(async () => {
    jest.clearAllMocks();
    localStorage.clear();
    switchAccount(OWNER);
    _testResetAuthGeneration();
    FirebaseService.resetEntityUploadTrackers();
    SyncStatus.reset();
    setDoc.mockReset().mockResolvedValue(undefined);
    dbName = 'audit454-' + (++sequence);
    db = new IndexedDBService(dbName);
    await db.init();
    bind(db);
});
afterEach(() => {
    db?.db?.close();
    jest.restoreAllMocks();
    auth.currentUser = null;
    localStorage.clear();
    SyncStatus.reset();
});

describe('Happy paths: no loss, no unnecessary upload', () => {
    test('HP01: confirmed employees, positions and leaders acknowledge a durable queue entry exactly once', async () => {
        const [emp, pos, lead] = mockCatalogs();
        const catalogs = [[employee('e')], [employee('p')], [employee('l')]];
        await MainSyncStore.enqueueEntities(...catalogs, 3, OWNER);
        const g = guards();
        await MainSyncStore.flush(g);
        expect(await db.getAll(OUTBOX)).toEqual([]);
        for (const [i, spy] of [emp,pos,lead].entries()) {
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0][0]).toEqual(catalogs[i]);
        }
        expect(g.onCloudResult).toHaveBeenCalledWith(true, null, expect.objectContaining({ ownerUid: OWNER }));
        await MainSyncStore.flush(g);
        expect(g.onCloudResult).toHaveBeenCalledTimes(1);
    });

    test('HP02: 100 confirmed entities survive reload; equal-time edit uploads only the changed entity', async () => {
        const key = 'audit454-happy-digests';
        const options = trackerOptions(() => OWNER);
        const items = Array.from({length:100}, (_,i) => employee('e'+i, 'synthetic-'+i));
        await createEntityUploadTracker(key, options).markUploadedVerified(items);
        const reload = createEntityUploadTracker(key, options);
        expect(await reload.filterChangedVerified(items)).toEqual([]);
        const changed = { ...items[0], name: 'changed' };
        expect(await reload.filterChangedVerified([changed, ...items.slice(1)])).toEqual([changed]);
        expect(localStorage.getItem(key)).not.toContain('synthetic-');
        expect(await createEntityUploadTracker(key, trackerOptions(() => OTHER)).filterChangedVerified(items)).toEqual(items);
    });

    test('HP03: a fully successful explicit restore commits the selected data and only the intended orphan', async () => {
        const local = [employee('keep'), employee('new')];
        const r = mockRestore([employee('keep'), employee('orphan')]);
        await FirebaseService.replaceCloudFull(snapshot(local));
        expect(r.remove).toHaveBeenCalledTimes(1);
        expect(r.remove).toHaveBeenCalledWith('orphan');
        expect(r.upload.mock.calls[0][0]).toEqual(local);
        expect(setDoc).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ positions: [], leaders: [] }));
        expect(r.settings).toHaveBeenCalledWith(expect.objectContaining({schemaVersion:3}), expect.objectContaining({force:true}));
        expect(SyncStatus.getLastSyncedAt()).not.toBeNull();
    });

    test('HP04: after network recovery and DB reopen, only unconfirmed employees are retried', async () => {
        const list = [employee('e1'), employee('e2')];
        const [emp] = mockCatalogs();
        emp.mockResolvedValueOnce({written:1,saved:[list[0]],failed:[{id:'e2',code:'unavailable'}]});
        await MainSyncStore.enqueueEntities(list, [], [], 3, OWNER);
        const g = guards();
        await MainSyncStore.flush(g);
        expect(await db.getAll(OUTBOX)).toMatchObject([{employees:[list[1]],status:'pending'}]);
        db.db.close(); db = new IndexedDBService(dbName); await db.init(); bind(db);
        FirebaseService.resetEntityUploadTrackers();
        await MainSyncStore.flush(g);
        expect(emp.mock.calls[1][0]).toEqual([list[1]]);
        expect(await db.getAll(OUTBOX)).toEqual([]);
    });
});

describe('Edge cases: account boundaries and incomplete restore', () => {
    test('EB01a H01: changing account during remote enumeration cannot delete or write in the new account', async () => {
        const waiting = deferred(), entered = deferred();
        const r = mockRestore();
        r.load.mockImplementation(() => {entered.resolve();return waiting.promise;});
        const restore = FirebaseService.replaceCloudFull(snapshot([employee('keep')]));
        const outcome = restore.then(() => null, e => e);
        try {
            await entered.promise;
            switchAccount(OTHER);
        } finally {waiting.resolve([employee('orphan')]);}
        const result = await outcome;
        expect(r.remove).not.toHaveBeenCalled();
        expect(r.upload).not.toHaveBeenCalled();
        expect(setDoc).not.toHaveBeenCalled();
        expect(r.settings).not.toHaveBeenCalled();
        expect(result).toBeInstanceOf(Error);
    });

    test('EB01b H01: after parent write already sent, account change must prevent a settings write to another account', async () => {
        const waiting = deferred(), entered = deferred();
        const r = mockRestore();
        setDoc.mockImplementationOnce(() => {entered.resolve();return waiting.promise;});
        const restore = FirebaseService.replaceCloudFull(snapshot([employee('e')]));
        const outcome = restore.then(() => null, e => e);
        try {await entered.promise;switchAccount(OTHER);}
        finally {waiting.resolve();}
        const result = await outcome;
        expect(r.settings).not.toHaveBeenCalled();
        expect(result).toBeInstanceOf(Error);
        expect(SyncStatus.getLastSyncedAt()).toBeNull();
    });

    test('EB02a H02: partial employee restore cannot report full success or advance the parent/settings', async () => {
        const local = [employee('e1'),employee('e2')];
        const r = mockRestore();
        r.upload.mockResolvedValueOnce({written:1,saved:[local[0]],failed:[{id:'e2',code:'unavailable'}]});
        const result = await FirebaseService.replaceCloudFull(snapshot(local)).then(() => null, e => e);
        // Proposed fail-closed contract: partial result is not a successful replace.
        expect(result).toBeInstanceOf(Error);
        expect(setDoc).not.toHaveBeenCalled();
        expect(r.settings).not.toHaveBeenCalled();
        expect(SyncStatus.getLastSyncedAt()).toBeNull();
    });

    test('EB02b H02: failed orphan removal cannot silently finish an explicit full replacement', async () => {
        const r = mockRestore([employee('orphan')]);
        r.remove.mockRejectedValueOnce(error('permission-denied'));
        const result = await FirebaseService.replaceCloudFull(snapshot([employee('keep')])).then(() => null, e => e);
        expect(result).toBeInstanceOf(Error);
        expect(SyncStatus.getLastSyncedAt()).toBeNull();
    });
});

describe('Edge cases: fencing, content and feedback', () => {
    test('EB03 H03: lease takeover immediately after first catalog checkpoint prevents next catalog upload', async () => {
        const [emp,pos,lead] = mockCatalogs();
        await MainSyncStore.enqueueEntities([employee('e')],[employee('p')],[employee('l')],3,OWNER);
        const peer = new IndexedDBService(dbName);await peer.init();
        const commit = db.commitEntityOutbox.bind(db);
        let taken = false;
        indexedDBService.commitEntityOutbox.mockImplementation(async (key,patch,owner,status,lease) => {
            const ok = await commit(key,patch,owner,status,lease);
            if(ok && patch && Array.isArray(patch.employees) && !taken) {
                // Same deterministic takeover mechanism as existing durability suite.
                taken = await peer.acquireLease(LOCK,'audit454-peer',120000,Date.now()+240000);
            }
            return ok;
        });
        try {
            const g = guards();await MainSyncStore.flush(g);
            expect(taken).toBe(true);
            expect(emp).toHaveBeenCalledTimes(1);
            expect(pos).not.toHaveBeenCalled();
            expect(lead).not.toHaveBeenCalled();
            expect((await peer.getAll(OUTBOX))[0]).toMatchObject({employees:[],positions:[employee('p')],leaders:[employee('l')]});
            expect(g.onCloudResult.mock.calls.some(([ok]) => ok)).toBe(false);
        } finally {peer.db.close();}
    });

    test('EB04 H04: mutable input edited during SDK await cannot confirm content never sent', async () => {
        const item = employee('p','before'), waiting = deferred(), entered = deferred();
        const [,pos] = mockCatalogs();
        let sent;
        pos.mockImplementationOnce(async items => {
            sent = clone(items);
            entered.resolve();
            await waiting.promise;
            // Matches repository's current return of the original input references.
            return success(items);
        });
        const first = FirebaseService.saveEntities([], [item], [], 3);
        try {await entered.promise;item.name = 'edited while pending';}
        finally {waiting.resolve();}
        await first;
        expect(sent[0].name).toBe('before');
        await FirebaseService.saveEntities([], [item], [], 3);
        expect(pos).toHaveBeenCalledTimes(2);
        expect(pos.mock.calls[1][0]).toEqual([item]);
    });

    test('EB05 H05: one successful entity must not emit global synced while its batch peer is unresolved and then fails', async () => {
        const actual = jest.requireActual('../modules/services/PositionRepository.js').PositionRepository;
        const waiting = deferred();
        let finished = false;
        const falseGreen = [];
        const unsubscribe = SyncStatus.subscribe(ts => {
            if(!finished && ts !== null && !SyncStatus.isSyncing() && !SyncStatus.hasError()) falseGreen.push(ts);
        });
        SyncStatus.markSyncing();
        setDoc.mockResolvedValueOnce(undefined).mockReturnValueOnce(waiting.promise);
        const batch = actual.saveMany([employee('p1'),employee('p2')], {mergeRemote:false});
        try {
            // Flush promise jobs so the first saveOne resolves while the second is pending.
            for(let i=0;i<8;i++)await Promise.resolve();
            finished = true;waiting.reject(error());
            const result = await batch;
            expect(result).toMatchObject({written:1,failed:[{id:'p2',code:'unavailable'}]});
            expect(falseGreen).toEqual([]);
        } finally {finished=true;waiting.reject(error());unsubscribe();}
    });

    test('EB06 H06: two already-loaded same-account trackers must not erase one another’s durable confirmations', async () => {
        const key = 'audit454-two-tabs', opts = trackerOptions(() => OWNER);
        const a = createEntityUploadTracker(key,opts), b = createEntityUploadTracker(key,opts);
        const one = employee('e1'), two = employee('e2');
        a.filterChanged([one]);b.filterChanged([two]); // both load the initial empty state
        await a.markUploadedVerified([one]);
        await b.markUploadedVerified([two]);
        const fresh = createEntityUploadTracker(key,opts);
        expect(await fresh.filterChangedVerified([one,two])).toEqual([]);
    });

    test('EB06b H06: stale tab must not replace a newer durable watermark for the same ID', async () => {
        const key = 'audit454-monotonic',opts=trackerOptions(() => OWNER);
        const a=createEntityUploadTracker(key,opts),b=createEntityUploadTracker(key,opts);
        const newer=employee('e','new',2000),older=employee('e','old',1000);
        a.filterChanged([newer]);b.filterChanged([older]);
        await a.markUploadedVerified([newer]);await b.markUploadedVerified([older]);
        const fresh=createEntityUploadTracker(key,opts);
        expect(fresh.findRegressed([older])).toEqual([older]);
        expect(await fresh.filterChangedVerified([newer])).toEqual([]);
    });
});

describe('Edge cases: capacity and durable conflict classification', () => {
    test('EB07 H07: prolonged offline queue preserves all distinct edits, owner boundaries and deletion barriers', async () => {
        // Safety floor only: no arbitrary destructive cap. Agent must measure
        // capacity and propose a bounded representation with explicit pressure.
        const total = 1000;
        for(let i=0;i<total;i++){
            if(i===500)await db.update(OUTBOX,{kind:'delete',entity:'employee',id:'sentinel',schemaVersion:3,status:'pending'});
            await MainSyncStore.enqueueEntities([employee('e'+i)],[],[],3,i%2?OTHER:OWNER);
        }
        const rows = await db.getAll(OUTBOX);
        const edits = rows.filter(r => r.kind==='entities').flatMap(r => r.employees.map(e => ({id:e.id,owner:r.ownerUid})));
        expect(edits).toHaveLength(total);
        expect(new Set(edits.map(e=>e.id)).size).toBe(total);
        for(const row of edits)expect(row.owner).toBe(Number(row.id.slice(1))%2?OTHER:OWNER);
        expect(rows.filter(r=>r.kind==='delete')).toHaveLength(1);
        expect(rows.findIndex(r=>r.kind==='delete')).toBe(500);
        expect((await MainSyncStore.getQueueStatus(OWNER)).verified).toBe(true);
    },30000);

    test('EB08 H08: already verified unchanged entity must not keep a conflict-only entry runnable/requeueable', async () => {
        const stable=employee('stable'), invalid={id:'bad/id',updatedAt:1000};
        const [emp]=mockCatalogs();
        await FirebaseService.saveEntities([stable],[],[],3);
        await MainSyncStore.enqueueEntities([stable,invalid],[],[],3,OWNER);
        const g=guards();await MainSyncStore.flush(g);
        expect(emp).toHaveBeenCalledTimes(1);
        const rows=await db.getAll(OUTBOX);
        expect(rows).toMatchObject([{employees:[invalid],status:'dead',entityReview:{employees:['invalid-id']}}]);
        expect(await MainSyncStore.requeueDeadEntries(OWNER)).toBe(0);
        expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
    });

    test('EB09: partial payroll employee confirmation cannot commit the closure', async () => {
        // Exercise the outbox sequencing contract with a rejecting employee guard;
        // integration with the real PersistenceService guard remains a separate test.
        const closure={id:'fixture-closure'},employees=[employee('e1'),employee('e2')];
        await db.update(OUTBOX,{kind:'payrollClosureBundle',employees,closure,schemaVersion:3,status:'pending'});
        const g=guards();
        g.savePayrollEmployees=jest.fn().mockRejectedValue(error());
        g.savePayrollClosure=jest.fn().mockResolvedValue(undefined);
        await MainSyncStore.flush(g);
        expect(g.savePayrollEmployees).toHaveBeenCalledWith(employees,3);
        expect(g.savePayrollClosure).not.toHaveBeenCalled();
        expect(await db.getAll(OUTBOX)).toMatchObject([{kind:'payrollClosureBundle',status:'pending'}]);
        expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
    });
});
