import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { PayrollClosureStore } from 'actual/features/payroll/PayrollClosureStore.js';
import { fixture } from '../../scripts/fixtures/payroll-storage-audit-fixture.js';
import { setProjectsEnabled } from 'actual/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from 'actual/features/projects/EntityProjectScope.js';
import { measureStorage, readStorage } from '../../scripts/audit-payroll-fingerprint-storage.cjs';
import { encodePortableBackup, parsePortableBackup } from 'actual/services/PortableBackupCodec.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => require('node:v8').deserialize(require('node:v8').serialize(value));
if (!globalThis.TextEncoder) globalThis.TextEncoder = require('node:util').TextEncoder;

const empty = () => ({ employees: [], payrollClosures: [], mainSyncOutbox: [] });
const names = Object.keys(empty());
let serial = 0;
let db;

beforeEach(async () => {
    resetEntityScope(); setProjectsEnabled(false); localStorage.clear();
    db = new IndexedDBService('synthetic-527-audit-' + serial++);
    await db.init();
});
afterEach(() => {
    db.db?.close(); resetEntityScope(); setProjectsEnabled(false); localStorage.clear();
});

async function writeFixture() {
    const store = new PayrollClosureStore({ db });
    setProjectsEnabled(true);
    for (const [projectId, index, legacy] of [['synthetic-A', 1, true], ['synthetic-B', 2, false]]) {
        replaceEntityScope({ enabled: true, projectId, defaultProjectId: projectId });
        const { closure, employees } = fixture(projectId, index, legacy);
        await store.saveWithEmployees(closure, employees, { enqueueCloud: true, schemaVersion: 4 });
    }
    // A dead bundle is independently durable. It cannot be treated as a cache.
    const queued = await db.getAll('mainSyncOutbox');
    await db.update('mainSyncOutbox', { ...queued[0], key: 'synthetic-dead', status: 'dead' });
}

test('counts exact UTF-8 candidate values, never arbitrary text or references', () => {
    const a = 'ñ🧱'.repeat(128), b = a + 'x';
    const snapshot = empty();
    snapshot.employees.push({ id: 'private-id', loans: [{ payments: [
        { payrollPreviewFingerprint: a, note: a },
        { payrollPreviewFingerprint: a, payrollPreviewFingerprintRef: a },
        { payrollPreviewFingerprint: b }, { payrollPreviewFingerprint: null }
    ] }] });
    snapshot.payrollClosures.push({ fingerprint: a, recovery: { sourceFingerprint: b } });
    snapshot.mainSyncOutbox.push({ kind: 'test', previewFingerprint: 'short' });
    const report = measureStorage(snapshot);
    const sizeA = Buffer.byteLength(JSON.stringify(a));
    const sizeB = Buffer.byteLength(JSON.stringify(b));
    expect(report.total).toMatchObject({
        occurrences: 5, distinct: 2, candidateValueBytes: 3 * sizeA + 2 * sizeB,
        grossDuplicateValueBytes: 2 * sizeA + sizeB
    });
    expect(report.stores.employees.grossDuplicateValueBytes).toBe(sizeA);
    expect(report.stores.mainSyncOutbox.occurrences).toBe(0);
    expect(JSON.stringify(report)).not.toMatch(/private-id|ñ🧱/);
});

test('missing store is never reported as a successful partial measurement', () => {
    expect(() => measureStorage({ employees: [], payrollClosures: [] })).toThrow('mainSyncOutbox');
});

