import {createLoan,recordPayment,voidPayment} from '../modules/features/loans/LoansService.js';
import {recordAccountPayment,recordDirectPayment,newPaymentRequestId} from '../modules/features/loans/LoanAccount.js';
import {Employee} from '../modules/features/employees/Employee.js';
import {resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
const copy=x=>JSON.parse(JSON.stringify(x));
const params={amount:600,date:'2026-08-15',accountTxId:'same-request'};
const emp=()=>{const e={id:'e1',name:'Synthetic',number:'1',loans:[]};
    for(let i=0;i<2;i++)createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-01'});
    return e;};
beforeEach(()=>{setProjectsEnabled(false);resetEntityScope();});
test.each([600,700])('replay after serialization, same or different amount %s, never changes another loan',amount=>{
    const e=emp();recordAccountPayment(e,params);
    const restored=Employee.fromJSON(copy(new Employee(e))).toJSON();
    const before=copy(restored);
    expect(()=>recordAccountPayment(restored,{...params,amount})).toThrow(/ya está registrada/);
    expect(restored).toEqual(before);
});
test('split request is rejected even when original parts were voided',()=>{
    const e=emp();const result=recordAccountPayment(e,{...params,amount:1600});
    expect(result.payments).toHaveLength(2);
    for(const loan of e.loans)for(const payment of loan.payments)voidPayment(e,loan.id,payment.id);
    const before=copy(e);
    expect(()=>recordAccountPayment(e,{...params,amount:1600})).toThrow();
    expect(e).toEqual(before);
});
test('different request ids with same amount and date are genuine independent movements',()=>{
    const e=emp(),a=newPaymentRequestId(),b=newPaymentRequestId();expect(a).not.toBe(b);
    recordAccountPayment(e,{...params,accountTxId:a});
    recordAccountPayment(e,{...params,accountTxId:b});
    expect(e.loans.flatMap(l=>l.payments).reduce((t,p)=>t+p.amount,0)).toBe(1200);
});
test('a direct request cannot be replayed on another loan or through account allocation',()=>{
    const e=emp();const [a,b]=e.loans;
    recordDirectPayment(e,a.id,{...params,id:'direct-request'});
    const before=copy(e);
    expect(()=>recordDirectPayment(e,b.id,{...params,id:'direct-request'})).toThrow();
    expect(()=>recordAccountPayment(e,{...params,accountTxId:'direct-request'})).toThrow();
    expect(e).toEqual(before);
});
test('a pre-existing payment ID is not reusable as a request ID',()=>{
    const e=emp();recordPayment(e,e.loans[0].id,{id:'historic',amount:50,date:params.date});
    const before=copy(e);expect(()=>recordAccountPayment(e,{...params,accountTxId:'historic'})).toThrow();
    expect(e).toEqual(before);
});
