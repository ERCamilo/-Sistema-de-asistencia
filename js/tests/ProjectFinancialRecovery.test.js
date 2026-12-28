import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { stateManager } from '../modules/core/AppState.js';
import { planFinancialRecovery } from '../modules/features/projects/ProjectFinancialRecovery.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../modules/features/payroll/PayrollClosure.js';
import { applyOwnershipRepair, REPAIR_ACTION, REPAIR_STATUS } from '../modules/features/projects/ProjectOwnershipRepairService.js';
import { diagnoseExtendedProjectData } from '../modules/features/projects/ProjectExtendedDiagnostics.js';
if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const projects = [{ id: 'A', name: 'Obra A', status: 'active' }, { id: 'B', name: 'Obra B', status: 'archived' }];
function closure() {
    const options = { projectId: 'missing', periodStart: '2026-09-01', periodEnd: '2026-09-15',
        closedAt: 100, rows: [{ _employeeId: 'e', _number: '1', _employeeName: 'Ana',
            _brutoOriginal: 1000, _loans: 100, _deductions: 50, monto: 850 }] };
    return buildPayrollClosure({ ...options, fingerprint: JSON.stringify(buildPayrollClosureSnapshot(options)) });
}
function fixture() {
    const c = closure();
    const employee = { id: 'e', number: '1', name: 'Ana', projectId: 'A', positions: [],
        loans: [{ id: 'l', amount: 1000, balance: 900, payments: [
            { id: 'p', amount: 100, date: '2026-09-15', source: 'payroll', payrollProjectId: 'missing', payrollClosureId: c.id }
        ] }],
        deductions: [{ id: 'd', employeeId: 'e', projectId: 'missing', recordType: 'payroll-adjustment-installment-plan',
            version: 1, kind: 'deductions', status: 'active', appliedAmount: 50, balance: 50,
            installments: [{ id: 'i', amount: 50, status: 'applied', payrollClosureId: c.id }],
            history: [{ id: 'h', source: 'payroll', amount: 50, payrollClosureId: c.id }] }] };
    return { employees: [employee], projects, payrollClosures: [c], employeeIds: ['e'], targetProjectId: 'A', timestamp: 500 };
}
test('recovers payments, applied installments and closures without changing amounts or originals', () => {
    const data = fixture(), before = JSON.stringify(data), result = planFinancialRecovery(data);
    expect(JSON.stringify(data)).toBe(before);
    const e = result.employees[0], c = result.closures[0];
    expect(e.loans[0].balance).toBe(900);
    expect(e.loans[0].payments).toHaveLength(1);
    expect(e.loans[0].payments[0]).toMatchObject({ id: 'p', amount: 100, payrollProjectId: 'A', payrollClosureId: c.id });
    expect(e.deductions[0]).toMatchObject({ appliedAmount: 50, balance: 50, projectId: 'A' });
    expect(e.deductions[0].history[0]).toMatchObject({ amount: 50, payrollClosureId: c.id });
    expect(e.deductions[0].installments[0]).toMatchObject({ status: 'applied', payrollClosureId: c.id });
    expect(c.rows).toEqual(data.payrollClosures[0].rows);
    expect(c.totals).toEqual(data.payrollClosures[0].totals);
    expect(c.paymentRefs).toEqual(data.payrollClosures[0].paymentRefs);
    expect(c.recovery.sourceId).toBe(data.payrollClosures[0].id);
    expect(diagnoseExtendedProjectData({ employees: result.employees, payrollClosures: [...data.payrollClosures, c] }, projects)).toEqual([]);
});
test('retry is a no-op and can repair late references to an already recovered closure', () => {
    const data = fixture(), first = planFinancialRecovery(data);
    const next = { ...data, employees: first.employees, payrollClosures: [...data.payrollClosures, ...first.closures], timestamp: 600 };
    expect(planFinancialRecovery(next)).toMatchObject({ employees: [], closures: [], configs: [] });
    next.employees = data.employees;
    const late = planFinancialRecovery(next);
    expect(late.closures).toHaveLength(0);
    expect(late.employees[0].loans[0].payments[0].payrollClosureId).toBe(first.closures[0].id);
});
test('unselected employees and financial records owned by existing works remain untouched', () => {
    const data = fixture();
    data.employees.push({ id: 'other', projectId: 'B', loans: [{ id: 'o', amount: 12 }] });
    data.employees[0].bonuses = [{ id: 'b', projectId: 'B', amount: 20 }];
    const result = planFinancialRecovery(data);
    expect(result.employees).toHaveLength(1);
    expect(result.employees[0].bonuses).toEqual(data.employees[0].bonuses);
});
test('valid foreign payments are preserved even inside an orphan loan', () => {
    const data = fixture();
    data.employees[0].loans[0].payments.push({ id: 'foreign', source: 'payroll', payrollProjectId: 'B', payrollClosureId: 'foreign-c', amount: 10 });
    const result = planFinancialRecovery(data);
    expect(result.employees[0].loans[0].payments[1]).toEqual(data.employees[0].loans[0].payments[1]);
});
test('missing closure preserves orphan payments and installment history with an audit warning', () => {
    const data = fixture(), originalClosureId = data.payrollClosures[0].id;
    data.payrollClosures = [];
    const before = JSON.stringify(data), result = planFinancialRecovery(data);
    expect(JSON.stringify(data)).toBe(before);
    expect(result.closures).toEqual([]);
    const employee = result.employees[0];
    expect(employee.loans[0].payments).toHaveLength(1);
    expect(employee.loans[0].payments[0]).toMatchObject({ id: 'p', amount: 100, payrollProjectId: 'A', payrollClosureId: originalClosureId });
    expect(employee.loans[0]).toMatchObject({ amount: 1000, balance: 900, projectRecovery: { missingClosureIds: [originalClosureId] } });
    expect(employee.deductions[0]).toMatchObject({ appliedAmount: 50, balance: 50,
        projectRecovery: { missingClosureIds: [originalClosureId] } });
    expect(employee.deductions[0].installments[0]).toEqual(data.employees[0].deductions[0].installments[0]);
    expect(employee.deductions[0].history).toEqual(data.employees[0].deductions[0].history);
    expect(result.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ closureId: originalClosureId, employeeId: 'e' })]));
    const retry = planFinancialRecovery({ ...data, employees: result.employees, timestamp: 600 });
    expect(retry.employees).toEqual([]);
    expect(retry.closures).toEqual([]);
    expect(retry.warnings.length).toBeGreaterThan(0);
    const late = planFinancialRecovery({ ...data, employees: result.employees, payrollClosures: [closure()], timestamp: 700 });
    expect(late.closures).toHaveLength(1);
    expect(late.employees[0].loans[0].payments[0].payrollClosureId).toBe(late.closures[0].id);
    expect(late.employees[0].loans[0].projectRecovery.missingClosureIds).toBeUndefined();
    expect(late.warnings).toEqual([]);
});
test('an existing foreign closure still blocks an orphan payment', () => {
    const data = fixture(); data.payrollClosures[0].projectId = 'B';
    expect(() => planFinancialRecovery(data)).toThrow('pertenece a otra obra');
});
test('missing source recovered in another project cannot be claimed', () => {
    const data = fixture(), sourceId = data.payrollClosures[0].id;
    data.payrollClosures = [{ id: 'recovered-elsewhere', projectId: 'B', recovery: { sourceId } }];
    expect(() => planFinancialRecovery(data)).toThrow('otra obra');
});
test('missing closure of an already scoped record is not silently accepted', () => {
    const data = fixture(); data.payrollClosures = [];
    data.employees[0].loans[0].projectId = 'A';
    data.employees[0].loans[0].payments[0].payrollProjectId = 'A';
    expect(() => planFinancialRecovery(data)).toThrow('Falta un cierre');
});
test('a closure shared with an unselected employee cannot be partially recovered', () => {
    const data = fixture(); data.payrollClosures[0].rows.push({ ...data.payrollClosures[0].rows[0], employeeId: 'other' });
    expect(() => planFinancialRecovery(data)).toThrow('todos los empleados');
});
test('configuration recovery never replaces current destination rules', () => {
    const data = fixture();
    data.projectPayrollConfigs = [{ projectId: 'missing', hours: 8 }, { projectId: 'A', hours: 10 }];
    data.configurationSource = 'missing';
    expect(() => planFinancialRecovery(data)).toThrow('ya tiene configuración');
    data.projectPayrollConfigs.pop();
    expect(planFinancialRecovery(data).configs[0]).toMatchObject({ projectId: 'A', hours: 8 });
});
function batchFixture(data, otherProject = 'A') {
    const first = data.employees[0].loans[0].payments[0];
    // This fixture represents a separate, unlinked historical batch.
    delete first.payrollClosureId;
    Object.assign(first, { payrollBatchId: 'batch', payrollExpectedPaymentCount: 2,
        payrollBatchTotal: 150, payrollBatchEmployeeCount: 2 });
    data.employees.push({ id:'other', projectId:otherProject, loans:[{id:'l2',payments:[
        {...first, id:'p2', amount:50, payrollProjectId:otherProject}
    ]}]});
    return data;
}