test('a real readonly transaction measures legacy and #539 shapes, including dead queue; no data changes', async () => {
    await writeFixture();
    const before = Object.fromEntries(await Promise.all(names.map(async name => [name, await db.getAll(name)])));
    expect(before.employees).toHaveLength(88);
    expect(before.payrollClosures).toHaveLength(2);
    expect(before.mainSyncOutbox).toHaveLength(3);
    expect(before.mainSyncOutbox.filter(x => x.status === 'dead')).toHaveLength(1);
    expect(before.employees.filter(e => e.projectId === 'synthetic-B' && e.loans[0].payments[0].payrollPreviewFingerprint === null)).toHaveLength(43);
    const report = await readStorage(db.db);
    expect(report).toEqual(measureStorage(before));
    expect(report.stores.employees.occurrences).toBe(47);
    expect(report.stores.payrollClosures.occurrences).toBe(2);
    expect(report.stores.mainSyncOutbox.occurrences).toBe(95);
    expect(report.total.occurrences).toBe(144);
    expect(report.total.distinct).toBe(2);
    expect(report.total.grossDuplicateValueBytes).toBeGreaterThan(0);
    const after = Object.fromEntries(await Promise.all(names.map(async name => [name, await db.getAll(name)])));
    expect(after).toEqual(before);
    // Proof of exact string recovery using existing PORTABLE codec only.
    // This is not a local store codec or a forecast of physical disk savings.
    const canonical = JSON.stringify({ data: before });
    const portable = encodePortableBackup(canonical);
    expect(portable).not.toBeNull();
    expect(JSON.stringify(parsePortableBackup(portable))).toBe(canonical);
    console.info('SA527_AGGREGATE', JSON.stringify({ ...report,
        portableJsonBytes: Buffer.byteLength(portable), originalJsonBytes: Buffer.byteLength(canonical) }));
});

test('closed connection rejects instead of returning zeros', async () => {
    db.db.close();
    await expect(readStorage(db.db)).rejects.toThrow();
});

test('aborting after a successful first read rejects the entire audit', async () => {
    await db.update('employees', { id: 'fiction-abort', payrollPreviewFingerprint: 'x'.repeat(200) });
    const original = db.db.transaction.bind(db.db);
    const spy = jest.spyOn(db.db, 'transaction').mockImplementationOnce((stores, mode) => {
        const tx = original(stores, mode);
        const objectStore = tx.objectStore.bind(tx);
        tx.objectStore = name => {
            const store = objectStore(name);
            if (name === 'employees') {
                const getAll = store.getAll.bind(store);
                store.getAll = (...args) => {
                    const request = getAll(...args);
                    request.addEventListener('success', () => tx.abort());
                    return request;
                };
            }
            return store;
        };
        return tx;
    });
    await expect(readStorage(db.db)).rejects.toThrow();
    spy.mockRestore();
    expect(await db.getAll('employees')).toHaveLength(1);
    expect(await db.getAll('payrollClosures')).toEqual([]);
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});

test('a concurrent write is observed only after the readonly snapshot completes', async () => {
    await db.update('employees', { id: 'fiction-1', payrollPreviewFingerprint: 'x'.repeat(200) });
    const before = readStorage(db.db);
    const write = db.update('employees', { id: 'fiction-2', payrollPreviewFingerprint: 'x'.repeat(200) });
    const report = await before;
    await write;
    expect(report.stores.employees.records).toBe(1);
    expect(report.total.occurrences).toBe(1);
    const later = await readStorage(db.db);
    expect(later.stores.employees.records).toBe(2);
    expect(later.total.occurrences).toBe(2);
});

test('non-JSON durable values cannot become an apparently successful partial audit', async () => {
    const tx = db.db.transaction(['employees'], 'readwrite');
    tx.objectStore('employees').put({ id: 'fiction-bigint', extra: 1n });
    await new Promise((resolve, reject) => {
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    await expect(readStorage(db.db)).rejects.toThrow();
    expect((await db.getAll('employees'))[0].extra).toBe(1n);
});

test('gross counts equal strings across explicit scopes but do not certify reuse eligibility', () => {
    const rows = empty(), value = '"\uD800\\ñ'.repeat(200);
    rows.employees = [
        { id: 'A', projectId: 'scope-A', payrollPreviewFingerprint: value },
        { id: 'B', projectId: 'scope-B', payrollPreviewFingerprint: value }
    ];
    const report = measureStorage(rows);
    expect(report.total.occurrences).toBe(2);
    expect(report.total.grossDuplicateValueBytes).toBe(Buffer.byteLength(JSON.stringify(value)));
    expect(JSON.stringify(report)).not.toContain('scope-');
});
