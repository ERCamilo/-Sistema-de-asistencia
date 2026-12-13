import { stateManager, buildAttendanceIndex, state } from '../modules/core/AppState.js';
import { WeekViewTotalsRow, getFilteredEmployeesForWeek, StatsGrid } from '../modules/ui/AttendanceUI.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';

import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { saveApplicationData } from '../modules/services/PersistenceService.js';

const dates = ['2026-12-07', '2026-12-08'];
const raw = stateManager.getState();
const employee = (id, name, number, position, projectId = 'A') =>
    ({ id, name, number, positions: [position], active: true, projectId });
const record = (employeeId, date, hoursWorked, extra = {}) =>
    ({ employeeId, date, hoursWorked, present: true, projectId: 'A', ...extra });
function seed(records) {
    raw.attendance = Object.fromEntries(records.map(r => [r.employeeId + '-' + r.date, r]));
    buildAttendanceIndex();
}
function totals() {
    const view = new DOMParser().parseFromString('<table>' + WeekViewTotalsRow(dates) + '</table>', 'text/html');
    return [...view.querySelectorAll('.att-totals-cell')].map(cell => [
        Number(cell.querySelector('.att-totals-number').textContent),
        Number(cell.querySelector('.att-totals-hours').textContent.replace('h', ''))
    ]);
}
function visible() { return getFilteredEmployeesForWeek(dates).map(e => e.id); }
let previous;
beforeEach(() => {
    previous = { employees: raw.employees, positions: raw.positions, attendance: raw.attendance,
        attendanceByDate: raw.attendanceByDate, filters: raw.filters, settings: raw.settings,
        selectedDate: raw.selectedDate, employeeFilter: raw.employeeFilter };
    raw.employees = [employee('E1', 'Ana', '1', 'P1'), employee('E2', 'Bruno', '2', 'P2'),
        employee('E3', 'Carla', '3', 'P3', 'B')];
    raw.positions = [{ id: 'P1', name: 'Albañil', leaderId: 'L1', projectId: 'A' },
        { id: 'P2', name: 'Pintor', leaderId: 'L2', projectId: 'A' },
        { id: 'P3', name: 'Albañil', leaderId: 'L1', projectId: 'B' }];
    raw.settings = { ...raw.settings, holidays: [] };
    raw.selectedDate = dates[0];
    raw.employeeFilter = null;
    raw.filters = { search: '', leaderId: 'all', position: 'all' };
    replaceEntityScope({ enabled: true, projectId: 'A', defaultProjectId: 'A' });
    seed([record('E1', dates[0], 8), record('E2', dates[0], 6),
        record('E1', dates[1], 0), record('E2', dates[1], 2),
        record('E3', dates[0], 99, { projectId: 'B' })]);
});
afterEach(() => {
    Object.assign(raw, previous);
    resetEntityScope();
    buildAttendanceIndex();
});

test('happy: two visible workers, distinct days, zero hours still count as presence', () => {
    expect(visible()).toEqual(['E1', 'E2']);
    expect(totals()).toEqual([[2, 14], [2, 2]]);
});

test.each(['Ana', '1', 'Albañil'])('search by name, number or position: %s', search => {
    raw.filters = { ...raw.filters, search };
    expect(visible()).toEqual(['E1']);
    expect(totals()).toEqual([[1, 8], [1, 0]]);
});

test('leader filter and clearing filter recover correct totals', () => {
    raw.filters = { ...raw.filters, leaderId: 'L2' };
    expect(visible()).toEqual(['E2']);
    expect(totals()).toEqual([[1, 6], [1, 2]]);
    raw.filters = { ...raw.filters, leaderId: 'all' };
    expect(totals()).toEqual([[2, 14], [2, 2]]);
});

test('combined filters with no matches must show zero in every date', () => {
    raw.filters = { ...raw.filters, search: 'Ana', leaderId: 'L2' };
    expect(visible()).toEqual([]);
    expect(totals()).toEqual([[0, 0], [0, 0]]);
});

test('scope switch: totals must not include any records of another project', () => {
    replaceEntityScope({ enabled: true, projectId: 'B', defaultProjectId: 'A' });
    expect(visible()).toEqual(['E3']);
    expect(totals()).toEqual([[1, 99], [0, 0]]);
});

test('deleted/absent records, out-of-period records and orphan IDs are excluded', () => {
    seed([record('E1', dates[0], 8), record('E2', dates[0], 9, { present: false, deletedAt: 10 }),
        record('E1', dates[1], 7, { deletedAt: 11 }), record('missing', dates[0], 100),
        record('E2', '2026-12-09', 42)]);
    expect(totals()).toEqual([[1, 8], [0, 0]]);
});

test('direct position filter and combined filters match the weekly rows', () => {
    raw.filters = { ...raw.filters, position: 'P2', leaderId: 'L2' };
    expect(visible()).toEqual(['E2']);
    expect(totals()).toEqual([[1, 6], [1, 2]]);
});

test('daily counters reflect the search and keep status choices available', () => {
    raw.filters = { ...raw.filters, search: 'Ana' };
    raw.employeeFilter = 'absent';
    const view = new DOMParser().parseFromString(StatsGrid(), 'text/html');
    expect(Array.from(view.querySelectorAll('[data-att-counter]'), el => el.textContent))
        .toEqual(['1', '0', '8', '0']);
});

test('a deferred save enqueues each date and source project after the active project changes', async () => {
    const session = globalThis.currentUser;
    const previousState = { isDataLoaded: state.isDataLoaded, useIndexedDB: state.useIndexedDB, settings: state.settings };
    const enqueueDaily = jest.spyOn(MainSyncStore, 'enqueueDaily').mockResolvedValue();
    const flush = jest.spyOn(MainSyncStore, 'flush').mockResolvedValue();
    try {
        globalThis.currentUser = { uid: 'run05-test' };
        Object.assign(raw, { isDataLoaded: true, useIndexedDB: false });
        saveApplicationData({ dateKey: dates[0], afterPaint: true });
        saveApplicationData({ dateKey: dates[1], afterPaint: true });
        replaceEntityScope({ enabled: true, projectId: 'B', defaultProjectId: 'A' });
        await saveApplicationData({ dateKey: dates[0], immediate: true, awaitOutboxEnqueue: true });
        expect(enqueueDaily.mock.calls.map(([date, attendance, scope]) =>
            [date, scope.projectId, Object.keys(attendance).sort()])).toEqual([
            [dates[0], 'A', ['E1-' + dates[0], 'E2-' + dates[0]]],
            [dates[1], 'A', ['E1-' + dates[1], 'E2-' + dates[1]]],
            [dates[0], 'B', ['E3-' + dates[0]]]
        ]);
    } finally {
        globalThis.currentUser = session;
        Object.assign(raw, previousState);
        enqueueDaily.mockRestore();
        flush.mockRestore();
    }
});