test('contrasta el lote completo y permite conservar un abono coherente sin repetirlo', () => {
    const data = batchFixture(fixture());
    const row = diagnoseExtendedProjectData(data, projects).find(issue => issue.kind === 'payments');
    expect(row.batchReview).toMatchObject({count:2,expected:2,unassigned:1,projectId:'A',problem:'',amountEvidence:'total'});
    expect(planFinancialRecovery(data).employees[0].loans[0].payments).toHaveLength(1);
});

test.each(['duplicate','missing','amount','voided','other-owner','conflicting-total'])('evita reasignar un lote dudoso (%s)', reason => {
    const data = batchFixture(fixture());
    const second = data.employees[1].loans[0].payments[0];
    if (reason === 'duplicate') second.id = 'p';
    if (reason === 'missing') data.employees.pop();
    if (reason === 'amount') second.amount = 51;
    if (reason === 'voided') second.voided = true;
    if (reason === 'other-owner') second.payrollProjectId = 'B';
    if (reason === 'conflicting-total') second.payrollBatchTotal = 160;
    const before = JSON.stringify(data);
    expect(() => planFinancialRecovery(data)).toThrow(/lote/i);
    expect(JSON.stringify(data)).toBe(before);
});

function withAmountEvidence(data) {
    batchFixture(data);
    const p = data.employees[0].loans[0].payments[0];
    p.payrollBatchSnapshot = { id:'batch', total:150, employeeCount:2,
        employees:[{employeeId:'e',paymentAmount:100},{employeeId:'other',paymentAmount:50}],
        paymentRefs:[{employeeId:'e',loanId:'l',paymentId:'p'}, {employeeId:'other',loanId:'l2',paymentId:'p2'}]
    };
    return data;
}

