import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions } from '../modules/features/loans/LoansService.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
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

import mergeEmployees from '../modules/services/EmployeeMerge.js';

const clone=x=>JSON.parse(JSON.stringify(x));
function withTime(at,fn){const spy=jest.spyOn(Date,'now').mockReturnValue(at);try{return fn();}finally{spy.mockRestore();}}
function summarize(emp,batchId){
 const batch=listPayrollLoanSettlementBatches([emp],{batchId})[0];
 const payments=emp.loans.flatMap(l=>l.payments||[]);
 return {balance:getAccountSummary(emp).balance,batchVoid:batch?.voided,activeConverted:payments.filter(p=>p.origin==='conversion'&&!p.voided).reduce((t,p)=>t+p.amount,0),activeOriginal:payments.filter(p=>p.payrollBatchId===batchId&&!p.voided).reduce((t,p)=>t+p.amount,0),paymentCount:payments.length};
}
test.each([[250000,300000],[300000,250000]])('H06/H07 restore vs cancel after shared undo %s / %s', (restoreAt,cancelAt)=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());
 withTime(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
 const a=clone(emp),b=clone(emp);
 withTime(restoreAt,()=>restoreConsolidation(a,c.id,{at:restoreAt}));
 withTime(cancelAt,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:cancelAt}));
 const beforeA=JSON.stringify(a),beforeB=JSON.stringify(b);
 const cases=[];
 for(const [left,right] of [[a,b],[b,a]]){
   try { const merged=mergeEmployees(left,right);cases.push({outcome:'OK',...summarize(merged,batch.id)}); }
   catch(e){cases.push({outcome:'CONFLICT',reason:e.reason??e.message});}
 }
 console.log('H06_H07',JSON.stringify({restoreAt,cancelAt,amount,a:summarize(a,batch.id),b:summarize(b,batch.id),cases}));
 expect(cases.every(x=>x.outcome==='CONFLICT')).toBe(true);
 expect(JSON.stringify(a)).toBe(beforeA);expect(JSON.stringify(b)).toBe(beforeB);
});
test('H08 concurrent restore vs cancel must not reach transaction write',async()=>{
 const {auth,runTransaction,setDoc}=require('../modules/data/firebase.js');
 const {EmployeeRepository}=require('../modules/services/EmployeeRepository.js');
 const {emp,c,batch}=withTime(100000,()=>make());
 withTime(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
 const a=clone(emp),b=clone(emp);
 withTime(250000,()=>restoreConsolidation(a,c.id,{at:250000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:300000}));
 const tx={get:jest.fn().mockResolvedValue({exists:()=>true,data:()=>b}),set:jest.fn()};
 const previousUser=auth.currentUser;auth.currentUser={uid:'synthetic'};
 runTransaction.mockImplementation(async(_db,operation)=>operation(tx));setDoc.mockClear();
 try{
  let error;try{await EmployeeRepository.saveOne(a,{mergeRemote:true});}catch(e){error=e.reason??e.message;}
  console.log('H08_TX',JSON.stringify({error:error??null,txWrites:tx.set.mock.calls.length,directWrites:setDoc.mock.calls.length}));
  expect(error).toBe('payroll-consolidation-conflict');expect(tx.set).not.toHaveBeenCalled();expect(setDoc).not.toHaveBeenCalled();
 }finally{auth.currentUser=previousUser;}
});

test('H09 nested restoration versus converted cancellation blocks both merge directions',()=>{
 const {emp,c,inner,batch}=withTime(100000,()=>make(true));
 withTime(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
 withTime(210000,()=>undoConsolidation(emp,inner.id,{at:210000}));
 const a=clone(emp),b=clone(emp);
 withTime(250000,()=>restoreConsolidation(a,inner.id,{at:250000}));
 withTime(260000,()=>restoreConsolidation(a,c.id,{at:260000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:300000}));
 for(const [left,right] of [[a,b],[b,a]]) expect(()=>mergeEmployees(left,right)).toThrow(/Conflicto de nómina/);
});

test('H10 causal nested restoration then cancellation may merge a stale converted copy',()=>{
 const {emp,c,inner,batch,amount}=withTime(100000,()=>make(true));
 withTime(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
 withTime(210000,()=>undoConsolidation(emp,inner.id,{at:210000}));
 const stale=clone(emp);
 withTime(250000,()=>restoreConsolidation(emp,inner.id,{at:250000}));
 withTime(260000,()=>restoreConsolidation(emp,c.id,{at:260000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([emp],batch.id,{now:300000}));
 for(const [left,right] of [[emp,stale],[stale,emp]]) {
  expect(summarize(mergeEmployees(left,right),batch.id)).toMatchObject({balance:amount,batchVoid:true,activeConverted:0,activeOriginal:0});
 }
});
