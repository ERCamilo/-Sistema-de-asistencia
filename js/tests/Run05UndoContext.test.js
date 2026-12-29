import { readFileSync } from 'node:fs';
import { UndoManager } from '../modules/utils/UndoManager.js';
import {
    captureAttendanceUndo, invalidateAttendanceUndoSession, restoreAttendanceSnapshot, snapshotAttendance
} from '../modules/features/attendance/AttendanceUndoContext.js';
import { beginFullImportIsolation, endFullImportIsolation } from '../modules/services/PersistenceService.js';
import { buildBulkUndoPlan, buildClearVisibleAttendancePlan, buildMarkVisiblePresentPlan } from '../modules/features/attendance/AttendanceBulkActions.js';
import { mergeAttendanceRecords } from '../modules/features/attendance/AttendanceMerge.js';
import { restoreAttendanceWrite, stampAttendanceWrite, tombstoneAttendanceWrite } from '../modules/features/attendance/AttendanceRecordWriter.js';
import { entityInScope, peekEntityScope, replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';

const day = '2026-12-07';
const nextDay = '2026-12-08';
const key = 'e-' + day;
const originalScope = { enabled: true, projectId: 'A', defaultProjectId: 'A' };
const snapshot = { employeeId: 'e', date: day, present: true, hoursWorked: 8, overtimeHours: 2,
    notes: 'Original', positionHours: [{ positionId: 'historical', hours: 8, overtimeHours: 2 }],
    positionAssignments: { historical: { hourlyRate: 90 } }, updatedAt: 1 };
const noop = () => {};
const app = readFileSync('js/app.js', 'utf8');
const persistence = readFileSync('js/modules/services/PersistenceService.js', 'utf8');

function section(source, from, to) {
    return source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
}

function setup(previous = snapshot, scope = originalScope) {
    replaceEntityScope(scope);
    const emp = { id: 'e', name: 'Persona', positions: ['p'], projectId: 'A', active: true };
    const state = { employees: [emp], selectedEmployee: emp, selectedDate: day, attendance: { [key]: snapshotAttendance(previous) } };
    const outbox = new Map();
    const enqueueDaily = jest.fn(async (dateKey, records, owner) => {
        outbox.set(JSON.stringify([owner.projectId, dateKey]), JSON.stringify(records));
    });
    const capture = new Function('state', 'peekEntityScope', 'entityInScope',
        section(persistence, 'function dailySaveRequests', 'function mergeDailySaveRequests')
        + section(persistence, 'function captureDailySnapshots', 'async function _executeSave')
        + 'return captureDailySnapshots;')(state, peekEntityScope, entityInScope);
    const saveApplicationData = jest.fn(options => Promise.all(capture(options).map(snap => enqueueDaily(snap.date, snap.records, snap.scope))));
    const showNotificationFn = jest.fn();
    UndoManager.init({ saveFn: saveApplicationData, renderFn: noop, showNotificationFn });
    const window = {};
    const deps = { window, state, UndoManager, document, saveApplicationData, buildBulkUndoPlan, snapshotAttendance,
        captureAttendanceUndo, restoreAttendanceSnapshot, restoreAttendanceWrite, peekEntityScope, stampAttendanceWrite,
        tombstoneAttendanceWrite, stateManager: { batchSetState: fn => fn() }, closeModal: noop,
        invalidateEmployeeStats: noop, buildAttendanceIndex: noop, getDateKey: date => date, Notification: { error: jest.fn() } };
    const source = section(app, 'function attendanceUndoOptions', '// Inicialización diferida')
        + section(app, 'function readLegacyMultiPosition', '// Remover posición del modal')
        + section(app, 'function commitBulkAttendancePlan', 'window.markVisibleEmployeesPresent');
    const bulk = new Function(...Object.keys(deps), source + 'return commitBulkAttendancePlan;')(...Object.values(deps));
    const clear = () => bulk(buildClearVisibleAttendancePlan({ employees: [emp], attendance: state.attendance, dateKey: day }), 'Limpiar', day);
    const mark = () => bulk(buildMarkVisiblePresentPlan({ employees: [emp], attendance: state.attendance, dateKey: day, dayHours: 8 }), 'Marcar', day);
    return { state, emp, window, clear, mark, enqueueDaily, saveApplicationData, showNotificationFn, outbox };
}

beforeEach(() => {
    jest.useFakeTimers();
    document.body.replaceChildren(...[
        ['input', 'simpleHours', '6'],
        ['input', 'simpleOvertimeHours', '1'],
        ['textarea', 'attendanceNotes', 'Editada']
    ].map(([tag, id, value]) => Object.assign(document.createElement(tag), { id, value })));
});
afterEach(() => {
    UndoManager._dismiss();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    resetEntityScope();
});

test.each(['multi', 'delete', 'clear', 'mark'])('%s restores the original day and worksite through the daily outbox', async action => {
    const previous = action === 'mark' ? { ...snapshot, present: false, deletedAt: 9 } : snapshot;
    const x = setup(previous);
    if (action === 'multi') x.window.saveMultiPosition();
    if (action === 'delete') x.window.deleteCurrentAttendance();
    if (action === 'clear') x.clear();
    if (action === 'mark') x.mark();
    x.state.attendance[key].lastAccessed = 123;
    x.state.selectedDate = nextDay;
    replaceEntityScope({ enabled: true, projectId: 'B', defaultProjectId: 'B' });

    await expect(UndoManager.undo()).resolves.toBe(true);
    expect(x.enqueueDaily).toHaveBeenLastCalledWith(day, { [key]: expect.any(Object) }, originalScope);
    const persisted = JSON.parse(x.outbox.get(JSON.stringify(['A', day])));
    const merged = mergeAttendanceRecords(persisted, { [key]: { ...previous, updatedAt: 1 } });
    expect(merged[key]).toMatchObject({
        projectId: 'A', date: day, notes: snapshot.notes, positionHours: snapshot.positionHours,
        positionAssignments: snapshot.positionAssignments, hoursWorked: 8, overtimeHours: 2,
        present: previous.present, deletedAt: previous.deletedAt ?? null
    });
});

test.each([
    ['session epoch', () => invalidateAttendanceUndoSession()],
    ['dataset replaced', x => { x.state.attendance = JSON.parse(JSON.stringify(x.state.attendance)); }],
    ['record updated', x => { x.state.attendance[key].notes = 'Actualización posterior'; }],
    ['employee moved', x => { x.emp.projectId = 'B'; }],
    ['employee removed', x => { x.state.employees = []; }]
])('undo rejects a stale %s without saving or reporting success', async (_label, change) => {
    const x = setup();
    x.clear();
    change(x);
    const current = JSON.stringify(x.state.attendance);
    x.saveApplicationData.mockClear();
    await expect(UndoManager.undo()).resolves.toBe(false);
    expect(JSON.stringify(x.state.attendance)).toBe(current);
    expect(x.saveApplicationData).not.toHaveBeenCalled();
    expect(x.showNotificationFn).toHaveBeenCalledTimes(1);
    expect(x.showNotificationFn).toHaveBeenCalledWith(expect.stringContaining('No se puede deshacer'), 'warning');
});

test('undo rejects while an import holds the dataset', async () => {
    const x = setup();
    x.clear();
    beginFullImportIsolation();
    try {
        await expect(UndoManager.undo()).resolves.toBe(false);
        expect(x.enqueueDaily).toHaveBeenCalledTimes(1);
    } finally {
        endFullImportIsolation();
    }
});

test('legacy simple save reads the visible inputs and preserves the previous note after undo', async () => {
    const x = setup({ ...snapshot, positionHours: [] });
    x.window.saveMultiPosition();
    expect(x.state.attendance[key]).toMatchObject({ hoursWorked: 6, overtimeHours: 1, notes: 'Editada' });
    await expect(UndoManager.undo()).resolves.toBe(true);
    expect(x.state.attendance[key]).toMatchObject({ projectId: 'A', notes: 'Original', hoursWorked: 8 });
});