test('impide intercambiar importes de empleados sin alterar el total del lote', () => {
    const data = withAmountEvidence(fixture());
    expect(planFinancialRecovery(data).employees[0].loans[0].payments[0].amount).toBe(100);
    expect(diagnoseExtendedProjectData(data, projects).find(r => r.kind === 'payments').batchReview.amountEvidence).toBe('employee');
    data.employees[0].loans[0].payments[0].amount = 50;
    data.employees[1].loans[0].payments[0].amount = 100;
    const before = JSON.stringify(data);
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
    expect(diagnoseExtendedProjectData(data, projects).find(r => r.kind === 'payments').batchReview.problem).toMatch(/importe/i);
    expect(JSON.stringify(data)).toBe(before);
});

test.each([null, '', false, 100.001, -100, undefined])('bloquea un desglose parcial o inválido (%s)', invalid => {
    const data = withAmountEvidence(fixture());
    data.employees[0].loans[0].payments[0].payrollBatchSnapshot.employees[0].paymentAmount = invalid;
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
});

test('contrasta importes por préstamo con la vista previa, incluidos los no seleccionados', () => {
    const data = fixture();
    const employee = data.employees[0];
    const first = employee.loans[0].payments[0];
    delete first.payrollClosureId;
    Object.assign(first, {payrollBatchId:'batch',payrollExpectedPaymentCount:2,payrollBatchTotal:150,payrollBatchEmployeeCount:1});
    employee.loans.push({id:'l2',payments:[{...first,id:'p2',amount:50}]}, {id:'l3',payments:[]});
    first.payrollBatchSnapshot = {id:'batch', total:150, employeeCount:1,
        employees:[{employeeId:'e',paymentAmount:150}],
        paymentRefs:[{employeeId:'e',loanId:'l',paymentId:'p'}, {employeeId:'e',loanId:'l2',paymentId:'p2'}],
        previewRows:[{_employeeId:'e',_loans:150,_loanDetails:[
            {loanId:'l',selectedAmount:100},{loanId:'l2',selectedAmount:50},{loanId:'l3',selectedAmount:0}
        ]},{_employeeId:'without-payments',_loans:0,_loanDetails:[]}]};
    expect(planFinancialRecovery(data).employees[0].loans[0].payments[0].amount).toBe(100);
    first.amount = 50;
    employee.loans[1].payments[0].amount = 100;
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
});

