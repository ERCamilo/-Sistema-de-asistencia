import { setupBatch, snap, review, replay } from './helpers/payrollSettlement.js';
import {
    findPayrollLoanSettlementBatch,
    getClosedPayrollPreviewRows,
    undoPayrollLoanSettlementBatch
} from '../modules/features/payroll/PayrollLoanSettlement.js';
import { recordPayment } from '../modules/features/loans/LoansService.js';

test('K01 a manual-source extra with the exact batch metadata must not allow a false complete/voided lot',()=>{
 const f=setupBatch();
 const loan=f.loans[0];
 const p=recordPayment(f.employees[0],loan.id,{amount:25,date:'2026-08-20',source:'manual'});
 // A contradictory persisted claim about the batch, not an unrelated manual payment.
 Object.assign(p,{payrollBatchId:f.batch.id,payrollPreviewFingerprintRef:f.batch.id,payrollBatchTotal:f.batch.total,payrollExpectedPaymentCount:f.batch.paymentRefs.length});
 const before=snap(f),prior=review(f),rr=replay(f);
 const preview=getClosedPayrollPreviewRows(f.employees,f.batch.periodStart,f.batch.periodEnd);
 let undo,err;try{undo=undoPayrollLoanSettlementBatch(f.employees,f.batch.id,{now:200000})}catch(e){err=e.message}
 console.log('K01',JSON.stringify({prior,replay:rr,previewRows:preview?.length??null,undoCount:undo?.voidedCount,undoReportedVoided:undo?.batch?.voided,listedVoided:findPayrollLoanSettlementBatch(f.employees,{batchId:f.batch.id})?.voided,err:err??null,after:review(f),extraActive:!p.voided,changed:before!==snap(f)}));
 expect(rr.error).toBeTruthy();
 expect(prior.incomplete).toBe(true);
 expect(err).toBeTruthy();
 expect(snap(f)).toBe(before);
});
test('K02 an unrelated manual payment without any batch metadata does not block a legitimate lot',()=>{
 const f=setupBatch();const loan=f.loans[0];
 const p=recordPayment(f.employees[0],loan.id,{amount:25,date:'2026-08-20',source:'manual'});
 expect(review(f).incomplete).toBe(false);
 expect(undoPayrollLoanSettlementBatch(f.employees,f.batch.id,{now:200000}).voidedCount).toBe(2);
 expect(p.voided).not.toBe(true);
});
