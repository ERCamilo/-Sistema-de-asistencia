import {createLoan, consolidateLoans, refinanceLoan, getPayrollDeductionOptions} from '../modules/features/loans/LoansService.js';
import {undoConsolidation, restoreConsolidation, consolidationRestoreBlock} from '../modules/features/loans/LoanConsolidationUndo.js';
import {getAccountSummary} from '../modules/features/loans/LoanAccount.js';
import {buildLoanPaymentLineage, loanPaymentEntries, assertNoConcurrentPayrollConversion} from '../modules/features/loans/LoanPaymentLineage.js';
import {buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch} from '../modules/features/payroll/PayrollLoanSettlement.js';

function undone() {
    const emp = {id:'e',loans:[]};
    const a = createLoan(emp,{principal:1000,interestRate:0,startDate:'2026-08-02'});
    const b = createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-05'});
    const {consolidatedLoan:c} = consolidateLoans(emp,{loanIds:[a.id,b.id],interestRate:10,installmentCount:1,startDate:'2026-08-10'});
    refinanceLoan(emp,c.id,{interestRate:10,basis:'balance',date:'2026-08-22'});
    undoConsolidation(emp,c.id,{at:200000});
    return {emp,a,b,c};
}

test('interest and refinancings remain invariant through a repeated undo/restore cycle',()=>{
    const {emp,c}=undone();
    const balance=getAccountSummary(emp).balance;
    expect(consolidationRestoreBlock(emp,c.id)).toBeNull();
    restoreConsolidation(emp,c.id,{at:300000});
    expect(getAccountSummary(emp).balance).toBe(balance);
    undoConsolidation(emp,c.id,{at:400000});
    expect(consolidationRestoreBlock(emp,c.id)).toBeNull();
    restoreConsolidation(emp,c.id,{at:500000});
    expect(getAccountSummary(emp).balance).toBe(balance);
});

test.each(['amount','missing','sourceIds','snapshotIds'])('restore rejects contradictory %s evidence without mutation',variant=>{
    const {emp,a,b,c}=undone();
    const src=[a,b].find(loan=>loan.refinancings.some(r=>r.convertedFrom?.loanId===c.id));
    const index=src.refinancings.findIndex(r=>r.convertedFrom?.loanId===c.id);
    if(variant==='amount') src.refinancings[index].interestAmount+=1;
    if(variant==='missing') src.refinancings.splice(index,1);
    if(variant==='sourceIds') c.consolidationUndone.sourceIds.push(a.id);
    if(variant==='snapshotIds') c.consolidationUndone.snapshot.push(c.consolidationUndone.snapshot[0]);
    const before=JSON.stringify(emp);
    expect(consolidationRestoreBlock(emp,c.id)).toBeTruthy();
    expect(()=>restoreConsolidation(emp,c.id,{at:300000})).toThrow();
    expect(JSON.stringify(emp)).toBe(before);
});

test('zero-valued numeric parent identities resolve without being treated as missing',()=>{
    const emp={id:0,loans:[{id:0,consolidationUndone:{sourceIds:[1]},consolidatedFromLoanIds:[1],payments:[{id:0,amount:250,voided:true,voidReason:'consolidation-undone'}]},
        {id:1,payments:[{id:1,amount:250,origin:'conversion',convertedFrom:{loanId:0,paymentId:0}}]}]};
    const index=buildLoanPaymentLineage(loanPaymentEntries([emp]));
    expect(index.resolve(index.find({employeeId:0,loanId:0,paymentId:0})).map(e=>e.payment.id)).toEqual([1]);
});

test('duplicate remote composite identity rejects atomically as well as duplicate local identity',()=>{
    const good={id:'e',loans:[{id:'l',payments:[{id:'p',source:'payroll',amount:250}]}]};
    const bad=JSON.parse(JSON.stringify(good));bad.loans[0].payments.push({id:'p',source:'payroll',amount:251});
    expect(()=>assertNoConcurrentPayrollConversion(bad,good)).toThrow(/repetida/);
});

