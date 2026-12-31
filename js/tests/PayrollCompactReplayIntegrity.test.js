import { employee, installmentLoan, payrollRow, buildBatch, setupBatch } from './helpers/payrollSettlement.js';
import {
    buildPayrollLoanSettlementBatch,
    applyPayrollLoanSettlementBatch,
    findPayrollLoanSettlementBatch,
    listPayrollLoanSettlementBatches,
    getClosedPayrollPreviewRows,
    undoPayrollLoanSettlementBatch
} from '../modules/features/payroll/PayrollLoanSettlement.js';
import {
    consolidateLoans,
    createLoan,
    getBalance,
    getPayrollDeductionOptions
} from '../modules/features/loans/LoansService.js';

import { buildPayrollClosureDraft, applyPayrollClosureEffects, undoPayrollClosureEffects } from '../modules/features/payroll/PayrollClosureWorkflow.js';
import { planFinancialRecovery } from '../modules/features/projects/ProjectFinancialRecovery.js';
import mergeEmployees from '../modules/services/EmployeeMerge.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';

function verifyReplay({ employees, loans, batch }) {
    const before = JSON.stringify(employees);
    let result;
    try { result = applyPayrollLoanSettlementBatch(employees, batch, { now: 100200 }); }
    finally { expect(JSON.stringify(employees)).toBe(before); }
    expect(result.createdCount).toBe(0);
    expect(result.restoredCount).toBe(0);
    expect(loans.map(getBalance)).toEqual([750,750]);
}

function closedPair(projectId) {
    const employees = [employee('emp-7', 'Persona A'), employee('emp-8', 'Persona B')];
    const rows = employees.map(emp => {
        if (projectId) emp.projectId = projectId;
        const loan = installmentLoan(emp);
        if (projectId) loan.projectId = projectId;
        return payrollRow(emp, loan);
    });
    const options = { employees, rows, projectId, periodStart: '2026-08-01', periodEnd: '2026-08-23', closedAt: 100000 };
    const draft = buildPayrollClosureDraft(options);
    applyPayrollClosureEffects(employees, draft, { now: 100100 });
    return { employees, options, ...draft };
}

function expectRejectedBreakdown(employees, batch) {
    const before = JSON.stringify(employees);
    const listed = findPayrollLoanSettlementBatch(employees, { batchId: batch.id });
    expect(listed).toMatchObject({ incomplete: true, voided: false, total: batch.total });
    expect(listed.lineageConflict).toMatch(/importe|desglose/i);
    expect(getClosedPayrollPreviewRows(employees, batch.periodStart, batch.periodEnd)).toBeNull();
    expect(() => applyPayrollLoanSettlementBatch(employees, batch)).toThrow(/importe|desglose/i);
    expect(() => undoPayrollLoanSettlementBatch(employees, batch.id)).toThrow(/importe|desglose/i);
    expect(JSON.stringify(employees)).toBe(before);
}

test.each([2000, 250.001, -250, null, '250'])('un detalle histórico inválido (%p) no certifica el cobro', value => {
    const { employees, batch, header } = setupBatch();
    header.payrollBatchSnapshot.employees[0].loans[0].amount = value;
    expectRejectedBreakdown(employees, batch);
});

test.each(['vacío', 'malformado', 'pago pendiente'])('se comprueba el desglose de un lote con detalle %s', damage => {
    const { employees, batch, header, loans } = setupBatch();
    const detail = header.payrollBatchSnapshot.employees[1];
    if (damage === 'vacío') detail.loans = [];
    if (damage === 'malformado') detail.loans = { amount: 250 };
    if (damage === 'pago pendiente') {
        loans[1].payments = [];
        detail.loans[0].amount = 2000;
    }
    expectRejectedBreakdown(employees, batch);
});

test('una cabecera antigua sin lista de préstamos sigue siendo válida si coinciden los pagos', () => {
    const fixture = setupBatch();
    delete fixture.header.payrollBatchSnapshot.employees[0].loans;
    verifyReplay(fixture);
    expect(undoPayrollLoanSettlementBatch(fixture.employees, fixture.batch.id).voidedCount).toBe(2);
});

