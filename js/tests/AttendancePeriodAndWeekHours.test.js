import fs from 'fs';
import path from 'path';
import { state, stateManager } from '../modules/core/AppState.js';
import { changeBaseHours, setDayHours } from '../modules/ui/AttendanceHandlers.js';
import { DateControls, WeekRow, getCheckColor, getPeriodViewDates, usesAttendanceDetailPanel } from '../modules/ui/AttendanceUI.js';
import { computeAttendanceDetailEarnings, resolveAttendanceDetailRange } from '../modules/features/attendance/AttendanceDetailEarnings.js';
import { getActiveDayHours, getActivePayrollSettings, resetActivePayrollSettingsForTests, setActivePayrollConfig } from '../modules/features/payroll/ActivePayrollSettings.js';
import { normalizeRegularHoursPerDay, resolveDailyTargetHours } from '../modules/utils/AttendanceHours.js';
import { getDateKey, parseDate, formatDateShort, isDayHoliday, DateUtils } from '../modules/utils/DateUtils.js';

import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';
import { AttendanceDetailPanel } from '../modules/ui/AttendanceDetailPanel.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { AttendanceDetailCalendar } from '../modules/ui/components/AttendanceDetailCalendar.js';

jest.mock('../modules/features/attendance/AttendanceDetailEarnings.js', () => {
    const original = jest.requireActual('../modules/features/attendance/AttendanceDetailEarnings.js');
    return { ...original, computeAttendanceDetailEarnings: jest.fn(original.computeAttendanceDetailEarnings) };
});
jest.mock('../modules/services/PersistenceService.js', () => ({ saveApplicationData: jest.fn() }));

const source = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const EMP = { id: 'E1', name: 'Ana', number: '1', positions: ['P1'], active: true };
const SALARY = '.detail-finance-stat.salary';
const PAY_PERIOD = { periodStart: '2026-11-04', periodLength: 15 };
const regular = 8;

beforeEach(() => {
    window.innerWidth = 1280;
    Object.assign(stateManager.getState(), {
        selectedDate: '2026-12-06',
        attendanceWeekSpan: 'period',
        viewMode: 'week',
        exportConfig: {},
        dayHoursConfig: { '2026-12-03': 6, '2026-12-11': 5 },
        attendance: {},
        employees: [EMP],
        positions: [{ id: 'P1', name: 'Ayudante', hourlyRate: 100, workingDays: [1, 2, 3, 4, 5, 6] }],
        leaders: []
    });
    Object.assign(stateManager.getState().settings, {
        payPeriod: PAY_PERIOD, regularHoursPerDay: regular, holidays: [], holidayFactor: 2, overtimeFactor: 1
    });
});

function fragment(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content;
}

function drawPanel() {
    return fragment(AttendanceDetailPanel({ formatSalaryDisplay: () => ({}) }));
}

test('el panel calcula el bruto del ciclo consultado, con la fecha local y hasta el día seleccionado', () => {
    const state = stateManager.getState();
    for (const [date, hours] of [['2026-11-05', 8], ['2026-12-04', 6], ['2026-12-05', 7], ['2026-12-06', 2], ['2026-12-07', 8]]) {
        state.attendance['E1-' + date] = { employeeId: 'E1', date, present: true, hoursWorked: hours, selectedPosition: 'P1' };
    }
    const earnings = computeAttendanceDetailEarnings;
    earnings.mockClear();
    const el = drawPanel();
    expect(earnings).toHaveBeenCalledWith(globalThis.state, 'E1', '2026-12-04', '2026-12-06');
    expect(el.querySelector(SALARY + ' .detail-stat-value').textContent)
        .toBe('$' + (1600).toLocaleString('es-DO', {minimumFractionDigits: 2, maximumFractionDigits: 2}));
});

