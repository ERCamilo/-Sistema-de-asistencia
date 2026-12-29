import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions } from '../modules/features/loans/LoansService.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { undoConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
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

function activeParts(emp) {return emp.loans.flatMap(l=>l.payments||[]).filter(p=>p.origin==='conversion'&&!p.voided);}
test('N01 outer-only undo control: payroll undo voids every active conversion and restores amount',()=>{
 const {emp,c,batch,amount}=make(true);undoConsolidation(emp,c.id);
 const before=getAccountSummary(emp).balance;
 expect(activeParts(emp).reduce((s,p)=>s+p.amount,0)).toBe(amount);
 undoPayrollLoanSettlementBatch([emp],batch.id,{now:300000});
 expect(activeParts(emp)).toHaveLength(0);expect(getAccountSummary(emp).balance).toBe(before+amount);
});
test('N02 nested undo: payroll undo must follow convertedFrom to terminal leaves',()=>{
 const {emp,c,inner,batch,amount}=make(true);undoConsolidation(emp,c.id);undoConsolidation(emp,inner.id);
 const before=getAccountSummary(emp).balance;
 expect(activeParts(emp).reduce((s,p)=>s+p.amount,0)).toBe(amount);
 expect(listPayrollLoanSettlementBatches([emp],{batchId:batch.id})[0]).toMatchObject({voided:false,incomplete:false});
 const {voidedCount}=undoPayrollLoanSettlementBatch([emp],batch.id,{now:300000});
 const after=getAccountSummary(emp).balance;
 console.log('NESTED_AFTER_UNDO',JSON.stringify({amount,before,after,voidedCount,stillActive:activeParts(emp).map(p=>p.amount),batchVoided:listPayrollLoanSettlementBatches([emp],{batchId:batch.id})[0].voided}));
 expect({after,stillActive:activeParts(emp).length}).toEqual({after:before+amount,stillActive:0});
});

test.each(['wrong amount','missing part','wrong closure','duplicate identity'])('N03 corrupt conversion: %s fails before mutation',kind=>{
 const {emp,a,b,c,batch}=make();undoConsolidation(emp,c.id);
 const parts=[...a.payments,...b.payments].filter(p=>p.origin==='conversion');
 if(kind==='wrong amount') parts[0].amount+=1;
 if(kind==='missing part') a.payments=a.payments.filter(p=>p!==parts[0]);
 if(kind==='wrong closure') parts[0].payrollClosureId='other';
 if(kind==='duplicate identity') a.payments.push(JSON.parse(JSON.stringify(parts[0])));
 const before=JSON.stringify(emp);
 expect(listPayrollLoanSettlementBatches([emp],{batchId:batch.id})[0]).toMatchObject({incomplete:true,voided:false});
 expect(()=>undoPayrollLoanSettlementBatch([emp],batch.id)).toThrow(/linaje|repetidas/);
 expect(JSON.stringify(emp)).toBe(before);
});