test.each(['compensar', 'intercambiar'])('dos préstamos no pueden %s sus importes aunque coincida el total', mode => {
    const emp = employee('emp-7', 'Persona A');
    const loans = [installmentLoan(emp, 1000), installmentLoan(emp, 600)];
    const details = loans.map(loan => payrollRow(emp, loan)._loanDetails[0]);
    const row = payrollRow(emp, loans[0], 1, { _loans: 400, monto: 1100, _loanDetails: details });
    const batch = buildBatch([emp], [row]);
    applyPayrollLoanSettlementBatch([emp], batch, { now: 100100 });
    const summary = loans[0].payments[0].payrollBatchSnapshot.employees[0].loans;
    expect(summary.map(loan => loan.amount)).toEqual([250, 150]);
    expect(findPayrollLoanSettlementBatch([emp], { batchId: batch.id }).incomplete).toBe(false);
    summary[0].amount = mode === 'compensar' ? 200 : 150;
    summary[1].amount = 400 - summary[0].amount;
    expectRejectedBreakdown([emp], batch);
});

function legacyPreview() {
    const emp = employee('emp-7', 'Persona A');
    const loan = installmentLoan(emp);
    const row = payrollRow(emp, loan);
    delete row._loanDetails[0].selectedAmount;
    const batch = buildBatch([emp], [row]);
    applyPayrollLoanSettlementBatch([emp], batch, { now: 100100 });
    const snapshot = loan.payments[0].payrollBatchSnapshot;
    // main stored zero for an omitted selection, although it deducted the selected charges.
    snapshot.previewRows[0]._loanDetails[0].selectedAmount = 0;
    return { emp, loan, batch, snapshot };
}

test('el cero histórico de una selección omitida permite consultar, reentregar y anular una cuota comprobada', () => {
    const { emp, loan, batch } = legacyPreview();
    const before = JSON.stringify(emp);
    expect(getBalance(loan)).toBe(750);
    expect(findPayrollLoanSettlementBatch([emp], { batchId: batch.id })).toMatchObject({ incomplete: false, total: 250 });
    expect(applyPayrollLoanSettlementBatch([emp], batch).createdCount).toBe(0);
    expect(JSON.stringify(emp)).toBe(before);
    expect(undoPayrollLoanSettlementBatch([emp], batch.id).voidedCount).toBe(1);
    expect(getBalance(loan)).toBe(1000);
});

test.each(['fecha', 'importe', 'referencia'])('un cero antiguo no excusa una contradicción de %s', damage => {
    const { emp, batch, snapshot } = legacyPreview();
    const charge = snapshot.previewRows[0]._loanDetails[0].selectedCharges[0];
    if (damage === 'fecha') charge.dueDate = '2030-01-01';
    if (damage === 'importe') charge.amount = 240;
    if (damage === 'referencia') snapshot.paymentRefs[0].paymentId = 'otro';
    const before = JSON.stringify(emp);
    expect(() => undoPayrollLoanSettlementBatch([emp], batch.id)).toThrow();
    expect(JSON.stringify(emp)).toBe(before);
});

test('una selección explícita de la nómina no permite cambiar el importe guardado a cero', () => {
    const { employees, batch, header } = setupBatch();
    header.payrollBatchSnapshot.previewRows[0]._loanDetails[0].selectedAmount = 0;
    expect(findPayrollLoanSettlementBatch(employees, { batchId: batch.id }).incomplete).toBe(true);
});

function sameBatchSuccessor() {
    const first = closedPair();
    const { employees, options, closure } = first;
    undoPayrollClosureEffects(employees, closure, { now: 100150 });
    const second = buildPayrollClosureDraft({ ...options, closedAt: 100200, supersedesId: closure.id });
    expect(second.batch.id).toBe(first.batch.id);
    expect(second.closure.id).not.toBe(closure.id);
    const delivered = JSON.parse(JSON.stringify(employees));
    applyPayrollClosureEffects(delivered, second, { now: 100200 });
    return { first, second, delivered };
}

test.each([0, 1])('un sucesor del mismo lote completa el envío parcial empezando por %i', index => {
    const { first, second, delivered } = sameBatchSuccessor();
    const { employees } = first;
    employees[index] = delivered[index];
    applyPayrollClosureEffects(employees, second, { now: 100300 });
    const after = JSON.stringify(employees);
    applyPayrollClosureEffects(employees, second, { now: 100400 });
    expect(JSON.stringify(employees)).toBe(after);
    expect(employees.map(e => getBalance(e.loans[0]))).toEqual([750, 750]);
    expect(employees.map(e => e.loans[0].payments[0].payrollClosureId)).toEqual([second.closure.id, second.closure.id]);
    expect(undoPayrollClosureEffects(employees, second.closure).voidedPaymentCount).toBe(2);
});

