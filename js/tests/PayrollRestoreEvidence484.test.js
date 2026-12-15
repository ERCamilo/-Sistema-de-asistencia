import {payrollPaymentEvidence,assertPayrollPaymentEvidence,captureRestorePayrollEmployees,resolvePayrollClosureMutation} from '../modules/features/payroll/PayrollClosureMerge.js';
const clone=x=>JSON.parse(JSON.stringify(x));
const ref={employeeId:'e1',loanId:'l1',paymentId:'p1',amount:250};
const closure={id:'c1',status:'closed',linkedPaymentRefs:[ref],paymentRefs:[]};
const person={id:'e1',projectId:'pr1',loans:[{id:'l1',payments:[{id:'p1',amount:250,date:'2026-08-15',payrollClosureId:'c1',payrollClosureLinked:true,hugePayload:'exclude'}]},{id:'independent',payments:[]}]};

test('linked payment evidence captures minimal payload, survives JSON and allows unrelated loans',()=>{
    const compact=JSON.parse(JSON.stringify(captureRestorePayrollEmployees(closure,[person])));
    expect(compact[0].loans).toHaveLength(1);
    expect(compact[0].loans[0].payments[0].hugePayload).toBeUndefined();
    expect(()=>assertPayrollPaymentEvidence(person,payrollPaymentEvidence(closure,compact).get('e1'))).not.toThrow();
});
test.each(['wrong-closure','unlinked','amount','voided','disputed','deleted'])('linked payment evidence cannot certify incompatible revision: %s',kind=>{
    const changed=clone(person),loan=changed.loans[0],p=loan.payments[0];
    if(kind==='wrong-closure')p.payrollClosureId='other';
    if(kind==='unlinked')p.payrollClosureLinked=false;
    if(kind==='amount')p.amount=300;
    if(kind==='voided')p.voided=true;
    if(kind==='disputed')loan.deletionConflict={kind:'delete-vs-financial-history'};
    if(kind==='deleted')changed.deletedItemIds={loans:['l1']};
    expect(()=>payrollPaymentEvidence(closure,[changed])).toThrow();
    expect(()=>assertPayrollPaymentEvidence(changed,payrollPaymentEvidence(closure,[person]).get('e1'))).toThrow();
});
test('missing source evidence cannot certify linked closure, and differing linked refs are not an exact retry',()=>{
    expect(()=>captureRestorePayrollEmployees(closure,[])).toThrow();
    expect(()=>resolvePayrollClosureMutation(closure,{...closure,linkedPaymentRefs:[{...ref,amount:100}]})).toThrow();
});
test('voided registration checks unlink rather than demanding original payment be voided',()=>{
    const changed=clone(person),p=changed.loans[0].payments[0];
    delete p.payrollClosureId;delete p.payrollClosureLinked;
    expect(()=>payrollPaymentEvidence({...closure,status:'voided'},[changed])).not.toThrow();
    expect(()=>payrollPaymentEvidence({...closure,status:'voided'},[person])).toThrow();
});
