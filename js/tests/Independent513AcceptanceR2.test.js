import {createLoan,getBalance,getPayrollDeductionOptions} from '../modules/features/loans/LoansService.js';
import {buildPayrollLoanSettlementBatch,applyPayrollLoanSettlementBatch,findPayrollLoanSettlementBatch} from '../modules/features/payroll/PayrollLoanSettlement.js';
import {planFinancialRecovery} from '../modules/features/projects/ProjectFinancialRecovery.js';
import {reviewPayrollPayments} from '../modules/features/projects/PayrollPaymentReview.js';
const clone=x=>JSON.parse(JSON.stringify(x));
function make({source,oneEmployee=false}={}) {
 const employees=(oneEmployee?['e1']:['e1','e2']).map(id=>({id,name:id,number:id,loans:[],...(source?{projectId:source}:{})}));
 const loans=[0,1].map(i=>createLoan(employees[oneEmployee?0:i],{principal:i?200:1000,interestRate:0,startDate:'2026-08-02',installmentMode:'installments',installmentCount:4,installmentFrequencyWeeks:2}));
 const rows=employees.map(e=>{
  const details=e.loans.map(l=>{const selectedCharges=getPayrollDeductionOptions(l,'2026-08-23').slice(0,1);const selectedAmount=selectedCharges.reduce((s,x)=>s+x.amount,0);return {loanId:l.id,selectedAmount,selectedCharges,balance:getBalance(l)};});
  const total=details.reduce((sum,d)=>sum+d.selectedAmount,0);
  return {_employeeId:e.id,_employeeName:e.name,_number:e.number,_loans:total,monto:1500-total,_brutoOriginal:1500,_loanDetails:details};
 });
 const batch=buildPayrollLoanSettlementBatch({employees,rows,periodStart:'2026-08-01',periodEnd:'2026-08-23',createdAt:100000,...(source?{projectId:source}:{})});
 expect(applyPayrollLoanSettlementBatch(employees,batch,{now:100100}).createdCount).toBe(2);
 const pays=loans.map(l=>l.payments[0]);const header=pays.find(p=>p.payrollBatchSnapshot);
 const input={employees,projects:[{id:'A',status:'active'},{id:'B',status:'active'}],payrollClosures:[],employeeIds:employees.map(e=>e.id),targetProjectId:'A',timestamp:500000};
 return {employees,loans,pays,header,batch,input};
}
function run(f) {
 const settle=findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id});
 f.employees.forEach(e=>e.projectId='A');
 const before=JSON.stringify(f.input),diag=reviewPayrollPayments(f.employees,new Set(['A','B'])).get(f.batch.id);
 let plan,error=null;try{plan=planFinancialRecovery(f.input)}catch(e){error=e.message}
 expect(JSON.stringify(f.input)).toBe(before);
 return {settlementIncomplete:settle.incomplete,settlementProblem:settle.lineageConflict??settle.fingerprintConflict??null,recoveryProblem:diag.problem,recoveryProject:diag.projectId,recoveryEvidence:diag.amountEvidence,error,changedEmployees:plan?.employees.length??0,amounts:plan?.employees.map(e=>e.loans.flatMap(l=>l.payments.map(p=>p.amount)))??null,owners:plan?.employees.map(e=>e.loans.flatMap(l=>l.payments.map(p=>p.payrollProjectId)))??null,plan};
}
function log(label,r){const {plan,...result}=r;console.log(label,JSON.stringify(result));}
function compactLegacy(f) {
 const h=f.header.payrollBatchSnapshot;
 delete h.previewRows;
 h.previewFingerprint='legacy-opaque-fingerprint';
 for(const p of f.pays)if(p.payrollPreviewFingerprint!=null)p.payrollPreviewFingerprint='legacy-opaque-fingerprint';
}
test('AB01 a canonical historical worksite still valid cannot be silently reassigned to another worksite',()=>{
 const f=make({source:'B'});
 expect(findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id}).incomplete).toBe(false);
 for(const l of f.loans){delete l.projectId;for(const p of l.payments){p.projectId='lost';p.payrollProjectId='lost';if(p.payrollBatchSnapshot)p.payrollBatchSnapshot.projectId='lost';}}
 f.employees.forEach(e=>e.projectId='A');
 const r=run(f);log('AB01',r);
 expect(r.settlementIncomplete).toBe(true);expect(r.error).toBeTruthy();expect(r.changedEmployees).toBe(0);
});
test('AB02 genuine historical worksite missing from catalog remains recoverable',()=>{
 const f=make({source:'lost'});const r=run(f);log('AB02',r);
 expect(r.settlementIncomplete).toBe(false);expect(r.error).toBeNull();expect(r.changedEmployees).toBe(2);
 expect(r.owners).toEqual([['A'],['A']]);
 const check=findPayrollLoanSettlementBatch(r.plan.employees,{batchId:f.batch.id});
 console.log('AB02-post-repair',JSON.stringify({incomplete:check.incomplete,reason:check.lineageConflict??check.fingerprintConflict??null,orig:f.pays.map(p=>({project:p.projectId,payroll:p.payrollProjectId,header:p.payrollBatchSnapshot?.projectId})),repaired:r.plan.employees.flatMap(e=>e.loans.map(l=>({loanOwner:l.projectId,loanOrigin:l.projectRecovery?.originalProjectId,employeeOwner:e.projectId,payments:l.payments.map(p=>({project:p.projectId,payroll:p.payrollProjectId,origin:p.projectRecovery?.originalProjectId,header:p.payrollBatchSnapshot?.projectId,originalHeader:p.projectRecovery?.originalBatchSnapshot?.projectId,originalHeaderId:p.projectRecovery?.originalBatchSnapshot?.id,originalHeaderFingerprintMatches:p.projectRecovery?.originalBatchSnapshot?.previewFingerprint===f.header.payrollBatchSnapshot.previewFingerprint}))}))) }));
 expect(check.incomplete).toBe(false);
});
test('AB03 corrupted compact loan summary cannot be certified by recovery even if canonical fingerprint is genuine',()=>{
 const f=make();f.header.payrollBatchSnapshot.employees[0].loans[0].amount=999;
 const r=run(f);log('AB03',r);
 expect(r.settlementIncomplete).toBe(true);expect(r.error).toBeTruthy();expect(r.changedEmployees).toBe(0);
});
test('AB04 historic compact summary proves two loan amounts inconsistent despite same employee and batch totals',()=>{
 const f=make({oneEmployee:true});compactLegacy(f);
 expect(findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id}).incomplete).toBe(false);
 f.pays[0].amount=200;f.pays[1].amount=100;
 const r=run(f);log('AB04',r);
 expect(r.settlementIncomplete).toBe(true);expect(r.error).toBeTruthy();expect(r.changedEmployees).toBe(0);
});
test('AB05 legitimate older opaque fingerprint plus coherent compact summary is recoverable',()=>{
 const f=make({oneEmployee:true});compactLegacy(f);const r=run(f);log('AB05',r);
 expect(r.settlementIncomplete).toBe(false);expect(r.error).toBeNull();expect(r.changedEmployees).toBe(1);
});
test('AB06 malformed but partially readable canonical snapshot cannot hide contradictory employee deductions',()=>{
 const f=make();const h=f.header.payrollBatchSnapshot;const parsed=JSON.parse(h.previewFingerprint);
 delete parsed.rows[0].loanDetails;
 const fp=JSON.stringify(parsed);
 delete h.previewRows;delete h.employees;h.previewFingerprint=fp;
 for(const p of f.pays)if(p.payrollPreviewFingerprint!=null)p.payrollPreviewFingerprint=fp;
 const [a,b]=f.pays;[a.amount,b.amount]=[b.amount,a.amount];
 const r=run(f);log('AB06',r);
 expect(r.error).toBeTruthy();expect(r.changedEmployees).toBe(0);
});
test('AB07 actual recovery transaction must not persist a contradictory compact legacy loan summary', async()=>{
 const {IndexedDBService}=require('actual/services/IndexedDBService.js');
 const {stateManager}=require('../modules/core/AppState.js');
 const {applyOwnershipRepair,REPAIR_ACTION,REPAIR_STATUS}=require('../modules/features/projects/ProjectOwnershipRepairService.js');
 require('fake-indexeddb/auto');
 if(!globalThis.structuredClone)globalThis.structuredClone=clone;
 const f=make({oneEmployee:true});compactLegacy(f);f.pays[0].amount=200;f.pays[1].amount=100;
 f.employees.forEach(e=>e.projectId='missing');
 const db=new IndexedDBService('independent-ab07-'+Math.random());await db.init();
 const previous=stateManager._state.employees;
 try {
  await db.update('projects',{id:'A',name:'Obra A',status:'active'});
  for(const e of f.employees)await db.update('employees',e);
  stateManager.setState({employees:f.employees},{silent:true});
  const before=await db.getAll('employees'),outboxBefore=await db.getAll('mainSyncOutbox');
  const result=await applyOwnershipRepair({action:REPAIR_ACTION.MAP_TO_EXISTING,targetProjectId:'A',employees:f.employees.map(e=>({id:e.id})),financialEmployeeIds:f.employees.map(e=>e.id),recoverFinancial:true,_db:db});
  const after=await db.getAll('employees'),outboxAfter=await db.getAll('mainSyncOutbox');
  db.db.close();db.db=null;db.isInitialized=false;await db.init();const reloaded=await db.getAll('employees');
  console.log('AB07',JSON.stringify({status:result.status,reason:result.reason??null,changed:JSON.stringify(before)!==JSON.stringify(after),reloadedEqualsAfter:JSON.stringify(reloaded)===JSON.stringify(after),owners:reloaded[0].loans.map(l=>l.payments[0].payrollProjectId),amounts:reloaded[0].loans.map(l=>l.payments[0].amount),outboxBefore:outboxBefore.length,outboxAfter:outboxAfter.length}));
  expect(result.status).toBe(REPAIR_STATUS.CONFLICT);expect(after).toEqual(before);expect(reloaded).toEqual(before);expect(outboxAfter).toEqual(outboxBefore);
 }finally{db.db.close();stateManager.setState({employees:previous},{silent:true});}
});