test.each(['anterior', 'ajeno', 'sin cierre'])('no revive los cobros de un cierre sustituido desde un borrador %s', kind => {
    const { first, second, delivered } = sameBatchSuccessor();
    undoPayrollClosureEffects(delivered, second.closure, { now: 100300 });
    const replay = { ...first.batch };
    if (kind === 'ajeno') replay.closureId = 'ajeno';
    if (kind === 'sin cierre') delete replay.closureId;
    const before = JSON.stringify(delivered);
    expect(() => applyPayrollLoanSettlementBatch(delivered, replay, { now: 100400 })).toThrow(/cierre/i);
    expect(JSON.stringify(delivered)).toBe(before);
});

test('dos detalles de un préstamo no pueden cobrar la primera cuota dos veces', () => {
    const emp = employee('emp-7', 'Persona A');
    const loan = installmentLoan(emp);
    const row = payrollRow(emp, loan, 1, { _loans: 750, monto: 750 });
    const selectedCharges = getPayrollDeductionOptions(loan, '2026-09-01').slice(0, 2);
    expect(selectedCharges.map(charge => charge.amount)).toEqual([250, 250]);
    row._loanDetails.push({ ...row._loanDetails[0], selectedAmount: 500, selectedCharges });
    const batch = buildPayrollLoanSettlementBatch({
        employees: [emp], rows: [row], periodStart: '2026-08-01', periodEnd: '2026-09-01', createdAt: 100000
    });
    const before = JSON.stringify(emp);
    expect(() => applyPayrollLoanSettlementBatch([emp], batch, { now: 100100 })).toThrow(/cargo|cuota/i);
    expect(JSON.stringify(emp)).toBe(before);
});

test('una cuota de 250 admite cobrar menos pero nunca 500', () => {
    const emp = employee('emp-7', 'Persona A');
    const loan = installmentLoan(emp);
    const row = payrollRow(emp, loan, 1, { _loans: 500, monto: 1000 });
    expect(row._loanDetails[0].selectedCharges[0].amount).toBe(250);
    row._loanDetails[0].selectedAmount = 500;
    const before = JSON.stringify(emp);
    expect(() => applyPayrollLoanSettlementBatch([emp], buildBatch([emp], [row]))).toThrow(/importe|cargo/i);
    expect(JSON.stringify(emp)).toBe(before);
    row._loanDetails[0].selectedAmount = row._loans = 100;
    row.monto = 1400;
    applyPayrollLoanSettlementBatch([emp], buildBatch([emp], [row]));
    expect(getBalance(loan)).toBe(900);
});

function correctionFor(options, closure, rows = options.rows) {
    return buildPayrollClosureDraft({
        ...options, rows: rows.map(row => ({ ...row, monto: row.monto + 25, _brutoOriginal: row._brutoOriginal + 25 })),
        closedAt: 100200, supersedesId: closure.id
    });
}

test.each([[0, false], [1, false], [0, true], [1, true]])(
    'corrección parcial del empleado %i (anulada antes %p) se completa una sola vez', (index, cancelled) => {
        const { employees, options, closure } = closedPair();
        if (cancelled) undoPayrollClosureEffects(employees, closure, { now: 100150 });
        const correction = correctionFor(options, closure);
        const delivered = JSON.parse(JSON.stringify(employees));
        applyPayrollClosureEffects(delivered, correction, { now: 100200 });
        employees[index] = delivered[index];
        for (let i = 0; i < 2; i++) {
            applyPayrollClosureEffects(employees, correction, { now: 100300 + i });
            expect(employees.map(e => e.loans[0].payments.length)).toEqual([1, 1]);
            expect(employees.map(e => getBalance(e.loans[0]))).toEqual([750, 750]);
            expect(findPayrollLoanSettlementBatch(employees, { batchId: correction.batch.id })).toMatchObject({
                incomplete: false, closureId: correction.closure.id
            });
        }
        expect(undoPayrollClosureEffects(employees, correction.closure).voidedPaymentCount).toBe(2);
    }
);

