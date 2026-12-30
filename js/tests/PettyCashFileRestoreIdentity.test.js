import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import mockedDB from '../modules/services/IndexedDBService.js';
import { allocatePettyCashRecordNumber } from '../modules/features/pettycash/PettyCashRecordNumber.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { bindAuthOwner, pauseOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));

const oldEmployee = { id: 'old', number: '1' };
const oldCash = { id: 'old-cash', amount: 10 };
const incoming = { projects: [{ id: 'project' }], periods: [{ id: 'period' }], movements: [{ id: 'fresh', amount: 20, updatedAt: 100 }] };
const data = { employees: [{ id: 'new', number: '2' }], positions: [], leaders: [], attendance: {}, settings: {} };
let uid, db;
function switchTo(value) {
    uid = value;
    pauseOwner();
    if (value) { claimLocalOwnership(value); resumeForOwner(value); }
    else clearLocalOwnership();
}
beforeEach(async () => {
    uid = 'A'; claimLocalOwnership(uid); bindAuthOwner(() => uid); resumeForOwner(uid);
    db = new IndexedDBService('file-restore-identity-' + Math.random()); await db.init();
    await db.update('employees', oldEmployee);
    await db.update('pettyCashMovements', oldCash);
});
afterEach(() => { jest.restoreAllMocks(); db.db.close(); clearLocalOwnership(); });
const save = restore => db.saveState(data, { clearFirst: true, pettyCashRestore: restore, entityScope: { enabled: false } });
async function untouched() {
    expect(await db.getAll('employees')).toEqual([oldEmployee]);
    expect(await db.getAll('pettyCashMovements')).toEqual([oldCash]);
    expect(await db.getAll('pettyCashProjects')).toEqual([]);
}
test('stale prepared restore cannot replace account B after A→B', async () => {
    const restore = PettyCashStore.prepareLocalRestore(incoming);
    switchTo('B');
    await expect(save(restore)).rejects.toThrow();
    await untouched();
});
test('stale prepared restore cannot commit after A→B→A', async () => {
    const restore = PettyCashStore.prepareLocalRestore(incoming);
    switchTo('B'); switchTo('A');
    await expect(save(restore)).rejects.toThrow();
    await untouched();
});
test('identity change during final cash write rolls back entire transaction', async () => {
    const restore = PettyCashStore.prepareLocalRestore(incoming);
    const put = IDBObjectStore.prototype.put;
    let changed = false;
    jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (record, ...args) {
        const req = put.call(this, record, ...args);
        if (this.name === 'pettyCashMovements' && record.id === 'fresh') {
            req.addEventListener('success', () => { switchTo('B'); changed = true; }, { once: true });
        }
        return req;
    });
    await expect(save(restore)).rejects.toThrow();
    expect(changed).toBe(true);
    await untouched();
});
test('stable fresh detached local restore is not blocked', async () => {
    uid = null; clearLocalOwnership(); bindAuthOwner(() => uid);
    await expect(save(PettyCashStore.prepareLocalRestore(incoming))).resolves.toBeDefined();
    expect(await db.getAll('pettyCashMovements')).toEqual(incoming.movements);
    expect(await db.getAll('pettyCashOutbox')).toEqual([]);
});
test('a replacement of the dataset invalidates a prepared restore in the same account', async () => {
    let epoch = 1;
    const restore = PettyCashStore.prepareLocalRestore(incoming, { isDatasetCurrent: () => epoch === 1 });
    epoch++;
    await expect(save(restore)).rejects.toThrow();
    await untouched();
});
test('a stale restore cannot enqueue a restored record under a different account', async () => {
    const restore = PettyCashStore.prepareLocalRestore(incoming);
    switchTo('B');
    await expect(PettyCashStore.enqueueRestored(incoming, { isCurrent: restore.canEnqueue })).rejects.toThrow();
    expect(await db.getAll('pettyCashOutbox')).toEqual([]);
});

