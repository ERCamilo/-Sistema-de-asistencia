import { createLoan, consolidateLoans, recordPayment, writeOffLoan, deleteLoan } from '../modules/features/loans/LoansService.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { mergeEmployees } from '../modules/services/EmployeeMerge.js';
import { recordNestedTombstone } from '../modules/services/NestedTombstones.js';
const clone=x=>JSON.parse(JSON.stringify(x));
const at=(t,f)=>{const p=jest.spyOn(Date,'now').mockReturnValue(t);try{return f();}finally{p.mockRestore();}};
function fixture(){const e={id:'e',loans:[]};const a=at(1000,()=>createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-01'}));const b=at(2000,()=>createLoan(e,{principal:500,interestRate:0,startDate:'2026-08-02'}));const c=at(3000,()=>consolidateLoans(e,{loanIds:[a.id,b.id],installmentCount:3,interestRate:0,startDate:'2026-08-03'}).consolidatedLoan); return {e,a,b,c};}
const split=(e,c,t)=>at(t,()=>undoConsolidation(e,c.id,{at:t}));
const restore=(e,c,t)=>at(t,()=>restoreConsolidation(e,c.id,{at:t}));
const balance=e=>getAccountSummary(e).balance;
test('command blocks permanent deletion of undone structural root without mutations',()=>{
 const {e,c}=fixture();split(e,c,4000);const old=JSON.stringify(e);
 expect(()=>at(5000,()=>deleteLoan(e,c.id))).toThrow();
 expect(JSON.stringify(e)).toBe(old);expect(balance(e)).toBe(1500);
});
test('existing legacy tombstone with deleted split root cannot conceal restored loan',()=>{
 const {e,c}=fixture();split(e,c,4000);const stale=clone(e);restore(e,c,5000);split(e,c,7000);restore(e,c,8000);
 stale.loans=stale.loans.filter(l=>l.id!==c.id);at(9000,()=>recordNestedTombstone(stale,'loans',c.id));
 const pre=JSON.stringify([e,stale]);
 for(const pair of [[e,stale],[stale,e]])expect(()=>mergeEmployees(...pair)).toThrow(expect.objectContaining({reason:'payroll-consolidation-conflict'}));
 expect(JSON.stringify([e,stale])).toBe(pre);expect(balance(e)).toBe(1500);
});
test('ordinary independent permanently deleted written-off loan remains deletable and converges',()=>{
 const {e}=fixture();const extra=at(4000,()=>createLoan(e,{principal:99,interestRate:0,startDate:'2026-08-04'}));
 at(5000,()=>writeOffLoan(e,extra.id)); const old=clone(e);at(6000,()=>deleteLoan(e,extra.id));
 for(const pair of [[e,old],[old,e]]){const merged=mergeEmployees(...clone(pair));expect(merged.loans.some(l=>l.id===extra.id)).toBe(false);expect(balance(merged)).toBe(1500);}
});
test('command blocks permanent deletion of source still referenced by undone group',()=>{
 const {e,a,c}=fixture();split(e,c,4000);at(4500,()=>writeOffLoan(e,a.id));const old=JSON.stringify(e);
 expect(()=>at(5000,()=>deleteLoan(e,a.id))).toThrow();expect(JSON.stringify(e)).toBe(old);
});
test('legacy tombstone of source in stale split cannot be merged into restored group',()=>{
 const {e,a,c}=fixture();split(e,c,4000);const stale=clone(e);restore(e,c,5000);
 stale.loans=stale.loans.filter(l=>l.id!==a.id);at(9000,()=>recordNestedTombstone(stale,'loans',a.id));
 const old=JSON.stringify([e,stale]);
 for(const pair of [[e,stale],[stale,e]])expect(()=>mergeEmployees(...pair)).toThrow(expect.objectContaining({reason:'payroll-consolidation-conflict'}));
 expect(JSON.stringify([e,stale])).toBe(old);
});
