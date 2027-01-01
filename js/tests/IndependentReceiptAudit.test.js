import { createLoan, consolidateLoans, recordPayment } from '../modules/features/loans/LoansService.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { mergeEmployees } from '../modules/services/EmployeeMerge.js';
const clone=x=>JSON.parse(JSON.stringify(x));
const at=(t,f)=>{const p=jest.spyOn(Date,'now').mockReturnValue(t);try{return f();}finally{p.mockRestore();}};
function fixture(){const e={id:'e',loans:[]};const a=at(1000,()=>createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-01'}));const b=at(2000,()=>createLoan(e,{principal:500,interestRate:0,startDate:'2026-08-02'}));const c=at(3000,()=>consolidateLoans(e,{loanIds:[a.id,b.id],installmentCount:3,interestRate:0,startDate:'2026-08-03'}).consolidatedLoan); return {e,a,b,c};}
const split=(e,c,t)=>at(t,()=>undoConsolidation(e,c.id,{at:t}));
const restore=(e,c,t)=>at(t,()=>restoreConsolidation(e,c.id,{at:t}));
const balance=e=>getAccountSummary(e).balance;
test.each([3999,4000,4001])('root clock rollback after legitimate second restore (%i)', clock=>{
 const {e,a,b,c}=fixture(); split(e,c,4000); const stale=clone(e);restore(e,c,5000);split(e,c,7000);restore(e,c,8000);
 at(clock,()=>recordPayment(e,c.id,{amount:200,date:'2026-08-07', recordedAt:clock})); expect(balance(e)).toBe(1300);
 const results=[];for(const pair of [[e,stale],[stale,e]]){try{const m=mergeEmployees(...clone(pair));const loan=m.loans.find(l=>l.id===c.id); results.push({balance:balance(m),root:loan.status,rootClock:loan.updatedAt,source:m.loans.find(l=>l.id===a.id).status,accepted:true});}catch(error){results.push({blocked:error.reason||error.message});}}
 console.log('ROOTCLOCK',clock,JSON.stringify(results)); expect(results.every(r=>r.blocked==='payroll-consolidation-conflict'||r.balance===1300)).toBe(true);
});

import { voidPayment, restorePayment, refinanceLoan, voidRefinancing } from '../modules/features/loans/LoansService.js';
test.each([3999,4000,4001])('payment clock rollback even if restored root strictly newer %i',clock=>{
 const {e,c}=fixture();const payment=at(3500,()=>recordPayment(e,c.id,{amount:200,date:'2026-08-06',recordedAt:3500}));
 split(e,c,4000);const stale=clone(e);restore(e,c,5000);split(e,c,7000);restore(e,c,8000);
 at(clock-1,()=>voidPayment(e,c.id,payment.id));at(clock,()=>restorePayment(e,c.id,payment.id,null,clock));
 at(9000,()=>recordPayment(e,c.id,{amount:100,date:'2026-08-07',recordedAt:9000}));
 expect(balance(e)).toBe(1200);
 const results=[];for(const pair of [[e,stale],[stale,e]]){try{const merged=mergeEmployees(...clone(pair)), root=merged.loans.find(l=>l.id===c.id), p=root.payments.find(p=>p.id===payment.id); results.push({balance:balance(merged),rootClock:root.updatedAt,paymentClock:p.updatedAt,void:p.voided,voidReason:p.voidReason});}catch(error){results.push({blocked:error.reason||error.message});}}
 console.log('PAYCLOCK',clock,JSON.stringify(results)); expect(results.every(r=>r.blocked==='payroll-consolidation-conflict'||r.balance===1200)).toBe(true);
});
test.each([3999,4000,4001])('refinancing cancellation rollback even if restored root strictly newer %i',clock=>{
 const {e,c}=fixture();
 const ref=at(3500,()=>refinanceLoan(e,c.id,{basis:'principal',interestRate:10,date:'2026-08-05'}));
 split(e,c,4000); const stale=clone(e);restore(e,c,5000);split(e,c,7000);restore(e,c,8000);
 at(clock,()=>voidRefinancing(e,c.id,ref.id));at(9000,()=>recordPayment(e,c.id,{amount:100,date:'2026-08-07'}));const expected=balance(e);
 const results=[];for(const pair of [[e,stale],[stale,e]]){try{const m=mergeEmployees(...clone(pair));const p=m.loans.find(l=>l.id===c.id).refinancings.find(r=>r.id===ref.id);results.push({balance:balance(m),voided:p.voided,reason:p.voidReason});}catch(error){results.push({blocked:error.reason||error.message});}}
 console.log('REFICLOCK',clock,expected,JSON.stringify(results)); expect(results.every(r=>r.blocked==='payroll-consolidation-conflict'||(r.balance===expected&&r.voided))).toBe(true);
});

test.each([3999,4000,4001])('second active split uses reallocated part whose row clock rolled back %i', clock=>{
 const {e,a,b,c}=fixture();
 const oldPayment=at(3500,()=>recordPayment(e,c.id,{amount:900,date:'2026-08-06',recordedAt:3500}));
 split(e,c,4000); const stale=clone(e); const stalePart=stale.loans.find(l=>l.id===a.id).payments.find(p=>p.convertedFrom?.paymentId===oldPayment.id);
 restore(e,c,5000);at(6000,()=>recordPayment(e,c.id,{amount:200,date:'2026-08-05',recordedAt:6000}));split(e,c,7000);
 const source=e.loans.find(l=>l.id===a.id), part=source.payments.find(p=>p.convertedFrom?.paymentId===oldPayment.id);
 expect([stalePart.amount,part.amount]).toEqual([900,800]);expect(balance(e)).toBe(400);
 at(clock-1,()=>voidPayment(e,a.id,part.id));at(clock,()=>restorePayment(e,a.id,part.id,null,clock));
 const expected=balance(e); expect(expected).toBe(400);
 const results=[];for(const pair of [[e,stale],[stale,e]]){try{const m=mergeEmployees(...clone(pair));const p=m.loans.find(l=>l.id===a.id).payments.find(p=>p.id===part.id);results.push({balance:balance(m),amount:p.amount,updatedAt:p.updatedAt});}catch(error){results.push({blocked:error.reason||error.message});}}
 console.log('PARTCLOCK',clock,expected,JSON.stringify(results)); expect(results.every(r=>r.blocked==='payroll-consolidation-conflict'||(r.balance===expected&&r.amount===800))).toBe(true);
});

test.each([3999,4000,4001])('refinancing cancellation rollback followed by another split/restore cannot resurrect charge %i', clock=>{
 const {e,c}=fixture();
 const ref=at(3500,()=>refinanceLoan(e,c.id,{basis:'principal',interestRate:10,date:'2026-08-05'}));
 split(e,c,4000); const stale=clone(e);restore(e,c,5000);split(e,c,7000);restore(e,c,8000);
 at(clock,()=>voidRefinancing(e,c.id,ref.id));at(9000,()=>recordPayment(e,c.id,{amount:100,date:'2026-08-07'}));const expected=balance(e);
 const results=[];for(const pair of [[e,stale],[stale,e]]){try{const m=mergeEmployees(...clone(pair));split(m,c,10000);restore(m,c,11000);const p=m.loans.find(l=>l.id===c.id).refinancings.find(r=>r.id===ref.id);results.push({balance:balance(m),voided:p.voided,reason:p.voidReason});}catch(error){results.push({blocked:error.reason||error.message});}}
 console.log('REFICYCLE',clock,expected,JSON.stringify(results)); expect(results.every(r=>r.blocked||(r.balance===expected&&r.voided))).toBe(true);
});