test('two partial headers disagreeing on a missing root amount reject replay without mutation',()=>{
    const employees=['a','b','c'].map(id=>({id,name:id,number:id,loans:[]}));
    const rows=employees.map(e=>{
        const l=createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-02',installmentMode:'installments',installmentCount:4,installmentFrequencyWeeks:2});
        const selectedCharges=getPayrollDeductionOptions(l,'2026-08-23').slice(0,1);
        const amount=selectedCharges.reduce((sum,r)=>sum+r.amount,0);
        return {_employeeId:e.id,_number:e.number,_loans:amount,_loanDetails:[{loanId:l.id,selectedAmount:amount,selectedCharges}],monto:1500-amount,_brutoOriginal:1500};
    });
    const batch=buildPayrollLoanSettlementBatch({employees,rows,periodStart:'2026-08-01',periodEnd:'2026-08-23',createdAt:100000});
    applyPayrollLoanSettlementBatch(employees,batch,{now:100100});
    const payments=employees.map(e=>e.loans[0].payments[0]);
    const header=payments.find(p=>p.payrollBatchSnapshot);
    const [other,missing]=payments.filter(p=>p!==header);
    other.payrollBatchSnapshot=JSON.parse(JSON.stringify(header.payrollBatchSnapshot));
    header.payrollBatchSnapshot.paymentRefs.find(r=>r.paymentId===missing.id).amount=250;
    other.payrollBatchSnapshot.paymentRefs.find(r=>r.paymentId===missing.id).amount=251;
    employees.find(e=>e.loans[0].payments.includes(missing)).loans[0].payments=[];
    const before=JSON.stringify(employees);
    expect(()=>applyPayrollLoanSettlementBatch(employees,batch,{now:100200})).toThrow(/importe de abono/);
    expect(JSON.stringify(employees)).toBe(before);
});

test('omitted selectedAmount uses the same selected-charge fallback in writer and preview',()=>{
    const e={id:'employee',number:'1',name:'Prueba',loans:[]};
    const l=createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-02',installmentMode:'installments',installmentCount:4,installmentFrequencyWeeks:2});
    const selectedCharges=getPayrollDeductionOptions(l,'2026-08-23').slice(0,1);
    const n=selectedCharges.reduce((s,c)=>s+c.amount,0);
    const rows=[{_employeeId:e.id,_number:e.number,_loans:n,_loanDetails:[{loanId:l.id,selectedCharges}],monto:1500-n,_brutoOriginal:1500}];
    const batch=buildPayrollLoanSettlementBatch({employees:[e],rows,periodStart:'2026-08-01',periodEnd:'2026-08-23',createdAt:100000});
    expect(batch.items[0].amount).toBe(n);
    expect(applyPayrollLoanSettlementBatch([e],batch,{now:100100}).createdCount).toBe(1);
});

test('concurrent cancellation and conversion with tied timestamps are not a causal restore',()=>{
    const e={id:'person',loans:[]};
    const a=createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-02'});
    const b=createLoan(e,{principal:500,interestRate:0,startDate:'2026-08-05'});
    const {consolidatedLoan:c}=consolidateLoans(e,{loanIds:[a.id,b.id],interestRate:0,installmentCount:1,startDate:'2026-08-10'});
    const charges=getPayrollDeductionOptions(c,'2026-08-23');
    const amount=charges.reduce((s,r)=>s+r.amount,0);
    const rows=[{_employeeId:e.id,_number:'1',_loans:amount,_loanDetails:[{loanId:c.id,selectedAmount:amount,selectedCharges:charges}],monto:2500-amount,_brutoOriginal:2500}];
    const batch=buildPayrollLoanSettlementBatch({employees:[e],rows,periodStart:'2026-08-01',periodEnd:'2026-08-23',createdAt:100000});
    applyPayrollLoanSettlementBatch([e],batch,{now:100100});
    const cancelled=JSON.parse(JSON.stringify(e));
    undoConsolidation(e,c.id,{at:200000});
    const root=cancelled.loans.find(l=>l.id===c.id).payments[0];
    Object.assign(root,{voided:true,voidReason:'payroll-undo',voidedAt:200000,updatedAt:200000});
    expect(()=>assertNoConcurrentPayrollConversion(e,cancelled)).toThrow(/Conflicto/);
    expect(()=>assertNoConcurrentPayrollConversion(cancelled,e)).toThrow(/Conflicto/);
});