describe('guarded postcommit file restore queue', () => {
    const payload = { projects: [], periods: [], movements: [{ id: 'fresh', amount: 20, updatedAt: 100 }] };
    beforeEach(() => {
        mockedDB.getAll.mockImplementation((...args) => db.getAll(...args));
        mockedDB.update.mockImplementation((...args) => db.update(...args));
        mockedDB.enqueueRestoredPettyCash.mockImplementation((...args) => db.enqueueRestoredPettyCash(...args));
    });
    afterEach(() => {
        mockedDB.getAll.mockReset().mockResolvedValue([]);
        mockedDB.update.mockReset().mockResolvedValue(1);
        mockedDB.enqueueRestoredPettyCash.mockReset().mockResolvedValue({ queued: 0, skipped: 0 });
    });
    const enqueue = mode => {
        const guard = PettyCashStore.prepareLocalRestore(payload);
        return PettyCashStore.enqueueRestored(payload, { mode, isCurrent: guard.isCurrent, subscribe: guard.subscribe });
    };
    test('replace mode never writes old-account cash after identity changes within init', async () => {
        const init = db.init.bind(db);
        let changed = false;
        // The outbox read is a real readonly transaction on the already-open
        // DB, so init below always gates the first writable transaction.
        mockedDB.getAll.mockImplementation(store => new Promise((resolve, reject) => {
            const req = db.db.transaction([store], 'readonly').objectStore(store).getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        }));
        jest.spyOn(db, 'init').mockImplementation(async () => {
            const result = await init();
            if (!changed) { switchTo('B'); changed = true; }
            return result;
        });
        await expect(enqueue('replace')).rejects.toThrow();
        expect(changed).toBe(true);
        await untouched();
        expect(await db.getAll('pettyCashOutbox')).toEqual([]);
    });
    test.each(['merge', 'replace'])('%s mode aborts all queued writes if account changes during outbox put', async mode => {
        const put = IDBObjectStore.prototype.put;
        const add = IDBObjectStore.prototype.add;
        let changed = false;
        const switchDuringWrite = fn => function (record, ...args) {
            const req = fn.call(this, record, ...args);
            if (this.name === 'pettyCashOutbox' && record.id === 'fresh') {
                req.addEventListener('success', () => { switchTo('B'); changed = true; }, { once: true });
            }
            return req;
        };
        jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(switchDuringWrite(put));
        jest.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(switchDuringWrite(add));
        await expect(enqueue(mode)).rejects.toThrow();
        expect(changed).toBe(true);
        await untouched();
        expect(await db.getAll('pettyCashOutbox')).toEqual([]);
    });
    test.each(['merge', 'replace'])('%s mode stable session queues only new ids, retains pending writes', async mode => {
        const guard = PettyCashStore.prepareLocalRestore(payload);
        const existing = { id: 'pending', amount: 95, updatedAt: 200 };
        const pendingTask = { op: 'save', col: 'movements', id: existing.id, data: existing, ownerUid: 'A', status: 'pending' };
        await db.update('pettyCashMovements', existing);
        await db.update('pettyCashOutbox', pendingTask);
        const proposed = { ...payload, movements: [...payload.movements, { ...existing, amount: 5 }, { id: 'draft', localDraft: true }] };
        const result = await PettyCashStore.enqueueRestored(proposed, { mode, now: 500, isCurrent: guard.isCurrent, subscribe: guard.subscribe });
        expect(result).toEqual({ queued: 1, skipped: 1 });
        expect(await db.get('pettyCashMovements', 'pending')).toEqual(existing);
        const queue = await db.getAll('pettyCashOutbox');
        expect(queue).toHaveLength(2);
        expect(queue.find(entry => entry.id === 'fresh')).toMatchObject({
            ownerUid: 'A', op: 'save', status: 'pending',
            data: { id: 'fresh', amount: 20, updatedAt: mode === 'replace' ? 500 : 100 }
        });
        expect(await db.get('pettyCashMovements', 'fresh')).toEqual(
            mode === 'replace' ? { id: 'fresh', amount: 20, updatedAt: 500 } : undefined);
        expect(await db.get('pettyCashMovements', 'draft')).toBeUndefined();
    });

});

