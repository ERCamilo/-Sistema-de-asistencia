import {createLoan,getBalance,getPayrollDeductionOptions} from '../modules/features/loans/LoansService.js';
import {buildPayrollLoanSettlementBatch,applyPayrollLoanSettlementBatch,findPayrollLoanSettlementBatch} from '../modules/features/payroll/PayrollLoanSettlement.js';
import {planFinancialRecovery} from '../modules/features/projects/ProjectFinancialRecovery.js';
import {reviewPayrollPayments} from '../modules/features/projects/PayrollPaymentReview.js';
const clone=x=>JSON.parse(JSON.stringify(x));
function make({unselected=false}={}) {
 const employees=['e1','e2'].map(id=>({id,name:id,number:id,loans:[]}));
 const loans=employees.map((e,i)=>createLoan(e,{principal:i?200:1000,interestRate:0,startDate:'2026-08-02',installmentMode:'installments',installmentCount:4,installmentFrequencyWeeks:2}));
 const rows=employees.map((e,i)=>{const l=loans[i];const selectedCharges=getPayrollDeductionOptions(l,'2026-08-23').slice(0,1);const selectedAmount=selectedCharges.reduce((s,x)=>s+x.amount,0);
 return {_employeeId:e.id,_employeeName:e.name,_number:e.number,_loans:selectedAmount,monto:1500-selectedAmount,_brutoOriginal:1500,_loanDetails:[{loanId:l.id,selectedAmount,selectedCharges,balance:getBalance(l)}]};});
 if(unselected) {
  const l=createLoan(employees[0],{principal:400,interestRate:0,startDate:'2026-08-02'});
  rows[0]._loanDetails.push({loanId:l.id,selectedAmount:100,selectedCharges:[],balance:getBalance(l)});
 }
 const batch=buildPayrollLoanSettlementBatch({employees,rows,periodStart:'2026-08-01',periodEnd:'2026-08-23',createdAt:100000});
 expect(applyPayrollLoanSettlementBatch(employees,batch,{now:100100}).createdCount).toBe(2);
 const pays=loans.map(l=>l.payments[0]);const header=pays.find(p=>p.payrollBatchSnapshot);
 const input={employees,projects:[{id:'A',status:'active'}],payrollClosures:[],employeeIds:employees.map(e=>e.id),targetProjectId:'A',timestamp:500000};
 return {employees,loans,pays,header,batch,input};
}
function evaluate(f) {
 const settle=findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id});
 f.employees.forEach(e=>e.projectId='A');
 const before=JSON.stringify(f.input),diag=reviewPayrollPayments(f.employees,new Set(['A'])).get(f.batch.id);
 let result,error=null;try{result=planFinancialRecovery(f.input)}catch(e){error=e.message}
 expect(JSON.stringify(f.input)).toBe(before);
 return {settlementIncomplete:settle.incomplete,settlementProblem:settle.lineageConflict??settle.fingerprintConflict??null,recoveryProblem:diag.problem,recoveryEvidence:diag.amountEvidence,error,changedEmployees:result?.employees.length??0,amounts:result?.employees.map(e=>e.loans.flatMap(l=>l.payments.map(p=>p.amount)))??null};
}
test('AA01 legitimate actual writer with an unselected eligible detail remains recoverable',()=>{
 const f=make({unselected:true});const result=evaluate(f);console.log('AA01',JSON.stringify(result));
 expect(result.settlementIncomplete).toBe(false);expect(result.error).toBeNull();expect(result.changedEmployees).toBe(2);
});
test('AA02 real compact fingerprint-only historical evidence detects swapped employee amounts',()=>{
 const f=make();delete f.header.payrollBatchSnapshot.previewRows;delete f.header.payrollBatchSnapshot.employees;
 expect(findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id}).incomplete).toBe(false);
 const [a,b]=f.pays;[a.amount,b.amount]=[b.amount,a.amount];
 const result=evaluate(f);console.log('AA02',JSON.stringify(result));
 expect(result.settlementIncomplete).toBe(true);expect(result.error).toBeTruthy();expect(result.changedEmployees).toBe(0);
});
test('AA03 consistent compact fingerprint-only historical evidence remains recoverable',()=>{
 const f=make();delete f.header.payrollBatchSnapshot.previewRows;delete f.header.payrollBatchSnapshot.employees;
 const result=evaluate(f);console.log('AA03',JSON.stringify(result));
 expect(result.settlementIncomplete).toBe(false);expect(result.error).toBeNull();expect(result.changedEmployees).toBe(2);
});
test('AA04 inconsistent historical per-payment reference amount is rejected by recovery too',()=>{
 const f=make();f.header.payrollBatchSnapshot.paymentRefs[0].amount=999;
 const result=evaluate(f);console.log('AA04',JSON.stringify(result));
 expect(result.settlementIncomplete).toBe(true);expect(result.error).toBeTruthy();expect(result.changedEmployees).toBe(0);
});
test('AA05 conflicting direct and snapshot fingerprints are rejected by recovery too',()=>{
 const f=make();f.header.payrollBatchSnapshot.previewFingerprint='another-fingerprint';
 const result=evaluate(f);console.log('AA05',JSON.stringify(result));
 expect(result.settlementIncomplete).toBe(true);expect(result.error).toBeTruthy();expect(result.changedEmployees).toBe(0);
});