test.each(['referencia', 'empleado'])('un reenvío parcial no sobrescribe un importe contradictorio de %s', damage => {
    const { employees, options, closure } = closedPair();
    const correction = correctionFor(options, closure);
    const delivered = JSON.parse(JSON.stringify(employees));
    applyPayrollClosureEffects(delivered, correction, { now: 100200 });
    employees[1] = delivered[1];
    const snapshot = employees[0].loans[0].payments[0].payrollBatchSnapshot;
    if (damage === 'referencia') snapshot.paymentRefs[1].amount = 251;
    else snapshot.employees[0].paymentAmount = 999;
    const before = JSON.stringify(employees);
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100300 })).toThrow(/importe|desglose/i);
    expect(JSON.stringify(employees)).toBe(before);
});

test.each([0, 1])('una corrección parcial con alta de otra persona conserva ambos cobros (llegó %i)', index => {
    const { employees, options, closure } = closedPair();
    const third = employee('emp-9', 'Persona C');
    employees.push(third);
    const rows = [...options.rows, payrollRow(third, installmentLoan(third))];
    const correction = buildPayrollClosureDraft({ ...options, rows, closedAt: 100200, supersedesId: closure.id });
    const full = JSON.parse(JSON.stringify(employees));
    applyPayrollClosureEffects(full, correction, { now: 100200 });
    employees[index] = full[index];
    for (const now of [100300, 100400]) {
        applyPayrollClosureEffects(employees, correction, { now });
        expect(employees.map(e => e.loans[0].payments.length)).toEqual([1, 1, 1]);
        expect(employees.map(e => getBalance(e.loans[0]))).toEqual([750, 750, 750]);
    }
    expect(undoPayrollClosureEffects(employees, correction.closure).voidedPaymentCount).toBe(3);
});

describe.each([false, true])('entrega del alta nueva con proyectos activos %p', scoped => {
    afterEach(() => { resetEntityScope(); setProjectsEnabled(false); });

    test.each(['2', '02', '12', 'old-02', 'ambiguous-02'])('completa o rechaza sin cambios la entrega %s', delivery => {
        const subset = delivery.split('-').at(-1);
        const projectId = scoped ? 'obra' : undefined;
        if (scoped) {
            setProjectsEnabled(true);
            replaceEntityScope({ enabled: true, projectId, defaultProjectId: projectId });
        }
        const { employees, options, closure } = closedPair(projectId);
        const third = employee('emp-9', 'Persona C');
        const loan = installmentLoan(third);
        if (scoped) third.projectId = loan.projectId = projectId;
        employees.push(third);
        const rows = [...options.rows, payrollRow(third, loan)];
        const correction = correctionFor(options, closure, rows);
        const delivered = JSON.parse(JSON.stringify(employees));
        applyPayrollClosureEffects(delivered, correction, { now: 100210 });
        if (delivery.includes('-')) {
            // Older projects preserved the predecessor closure on new and
            // transferred payments alike, but never stored the previous lot.
            for (const e of delivered) delete e.loans[0].payments[0].payrollPreviousBatchId;
            if (!scoped && delivery.startsWith('old-')) delete delivered[2].loans[0].payments[0].payrollSupersedesClosureId;
            if (delivery.startsWith('ambiguous-')) delivered[0].loans[0].payments[0].recordedAt = 100210;
        }
        for (const index of subset) employees[index] = delivered[index];
        if (delivery.startsWith('ambiguous-')) {
            const before = JSON.stringify(employees);
            expect(() => applyPayrollClosureEffects(employees, correction, { now: 100300 })).toThrow(/incompleto/);
            expect(JSON.stringify(employees)).toBe(before);
            return;
        }
        applyPayrollClosureEffects(employees, correction, { now: 100300 });
        const after = JSON.stringify(employees);
        applyPayrollClosureEffects(employees, correction, { now: 100400 });
        expect(JSON.stringify(employees)).toBe(after);
        expect(employees.map(e => e.loans[0].payments.length)).toEqual([1, 1, 1]);
        expect(employees.map(e => getBalance(e.loans[0]))).toEqual([750, 750, 750]);
        expect(undoPayrollClosureEffects(employees, correction.closure).voidedPaymentCount).toBe(3);
        expect(employees.map(e => getBalance(e.loans[0]))).toEqual([1000, 1000, 1000]);
    });
});