test('contrasta los abonos con el cierre original incluso si el lote fue alterado coherentemente', () => {
    const data = linkedFixture();
    expect(planFinancialRecovery(data).employees[0].loans[0].payments[0].amount).toBe(100);
    const p = data.employees[0].loans[0].payments[0];
    p.amount = 125;
    p.payrollBatchTotal = 125;
    const before = JSON.stringify(data);
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
    expect(diagnoseExtendedProjectData(data, projects).find(r => r.kind === 'payments').batchReview.problem).toMatch(/importe/i);
    expect(JSON.stringify(data)).toBe(before);
});

describe('atomic financial assignment', () => {
    let db, originalState, data;
    beforeEach(async () => {
        data = fixture(); data.employees[0].projectId = 'missing';
        originalState = stateManager._state.employees;
        db = new IndexedDBService('whole-financial-' + Math.random()); await db.init();
        for (const project of projects) await db.update('projects', project);
        await db.update('employees', data.employees[0]);
        await db.update('payrollClosures', data.payrollClosures[0]);
        stateManager.setState({ employees: data.employees }, { silent: true });
    });
    afterEach(() => { jest.restoreAllMocks(); db.db.close(); stateManager.setState({ employees: originalState }, { silent: true }); });
    const params = () => ({ action: REPAIR_ACTION.MAP_TO_EXISTING, targetProjectId: 'A',
        employees: [{ id: 'e' }], financialEmployeeIds: ['e'], recoverFinancial: true, _db: db });
    test('durable employee, closure, outbox and memory agree; repeat creates no duplicates', async () => {
        expect((await applyOwnershipRepair(params())).status).toBe(REPAIR_STATUS.OK);
        const employees = await db.getAll('employees'), closures = await db.getAll('payrollClosures');
        expect(closures).toHaveLength(2);
        expect(closures.find(c => c.id === data.payrollClosures[0].id)).toEqual(data.payrollClosures[0]);
        expect(employees[0].loans[0].payments[0].payrollProjectId).toBe('A');
        expect(stateManager._state.employees[0].loans).toEqual(employees[0].loans);
        expect(await db.getAll('mainSyncOutbox')).toHaveLength(1);
        expect((await applyOwnershipRepair(params())).status).toBe(REPAIR_STATUS.NO_OP);
        expect(await db.getAll('payrollClosures')).toHaveLength(2);
        expect(await db.getAll('mainSyncOutbox')).toHaveLength(1);
        db.db.close(); db.db = null; db.isInitialized = false; await db.init();
        expect((await db.getAll('employees'))[0]).toEqual(employees[0]);
    });
    test('missing closure recovery commits once and survives reload without inventing a closure', async () => {
        await db.clear('payrollClosures');
        const result = await applyOwnershipRepair(params());
        expect(result.status).toBe(REPAIR_STATUS.OK);
        expect(result.financialWarnings.length).toBeGreaterThan(0);
        const saved = (await db.getAll('employees'))[0];
        expect(saved.projectId).toBe('A');
        expect(saved.loans[0].payments).toHaveLength(1);
        expect(saved.loans[0].payments[0]).toMatchObject({ id: 'p', amount: 100,
            payrollProjectId: 'A', payrollClosureId: data.payrollClosures[0].id });
        expect(stateManager._state.employees[0]).toEqual(saved);
        expect(await db.getAll('payrollClosures')).toEqual([]);
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);
        expect((await applyOwnershipRepair(params())).status).toBe(REPAIR_STATUS.NO_OP);
        db.db.close(); db.db = null; db.isInitialized = false; await db.init();
        expect((await db.getAll('employees'))[0]).toEqual(saved);
    });
    test('un abono de otra obra en el lote bloquea la operación completa en IndexedDB', async () => {
        batchFixture(data, 'B');
        for (const e of data.employees) await db.update('employees',e);
        const before = await db.getAll('employees');
        expect(await applyOwnershipRepair(params())).toMatchObject({status:REPAIR_STATUS.CONFLICT,reason:expect.stringMatching(/lote/i)});
        expect(await db.getAll('employees')).toEqual(before);
        expect(await db.getAll('payrollClosures')).toEqual(data.payrollClosures);
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);
    });
    test('un intercambio de importes impide modificar empleados, cierres, memoria y outbox', async () => {
        withAmountEvidence(data);
        data.employees[0].loans[0].payments[0].amount = 50;
        data.employees[1].loans[0].payments[0].amount = 100;
        for (const employee of data.employees) await db.update('employees', employee);
        stateManager.setState({ employees: data.employees }, { silent: true });
        const before = await db.getAll('employees');
        const memory = JSON.stringify(stateManager._state.employees);
        expect(await applyOwnershipRepair(params())).toMatchObject({status:REPAIR_STATUS.CONFLICT,reason:expect.stringMatching(/importe/i)});
        expect(await db.getAll('employees')).toEqual(before);
        expect(await db.getAll('payrollClosures')).toEqual(data.payrollClosures);
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);
        expect(JSON.stringify(stateManager._state.employees)).toBe(memory);
    });
    test('conserva el vínculo al reabrir IndexedDB y al repetir la reparación', async () => {
        data = linkedFixture();
        data.employees[0].projectId = 'missing';
        await db.update('employees', data.employees[0]);
        await db.update('payrollClosures', data.payrollClosures[0]);
        stateManager.setState({ employees: data.employees }, { silent: true });
        expect((await applyOwnershipRepair(params())).status).toBe(REPAIR_STATUS.OK);
        db.db.close(); db.db = null; db.isInitialized = false; await db.init();
        const [saved] = await db.getAll('employees');
        const restored = (await db.getAll('payrollClosures')).find(c => c.projectId === 'A');
        expect(saved.loans[0].payments).toHaveLength(1);
        expect(saved.loans[0].payments[0]).toMatchObject({
            id: 'p', payrollProjectId: 'A', payrollClosureId: restored.id, amount: 100
        });
        expect(saved.loans[0].balance).toBe(900);
        expect((await applyOwnershipRepair(params())).status).toBe(REPAIR_STATUS.NO_OP);
        expect(await db.getAll('employees')).toEqual([saved]);
        expect(await db.getAll('mainSyncOutbox')).toHaveLength(1);
    });
    test('foreign closure conflict leaves personnel and financial stores unchanged', async () => {
        await db.update('payrollClosures', { ...data.payrollClosures[0], projectId: 'B' });
        expect((await applyOwnershipRepair(params())).status).toBe(REPAIR_STATUS.CONFLICT);
        expect((await db.getAll('employees'))[0]).toEqual(data.employees[0]);
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);
    });
    test('outbox failure rolls back employee and recovered closure together', async () => {
        const transaction = db.db.transaction.bind(db.db);
        jest.spyOn(db.db, 'transaction').mockImplementation((...args) => {
            const tx = transaction(...args);
            if (args[1] === 'readwrite' && [...args[0]].includes('mainSyncOutbox')) {
                tx.objectStore('mainSyncOutbox').put = () => { throw new Error('outbox failure'); };
            }
            return tx;
        });
        await expect(applyOwnershipRepair(params())).rejects.toThrow();
        expect((await db.getAll('employees'))[0]).toEqual(data.employees[0]);
        expect(await db.getAll('payrollClosures')).toEqual(data.payrollClosures);
        expect(stateManager._state.employees[0]).toEqual(data.employees[0]);
    });
});

