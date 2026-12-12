import {createLoan,recordPayment,getBalance,getPayrollDeductionOptions,refinanceLoan,writeOffLoan,voidPayment,consolidateLoans} from '../modules/features/loans/LoansService.js';
import {editLoan,undoLoanEdit,recordAccountPayment,getAccountSummary,getAccountMovements,voidAccountMovement} from '../modules/features/loans/LoanAccount.js';
import {mergeEmployees} from '../modules/services/EmployeeMerge.js';
import {Employee} from '../modules/features/employees/Employee.js';
import {resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
import {payrollPaymentEvidence} from '../modules/features/payroll/PayrollClosureMerge.js';
const copy=x=>JSON.parse(JSON.stringify(x));
const scope={projectScope:{enabled:false}};
beforeEach(()=>{setProjectsEnabled(false);resetEntityScope();});
function scenario(amount=1000){
    const e={id:'e1',name:'Synthetic',loans:[]};
    const l=createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-01'},scope);
    const other=createLoan(e,{principal:500,interestRate:0,startDate:'2026-08-01'},scope);
    const a=copy(e),b=copy(e);
    recordPayment(a,l.id,{id:'payroll1',amount,date:'2026-08-15',source:'payroll',payrollClosureId:'c1'},scope);
    const edit=editLoan(b,l.id,{principal:1500},{...scope,at:Date.now()+10000,reason:'offline'});
    return {a,b,id:l.id,other:other.id,edit};
}
test.each([false,true])('payroll evidence beats unrelated offline edit in either order, replay=%s',reverse=>{
    const {a,b,id,other,edit}=scenario();
    const merged=reverse?mergeEmployees(b,a):mergeEmployees(a,b),l=merged.loans.find(l=>l.id===id);
    expect(l).toMatchObject({principal:1000,status:'paid',payments:[{id:'payroll1',amount:1000}],
        contractConflict:{kind:'payroll-vs-contract-edit',protectedTerms:{principal:1000},candidates:[{principal:1500}],editIds:[edit.id],ambiguousAuthority:false}});
    expect(l.edits).toEqual(expect.arrayContaining([expect.objectContaining({id:edit.id,after:{principal:1500}})]));
    const durable=Employee.fromJSON(copy(new Employee(merged))).toJSON();
    for(const stale of [a,b])for(const order of [false,true]){
        const again=order?mergeEmployees(stale,durable):mergeEmployees(durable,stale);
        expect(again.loans.find(x=>x.id===id)).toEqual(l);
    }
    expect(getAccountMovements(merged).find(m=>m.id===edit.id)).toMatchObject({pendingConflict:true,contractPending:true});
    const before=copy(merged);
    expect(()=>undoLoanEdit(merged,id,edit.id,scope)).toThrow(/pendiente de revisión/);
    expect(()=>voidAccountMovement(merged,{loanId:id,paymentId:'payroll1'},{...scope,mode:'adjust',date:'2026-08-20'})).toThrow();
    expect(()=>writeOffLoan(merged,id,null,scope)).toThrow();
    expect(merged).toEqual(before);
    recordAccountPayment(merged,{amount:250,date:'2026-08-20'},scope);
    expect(merged.loans.find(x=>x.id===other).payments[0].amount).toBe(250);
    expect(merged.loans.find(x=>x.id===id)).toEqual(l);
});
test('partial payroll payment leaves original debt visible but not collectible',()=>{
    const {a,b,id,edit}=scenario(300);
    const merged=mergeEmployees(a,b),l=merged.loans.find(x=>x.id===id);
    expect(getBalance(l)).toBe(700);
    expect(getAccountSummary(merged)).toMatchObject({balance:500,suspendedBalance:700});
    expect(getPayrollDeductionOptions(l)).toEqual([]);
    const before=copy(merged);
    for(const call of [
        ()=>recordPayment(merged,id,{amount:100,date:'2026-08-20'},scope),
        ()=>refinanceLoan(merged,id,{date:'2026-08-20',interestRate:10},scope),
        ()=>editLoan(merged,id,{principal:2000},scope),
        ()=>voidPayment(merged,id,'payroll1',null,scope),
        ()=>consolidateLoans(merged,{loanIds:[id,merged.loans[1].id]},null,scope),
        ()=>undoLoanEdit(merged,id,edit.id,scope),
        ()=>payrollPaymentEvidence({id:'c1',status:'closed',paymentRefs:[{employeeId:'e1',loanId:id,paymentId:'payroll1'}]},[merged])
    ])expect(call).toThrow();
    expect(merged).toEqual(before);
});
test('sequential correction with payment already known is not falsely identified as unseen payroll evidence',()=>{
    const {a,id}=scenario();
    const corrected=copy(a);
    editLoan(corrected,id,{principal:1500},{...scope,reason:'authorized correction',at:Date.now()+10000});
    const merged=mergeEmployees(a,corrected).loans.find(x=>x.id===id);
    expect(merged.principal).toBe(1500);expect(merged.contractConflict).toBeUndefined();
});
