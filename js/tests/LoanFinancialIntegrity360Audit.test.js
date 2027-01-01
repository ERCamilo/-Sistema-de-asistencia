// Independent SA loan/payroll audit 360 — main 9df55eef, 2026-12-10.
// Real domain functions, synthetic independent device snapshots.
// A conflicting financial operation must survive for review; independent work
// must continue. New contracts explicitly marked; no production data/network.
import {createLoan,recordPayment,voidPayment,writeOffLoan,deleteLoan,getBalance,getPaidAmount,getPayrollDeductionOptions,LOAN_STATUS} from '../modules/features/loans/LoansService.js';
import {findSimilarExistingLoan,detectLoanDuplicateCandidates} from '../modules/features/loans/LoanDuplicateDetector.js';
import {resolveDuplicateAsDistinct,resolveDuplicateByDeleting} from '../modules/features/loans/LoanDuplicateResolver.js';
import {recordAccountPayment,getAccountSummary,editLoan,voidAccountMovement} from '../modules/features/loans/LoanAccount.js';
import {mergeEmployees} from '../modules/services/EmployeeMerge.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
import {resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
import {buildPayrollLoanSettlementBatch,applyPayrollLoanSettlementBatch} from '../modules/features/payroll/PayrollLoanSettlement.js';
import {buildPayrollClosure,buildPayrollClosureSnapshot,voidPayrollClosure} from '../modules/features/payroll/PayrollClosure.js';
import {resolvePayrollClosureMutation} from '../modules/features/payroll/PayrollClosureMerge.js';

const date='2026-12-10',day='2026-12-15',scope={enabled:false};
const clone=x=>JSON.parse(JSON.stringify(x));
const employee=()=>({id:'fixture-e',name:'Synthetic',number:'1',loans:[],updatedAt:100});
const draft=(principal=1000,startDate=date)=>({principal,startDate,interestRate:0,concept:'Fixture loan'});
const add=(e,principal=1000,startDate=date)=>createLoan(e,draft(principal,startDate),{projectScope:scope});
const pay=(e,id,amount,paymentId,extra={})=>recordPayment(e,id,{amount,date:day,id:paymentId,...extra},{projectScope:scope});
const loan=(e,id)=>e.loans.find(x=>x.id===id);
const live=(l)=>l.payments.filter(p=>!p.voided);
const balances=e=>e.loans.map(l=>[l.id,getBalance(l)]).sort();
const total=e=>e.loans.reduce((sum,l)=>sum+Math.round(getBalance(l)*100),0);
const base=()=>{const e=employee(),l=add(e);l.updatedAt=100;e.updatedAt=100;return {e,id:l.id};};
function pair(){
    const e=employee(),a=add(e),b=add(e);
    b.seq=a.seq;return {e,a:a.id,b:b.id};
}
function batchFor(e,id){
    const l=loan(e,id),charges=getPayrollDeductionOptions(l,day).slice(0,1);
    const amount=charges.reduce((t,c)=>t+c.amount,0);
    return buildPayrollLoanSettlementBatch({employees:[e],periodStart:'2026-12-01',periodEnd:day,createdAt:Date.UTC(2026,11,15),
        rows:[{_employeeId:e.id,_employeeName:e.name,_number:'1',_brutoOriginal:2000,_loans:amount,monto:2000-amount,
            _loanDetails:[{loanId:id,concept:l.concept,balance:getBalance(l),selectedCharges:charges,selectedAmount:amount}]}]});
}
function closureFixture(){
    const options={periodStart:'2026-12-01',periodEnd:day,closedAt:100,rows:[{_employeeId:'fixture-e',_number:'1',_employeeName:'Synthetic',_brutoOriginal:2000,_loans:1000,monto:1000}]};
    return buildPayrollClosure({...options,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
}
beforeEach(()=>{setProjectsEnabled(false);resetEntityScope();});
afterEach(()=>{jest.restoreAllMocks();resetEntityScope();});

describe('Legitimate activity must not be blocked',()=>{
    test('L01 same employee, amount and date: distinct intentional loans and two balances',()=>{
        const e=employee(),a=add(e);expect(findSimilarExistingLoan(e,draft())?.id).toBe(a.id);
        const b=add(e);expect(a.id).not.toBe(b.id);expect(total(e)).toBe(200000);
        expect(detectLoanDuplicateCandidates(e)).toEqual([]);
    });
    test.each(['2026-12-11','2026-12-15','2026-12-20'])('L02 same amount on %s: legitimate separate identity',d=>{
        const e=employee(),a=add(e);const similar=findSimilarExistingLoan(e,draft(1000,d));
        expect(!!similar).toBe(d!=='2026-12-20');const b=add(e,1000,d);
        expect(a.id).not.toBe(b.id);expect(total(e)).toBe(200000);
    });
    test('L03 different amounts on same date do not match the soft duplicate guard',()=>{
        const e=employee();add(e);expect(findSimilarExistingLoan(e,draft(1500))).toBeNull();
        add(e,1500);expect(total(e)).toBe(250000);
    });
    test.each([false,true])('L04 concurrent voice/manual-like creations preserve both ids, order reversed=%s',reverse=>{
        const a=employee(),b=employee();const l=add(a),r=add(b);l.voiceRequestId='voice-fixture';
        const result=reverse?mergeEmployees(b,a):mergeEmployees(a,b);
        expect(result.loans.map(x=>x.id).sort()).toEqual([l.id,r.id].sort());
        expect(detectLoanDuplicateCandidates(result)).toHaveLength(1);
        expect(total(result)).toBe(200000);
    });
    test('L05 confirm legitimate pair as distinct, keep identifiers and payments',()=>{
        const {e,a,b}=pair();pay(e,a,100,'a-pay');pay(e,b,200,'b-pay');
        resolveDuplicateAsDistinct(e,a,b);
        expect(detectLoanDuplicateCandidates(e)).toEqual([]);
        expect(live(loan(e,a)).map(p=>p.id)).toEqual(['a-pay']);
        expect(live(loan(e,b)).map(p=>p.id)).toEqual(['b-pay']);expect(total(e)).toBe(170000);
    });
    test.each([false,true])('L06 concurrent independent partial payments merge exactly once, reversed=%s',reverse=>{
        const {e,id}=base(),a=clone(e),b=clone(e);pay(a,id,300,'cash-a');pay(b,id,200,'cash-b');
        const merged=reverse?mergeEmployees(b,a):mergeEmployees(a,b);
        expect(live(loan(merged,id)).map(p=>p.id).sort()).toEqual(['cash-a','cash-b']);
        expect(getBalance(loan(merged,id))).toBe(500);
        expect(getPaidAmount(loan(mergeEmployees(merged,a),id))).toBe(500);
    });
    test('L07 same payroll batch replay is idempotent, no second deduction',()=>{
        const {e,id}=base(),batch=batchFor(e,id);
        applyPayrollLoanSettlementBatch([e],batch);applyPayrollLoanSettlementBatch([e],batch);
        expect(live(loan(e,id))).toHaveLength(1);expect(getPaidAmount(loan(e,id))).toBe(1000);
    });
    test.each([false,true])('L08 payroll payment and independent new loan survive both directions, reversed=%s',reverse=>{
        const {e,id}=base(),a=clone(e),b=clone(e);const batch=batchFor(a,id);
        applyPayrollLoanSettlementBatch([a],batch);const fresh=add(b,500);
        const merged=reverse?mergeEmployees(b,a):mergeEmployees(a,b);
        expect(loan(merged,id).payments.map(p=>p.id)).toContain(batch.items[0].paymentId);
        expect(loan(merged,fresh.id).principal).toBe(500);expect(total(merged)).toBe(50000);
    });
    test('L09 stale payroll preview rejects changed balance before writing a deduction',()=>{
        const {e,id}=base(),batch=batchFor(e,id);pay(e,id,300,'cash');
        const before=clone(e);
        expect(()=>applyPayrollLoanSettlementBatch([e],batch)).toThrow();
        expect(e).toEqual(before);
    });
    test('L10 stale closed payroll record cannot revive a voided closure',()=>{
        const c=closureFixture(),v=voidPayrollClosure(c,{voidedAt:200,voidedBy:'fixture',voidReason:'fixture'});
        expect(resolvePayrollClosureMutation(v,c).value).toEqual(v);
    });
});

describe('Critical safety contracts — no financial history loss',()=>{
    test.each([false,true])('L11 offline hard delete vs fresh payment: keep loan, payment and unrelated creation, reversed=%s',reverse=>{
        const {e,id}=base(),a=clone(e),b=clone(e);
        writeOffLoan(a,id,'fixture',{projectScope:scope});deleteLoan(a,id,{projectScope:scope});
        pay(b,id,300,'new-payment');const unrelated=add(b,500);
        const merged=reverse?mergeEmployees(b,a):mergeEmployees(a,b);
        // Proposed: preserve disputed loan in ledger while isolating it from collection;
        // never remove independent work, and never discard payment evidence.
        expect(loan(merged,id)?.payments).toEqual(expect.arrayContaining([expect.objectContaining({id:'new-payment',amount:300})]));
        expect(loan(merged,unrelated.id)?.principal).toBe(500);
        expect(loan(mergeEmployees(merged,b),id)?.payments).toEqual(expect.arrayContaining([expect.objectContaining({id:'new-payment',amount:300})]));
    });
    test('L12 duplicate resolution cannot discard a genuine payment on either loan',()=>{
        const {e,a,b}=pair();pay(e,a,100,'payment-a');pay(e,b,200,'payment-b');
        const before=clone(e);
        try{resolveDuplicateByDeleting(e,b);}catch(_){expect(e).toEqual(before);}
        // Safe rejection or non-destructive resolution allowed; payment evidence cannot vanish.
        const evidence=e.loans.flatMap(l=>l.payments||[]);
        expect(evidence).toEqual(expect.arrayContaining([expect.objectContaining({id:'payment-a',amount:100}),expect.objectContaining({id:'payment-b',amount:200})]));
    });
    test('L13 hard delete of a written-off loan with an existing valid payment must preserve audit history',()=>{
        const {e,id}=base();pay(e,id,200,'historical');writeOffLoan(e,id,'fixture',{projectScope:scope});
        const before=clone(e);
        try{deleteLoan(e,id,{projectScope:scope});}catch(_){expect(e).toEqual(before);}
        expect(loan(e,id)?.payments).toEqual(expect.arrayContaining([expect.objectContaining({id:'historical',amount:200})]));
    });
    test.each([false,true])('L14 concurrent partial payments exceeding debt expose exact credit, reversed=%s',reverse=>{
        const {e,id}=base(),a=clone(e),b=clone(e);pay(a,id,700,'cash-a');pay(b,id,600,'cash-b');
        const merged=reverse?mergeEmployees(b,a):mergeEmployees(a,b),l=loan(merged,id);
        expect(getPaidAmount(l)).toBe(1300);expect(getBalance(l)).toBe(0);
        // Proposed summary contract: positive unallocated credit (not negative debt).
        expect(getAccountSummary(merged).unallocatedCredit).toBe(300);
    });
    test('L15 full settlement from two partial payments reconciles status, not an active zero-balance loan',()=>{
        const {e,id}=base(),a=clone(e),b=clone(e);pay(a,id,600,'cash-a');pay(b,id,400,'cash-b');
        const merged=mergeEmployees(a,b),l=loan(merged,id);
        expect(getPaidAmount(l)).toBe(1000);expect(getBalance(l)).toBe(0);expect(l.status).toBe(LOAN_STATUS.PAID);
    });
    test('L16 replay same account transaction id cannot produce more payments on another loan',()=>{
        const e=employee();add(e,1000);add(e,1000);
        const params={amount:600,date:day,accountTxId:'same-operation'};
        recordAccountPayment(e,params,{projectScope:scope});const before=clone(e);
        try{recordAccountPayment(e,params,{projectScope:scope});}catch(_){}
        expect(e).toEqual(before);
    });
    test('L17 payroll settlement vs cash payment retains both facts and accounts for exact excess',()=>{
        const {e,id}=base(),a=clone(e),b=clone(e),batch=batchFor(a,id);
        applyPayrollLoanSettlementBatch([a],batch);pay(b,id,300,'cash');
        const merged=mergeEmployees(a,b);
        expect(loan(merged,id).payments.map(p=>p.id).sort()).toEqual([batch.items[0].paymentId,'cash'].sort());
        expect(getAccountSummary(merged).unallocatedCredit).toBe(300);
    });
    test('L18 later duplicate deletion cannot destroy the payment referenced by a payroll batch',()=>{
        const {e,a,b}=pair(),batch=batchFor(e,b);applyPayrollLoanSettlementBatch([e],batch);
        const before=clone(e);
        try{resolveDuplicateByDeleting(e,b);}catch(_){expect(e).toEqual(before);}
        expect(loan(e,b)?.payments).toEqual(expect.arrayContaining([expect.objectContaining({id:batch.items[0].paymentId,amount:1000})]));
        expect(loan(e,a)?.principal).toBe(1000);
    });
    test('L19 payroll-paid loan vs offline principal edit must not silently rewrite the paid contract',()=>{
        const {e,id}=base(),a=clone(e),b=clone(e),batch=batchFor(a,id);
        applyPayrollLoanSettlementBatch([a],batch);
        editLoan(b,id,{principal:1500},{projectScope:scope,reason:'offline edit',at:Date.now()+10000});
        const merged=mergeEmployees(a,b),l=loan(merged,id);
        expect(l.payments).toEqual(expect.arrayContaining([expect.objectContaining({id:batch.items[0].paymentId,amount:1000})]));
        // Proposed: keep authoritative contract until the divergent edit is resolved.
        expect(l.principal).toBe(1000);
        expect(l.edits).toEqual(expect.arrayContaining([expect.objectContaining({after:expect.objectContaining({principal:1500})})]));
    });
    test('L20 stale copy after void retains the voided payment and its original amount',()=>{
        const {e,id}=base();pay(e,id,200,'old-payment');const a=clone(e),b=clone(e);
        jest.spyOn(Date,'now').mockReturnValue(Date.now()+10000);
        voidPayment(a,id,'old-payment','fixture',{projectScope:scope});
        const merged=mergeEmployees(a,b);
        expect(loan(merged,id).payments).toEqual(expect.arrayContaining([expect.objectContaining({id:'old-payment',amount:200,voided:true})]));
        expect(getBalance(loan(merged,id))).toBe(1000);
    });
    test('L21 ordinary void of a payment bound to an active payroll closure is rejected without mutation',()=>{
        const {e,id}=base();pay(e,id,300,'bound',{source:'payroll',payrollClosureId:'closure-1'});
        const before=clone(e);
        expect(()=>voidAccountMovement(e,{loanId:id,paymentId:'bound'},{projectScope:scope,activeClosureIds:new Set(['closure-1'])})).toThrow();
        expect(e).toEqual(before);
    });
    test('L22 distinct same-amount same-day cash payments are not collapsed by content similarity',()=>{
        const {e,id}=base(),a=clone(e),b=clone(e);pay(a,id,200,'cash-a');pay(b,id,200,'cash-b');
        const merged=mergeEmployees(a,b);
        expect(live(loan(merged,id))).toHaveLength(2);expect(getPaidAmount(loan(merged,id))).toBe(400);
    });
});