test('Multiobra: el ciclo y el bruto salen de la obra activa', () => {
    const raw = stateManager.getState();
    setProjectsEnabled(true);
    replaceEntityScope({ enabled: true, projectId: 'obra-a', defaultProjectId: 'obra-a' });
    try {
        setActivePayrollConfig({
            projectId: 'obra-a',
            payPeriod: { periodStart: '2026-11-30', periodLength: 7 }
        }, { render: false });
        raw.employees = [{ ...EMP, projectId: 'obra-a' }];
        raw.positions = [{ ...raw.positions[0], projectId: 'obra-a' }];
        raw.attendance = {
            'E1-2026-12-01': { employeeId: 'E1', date: '2026-12-01', projectId: 'obra-a', present: true, hoursWorked: 8, selectedPosition: 'P1' },
            'E1-2026-12-04': { employeeId: 'E1', date: '2026-12-04', projectId: 'obra-b', present: true, hoursWorked: 8, selectedPosition: 'P1' }
        };
        const earnings = computeAttendanceDetailEarnings;
    earnings.mockClear();
        const el = drawPanel();
        expect(earnings).toHaveBeenCalledWith(state, 'E1', '2026-11-30', '2026-12-06');
        expect(el.querySelector(SALARY + ' .detail-stat-value').textContent).toBe('$800.00');
        expect(getPeriodViewDates().dates[0]).toBe('2026-11-30');
    } finally {
        setProjectsEnabled(false);
        resetEntityScope();
        resetActivePayrollSettingsForTests();
    }
});

test('un bruto no disponible se distingue de un bruto verdadero de cero', () => {
    const state = stateManager.getState();
    computeAttendanceDetailEarnings.mockReturnValueOnce({ available: false, gross: 0, breakdown: [] });
    expect(drawPanel()
        .querySelector(SALARY + ' .detail-stat-value').textContent).toBe('—');
    expect(drawPanel().querySelector(SALARY + ' .detail-stat-value').textContent).toBe('$0.00');
});

test('el último bloque de un ciclo de 15 días no modifica las fechas del siguiente ciclo', () => {
    window.innerWidth = 800;
    const raw = stateManager.getState();
    raw.selectedDate = '2026-12-18';
    setDayHours('0');
    expect(raw.dayHoursConfig['2026-12-18']).toBe(0);
    expect(raw.dayHoursConfig['2026-12-17']).toBeUndefined();
    expect(raw.dayHoursConfig['2026-12-19']).toBeUndefined();
});

test('el calendario del panel muestra las mismas fechas del ciclo que el salario', () => {
    const html = AttendanceDetailCalendar({
        employee: EMP, selectedDate: '2026-12-06', payPeriod: PAY_PERIOD
    });
    const dates = [...fragment(html).querySelectorAll('[data-cv-date]')].map(el => el.dataset.cvDate);
    expect(dates).toHaveLength(15);
    expect(dates[0]).toBe('2026-12-04');
    expect(dates[14]).toBe('2026-12-18');
});

function installWeekCheckHandler() {
    const start = source.indexOf('window.handleWeekCheck =');
    const end = source.indexOf('// Mantener función antigua por compatibilidad', start);
    const save = jest.fn();
    const dependencies = {
        state, stateManager, saveScrollPosition: jest.fn(), parseDate, isDayHoliday,
        getActiveDayHours, getActivePayrollSettings, resolveDailyTargetHours,
        debug: { log() {} }, attendanceNoteFields: () => ({}), stampAttendanceWrite: record => record,
        invalidateEmployeeStats: jest.fn(), buildAttendanceIndex: jest.fn(), attendanceUndoOptions: saveOptions => ({ saveOptions }), UndoManager: { push: jest.fn() },
        saveApplicationData: save
    };
    const checkStart = source.indexOf('function buildAttendanceCheck');
    const checkEnd = source.indexOf('function refreshAttendanceCheck', checkStart);
    const runtime = { peekEntityScope: () => ({ enabled: false }), ...dependencies, getDayHours: jest.fn(), refreshAttendanceCheck: jest.fn() };
    new Function(...Object.keys(runtime), source.slice(checkStart, checkEnd) + source.slice(start, end))(...Object.values(runtime));

    return save;
}

