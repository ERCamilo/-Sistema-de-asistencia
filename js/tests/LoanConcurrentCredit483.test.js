import {createLoan,recordPayment,getBalance,voidPayment,writeOffLoan} from '../modules/features/loans/LoansService.js';
import {getAccountSummary} from '../modules/features/loans/LoanAccount.js';
import {mergeEmployees} from '../modules/services/EmployeeMerge.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
import {resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
const clone=x=>JSON.parse(JSON.stringify(x));
beforeEach(()=>{setProjectsEnabled(false);resetEntityScope();});
function scenario(aAmount,bAmount){
    const emp={id:'e1',loans:[]};
    const loan=createLoan(emp,{principal:1000,interestRate:0,startDate:'2026-08-01'});
    const other=createLoan(emp,{principal:500,interestRate:0,startDate:'2026-08-01'});
    const a=clone(emp),b=clone(emp);
    recordPayment(a,loan.id,{id:'payment-a',amount:aAmount,date:'2026-08-15',recordedAt:100});
    recordPayment(b,loan.id,{id:'payment-b',amount:bAmount,date:'2026-08-16',recordedAt:200});
    return {a,b,id:loan.id,other:other.id};
}
test.each([[600,400,0],[700.12,600.34,300.46]])('merge exact amounts %s + %s, separate credit %s',(aAmount,bAmount,credit)=>{
    const {a,b,id,other}=scenario(aAmount,bAmount);
    for(const [left,right] of [[a,b],[b,a]]){
        const out=mergeEmployees(left,right),l=out.loans.find(x=>x.id===id);
        expect(l.status).toBe('paid');expect(getBalance(l)).toBe(0);
        expect(l.payments.map(p=>p.id).sort()).toEqual(['payment-a','payment-b']);
        expect(getAccountSummary(out)).toMatchObject({balance:500,unallocatedCredit:credit});
        expect(out.loans.find(x=>x.id===other).payments).toEqual([]);
        expect(getAccountSummary(mergeEmployees(out,right))).toMatchObject({balance:500,unallocatedCredit:credit});
    }
});
test('voided payment does not contribute to a settlement or credit',()=>{
    const {a,b,id}=scenario(700,600);voidPayment(b,id,'payment-b');
    const out=mergeEmployees(a,b);
    expect(out.loans.find(l=>l.id===id).status).toBe('active');
    expect(getAccountSummary(out)).toMatchObject({balance:800,unallocatedCredit:0});
});
test('a written-off loan is not reopened by deriving a paid status',()=>{
    const {a,b,id}=scenario(600,400);writeOffLoan(a,id);
    a.loans.find(l=>l.id===id).updatedAt=Date.now()+10000;
    expect(mergeEmployees(a,b).loans.find(l=>l.id===id).status).toBe('written-off');
});