test('una corrección con alta nueva no puede esconder una referencia antigua distinta', () => {
    const { employees, options, closure } = closedPair();
    const third = employee('emp-9', 'Persona C');
    employees.push(third);
    const rows = [...options.rows, payrollRow(third, installmentLoan(third))];
    const correction = buildPayrollClosureDraft({ ...options, rows, closedAt: 100200, supersedesId: closure.id });
    const full = JSON.parse(JSON.stringify(employees));
    applyPayrollClosureEffects(full, correction, { now: 100200 });
    employees[1] = full[1];
    employees[0].loans[0].payments[0].payrollBatchSnapshot.paymentRefs[1].paymentId = 'otra-referencia';
    const before = JSON.stringify(employees);
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100300 })).toThrow(/Nómina|cierre/);
    expect(JSON.stringify(employees)).toBe(before);
});

function consolidatedDraft(projectId) {
    const emp = employee('emp-7', 'Persona A');
    if (projectId) emp.projectId = projectId;
    const ids = [1000, 500].map(principal => createLoan(emp, { principal, interestRate: 0, startDate: '2026-08-02' }).id);
    const { consolidatedLoan: loan } = consolidateLoans(emp, {
        loanIds: ids, installmentCount: 3, interestRate: 0, startDate: '2026-08-10'
    });
    if (projectId) for (const item of emp.loans) item.projectId = projectId;
    const options = {
        projectId, employees: [emp], rows: [payrollRow(emp, loan)], periodStart: '2026-08-01', periodEnd: '2026-08-23', closedAt: 100000
    };
    const draft = buildPayrollClosureDraft(options);
    applyPayrollClosureEffects([emp], draft, { now: 100100 });
    const other = JSON.parse(JSON.stringify(emp));
    return { emp, other, loan, options, draft };
}

function recoveredSplit() {
    const { emp, loan, draft } = consolidatedDraft('old');
    undoConsolidation(emp, loan.id, { at: 100150 });
    emp.projectId = 'new';
    const plan = planFinancialRecovery({
        employees: [emp], employeeIds: [emp.id], payrollClosures: [draft.closure],
        projects: [{ id: 'new', status: 'active' }], targetProjectId: 'new', timestamp: 100200
    });
    return { emp, loan, recovered: plan.employees[0], closure: plan.closures[0], batch: draft.batch };
}

test.each(['restaurar', 'sincronizar'])('recuperar una obra permite %s sin perder el cierre nuevo', action => {
    const { emp, loan, recovered, closure, batch } = recoveredSplit();
    const copies = action === 'restaurar' ? [recovered] : [mergeEmployees(recovered, emp), mergeEmployees(emp, recovered)];
    for (const copy of copies) {
        const isolated = JSON.parse(JSON.stringify(copy));
        restoreConsolidation(isolated, loan.id, { at: 100250 });
        expect(getAccountSummary(isolated).balance).toBe(1000);
        expect(findPayrollLoanSettlementBatch([isolated], { batchId: batch.id })).toMatchObject({
            incomplete: false, projectId: 'new', closureId: closure.id
        });
        expect(undoPayrollClosureEffects([isolated], closure, { now: 100300 }).voidedPaymentCount).toBe(1);
        expect(getAccountSummary(isolated).balance).toBe(1500);
    }
});

test.each(['importe', 'origen', 'comprobante'])('la recuperación no oculta un cambio de %s', damage => {
    const { loan, recovered } = recoveredSplit();
    const root = recovered.loans.find(item => item.id === loan.id).payments[0];
    if (damage === 'importe') root.amount += 1;
    if (damage === 'origen') root.projectRecovery.originalProjectId = 'otra';
    if (damage === 'comprobante') root.payrollBatchSnapshot.total += 1;
    const before = JSON.stringify(recovered);
    expect(() => restoreConsolidation(recovered, loan.id, { at: 100250 })).toThrow();
    expect(JSON.stringify(recovered)).toBe(before);
});

test('corregir solo el sueldo mientras otro equipo separa la deuda no la duplica', () => {
    const { emp, other, loan, options, draft } = consolidatedDraft();
    undoConsolidation(other, loan.id, { at: 100150 });
    applyPayrollClosureEffects([emp], correctionFor(options, draft.closure), { now: 100200 });
    expect([emp, other].map(e => getAccountSummary(e).balance)).toEqual([1000, 1000]);
    for (const pair of [[emp, other], [other, emp]]) {
        expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
    }
});

