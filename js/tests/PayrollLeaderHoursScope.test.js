/**
 * Filtro por líder en la nómina por obra: cada empleado puede entrar con las
 * horas de todos sus puestos o solo con las de los puestos de ese líder.
 */
import 'fake-indexeddb/auto';
import { setProjectsEnabled } from 'actual/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from 'actual/features/projects/EntityProjectScope.js';
import { createDefaultConfig } from 'actual/features/payroll/ProjectPayrollConfig.js';
import { ProjectPayrollUIRuntime } from 'actual/features/payroll/ProjectPayrollUIRuntime.js';
import * as PayrollUI from 'actual/features/payroll/PayrollUI.js';
import { stateManager, state as appState } from 'actual/core/AppState.js';
import { applyPayrollLoanDeductions } from 'actual/features/payroll/PayrollLoans.js';
import { buildPayrollLoansDesktopModel } from 'actual/features/payroll/PayrollLoansDesktop.js';
import { filterPayrollRowsByLeader, limitPayrollRowToPositions } from 'actual/features/payroll/PayrollPreview.js';
import { formatCurrency } from 'actual/utils/Formatters.js';
import { loadWeeklyPositionHandler } from './helpers/weeklyPositionHandler.js';
import { WeekRow } from 'actual/ui/AttendanceUI.js';
import { captureAttendancePositionAssignments } from 'actual/features/employees/EmployeePositionAssignments.js';

const P = 'PRJ-LEADER-HOURS';

describe('limitPayrollRowToPositions', () => {
    const row = {
        _employeeId: 'E1', monto: 1250, _montoBeforeLoans: 1350, _loans: 100, _brutoOriginal: 1000, _bruto: 1000,
        _bonuses: 300, _deductions: 50,
        _bonusDetails: [{ name: 'Bono fijo', type: 'fixed', value: 200, amount: 200 }, { name: 'Bono 10%', type: 'percentage', value: 10, appliedTo: 1000, amount: 100 }],
        _deductionDetails: [{ name: 'Seguro', type: 'fixed', value: 50, amount: 50 }],
        _positionBreakdown: [
            { positionId: 'A', positionName: 'Albañil', days: 3, regularHours: 24, overtimeHours: 2, holidayHours: 0, restDayHours: 0, subtotal: 600 },
            { positionId: 'B', positionName: 'Plomero', days: 2, regularHours: 16, overtimeHours: 0, holidayHours: 0, restDayHours: 0, subtotal: 400 }
        ]
    };

    test('solo deja horas y bruto del puesto; el % se recalcula y lo fijo queda', () => {
        const out = limitPayrollRowToPositions(row, new Set(['A']));
        expect(out).toMatchObject({ _brutoOriginal: 600, _bonuses: 260, _deductions: 50, _loans: 100, _totalHours: 26, _regularHours: 24, _overtimeHours: 2 });
        expect(out._bonusDetails[1]).toMatchObject({ amount: 60, appliedTo: 600 });
        expect(out.monto).toBe(1250 - 400 - 40); // −400 de bruto, −40 del bono porcentual
        expect(out._leaderExcludedPositions).toEqual([{ positionId: 'B', positionName: 'Plomero', days: 2, hours: 16, subtotal: 400 }]);
    });

    test('todos sus puestos del líder: la fila no cambia; ninguno: queda fuera', () => {
        expect(limitPayrollRowToPositions(row, new Set(['A', 'B']))).toBe(row);
        expect(limitPayrollRowToPositions(row, new Set(['C']))).toBeNull();
    });

    test('sin horas en el período va con el líder de su puesto asignado', () => {
        const positions = [{ id: 'A', leaderId: 'L1' }, { id: 'B', leaderId: 'L2' }];
        const employees = [{ id: 'Z', positions: ['B'] }];
        const rows = [{ _employeeId: 'Z', _positionBreakdown: [], _loans: 300 }];
        expect(filterPayrollRowsByLeader(rows, { leaderId: 'L1', positions, employees, hoursScope: 'leader' })).toHaveLength(0);
        expect(filterPayrollRowsByLeader(rows, { leaderId: 'L2', positions, employees, hoursScope: 'leader' })).toHaveLength(1);
    });
});

