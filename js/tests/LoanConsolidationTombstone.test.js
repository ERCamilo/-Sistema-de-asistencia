import { createLoan, consolidateLoans, recordPayment, deleteLoan, writeOffLoan } from '../modules/features/loans/LoansService.js';
import { undoConsolidation, restoreConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { mergeEmployees } from '../modules/services/EmployeeMerge.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';

const clone = value => JSON.parse(JSON.stringify(value));
const at = (time, operation) => {
    const spy=jest.spyOn(Date,'now').mockReturnValue(time);
    try { return operation(); } finally { spy.mockRestore(); }
};
const balance = employee => getAccountSummary(employee).balance;
function fixture(projectId) {
    const employee={id:'tombstone-employee',loans:[],projectId};
    const a=at(1000,()=>createLoan(employee,{principal:1000,interestRate:0,startDate:'2026-08-01'}));
    const b=at(2000,()=>createLoan(employee,{principal:500,interestRate:0,startDate:'2026-08-02'}));
    const c=at(3000,()=>consolidateLoans(employee,{loanIds:[a.id,b.id],installmentCount:3,
        interestRate:0,startDate:'2026-08-03'}).consolidatedLoan);
    return {employee,a,b,c};
}
const split = (employee,c,time) => at(time,()=>undoConsolidation(employee,c.id,{at:time}));
const restore = (employee,c,time) => at(time,()=>restoreConsolidation(employee,c.id,{at:time}));
function legacyDelete(employee,c) {
    // Simulate data already persisted by the old implementation. The updated
    // command refuses to create this tombstone, but sync must defend old data.
    const deleted=clone(employee);
    deleted.loans=deleted.loans.filter(loan=>loan.id!==c.id);
    deleted.deletedItemIds={loans:[c.id]};
    deleted.updatedAt=9000;
    return deleted;
}
function expectConflict(a,b) {
    const saved=JSON.stringify([a,b]);
    for (const pair of [[a,b],[b,a]]) {
        expect(()=>mergeEmployees(...pair)).toThrow(expect.objectContaining({
            code:'failed-precondition',reason:'payroll-consolidation-conflict'
        }));
    }
    expect(JSON.stringify([a,b])).toBe(saved);
}

test.each([0,200])('structural root cannot be hard-deleted even with %i historical payment', amount=>{
    const {employee,c}=fixture();
    if(amount) at(3500,()=>recordPayment(employee,c.id,{amount,date:'2026-08-06'}));
    split(employee,c,4000);
    const before=JSON.stringify(employee);
    expect(()=>deleteLoan(employee,c.id)).toThrow(/consolidación deshecha/);
    expect(JSON.stringify(employee)).toBe(before);
    expect(employee.deletedItemIds).toBeUndefined();
    expect(balance(employee)).toBe(1500-amount);
});

test.each(['active','structural','restored','restored-paid'])(
    'a legacy root tombstone cannot silently remove a %s consolidation', representation=>{
        const {employee,c}=fixture();
        const initial=clone(employee);
        split(employee,c,4000);
        const obsolete=legacyDelete(employee,c);
        let current=employee;
        if(representation==='active') current=initial;
        if(representation.startsWith('restored')) {
            restore(employee,c,5000); split(employee,c,7000); restore(employee,c,8000);
            if(representation==='restored-paid') at(8100,()=>recordPayment(employee,c.id,{amount:1500,date:'2026-08-07'}));
        }
        expectConflict(current,obsolete);
        expect(balance(current)).toBe(representation==='restored-paid'?0:1500);
    }
);

test('a malformed tombstone and still-structural root in one snapshot cannot delete its own lineage',()=>{
    const {employee,c}=fixture();
    split(employee,c,4000);
    const contradictory=clone(employee);
    contradictory.deletedItemIds={loans:[c.id]};
    const sparse=legacyDelete(employee,c);
    expectConflict(contradictory,sparse);
});

test('ordinary written-off loans can still be hard-deleted and merged',()=>{
    const employee={id:'regular-employee',loans:[]};
    const loan=at(1000,()=>createLoan(employee,{principal:300,interestRate:0,startDate:'2026-08-01'}));
    at(2000,()=>writeOffLoan(employee,loan.id));
    const stale=clone(employee);
    at(3000,()=>deleteLoan(employee,loan.id));
    expect(employee.deletedItemIds.loans).toContain(loan.id);
    for(const pair of [[employee,stale],[stale,employee]]) expect(mergeEmployees(...clone(pair)).loans).toEqual([]);
});

test('worksite scope is checked before structural deletion; foreign legacy root deletion cannot bypass identity protection',()=>{
    const scopeA={enabled:true,projectId:'PRJ-A',defaultProjectId:'PRJ-A'};
    const scopeB={enabled:true,projectId:'PRJ-B',defaultProjectId:'PRJ-A'};
    setProjectsEnabled(true); replaceEntityScope(scopeA);
    try {
        const {employee,c}=fixture('PRJ-A');
        split(employee,c,4000);
        const before=JSON.stringify(employee);
        expect(()=>deleteLoan(employee,c.id,{projectScope:scopeB})).toThrow();
        expect(()=>deleteLoan(employee,c.id,{projectScope:scopeA})).toThrow(/consolidación deshecha/);
        expect(JSON.stringify(employee)).toBe(before);
        const obsolete=legacyDelete(employee,c);
        // The employee identity did not change, although an old device kept
        // the pre-transfer project code. Reject deletion in either merge order.
        obsolete.projectId='PRJ-B';
        restore(employee,c,5000);
        expectConflict(employee,obsolete);
    } finally { resetEntityScope(); setProjectsEnabled(false); }
});
