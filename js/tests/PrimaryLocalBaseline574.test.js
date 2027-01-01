import {serialize,deserialize} from 'node:v8';
import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {adoptPreparedPrimaryFixture,PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY} from 'actual/services/PrimaryLocalAdoptionFixture.js';
import {capturePrimaryLocalBaseline} from 'actual/services/PrimaryLocalBaseline.js';
if(typeof globalThis.structuredClone!=='function')globalThis.structuredClone=value=>deserialize(serialize(value));
let svc,db,context,options,active,seq=0;
async function write(rows){
 await new Promise((resolve,reject)=>{
  const tx=db.transaction(Object.keys(rows),'readwrite');
  tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  for(const [name,values] of Object.entries(rows))for(const value of values)tx.objectStore(name).put(value);
 });
}
beforeEach(async()=>{
 svc=new IndexedDBService('primary-local-baseline-fixture-'+ ++seq,23);
 db=await svc.init();active=true;
 context={ownerUid:'fixture-uid',revision:'fixture-revision'};
 options={db,context,isCurrent:()=>active};
 await write({
  employees:[{id:'a',number:'005',loans:[{id:'loan1',amount:250}]}],
  positions:[{id:'position1'}],leaders:[{id:'leader1'}],
  attendance:[{key:'a-2020-01-01',employeeId:'a',date:'2020-01-01',projectId:'old-project',hoursWorked:8}],
  settings:[{key:'app',schemaVersion:4},{key:'attendanceRecoveryProtection',recordKeys:['a-2020-01-01']}],
  projects:[{id:'old-project'}],projectPayrollConfigs:[{projectId:'old-project',rate:1500}],
  sync_queue:[{id:17,kind:'legacy',payload:{x:5}}],
  mainSyncOutbox:[{key:91,kind:'daily',status:'pending',payload:{hours:8}},{key:92,kind:'payrollClosure',status:'dead',payload:{payments:[250]}}],
  payrollClosures:[{id:'closure1',total:250}],
  pettyCashMovements:[{id:'cash1',amount:90}]
 });
});
afterEach(()=>db?.close());
test('captures exact local keys including historical attendance, settings metadata and original pending intents',async()=>{
 const result=await capturePrimaryLocalBaseline(options);
 expect(result.context).toEqual(context);
 expect(result.stores.attendance).toEqual([{key:'a-2020-01-01',value:{key:'a-2020-01-01',employeeId:'a',date:'2020-01-01',projectId:'old-project',hoursWorked:8}}]);
 expect(result.stores.mainSyncOutbox.map(x=>x.key)).toEqual([91,92]);
 expect(result.stores.mainSyncOutbox[1].value.payload).toEqual({payments:[250]});
 expect(result.stores.sync_queue[0].key).toBe(17);
 expect(result.stores.settings.map(x=>x.key)).toEqual(['app','attendanceRecoveryProtection']);
 expect(result.stores.projectPayrollConfigs[0].value.rate).toBe(1500);
 expect(result.stores).not.toHaveProperty('payrollClosures');
 expect(result.stores).not.toHaveProperty('pettyCashMovements');
 expect((await svc.getAll('mainSyncOutbox')).map(x=>x.key)).toEqual([91,92]);
});
test('one readonly transaction serializes against a later writer across different stores',async()=>{
 const baseline=capturePrimaryLocalBaseline(options);
 const later=write({employees:[{id:'a',number:'005',loans:[{id:'loan1',amount:500}]}],
  mainSyncOutbox:[{key:93,kind:'daily',status:'pending',payload:{hours:9}}]});
 const result=await baseline;
 await later;
 expect(result.stores.employees[0].value.loans[0].amount).toBe(250);
 expect(result.stores.mainSyncOutbox.map(x=>x.key)).toEqual([91,92]);
 expect((await svc.getAll('mainSyncOutbox')).map(x=>x.key)).toEqual([91,92,93]);
});
test('exceeding row cap aborts without partial baseline or changes',async()=>{
 await expect(capturePrimaryLocalBaseline({...options,maxRows:2})).rejects.toThrow();
 expect(await svc.getAll('employees')).toHaveLength(1);
 expect(await svc.getAll('mainSyncOutbox')).toHaveLength(2);
});
test('session loss before cursor completion aborts, including same-UID revision change',async()=>{
 let checks=0;
 await expect(capturePrimaryLocalBaseline({...options,isCurrent:()=>++checks<4})).rejects.toThrow();
 expect(await svc.getAll('employees')).toHaveLength(1);
});
test('no identity, changed identity or unsupported database fail before read',async()=>{
 await expect(capturePrimaryLocalBaseline({...options,context:{ownerUid:'fixture-uid'}})).rejects.toThrow();
 active=false;
 await expect(capturePrimaryLocalBaseline(options)).rejects.toThrow();
 await expect(capturePrimaryLocalBaseline({...options,db:{version:22}})).rejects.toThrow();
});