describe('del selector a todas las celdas visibles', () => {
    const MONTH_PERIOD = { periodStart: '2026-11-04', periodLength: 31 };

    test.each([
        ['1 semana sin nómina', 1280, '1', '2026-12-06', null, '2026-11-30', '2026-12-06', 7],
        ['2 semanas sin nómina', 1280, '2', '2026-12-06', null, '2026-11-30', '2026-12-13', 14],
        ['3 semanas cruzando el año', 1280, '3', '2026-12-30', null, '2026-12-28', '2027-01-17', 21],
        ['modo período sin configuración', 1280, 'period', '2026-12-06', null, '2026-11-30', '2026-12-06', 7],
        ['ciclo anterior al inicio configurado', 1280, 'period', '2026-10-30', PAY_PERIOD, '2026-10-20', '2026-11-03', 15],
        ['ciclo posterior a la configuración', 1280, 'period', '2026-12-06', PAY_PERIOD, '2026-12-04', '2026-12-18', 15],
        ['ciclo de otro año', 1280, 'period', '2027-01-07', PAY_PERIOD, '2027-01-03', '2027-01-17', 15],
        ['primera página mensual', 1280, 'period', '2026-11-07', MONTH_PERIOD, '2026-11-04', '2026-11-24', 21],
        ['última página mensual', 1280, 'period', '2026-12-01', MONTH_PERIOD, '2026-11-25', '2026-12-04', 10],
        ['móvil, semana intermedia', 390, 'period', '2026-12-12', PAY_PERIOD, '2026-12-11', '2026-12-17', 7],
        ['móvil, último día de un ciclo', 390, 'period', '2026-12-18', PAY_PERIOD, '2026-12-18', '2026-12-18', 1]
    ])('%s (%dpx): todas las celdas guardan sus horas', (_label, width, span, selected, payPeriod, first, last, count) => {
        window.innerWidth = width;
        const raw = stateManager.getState();
        raw.selectedDate = selected;
        raw.attendanceWeekSpan = span;
        raw.settings.payPeriod = payPeriod;
        const before = DateUtils.addDays(first, -1);
        const after = DateUtils.addDays(last, 1);
        raw.dayHoursConfig = { [before]: 6, [after]: 5 };
        const save = installWeekCheckHandler();
        const root = document.createElement('div');
        const dates = getPeriodViewDates().dates;
        document.body.append(root);
        try {
            root.innerHTML = DateControls() + '<table><tbody>' + WeekRow(EMP, dates) + '</tbody></table>';
            const cells = [...root.querySelectorAll('[data-att-action="handle-week-check"]')];
            expect(cells).toHaveLength(count);
            expect(cells[0].dataset.dateKey).toBe(first);
            expect(cells[count - 1].dataset.dateKey).toBe(last);

            const step = value => root.querySelector(`[data-att-action="change-base-hours"][data-value="${value}"]`).click();
            step('0.5');
            step('0.5');
            step('-0.5');
            expect(fragment(DateControls()).querySelector('.stepper-value').textContent).toBe('8.5h');
            expect(raw.dayHoursConfig).toEqual({
                [before]: 6, [after]: 5,
                ...Object.fromEntries(cells.map(cell => [cell.dataset.dateKey, 8.5]))
            });

            for (const cell of cells) {
                const { dateKey } = cell.dataset;
                cell.click();
                expect(raw.attendance['E1-' + dateKey]).toMatchObject({ date: dateKey, present: true, hoursWorked: 8.5 });
                expect(save).toHaveBeenLastCalledWith({ dateKey, afterPaint: true, attendanceScope: { enabled: false } });
            }
            expect(Object.keys(raw.attendance)).toHaveLength(count);
            root.innerHTML = '<table><tbody>' + WeekRow(EMP, dates) + '</tbody></table>';
            expect([...root.querySelectorAll('.hours-badge')].map(el => el.textContent)).toEqual(Array(count).fill('8.5h'));
        } finally {
            root.remove();
            delete window.handleWeekCheck;
        }
    });

    test('Multiobra: guarda las 21 fechas en la configuración de la obra activa', async () => {
        const raw = stateManager.getState();
        const projectId = 'PRJ-activa-0001';
        const config = {
            projectId, regularHoursPerDay: 8, updatedAt: 1,
            payPeriod: MONTH_PERIOD, dayHours: { '2026-11-25': 6 }
        };
        const legacy = { ...raw.dayHoursConfig };
        raw.selectedDate = '2026-11-07';
        setProjectsEnabled(true);
        replaceEntityScope({ enabled: true, projectId, defaultProjectId: projectId });
        setActivePayrollConfig(config, { render: false });
        const read = jest.spyOn(indexedDBService, 'get').mockResolvedValueOnce(config);
        const write = jest.spyOn(indexedDBService, 'update').mockClear();
        let onSaved;
        const saved = new Promise(resolve => {
            onSaved = event => resolve(event.detail.config);
            window.addEventListener('payroll-config:changed', onSaved, { once: true });
        });
        try {
            changeBaseHours(0.5);
            const updated = await saved;
            const visible = Array.from({ length: 21 }, (_, i) => DateUtils.addDays('2026-11-04', i));
            expect(updated.projectId).toBe(projectId);
            expect(updated.dayHours).toEqual({
                '2026-11-25': 6, ...Object.fromEntries(visible.map(date => [date, 8.5]))
            });
            expect(write).toHaveBeenCalledTimes(1);
            expect(raw.dayHoursConfig).toEqual(legacy);
            expect(visible.map(date => getActiveDayHours(state)[date])).toEqual(Array(21).fill(8.5));
        } finally {
            window.removeEventListener('payroll-config:changed', onSaved);
            read.mockRestore();
            write.mockClear();
            setProjectsEnabled(false);
            resetEntityScope();
            resetActivePayrollSettingsForTests();
        }
    });

    test('un día con jornada especial conserva su diferencia y uno ya marcado conserva sus horas', () => {
        const raw = stateManager.getState();
        raw.attendanceWeekSpan = '2';
        raw.dayHoursConfig = { '2026-12-11': 5 };
        raw.attendance = { 'E1-2026-12-11': { date: '2026-12-11', present: true, hoursWorked: 3 } };
        changeBaseHours(0.5);
        expect(raw.dayHoursConfig['2026-12-11']).toBe(5.5);
        expect(raw.attendance['E1-2026-12-11'].hoursWorked).toBe(3);
        expect(fragment(DateControls()).querySelector('.stepper-value').textContent).toBe('Varían');
    });
});

