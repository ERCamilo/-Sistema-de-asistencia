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

function useFingerprint(f, fingerprint) {
    const s = f.header.payrollBatchSnapshot;
    delete s.previewRows;
    delete s.employees;
    s.previewFingerprint = fingerprint;
    for (const p of f.pays) {
        if (p.payrollPreviewFingerprint) p.payrollPreviewFingerprint = fingerprint;
    }
}

test.each([
    ['una fila sin detalles', d => { delete d.rows[1].loanDetails; }],
    ['todos los detalles ausentes', d => { for (const row of d.rows) delete row.loanDetails; }],
    ['detalle nulo', d => { d.rows[0].loanDetails = null; }],
    ['detalle no es arreglo', d => { d.rows[0].loanDetails = {}; }],
    ['fila nula', d => { d.rows[1] = null; }],
    ['fila no es objeto', d => { d.rows[1] = 'legacy'; }],
    ['sin importe individual', d => { delete d.rows[0].loans; }],
    ['importe inválido', d => { d.rows[0].loans = '250'; }],
    ['importe no está en centavos', d => { d.rows[0].loans = 250.001; }],
    ['identidad ausente', d => { delete d.rows[0].employeeId; }],
    ['identidad vacía en deducción positiva', d => { d.rows[0].employeeId = ''; }],
    ['sin filas', d => { delete d.rows; }],
    ['filas vacías', d => { d.rows = []; }],
    ['filas malformadas', d => { d.rows = {}; }]
])('AA07: %s no se degrada a evidencia opaca', (_, alter) => {
    const f = make();
    const d = JSON.parse(f.header.payrollBatchSnapshot.previewFingerprint);
    alter(d);
    useFingerprint(f, JSON.stringify(d));
    const result = evaluate(f);
    // Even matching payments cannot certify a damaged structured manifest.
    expect(result.settlementIncomplete).toBe(true);
    expect(result.error).toBeTruthy();
    expect(result.changedEmployees).toBe(0);
});

test.each(['{"rows":', '[', '{}', '[]'])('AA07: estructura ilegible o incompatible %p no autoriza recuperación', fingerprint => {
    const f = make();
    useFingerprint(f, fingerprint);
    const result = evaluate(f);
    expect(result.settlementIncomplete).toBe(true);
    expect(result.error).toBeTruthy();
    expect(result.changedEmployees).toBe(0);
});

test('AA07: huella opaca histórica conserva compatibilidad cuando el lote es consistente', () => {
    const f = make();
    useFingerprint(f, 'legacy-fingerprint-opaque');
    const result = evaluate(f);
    expect(result.settlementIncomplete).toBe(false);
    expect(result.error).toBeNull();
    expect(result.changedEmployees).toBe(2);
});

test('AA07: huella canónica íntegra y consistente permanece recuperable', () => {
    const f = make();
    useFingerprint(f, f.header.payrollBatchSnapshot.previewFingerprint);
    const result = evaluate(f);
    expect(result.settlementIncomplete).toBe(false);
    expect(result.error).toBeNull();
    expect(result.changedEmployees).toBe(2);
});

test('AA07: huella canónica de la primera versión (number) permanece recuperable', () => {
    const f = make();
    const d = JSON.parse(f.header.payrollBatchSnapshot.previewFingerprint);
    for (const row of d.rows) {
        row.number = row.employeeNumber;
        delete row.employeeNumber;
    }
    useFingerprint(f, JSON.stringify(d));
    const result = evaluate(f);
    expect(result.settlementIncomplete).toBe(false);
    expect(result.error).toBeNull();
    expect(result.changedEmployees).toBe(2);
});
