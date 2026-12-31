import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions, recordPayment } from '../modules/features/loans/LoansService.js';
import { closeLoanWithReason, getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, listPayrollLoanSettlementBatches, undoPayrollLoanSettlementBatch } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../modules/features/payroll/PayrollClosure.js';
function make(nested=false) {
 const emp = {id:'emp-7',number:'7',name:'Ana',loans:[],updatedAt:1};
 const a=createLoan(emp,{principal:1000,interestRate:10,startDate:'2026-08-02'});a.createdAt=1;
 const b=createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-05'});b.createdAt=2;
 const {consolidatedLoan:inner}=consolidateLoans(emp,{loanIds:[a.id,b.id],installmentCount:1,interestRate:5,startDate:'2026-08-10'});
 const d=nested?createLoan(emp,{principal:800,interestRate:0,startDate:'2026-08-12'}):null;
 const c=nested?consolidateLoans(emp,{loanIds:[inner.id,d.id],installmentCount:1,interestRate:0,startDate:'2026-08-15'}).consolidatedLoan:inner;
 const selectedCharges=getPayrollDeductionOptions(c,'2026-08-23').slice(0,1);
 const amount=selectedCharges.reduce((t,x)=>t+x.amount,0);
 const rows=[{id:7,nombre:'Ana (Ref #7)',monto:5000-amount,_brutoOriginal:5000,_bonuses:0,_deductions:0,_loans:amount,_employeeId:emp.id,_employeeName:'Ana',_number:'7',_invalidLoanNet:false,_loanDetails:[{loanId:c.id,concept:c.concept,balance:getBalance(c),selectedAmount:amount,selectedCharges}]}];
 const periodStart='2026-08-01',periodEnd='2026-08-23';
 const batch=buildPayrollLoanSettlementBatch({employees:[emp],periodStart,periodEnd,createdAt:100000,recordedBy:'op',rows});
 const options={projectId:'missing',periodStart,periodEnd,rows,closedAt:100100,loanSettlementBatchId:batch.id,paymentRefs:batch.paymentRefs};
 const closure=buildPayrollClosure({...options,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
 batch.closureId=closure.id;
 applyPayrollLoanSettlementBatch([emp],batch,{now:100100});
 return {emp,a,b,c,inner,d,closure,batch,amount};
}


function tryRestore(emp, id) {
 const snapshot=JSON.stringify(emp);let blocked=false,reason;
 try{restoreConsolidation(emp,id,{at:400000});}catch(e){blocked=true;reason=e.message;expect(JSON.stringify(emp)).toBe(snapshot);}
 return {blocked,reason};
}
test('V01 control: restore without later changes preserves amount, settlement and balance',()=>{
 const {emp,c,batch}=make();undoConsolidation(emp,c.id,{at:200000});
 const before=getAccountSummary(emp).balance;
 const {blocked}=tryRestore(emp,c.id);
 expect(blocked).toBe(false);expect(getAccountSummary(emp).balance).toBe(before);
 expect(listPayrollLoanSettlementBatches([emp],{batchId:batch.id})[0].voided).toBe(false);
});
test('V02 restore after successful payroll cancellation must not revive the cancelled payroll',()=>{
 const {emp,c,batch,amount}=make();undoConsolidation(emp,c.id,{at:200000});
 undoPayrollLoanSettlementBatch([emp],batch.id,{now:300000});
 const before=getAccountSummary(emp).balance;
 expect(before).toBe(amount);expect(listPayrollLoanSettlementBatches([emp],{batchId:batch.id})[0].voided).toBe(true);
 // Recargar datos antes de volver a consolidar; sin referencias de objeto compartidas.
 const reloaded=JSON.parse(JSON.stringify(emp));const {blocked,reason}=tryRestore(reloaded,c.id);
 const after=getAccountSummary(reloaded).balance;
 const batchVoid=listPayrollLoanSettlementBatches([reloaded],{batchId:batch.id})[0].voided;
 console.log('RESTORE_AFTER_VOID',JSON.stringify({blocked,reason,before,after,batchVoid,amount}));
 expect(blocked).toBe(true);expect({after,batchVoid}).toEqual({after:before,batchVoid:true});
});
test('V03 restore after a new manual source payment must preserve effective paid amount or block atomically',()=>{
 const emp={id:'emp-8',loans:[]};
 const a=createLoan(emp,{principal:1000,interestRate:0,startDate:'2026-08-02'});
 const b=createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-05'});
 const {consolidatedLoan:c}=consolidateLoans(emp,{loanIds:[a.id,b.id],installmentCount:1,interestRate:0,startDate:'2026-08-10'});
 undoConsolidation(emp,c.id,{at:200000});expect(getAccountSummary(emp).balance).toBe(1500);
 recordPayment(emp,a.id,{amount:300,date:'2026-08-22',recordedAt:250000});
 const before=getAccountSummary(emp).balance;expect(before).toBe(1200);
 const {blocked,reason}=tryRestore(emp,c.id);const after=getAccountSummary(emp).balance;
 console.log('RESTORE_AFTER_NEW_PAYMENT',JSON.stringify({blocked,reason,before,after,manualAmount:300}));
 expect(blocked).toBe(true);expect(after).toBe(before);
});

function simpleConsolidation() {
    const emp = { id: 'emp-9', loans: [] };
    const a = createLoan(emp, { principal: 1000, interestRate: 0, startDate: '2026-08-02' });
    const b = createLoan(emp, { principal: 500, interestRate: 0, startDate: '2026-08-05' });
    const { consolidatedLoan: c } = consolidateLoans(emp, {
        loanIds: [a.id, b.id], installmentCount: 1, interestRate: 0, startDate: '2026-08-10'
    });
    return { emp, a, b, c };
}

test.each(['condonar', 'consolidar de nuevo'])('restaurar no revierte la decisión posterior de %s', action => {
    const { emp, a, b, c } = simpleConsolidation();
    undoConsolidation(emp, c.id, { at: 200000 });
    if (action === 'condonar') closeLoanWithReason(emp, a.id, { reason: 'forgiven', at: 300000 });
    else consolidateLoans(emp, {
        loanIds: [a.id, b.id], installmentCount: 1, interestRate: 0, startDate: '2026-08-20'
    });
    const balance = action === 'condonar' ? 500 : 1500;
    expect(getAccountSummary(emp).balance).toBe(balance);
    expect(tryRestore(emp, c.id).blocked).toBe(true);
    expect(getAccountSummary(emp).balance).toBe(balance);
});

test.each(['missing', null])('restaurar conserva el saldo si sobra una parte sin abono de origen (%s)', paymentId => {
    const { emp, a, c } = simpleConsolidation();
    recordPayment(emp, c.id, { amount: 100, date: '2026-08-22', recordedAt: 150000 });
    undoConsolidation(emp, c.id, { at: 200000 });
    const part = a.payments.find(p => p.convertedFrom?.loanId === c.id);
    expect(part.amount).toBe(100);
    a.payments.push({ ...part, id: 'extra', amount: 20, convertedFrom: { loanId: c.id, paymentId } });
    expect(getAccountSummary(emp).balance).toBe(1380);
    const before = JSON.stringify(emp);
    expect(() => restoreConsolidation(emp, c.id, { at: 400000 })).toThrow(/movimientos financieros/);
    expect(getAccountSummary(emp).balance).toBe(1380);
    expect(JSON.stringify(emp)).toBe(before);
});