describe('file restore shared-dataset and atomic queue contract', () => {
    const key = 'asistencia_dataset_replaced_v1';
    afterEach(() => localStorage.removeItem(key));
    const replaceFromOtherTab = () => {
        const token = JSON.stringify({ tab: 'other-tab', nonce: String(Math.random()), at: Date.now(), reason: 'full-replace' });
        localStorage.setItem(key, token);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: token }));
    };
    test('FILE cannot capture stale same-account data after another tab already replaced it', async () => {
        replaceFromOtherTab();
        await expect(save(PettyCashStore.prepareLocalRestore(incoming))).rejects.toThrow();
        await untouched();
    });
    test('FILE in a fresh tab cannot replace while cloud adoption is pending', async () => {
        const token = JSON.stringify({ tab: 'other-tab', nonce: 'pending', at: Date.now(), reason: 'replace-in-progress' });
        localStorage.setItem(key, token);
        bindAuthOwner(() => uid); resumeForOwner(uid);
        await expect(save(PettyCashStore.prepareLocalRestore(incoming))).rejects.toThrow();
        await untouched();
    });
    test('FILE cannot capture detached data after owner replaced by another tab', async () => {
        uid = null; pauseOwner();
        claimLocalOwnership('B');
        await expect(save(PettyCashStore.prepareLocalRestore(incoming))).rejects.toThrow();
        await untouched();
    });
    test('FILE rejects shared owner ABA without auth callbacks', async () => {
        const restore = PettyCashStore.prepareLocalRestore(incoming);
        claimLocalOwnership('B'); claimLocalOwnership('A');
        await expect(save(restore)).rejects.toThrow();
        await untouched();
    });
    test('same-account replacement in another tab invalidates a prepared restore', async () => {
        const restore = PettyCashStore.prepareLocalRestore(incoming);
        replaceFromOtherTab();
        await expect(save(restore)).rejects.toThrow();
        await untouched();
    });
    test('same-account replacement during last local cash put aborts file transaction', async () => {
        const restore = PettyCashStore.prepareLocalRestore(incoming);
        const put = IDBObjectStore.prototype.put;
        let changed = false;
        jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (record, ...args) {
            const req = put.call(this, record, ...args);
            if (this.name === 'pettyCashMovements' && record.id === 'fresh') {
                req.addEventListener('success', () => { replaceFromOtherTab(); changed = true; }, { once: true });
            }
            return req;
        });
        await expect(save(restore)).rejects.toThrow();
        expect(changed).toBe(true);
        await untouched();
    });
    test.each([{}, [], { projects: [], periods: [] }, { projects: [], periods: [], movements: [{}] },
        { projects: [], periods: [], movements: [{ id: 'dup' }, { id: 'dup' }] }])(
        'malformed cash surface fails before replacing legitimate local records (%j)', async bad => {
            await expect(Promise.resolve().then(() => save(PettyCashStore.prepareLocalRestore(bad)))).rejects.toThrow();
            await untouched();
        });
    test('explicit authorized FILE restore atomically persists queue with its local cash', async () => {
        const { auth } = require('../modules/data/firebase.js');
        const previous = auth.currentUser;
        auth.currentUser = { uid: 'A' };
        try {
            await save(PettyCashStore.prepareLocalRestore(incoming, { cloudMode: 'merge' }));
            const queue = await db.getAll('pettyCashOutbox');
            expect(queue).toHaveLength(3);
            expect(queue.find(entry => entry.id === 'fresh')).toMatchObject({ ownerUid: 'A', status: 'pending', data: incoming.movements[0] });
            expect(await db.getAll('pettyCashMovements')).toEqual(incoming.movements);
        } finally { auth.currentUser = previous; }
    });
    test('queue write error aborts authorized FILE restoration including main records', async () => {
        const { auth } = require('../modules/data/firebase.js');
        const previous = auth.currentUser;
        auth.currentUser = { uid: 'A' };
        const add = IDBObjectStore.prototype.add;
        jest.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
            if (this.name === 'pettyCashOutbox') throw new Error('injected outbox error');
            return add.apply(this, args);
        });
        try {
            await expect(save(PettyCashStore.prepareLocalRestore(incoming, { cloudMode: 'merge' }))).rejects.toThrow('injected outbox error');
            await untouched();
            expect(await db.getAll('pettyCashOutbox')).toEqual([]);
        } finally { auth.currentUser = previous; }
    });
    test('partial FILE replace protects newer local and unlisted records, queues merge only', async () => {
        const { auth } = require('../modules/data/firebase.js');
        const previous = auth.currentUser;
        auth.currentUser = { uid: 'A' };
        const newer = { id: 'fresh', amount: 77, updatedAt: 500 };
        await db.update('pettyCashMovements', newer);
        try {
            await save(PettyCashStore.prepareLocalRestore(incoming, { retainLocal: true, cloudMode: 'replace' }));
            expect(await db.getAll('pettyCashMovements')).toEqual(expect.arrayContaining([oldCash, newer]));
            expect((await db.getAll('pettyCashOutbox')).find(entry => entry.id === 'fresh')).toMatchObject({
                source: 'backup-restore', data: newer, ownerUid: 'A'
            });
        } finally { auth.currentUser = previous; }
    });
    test('authorized FILE replace stamps and queues atomically, skips pending and drafts', async () => {
        const { auth } = require('../modules/data/firebase.js');
        const previous = auth.currentUser;
        auth.currentUser = { uid: 'A' };
        const pending = { id: 'pending', amount: 70, updatedAt: 600 };
        const draft = { id: 'draft', amount: 50, localDraft: true };
        await db.update('pettyCashMovements', pending);
        await db.update('pettyCashMovements', draft);
        await db.update('pettyCashOutbox', { op: 'save', col: 'movements', id: pending.id, data: pending, ownerUid: 'A', status: 'pending' });
        const payload = { ...incoming, movements: [...incoming.movements, { ...pending, amount: 1 }, { id: 'draft', amount: 2 }] };
        try {
            await save(PettyCashStore.prepareLocalRestore(payload, { cloudMode: 'replace' }));
            const persisted = await db.getAll('pettyCashMovements');
            expect(persisted).toEqual(expect.arrayContaining([pending, draft, expect.objectContaining({ id: 'fresh', amount: 20, updatedAt: expect.any(Number) })]));
            const queue = await db.getAll('pettyCashOutbox');
            expect(queue.filter(entry => entry.id === 'pending')).toHaveLength(1);
            expect(queue.some(entry => entry.id === 'draft')).toBe(false);
            expect(queue.find(entry => entry.id === 'fresh')).toMatchObject({ source: 'backup-replace', data: persisted.find(item => item.id === 'fresh') });
        } finally { auth.currentUser = previous; }
    });
    test('detached FILE must reject a requested cloud queue, not silently enqueue', async () => {
        uid = null; clearLocalOwnership(); bindAuthOwner(() => uid);
        await expect(Promise.resolve().then(() => save(PettyCashStore.prepareLocalRestore(incoming, { cloudMode: 'merge' })))).rejects.toThrow();
        await untouched();
        expect(await db.getAll('pettyCashOutbox')).toEqual([]);
    });

});

