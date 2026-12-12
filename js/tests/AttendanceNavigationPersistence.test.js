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
