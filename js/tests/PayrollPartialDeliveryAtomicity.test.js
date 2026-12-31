import { applyPayrollClosureEffects, buildPayrollClosureDraft } from '../modules/features/payroll/PayrollClosureWorkflow.js';
import { findPayrollLoanSettlementBatch } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { createLoan, getBalance, getPayrollDeductionOptions } from '../modules/features/loans/LoansService.js';

function fixture({ apply = true } = {}) {
    const employees = ['e1', 'e2'].map((id, index) => ({
        id, number: String(index + 1), name: id, loans: [], updatedAt: 1
    }));
    const loans = employees.map(employee => createLoan(employee, {
        principal: 1000, interestRate: 0, startDate: '2026-08-02',
        installmentMode: 'installments', installmentCount: 4, installmentFrequencyWeeks: 2
    }));
    const rows = employees.map((employee, index) => {
        const loan = loans[index];
        const selectedCharges = getPayrollDeductionOptions(loan, '2026-08-23').slice(0, 1);
        const selectedAmount = selectedCharges.reduce((sum, charge) => sum + charge.amount, 0);
        return { id: index + 1, nombre: employee.name, monto: 1500 - selectedAmount,
            _brutoOriginal: 1500, _bonuses: 0, _deductions: 0, _loans: selectedAmount,
            _employeeId: employee.id, _employeeName: employee.name, _number: employee.number,
            _loanDetails: [{ loanId: loan.id, balance: getBalance(loan),
                selectedCharges, selectedAmount }]
        };
    });
    const draft = buildPayrollClosureDraft({
        employees, rows, periodStart: '2026-08-01', periodEnd: '2026-08-23', closedAt: 100000
    });
    const execute = () => applyPayrollClosureEffects(employees, draft, { now: 100200 });
    const listed = () => findPayrollLoanSettlementBatch(employees, { batchId: draft.batch.id });
    if (apply) {
        expect(execute().loanResult.createdCount).toBe(2);
        expect(listed()).toMatchObject({ incomplete: false, voided: false, total: 500 });
    }
    const header = loans[0].payments[0];
    const sibling = loans[1].payments[0];
    const removeSibling = () => loans[1].payments.splice(0, 1);
    return { employees, loans, draft, execute, listed, header, sibling, removeSibling };
}

test('partial legitimate closure delivery is completed once, with exact preserved references', () => {
    const f = fixture();
    f.removeSibling();
    const array = f.loans[0].payments;
    const snapshot = JSON.stringify(f.header);
    expect(f.execute().loanResult.createdCount).toBe(1);
    expect(f.loans[0].payments).toBe(array);
    expect(f.loans[0].payments[0]).toBe(f.header);
    expect(JSON.stringify(f.header)).toBe(snapshot);
    expect(f.listed()).toMatchObject({ incomplete: false, voided: false, closureId: f.draft.closure.id });
    expect(f.loans.map(getBalance)).toEqual([750, 750]);
    const after = JSON.stringify(f.employees);
    expect(f.execute().loanResult).toMatchObject({ createdCount: 0, restoredCount: 0 });
    expect(JSON.stringify(f.employees)).toBe(after);
});

test.each([
    ['conflicting total', f => {
        f.removeSibling();
        f.header.payrollBatchTotal = 999;
        f.header.payrollBatchSnapshot.total = 999;
    }],
    ['conflicting absent identity', f => {
        f.removeSibling();
        f.header.payrollBatchSnapshot.paymentRefs[1].paymentId = 'unrelated';
    }],
    ['conflicting absent amount', f => {
        f.removeSibling();
        f.header.payrollBatchSnapshot.paymentRefs[1].amount = 251;
    }],
    ['manual origin', f => { f.sibling.source = 'manual'; }],
    ['unrelated closure', f => {
        f.header.payrollClosureId = 'different-closure';
        f.sibling.payrollClosureId = 'different-closure';
        f.header.payrollBatchSnapshot.closureId = 'different-closure';
    }]
])('closure workflow rejects %s atomically', (_, modify) => {
    const f = fixture();
    modify(f);
    const before = JSON.stringify(f.employees);
    const original = f.loans[0].payments[0];
    expect(() => f.execute()).toThrow(/Nómina/);
    expect(JSON.stringify(f.employees)).toBe(before);
    expect(f.loans[0].payments[0]).toBe(original);
});

test('invalid incoming reference set leaves a pristine ledger unchanged', () => {
    const f = fixture({ apply: false });
    f.draft.batch.paymentRefs[1].paymentId = 'not-the-item';
    const before = JSON.stringify(f.employees);
    expect(() => f.execute()).toThrow(/Nómina/);
    expect(JSON.stringify(f.employees)).toBe(before);
});

test('validation of projected state prevents partially applied malformed incoming amount', () => {
    const f = fixture({ apply: false });
    // Valid first item, altered second amount; do not trust a writer that
    // creates one payment before discovering the second is contradictory.
    f.draft.batch.items[1].amount = 251;
    const before = JSON.stringify(f.employees);
    expect(() => f.execute()).toThrow();
    expect(JSON.stringify(f.employees)).toBe(before);
});
