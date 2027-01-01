import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
if (!globalThis.structuredClone) globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
const original={key:'old-2026-01-01',employeeId:'old',date:'2026-01-01',hoursWorked:8,present:true};
let db;
beforeEach(async()=>{localStorage.clear();db=new IndexedDBService('s3-download-'+Math.random());await db.init();await db.update('attendance',original);});
afterEach(()=>{db.db.close();localStorage.clear();});
const next=()=>({employees:[{id:'new',number:'2',name:'New'}],positions:[],leaders:[],settings:{schemaVersion:0},
 attendance:{'new-2026-01-01':{employeeId:'new',date:'2026-01-01',hoursWorked:4,present:true}}});
test('auth/dataset interruption inside the actual primary replacement transaction aborts the entire commit',async()=>{
 let current=true,unsubscribed=false;
 const replacementGuard={isCurrent:()=>current,subscribe:abort=>{
  queueMicrotask(()=>{current=false;abort();});return ()=>{unsubscribed=true;};
 }};
 await expect(db.saveState(next(),{clearFirst:true,replacementGuard,entityScope:{enabled:false}})).rejects.toThrow(/restauración local/);
 expect((await db.getAll('attendance'))).toEqual([expect.objectContaining(original)]);
 expect(await db.getAll('employees')).toEqual([]);
 expect(unsubscribed).toBe(true);
});
test('current primary replacement transaction commits and returns confirmation',async()=>{
 const replacementGuard={isCurrent:()=>true,subscribe:()=>()=>{}};
 const result=await db.saveState(next(),{clearFirst:true,replacementGuard,entityScope:{enabled:false}});
 expect(result.attendance).toBe(1);
 expect((await db.getAll('attendance')).map(x=>x.key)).toEqual(['new-2026-01-01']);
});
test('an ordinary pending queue cannot be cleared if it includes a protected financial closure',async()=>{
 await db.update('mainSyncOutbox',{kind:'daily',status:'pending',dateKey:'2026-01-01'});
 await db.update('mainSyncOutbox',{kind:'payrollClosureBundle',status:'pending',closureId:'fixture-close'});
 expect(await db.mainQueueDestructionAllowed()).toBe(false);
 expect(await db.clearMainQueueForDataOperation()).toBe(false);
 expect((await db.getAll('mainSyncOutbox')).map(x=>x.kind)).toEqual(['daily','payrollClosureBundle']);
});
test('ordinary disposable queue is cleared atomically only when all its entries are eligible',async()=>{
 await db.update('mainSyncOutbox',{kind:'daily',status:'pending',dateKey:'2026-01-01'});
 await db.update('mainSyncOutbox',{kind:'mirror',status:'dead'});
 expect(await db.mainQueueDestructionAllowed()).toBe(true);
 expect(await db.clearMainQueueForDataOperation()).toBe(true);
 expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});
