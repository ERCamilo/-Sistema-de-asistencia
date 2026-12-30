import { reconcileCloudFromLocal } from '../modules/services/CloudReconcile.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { openCloudReconcileModal } from '../modules/ui/CloudReconcileModal.js';
import { auth, runTransaction } from '../modules/data/firebase.js';

const local = [{ id: 'local' }];
const orphan = { id: 'orphan', updatedAt: 1, loans: [] };
function repo(cloud = [orphan]) {
    return {
        loadAll: jest.fn(async () => cloud),
        deleteOne: jest.fn(async () => {}),
        deleteConfirmed: jest.fn(async () => true),
        saveMany: jest.fn(async list => ({ written: list.length, saved: list }))
    };
}
const notify = () => ({ error: jest.fn(), success: jest.fn(), info: jest.fn() });

test('same ID with new loan after confirmation aborts before any writes', async () => {
    const repository = repo([{ ...orphan, loans: [{ id: 'new' }] }]);
    const result = await reconcileCloudFromLocal(local, {
        repository, allowedDeleteIds: [orphan.id], confirmedOrphans: [orphan],
        abortOnDrift: true
    });
    expect(result).toMatchObject({ aborted: true, reason: 'cloud-drift' });
    expect(repository.deleteOne).not.toHaveBeenCalled();
    expect(repository.deleteConfirmed).not.toHaveBeenCalled();
    expect(repository.saveMany).not.toHaveBeenCalled();
});

test('partial saveMany records error and credits only saved employees', async () => {
    const repository = repo([]);
    const onUploaded = jest.fn();
    repository.saveMany.mockResolvedValue({ written: 1, saved: local });
    const result = await reconcileCloudFromLocal([...local, { id: 'missing' }], { repository, onUploaded });
    expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'saveMany', ids: ['missing'] })]));
    expect(onUploaded).toHaveBeenCalledWith(local);
});

test('guarded delete checks the actual Firestore transaction, not just preview', async () => {
    const previous = auth.currentUser;
    auth.currentUser = { uid: 'account-a' };
    const remove = jest.fn();
    runTransaction.mockImplementationOnce(async (_db, action) => action({
        get: async () => ({ exists: () => true, data: () => ({ ...orphan, loans: [{ id: 'new' }] }) }),
        delete: remove
    }));
    try {
        await expect(EmployeeRepository.deleteConfirmed(orphan, { expectedUid: 'account-a' })).rejects.toMatchObject({ code: 'failed-precondition' });
        expect(remove).not.toHaveBeenCalled();
    } finally { auth.currentUser = previous; }
});

test('real modal backup receives cloud-only records and partial upload is not success', async () => {
    const previous = globalThis.createFirebaseSnapshot;
    const snap = jest.fn(async () => 'snapshot-1');
    globalThis.createFirebaseSnapshot = snap;
    const n = notify();
    const repository = repo([orphan]);
    repository.saveMany.mockResolvedValue({ written: 0, saved: [] });
    try {
        const result = await openCloudReconcileModal({
            employees: local, schemaVersion: 2, getUserUid: () => 'account-a',
            loadCloudEmployees: repository.loadAll, confirm: async () => true,
            repository, notify: n, render: jest.fn()
        });
        expect(snap).toHaveBeenCalledWith('pre-restore', 'pre-cloud-reconcile', [...local, orphan]);
        expect(result.status).toBe('partial');
        expect(n.success).not.toHaveBeenCalled();
        expect(n.error).toHaveBeenCalled();
    } finally { globalThis.createFirebaseSnapshot = previous; }
});

test('confirmed unchanged employee is deleted in the transaction; missing doc is not counted', async () => {
    const previous = auth.currentUser;
    auth.currentUser = { uid: 'account-a' };
    const remove = jest.fn();
    try {
        runTransaction.mockImplementationOnce(async (_db, action) => action({
            get: async () => ({ exists: () => true, data: () => ({ loans: [], updatedAt: 1, id: 'orphan' }) }),
            delete: remove
        }));
        await expect(EmployeeRepository.deleteConfirmed(orphan, { expectedUid: 'account-a' })).resolves.toBe(true);
        expect(remove).toHaveBeenCalledTimes(1);
        runTransaction.mockImplementationOnce(async (_db, action) => action({
            get: async () => ({ exists: () => false }), delete: remove
        }));
        await expect(EmployeeRepository.deleteConfirmed(orphan, { expectedUid: 'account-a' })).resolves.toBe(false);
        expect(remove).toHaveBeenCalledTimes(1);
    } finally { auth.currentUser = previous; }
});

test('account changes while transaction reads prevent deletion and subsequent save', async () => {
    const previous = auth.currentUser;
    auth.currentUser = { uid: 'account-a' };
    const remove = jest.fn();
    try {
        runTransaction.mockImplementationOnce(async (_db, action) => action({
            get: async () => {
                auth.currentUser = { uid: 'account-b' };
                return { exists: () => true, data: () => orphan };
            }, delete: remove
        }));
        await expect(EmployeeRepository.deleteConfirmed(orphan, { expectedUid: 'account-a' })).rejects.toMatchObject({ reason: 'scope-changed' });
        expect(remove).not.toHaveBeenCalled();
        await expect(EmployeeRepository.saveOne(local[0], { expectedUid: 'account-a' })).rejects.toMatchObject({ reason: 'scope-changed' });
    } finally { auth.currentUser = previous; }
});

test('change inside guarded delete aborts the remaining deletes and upload', async () => {
    const second = { id: 'second' };
    const repository = repo([orphan, second]);
    repository.deleteConfirmed.mockRejectedValueOnce(Object.assign(new Error('changed'), { reason: 'cloud-drift' }));
    const result = await reconcileCloudFromLocal(local, {
        repository, allowedDeleteIds: ['orphan', 'second'],
        confirmedOrphans: [orphan, second], abortOnDrift: true
    });
    expect(result).toMatchObject({ aborted: true, reason: 'cloud-drift', deleted: [] });
    expect(repository.deleteConfirmed).toHaveBeenCalledTimes(1);
    expect(repository.saveMany).not.toHaveBeenCalled();
});

test('second cloud read fails closed in confirmed mode', async () => {
    const repository = repo(null);
    const result = await reconcileCloudFromLocal(local, {
        repository, allowedDeleteIds: ['orphan'], confirmedOrphans: [orphan], abortOnDrift: true
    });
    expect(result).toMatchObject({ aborted: true, reason: 'cloud-read-error' });
    expect(repository.saveMany).not.toHaveBeenCalled();
});
