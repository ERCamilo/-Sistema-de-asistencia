import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { bindAuthOwner, pauseOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));

const oldEmployee = { id: 'old', number: '1' };
const oldCash = { id: 'old-cash', amount: 10 };
const incoming = { projects: [{ id: 'project' }], periods: [{ id: 'period' }], movements: [{ id: 'fresh', amount: 20 }] };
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