describe('nómina por obra: horas de todos los puestos o solo los del líder', () => {
    let runtime;
    let clipboard;

    beforeEach(async () => {
        document.body.innerHTML = '';
        localStorage.clear();
        resetEntityScope();
        setProjectsEnabled(true);
        window.PayrollUI = PayrollUI;
        const day = (employeeId, date, positionId) => ({
            employeeId, date, present: true, hoursWorked: 8, overtimeHours: 0, projectId: P, selectedPosition: positionId, positionId
        });
        stateManager.setState({
            employees: [
                { id: 'E1', number: '001', name: 'Ana Uno', projectId: P, active: true, positions: ['POS-1', 'POS-2'], bonuses: [], deductions: [] },
                { id: 'E2', number: '002', name: 'Beto Dos', projectId: P, active: true, positions: ['POS-2'], bonuses: [], deductions: [] }
            ],
            positions: [
                { id: 'POS-1', name: 'Albañil', projectId: P, hourlyRate: 100, leaderId: 'L1', workingDays: [0, 1, 2, 3, 4, 5, 6] },
                { id: 'POS-2', name: 'Plomero', projectId: P, hourlyRate: 100, leaderId: 'L2', workingDays: [0, 1, 2, 3, 4, 5, 6] }
            ],
            leaders: [
                { id: 'L1', name: 'Líder Uno', active: true, projectId: P },
                { id: 'L2', name: 'Líder Dos', active: true, projectId: P }
            ],
            attendance: {
                'E1-2026-03-05': day('E1', '2026-03-05', 'POS-1'),
                'E1-2026-03-06': day('E1', '2026-03-06', 'POS-2'),
                'E2-2026-03-05': day('E2', '2026-03-05', 'POS-2')
            },
            settings: {
                companyName: 'SA', regularHoursPerDay: 8, overtimeFactor: 1.5, holidayFactor: 2, restDayFactor: 1.75,
                holidays: [], payPeriod: { periodStart: '2026-03-01', periodLength: 15, payDay: '2026-03-15' }, defaultDeductionPercentage: 0
            },
            exportConfig: { leaderFilter: 'all', rememberedGlobalsHydrated: true, bonuses: [], deductions: [], periodStart: '2026-03-01', periodEnd: '2026-03-15' },
            payrollViewMode: 'generator'
        });
        const state = appState;
        const listeners = new Set();
        const projectContext = { subscribe: l => { listeners.add(l); return () => listeners.delete(l); } };
        const configs = new Map([[P, { ...createDefaultConfig(P), payPeriod: state.settings.payPeriod, regularHoursPerDay: 8, projectId: P }]]);
        runtime = new ProjectPayrollUIRuntime({
            state,
            configStore: { getConfig: jest.fn(async id => configs.get(id)), putConfig: jest.fn(async c => c) },
            projectContext
        });
        PayrollUI.init({ state, services: { payroll: {}, payrollRuntime: runtime }, render: jest.fn() });
        replaceEntityScope({ enabled: true, projectId: P, defaultProjectId: P });
        for (const l of listeners) l({ previousProjectId: null, projectId: P });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        clipboard = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { clipboard.push(JSON.parse(t)); } } });
    });

    afterEach(() => {
        document.body.innerHTML = '';
        document.body.style.overflow = '';
        runtime?.dispose?.();
        resetEntityScope();
        setProjectsEnabled(false);
    });

    const exported = async () => { PayrollUI.copyExportJSON(); await Promise.resolve(); return clipboard.at(-1); };
    const net = rows => rows.reduce((sum, row) => sum + Number(row.monto ?? row.amount ?? row.neto ?? 0), 0);
    async function exportedPdf() {
        const previous = window.jspdf;
        const doc = {
            internal: { pageSize: { getWidth: () => 210, getHeight: () => 297 }, getNumberOfPages: () => 1 },
            setFillColor: jest.fn(), rect: jest.fn(), setFontSize: jest.fn(), setFont: jest.fn(),
            setTextColor: jest.fn(), text: jest.fn(), autoTable: jest.fn(), lastAutoTable: { finalY: 60 }, save: jest.fn()
        };
        try {
            window.jspdf = { jsPDF: jest.fn(() => doc) };
            window.jspdf.jsPDF.API = { autoTable: jest.fn() };
            await PayrollUI.exportPayrollPDF();
            expect(doc.save).toHaveBeenCalled();
            return doc;
        } finally { window.jspdf = previous; }
    }

    test('unresolved historical position with hours blocks scoped payment and exports until resolved', async () => {
        stateManager.batchSetState(raw => {
            raw.attendance['E1-2026-03-05'].selectedPosition = 'historical-missing';
            raw.attendance['E1-2026-03-05'].positionHours = [
                { positionId: 'POS-1', hours: 3 }, { positionId: 'historical-missing', hours: 5 }
            ];
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        expect(runtime.getCurrentView().previewRows.find(row => row._employeeId === 'E1')._brutoOriginal).toBe(1100);
        PayrollUI.setPayrollGuideStep('review');
        const host = document.createElement('div');
        host.innerHTML = PayrollUI.PayrollTab();
        const previous = window.showNotification;
        window.showNotification = jest.fn();
        try {
            PayrollUI.copyExportJSON();
            expect(clipboard).toHaveLength(0);
            expect(window.showNotification).toHaveBeenCalledWith(expect.stringContaining('puesto'), 'warning');
            expect(host.querySelector('[data-payroll-historical-position-warning]').textContent).toContain('histórico');
            expect(host.querySelector('[data-payroll-action="open-payroll-closure"]').disabled).toBe(true);
            PayrollUI.togglePayrollPaidConfirmation(true);
            expect(appState.exportConfig.payrollPaidConfirmation).toBeFalsy();
            await PayrollUI.openPayrollClosure();
            expect(appState.attendance['E1-2026-03-05'].positionHours[1]).toEqual({ positionId: 'historical-missing', hours: 5 });
            stateManager.batchSetState(raw => {
                raw.positions.push({ id: 'historical-missing', projectId: P, name: 'Puesto recuperado', hourlyRate: 100, workingDays: [0,1,2,3,4,5,6] });
            });
            await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
            expect(runtime.getCurrentView().previewRows.find(row => row._employeeId === 'E1')._brutoOriginal).toBe(1600);
            expect(await exported()).toBeDefined();
        } finally { window.showNotification = previous; }
    });

    test('historical warning respects the period, project, tombstones and recorded terms', async () => {
        stateManager.batchSetState(raw => {
            const record = (date, overrides = {}) => ({ employeeId: 'E1', date, projectId: P,
                present: true, selectedPosition: 'missing', hoursWorked: 8, ...overrides });
            raw.attendance['E1-2026-02-01'] = record('2026-02-01');
            raw.attendance['E1-2026-03-07'] = record('2026-03-07', { projectId: 'OTHER' });
            raw.attendance['E1-2026-03-08'] = record('2026-03-08', { deletedAt: 10 });
            raw.attendance['E1-2026-03-09'] = record('2026-03-09', { hoursWorked: 0 });
            raw.attendance['E1-2026-03-10'] = record('2026-03-10', { positionAssignments: {
                missing: { schemaVersion: 1, positionId: 'missing', positionName: 'Histórico', hourlyRate: 100,
                    workLeaderId: 'L1', payerLeaderId: 'L1', workingDays: [0,1,2,3,4,5,6] }
            }});
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        const host = document.createElement('div');
        host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelector('[data-payroll-historical-position-warning]')).toBeNull();
        expect(await exported()).toBeDefined();
    });

    async function configureLoan() {
        stateManager.batchSetState(raw => {
            raw.employees[0].positionAssignments = {
                'POS-1': { workLeaderId: 'L1', isLoanPosition: false },
                'POS-2': { workLeaderId: 'L2', isLoanPosition: true, payerLeaderId: 'L1' }
            };
            for (const [key, record] of Object.entries(raw.attendance)) {
                raw.attendance[key] = captureAttendancePositionAssignments(record, raw);
            }
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
    }

    test('leader filtering uses the individual team without moving coworkers or following the catalogue', async () => {
        stateManager.batchSetState(raw => {
            raw.leaders.push({ id: 'L3', name: 'Líder individual', projectId: P, active: true });
            raw.employees[0].positionAssignments = {
                'POS-1': { workLeaderId: 'L3', isLoanPosition: false },
                'POS-2': { workLeaderId: 'L3', isLoanPosition: false }
            };
            for (const [key, record] of Object.entries(raw.attendance)) {
                raw.attendance[key] = captureAttendancePositionAssignments(record, raw);
            }
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        PayrollUI.setPayrollGuideStep('review');
        PayrollUI.setLeaderFilter('L3');
        const host = document.createElement('div');host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelector('#payroll-scoped-leader-filter').value).toBe('L3');
        expect((await exported()).map(employee => employee.sourceEmployeeId)).toEqual(['E1']);
        expect(net(await exported())).toBe(1600);
        PayrollUI.setLeaderFilter('L1');
        expect(await exported()).toEqual([]);
        PayrollUI.setLeaderFilter('L2');
        expect((await exported()).map(employee => employee.sourceEmployeeId)).toEqual(['E2']);
        expect(net(await exported())).toBe(800);
        PayrollUI.setLeaderFilter('all');
        expect(net(await exported())).toBe(2400);
    });

    test('configured loan positions obey both hours modes in the table and export without moving the payer', async () => {
        await configureLoan();
        const source = JSON.stringify(runtime.getCurrentView().previewRows);
        PayrollUI.setPayrollGuideStep('review');
        PayrollUI.setLeaderFilter('L1');
        const all = await exported();
        expect(all[0]).toMatchObject({ sourceEmployeeId: 'E1', bruto: 1600, monto: 1600, workDays: { total: 2 } });
        PayrollUI.setLeaderHoursScope('leader');
        const onlyTeam = await exported();
        expect(onlyTeam[0]).toMatchObject({ sourceEmployeeId: 'E1', bruto: 800, monto: 800, workDays: { total: 1 } });
        expect(onlyTeam[0].positions.map(position => position.id)).toEqual(['POS-1']);
        const host = document.createElement('div');host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelectorAll('.payroll-review-table__row')).toHaveLength(1);
        expect(host.querySelector('.payroll-review-table__amount.is-net').textContent).toContain('$800.00');
        expect(host.querySelector('.payroll-review-table__scope-note').textContent).toContain('Sin Plomero 8h');
        expect(host.querySelector('[data-payroll-action="open-payroll-closure"]').disabled).toBe(true);
        const pdf = await exportedPdf();
        const payrollTable = pdf.autoTable.mock.calls.find(call => call[0].head[0].includes('Colaborador'))[0];
        expect(payrollTable.body).toHaveLength(1);
        expect(payrollTable.body[0]).toContain('Ana Uno');
        expect(payrollTable.body[0]).toContain('$800.00');
        PayrollUI.setLeaderFilter('L2');
        PayrollUI.setLeaderHoursScope('leader'); // explicitly retain the partial team view after switching leaders
        expect((await exported()).map(employee => employee.sourceEmployeeId)).toEqual(['E2']);
        const receiver = document.createElement('div');receiver.innerHTML = PayrollUI.PayrollTab();
        expect(receiver.querySelector('.payroll-leader-adjustment').textContent).toContain('Ana Uno');
        const receiverPdf = await exportedPdf();
        expect(receiverPdf.autoTable.mock.calls.some(call => call[0].head[0].includes('Líder (período completo)'))).toBe(true);
        expect(JSON.stringify(runtime.getCurrentView().previewRows)).toBe(source);
        PayrollUI.setLeaderFilter('all');
        expect(net(await exported())).toBe(2400);
    });

    test('employee selection combines with assigned payer and hours filters without losing the selected IDs', async () => {
        await configureLoan();
        const choosing = PayrollUI.openPayrollReviewEmployees();
        document.querySelector('[data-adjustment-picker-employee="E1"]').click();
        document.querySelector('[data-modal-overlay] [data-button-index="1"]').click();
        expect(await choosing).toBe(true);
        PayrollUI.setLeaderFilter('L1');
        expect(net(await exported())).toBe(1600);
        PayrollUI.setLeaderHoursScope('leader');
        const only = await exported();
        expect(only[0].exportContext.totals).toMatchObject({ employeeCount: 1, gross: 800, net: 800 });
        PayrollUI.setLeaderFilter('L2');
        expect(await exported()).toEqual([]);
        expect(appState.exportConfig.payrollReviewEmployees.ids).toEqual(['E1']);
        PayrollUI.setLeaderFilter('all');
        expect(net(await exported())).toBe(1600);
        await PayrollUI.togglePayrollReviewEmployeeFilter(false);
        expect(net(await exported())).toBe(2400);
    });

    test.each(['active', 'archived', 'deleted'])('a historical payer remains selectable after the assignment changes (%s)', async status => {
        stateManager.batchSetState(raw => {
            raw.leaders.push({ id: 'L3', name: 'Pagador anterior', active: true, projectId: P });
            raw.employees[0].positionAssignments = {
                'POS-2': { workLeaderId: 'L2', isLoanPosition: true, payerLeaderId: 'L3' }
            };
            const key = 'E1-2026-03-06';
            raw.attendance[key] = captureAttendancePositionAssignments(raw.attendance[key], raw);
            raw.employees[0].positionAssignments['POS-2'].payerLeaderId = 'L1';
            if (status === 'deleted') raw.leaders = raw.leaders.filter(leader => leader.id !== 'L3');
            else raw.leaders.find(leader => leader.id === 'L3').active = status === 'active';
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        PayrollUI.setPayrollGuideStep('review');
        PayrollUI.setLeaderFilter('L3');
        const host = document.createElement('div');host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelector('#payroll-scoped-leader-filter').value).toBe('L3');
        expect(host.textContent).toContain('Pagador anterior');
        const output = await exported();
        expect(output).toHaveLength(1);
        expect(output[0]).toMatchObject({ sourceEmployeeId: 'E1', monto: 800, bruto: 800 });
    });

    test('con el líder, "todos sus puestos" paga ambos días y "solo sus puestos" uno', async () => {
        PayrollUI.setLeaderFilter('L1');
        PayrollUI.setLeaderHoursScope('all');
        const all = await exported();
        expect(all).toHaveLength(1);
        PayrollUI.setLeaderHoursScope('leader');
        const onlyLeader = await exported();
        expect(onlyLeader).toHaveLength(1);
        expect(net(all) - net(onlyLeader)).toBeCloseTo(800); // el día de Plomero (8h × 100)
    });

    test('En nómina defaults on leader changes and SplitX matches the payable days and amounts', async () => {
        PayrollUI.setPayrollGuideStep('review');
        PayrollUI.setLeaderFilter('L1');
        const one = await exported();
        expect(one).toHaveLength(1);
        expect(one[0]).toMatchObject({ monto: 800, bruto: 800, workDays: { worked: 1 },
            exportContext: { payrollFilter: { leaderId: 'L1', mode: 'payroll', partial: false } } });
        const host = document.createElement('div'); host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelector('[data-payroll-hours-scope]').value).toBe('payroll');
        expect(host.querySelector('[data-payroll-payment-days]').textContent).toBe('1');
        expect(host.querySelector('thead').textContent).toContain('DÍAS');
        PayrollUI.setLeaderHoursScope('all');
        expect(net(await exported())).toBe(1600);
        PayrollUI.setLeaderFilter('L2');
        expect(appState.exportConfig.leaderHoursScope).toBe('payroll');
        expect(net(await exported())).toBe(1600);
    });

    test('paused staff with work in the period stay in payroll and SplitX under their payer', async () => {
        await configureLoan();
        stateManager.batchSetState(raw => {
            raw.employees[0].active = false;
            raw.employees.push({ id: 'paused-no-work', number: '099', name: 'Sin trabajo', projectId: P, active: false, positions: ['POS-1'] });
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        PayrollUI.setPayrollGuideStep('review'); PayrollUI.setLeaderFilter('L1');
        const output = await exported();
        expect(output.map(row => row.sourceEmployeeId)).toEqual(['E1']);
        expect(output[0]).toMatchObject({ bruto: 1600, monto: 1600, workDays: { worked: 2 } });
        const host = document.createElement('div'); host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelector('[data-id="E1"][type="checkbox"]').checked).toBe(true);
        expect(host.querySelector('tfoot .is-net').textContent).toBe('$1,600.00');
        PayrollUI.togglePayrollReviewEmployee('E1', false); expect(await exported()).toEqual([]);
        PayrollUI.togglePayrollReviewEmployee('E1', true); expect(net(await exported())).toBe(1600);
        PayrollUI.setLeaderFilter('L2');
        expect((await exported()).map(row => row.sourceEmployeeId)).toEqual(['E2']);
        host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelector('.payroll-leader-adjustment').textContent).toContain('Ana Uno');
        expect(appState.employees[0].active).toBe(false);
        expect(appState.employees.find(employee => employee.id === 'paused-no-work').active).toBe(false);
    });

    test('excluding staff retains the unchecked row, changes SplitX, and does not alter attendance or the canonical preview', async () => {
        await configureLoan();
        PayrollUI.setPayrollGuideStep('review'); PayrollUI.setLeaderFilter('L1');
        const before = JSON.stringify({ attendance: appState.attendance, employees: appState.employees, preview: runtime.getCurrentView().previewRows });
        expect(PayrollUI.togglePayrollReviewEmployee('foreign', false)).toBe(false);
        expect(PayrollUI.togglePayrollReviewEmployee('E1', false)).toBe(true);
        expect(await exported()).toEqual([]);
        const host = document.createElement('div'); host.innerHTML = PayrollUI.PayrollTab();
        const checkbox = host.querySelector('[data-payroll-action="toggle-payroll-review-employee"][data-id="E1"]');
        expect(checkbox.checked).toBe(false);
        expect(host.querySelector('tfoot').textContent).toContain('0 empleados');
        expect(host.querySelector('.payroll-review-exclusions-reset').textContent).toContain('1 excluido');
        expect(host.querySelector('[data-payroll-action="open-payroll-closure"]').disabled).toBe(true);
        PayrollUI.togglePayrollReviewEmployee('E1', true);
        expect((await exported())[0]).toMatchObject({ monto: 1600, workDays: { worked: 2 } });
        expect(JSON.stringify({ attendance: appState.attendance, employees: appState.employees, preview: runtime.getCurrentView().previewRows })).toBe(before);
    });

    test('manual exclusions remain independent by leader and reset only the current payroll', async () => {
        PayrollUI.setLeaderFilter('L1'); PayrollUI.togglePayrollReviewEmployee('E1', false);
        expect(await exported()).toEqual([]);
        PayrollUI.setLeaderFilter('L2');
        expect((await exported()).map(row => row.sourceEmployeeId)).toEqual(['E1', 'E2']);
        PayrollUI.togglePayrollReviewEmployee('E2', false);
        const output = await exported();
        expect(output.map(row => row.sourceEmployeeId)).toEqual(['E1']);
        expect(output[0].exportContext).toMatchObject({ totals: { employeeCount: 1, net: 800 },
            payrollFilter: { partial: true, excludedEmployeeCount: 1 } });
        PayrollUI.setLeaderFilter('L1'); expect(await exported()).toEqual([]);
        PayrollUI.resetPayrollReviewExclusions(); expect(net(await exported())).toBe(800);
        PayrollUI.setLeaderFilter('L2'); expect((await exported()).map(row => row.sourceEmployeeId)).toEqual(['E1']);
        PayrollUI.setLeaderFilter('all'); expect(net(await exported())).toBe(2400);
    });

    test('excluding from the payment list does not turn a full leader settlement into a partial employee payment', async () => {
        await configureLoan(); PayrollUI.setPayrollGuideStep('review'); PayrollUI.setLeaderFilter('L2');
        PayrollUI.togglePayrollReviewEmployee('E2', false);
        expect(await exported()).toEqual([]);
        const host = document.createElement('div'); host.innerHTML = PayrollUI.PayrollTab();
        const adjustment = host.querySelector('.payroll-leader-adjustment');
        expect(adjustment.textContent).toContain('Resumen completo del líder');
        expect(adjustment.textContent).toContain('Ana Uno');
        expect(adjustment.querySelector('input').disabled).toBe(true);
        expect(host.querySelector('tfoot .is-net').textContent).toBe('$0.00');
    });

    test('la vista muestra el selector y lo que quedó fuera', () => {
        PayrollUI.setPayrollGuideStep('review');
        PayrollUI.setLeaderFilter('L1');
        expect(PayrollUI.PayrollTab()).toContain('Solo puestos de Líder Uno');
        PayrollUI.setLeaderHoursScope('leader');
        const html = PayrollUI.PayrollTab();
        const controls = document.createElement('div'); controls.innerHTML = html;
        expect(controls.querySelector('[data-payroll-hours-scope]').value).toBe('leader');
        expect(controls.querySelector('[data-payroll-hours-scope]').selectedOptions[0].textContent).toBe('Solo puestos de Líder Uno');
        expect(html).toContain('Sin Plomero 8h');
    });

    test('recalcular con un líder seleccionado conserva las filas de toda la obra para cambiar de equipo', async () => {
        PayrollUI.setLeaderFilter('L1');
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        expect(runtime.getCurrentView().previewRows.map(row => row._employeeId)).toEqual(['E1', 'E2']);
        expect(await exported()).toHaveLength(1);
        PayrollUI.setLeaderFilter('L2');
        const rows = await exported();
        expect(rows).toHaveLength(2);
        expect(net(rows)).toBeCloseTo(1600); // En nómina keeps only L2's payable work, also for legacy records.
        PayrollUI.setLeaderHoursScope('all');
        expect(net(await exported())).toBeCloseTo(2400);
        PayrollUI.setLeaderHoursScope('leader');
        expect(net(await exported())).toBeCloseTo(1600);
    });

    test('quitar el filtro después de recalcular recupera todo el personal sin volver a calcular', async () => {
        PayrollUI.setLeaderFilter('L1');
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        PayrollUI.setLeaderFilter('all');
        expect(await exported()).toHaveLength(2);
    });

    test('activar préstamos después de cambiar líder conserva el sueldo del otro equipo', async () => {
        stateManager.batchSetState(raw => {
            raw.employees[1].loans = [{ id: 'loan-team-2', number: 1, principal: 100, interestRate: 0,
                startDate: '2026-03-01', dueDate: '2026-03-15', status: 'active', payments: [], refinancings: [] }];
        });
        PayrollUI.setLeaderFilter('L1');
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        PayrollUI.setLeaderFilter('all');
        PayrollUI.addPayrollLoansToExport();
        const selection = appState.exportConfig.payrollLoanSelection;
        const rows = applyPayrollLoanDeductions(runtime.getCurrentView().previewRows, appState.employees, selection, '2026-03-15');
        const model = buildPayrollLoansDesktopModel(appState.employees, selection, rows, '2026-03-15');
        expect(model.groups.find(group => group.employeeId === 'E2').netRemaining).toBe(700);
        expect(model.zeroCount).toBe(0);
        const output = await exported();
        expect(output).toHaveLength(2);
        expect(net(output)).toBeCloseTo(2300);
    });

    test('al quitar el líder vuelven todos con todas sus horas', async () => {
        PayrollUI.setLeaderFilter('L1');
        PayrollUI.setLeaderHoursScope('leader');
        PayrollUI.setLeaderFilter('all');
        expect(await exported()).toHaveLength(2);
    });

    test('selecting lent staff narrows the table and export while retaining both salary modes', async () => {
        const source = JSON.stringify(runtime.getCurrentView().previewRows);
        const choosing = PayrollUI.openPayrollReviewEmployees();
        document.querySelector('[data-adjustment-picker-employee="E1"]').click();
        document.querySelector('[data-modal-overlay] [data-button-index="1"]').click();
        expect(await choosing).toBe(true);
        expect(runtime.getCurrentView().previewStale).toBe(false);
        PayrollUI.setLeaderFilter('L1');
        expect(await exported()).toHaveLength(1);
        expect(net(await exported())).toBe(800); // En nómina defaults to this leader's payable job.
        PayrollUI.setLeaderHoursScope('all');
        expect(net(await exported())).toBe(1600); // The explicit broad legacy view remains available.
        const previousPdf = window.jspdf;
        const doc = {
            internal: { pageSize: { getWidth: () => 210, getHeight: () => 297 }, getNumberOfPages: () => 1 },
            setFillColor: jest.fn(), rect: jest.fn(), setFontSize: jest.fn(), setFont: jest.fn(),
            setTextColor: jest.fn(), text: jest.fn(), autoTable: jest.fn(), lastAutoTable: { finalY: 60 }, save: jest.fn()
        };
        try {
            window.jspdf = { jsPDF: jest.fn(() => doc) };
            window.jspdf.jsPDF.API = { autoTable: jest.fn() };
            await PayrollUI.exportPayrollPDF();
            const table = doc.autoTable.mock.calls.find(call => call[0].head[0].includes('Colaborador'))[0];
            expect(table.body).toHaveLength(1);
            expect(table.body[0]).toContain('Ana Uno');
            expect(table.body[0]).toContain('$1,600.00');
            expect(doc.text).toHaveBeenCalledWith('Empleados seleccionados: 1', 14, expect.any(Number));
        } finally { window.jspdf = previousPdf; }
        PayrollUI.setLeaderFilter('L2');
        PayrollUI.setLeaderHoursScope('leader');
        const chargedToOtherTeam = await exported();
        expect(chargedToOtherTeam).toHaveLength(1);
        expect(chargedToOtherTeam[0]).toMatchObject({ sourceEmployeeId: 'E1', bruto: 800, monto: 800,
            workDays: { total: 1 } });
        expect(chargedToOtherTeam[0].exportContext.totals).toMatchObject({ employeeCount: 1, gross: 800, net: 800 });
        PayrollUI.setPayrollGuideStep('review');
        const host = document.createElement('div');
        host.innerHTML = PayrollUI.PayrollTab();
        expect(host.querySelectorAll('.payroll-review-table__row')).toHaveLength(1);
        expect(host.querySelector('tbody .payroll-review-table__employee').textContent).toContain('Ana Uno');
        await PayrollUI.togglePayrollReviewEmployeeFilter(false);
        expect(await exported()).toHaveLength(2);
        expect(JSON.stringify(runtime.getCurrentView().previewRows)).toBe(source);
        document.body.innerHTML = '';
    });

    test('an employee-only report cannot confirm the full payroll closure, and clearing the filter restores everyone', async () => {
        const choosing = PayrollUI.openPayrollReviewEmployees();
        document.querySelector('[data-adjustment-picker-employee="E2"]').click();
        document.querySelector('[data-modal-overlay] [data-button-index="1"]').click();
        await choosing;
        PayrollUI.setPayrollGuideStep('review');
        PayrollUI.setLeaderFilter('all');
        const host = document.createElement('div');
        host.innerHTML = PayrollUI.PayrollTab();
        expect(host.textContent).toContain('desmarca «Solo empleados seleccionados»');
        expect(host.querySelector('[data-payroll-action="open-payroll-closure"]').disabled).toBe(true);
        expect(host.querySelector('[data-payroll-action="toggle-payroll-paid"]').disabled).toBe(true);
        PayrollUI.togglePayrollPaidConfirmation(true);
        expect(appState.exportConfig.payrollPaidConfirmation).toBeFalsy();
        await expect(PayrollUI.openPayrollClosure()).resolves.toBeUndefined();
        expect((await exported()).map(employee => employee.sourceEmployeeId)).toEqual(['E2']);
        await PayrollUI.togglePayrollReviewEmployeeFilter(false);
        expect(await exported()).toHaveLength(2);
        document.body.innerHTML = '';
    });

    test('cancelled or empty employee selections never silently include unselected people', async () => {
        const cancel = PayrollUI.togglePayrollReviewEmployeeFilter(true);
        document.querySelector('[data-modal-overlay] [data-button-index="0"]').click();
        expect(await cancel).toBe(false);
        expect(appState.exportConfig.payrollReviewEmployees).toBeUndefined();
        const empty = PayrollUI.openPayrollReviewEmployees();
        document.querySelector('[data-modal-overlay]:last-child [data-button-index="1"]').click();
        expect(await empty).toBe(true);
        expect(await exported()).toEqual([]);
        document.body.innerHTML = '';
    });

    test('an open picker cannot apply its selection to a different project or period', async () => {
        const choosing = PayrollUI.openPayrollReviewEmployees();
        document.querySelector('[data-adjustment-picker-employee="E1"]').click();
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-02', periodEnd: '2026-03-15' });
        document.querySelector('[data-modal-overlay] [data-button-index="1"]').click();
        expect(await choosing).toBe(false);
        expect(appState.exportConfig.payrollReviewEmployees).toBeUndefined();
        const otherProject = PayrollUI.openPayrollReviewEmployees();
        [...document.querySelectorAll('[data-adjustment-picker-employee="E1"]')].at(-1).click();
        replaceEntityScope({ enabled: true, projectId: 'OTHER', defaultProjectId: P });
        runtime.handleProjectChange({ projectId: 'OTHER' });
        [...document.querySelectorAll('[data-modal-overlay] [data-button-index="1"]')].at(-1).click();
        expect(await otherProject).toBe(false);
        expect(appState.exportConfig.payrollReviewEmployees).toBeUndefined();
    });

    test.each([false, true])('reselecting a weekly job repairs stale hours and moves its actual pay to the other leader (multi: %s)', async multiPosition => {
        stateManager.batchSetState(raw => {
            raw.employees[0].positionSalaries = { 'POS-1': 250, 'POS-2': 187.5 };
            raw.attendance['E1-2026-03-06'] = { ...raw.attendance['E1-2026-03-06'],
                selectedPosition: 'POS-2', multiPosition,
                positionHours: [{ positionId: 'POS-1', hours: 8, overtimeHours: 0 }],
                miniImportAudit: { source: 'mini' } };
        });
        await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
        PayrollUI.setLeaderHoursScope('leader');
        PayrollUI.setLeaderFilter('L1');
        // Before the explicit repair, the stored breakdown still assigns both days to L1.
        expect((await exported()).find(person => person.sourceEmployeeId === 'E1').bruto).toBe(4000);
        const handler = loadWeeklyPositionHandler(appState, stateManager);
        const previousHandler = window.toggleWeekPosition;
        try {
            window.toggleWeekPosition = handler.change;
            document.body.innerHTML = `<table><tbody>${WeekRow(appState.employees[0], ['2026-03-06'])}</tbody></table>`;
            document.querySelector('[data-att-action="toggle-week-position"][data-pos-id="POS-2"]').click();
        } finally {
            window.toggleWeekPosition = previousHandler;
            document.body.innerHTML = '';
        }
        expect(runtime.getCurrentView().previewStale).toBe(true);
        expect(appState.attendance['E1-2026-03-06']).toMatchObject({ hoursWorked: 8,
            selectedPosition: 'POS-2', multiPosition: false, positionHours: [], miniImportAudit: { source: 'mini' } });
        await PayrollUI.refreshScopedPayrollPreview();
        for (const [leader, gross, dailyRate, position] of [['L1', 2000, 2000, 'POS-1'], ['L2', 1500, 1500, 'POS-2']]) {
            PayrollUI.setLeaderFilter(leader);
            const employee = (await exported()).find(person => person.sourceEmployeeId === 'E1');
            expect(employee).toMatchObject({ bruto: gross, monto: gross, workDays: { total: 1 } });
            expect(employee.positions).toHaveLength(1);
            expect(employee.positions[0]).toMatchObject({ id: position, dailyRate });
        }
    });

    test.each([
        ['jornada repartida', false, 1200, 600, 800, 1200],
        ['medias jornadas separadas', false, 1200, 600, 800, 1200],
        ['jornada repartida', true, 1320, 700, 880, 1400],
        ['medias jornadas separadas', true, 1320, 700, 880, 1400]
    ])(
        'Juan: reparte sueldos y días con %s, tarifa personal: %s', async (distribution, personalRates, gringoPay, julitoPay, gringoDaily, julitoDaily) => {
            stateManager.batchSetState(raw => {
                raw.employees[0].name = 'Juan';
                raw.employees[1].name = 'Solo albañil';
                raw.leaders[0].name = 'Gringo';
                raw.leaders[1].name = 'Julito';
                raw.positions[0].name = 'Varillero';
                raw.positions[1].name = 'Albañil';
                raw.positions[1].hourlyRate = 150;
                if (personalRates) raw.employees[0].positionSalaries = { 'POS-1': 110, 'POS-2': 175 };
                const record = (date, position, hours) => ({ employeeId: 'E1', date, projectId: P,
                    present: true, selectedPosition: position, hoursWorked: hours, overtimeHours: 0 });
                raw.attendance = {
                    'E1-2026-03-05': record('2026-03-05', 'POS-1', 8),
                    'E1-2026-03-06': distribution === 'jornada repartida'
                        ? { ...record('2026-03-06', 'POS-1', 8), positionHours: [
                            { positionId: 'POS-1', hours: 4, overtimeHours: 0 },
                            { positionId: 'POS-2', hours: 4, overtimeHours: 0 }
                        ] }
                        : record('2026-03-06', 'POS-1', 4),
                    ...(distribution === 'medias jornadas separadas'
                        ? { 'E1-2026-03-07': record('2026-03-07', 'POS-2', 4) } : {}),
                    'E2-2026-03-05': { ...record('2026-03-05', 'POS-2', 8), employeeId: 'E2' }
                };
                // Being assigned to Gringo is insufficient if all worked hours belong to Julito.
                raw.employees[1].positions = ['POS-1', 'POS-2'];
            });
            await PayrollUI.refreshScopedPayrollPreview({ periodStart: '2026-03-01', periodEnd: '2026-03-15' });
            const source = JSON.stringify(runtime.getCurrentView().previewRows);
            PayrollUI.setPayrollGuideStep('review');
            PayrollUI.setLeaderHoursScope('leader');
            const byTeam = {};
            for (const [id, position, hours, days, gross, dailyRate] of [
                ['L1', 'POS-1', 12, 1.5, gringoPay, gringoDaily], ['L2', 'POS-2', 4, 0.5, julitoPay, julitoDaily]
            ]) {
                PayrollUI.setLeaderFilter(id);
                const output = await exported();
                const juan = output.find(employee => employee.sourceEmployeeId === 'E1');
                byTeam[id] = juan;
                expect(juan).toMatchObject({ employeeName: 'Juan', bruto: gross, monto: gross,
                    workDays: { regular: days, total: days } });
                expect(juan.positions).toHaveLength(1);
                expect(juan.positions[0]).toMatchObject({ id: position, leaderId: id, dailyRate, workDays: { total: days } });
                expect(juan.leaders.map(leader => leader.id)).toEqual([id]);
                expect(output.map(employee => employee.sourceEmployeeId)).toEqual(id === 'L1' ? ['E1'] : ['E1', 'E2']);
                const host = document.createElement('div');
                host.innerHTML = PayrollUI.PayrollTab();
                if (host.querySelector('[data-value="E1|calculation"]').getAttribute('aria-expanded') === 'false') {
                    PayrollUI.togglePayrollReviewDetail('E1|calculation'); host.innerHTML = PayrollUI.PayrollTab();
                }
                const row = [...host.querySelectorAll('.payroll-review-table__row')]
                    .find(element => element.querySelector('.payroll-review-table__employee').textContent.includes('Juan'));
                expect(Number(row.querySelector('[data-payroll-payment-days]').textContent)).toBe(gross / dailyRate);
                expect(row.querySelectorAll('.payroll-review-table__amount')[1].textContent.trim()).toBe(formatCurrency(gross));
                expect(row.querySelector('.payroll-review-net-value').textContent.trim()).toBe(formatCurrency(gross));
                const calculation = host.querySelector('[data-payroll-calculation-row="E1"]');
                expect(calculation.querySelectorAll('.payroll-breakdown-details__item')).toHaveLength(1);
                expect(calculation.querySelector('.payroll-breakdown-details__item strong').textContent)
                    .toBe(id === 'L1' ? 'Varillero' : 'Albañil');
            }
            expect(byTeam.L1.workDays.total + byTeam.L2.workDays.total).toBe(2);
            expect(byTeam.L1.bruto + byTeam.L2.bruto).toBe(gringoPay + julitoPay);
            PayrollUI.setLeaderFilter('all');
            const full = (await exported()).find(employee => employee.sourceEmployeeId === 'E1');
            expect(full).toMatchObject({ bruto: gringoPay + julitoPay, monto: gringoPay + julitoPay, workDays: { total: 2 } });
            expect(full.positions).toHaveLength(2);
            expect(JSON.stringify(runtime.getCurrentView().previewRows)).toBe(source);
        }
    );
});