test('detecta préstamos intercambiados aunque el total y el número de pagos coincidan', () => {
    const data = batchFixture(fixture());
    const payment = data.employees[0].loans[0].payments[0];
    data.employees[1].loans[0].payments[0].amount = 100;
    for (const e of data.employees) e.loans[0].payments[0].payrollBatchTotal = 200;
    payment.payrollBatchSnapshot = { id:'batch', total:200, paymentRefs:[
        {employeeId:'e', loanId:'l2', paymentId:'p'},
        {employeeId:'other', loanId:'l', paymentId:'p2'}
    ] };
    expect(() => planFinancialRecovery(data)).toThrow(/referencias del lote/);
    payment.payrollBatchSnapshot.paymentRefs[0].loanId = 'l';
    payment.payrollBatchSnapshot.paymentRefs[1].loanId = 'l2';
    const result = planFinancialRecovery(data);
    expect(result.employees[0].loans[0].payments[0]).toMatchObject({id:'p', amount:100});
});

function linkedFixture() {
    const data = fixture();
    const loan = data.employees[0].loans[0];
    loan.projectId = 'A';
    const payment = loan.payments[0];
    delete payment.payrollProjectId;
    delete payment.payrollClosureId;
    Object.assign(payment, { projectId: 'A', payrollBatchId: 'b', payrollBatchTotal: 100,
        payrollExpectedPaymentCount: 1, payrollPeriodStart: '2026-09-01', payrollPeriodEnd: '2026-09-15' });
    Object.assign(data.payrollClosures[0], { loanSettlementBatchId: 'b',
        paymentRefs: [{ employeeId: 'e', loanId: 'l', paymentId: 'p' }] });
    return data;
}