describe('final review: stable ownership and protected project registers', () => {
    test('signed B with stable dataset and local owner A cannot capture a valid local restore', async () => {
        uid = 'B'; // auth has changed before the startup owner callback ran
        await expect(Promise.resolve().then(() => save(PettyCashStore.prepareLocalRestore(incoming)))).rejects.toThrow();
        await untouched();
    });
    test('explicitly disconnected A can restore locally without claiming or queuing another account', async () => {
        uid = null;
        pauseOwner(); // locally owned A is retained; no session at restore time
        await save(PettyCashStore.prepareLocalRestore(incoming));
        expect(await db.getAll('pettyCashMovements')).toEqual(incoming.movements);
        expect(await db.getAll('pettyCashOutbox')).toEqual([]);
    });
    test('atomic FILE replacement preserves monotonic counter and official project link when backup is legacy', async () => {
        const { auth } = require('../modules/data/firebase.js');
        const previous = auth.currentUser;
        auth.currentUser = { uid: 'A' };
        await db.update('pettyCashProjects', { id: 'project', name: 'Nuevo', nextRecordNumber: 82, officialProjectId: 'PRJ-real', updatedAt: 500 });
        const payload = { ...incoming, projects: [{ id: 'project', name: 'Del respaldo', nextRecordNumber: 5, updatedAt: 100 }] };
        try {
            await save(PettyCashStore.prepareLocalRestore(payload, { cloudMode: 'replace' }));
            const record = await db.get('pettyCashProjects', 'project');
            expect(record).toMatchObject({ id: 'project', name: 'Del respaldo', nextRecordNumber: 82, officialProjectId: 'PRJ-real' });
            const queue = await db.getAll('pettyCashOutbox');
            expect(queue.find(entry => entry.col === 'projects')).toMatchObject({ ownerUid: 'A', source: 'backup-replace', data: record });
        } finally { auth.currentUser = previous; }
    });
});

