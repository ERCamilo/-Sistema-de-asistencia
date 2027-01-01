import { planFinancialRecovery } from '../modules/features/projects/ProjectFinancialRecovery.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../modules/features/payroll/PayrollClosure.js';

function fixture() {
    const options = {
        projectId: 'missing', periodStart: '2026-09-01', periodEnd: '2026-09-15', closedAt: 100,
        rows: [{ _employeeId: 'e', _number: '1', _employeeName: 'Ana', _brutoOriginal: 1000, _loans: 100, monto: 900 }]
    };
    const closure = buildPayrollClosure({...options, fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
    closure.loanSettlementBatchId = 'batch';
    closure.paymentRefs = [{employeeId:'e',loanId:'l',paymentId:'p'}];
    const payment = {id:'p', amount:100, source:'payroll', projectId:'A', payrollProjectId:'A',
        payrollBatchId:'batch', payrollExpectedPaymentCount:1, payrollBatchTotal:100, payrollClosureId:closure.id};
    const loan = {id:'l', projectId:'A', payments:[payment]};
    const employee = {id:'e', projectId:'A', loans:[loan]};
    const input = {employees:[employee], payrollClosures:[closure], projects:[{id:'A',status:'active'},{id:'B',status:'archived'}],
        employeeIds:['e'], targetProjectId:'A', timestamp:500};
    return {input, closure, payment, loan};
}
function rejected(f) {
    const before = JSON.stringify(f.input);
    expect(() => planFinancialRecovery(f.input)).toThrow();
    expect(JSON.stringify(f.input)).toBe(before);
}
test.each(['batch','direct','snapshot','inverse'])('canonical recovery via %s evidence', mode => {
    const f=fixture();
    const {closure,payment}=f;
    if(mode!=='batch') { delete payment.payrollBatchId; closure.loanSettlementBatchId=null; }
    if(mode!=='direct') delete payment.payrollClosureId;
    if(mode==='snapshot') payment.payrollBatchSnapshot={id:'batch',closureId:closure.id,total:100,paymentRefs:closure.paymentRefs};
    const result=planFinancialRecovery(f.input);
    expect(result.closures).toHaveLength(1);
    const p=result.employees[0].loans[0].payments[0];
    expect(p).toMatchObject({id:'p',amount:100,payrollClosureId:result.closures[0].id});
    if(mode!=='batch') expect(p.payrollBatchId).toBeUndefined();
    expect(planFinancialRecovery({...f.input,employees:result.employees,payrollClosures:[closure,...result.closures]}))
        .toMatchObject({employees:[],closures:[]});
});
test.each([
    ['payment id array', f=>{ f.payment.id=['p']; }],
    ['batch id array', f=>{ f.payment.payrollBatchId=['batch']; }],
    ['closure id array', f=>{ f.payment.payrollClosureId=[f.closure.id]; }],
    ['exact reference array', f=>{ f.closure.paymentRefs[0].employeeId=['e']; }],
    ['snapshot id array', f=>{ f.payment.payrollBatchSnapshot={id:['batch']}; }],
    ['primitive snapshot', f=>{ f.payment.payrollBatchSnapshot=true; }],
    ['period array', f=>{ f.payment.payrollPeriodEnd=['2026-09-15']; }],
    ['conflicting batch identities', f=>{ f.payment.payrollBatchSnapshot={id:'another-batch'}; }],
    ['malformed references', f=>{ f.payment.payrollBatchSnapshot={paymentRefs:{paymentId:'p'}}; }],
    ['actual cancellation', f=>{ f.payment.voided=true; }],
    ['foreign loan', f=>{ f.loan.projectId='B'; }],
    ['missing payment', f=>{ f.loan.payments=[]; }],
    ['amount mismatch', f=>{ f.payment.amount=101; f.payment.payrollBatchTotal=101; }]
])('rejects %s before changing the recovery input', (_name,mutate) => {
    const f=fixture(); mutate(f); rejected(f);
});
test('an unrelated foreign payment is not migrated or added to the historical settlement', () => {
    const f=fixture();
    const foreign={id:'other',projectId:'B',payrollProjectId:'B',source:'payroll',amount:25};
    f.loan.payments.push(foreign);
    const result=planFinancialRecovery(f.input);
    expect(result.employees[0].loans[0].payments[1]).toEqual(foreign);
});

test.each(['foreign','ambiguous'])('late missing link to an existing recovered closure rejects %s evidence', kind => {
    const f=fixture();
    const first=planFinancialRecovery(f.input);
    f.input.payrollClosures.push(first.closures[0]);
    delete f.payment.payrollClosureId;
    delete f.payment.payrollBatchId;
    if(kind==='foreign') {
        f.loan.projectId='B';
        f.payment.projectId='B';
        f.payment.payrollProjectId='B';
    } else {
        const other={...first.closures[0],id:'other-closure',projectId:'B'};
        delete other.recovery;
        f.input.payrollClosures.push(other);
    }
    rejected(f);
});

test('a matching compact fingerprint reference remains valid in historical recovery', () => {
    const f = fixture();
    f.payment.payrollPreviewFingerprintRef = 'batch';
    expect(planFinancialRecovery(f.input).closures).toHaveLength(1);
});
test.each(['payroll', 'manual'])('cross-batch fingerprint claim by a %s payment prevents recovery of both affected lots', source => {
    const f = fixture();
    // An unselected employee must not make a contradictory claim invisible.
    f.input.employees.push({ id: 'other-e', projectId: 'B', loans: [{ id: 'other-loan', projectId: 'B',
        payments: [{ id: 'conflicting', source, amount: 25, projectId: 'B',
            payrollBatchId: 'other', payrollPreviewFingerprintRef: 'batch' }] }] });
    rejected(f);
});
test.each(['other', ['batch'], 123])('rejects invalid or contradictory fingerprint reference %p', ref => {
    const f = fixture();
    f.payment.payrollPreviewFingerprintRef = ref;
    rejected(f);
});
