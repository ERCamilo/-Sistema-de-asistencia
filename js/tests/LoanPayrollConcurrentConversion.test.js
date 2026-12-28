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
test('M01 control — two offline devices undo the same consolidation, merge both ways',()=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(200000,()=>undoConsolidation(a,c.id,{at:200000}));
 withTime(300000,()=>undoConsolidation(b,c.id,{at:300000}));
 for(const merged of [mergeEmployees(a,b),mergeEmployees(b,a)]){
  expect(summarize(merged,batch.id)).toMatchObject({balance:0,batchVoid:false,activeConverted:amount,activeOriginal:0,paymentCount:3});
 }
});
test.each([[200000,300000],[300000,200000]])('M02/M03 — consolidation undo time %s, independent payroll cancellation time %s; merge in both directions', (undoAt,voidAt)=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(undoAt,()=>undoConsolidation(a,c.id,{at:undoAt}));
 withTime(voidAt,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:voidAt}));
 expect(summarize(a,batch.id)).toMatchObject({balance:0,batchVoid:false,activeConverted:amount});
 expect(summarize(b,batch.id)).toMatchObject({balance:amount,batchVoid:true,activeConverted:0});
 const sa=JSON.stringify(a),sb=JSON.stringify(b);
 // The hotfix intentionally refuses an ambiguous cross-device financial
 // merge; a later reconciliation workflow can resolve it explicitly.
 for(const [left,right] of [[a,b],[b,a],[clone(a),clone(b)]]) {
  let error;
  try { mergeEmployees(left,right); } catch(e) { error=e; }
  expect(error).toMatchObject({code:'failed-precondition',reason:'payroll-consolidation-conflict'});
 }
 expect(JSON.stringify(a)).toBe(sa);expect(JSON.stringify(b)).toBe(sb);
});

test('M04 causal sequence: restore then cancel and merge a stale converted copy',()=>{
 const {emp,c,batch,amount}=withTime(100000,()=>make());
 withTime(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
 const stale=clone(emp);
 withTime(250000,()=>restoreConsolidation(emp,c.id,{at:250000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([emp],batch.id,{now:300000}));
 for(const merged of [mergeEmployees(emp,stale),mergeEmployees(stale,emp)]) {
  expect(summarize(merged,batch.id)).toMatchObject({balance:amount,batchVoid:true,activeConverted:0,activeOriginal:0});
 }
});

test('M05 transaction rejects a conflicting loan before any Firestore write', async ()=>{
 const {auth,runTransaction,setDoc}=require('../modules/data/firebase.js');
 const {EmployeeRepository}=require('../modules/services/EmployeeRepository.js');
 const {emp,c,batch}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(200000,()=>undoConsolidation(a,c.id,{at:200000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:300000}));
 const tx={get:jest.fn().mockResolvedValue({exists:()=>true,data:()=>b}),set:jest.fn()};
 const previousUser=auth.currentUser;auth.currentUser={uid:'synthetic'};
 runTransaction.mockImplementation(async(_db,operation)=>operation(tx));setDoc.mockClear();
 try {
  await expect(EmployeeRepository.saveOne(a,{mergeRemote:true})).rejects.toMatchObject({reason:'payroll-consolidation-conflict'});
  expect(tx.set).not.toHaveBeenCalled();expect(setDoc).not.toHaveBeenCalled();
 } finally {auth.currentUser=previousUser;}
});
test('M06 live sync notifies the conflict once, does not publish a partially merged state',()=>{
 const {EmployeesLiveSync}=require('../modules/services/EmployeesLiveSync.js');
 const {mergeIncomingEmployees,resetIncomingMergeBaseline}=require('../modules/services/EmployeesIncomingMerge.js');
 const {emp,c,batch}=withTime(100000,()=>make());const a=clone(emp),b=clone(emp);
 withTime(200000,()=>undoConsolidation(a,c.id,{at:200000}));
 withTime(300000,()=>undoPayrollLoanSettlementBatch([b],batch.id,{now:300000}));
 let cb, state=[a];const notify=jest.fn();const save=JSON.stringify(state);
 EmployeesLiveSync.stop();resetIncomingMergeBaseline();
 try {
  EmployeesLiveSync.start({subscribe:fn=>{cb=fn;return ()=>{};},onApply:incoming=>{state=mergeIncomingEmployees(state,incoming);},onConflict:notify});
  cb([b]);cb([b]);
  expect(JSON.stringify(state)).toBe(save);expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][0]).toMatchObject({reason:'payroll-consolidation-conflict'});
 } finally {EmployeesLiveSync.stop();resetIncomingMergeBaseline();}
});
