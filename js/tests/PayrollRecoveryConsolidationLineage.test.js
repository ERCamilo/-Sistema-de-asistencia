import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions } from '../modules/features/loans/LoansService.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { undoConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../modules/features/payroll/PayrollClosure.js';
import { planFinancialRecovery } from '../modules/features/projects/ProjectFinancialRecovery.js';
function make() {
 const emp = {id:'emp-7',number:'7',name:'Ana',loans:[],updatedAt:1};
 const a=createLoan(emp,{principal:1000,interestRate:10,startDate:'2026-08-02'});a.createdAt=1;
 const b=createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-05'});b.createdAt=2;
 const {consolidatedLoan:c}=consolidateLoans(emp,{loanIds:[a.id,b.id],installmentCount:1,interestRate:5,startDate:'2026-08-10'});
 const selectedCharges=getPayrollDeductionOptions(c,'2026-08-23').slice(0,1);
 const amount=selectedCharges.reduce((t,x)=>t+x.amount,0);
 const rows=[{id:7,nombre:'Ana (Ref #7)',monto:5000-amount,_brutoOriginal:5000,_bonuses:0,_deductions:0,_loans:amount,_employeeId:emp.id,_employeeName:'Ana',_number:'7',_invalidLoanNet:false,_loanDetails:[{loanId:c.id,concept:c.concept,balance:getBalance(c),selectedAmount:amount,selectedCharges}]}];
 const periodStart='2026-08-01',periodEnd='2026-08-23';
 const batch=buildPayrollLoanSettlementBatch({employees:[emp],periodStart,periodEnd,createdAt:100000,recordedBy:'op',rows});
 const options={projectId:'missing',periodStart,periodEnd,rows,closedAt:100100,loanSettlementBatchId:batch.id,paymentRefs:batch.paymentRefs};
 const closure=buildPayrollClosure({...options,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
 batch.closureId=closure.id;
 applyPayrollLoanSettlementBatch([emp],batch,{now:100100});
 return {emp,a,b,c,closure,batch,amount};
}

function recover({emp,closure}) {
    emp.projectId='A';
    return planFinancialRecovery({employees:[emp],projects:[{id:'A',status:'active'}],
        payrollClosures:[closure],employeeIds:[emp.id],targetProjectId:'A',timestamp:200000});
}
function activeParts(a,b) {
    return [...a.payments,...b.payments].filter(p=>p.origin==='conversion'&&!p.voided);
}
test('verified structural undo permits historical recovery without changing the balance or source data',()=>{
    const f=make();
    undoConsolidation(f.emp,f.c.id);
    f.emp.projectId='A';
    const before=JSON.stringify(f.emp), balance=getAccountSummary(f.emp).balance;
    const result=recover(f);
    expect(result.closures).toHaveLength(1);
    expect(getAccountSummary(result.employees[0]).balance).toBe(balance);
    expect(JSON.stringify(f.emp)).toBe(before);
});
test.each(['missing','amount','cancelled','source'])('rejects an invalid conversion descendant: %s',kind=>{
    const f=make();
    undoConsolidation(f.emp,f.c.id);
    const part=activeParts(f.a,f.b)[0];
    expect(part).toBeDefined();
    if(kind==='missing') {
        f.a.payments=f.a.payments.filter(p=>p!==part);
        f.b.payments=f.b.payments.filter(p=>p!==part);
    }
    else if(kind==='amount') part.amount+=1;
    else if(kind==='cancelled') Object.assign(part,{voided:true,voidedAt:150000,voidReason:'cancelled'});
    else part.source='manual';
    f.emp.projectId='A';
    const before=JSON.stringify(f.emp);
    expect(()=>recover(f)).toThrow(/lote de abonos|linaje|anulaciones/i);
    expect(JSON.stringify(f.emp)).toBe(before);
});
test('a real cancellation of the original payroll payment is still rejected',()=>{
    const f=make();
    const root=f.c.payments.find(p=>p.payrollBatchId===f.batch.id);
    Object.assign(root,{voided:true,voidedAt:150000,voidReason:'cancelled'});
    expect(()=>recover(f)).toThrow(/anulaciones/i);
});

test.each(['loan', 'payment', 'payrollProject'])('historical conversion still rejects contradictory %s ownership after reassignment', kind => {
    const f = make();
    f.emp.projectId = 'missing';
    for (const loan of f.emp.loans) loan.projectId = 'missing';
    undoConsolidation(f.emp, f.c.id);
    const part = activeParts(f.a, f.b)[0];
    const owner = f.emp.loans.find(loan => loan.payments.includes(part));
    if (kind === 'loan') owner.projectId = 'foreign';
    else if (kind === 'payment') part.projectId = 'foreign';
    else part.payrollProjectId = 'foreign';
    f.emp.projectId = 'A';
    const before = JSON.stringify(f.emp);
    expect(() => recover(f)).toThrow(/lote de abonos|linaje|obra/i);
    expect(JSON.stringify(f.emp)).toBe(before);
});