test('cambiar solo el sueldo después de restaurar tampoco revive una nómina anulada fuera', () => {
    const { emp, other, loan, options, draft } = consolidatedDraft();
    undoConsolidation(emp, loan.id, { at: 100120 });
    const clock = jest.spyOn(Date, 'now').mockReturnValue(100140);
    try { undoPayrollClosureEffects([other], draft.closure, { now: 100140 }); }
    finally { clock.mockRestore(); }
    restoreConsolidation(emp, loan.id, { at: 100160 });
    applyPayrollClosureEffects([emp], correctionFor(options, draft.closure), { now: 100200 });
    expect([emp, other].map(e => getAccountSummary(e).balance)).toEqual([1000, 1500]);
    for (const pair of [[emp, other], [other, emp]]) {
        expect(() => mergeEmployees(...pair)).toThrow(/Conflicto de nómina/);
    }
});

test('una entrega parcial no permite adivinar qué abono pertenecía al cierre anterior', () => {
    const { employees, options, closure } = closedPair();
    const correction = correctionFor(options, closure);
    const delivered = JSON.parse(JSON.stringify(employees));
    applyPayrollClosureEffects(delivered, correction, { now: 100200 });
    employees[0] = delivered[0];
    const remaining = employees[1].loans[0].payments[0];
    remaining.payrollPreviewFingerprint = '  ';
    delete remaining.payrollPreviewFingerprintRef;
    const before = JSON.stringify(employees);
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100300 })).toThrow(/Nómina/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('quitar todos los descuentos exige anular primero los pagos anteriores', () => {
    const { employees, options, closure } = closedPair();
    const rows = options.rows.map(row => ({ ...row, _loans: 0, _loanDetails: [], monto: 1500 }));
    const correction = buildPayrollClosureDraft({ ...options, rows, closedAt: 100300, supersedesId: closure.id });
    expect(correction.batch).toBeNull();
    const before = JSON.stringify(employees);
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100200 })).toThrow(/cierre anterior/);
    expect(JSON.stringify(employees)).toBe(before);
    undoPayrollClosureEffects(employees, closure, { now: 100250 });
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100300 })).not.toThrow();
    expect(employees.map(e => getBalance(e.loans[0]))).toEqual([1000, 1000]);
});

