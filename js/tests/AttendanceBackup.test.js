import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { readAttendanceForBackup } from '../modules/services/AttendanceBackup.js';
import { buildProjectBackupManifest } from '../modules/services/ProjectBackupManifest.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));

const oldKey = 'A-2020-03-18', activeKey = 'A-2026-12-12', erasedKey = 'B-2021-05-04';

test('recupera de IndexedDB el historial de todas las obras sin reactivar la caché ni perder cambios locales', async () => {
    const db = new IndexedDBService('attendance-backup-' + Math.random());
    await db.init();
    try {
        const old = { employeeId: 'A', projectId: 'uno', date: '2020-03-18', present: true, hoursWorked: 8,
            notes: 'Turno anterior', selectedPosition: 'obra', positionReviewKey: 'confirmada', updatedAt: 10 };
        const active = { employeeId: 'A', projectId: 'uno', date: '2026-12-12', present: true, hoursWorked: 7, updatedAt: 20 };
        const removed = { employeeId: 'B', projectId: 'dos', date: '2021-05-04', present: false, deletedAt: 40, updatedAt: 40 };
        const state = { useIndexedDB: true, attendance: { [activeKey]: active, [erasedKey]: { ...removed, present: true, deletedAt: null, updatedAt: 13 } } };
        const before = JSON.stringify(state);
        await db.batchUpdate('attendance', [
            { key: oldKey, ...old, recoveryProtected: true, lastAccessed: 2 },
            { key: activeKey, ...active, hoursWorked: 2, updatedAt: 8, notes: 'Nota más reciente', noteUpdatedAt: 27 },
            { key: erasedKey, ...removed }
        ]);
        const attendance = await readAttendanceForBackup(db, state);
        expect(attendance).toEqual({
            [oldKey]: old,
            [activeKey]: { ...active, notes: 'Nota más reciente', noteUpdatedAt: 27 },
            [erasedKey]: removed
        });
        const manifest = buildProjectBackupManifest({ attendance, defaultProjectId: 'uno' });
        expect(manifest.counts.attendance).toMatchObject({ total: 3, perProject: { uno: 2, dos: 1 } });
        expect(JSON.stringify(state)).toBe(before);
        expect((await db.getAll('attendance')).find(row => row.key === oldKey)).toMatchObject({ recoveryProtected: true, lastAccessed: 2 });
    } finally {
        db.db?.close();
    }
});

test('en modo sin IndexedDB exporta solo el conjunto activo, sin mezclar registros de una instalación anterior', async () => {
    const db = { getAll: jest.fn() };
    const state = { useIndexedDB: false, attendance: { [activeKey]: { hoursWorked: 6 } } };
    expect(await readAttendanceForBackup(db, state)).toEqual(state.attendance);
    expect(db.getAll).not.toHaveBeenCalled();
});

test('una lectura fallida o un registro sin clave impiden guardar una copia incompleta', async () => {
    const state = { useIndexedDB: true, attendance: {} };
    const db = { getAll: jest.fn().mockRejectedValueOnce(new Error('lectura interrumpida')).mockResolvedValueOnce(null)
        .mockResolvedValueOnce([{ employeeId: 'A' }]) };
    await expect(readAttendanceForBackup(db, state)).rejects.toThrow('lectura interrumpida');
    await expect(readAttendanceForBackup(db, state)).rejects.toThrow('historial');
    await expect(readAttendanceForBackup(db, state)).rejects.toThrow('clave');
});
