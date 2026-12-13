import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { pauseCloudDownload, resumeCloudDownload } from '../modules/services/SyncPauseService.js';
import FirebaseService from '../modules/services/FirebaseService.js';
import indexedDB from '../modules/services/IndexedDBService.js';
import { auth } from '../modules/data/firebase.js';
import { stateManager } from '../modules/core/AppState.js';
import { ensureAttendanceRange } from '../modules/services/PersistenceService.js';

const start = '2026-12-01';
const end = '2026-12-02';
const partial = { key: 'e-' + start, employeeId: 'e', date: start, present: true, hoursWorked: 8 };

test('an authenticated date change rejects a local partial range when the server fails', async () => {
    const original = stateManager.getState().attendance;
    const user = auth.currentUser;
    auth.currentUser = { uid: 'A' };
    indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([partial]);
    FirebaseService.getAttendanceRange.mockRejectedValueOnce(new Error('Servidor inaccesible'));
    try {
        await expect(ensureAttendanceRange(start, end, { requireComplete: true })).rejects.toThrow('Servidor inaccesible');
        expect(stateManager.getState().attendance).toBe(original);
        expect(FirebaseService.getAttendanceRange).toHaveBeenLastCalledWith(start, end, { requireComplete: true });
    } finally {
        auth.currentUser = user;
    }
});

test('a device without an account can navigate with its local IndexedDB data', async () => {
    const user = auth.currentUser;
    const original = stateManager.getState().attendance;
    auth.currentUser = null;
    indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([partial]);
    try {
        await expect(ensureAttendanceRange(start, end, { requireComplete: true }))
            .resolves.toMatchObject({ count: 1 });
        expect(stateManager.getState().attendance[partial.key]).toMatchObject({ hoursWorked: 8, present: true });
    } finally {
        auth.currentUser = user;
        stateManager.silentSetState({ attendance: original });
    }
});


test('download pause permits reading local history and a same-range read revalidates after resume', async () => {
    const original = stateManager.getState().attendance;
    const user = auth.currentUser;
    auth.currentUser = { uid: 'A' };
    FirebaseService.getAttendanceRange.mockClear();
    indexedDB.getAttendanceByDateRange.mockResolvedValue([partial]);
    try {
        await pauseCloudDownload();
        await expect(ensureAttendanceRange(start, end, { requireComplete: true })).resolves.toMatchObject({ count: 1 });
        expect(FirebaseService.getAttendanceRange).not.toHaveBeenCalled();
        expect(stateManager.getState().attendance[partial.key]).toMatchObject({ hoursWorked: 8 });
        await resumeCloudDownload();
        FirebaseService.getAttendanceRange.mockResolvedValueOnce({});
        await expect(ensureAttendanceRange(start, end, { requireComplete: true })).resolves.toMatchObject({ count: 1 });
        expect(FirebaseService.getAttendanceRange).toHaveBeenCalledWith(start, end, { requireComplete: true });
    } finally {
        await resumeCloudDownload();
        indexedDB.getAttendanceByDateRange.mockReset();
        auth.currentUser = user;
        stateManager.silentSetState({ attendance: original });
    }
});

test('a cloud response started before a pause is rejected even if the download resumes before it arrives', async () => {
    const original = stateManager.getState().attendance;
    const user = auth.currentUser;
    auth.currentUser = { uid: 'A' };
    let resolveRead;
    let signalStarted;
    const started = new Promise(resolve => { signalStarted = resolve; });
    FirebaseService.getAttendanceRange.mockImplementationOnce(() => {
        signalStarted();
        return new Promise(resolve => { resolveRead = resolve; });
    });
    indexedDB.getAttendanceByDateRange.mockResolvedValueOnce([]);
    try {
        const load = ensureAttendanceRange(start, end, { requireComplete: true });
        await started;
        await pauseCloudDownload();
        await resumeCloudDownload();
        resolveRead({ [partial.key]: partial });
        await expect(load).rejects.toThrow('Cambió el contexto');
        expect(stateManager.getState().attendance).toBe(original);
    } finally {
        await resumeCloudDownload();
        auth.currentUser = user;
    }
});


test('the real IndexedDB transaction preserves a newer edit and rolls back every put on failure', async () => {
    const db = new IndexedDBService('attendance-range-atomic-' + Math.random());
    const originalClone = globalThis.structuredClone;
    if (!originalClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
    const newer = { ...partial, updatedAt: 200, hoursWorked: 10, overtimeHours: 2, notes: 'nota' };
    const stale = { ...partial, updatedAt: 100 };
    const second = { ...partial, key: 'second-' + start, employeeId: 'second' };
    try {
        await db.update('attendance', newer);
        await expect(db.mergeAttendanceRange([stale], (stored, incoming) =>
            stored.updatedAt > incoming.updatedAt ? stored : incoming, () => true)).resolves.toEqual([newer]);
        await expect(db.mergeAttendanceRange([stale, second], (_, incoming) => {
            if (incoming.key === second.key) throw new Error('second record failed');
            return incoming;
        }, () => true)).rejects.toThrow('second record failed');
        expect(await db.getAttendanceByDateRange(start, end)).toEqual([newer]);
    } finally {
        db.db?.close();
        globalThis.structuredClone = originalClone;
    }
});