test('una corrección no puede abandonar un cobro activo del cierre original', () => {
    const { employees, options, closure } = closedPair();
    const correction = correctionFor(options, closure, options.rows.slice(0, 1));
    const before = JSON.stringify(employees);
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100200 })).toThrow(/Nómina|cierre/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('un cierre inválido debe rechazarse antes de anular cualquier pago', () => {
    const { employees, closure } = closedPair('obra');
    closure.fingerprint = 'incompatible';
    const before = JSON.stringify(employees);
    expect(() => undoPayrollClosureEffects(employees, closure, { now: 100200 })).toThrow(/cierre/);
    expect(JSON.stringify(employees)).toBe(before);
});

test.each(['referencia', 'huella'])('una corrección no reemplaza la %s dañada del cierre anterior', damage => {
    const { employees, options, closure, batch } = closedPair();
    const correction = correctionFor(options, closure);
    expect(correction.batch.id).not.toBe(batch.id);
    if (damage === 'referencia') employees[0].loans[0].payments[0].payrollBatchSnapshot.paymentRefs[0].paymentId = 'alien';
    else delete employees[1].loans[0].payments[0].payrollPreviewFingerprintRef;
    const before = JSON.stringify(employees);
    expect(() => applyPayrollClosureEffects(employees, correction, { now: 100200 })).toThrow(/Nómina|huella/i);
    expect(JSON.stringify(employees)).toBe(before);
});

test('la recuperación de obra permite anular sin perder el comprobante original', () => {
    const { employees, closure, batch } = closedPair('old');
    for (const emp of employees) emp.projectId = 'new';
    const plan = planFinancialRecovery({
        employees, employeeIds: employees.map(e => e.id), payrollClosures: [closure],
        projects: [{ id: 'new', status: 'active' }], targetProjectId: 'new', timestamp: 100200
    });
    expect(plan.closures).toHaveLength(1);
    expect(plan.employees[0].loans[0].payments[0].projectRecovery.originalBatchSnapshot.previewFingerprint).toBe(batch.previewFingerprint);
    const tampered = JSON.parse(JSON.stringify(plan.employees));
    tampered[1].loans[0].payments[0].projectRecovery.originalProjectId = 'unrelated';
    expect(findPayrollLoanSettlementBatch(tampered, { batchId: batch.id }).incomplete).toBe(true);
    expect(undoPayrollClosureEffects(plan.employees, plan.closures[0], { now: 100300 }).voidedPaymentCount).toBe(2);
    expect(plan.employees.map(e => getBalance(e.loans[0]))).toEqual([1000, 1000]);
});

test('un préstamo repetido del segundo empleado no deja al primero sin su abono', () => {
    const { employees, batch } = setupBatch();
    const loans = employees[1].loans;
    loans.unshift({ ...loans[0], payments: [] });
    const before = JSON.stringify(employees);
    expect(() => undoPayrollLoanSettlementBatch(employees, batch.id, { now: 100200 })).toThrow();
    expect(JSON.stringify(employees)).toBe(before);
});

test.each(['id', 'referencias'])('la anulación exige que coincidan cierre y lote (%s)', damage => {
    const { employees, closure } = closedPair();
    if (damage === 'id') closure.id = 'otro-cierre';
    else closure.paymentRefs.pop();
    const before = JSON.stringify(employees);
    expect(() => undoPayrollClosureEffects(employees, closure, { now: 100200 })).toThrow(/cierre|referencias/i);
    expect(JSON.stringify(employees)).toBe(before);
});

test('dos empleados: reentrega de lote con huella compacta de main es idempotente', () => {
    verifyReplay(setupBatch());
});

test('dos empleados: reentrega con huellas legacy embebidas sigue siendo idempotente', () => {
    const context = setupBatch();
    context.sibling.payrollPreviewFingerprint = context.batch.previewFingerprint;
    delete context.sibling.payrollPreviewFingerprintRef;
    verifyReplay(context);
});

test.each([undefined, null, '  '])('reentrega sin huella ni referencia válida (%p) no modifica la nómina', ref => {
    const { employees, batch, sibling } = setupBatch();
    if (ref === undefined) delete sibling.payrollPreviewFingerprintRef;
    else sibling.payrollPreviewFingerprintRef = ref;
    const before = JSON.stringify(employees);
    expect(() => applyPayrollLoanSettlementBatch(employees, batch, { now: 100200 })).toThrow(/Nómina|vista previa/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('cabecera ausente: no se acepta un reintento sin evidencia de huella', () => {
    const {employees, batch, header} = setupBatch();
    delete header.payrollPreviewFingerprint;
    delete header.payrollBatchSnapshot;
    const before = JSON.stringify(employees);
    expect(() => applyPayrollLoanSettlementBatch(employees,batch,{now:100200})).toThrow(/Nómina|vista previa/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('referencia explícita a otro lote no debe autorizar reentrega aunque coincida la huella', () => {
    const {employees, batch, sibling} = setupBatch();
    const foreign = employee('emp-99','Persona ajena');
    const foreignLoan = installmentLoan(foreign);
    foreignLoan.payments.push({id:'other-payment',source:'payroll',payrollBatchId:'OTHER-BATCH',payrollPreviewFingerprint:batch.previewFingerprint});
    employees.push(foreign);
    sibling.payrollPreviewFingerprintRef='OTHER-BATCH';
    const before = JSON.stringify(employees);
    expect(() => applyPayrollLoanSettlementBatch(employees,batch,{now:100200})).toThrow(/Nómina|vista previa/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('dos copias de huella contradictorias bloquean incluso si la cabecera contiene el valor esperado', () => {
    const {employees, batch, header} = setupBatch();
    header.payrollBatchSnapshot.previewFingerprint='{"different":true}';
    const before = JSON.stringify(employees);
    expect(() => applyPayrollLoanSettlementBatch(employees,batch,{now:100200})).toThrow(/Nómina|vista previa/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('lote contradictorio debe aparecer incompleto y anulación no debe modificarlo', () => {
    const {employees, batch, sibling} = setupBatch();
    sibling.payrollPreviewFingerprint='huella incompatible';
    const before = JSON.stringify(employees);
    const listed = findPayrollLoanSettlementBatch(employees,{batchId:batch.id});
    expect(listed.incomplete).toBe(true);
    expect(listed.fingerprintConflict).toBeTruthy();
    expect(listPayrollLoanSettlementBatches(employees,{previewFingerprint:batch.previewFingerprint})).toEqual([]);
    expect(() => undoPayrollLoanSettlementBatch(employees,batch.id,{now:100200})).toThrow(/huella/i);
    expect(JSON.stringify(employees)).toBe(before);
});
