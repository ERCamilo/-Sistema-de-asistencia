import 'fake-indexeddb/auto';
import { TextEncoder, TextDecoder } from 'node:util';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { Employee } from '../modules/features/employees/Employee.js';
import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions } from '../modules/features/loans/LoansService.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, listPayrollLoanSettlementBatches } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../modules/features/payroll/PayrollClosure.js';
import { estimatePayrollClosureBytes } from '../modules/features/payroll/PayrollClosureSize.js';
import { packEmployeeFingerprints, unpackEmployeeFingerprints, EMPLOYEE_FINGERPRINT_POOL } from '../modules/services/EmployeeFingerprintCodec.js';
import { encodePortableBackup, parsePortableBackup } from '../modules/services/PortableBackupCodec.js';
import { mergeEmployees } from '../modules/services/EmployeeMerge.js';

if (typeof globalThis.TextEncoder !== 'function') globalThis.TextEncoder = TextEncoder;
if (typeof globalThis.TextDecoder !== 'function') globalThis.TextDecoder = TextDecoder;
if (typeof globalThis.structuredClone !== 'function') globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const clone=x=>JSON.parse(JSON.stringify(x));
function at(t,fn){const spy=jest.spyOn(Date,'now').mockReturnValue(t);try{return fn();}finally{spy.mockRestore();}}

function setup(){
    const emp={id:'proof-e',number:'007',name:'Prueba ficticia',loans:[],updatedAt:1};
    const a=at(1000,()=>createLoan(emp,{principal:1000,interestRate:10,startDate:'2026-08-02'}));
    const b=at(2000,()=>createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-05'}));
    const c=at(3000,()=>consolidateLoans(emp,{loanIds:[a.id,b.id],installmentCount:1,interestRate:5,startDate:'2026-08-10'}).consolidatedLoan);
    const selectedCharges=getPayrollDeductionOptions(c,'2026-08-23').slice(0,1);
    const amount=selectedCharges.reduce((n,item)=>n+item.amount,0);
    const rows=[{id:7,nombre:'Prueba ficticia (Ref #7)',monto:5000-amount,_brutoOriginal:5000,_bonuses:0,_deductions:0,_loans:amount,_employeeId:emp.id,_employeeName:emp.name,_number:'007',_invalidLoanNet:false,
        _loanDetails:[{loanId:c.id,concept:c.concept,balance:getBalance(c),selectedAmount:amount,selectedCharges}]}];
    const periodStart='2026-08-01',periodEnd='2026-08-23';
    const batch=buildPayrollLoanSettlementBatch({employees:[emp],periodStart,periodEnd,createdAt:100000,recordedBy:'test',rows});
    const props={projectId:'missing',periodStart,periodEnd,rows,closedAt:100100,loanSettlementBatchId:batch.id,paymentRefs:batch.paymentRefs};
    const closure=buildPayrollClosure({...props,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(props))});batch.closureId=closure.id;
    applyPayrollLoanSettlementBatch([emp],batch,{now:100100});
    at(200000,()=>undoConsolidation(emp,c.id,{at:200000}));
    const stale=clone(emp);
    at(300000,()=>restoreConsolidation(emp,c.id,{at:300000}));
    at(400000,()=>undoConsolidation(emp,c.id,{at:400000}));
    at(500000,()=>restoreConsolidation(emp,c.id,{at:500000}));
    return {emp,stale,c,batch};
}
function serialize(employee){return clone(new Employee(employee));}
function verify(latest,stale,c,batch,balance){
    const history=latest.loans.find(l=>l.id===c.id).consolidationRestoreHistory;
    expect(history).toHaveLength(2);
    for(const order of [[latest,stale],[stale,latest]]){
        const merged=mergeEmployees(...clone(order));
        const record=listPayrollLoanSettlementBatches([merged],{batchId:batch.id})[0];
        expect(getAccountSummary(merged).balance).toBe(balance);
        expect(record).toEqual(expect.objectContaining({voided:false,incomplete:false}));
        expect(merged.loans.find(l=>l.id===c.id).consolidationRestoreHistory).toEqual(history);
    }
}

test('proof history survives Employee reload, IndexedDB, cloud packing, and compact backup',async()=>{
    const {emp,stale,c,batch}=setup(), balance=getAccountSummary(emp).balance;
    const latest=serialize(emp), old=serialize(stale);
    verify(latest,old,c,batch,balance);
    const database=new IndexedDBService('sa-receipt-history-proof-reload');
    try{
        expect(await database.batchUpdate('employees',[latest])).toBe(1);
        const row=await database.get('employees',latest.id);
        verify(serialize(row),old,c,batch,balance);
    }finally{database.db?.close();}
    let poolId=0;
    const pack = value=>packEmployeeFingerprints(value,{enabled:true,limit:estimatePayrollClosureBytes(value)-1,makeId:()=>`proof-pool-${++poolId}`});
    const packed=pack(latest);
    expect(packed[EMPLOYEE_FINGERPRINT_POOL].length).toBeGreaterThan(0);
    const rehydrated=unpackEmployeeFingerprints(clone(packed));
    expect(rehydrated).toEqual(latest);
    verify(rehydrated,old,c,batch,balance);
    const json=JSON.stringify({data:{employees:[latest],attendance:[],positions:[],leaders:[]}});
    const compact=encodePortableBackup(json);
    expect(typeof compact).toBe('string');
    const recovered=parsePortableBackup(compact).data.employees[0];
    expect(recovered).toEqual(latest);
    verify(recovered,old,c,batch,balance);
});
