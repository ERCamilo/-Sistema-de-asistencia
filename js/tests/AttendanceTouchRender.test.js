import { state, stateManager, renderOptimizer } from '../modules/core/AppState.js';
import { AttendanceService } from '../modules/features/attendance/AttendanceService.js';
import { planAttendanceEviction, HISTORICAL_ACCESS_RETENTION_MS } from '../modules/services/AttendanceRetentionPolicy.js';

const now = new Date('2026-12-10T12:00:00Z').getTime();
const date = '2024-06-01';
const raw = stateManager.getState();
const service = new AttendanceService(state);
let previous, schedule;
beforeEach(() => {
    previous = { attendance: raw.attendance, render: window.render };
    raw.attendance = {};
    window.render = jest.fn();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    schedule = jest.spyOn(renderOptimizer, 'scheduleRender').mockImplementation(() => {});
});
afterEach(() => {
    raw.attendance = previous.attendance;
    window.render = previous.render;
    jest.restoreAllMocks();
});
function record(id, extra = {}) {
    return { employeeId: id, date, present: true, hoursWorked: 8, updatedAt: 100,
        notes: 'historical', projectId: 'A', ...extra };
}
test.each([0, 1, 24, 140])('reading %i records updates access without scheduling UI', count => {
    for (let i = 0; i < count; i++) raw.attendance['emp-'+i+'-'+date] = record('emp-'+i);
    for (let i = 0; i < count; i++) service.touchRecord('emp-'+i, date);
    for (const entry of Object.values(raw.attendance)) {
        expect(entry.lastAccessed).toBe(now);
        expect(entry.updatedAt).toBe(100);
        expect(entry.hoursWorked).toBe(8);
        expect(entry.notes).toBe('historical');
        expect(entry.projectId).toBe('A');
    }
    expect(schedule).not.toHaveBeenCalled();
});
test('old access is refreshed and retention keeps exactly the touched historical record', () => {
    raw.attendance['A-'+date] = record('A', { lastAccessed: now - HISTORICAL_ACCESS_RETENTION_MS - 1 });
    raw.attendance['B-'+date] = record('B', { projectId: 'B', lastAccessed: 1 });
    service.touchRecord('A', date);
    expect(planAttendanceEviction(raw.attendance, {now}).evictKeys).toEqual(['B-'+date]);
    expect(raw.attendance['B-'+date].lastAccessed).toBe(1);
    expect(schedule).not.toHaveBeenCalled();
});
test('missing key is not created; another date remains untouched', () => {
    const other = '2024-06-02';
    raw.attendance['A-'+other] = {...record('A'), date: other};
    service.touchRecord('A', date);
    expect(Object.keys(raw.attendance)).toEqual(['A-'+other]);
    expect(raw.attendance['A-'+other].lastAccessed).toBeUndefined();
    expect(schedule).not.toHaveBeenCalled();
});
test('repeated access preserves actual latest timestamp without scheduling a render', () => {
    raw.attendance['A-'+date] = record('A');
    service.touchRecord('A', date);
    Date.now.mockReturnValue(now + 1000);
    service.touchRecord('A', date);
    expect(raw.attendance['A-'+date].lastAccessed).toBe(now + 1000);
    expect(schedule).not.toHaveBeenCalled();
});
test('touch inside nested silent batch does not reenable rendering; later real edit still schedules', () => {
    raw.attendance['A-'+date] = record('A');
    stateManager.batchSetState(() => {
        service.touchRecord('A', date);
        expect(stateManager.isSilent()).toBe(true);
        expect(schedule).not.toHaveBeenCalled();
    }, {render:false});
    expect(stateManager.isSilent()).toBe(false);
    state.attendance['A-'+date].hoursWorked = 9;
    expect(schedule).toHaveBeenCalledTimes(1);
});
test('plain state service keeps touch contract', () => {
    const plain = {attendance:{['A-'+date]:record('A')}};
    new AttendanceService(plain).touchRecord('A', date);
    expect(plain.attendance['A-'+date].lastAccessed).toBe(now);
    expect(schedule).not.toHaveBeenCalled();
});
