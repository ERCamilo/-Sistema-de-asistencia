import { setupBatch, snap, review, replay } from './helpers/payrollSettlement.js';
import { getClosedPayrollPreviewRows } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { getBalance } from '../modules/features/loans/LoansService.js';

function partial({ loans, sibling }) {
    const missingLoan = loans.find(loan => loan.payments.includes(sibling));
    missingLoan.payments = [];
}
test('J01 valid missing sibling delivery completes once without changing existing payment',()=>{
 const f=setupBatch();partial(f);const before=JSON.stringify(f.header);
 const result=replay(f);console.log('J01',JSON.stringify({result,review:review(f),balances:f.loans.map(getBalance)}));
 expect(result.error).toBeNull();expect(result.created).toBe(1);expect(JSON.stringify(f.header)).toBe(before);expect(review(f).incomplete).toBe(false);expect(f.loans.map(getBalance)).toEqual([750,750]);
});
test('J02 partial delivery whose stored header and payment total conflict with incoming batch must reject atomically',()=>{
 const f=setupBatch();partial(f);f.header.payrollBatchTotal=999;f.header.payrollBatchSnapshot.total=999;
 const before=snap(f),prior=review(f),result=replay(f);
 console.log('J02',JSON.stringify({prior,result,after:review(f),changed:before!==snap(f)}));
 expect(result.error).toBeTruthy();expect(snap(f)).toBe(before);
});
test('J03 partial delivery whose stored header references a different missing payment must reject atomically',()=>{
 const f=setupBatch();partial(f);const old=f.header.payrollBatchSnapshot.paymentRefs.find(ref=>ref.paymentId===f.sibling.id);old.paymentId='UNRELATED-PAYMENT';
 const before=snap(f),prior=review(f),result=replay(f);
 console.log('J03',JSON.stringify({prior,result,after:review(f),changed:before!==snap(f)}));
 expect(result.error).toBeTruthy();expect(snap(f)).toBe(before);
});
test('J04 replay must not claim success when existing identity has manual source and payroll metadata',()=>{
 const f=setupBatch();f.sibling.source='manual';
 const before=snap(f),prior=review(f),result=replay(f);
 console.log('J04',JSON.stringify({prior,result,after:review(f),changed:before!==snap(f)}));
 expect(result.error).toBeTruthy();expect(snap(f)).toBe(before);
});
test('J05 closed preview must not declare a structurally contradictory lot intact',()=>{
 const f=setupBatch();f.sibling.amount+=1;
 const prior=review(f),preview=getClosedPayrollPreviewRows(f.employees,f.batch.periodStart,f.batch.periodEnd);
 console.log('J05',JSON.stringify({prior,previewRows:preview?.length??null}));
 expect(prior.incomplete).toBe(true);
 // Pending product criterion: historical preview can remain visible read-only but must not be presented as trusted paid state.
 expect(preview).toBeNull();
});
