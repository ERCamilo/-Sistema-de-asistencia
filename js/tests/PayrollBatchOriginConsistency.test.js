import {
    buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, findPayrollLoanSettlementBatch,
    getClosedPayrollPreviewRows, undoPayrollLoanSettlementBatch
} from '../modules/features/payroll/PayrollLoanSettlement.js';
import {createLoan, recordPayment, getPayrollDeductionOptions, getBalance} from '../modules/features/loans/LoansService.js';

function fixture() {
    const employees=['a','b'].map(id=>({id,name:id,number:id,loans:[]}));
    const rows=employees.map(e=>{
        const l=createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-02',
            installmentMode:'installments',installmentCount:4,installmentFrequencyWeeks:2});
        const selectedCharges=getPayrollDeductionOptions(l,'2026-08-23').slice(0,1);
        const amount=selectedCharges.reduce((sum,r)=>sum+r.amount,0);
        return {_employeeId:e.id,_number:e.number,_loans:amount,_loanDetails:[{loanId:l.id,selectedAmount:amount,selectedCharges}],
            monto:1500-amount,_brutoOriginal:1500};
    });
    const batch=buildPayrollLoanSettlementBatch({employees,rows,periodStart:'2026-08-01',periodEnd:'2026-08-23',createdAt:100000});
    applyPayrollLoanSettlementBatch(employees,batch,{now:100100});
    const loan=employees[0].loans[0];
    const extra=recordPayment(employees[0],loan.id,{amount:25,date:'2026-08-20',source:'manual'});
    // The conflicting payment may arrive before the real header.
    loan.payments.splice(loan.payments.indexOf(extra),1);
    loan.payments.unshift(extra);
    return {employees,loan,extra,batch};
}

test.each([
    ['primary ID', (p,b)=>{ p.payrollBatchId=b.id; }],
    ['header and wrong displayed period', (p,b)=>{ p.payrollBatchId=b.id;p.payrollBatchSnapshot={id:b.id,periodStart:'2030-01-01',periodEnd:'2030-01-15'}; }],
    ['only compact fingerprint reference', (p,b)=>{ p.payrollPreviewFingerprintRef=b.id; }],
    ['only snapshot ID', (p,b)=>{ p.payrollBatchSnapshot={id:b.id}; }],
    ['another primary and this fingerprint reference', (p,b)=>{ p.payrollBatchId='OTHER'; p.payrollPreviewFingerprintRef=b.id; }],
    ['another primary and this snapshot', (p,b)=>{ p.payrollBatchId='OTHER'; p.payrollBatchSnapshot={id:b.id}; }],
    ['already voided manual claim', (p,b)=>{ p.payrollBatchId=b.id;p.voided=true; }],
    ['missing declared source', (p,b)=>{ p.payrollBatchId=b.id;delete p.source; }]
])('contradictory %s cannot authorize replay, historical preview or cancellation',(_,claim)=>{
    const {employees,extra,batch}=fixture();
    claim(extra,batch);
    const before=JSON.stringify(employees);
    expect(()=>applyPayrollLoanSettlementBatch(employees,batch,{now:200000})).toThrow();
    const listed=findPayrollLoanSettlementBatch(employees,{batchId:batch.id});
    expect(listed).toMatchObject({incomplete:true,voided:false,total:500});
    expect(listed.lineageConflict).toMatch(/origen del abono/);
    expect(findPayrollLoanSettlementBatch(employees,{periodStart:batch.periodStart,periodEnd:batch.periodEnd})?.id).toBe(batch.id);
    expect(getClosedPayrollPreviewRows(employees,batch.periodStart,batch.periodEnd)).toBeNull();
    expect(()=>undoPayrollLoanSettlementBatch(employees,batch.id,{now:200000})).toThrow();
    expect(JSON.stringify(employees)).toBe(before);
});

test('se bloquean todos los lotes mencionados por un recibo contradictorio y solo esos lotes', () => {
    const { employees, extra, batch } = fixture();
    const others = ['c', 'd', 'e'].map(id => {
        const emp = { id, name: id, number: id, loans: [] };
        const loan = createLoan(emp, { principal: 500, interestRate: 0, startDate: '2026-08-02' });
        const selectedCharges = getPayrollDeductionOptions(loan, batch.periodEnd);
        const rows = [{ _employeeId: id, _loans: 500, monto: 1000, _brutoOriginal: 1500,
            _loanDetails: [{ loanId: loan.id, selectedAmount: 500, selectedCharges }] }];
        const next = buildPayrollLoanSettlementBatch({
            employees: [emp], rows, periodStart: batch.periodStart, periodEnd: batch.periodEnd, createdAt: 100000
        });
        applyPayrollLoanSettlementBatch([emp], next, { now: 100100 });
        employees.push(emp);
        return next;
    });
    extra.payrollBatchId = batch.id;
    extra.payrollPreviewFingerprintRef = others[0].id;
    extra.payrollBatchSnapshot = { id: others[1].id, total: 9999 };
    const before = JSON.stringify(employees);
    for (const claimed of [batch, others[0], others[1]]) {
        const listed = findPayrollLoanSettlementBatch(employees, { batchId: claimed.id });
        expect(listed).toMatchObject({ id: claimed.id, incomplete: true, total: claimed.total });
        expect(() => applyPayrollLoanSettlementBatch(employees, claimed)).toThrow();
        expect(() => undoPayrollLoanSettlementBatch(employees, claimed.id)).toThrow();
    }
    expect(JSON.stringify(employees)).toBe(before);
    expect(findPayrollLoanSettlementBatch(employees, { batchId: others[2].id }).incomplete).toBe(false);
    expect(undoPayrollLoanSettlementBatch(employees, others[2].id).voidedCount).toBe(1);
    expect(extra.voided).not.toBe(true);
});

test('an independent manual claim for a different ID cannot alter a coherent batch',()=>{
    const {employees,extra,batch}=fixture();
    extra.payrollBatchId='UNRELATED';
    expect(findPayrollLoanSettlementBatch(employees,{batchId:batch.id})).toMatchObject({incomplete:false,voided:false,total:500});
    expect(undoPayrollLoanSettlementBatch(employees,batch.id,{now:200000}).voidedCount).toBe(2);
    expect(extra.voided).not.toBe(true);
    expect(employees.map(e=>getBalance(e.loans[0]))).toEqual([975,1000]);
});
