import { buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, findPayrollLoanSettlementBatch } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { createLoan, getPayrollDeductionOptions, getBalance } from '../modules/features/loans/LoansService.js';
import { assertNoConcurrentPayrollConversion } from '../modules/features/loans/LoanPaymentLineage.js';
import { hasPayrollFingerprintConflict } from '../modules/features/payroll/PayrollFingerprintDedup.js';

const periodStart='2026-08-01', periodEnd='2026-08-23';
function fixture(variant) {
    const employees = ['e1','e2'].map((id,index)=>({id,number:String(index+1),name:id,loans:[],updatedAt:1}));
    const loans = employees.map(e => createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-02',
        installmentMode:'installments',installmentCount:4,installmentFrequencyWeeks:2}));
    const rows = employees.map((e,index)=>{
        const loan=loans[index], charges=getPayrollDeductionOptions(loan,periodEnd).slice(0,1);
        return {id:index+1,nombre:e.name,monto:1250,_brutoOriginal:1500,_bonuses:0,_deductions:0,_loans:250,
            _employeeId:e.id,_employeeName:e.name,_number:e.number,
            _loanDetails:[{loanId:loan.id,selectedAmount:250,balance:getBalance(loan),selectedCharges:charges}]};
    });
    if(variant === 'zero-row'){
        rows[0]._loans=0; rows[0].monto=1500;
    } else if(variant==='no-charges'){
        // There is no selected charge for the first row, and its sum excludes it.
        // The second row compensates by carrying a valid charge and an unselected
        // detail against another loan of the same employee.
        const extra=createLoan(employees[1],{principal:100,interestRate:0,startDate:'2026-08-02'});
        rows[1]._loanDetails.push({loanId:extra.id,selectedAmount:100,selectedCharges:[],balance:100});
    } else if(variant==='net-overstated'){
        const extra=createLoan(employees[1],{principal:100,interestRate:0,startDate:'2026-08-02'});
        rows[1]._loanDetails.push({loanId:extra.id,selectedAmount:100,selectedCharges:[],balance:100});
        rows[1]._loans=350; rows[1].monto=1150;
    }
    const batch=buildPayrollLoanSettlementBatch({employees,rows,periodStart,periodEnd,createdAt:100000});
    return {employees,loans,rows,batch};
}
test.each(['zero-row','no-charges'])('S1 probe accepts a real payable lot with %s',variant=>{
    const {employees,batch,rows}=fixture(variant);
    const before=JSON.stringify(employees);
    let result,error;
    try {result=applyPayrollLoanSettlementBatch(employees,batch,{now:100200});} catch(e){error=e.message}
    console.log('S1',JSON.stringify({variant,items:batch.items.length,batchTotal:batch.total,payrollTotal:rows.reduce((s,r)=>s+r._loans,0),error:error??null,changed:before!==JSON.stringify(employees),listed:findPayrollLoanSettlementBatch(employees,{batchId:batch.id})?.incomplete??null}));
    expect(error).toBeUndefined();
    expect(result.createdCount).toBe(batch.items.length);
});
test('S1 control: payroll sum including an unselected charge must reject without changing ledger',()=>{
    const {employees,batch,rows}=fixture('net-overstated');
    const before=JSON.stringify(employees);
    expect(()=>applyPayrollLoanSettlementBatch(employees,batch,{now:100200})).toThrow();
    expect(JSON.stringify(employees)).toBe(before);
    console.log('S1-control',JSON.stringify({batchTotal:batch.total,payrollTotal:rows.reduce((s,r)=>s+r._loans,0)}));
});
test('W-CORR-1 duplicate composite identity in payroll ledger must fail closed',()=>{
    const a={id:'emp',loans:[{id:'loan',payments:[{id:'pay',source:'payroll',payrollBatchId:'batch',amount:250,voided:false,updatedAt:1}]}]};
    const b=JSON.parse(JSON.stringify(a));
    b.loans[0].payments.push({...b.loans[0].payments[0],amount:251});
    let error;try{assertNoConcurrentPayrollConversion(a,b)}catch(e){error=e.code}
    console.log('W-CORR-1',JSON.stringify({error:error??null,duplicateCount:b.loans[0].payments.length}));
    expect(error).toBe('failed-precondition');
});
test('W-CORR-2 malformed snapshot ID array must not pass as a string',()=>{
    const payment={id:'pay',source:'payroll',payrollBatchId:'batch',payrollPreviewFingerprint:'fp',
        payrollBatchSnapshot:{id:['batch'],previewFingerprint:'fp'}};
    const conflict=hasPayrollFingerprintConflict(payment);
    console.log('W-CORR-2',JSON.stringify({conflict}));
    expect(conflict).toBe(true);
});