const prepared=()=>({
 employees:[{id:'a',number:'005',loans:[{id:'loan1',amount:250}]}],
 positions:[{id:'position1'}],leaders:[{id:'leader1'}],
 attendance:[{key:'a-2020-01-01',employeeId:'a',date:'2020-01-01',projectId:'old-project',hoursWorked:10}],
 settings:[{key:'app',schemaVersion:4,changed:true}]
});
async function attempt(extra={}){
 const baseline=extra.baseline||await capturePrimaryLocalBaseline(options);
 return adoptPreparedPrimaryFixture({...options,baseline,records:prepared(),operationId:'fixture-replace-1',...extra});
}
test('synthetic adoption commits primary changes and receipt in one transaction and retains both queues, catalog and independent data',async()=>{
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt({baseline})).resolves.toMatchObject({committed:true});
 const next=await capturePrimaryLocalBaseline(options);
 expect(next.stores.attendance[0].value.hoursWorked).toBe(10);
 expect(next.stores.mainSyncOutbox).toEqual(baseline.stores.mainSyncOutbox);
 expect(next.stores.sync_queue).toEqual(baseline.stores.sync_queue);
 expect(next.stores.projectPayrollConfigs).toEqual(baseline.stores.projectPayrollConfigs);
 expect(next.stores.projects).toEqual(baseline.stores.projects);
 expect(next.stores.settings.find(x=>x.key==='attendanceRecoveryProtection')).toEqual(baseline.stores.settings.find(x=>x.key==='attendanceRecoveryProtection'));
 expect(next.stores.settings.find(x=>x.key===PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY).value).toMatchObject({operationId:'fixture-replace-1',ownerUid:'fixture-uid',revision:'fixture-revision',status:'fixture-only-pending-integration',originalQueueKeys:{mainSyncOutbox:[91,92],sync_queue:[17]}});
 expect(await svc.getAll('payrollClosures')).toEqual([{id:'closure1',total:250}]);
 expect(await svc.getAll('pettyCashMovements')).toEqual([{id:'cash1',amount:90}]);
});
test('new queue row or edited local data after baseline prevents adoption',async()=>{
 const baseline=await capturePrimaryLocalBaseline(options);
 await write({mainSyncOutbox:[{key:93,kind:'daily',status:'pending',payload:{hours:9}}]});
 await expect(attempt({baseline})).rejects.toThrow();
 expect((await svc.getAll('attendance'))[0].hoursWorked).toBe(8);
 const newer=await capturePrimaryLocalBaseline(options);
 await write({employees:[{id:'a',number:'005',loans:[{id:'loan1',amount:300}]}]});
 await expect(attempt({baseline:newer})).rejects.toThrow();
 expect((await svc.getAll('employees'))[0].loans[0].amount).toBe(300);
 expect(await svc.getAll('mainSyncOutbox')).toHaveLength(3);
});
test('unique employee/day write failure rolls back all stores and marker',async()=>{
 const records=prepared();
 records.attendance.push({...records.attendance[0],key:'other-key'});
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt({baseline,records})).rejects.toThrow();
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});
test('same fixture adoption cannot replace an existing receipt or unknown account',async()=>{
 await attempt();
 const current=await capturePrimaryLocalBaseline(options);
 await expect(attempt({baseline:current})).rejects.toThrow();
 await expect(attempt({baseline:current,context:{ownerUid:'other',revision:'fixture-revision'}})).rejects.toThrow();
 expect(await capturePrimaryLocalBaseline(options)).toEqual(current);
});
