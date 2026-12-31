import { employee, installmentLoan, payrollRow, buildBatch, setupBatch } from './helpers/payrollSettlement.js';
import {
    applyPayrollLoanSettlementBatch,
    findPayrollLoanSettlementBatch,
    listPayrollLoanSettlementBatches,
    undoPayrollLoanSettlementBatch
} from '../modules/features/payroll/PayrollLoanSettlement.js';
import { getBalance } from '../modules/features/loans/LoansService.js';

function summarize(f) {
 const listed=findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id});
 return {incomplete:listed?.incomplete,reason:listed?.lineageConflict||listed?.fingerprintConflict||null,payments:f.employees.flatMap(e=>e.loans.flatMap(l=>l.payments||[])).filter(p=>p.payrollBatchId===f.batch.id&&!p.voided).map(p=>p.id)};
}
const clone=x=>JSON.parse(JSON.stringify(x));
test('H01 control: compact batch fully undone',()=>{
 const f=setupBatch();expect(summarize(f).incomplete).toBe(false);
 const result=undoPayrollLoanSettlementBatch(f.employees,f.batch.id,{now:200000});
 expect(result.voidedCount).toBe(2);expect(summarize(f).payments).toEqual([]);expect(f.loans.map(getBalance)).toEqual([1000,1000]);
});
test('H02 extra payment with same batch but not in header refs must block cancellation before mutation',()=>{
 const f=setupBatch();
 const extra={...clone(f.sibling),id:'EXTRA-UNREFERENCED',amount:25};
 f.loans[1].payments.push(extra);
 const before=JSON.stringify(f.employees),listed=summarize(f);let result,error;
 try{result=undoPayrollLoanSettlementBatch(f.employees,f.batch.id,{now:200000});}catch(e){error=e.message;}
 console.log('H02',JSON.stringify({listed,result:result?.voidedCount,error,remaining:summarize(f).payments,changed:before!==JSON.stringify(f.employees)}));
 expect(listed.incomplete).toBe(true);expect(error).toBeTruthy();expect(JSON.stringify(f.employees)).toBe(before);
});
test('H03 same fingerprint but contradictory header references must block independent of arrival order',()=>{
 const f=setupBatch();f.sibling.payrollBatchSnapshot=clone(f.header.payrollBatchSnapshot);
 f.sibling.payrollBatchSnapshot.paymentRefs[0].loanId='unrelated-loan';
 const before=JSON.stringify(f.employees),first=summarize(f),second=summarize({...f,employees:[...f.employees].reverse()});let result,error;
 try{result=undoPayrollLoanSettlementBatch(f.employees,f.batch.id,{now:200000});}catch(e){error=e.message;}
 console.log('H03',JSON.stringify({first,second,result:result?.voidedCount,error,changed:before!==JSON.stringify(f.employees)}));
 expect(first.incomplete).toBe(true);expect(second.incomplete).toBe(true);expect(error).toBeTruthy();expect(JSON.stringify(f.employees)).toBe(before);
});
test('H04 malformed snapshot.paymentRefs must mark incomplete, not throw from list',()=>{
 const f=setupBatch();f.header.payrollBatchSnapshot.paymentRefs='invalid';
 const before=JSON.stringify(f.employees);let listed,error;
 try{listed=summarize(f);}catch(e){error=e.message;}
 console.log('H04',JSON.stringify({listed,error}));
 expect(error).toBeUndefined();expect(listed.incomplete).toBe(true);expect(JSON.stringify(f.employees)).toBe(before);
});
test('H05 same fingerprint but altered individual amount must not authorize cancellation',()=>{
 const f=setupBatch();f.sibling.amount+=1;
 const before=JSON.stringify(f.employees),listed=summarize(f);let result,error;
 try{result=undoPayrollLoanSettlementBatch(f.employees,f.batch.id,{now:200000});}catch(e){error=e.message;}
 console.log('H05',JSON.stringify({listed,amount:f.sibling.amount,result:result?.voidedCount,error,changed:before!==JSON.stringify(f.employees)}));
 expect(listed.incomplete).toBe(true);expect(error).toBeTruthy();expect(JSON.stringify(f.employees)).toBe(before);
});

test('H11 compensating changes preserve total but contradict exact historical loan amounts',()=>{
 const f=setupBatch(); f.header.amount+=1; f.sibling.amount-=1;
 const before=JSON.stringify(f.employees);
 expect(summarize(f).incomplete).toBe(true);
 expect(()=>undoPayrollLoanSettlementBatch(f.employees,f.batch.id)).toThrow(/importe/);
 expect(JSON.stringify(f.employees)).toBe(before);
});

test('H12 coherent duplicate header with references reordered is valid',()=>{
 const f=setupBatch(); f.sibling.payrollBatchSnapshot=clone(f.header.payrollBatchSnapshot);
 f.sibling.payrollBatchSnapshot.paymentRefs.reverse();
 expect(summarize(f).incomplete).toBe(false);
 expect(undoPayrollLoanSettlementBatch(f.employees,f.batch.id).voidedCount).toBe(2);
});

test('H13 a malformed batch does not break the listing of a separate coherent batch',()=>{
 const f=setupBatch(),other=setupBatch();
 // Use distinct identity and a different amount/period fingerprint from the real writer.
 const a=employee('emp-99','Persona C'),loan=installmentLoan(a,1200);
 const batch=buildBatch([a],[payrollRow(a,loan)]);
 applyPayrollLoanSettlementBatch([a],batch,{now:100100});
 f.header.payrollBatchSnapshot.paymentRefs='invalid';
 const listed=listPayrollLoanSettlementBatches([...f.employees,a]);
 expect(listed.find(x=>x.id===f.batch.id).incomplete).toBe(true);
 expect(listed.find(x=>x.id===batch.id).incomplete).toBe(false);
});

test('H14 canonical fingerprint detects changed amounts even without frozen preview rows',()=>{
 const f=setupBatch();
 delete f.header.payrollBatchSnapshot.previewRows;
 delete f.header.payrollBatchSnapshot.employees;
 f.header.amount+=1; f.sibling.amount-=1;
 const before=JSON.stringify(f.employees);
 expect(summarize(f).incomplete).toBe(true);
 expect(()=>undoPayrollLoanSettlementBatch(f.employees,f.batch.id)).toThrow(/importe/);
 expect(JSON.stringify(f.employees)).toBe(before);
});

test('H15 a replay cannot confirm a lot containing an additional unreferenced payment',()=>{
 const f=setupBatch();
 f.loans[1].payments.push({...clone(f.sibling),id:'EXTRA',amount:25});
 const before=JSON.stringify(f.employees);
 expect(()=>applyPayrollLoanSettlementBatch(f.employees,f.batch,{now:200000})).toThrow(/abono adicional/);
 expect(JSON.stringify(f.employees)).toBe(before);
});