test('recupera la obra de nómina y el cierre por referencia exacta sin duplicar el pago', () => {
    const data = linkedFixture();
    const result = planFinancialRecovery(data);
    const loan = result.employees[0].loans[0];
    expect(loan.balance).toBe(900);
    expect(loan.payments).toHaveLength(1);
    expect(loan.payments[0]).toMatchObject({ id: 'p', amount: 100, projectId: 'A', payrollProjectId: 'A',
        payrollClosureId: result.closures[0].id, payrollBatchId: 'b',
        projectRecovery: { paymentLink: { employeeId: 'e', loanId: 'l', paymentId: 'p', originalPayrollProjectId: null } } });
    const next = { ...data, employees: result.employees, payrollClosures: [...data.payrollClosures, ...result.closures] };
    expect(diagnoseExtendedProjectData(next, projects)).toEqual([]);
    expect(planFinancialRecovery(next)).toMatchObject({ employees: [], closures: [] });
});

test.each(['loan', 'employee', 'payment', 'period', 'voided', 'ambiguous'])('rechaza el cierre incompatible (%s)', reason => {
    const data = linkedFixture();
    const c = data.payrollClosures[0];
    if (reason === 'period') data.employees[0].loans[0].payments[0].payrollPeriodEnd = '2026-09-30';
    else if (reason === 'voided') c.status = 'voided';
    else if (reason === 'ambiguous') data.payrollClosures.push({ ...c, id: 'other', projectId: 'B' });
    else c.paymentRefs[0][reason + 'Id'] = 'other';
    const before = JSON.stringify(data);
    expect(() => planFinancialRecovery(data)).toThrow();
    expect(JSON.stringify(data)).toBe(before);
});

test.each([true, false])('corrige la obra general sin inventar un cierre y conserva la auditoría (lote %s)', withBatch => {
    const data = linkedFixture();
    data.payrollClosures = [];
    const employee = data.employees[0];
    employee.deductions = [];
    const payment = employee.loans[0].payments[0];
    if (!withBatch) delete payment.payrollBatchId;
    payment.projectRecovery = { recoveredAt: 123 };
    const original = JSON.stringify(data);
    expect(diagnoseExtendedProjectData(data, projects).some(r => r.kind === 'payments')).toBe(true);
    const { employees } = planFinancialRecovery(data);
    expect(JSON.stringify(data)).toBe(original);
    const saved = employees[0].loans[0].payments[0];
    expect(saved.payrollProjectId).toBe('A');
    expect(saved.payrollClosureId).toBeUndefined();
    expect(saved.projectRecovery.recoveredAt).toBe(123);
    expect(diagnoseExtendedProjectData({ employees }, projects)).toEqual([]);
    expect(planFinancialRecovery({ ...data, employees }).employees).toEqual([]);
});


