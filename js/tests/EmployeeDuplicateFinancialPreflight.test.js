import { state } from '../modules/core/AppState.js';
import * as persistence from '../modules/services/PersistenceService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { EmployeesLiveSync } from '../modules/services/EmployeesLiveSync.js';
import { mergeIncomingEmployees, resetIncomingMergeBaseline } from '../modules/services/EmployeesIncomingMerge.js';
import { mergeEmployees } from '../modules/services/EmployeeMerge.js';
import { absorbIncomingMergeMarkers, persistDuplicateResolution, resetIncomingMergeQuarantineForTests } from '../modules/features/employees/EmployeeDuplicateService.js';
import { EMPLOYEE_MERGE_REGISTRY_KEY, withoutMergedAway, mergedTargetOf, rememberEmployeeMerge } from '../modules/features/employees/EmployeeMergeRegistry.js';
import { createLoan, consolidateLoans, getBalance, getPayrollDeductionOptions } from '../modules/features/loans/LoansService.js';
import { undoConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { buildPayrollLoanSettlementBatch, applyPayrollLoanSettlementBatch, undoPayrollLoanSettlementBatch } from '../modules/features/payroll/PayrollLoanSettlement.js';

const copy = value => JSON.parse(JSON.stringify(value));
function withTime(at, fn) {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(at);
    try { return fn(); } finally { dateSpy.mockRestore(); }
}
function versions() {
    const emp = { id: 'financial', name: 'Trabajador', loans: [] };
    const a = createLoan(emp, { principal: 1000, interestRate: 10, startDate: '2026-08-02' });
    const b = createLoan(emp, { principal: 500, interestRate: 0, startDate: '2026-08-05' });
    const { consolidatedLoan: c } = consolidateLoans(emp, {
        loanIds: [a.id, b.id], installmentCount: 1, interestRate: 5, startDate: '2026-08-10'
    });
    const periodStart = '2026-08-01', periodEnd = '2026-08-23';
    const selectedCharges = getPayrollDeductionOptions(c, periodEnd).slice(0, 1);
    const amount = selectedCharges.reduce((sum, charge) => sum + charge.amount, 0);
    const rows = [{ id: 7, nombre: 'Trabajador', monto: 5000 - amount, _brutoOriginal: 5000, _bonuses: 0, _deductions: 0,
        _loans: amount, _employeeId: emp.id, _employeeName: emp.name, _number: '7', _invalidLoanNet: false,
        _loanDetails: [{ loanId: c.id, concept: c.concept, balance: getBalance(c), selectedAmount: amount, selectedCharges }] }];
    const batch = buildPayrollLoanSettlementBatch({ employees: [emp], rows, periodStart, periodEnd, createdAt: 100000 });
    batch.closureId = 'closure-1';
    applyPayrollLoanSettlementBatch([emp], batch, { now: 100100 });
    const split = copy(emp), cancelled = copy(emp);
    withTime(200000, () => undoConsolidation(split, c.id, { at: 200000 }));
    withTime(300000, () => undoPayrollLoanSettlementBatch([cancelled], batch.id, { now: 300000 }));
    return { split, cancelled };
}
const employee = id => ({ id, number: id, name: id, loans: [], updatedAt: 1 });
const marker = (id, target) => ({ id, mergedIntoId: target, deletedAt: 10, updatedAt: 10 });
const localOnlyLoan = employee => createLoan(employee, { principal: 123, interestRate: 0, startDate: '2026-08-01' });

describe('Live employee merge: duplicate-marker financial preflight', () => {
    let oldState, durable, persistSpy, queueSpy, cb, notify;
    beforeEach(() => {
        oldState = { employees: state.employees, attendance: state.attendance };
        state.attendance = {};
        localStorage.removeItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        EmployeesLiveSync.stop();
        resetIncomingMergeBaseline();
        resetIncomingMergeQuarantineForTests();
        persistSpy = jest.spyOn(persistence, 'saveApplicationData').mockImplementation(async () => { durable = copy(state.employees); return {localOk:true}; });
        queueSpy = jest.spyOn(MainSyncStore, 'enqueueDelete').mockResolvedValue(undefined);
        notify = jest.fn();
        EmployeesLiveSync.start({
            subscribe: fn => { cb = fn; return () => {}; },
            onConflict: notify,
            onApply: emps => {
                // Same order as the actual listener in app.js.
                const { incoming, absorbed } = absorbIncomingMergeMarkers(emps || []);
                const merged = mergeIncomingEmployees(state.employees, incoming);
                if (absorbed > 0) persistDuplicateResolution().catch(() => {});
                state.employees = merged;
            }
        });
    });
    afterEach(() => {
        EmployeesLiveSync.stop();
        resetIncomingMergeBaseline();
        resetIncomingMergeQuarantineForTests();
        state.employees = oldState.employees; state.attendance = oldState.attendance;
        localStorage.removeItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        jest.restoreAllMocks();
    });

    test.each(['another employee', 'absorbed master'])('a conflict in %s leaves all local state, registry, baseline and pending writes intact', async where => {
        const { split, cancelled } = withTime(100000, versions);
        const master = employee(where === 'absorbed master' ? split.id : 'master');
        const duplicate = where === 'absorbed master' ? { ...split, id: 'dup', number: 'dup' } : employee('dup');
        const loan = localOnlyLoan(duplicate);
        const other = where === 'another employee' ? [split] : [];
        const known = employee('known');
        state.employees = [master, duplicate, ...other, known];
        state.attendance = { 'dup-2026-08-01': { employeeId: duplicate.id, date: '2026-08-01', present: true, hoursWorked: 8 } };
        // Seed a real baseline before the failing delivery.
        mergeIncomingEmployees([], [known]);
        const fresh = employee('fresh');
        const incoming = [
            where === 'absorbed master' ? cancelled : { ...master, updatedAt: 10 },
            marker('dup', master.id), ...(where === 'another employee' ? [cancelled] : []), fresh
        ];
        if (where === 'absorbed master') expect(() => mergeEmployees(cancelled, master)).not.toThrow();
        durable = copy(state.employees);
        const before = copy({ employees: state.employees, attendance: state.attendance });
        cb(incoming); cb(incoming);
        await Promise.resolve();
        // Absorption and registry write must not happen even if its master was
        // conflict-free before the projected duplicate was incorporated.
        expect(notify).toHaveBeenCalledTimes(1);
        expect(copy({ employees: state.employees, attendance: state.attendance })).toEqual(before);
        expect(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY)).toBeNull();
        expect(persistSpy).not.toHaveBeenCalled();
        expect(queueSpy).not.toHaveBeenCalled();
        expect(withoutMergedAway(durable).some(e => e.loans?.some(l => l.id === loan.id))).toBe(true);
        // A failed delivery must neither forget known records nor accept the
        // new record into its deletion baseline.
        expect(mergeIncomingEmployees([known, fresh], []).map(e => e.id)).toEqual(['fresh']);
    });

    test('a conflict-free incoming marker still saves duplicate-only loans and attendance', async () => {
        const master = employee('master'), duplicate = employee('dup');
        const loan = localOnlyLoan(duplicate);
        state.employees = [master, duplicate]; durable = copy(state.employees);
        state.attendance = { 'dup-2026-08-01': { employeeId: 'dup', date: '2026-08-01', present: true, hoursWorked: 8 } };
        cb([{ ...master, updatedAt: 10 }, marker('dup', 'master')]);
        await Promise.resolve();
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e => e.id)).toEqual(['master']);
        expect(state.employees[0].loans.some(l => l.id === loan.id)).toBe(true);
        expect(state.attendance['master-2026-08-01']).toMatchObject({ employeeId: 'master', hoursWorked: 8 });
        expect(mergedTargetOf('dup')).toBe('master');
        expect(persistSpy).toHaveBeenCalled();
        expect(withoutMergedAway(durable).some(e => e.loans?.some(l => l.id === loan.id))).toBe(true);
    });

    test('two successive markers use the projected master and preserve every loan at the terminal target', async () => {
        const a = employee('a'), b = employee('b'), c = employee('c');
        const own = [localOnlyLoan(a).id, localOnlyLoan(b).id, localOnlyLoan(c).id];
        state.employees = [a, b, c]; durable = copy(state.employees);
        cb([{ ...c, loans: [], updatedAt: 10 }, marker('a','b'), marker('b','c')]);
        await Promise.resolve();
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e => e.id)).toEqual(['c']);
        expect(state.employees[0].loans.map(l => l.id).sort()).toEqual(own.sort());
        expect(mergedTargetOf('a')).toBe('c');
        expect(mergedTargetOf('b')).toBe('c');
        expect(persistSpy).toHaveBeenCalled();
    });

    test('a conflict that appears only at the terminal master of two incoming markers is caught before either absorption', () => {
        const { split, cancelled } = withTime(100000, versions);
        const a = { ...split, id: 'a' }, b = employee('b'), c = employee(split.id);
        const loan = localOnlyLoan(a);
        state.employees = [a,b,c]; durable = copy(state.employees);
        const before = copy(state.employees);
        expect(() => mergeEmployees(cancelled, c)).not.toThrow();
        // Neither the original master nor the untouched intermediate master
        // carries the conflicting split. Project both absorptions in order.
        cb([cancelled, marker('a','b'), marker('b',c.id)]);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(copy(state.employees)).toEqual(before);
        expect(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY)).toBeNull();
        expect(queueSpy).not.toHaveBeenCalled();
        expect(persistSpy).not.toHaveBeenCalled();
        expect(withoutMergedAway(durable).some(e => e.loans?.some(l => l.id === loan.id))).toBe(true);
    });

    test('a prior remembered chain is used before absorbing a new marker', async () => {
        const a = employee('a'), c = employee('c');
        const loan = localOnlyLoan(a);
        rememberEmployeeMerge('b','c',1);
        state.employees = [a,c]; durable = copy(state.employees);
        cb([{ ...c, updatedAt: 10 }, marker('a','b')]);
        await Promise.resolve();
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e => e.id)).toEqual(['c']);
        expect(state.employees[0].loans.some(l => l.id === loan.id)).toBe(true);
        expect(mergedTargetOf('a')).toBe('c');
    });

    test('quota rejection must not transfer a duplicate to a target different from its durable registry', () => {
        const prior = employee('prior'), master = employee('master'), duplicate = employee('dup');
        const loan = localOnlyLoan(duplicate);
        rememberEmployeeMerge('dup','prior',1);
        state.employees = [prior, master, duplicate]; durable = copy(state.employees);
        const before = copy(state.employees), originalSet = Storage.prototype.setItem;
        jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function(key, value) {
            if (key === EMPLOYEE_MERGE_REGISTRY_KEY) throw new DOMException('Quota denied', 'QuotaExceededError');
            return originalSet.call(this, key, value);
        });
        cb([{ ...prior, updatedAt: 10 }, { ...master, updatedAt: 10 }, marker('dup','master')]);
        console.log('REGISTRY_QUOTA_PROBE', JSON.stringify({
            registry: mergedTargetOf('dup'), loanOwners: state.employees.filter(e=>e.loans.some(l=>l.id===loan.id)).map(e=>e.id),
            saved: persistSpy.mock.calls.length, conflicts: notify.mock.calls.length
        }));
        expect(state.employees).toEqual(before);
        expect(mergedTargetOf('dup')).toBe('prior');
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ reason: 'employee-merge-registry-conflict' }));
        expect(persistSpy).not.toHaveBeenCalled();
        expect(queueSpy).not.toHaveBeenCalled();
    });

    test('a change to the registry after capture must not use a stale projected target', () => {
        const a=employee('a'), b=employee('b'), c=employee('c');
        const loan = localOnlyLoan(a);
        state.employees = [a,b,c]; durable = copy(state.employees);
        const before=copy(state.employees), originalGet=Storage.prototype.getItem, originalSet=Storage.prototype.setItem;
        let fetched=false;
        jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key) {
            const value=originalGet.call(this,key);
            if (key===EMPLOYEE_MERGE_REGISTRY_KEY && !fetched) {
                fetched=true;
                // Another tab records B→C after this tab's first registry read.
                originalSet.call(this,key,JSON.stringify({b:{into:'c',at:2}}));
            }
            return value;
        });
        cb([{ ...b, updatedAt:10 }, { ...c, updatedAt:10 }, marker('a','b')]);
        console.log('REGISTRY_RACE_PROBE', JSON.stringify({
            registry:mergedTargetOf('a'), loanOwners:state.employees.filter(e=>e.loans.some(l=>l.id===loan.id)).map(e=>e.id),
            saved:persistSpy.mock.calls.length, conflicts:notify.mock.calls.length
        }));
        expect(state.employees).toEqual(before);
        expect(mergedTargetOf('a')).toBeNull();
        expect(mergedTargetOf('b')).toBe('c');
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ reason: 'employee-merge-registry-conflict' }));
        expect(persistSpy).not.toHaveBeenCalled();
        expect(queueSpy).not.toHaveBeenCalled();
    });

    test('denied registry reads block markers but not an ordinary employee-only incoming update', () => {
        const master = employee('master'), duplicate = employee('dup');
        state.employees = [master,duplicate];
        const before=copy(state.employees), originalGet=Storage.prototype.getItem;
        jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key) {
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY) throw new DOMException('Storage denied','SecurityError');
            return originalGet.call(this,key);
        });
        cb([{ ...master, updatedAt: 10 }, marker('dup','master')]);
        expect(state.employees).toEqual(before);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ reason: 'employee-merge-registry-conflict' }));
        expect(persistSpy).not.toHaveBeenCalled();
        expect(queueSpy).not.toHaveBeenCalled();
        cb([{ ...master, name:'actualizado', updatedAt:20 }, duplicate]);
        expect(state.employees.find(e=>e.id==='master').name).toBe('actualizado');
        expect(notify).toHaveBeenCalledTimes(1);
    });

    test('an unexpected state merge failure must not hide any later unprocessed duplicate', () => {
        const a=employee('a'), b=employee('b'), c=employee('c');
        const loan=localOnlyLoan(b);
        state.employees=[a,b,c]; durable=copy(state.employees);
        // This malformed attendance is rejected by the legacy state merger.
        // A later marker must not be durably committed when its action never ran.
        state.attendance={'a-2026-08-01':null};
        cb([{ ...c, updatedAt:10 },marker('a','c'),marker('b','c')]);
        expect(state.employees.some(e=>e.id==='b')).toBe(true);
        expect(withoutMergedAway(durable).some(e=>e.loans?.some(l=>l.id===loan.id))).toBe(true);
        expect(mergedTargetOf('b')).toBeNull();
    });

    test('a reserved object-property employee ID is recorded as a real marker', async () => {
        const duplicate=employee('__proto__'),master=employee('master');
        const loan=localOnlyLoan(duplicate);
        state.employees=[duplicate,master]; durable=copy(state.employees);
        cb([{ ...master, updatedAt:10 },marker('__proto__','master')]);
        await Promise.resolve();
        expect(state.employees.map(e=>e.id)).toEqual(['master']);
        expect(state.employees[0].loans.some(l=>l.id===loan.id)).toBe(true);
        expect(mergedTargetOf('__proto__')).toBe('master');
        expect(JSON.parse(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY))['__proto__'].into).toBe('master');
    });

    test('a stale alive record must not enqueue a tombstone while an unrelated financial conflict blocks the delivery', () => {
        const { split, cancelled } = withTime(100000, versions);
        rememberEmployeeMerge('stale','master',1);
        state.employees = [employee('master'), split];
        const before = localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        cb([employee('stale'), cancelled]);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(queueSpy).not.toHaveBeenCalled();
        expect(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY)).toBe(before);
    });
});
