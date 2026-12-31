import { state } from '../modules/core/AppState.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import * as persistence from '../modules/services/PersistenceService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { EmployeesLiveSync } from '../modules/services/EmployeesLiveSync.js';
import { mergeIncomingEmployees, resetIncomingMergeBaseline } from '../modules/services/EmployeesIncomingMerge.js';
import { absorbIncomingMergeMarkers, persistDuplicateResolution, purgeMergedEmployeesFromLocalStore, resetIncomingMergeQuarantineForTests } from '../modules/features/employees/EmployeeDuplicateService.js';
import { EMPLOYEE_MERGE_REGISTRY_KEY, mergedTargetOf, rememberEmployeeMerge, withoutMergedAway } from '../modules/features/employees/EmployeeMergeRegistry.js';
import { createLoan } from '../modules/features/loans/LoansService.js';

const copy = value => JSON.parse(JSON.stringify(value));
const employee = id => ({ id, number: id, name: id, loans: [], updatedAt: 1 });
const marker = (id,target) => ({ id, mergedIntoId: target, updatedAt: Date.now()+100000, deletedAt: Date.now()+100000 });
const loanFor = employee => createLoan(employee, { principal: 123, interestRate: 0, startDate: '2026-08-01' });

describe('Incoming employee markers: ledger-preserving graph validation', () => {
    let oldState, durable, persistSpy, queueSpy, cb, notify;
    beforeEach(() => {
        oldState = { employees: state.employees, attendance: state.attendance };
        state.attendance = {};
        localStorage.removeItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        EmployeesLiveSync.stop(); resetIncomingMergeBaseline(); resetIncomingMergeQuarantineForTests();
        persistSpy = jest.spyOn(persistence,'saveApplicationData').mockImplementation(async()=>{durable=copy(state.employees);return {localOk:true};});
        queueSpy = jest.spyOn(MainSyncStore,'enqueueDelete').mockResolvedValue(undefined);
        notify=jest.fn();
        EmployeesLiveSync.start({
            subscribe:fn=>{cb=fn;return ()=>{};},onConflict:notify,
            onApply:emps=>{
                const { incoming, absorbed }=absorbIncomingMergeMarkers(emps||[]);
                const merged=mergeIncomingEmployees(state.employees,incoming);
                if(absorbed>0) persistDuplicateResolution().catch(()=>{});
                state.employees=merged;
            }
        });
    });
    afterEach(()=>{
        EmployeesLiveSync.stop(); resetIncomingMergeBaseline(); resetIncomingMergeQuarantineForTests();
        state.employees=oldState.employees; state.attendance=oldState.attendance;
        localStorage.removeItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        jest.restoreAllMocks();
    });
    function blocked(employees,incoming,loan) {
        const known=employee('known');
        state.employees=[...employees,known]; durable=copy(state.employees);
        mergeIncomingEmployees([], [known]);
        const before=copy({employees:state.employees,attendance:state.attendance});
        const registry=localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        const fresh=employee('fresh');
        cb([...incoming,fresh]);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ reason:'employee-merge-registry-conflict' }));
        expect(copy({employees:state.employees,attendance:state.attendance})).toEqual(before);
        expect(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY)).toBe(registry);
        expect(queueSpy).not.toHaveBeenCalled(); expect(persistSpy).not.toHaveBeenCalled();
        if(loan) expect(withoutMergedAway(durable).some(e=>e.loans?.some(l=>l.id===loan.id))).toBe(true);
        expect(mergeIncomingEmployees([known,fresh],[]).map(e=>e.id)).toEqual(['fresh']);
    }

    test('conflicting targets for a single source are rejected before any absorption',()=>{
        const a=employee('a'), b=employee('b'), c=employee('c'), loan=loanFor(a);
        blocked([a,b,c],[marker('a','b'),marker('a','c'),{...b,updatedAt:10},{...c,updatedAt:10}],loan);
    });
    test('a cycle in two incoming markers cannot hide either employee',()=>{
        const a=employee('a'),b=employee('b'),loan=loanFor(a);
        blocked([a,b],[marker('a','b'),marker('b','a')],loan);
    });
    test('a marker that closes a cycle through existing registry is rejected',()=>{
        const a=employee('a'),b=employee('b'),loan=loanFor(a);
        rememberEmployeeMerge('b','a',1);
        blocked([a,b],[marker('a','b')],loan);
    });
    test.each(['absent','remote only'])('live duplicate with %s master is preserved',kind=>{
        const a=employee('a'),loan=loanFor(a);
        const incoming=[marker('a','master')];
        if(kind==='remote only') incoming.push({...employee('master'),updatedAt:10});
        blocked([a],incoming,loan);
    });
    test('a master that is itself deleted by the incoming snapshot is not a materialized terminal',()=>{
        const a=employee('a'),master=employee('master'),loan=loanFor(a);
        blocked([a,master],[marker('a','master'),{id:'master',deletedAt:Date.now()+100000,updatedAt:Date.now()+100000}],loan);
    });
    test('a known stale alive record cannot be suppressed/requeued if its local live duplicate has no terminal master',()=>{
        const a=employee('a');loanFor(a);
        rememberEmployeeMerge('a','missing',1);
        // No history marker in this delivery, just an alive cloud copy.
        // The durable pre-existing registry already hides a after reload; this
        // assertion tests that this delivery does not compound the loss.
        blocked([a],[{...a,updatedAt:10}]);
    });
    test('a stale alive record with a materialized master must still not hide an unabsorbed local copy',()=>{
        const a=employee('a'),master=employee('master');
        loanFor(a); rememberEmployeeMerge('a','master',1);
        blocked([a,master],[{...a,updatedAt:10},{...master,updatedAt:10}]);
    });
    test('a marker that changes the final target of an existing local duplicate chain cannot leave that target absent',()=>{
        const a=employee('a');loanFor(a);rememberEmployeeMerge('a','b',1);
        blocked([a],[marker('b','missing')]);
    });
    test('duplicate local IDs used by an absorption are rejected, not silently filtered',()=>{
        const a=employee('a'), a2=employee('a'), master=employee('master');
        const loan=loanFor(a2);
        blocked([a,a2,master],[marker('a','master'),{...master,updatedAt:10}],loan);
    });
    test('an ordinary historical marker with no local source/target remains valid',()=>{
        const other=employee('other');
        state.employees=[other]; durable=copy(state.employees);
        cb([marker('old','missing'),{...other,name:'actualizado',updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e=>[e.id,e.name])).toEqual([['other','actualizado']]);
        expect(mergedTargetOf('old')).toBe('missing');
        expect(persistSpy).not.toHaveBeenCalled();
    });
    test('an unrelated old registry cycle does not block an ordinary snapshot without markers or stale copies',()=>{
        rememberEmployeeMerge('a','b',1); rememberEmployeeMerge('b','a',2);
        const other=employee('other');state.employees=[other];
        cb([{...other,name:'actualizado',updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees[0].name).toBe('actualizado');
    });
    test('a legitimate chain can merge into its local terminal even if the intermediate is absent',()=>{
        const a=employee('a'),c=employee('c'),loan=loanFor(a);
        state.employees=[a,c];durable=copy(state.employees);
        cb([marker('a','b'),marker('b','c'),{...c,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e=>e.id)).toEqual(['c']);
        expect(state.employees[0].loans.some(l=>l.id===loan.id)).toBe(true);
        expect(mergedTargetOf('a')).toBe('c');
        expect(persistSpy).toHaveBeenCalled();
    });
    test('a valid chain longer than ten links resolves the actual terminal',()=>{
        for(let i=0;i<12;i++) rememberEmployeeMerge('link'+i,'link'+(i+1),i+1);
        const a=employee('a'),terminal=employee('link12'),loan=loanFor(a);
        state.employees=[a,terminal];durable=copy(state.employees);
        cb([marker('a','link0'),{...terminal,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e=>e.id)).toEqual(['link12']);
        expect(state.employees[0].loans.some(l=>l.id===loan.id)).toBe(true);
        expect(mergedTargetOf('a')).toBe('link12');
    });
    test('a historical tombstoned local source must not revive its loan into a live master',()=>{
        const duplicate=employee('dup'),master=employee('master'),loan=loanFor(duplicate);
        duplicate.deletedAt=10;
        state.employees=[duplicate,master]; durable=copy(state.employees);
        cb([marker('dup','master'),{...master,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e=>e.id)).toEqual(['master']);
        expect(state.employees[0].loans.some(l=>l.id===loan.id)).toBe(false);
        expect(persistSpy).not.toHaveBeenCalled();
    });
    test('a live source reaches the live terminal without reviving a tombstoned intermediate loan',()=>{
        const a=employee('a'),b=employee('b'),c=employee('c');
        const live=loanFor(a),historical=loanFor(b);
        b.deletedAt=10;
        state.employees=[a,b,c];durable=copy(state.employees);
        cb([marker('a','b'),marker('b','c'),{...c,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e=>e.id)).toEqual(['c']);
        expect(state.employees[0].loans.map(l=>l.id)).toEqual([live.id]);
        expect(state.employees[0].loans.some(l=>l.id===historical.id)).toBe(false);
    });
    test('registry writes only expose the already-begun marker prefix, never future copies',()=>{
        const a=employee('prefix-a'),b=employee('prefix-b'),c=employee('prefix-c');
        loanFor(a); loanFor(b); state.employees=[a,b,c];durable=copy(state.employees);
        const writes=[], originalSet=Storage.prototype.setItem;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY)writes.push({
                keys:Object.keys(JSON.parse(value)).sort(),
                localIds:state.employees.map(e=>e.id)
            });
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,c.id),marker(b.id,c.id),{...c,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(writes).toEqual([
            {keys:[a.id],localIds:[a.id,b.id,c.id]},
            {keys:[a.id,b.id],localIds:[b.id,c.id]}
        ]);
    });
    test('failure writing the second marker unwinds the begun registry prefix without hiding later sources or purging',async()=>{
        const a=employee('quota-a'),b=employee('quota-b'),c=employee('quota-c');
        const loan=loanFor(b);loanFor(a);state.employees=[a,b,c];durable=copy(state.employees);
        const originalSet=Storage.prototype.setItem;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY && Object.prototype.hasOwnProperty.call(JSON.parse(value),b.id)){
                throw new DOMException('Quota denied on second marker','QuotaExceededError');
            }
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,c.id),marker(b.id,c.id),{...c,updatedAt:10}]);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({reason:'employee-merge-registry-conflict',message:expect.stringContaining('memoria')}));
        expect(state.employees.map(e=>e.id)).toEqual([b.id,c.id]);
        expect(mergedTargetOf(a.id)).toBeNull();expect(mergedTargetOf(b.id)).toBeNull();
        expect(withoutMergedAway(durable).some(e=>e.loans?.some(l=>l.id===loan.id))).toBe(true);
        expect(persistSpy).not.toHaveBeenCalled();expect(queueSpy).not.toHaveBeenCalled();
        indexedDBService.delete.mockClear();
        await purgeMergedEmployeesFromLocalStore();
        expect(indexedDBService.delete).not.toHaveBeenCalledWith('employees',a.id);
    });
    test('change by another tab between marker writes is not overwritten by a rollback or future marker',async()=>{
        const a=employee('race-a'),b=employee('race-b'),c=employee('race-c');
        const loan=loanFor(b);loanFor(a);state.employees=[a,b,c];durable=copy(state.employees);
        const originalSet=Storage.prototype.setItem,originalGet=Storage.prototype.getItem;
        let firstWritten=false,changed=false;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY && Object.prototype.hasOwnProperty.call(JSON.parse(value),a.id))firstWritten=true;
            return originalSet.call(this,key,value);
        });
        jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key){
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY && firstWritten && !changed){
                changed=true;
                const external={...JSON.parse(originalGet.call(this,key)),external:{into:'other',at:100}};
                originalSet.call(this,key,JSON.stringify(external));
            }
            return originalGet.call(this,key);
        });
        cb([marker(a.id,c.id),marker(b.id,c.id),{...c,updatedAt:10}]);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({reason:'employee-merge-registry-conflict',message:expect.stringContaining('memoria')}));
        expect(state.employees.map(e=>e.id)).toEqual([b.id,c.id]);
        expect(mergedTargetOf(a.id)).toBe(c.id);
        expect(mergedTargetOf('external')).toBe('other');
        expect(mergedTargetOf(b.id)).toBeNull();
        expect(withoutMergedAway(durable).some(e=>e.loans?.some(l=>l.id===loan.id))).toBe(true);
        expect(persistSpy).not.toHaveBeenCalled();expect(queueSpy).not.toHaveBeenCalled();
        indexedDBService.delete.mockClear();await purgeMergedEmployeesFromLocalStore();
        expect(indexedDBService.delete).not.toHaveBeenCalledWith('employees',a.id);
    });
    test.each(['identical','changed'])('retry after partial RAM absorption with %s snapshot does not hide durable-only loan',async mode=>{
        const a=employee('retry-a-'+mode),b=employee('retry-b-'+mode),master=employee('retry-master-'+mode);
        const loan=loanFor(a);
        state.employees=[a,master];durable=copy(state.employees);
        const originalSet=Storage.prototype.setItem;
        let quota=true;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(quota && key===EMPLOYEE_MERGE_REGISTRY_KEY && Object.prototype.hasOwnProperty.call(JSON.parse(value),b.id)){
                throw new DOMException('Quota denied on historical marker','QuotaExceededError');
            }
            return originalSet.call(this,key,value);
        });
        const first=[marker(a.id,master.id),marker(b.id,master.id),{...master,loans:[],updatedAt:10}];
        cb(first);await Promise.resolve();
        expect(state.employees.map(e=>e.id)).toEqual([master.id]);
        expect(mergedTargetOf(a.id)).toBeNull();
        quota=false;
        cb(mode==='identical'?first:[first[0],first[2]]);await Promise.resolve();
        expect(mergedTargetOf(a.id)).toBeNull();
        expect(withoutMergedAway(durable).some(e=>e.loans?.some(l=>l.id===loan.id))).toBe(true);
        expect(persistSpy).not.toHaveBeenCalled();
        expect(queueSpy).not.toHaveBeenCalled();
        expect(notify.mock.calls.some(([error])=>error.message.includes('fusión parcial anterior'))).toBe(true);
    });
    test('partial RAM quarantine also rejects a related chain but not an unrelated ordinary update',()=>{
        const a=employee('chain-pending-a'),b=employee('chain-pending-b'),master=employee('chain-pending-master'),other=employee('unrelated');
        loanFor(a);state.employees=[a,master,other];durable=copy(state.employees);
        const originalSet=Storage.prototype.setItem;
        let quota=true;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(quota&&key===EMPLOYEE_MERGE_REGISTRY_KEY&&Object.prototype.hasOwnProperty.call(JSON.parse(value),b.id))throw new DOMException('Quota','QuotaExceededError');
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,master.id),marker(b.id,master.id),other,master]);
        quota=false;
        cb([marker('related',master.id),other,master]);
        expect(mergedTargetOf('related')).toBeNull();
        expect(notify.mock.calls.some(([error])=>error.message.includes('fusión parcial anterior'))).toBe(true);
        cb([{...other,name:'actualizado',updatedAt:10}]);
        expect(state.employees.find(e=>e.id===other.id).name).toBe('actualizado');
        expect(persistSpy).not.toHaveBeenCalled();
    });
    test('the completed plan exposes only its absorbed IDs with validated final targets for durable verification',()=>{
        const a=employee('verify-a'),b=employee('verify-b'),c=employee('verify-c');
        loanFor(a);loanFor(b);state.employees=[a,b,c];
        const result=absorbIncomingMergeMarkers([marker(a.id,b.id),marker(b.id,c.id),marker('historical','absent'),{...c,updatedAt:10}]);
        expect(result.absorbedIds).toEqual([a.id,b.id]);
        expect(result.targets).toEqual([{id:a.id,target:c.id},{id:b.id,target:c.id}]);
        expect(result.absorbed).toBe(2);
        expect(state.employees.map(e=>e.id)).toEqual([c.id]);
    });
    test('a completed RAM prefix can be quarantined after the caller detects failed durable persistence',async()=>{
        const a=employee('save-failed-a'),master=employee('save-failed-master');
        const loan=loanFor(a);state.employees=[a,master];durable=copy(state.employees);
        const result=absorbIncomingMergeMarkers([marker(a.id,master.id),{...master,updatedAt:10}]);
        expect(result.absorbed).toBe(1);
        expect(mergedTargetOf(a.id)).toBe(master.id);
        expect(result.onPersistenceFailure()).toBe(true);
        expect(result.onPersistenceFailure()).toBe(true);
        expect(mergedTargetOf(a.id)).toBeNull();
        expect(withoutMergedAway(durable).some(e=>e.loans?.some(l=>l.id===loan.id))).toBe(true);
        indexedDBService.delete.mockClear();await purgeMergedEmployeesFromLocalStore();
        expect(indexedDBService.delete).not.toHaveBeenCalledWith('employees',a.id);
        expect(()=>absorbIncomingMergeMarkers([marker(a.id,master.id)])).toThrow(/fusión parcial anterior/);
    });
    test('an interrupted prefix blocks any new marker or stale-copy reenqueue until a fresh load',()=>{
        const a=employee('limited-a'),b=employee('limited-b'),master=employee('limited-master'),other=employee('other-master');
        loanFor(a);state.employees=[a,master,other];durable=copy(state.employees);
        rememberEmployeeMerge('other-stale',other.id,1);
        const originalSet=Storage.prototype.setItem;
        let quota=true;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(quota&&key===EMPLOYEE_MERGE_REGISTRY_KEY&&Object.prototype.hasOwnProperty.call(JSON.parse(value),b.id))throw new DOMException('Quota','QuotaExceededError');
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,master.id),marker(b.id,master.id),master,other]);
        quota=false;
        cb([marker('entirely-unrelated',other.id),other]);
        expect(mergedTargetOf('entirely-unrelated')).toBeNull();
        cb([employee('other-stale'),other]);
        expect(queueSpy).not.toHaveBeenCalled();
        cb([{...other,name:'actualizado',updatedAt:20}]);
        expect(state.employees.find(e=>e.id===other.id).name).toBe('actualizado');
        expect(persistSpy).not.toHaveBeenCalled();
    });
    test('an ordinary alive copy of the interrupted source cannot revive debt after partial absorption',()=>{
        const a=employee('alive-pending-a'),b=employee('alive-pending-b'),master=employee('alive-pending-master');
        const loan=loanFor(a);state.employees=[a,master];durable=copy(state.employees);
        const remoteA=copy(a),remoteMaster=copy(master),originalSet=Storage.prototype.setItem;
        let quota=true;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(quota&&key===EMPLOYEE_MERGE_REGISTRY_KEY&&Object.prototype.hasOwnProperty.call(JSON.parse(value),b.id))throw new DOMException('Quota','QuotaExceededError');
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,master.id),marker(b.id,master.id),remoteMaster]);
        quota=false;cb([remoteA,remoteMaster]);
        expect(state.employees.map(e=>e.id)).toEqual([master.id]);
        expect(state.employees.filter(e=>e.loans.some(l=>l.id===loan.id))).toHaveLength(1);
        expect(mergedTargetOf(a.id)).toBeNull();
        expect(notify.mock.calls.some(([error])=>error.message.includes('fusión parcial anterior'))).toBe(true);
        expect(persistSpy).not.toHaveBeenCalled();
    });
    test('third-marker failure restores the original raw registry in a single guarded rollback',()=>{
        const a=employee('third-a'),b=employee('third-b'),c=employee('third-c'),master=employee('third-master');
        loanFor(a);loanFor(b);loanFor(c);state.employees=[a,b,c,master];durable=copy(state.employees);
        rememberEmployeeMerge('old','elsewhere',1);
        const previous=localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY);
        const originalSet=Storage.prototype.setItem,writes=[];
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY){
                const keys=Object.keys(JSON.parse(value)).sort();
                writes.push(keys);
                if(keys.includes(c.id))throw new DOMException('Quota denied on third marker','QuotaExceededError');
            }
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,master.id),marker(b.id,master.id),marker(c.id,master.id),{...master,updatedAt:10}]);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({reason:'employee-merge-registry-conflict',message:expect.stringContaining('memoria')}));
        expect(writes).toEqual([
            ['old',a.id],['old',a.id,b.id],['old',a.id,b.id,c.id],['old']
        ]);
        expect(localStorage.getItem(EMPLOYEE_MERGE_REGISTRY_KEY)).toBe(previous);
        expect(state.employees.map(e=>e.id)).toEqual([c.id,master.id]);
        expect(persistSpy).not.toHaveBeenCalled();expect(queueSpy).not.toHaveBeenCalled();
    });
    test('stale-copy reenqueue without new markers still checks registry freshness',()=>{
        const master=employee('master'),stale=employee('stale');
        rememberEmployeeMerge(stale.id,master.id,1);
        state.employees=[master];durable=copy(state.employees);
        const before=copy(state.employees), originalGet=Storage.prototype.getItem,originalSet=Storage.prototype.setItem;
        let captured=false;
        jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key){
            const value=originalGet.call(this,key);
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY && !captured){
                captured=true;
                originalSet.call(this,key,JSON.stringify({stale:{into:'other',at:2}}));
            }
            return value;
        });
        cb([stale,{...master,updatedAt:10}]);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({reason:'employee-merge-registry-conflict'}));
        expect(state.employees).toEqual(before);
        expect(mergedTargetOf(stale.id)).toBe('other');
        expect(queueSpy).not.toHaveBeenCalled();expect(persistSpy).not.toHaveBeenCalled();
    });
    test('redirected live source records its actual materialized terminal in the first prefix',()=>{
        const a=employee('redirect-a'),c=employee('redirect-c');loanFor(a);
        state.employees=[a,c];durable=copy(state.employees);
        const writes=[],originalSet=Storage.prototype.setItem;
        jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===EMPLOYEE_MERGE_REGISTRY_KEY)writes.push(JSON.parse(value));
            return originalSet.call(this,key,value);
        });
        cb([marker(a.id,'redirect-b'),marker('redirect-b',c.id),{...c,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(writes[0][a.id].into).toBe(c.id);
        expect(writes[0]).not.toHaveProperty('redirect-b');
        expect(mergedTargetOf(a.id)).toBe(c.id);
    });
    test('a rewritten intermediate must not send a source to its obsolete registry terminal',()=>{
        const a=employee('a'),c=employee('c'),d=employee('d'),loan=loanFor(a);
        rememberEmployeeMerge('b','c',1);
        state.employees=[a,c,d];durable=copy(state.employees);
        // B used to target C, but both explicit markers now establish A→B→D.
        cb([marker('a','b'),marker('b','d'),{...c,updatedAt:10},{...d,updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(mergedTargetOf('a')).toBe('d');
        expect(state.employees.filter(e=>e.loans.some(l=>l.id===loan.id)).map(e=>e.id)).toEqual(['d']);
    });
    test('valid ordered chain keeps pre-existing equal-timestamp loan precedence',()=>{
        const a=employee('a'),b=employee('b'),c=employee('c');
        for(const [emp,principal] of [[a,111],[b,222],[c,333]])emp.loans=[{id:'shared',principal,updatedAt:10,payments:[]}];
        state.employees=[a,b,c];durable=copy(state.employees);
        cb([marker('a','b'),marker('b','c'),{...c,loans:[],updatedAt:10}]);
        expect(notify).not.toHaveBeenCalled();
        expect(state.employees.map(e=>e.id)).toEqual(['c']);
        expect(state.employees[0].loans).toEqual([{id:'shared',principal:111,updatedAt:10,payments:[]}]);
        expect(mergedTargetOf('a')).toBe('c');
    });
});
