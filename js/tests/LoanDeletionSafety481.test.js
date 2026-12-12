import {mergeEmployees} from '../modules/services/EmployeeMerge.js';
import {Employee} from '../modules/features/employees/Employee.js';
import {recordNestedTombstone,mergeTombstoneMaps} from '../modules/services/NestedTombstones.js';
import {createLoan,recordPayment,writeOffLoan,deleteLoan,reopenLoan,voidPayment,getPayrollDeductionOptions} from '../modules/features/loans/LoansService.js';
import {resolveDuplicateByDeleting} from '../modules/features/loans/LoanDuplicateResolver.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
import {resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
const clone=x=>JSON.parse(JSON.stringify(x));
const scope={projectScope:{enabled:false}};
const emp=()=>({id:'e1',number:'1',name:'Fixture',loans:[],updatedAt:100});
const create=e=>createLoan(e,{principal:1000,interestRate:0,startDate:'2026-08-01'},scope);
beforeEach(()=>{setProjectsEnabled(false);resetEntityScope();});
test.each([false,true])('tombstone plus payment in either order preserves evidence and prevents collection or mutation, reverse=%s',reverse=>{
    const e=emp(),l=create(e),a=clone(e),b=clone(e);
    writeOffLoan(a,l.id,null,scope);deleteLoan(a,l.id,scope);
    recordPayment(b,l.id,{id:'payment',amount:250,date:'2026-08-15'},scope);const independent=create(b);
    const out=reverse?mergeEmployees(b,a):mergeEmployees(a,b);
    const disputed=out.loans.find(x=>x.id===l.id);
    expect(disputed).toMatchObject({status:'written-off',deletionConflict:{kind:'delete-vs-financial-history'},payments:[{id:'payment',amount:250}]});
    expect(out.deletedItemIds.loans).toContain(l.id);
    expect(getPayrollDeductionOptions(disputed)).toEqual([]);
    expect(out.loans.find(x=>x.id===independent.id).status).toBe('active');
    const before=clone(out);
    expect(()=>reopenLoan(out,l.id,scope)).toThrow();
    expect(()=>voidPayment(out,l.id,'payment',null,scope)).toThrow();
    expect(()=>resolveDuplicateByDeleting(out,l.id)).toThrow();
    expect(out).toEqual(before);
    const retry=mergeEmployees(out,b).loans.find(x=>x.id===l.id);
    expect(retry).toEqual(disputed);
});
test('financial deletion marks survive 350 IDs, model roundtrip and stale merge',()=>{
    const e=emp(),l=create(e);
    const stale=clone(e);
    writeOffLoan(e,l.id,null,scope);deleteLoan(e,l.id,scope);
    for(let i=0;i<350;i++)recordNestedTombstone(e,'loans','fixture-'+i);
    const roundtrip=Employee.fromJSON(JSON.parse(JSON.stringify(new Employee(e))));
    expect(roundtrip.deletedItemIds.loans).toHaveLength(351);
    expect(roundtrip.deletedItemIds.loans).toContain(l.id);
    expect(mergeEmployees(roundtrip.toJSON(),stale).loans).toEqual([]);
    expect(mergeTombstoneMaps(roundtrip.deletedItemIds,{loans:['new']} ).loans).toHaveLength(352);
});
test('voided payment, refinancing, edit or consolidation link is still history',()=>{
    for(const fields of [{payments:[{id:'voided',amount:100,voided:true}]},{refinancings:[{id:'r',voided:true}]},
        {edits:[{id:'edit'}]},{consolidatedIntoLoanId:'other'}]){
        const e=emp(),l=create(e);Object.assign(l,fields);writeOffLoan(e,l.id,null,scope);
        const before=clone(e);
        expect(()=>deleteLoan(e,l.id,scope)).toThrow(/historial financiero/);
        expect(e).toEqual(before);
    }
});