test('carga los días visibles y el inicio del ciclo si la tabla está en una página posterior', async () => {
    const raw = stateManager.getState();
    raw.selectedDate = '2026-12-01';
    raw.settings.payPeriod = { periodStart: '2026-11-04', periodLength: 31 };
    raw._currentSubRange = '2026-12-01_2026-12-31';
    const start = source.indexOf('function selectedAttendanceRange(');
    const end = source.indexOf('function resolveNextAttendanceDate(', start);
    const fetchRange = jest.fn();
    const deps = {
        createAttendanceSubscription: () => ({ covers: () => false }),
        isDownloadPaused: () => false, attendanceRetentionStart: () => null,
        attendanceDateContext: () => "context", getDownloadPauseRevision: () => 0, HISTORICAL_ACCESS_RETENTION_MS: 1000,
        state, getDateKey, getPeriodViewDates, usesAttendanceDetailPanel,
        resolveAttendanceDetailRange, getActivePayrollSettings, ensureAttendanceRange: fetchRange
    };
    const load = new Function(...Object.keys(deps), source.slice(start, end) + '\nreturn () => _ensureSelectedAttendanceRange(selectedAttendanceRange(state.selectedDate));')(...Object.values(deps));
    await load();
    expect(fetchRange).toHaveBeenCalledWith('2026-11-04', '2026-12-04', { requireComplete: true });
});
