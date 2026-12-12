import { buildAttendanceCardPeriodMetrics, createAttendanceCardMetricsCache, prepareCardMetricsContext } from '../modules/features/attendance/AttendanceCardMetrics.js';

function fixture() {
    const employee = { id: 'e1', positions: ['p1'], active: true };
    const record = { present: true, hoursWorked: 8, positionHours: [{ positionId: 'p1', hours: 8, overtimeHours: 2 }], notes: 'Inicial' };
    const args = { employee, selectedDate: new Date(2026, 4, 8), today: new Date(2026, 4, 10),
        attendance: { 'e1-2026-05-08': record }, positions: [{ id: 'p1', workingDays: [1, 2, 3, 4, 5] }],
        settings: { regularHoursPerDay: 8, holidays: [], payPeriod: { periodStart: '2026-05-01', periodLength: 15 } },
        dayHoursConfig: {}, scopeKey: 'project1' };
    const compute = jest.fn(buildAttendanceCardPeriodMetrics);
    const cache = createAttendanceCardMetricsCache(compute);
    const read = () => {
        const result = cache.get(prepareCardMetricsContext(args), employee);
        expect(result).toEqual(buildAttendanceCardPeriodMetrics(args));
        return result;
    };
    return { args, employee, record, compute, read };
}

test('cache hits omit irrelevant touches; only changed inputs recompute', () => {
    const { record, compute, read } = fixture();
    const first = read();
    record.lastAccessed = 123;
    expect(read()).toBe(first);
    expect(compute).toHaveBeenCalledTimes(1);
    record.hoursWorked = 4;
    expect(read()).not.toBe(first);
    expect(compute).toHaveBeenCalledTimes(2);
});

test('in-place mutations preserve pure metric parity without timestamps', () => {
    const { args, employee, record, read } = fixture();
    read();
    for (const mutate of [
        () => { record.positionHours[0].overtimeHours = 4; },
        () => { record.overtimeHours = null; },
        () => { delete record.overtimeHours; },
        () => { record.notes = 'Cambio'; },
        () => { record.present = false; },
        () => { record.deletedAt = 1; },
        () => { employee.statusHistory = [{ date: '2026-05-05', active: false }]; },
        () => { employee.statusHistory[0].active = true; },
        () => { employee.customWorkingDays = { p1: [1, 2] }; },
        () => { delete employee.customWorkingDays; args.positions[0].workingDays = [1, 2, 5]; },
        () => { args.settings.holidays.push('2026-05-08'); },
        () => { args.settings.regularHoursPerDay = 10; },
        () => { args.dayHoursConfig['2026-05-04'] = null; },
        () => { delete args.dayHoursConfig['2026-05-04']; },
        () => { args.selectedDate = new Date(2026, 4, 15); },
        () => { args.today = new Date(2026, 4, 11); },
        () => { args.settings.payPeriod.periodLength = 7; }
    ]) { mutate(); read(); }
});

test('scope and attendance replacement invalidate even equal inputs', () => {
    const { args, compute, read } = fixture();
    const first = read();
    args.scopeKey = 'project2';
    expect(read()).not.toBe(first);
    args.attendance = { ...args.attendance };
    read();
    expect(compute).toHaveBeenCalledTimes(3);
});
