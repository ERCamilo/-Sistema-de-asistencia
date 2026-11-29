// Strict acceptance audit, intentionally separate from ordinary Jest.
// These are desired safety properties, not a claim of completed behavior.
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { mergeIncomingEmployees } from '../../js/modules/services/EmployeesIncomingMerge.js';
import { mergeIncomingPositions, mergeIncomingLeaders } from '../../js/modules/services/CatalogIncomingMerge.js';
import { mergeEmployees } from '../../js/modules/services/EmployeeMerge.js';
import { recordNestedTombstone, mergeTombstoneMaps } from '../../js/modules/services/NestedTombstones.js';
import { prepareRestoredState } from '../../js/modules/services/RestorePrepare.js';
import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../../js/modules/features/payroll/PayrollClosure.js';
import { EmployeeRepository } from '../../js/modules/services/EmployeeRepository.js';
import { auth, runTransaction } from '../../js/modules/data/firebase.js';
if (!globalThis.structuredClone) globalThis.structuredClone = x=>JSON.parse(JSON.stringify(x));
const live = {id:'e', name:'Ficticio', positions:[], updatedAt:100, active:true};
const dead = {...live,active:false,deletedAt:200,updatedAt:200};
let serial=0;
beforeEach(()=>{localStorage.clear();auth.currentUser={uid:'synthetic-acceptance-owner'};});
afterEach(()=>{auth.currentUser=null;});
test('C1 absence is not deletion, but explicit marker has distinct effect',()=>{
 expect(mergeIncomingEmployees([live],[])).toEqual([live]);
 expect(mergeIncomingEmployees([live],[dead])).toEqual([]);
});
test.each([['positions',mergeIncomingPositions],['leaders',mergeIncomingLeaders]])('C1 %s: distinguish explicit marker from mere absence in active catalog',(_kind,merge)=>{
 expect(merge([live],[]).map(x=>x.id)).toContain('e');
 expect(merge([live],[dead]).filter(x=>!Number.isFinite(x.deletedAt)).map(x=>x.id)).not.toContain('e');
 // Existing catalog exposes the tombstone in the unfiltered result.
 expect(merge([live],[dead]).map(x=>x.id)).not.toContain('e');
});
test('C2 delayed cache replay after an accepted marker cannot revive employee',()=>{
 const after = mergeIncomingEmployees([live],[dead]);
 expect(mergeIncomingEmployees(after,[live],{authoritative:false})).toEqual([]);
});
test('C2 a stale edit with a fast clock cannot erase an explicit employee tombstone',async()=>{
 const writes=[];
 runTransaction.mockImplementation(async(_db,cb)=>cb({get:async()=>({exists:()=>true,data:()=>dead}),set:(_r,v)=>writes.push(v)}));
 try { await EmployeeRepository.saveOne({...live,updatedAt:900},{mergeRemote:true,protectObserved:true}); }
 catch (e) { expect(e.code).toBeDefined(); }
 expect(writes.every(v=>Number.isFinite(v.deletedAt))).toBe(true);
});
test('C3 marker itself survives IndexedDB close and reopen',async()=>{
 const db=new IndexedDBService('acceptance-c3-'+(++serial));
 await db.init();
 try{
   await db.update('employees',dead);db.db.close();db.db=null;db.isInitialized=false;await db.init();
   expect(await db.get('employees','e')).toMatchObject({deletedAt:200,active:false});
 }finally{db.db?.close();}
});
test('C3 after accepted deletion, normal persistence and reopen must still reject old snapshot',async()=>{
 const db=new IndexedDBService('acceptance-replay-'+(++serial));await db.init();
 try{
   const list=mergeIncomingEmployees([live],[dead]);
   await db.saveState({employees:list,positions:[],leaders:[],attendance:{},settings:{}},{clearFirst:true,entityScope:{enabled:false}});
   db.db.close();db.db=null;db.isInitialized=false;await db.init();
   const reopened=await db.getAll('employees');
   expect(mergeIncomingEmployees(reopened,[live])).toEqual([]);
 }finally{db.db?.close();}
});
test('C4 old backup preparation plus ordinary merge does not automatically clear deletion',()=>{
 const restored=prepareRestoredState({employees:[live]},{now:1000});
 expect(mergeIncomingEmployees([dead],restored.employees)).toEqual([]);
});
test.each(['loans','advances','bonuses','deductions'])('C5 %s: 301 deletion IDs retain the first mark',field=>{
 const employee={...live,[field]:[]};
 for(let i=0;i<301;i++)recordNestedTombstone(employee,field,'item-'+i);
 const merged=mergeEmployees({...live,[field]:[{id:'item-0',amount:900,principal:900,updatedAt:100}]},employee);
 expect(merged[field]).toEqual([]);
});
test('C5 union of two deletion histories does not evict prior marks',()=>{
 const a={loans:Array.from({length:200},(_,i)=>'a'+i)},b={loans:Array.from({length:200},(_,i)=>'b'+i)};
 expect(mergeTombstoneMaps(a,b).loans).toHaveLength(400);
});
test('C6 partial employee merge preserves loan, payment and installment identities and amounts',()=>{
 const local={...live,loans:[{id:'loan',principal:900,payments:[{id:'payment',amount:100}],installments:[{id:'quota',amount:200}]}]};
 const merged=mergeEmployees({...live,updatedAt:300,loans:[{id:'loan',principal:900,payments:[],installments:[]}]},local);
 expect(merged.loans).toEqual([expect.objectContaining({id:'loan',principal:900,payments:[expect.objectContaining({id:'payment',amount:100})],installments:[expect.objectContaining({id:'quota',amount:200})]})]);
});
test('C6 historical closure survives empty catalog restore with unchanged totals and references',async()=>{
 const options={periodStart:'2026-09-01',periodEnd:'2026-09-15',closedAt:100,rows:[{_employeeId:'e',_number:'1',_employeeName:'Prueba',_brutoOriginal:1000,_loans:100,monto:900}]};
 const c=buildPayrollClosure({...options,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
 const db=new IndexedDBService('acceptance-closure-'+(++serial));await db.init();
 try{
   await db.update('payrollClosures',c);
   await db.saveState({employees:[],positions:[],leaders:[],attendance:{},settings:{}},{clearFirst:true,entityScope:{enabled:false},payrollClosures:[]});
   expect(await db.get('payrollClosures',c.id)).toEqual(c);
 }finally{db.db?.close();}
});
test('C7 newer ordinary payload without recovery authorization must not revive a deleted employee',()=>{
 expect(mergeIncomingEmployees([dead],[{...live,updatedAt:5000}])).toEqual([]);
});