function directClosureFixture({ batchId = null, amount = 100, headerOnly = false } = {}) {
    const data = linkedFixture();
    const payment = data.employees[0].loans[0].payments[0];
    const closure = data.payrollClosures[0];
    closure.loanSettlementBatchId = batchId;
    payment.amount = amount;
    payment.payrollBatchTotal = amount;
    if (headerOnly) payment.payrollBatchSnapshot = {id:'b', total:amount, closureId:closure.id};
    else payment.payrollClosureId = closure.id;
    return data;
}
const reviewOf = data => diagnoseExtendedProjectData(data, projects).find(r => r.kind === 'payments')?.batchReview;

test.each([
    {batchId:null,amount:125},
    {batchId:'other-batch',amount:125},
    {batchId:'other-batch',amount:100},
    {batchId:null,amount:125,headerOnly:true}
])('auditoría: bloquea un cierre referenciado con evidencia contradictoria (%j)', options => {
    const data = directClosureFixture(options), before = JSON.stringify(data);
    expect(reviewOf(data).problem).toMatch(/importe|lote/i);
    expect(() => planFinancialRecovery(data)).toThrow(/importe|lote/i);
    expect(JSON.stringify(data)).toBe(before);
});

test.each([false,true])('auditoría: admite un cierre coherente sin ID redundante (cabecera=%s)', headerOnly => {
    const data = directClosureFixture({headerOnly});
    const result = planFinancialRecovery(data), closure = result.closures[0];
    const p = result.employees[0].loans[0].payments[0];
    expect(p).toMatchObject({id:'p',amount:100,payrollClosureId:closure.id});
    expect(closure.rows[0].loans).toBe(100);
    const issue = diagnoseExtendedProjectData(data, projects).find(r => r.kind === 'payments');
    expect(issue.batchReview).toMatchObject({problem:'',amountEvidence:'employee'});
    expect(issue.paymentClosureMissing).toBe(false);
    expect(planFinancialRecovery({...data,employees:result.employees,payrollClosures:[...data.payrollClosures,closure]})).toMatchObject({employees:[],closures:[]});
});

test.each(['refs','voided','period','foreign','ambiguous'])('auditoría: el cierre directo debe ser verificable (%s)', cause => {
    const data = directClosureFixture(), c = data.payrollClosures[0];
    if (cause === 'refs') c.paymentRefs[0].loanId = 'other';
    if (cause === 'voided') c.status = 'voided';
    if (cause === 'period') data.employees[0].loans[0].payments[0].payrollPeriodStart = '2026-08-01';
    if (cause === 'foreign') c.projectId = 'B';
    if (cause === 'ambiguous') data.payrollClosures.push({...c,id:'other',loanSettlementBatchId:'b'});
    expect(() => planFinancialRecovery(data)).toThrow();
    if (cause !== 'foreign') expect(reviewOf(data).problem).not.toBe('');
});

test('auditoría: acepta referencias a origen y a la misma identidad recuperada', () => {
    const data = directClosureFixture(), first = planFinancialRecovery(data);
    const recovered = first.closures[0];
    data.payrollClosures.push(recovered);
    const payment = data.employees[0].loans[0].payments[0];
    payment.payrollBatchSnapshot = {id:'b',total:100,closureId:recovered.id};
    const next = planFinancialRecovery(data);
    expect(next.closures).toEqual([]);
    expect(next.employees[0].loans[0].payments[0]).toMatchObject({
        payrollClosureId:recovered.id,payrollBatchSnapshot:{closureId:recovered.id},amount:100
    });
});

test('auditoría: verifica también el lote del original cuando el cierre recuperado perdió ese ID', () => {
    const data = linkedFixture(), first = planFinancialRecovery(data);
    const restored = first.closures[0];
    restored.loanSettlementBatchId = null;
    data.payrollClosures.push(restored);
    const p = data.employees[0].loans[0].payments[0];
    p.amount = 125; p.payrollBatchTotal = 125;
    expect(reviewOf(data).problem).toMatch(/importe/i);
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
});
test('auditoría: no ignora el original si el cierre ya fue recuperado', () => {
    const data = directClosureFixture(), first = planFinancialRecovery(data);
    data.payrollClosures.push(first.closures[0]);
    data.payrollClosures[0].rows[0].loans = 75;
    expect(reviewOf(data).problem).toMatch(/importe/i);
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
});
test('auditoría: valida también la reasignación de un vínculo si la obra del pago ya es válida', () => {
    const data = directClosureFixture({amount:125}), p = data.employees[0].loans[0].payments[0];
    p.payrollProjectId = 'A';
    expect(() => planFinancialRecovery(data)).toThrow(/importe/i);
});
test('auditoría: no asigna un cierre directo sin referencias de pago verificables', () => {
    const data = directClosureFixture();
    data.payrollClosures[0].paymentRefs = [];
    expect(reviewOf(data).problem).toMatch(/referencias/i);
    expect(() => planFinancialRecovery(data)).toThrow(/referencias/i);
});