describe('FILE preserves actual receipt sequence', () => {
    test.each(['none', 'merge', 'replace'])('%s keeps the high-water mark in durable project and queue', async mode => {
        const { auth } = require('../modules/data/firebase.js');
        const previous = auth.currentUser;
        auth.currentUser = { uid: 'A' };
        try {
            await db.update('pettyCashProjects', { id: 'project', name: 'Local', lastMovementRecordNumber: 82, nextRecordNumber: 90, officialProjectId: 'PRJ-real', updatedAt: 100 });
            const payload = { ...incoming, projects: [{ id: 'project', name: 'Backup', lastMovementRecordNumber: 5, nextRecordNumber: 3, updatedAt: 200 }] };
            await save(PettyCashStore.prepareLocalRestore(payload, { cloudMode: mode }));
            const record = await db.get('pettyCashProjects', 'project');
            expect(record).toMatchObject({ lastMovementRecordNumber: 82, nextRecordNumber: 90, officialProjectId: 'PRJ-real' });
            const queue = await db.getAll('pettyCashOutbox');
            if (mode === 'none') expect(queue).toEqual([]);
            else expect(queue.find(entry => entry.col === 'projects').data).toEqual(record);
            expect(allocatePettyCashRecordNumber(record, [])).toBe(83);
        } finally { auth.currentUser = previous; }
    });
    test.each([undefined, -1, 1.5, 'invalid', 0])('invalid incoming counter %s cannot lower valid mark', async counter => {
        await db.update('pettyCashProjects', { id: 'project', lastMovementRecordNumber: 82, updatedAt: 100 });
        await save(PettyCashStore.prepareLocalRestore({ ...incoming, projects: [{ id: 'project', lastMovementRecordNumber: counter, updatedAt: 200 }] }));
        expect((await db.get('pettyCashProjects', 'project')).lastMovementRecordNumber).toBe(82);
    });
    test('newer valid counter survives the older local mark', async () => {
        await db.update('pettyCashProjects', { id: 'project', lastMovementRecordNumber: 82, updatedAt: 100 });
        await save(PettyCashStore.prepareLocalRestore({ ...incoming, projects: [{ id: 'project', lastMovementRecordNumber: 100, updatedAt: 200 }] }));
        expect((await db.get('pettyCashProjects', 'project')).lastMovementRecordNumber).toBe(100);
    });
});