test('AA06 actual recovery transaction cannot persist a swapped compact batch', async()=>{
 const {IndexedDBService}=require('actual/services/IndexedDBService.js');
 const {stateManager}=require('../modules/core/AppState.js');
 const {applyOwnershipRepair,REPAIR_ACTION,REPAIR_STATUS}=require('../modules/features/projects/ProjectOwnershipRepairService.js');
 require('fake-indexeddb/auto');
 if(!globalThis.structuredClone)globalThis.structuredClone=clone;
 const f=make();delete f.header.payrollBatchSnapshot.previewRows;delete f.header.payrollBatchSnapshot.employees;
 const [a,b]=f.pays;[a.amount,b.amount]=[b.amount,a.amount];
 f.employees.forEach(e=>e.projectId='missing');
 const db=new IndexedDBService('independent-aa06-'+Math.random());await db.init();
 const previous=stateManager._state.employees;
 try{
  await db.update('projects',{id:'A',name:'Obra A',status:'active'});
  for(const e of f.employees)await db.update('employees',e);
  stateManager.setState({employees:f.employees},{silent:true});
  const before=await db.getAll('employees'),outboxBefore=await db.getAll('mainSyncOutbox');
  const result=await applyOwnershipRepair({action:REPAIR_ACTION.MAP_TO_EXISTING,targetProjectId:'A',employees:f.employees.map(e=>({id:e.id})),financialEmployeeIds:f.employees.map(e=>e.id),recoverFinancial:true,_db:db});
  const after=await db.getAll('employees'),outboxAfter=await db.getAll('mainSyncOutbox');
  db.db.close();db.db=null;db.isInitialized=false;await db.init();const reloaded=await db.getAll('employees');
  console.log('AA06',JSON.stringify({status:result.status,reason:result.reason??null,changed:JSON.stringify(before)!==JSON.stringify(after),reloadedEqualsAfter:JSON.stringify(reloaded)===JSON.stringify(after),owners:reloaded.map(e=>e.loans[0].payments[0].payrollProjectId),amounts:reloaded.map(e=>e.loans[0].payments[0].amount),outboxBefore:outboxBefore.length,outboxAfter:outboxAfter.length}));
  expect(result.status).toBe(REPAIR_STATUS.CONFLICT);expect(after).toEqual(before);expect(reloaded).toEqual(before);expect(outboxAfter).toEqual(outboxBefore);
 }finally{db.db.close();stateManager.setState({employees:previous},{silent:true});}
});