function periodFixture() {
    const data = withAmountEvidence(fixture());
    data.payrollClosures = [];
    const p = data.employees[0].loans[0].payments[0], q = data.employees[1].loans[0].payments[0];
    Object.assign(p,{payrollPeriodStart:'2026-09-01',payrollPeriodEnd:'2026-09-15'});
    Object.assign(p.payrollBatchSnapshot,{periodStart:'2026-09-01',periodEnd:'2026-09-15'});
    Object.assign(q,{payrollPeriodStart:'2026-09-01',payrollPeriodEnd:'2026-09-15'});
    return data;
}
test.each(['other-employee','header','reversed','invalid'])('auditoría: rechaza períodos contradictorios o inválidos (%s)', cause => {
    const data = periodFixture(), p = data.employees[0].loans[0].payments[0], q = data.employees[1].loans[0].payments[0];
    if (cause === 'other-employee') Object.assign(q,{payrollPeriodStart:'2026-10-01',payrollPeriodEnd:'2026-10-15'});
    if (cause === 'header') p.payrollBatchSnapshot.periodEnd = '2026-09-30';
    if (cause === 'reversed') {
        for (const record of [p,q]) Object.assign(record,{payrollPeriodStart:'2026-09-20',payrollPeriodEnd:'2026-09-15'});
        p.payrollBatchSnapshot.periodStart = '2026-09-20';
    }
    if (cause === 'invalid') for (const record of [p,q]) record.payrollPeriodStart = '2026-09-31';
    expect(reviewOf(data).problem).toMatch(/período/i);
    expect(() => planFinancialRecovery(data)).toThrow(/período/i);
});
test('auditoría: no inventa períodos faltantes si no hay contradicción', () => {
    const data = periodFixture(), q = data.employees[1].loans[0].payments[0];
    delete q.payrollPeriodStart; delete q.payrollPeriodEnd;
    expect(reviewOf(data).problem).toBe('');
    expect(planFinancialRecovery(data).employees[0].loans[0].payments[0].amount).toBe(100);
});

test.each(['direct-amount','period'])('auditoría: ante %s la transacción no cambia ningún almacén ni memoria', async cause => {
    const data = cause === 'direct-amount' ? directClosureFixture({amount:125}) : periodFixture();
    if (cause === 'period') data.employees[1].loans[0].payments[0].payrollPeriodEnd = '2026-10-15';
    data.employees[0].projectId = 'missing';
    const db = new IndexedDBService('review-513-' + Math.random()); await db.init();
    const previous = stateManager._state.employees;
    try {
        for (const project of projects) await db.update('projects', project);
        for (const employee of data.employees) await db.update('employees', employee);
        for (const closure of data.payrollClosures) await db.update('payrollClosures', closure);
        stateManager.setState({employees:data.employees},{silent:true});
        const before = await db.getAll('employees'), closures = await db.getAll('payrollClosures');
        const memory = JSON.stringify(stateManager._state.employees);
        const result = await applyOwnershipRepair({action:REPAIR_ACTION.MAP_TO_EXISTING,targetProjectId:'A',employees:[{id:'e'}],financialEmployeeIds:['e'],recoverFinancial:true,_db:db});
        expect(result.status).toBe(REPAIR_STATUS.CONFLICT);
        expect(await db.getAll('employees')).toEqual(before);
        expect(await db.getAll('payrollClosures')).toEqual(closures);
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);
        expect(JSON.stringify(stateManager._state.employees)).toBe(memory);
    } finally { db.db.close(); stateManager.setState({employees:previous},{silent:true}); }
});
