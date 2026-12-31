import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { indexedDBService as queueBoundary } from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from 'actual/services/MainSyncStore.js';
import { PayrollClosureStore } from 'actual/features/payroll/PayrollClosureStore.js';
import { setProjectsEnabled } from 'actual/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from 'actual/features/projects/EntityProjectScope.js';
import { bindAuthOwner, resumeForOwner } from 'actual/services/OutboxOwner.js';
import { claimLocalOwnership } from 'actual/services/LocalDataOwner.js';
import { summarizeProjectUsage } from 'actual/features/projects/ProjectUsage.js';
import { LOCAL_BUNDLE_POOL } from 'actual/services/LocalPayrollBundleCodec.js';
import { fixture } from '../../scripts/fixtures/payroll-storage-audit-fixture.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => require('node:v8').deserialize(require('node:v8').serialize(value));
if (!globalThis.TextEncoder) globalThis.TextEncoder = require('node:util').TextEncoder;
const uid = 'synthetic-owner';
const projectId = 'synthetic-A';
const outbox = 'mainSyncOutbox';
const bytes = value => Buffer.byteLength(JSON.stringify(value));
let db, serial = 0;

beforeEach(async () => {
    localStorage.clear(); resetEntityScope(); setProjectsEnabled(true);
    replaceEntityScope({ enabled: true, projectId, defaultProjectId: projectId });
    claimLocalOwnership(uid); bindAuthOwner(() => uid); expect(resumeForOwner(uid)).toBe(true);
    db = new IndexedDBService('synthetic-527-pilot-' + serial++, 24, { pilotPayrollBundleOwner: uid });
    await db.init();
});
afterEach(() => {
    MainSyncStore.bumpGeneration(); db.db?.close(); localStorage.clear(); resetEntityScope(); setProjectsEnabled(false);
});
function physicalRead(database = db) {
    return new Promise((resolve, reject) => {
        const req = database.db.transaction([outbox], 'readonly').objectStore(outbox).getAll();
        req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
}
function physicalWrite(value) {
    return new Promise((resolve, reject) => {
        const tx = db.db.transaction([outbox], 'readwrite');
        tx.objectStore(outbox).put(value);
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
}
async function save(legacy = true) {
    const { closure, employees } = fixture(projectId, 1, legacy);
    const store = new PayrollClosureStore({ db });
    await store.saveWithEmployees(closure, employees, { enqueueCloud: true, schemaVersion: 4 });
    return { store, closure, employees, entry: (await db.getAll(outbox))[0] };
}

test('real closure writer packs only durable queue row; all service reads return canonical payload', async () => {
    const { closure, employees, entry } = await save();
    const [physical] = await physicalRead();
    expect(physical[LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(bytes(physical)).toBeLessThan(bytes(entry) * 0.1);
    expect(entry[LOCAL_BUNDLE_POOL]).toBeUndefined();
    expect(entry.employees).toEqual(employees);
    expect(entry.closure).toMatchObject(closure);
    expect(await db.get(outbox, entry.key)).toEqual(entry);
    expect(await db.query(outbox, 'kind', 'payrollClosureBundle')).toEqual([entry]);
    expect(await db.getPageByIndex(outbox, 'status', { limit: 20 })).toEqual([entry]);
    const byId = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(await db.getAll('employees'))).toEqual(byId(employees));
    expect((await db.getAll('payrollClosures'))[0]).toMatchObject(closure);
    expect(await db.queueMetadata()).toEqual([expect.objectContaining({ ownerUid: uid, status: 'pending', kind: entry.kind })]);
    const projects = [{ id: projectId }, { id: 'unrelated' }];
    const logicalUsage = summarizeProjectUsage(projects, { [outbox]: [entry], employees });
    const rawUsage = summarizeProjectUsage(projects, { [outbox]: [physical], employees });
    expect(rawUsage).toEqual(logicalUsage);
    console.info('SA527_PILOT_QUEUE', JSON.stringify({ before: bytes(entry), after: bytes(physical) }));
});

test('reload and status/retry mutation preserve payload and packing; disable expands on next write', async () => {
    const { entry } = await save();
    db.db.close();
    db = new IndexedDBService(db.dbName, 24, { pilotPayrollBundleOwner: uid }); await db.init();
    const result = await db.atomicMutate(outbox, entry.key, row => {
        expect(row).toEqual(entry);
        return { write: true, value: { ...row, status: 'dead', attempts: 5 } };
    });
    expect((await physicalRead())[0][LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(await db.getAll(outbox)).toEqual([result]);
    db.db.close(); db = new IndexedDBService(db.dbName, 24); await db.init();
    expect(await db.getAll(outbox)).toEqual([result]);
    await db.update(outbox, { ...result, status: 'pending' });
    expect((await physicalRead())[0][LOCAL_BUNDLE_POOL]).toBeUndefined();
    expect(await db.get(outbox, entry.key)).toEqual({ ...result, status: 'pending' });
});

test('V23 cannot reopen V24 DB; no older reader sees encoded row', async () => {
    const { entry } = await save();
    const name = db.dbName;
    db.db.close();
    const old = new IndexedDBService(name, 23);
    await expect(old.init()).rejects.toMatchObject({ name: 'VersionError' });
    db = new IndexedDBService(name, 24); await db.init();
    expect(await db.get(outbox, entry.key)).toEqual(entry);
});

test('corrupted packed row rejects every full read and cannot be marked synced or overwritten by mutator', async () => {
    const { entry, closure, store } = await save();
    const [physical] = await physicalRead();
    physical[LOCAL_BUNDLE_POOL].fingerprints = [];
    await physicalWrite(physical);
    for (const read of [
        () => db.get(outbox, entry.key), () => db.getAll(outbox),
        () => db.query(outbox, 'kind', 'payrollClosureBundle'),
        () => db.getPageByIndex(outbox, 'status', {}),
        () => store.getSyncStates([closure.id]), () => store.listUnconfirmedClosures()
    ]) await expect(read()).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    const mutator = jest.fn();
    await expect(db.atomicMutate(outbox, entry.key, mutator)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(mutator).not.toHaveBeenCalled();
    expect(await physicalRead()).toEqual([physical]);
    expect(await db.getAll('employees')).toHaveLength(44);
});

test('a later encoding failure rolls back atomicUpdate and closure batch; no partial records', async () => {
    const { entry } = await save();
    const malformed = { ...entry, key: 'synthetic-malformed', [LOCAL_BUNDLE_POOL]: {} };
    await expect(db.atomicUpdate([
        { storeName: 'employees', data: { id: 'synthetic-extra', name: 'never' } },
        { storeName: outbox, data: malformed }
    ])).rejects.toThrow();
    expect(await db.get('employees', 'synthetic-extra')).toBeUndefined();
    const before = await physicalRead();
    await expect(db.atomicMutateWithBatches('payrollClosures', 'another', () => ({
        write: true, value: { id: 'another' }
    }), [{ storeName: outbox, records: [malformed] }])).rejects.toThrow();
    expect(await db.get('payrollClosures', 'another')).toBeUndefined();
    expect(await physicalRead()).toEqual(before);
});

test('mixed ownership and raw legacy rows remain raw; production default has no opt-in', async () => {
    const { entry } = await save(false);
    await db.batchUpdate(outbox, [
        { ...entry, key: 'other-owner', ownerUid: 'synthetic-other' },
        { ...entry, key: 'unknown-scope', projectId: undefined }
    ]);
    const physical = await physicalRead();
    expect(physical.find(row => row.key === 'other-owner')[LOCAL_BUNDLE_POOL]).toBeUndefined();
    expect(physical.find(row => row.key === 'unknown-scope')[LOCAL_BUNDLE_POOL]).toBeUndefined();
    const production = new IndexedDBService();
    expect(production.version).toBe(23);
    expect(production._pilotBundleFormat).toBe(false);
    expect(production._encodeStoreRecord(outbox, entry)).toEqual(entry);
});

function bindActualQueue() {
    // MainSyncStore uses its singleton in production. Here only redirect that
    // boundary to the real isolated V24 instance, not mock its read/mutation.
    for (const method of ['getAll', 'atomicMutate', 'update', 'delete', 'acquireLease', 'renewLease', 'releaseLease']) {
        queueBoundary[method].mockImplementation((...args) => db[method](...args));
    }
    return {
        hasSession: () => true, isPaused: () => false, isApplyingRemote: () => false,
        savePayrollEmployees: jest.fn(async () => {}), savePayrollClosure: jest.fn(async () => {}),
        onCloudResult: jest.fn()
    };
}

test('actual flush gets exact canonical data, dead retry keeps package, success removes only confirmed row', async () => {
    const { entry } = await save();
    const guards = bindActualQueue();
    guards.savePayrollEmployees.mockRejectedValueOnce(Object.assign(new Error('simulated permission failure'), { code: 'permission-denied' }));
    await MainSyncStore.flush(guards);
    expect(guards.savePayrollEmployees).toHaveBeenCalledWith(entry.employees, 4);
    expect(guards.savePayrollClosure).not.toHaveBeenCalled();
    const [dead] = await db.getAll(outbox);
    expect(dead.status).toBe('dead');
    expect(dead.employees).toEqual(entry.employees);
    expect((await physicalRead())[0][LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(await MainSyncStore.requeueDeadEntries()).toBe(1);
    await MainSyncStore.flush(guards);
    expect(guards.savePayrollEmployees).toHaveBeenLastCalledWith(entry.employees, 4);
    expect(guards.savePayrollClosure).toHaveBeenCalledTimes(1);
    expect(guards.savePayrollClosure).toHaveBeenCalledWith(entry.closure);
    expect(await physicalRead()).toEqual([]);
    expect(await db.getAll('employees')).toHaveLength(44);
});

test('corruption prevents a flush, leaves the durable bundle and never calls cloud guards', async () => {
    await save();
    const [physical] = await physicalRead();
    delete physical[LOCAL_BUNDLE_POOL];
    await physicalWrite(physical);
    const guards = bindActualQueue();
    await expect(MainSyncStore.flush(guards)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(guards.savePayrollEmployees).not.toHaveBeenCalled();
    expect(guards.savePayrollClosure).not.toHaveBeenCalled();
    expect(guards.onCloudResult).not.toHaveBeenCalled();
    expect(await physicalRead()).toEqual([physical]);
});

test('adversarial JSON serialization cannot change real IndexedDB record when packing is enabled', async () => {
    class HostileArray extends Array {
        toJSON() { return this.slice(0, 1).map(e => ({ ...e, loans: e.loans.map(l => ({
            ...l, payments: l.payments.map(p => ({ ...p, amount: 999 }))
        })) })); }
    }
    const { entry } = await save();
    const custom = { ...entry, key: 'hostile-array', employees: HostileArray.from(entry.employees) };
    await db.update(outbox, custom);
    const row = await db.get(outbox, custom.key);
    expect(row.employees).toHaveLength(44);
    expect(row.employees[0].loans[0].payments[0].amount).toBe(100);
    expect((await physicalRead()).find(r => r.key === custom.key)[LOCAL_BUNDLE_POOL]).toBeUndefined();
});

test('missing pool plus corrupted kind cannot make references cross guard boundary or remove row', async () => {
    const { entry } = await save();
    const [physical] = await physicalRead();
    delete physical[LOCAL_BUNDLE_POOL]; physical.kind = 'entities';
    await physicalWrite(physical);
    const guards = { ...bindActualQueue(), saveEntities: jest.fn(async () => {}) };
    await expect(MainSyncStore.flush(guards)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(guards.saveEntities).not.toHaveBeenCalled();
    expect(guards.onCloudResult).not.toHaveBeenCalled();
    expect(await physicalRead()).toEqual([physical]);
    await expect(db.get(outbox, entry.key)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
});

test('corrupt missing revision cannot let stale upload delete a newer queue record', async () => {
    const { entry } = await save();
    const [physical] = await physicalRead();
    delete physical.revision;
    await physicalWrite(physical);
    const guards = bindActualQueue();
    guards.savePayrollClosure.mockImplementationOnce(async () => {
        await db.update(outbox, { ...entry, revision: 'new-revision', employees: entry.employees.map(e => ({ ...e, name: 'revised' })) });
    });
    await expect(MainSyncStore.flush(guards)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(guards.savePayrollEmployees).not.toHaveBeenCalled();
    expect(guards.savePayrollClosure).not.toHaveBeenCalled();
    expect(await physicalRead()).toEqual([physical]);
});

test.each([
    ['Map value', ref => new Map([['ref', ref]])],
    ['Map key', ref => new Map([[ref, 'value']])],
    ['Set member', ref => new Set([ref])]
])('storage ref in %s cannot escape another outbox kind', async (_, container) => {
    const { entry } = await save();
    const corrupted = { ...entry, kind: 'entities', employees: [{ id: 'fiction', extra: container({ $saFingerprintRef: 0 }) }] };
    await physicalWrite(corrupted);
    const before = require('node:v8').serialize(await physicalRead());
    const guards = { ...bindActualQueue(), saveEntities: jest.fn(async () => {}) };
    await expect(MainSyncStore.flush(guards)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(guards.saveEntities).not.toHaveBeenCalled();
    expect(require('node:v8').serialize(await physicalRead()).equals(before)).toBe(true);
});

test('malformed top-level array cannot bypass the queue record boundary', async () => {
    const { entry } = await save();
    const [physical] = await physicalRead();
    const malformed = Object.assign([], entry, { kind: 'entities', employees: physical.employees });
    await physicalWrite(malformed);
    const before = require('node:v8').serialize(await physicalRead());
    const guards = { ...bindActualQueue(), saveEntities: jest.fn(async () => {}) };
    await expect(MainSyncStore.flush(guards)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(guards.saveEntities).not.toHaveBeenCalled();
    expect(require('node:v8').serialize(await physicalRead()).equals(before)).toBe(true);
});

test('nonenumerable Error.cause storage ref cannot leave durable entities row', async () => {
    const { entry } = await save();
    const malformed = { ...entry, kind: 'entities', employees: [{ id: 'fiction',
        extra: new Error('synthetic', { cause: { $saFingerprintRef: 0 } }) }] };
    await physicalWrite(malformed);
    const before = require('node:v8').serialize(await physicalRead());
    const guards = { ...bindActualQueue(), saveEntities: jest.fn(async () => {}) };
    await expect(MainSyncStore.flush(guards)).rejects.toMatchObject({ code: 'local-payroll-bundle-invalid' });
    expect(guards.saveEntities).not.toHaveBeenCalled();
    expect(require('node:v8').serialize(await physicalRead()).equals(before)).toBe(true);
});

test('explicit lab threshold preserves older small/modern package raw, only large legacy package packs', async () => {
    db.db.close();
    db = new IndexedDBService(db.dbName, 24, { pilotPayrollBundleOwner: uid, pilotMinimumPayloadBytes: 512 * 1024 }); await db.init();
    const { entry } = await save(false);
    expect((await physicalRead())[0][LOCAL_BUNDLE_POOL]).toBeUndefined();
    const legacy = { ...entry, employees: fixture(projectId, 1, true).employees, key: 'synthetic-threshold-large' };
    await db.update(outbox, legacy);
    const physical = await physicalRead();
    expect(physical.find(row => row.key === 'synthetic-threshold-large')[LOCAL_BUNDLE_POOL]).toBeDefined();
    expect(await db.get(outbox, 'synthetic-threshold-large')).toEqual(legacy);
});
