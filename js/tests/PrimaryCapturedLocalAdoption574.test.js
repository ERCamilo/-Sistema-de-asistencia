import 'fake-indexeddb/auto';
import {serialize,deserialize} from 'node:v8';
import {TextEncoder} from 'node:util';
import {webcrypto} from 'node:crypto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {capturePrimaryLocalBaseline} from 'actual/services/PrimaryLocalBaseline.js';
import {adoptCapturedPrimaryFixture,PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY} from 'actual/services/PrimaryLocalAdoptionFixture.js';
import {encodePrimarySourceDocuments,decodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {projectPrimarySource} from 'actual/services/PrimarySourceProjection.js';
if(typeof globalThis.structuredClone!=='function')globalThis.structuredClone=value=>deserialize(serialize(value));
if(typeof globalThis.TextEncoder!=='function')globalThis.TextEncoder=TextEncoder;
if(!globalThis.crypto.subtle)Object.defineProperty(globalThis.crypto,'subtle',{value:webcrypto.subtle});
const root='projects/demo-sa/databases/(default)/documents/users/fixture-uid',time='2026-12-21T12:34:56.123456Z';
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}});
const doc=(path,fields)=>({name:root+'/'+path,fields,createTime:time,updateTime:time});
const coverage0={employees:0,positions:0,leaders:0,attendance:0,projectsV1:0,projectAliasesV1:0,'data/current':0,'data/settings':0,'projectRegistryV1/default':0};
const dkey='e1-2026-12-21';
function fixture({loan=250,worksite='p1',tombstone=false,shadow=false,configHours=8}={}){
 const docs=[
  doc('data/current',{settings:m({schemaVersion:i(4)}),...(shadow?{employees:a([m({id:s('old')})])}:{})}),
  doc('data/settings',{settings:m({schemaVersion:i(4)})}),
  doc('employees/e1',{id:s('e1'),name:s('New name'),projectId:s(worksite),loans:a([m({id:s('l1'),amount:i(loan)})]),...(tombstone?{deletedAt:i(1)}:{})}),
  doc('attendance/2026-12-21',{date:s('2026-12-21'),records:m({[dkey]:m({employeeId:s('e1'),date:s('2026-12-21'),hoursWorked:i(10),projectId:s(worksite)})})}),
  doc('projectsV1/p1',{id:s('p1'),name:s('Project'),payrollConfig:m({updatedAt:i(100),regularHoursPerDay:i(configHours)})}),
  doc('projectRegistryV1/default',{canonicalProjectId:s('p1')})
 ];
 const coverage={...coverage0};for(const row of docs){const p=row.name.slice(root.length+1);coverage[p in coverage?p:p.split('/')[0]]++;}
 return {root,readTime:time,count:docs.length,coverage,encoded:encodePrimarySourceDocuments(docs,{root})};
}
let svc,db,options,active,seq=500;
const context={ownerUid:'fixture-uid',revision:'fixture-revision'};
async function write(rows){await new Promise((resolve,reject)=>{
 const tx=db.transaction(Object.keys(rows),'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
 for(const [name,values] of Object.entries(rows))for(const value of values)tx.objectStore(name).put(value);
});}
beforeEach(async()=>{
 svc=new IndexedDBService('primary-local-baseline-fixture-'+ ++seq,23);db=await svc.init();active=true;
 options={db,context,isCurrent:()=>active};
 await write({employees:[{id:'e1',name:'Old name',projectId:'p1',loans:[{id:'l1',amount:250}]}],
 attendance:[{key:dkey,employeeId:'e1',date:'2026-12-21',projectId:'p1',hoursWorked:8}],
 settings:[{key:'app',schemaVersion:4}],projects:[{id:'p1',name:'Project'}],
 projectPayrollConfigs:[{projectId:'p1',regularHoursPerDay:8,updatedAt:100}],
 mainSyncOutbox:[{key:17,kind:'daily',payload:{hours:8}}],sync_queue:[{id:19,status:'pending'}],
 payrollClosures:[{id:'c1',total:250}],pettyCashMovements:[{id:'m1',amount:90}]});
});
afterEach(()=>db?.close());
async function attempt(source=fixture(),baseline=null,extra={}){
 return adoptCapturedPrimaryFixture({...options,projectId:'demo-sa',baseline:baseline||await capturePrimaryLocalBaseline(options),
  source,operationId:'fixture-capture-1',...extra});
}
test('verified source projection binds exact original source and plan to atomic receipt; retains original queues and local config',async()=>{
 const source=fixture(),baseline=await capturePrimaryLocalBaseline(options);
 const result=await attempt(source,baseline,{records:{employees:[]}}); // caller override must not enter projected plan
 const next=await capturePrimaryLocalBaseline(options);
 expect(result.committed).toBe(true);
 expect(next.stores.employees[0].value.name).toBe('New name');
 expect(next.stores.attendance[0].value.hoursWorked).toBe(10);
 expect(next.stores.mainSyncOutbox).toEqual(baseline.stores.mainSyncOutbox);
 expect(next.stores.sync_queue).toEqual(baseline.stores.sync_queue);
 expect(next.stores.projectPayrollConfigs).toEqual(baseline.stores.projectPayrollConfigs);
 const receipt=next.stores.settings.find(x=>x.key===PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY).value;
 const sha=async value=>Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
 expect(receipt.sourceBinding).toMatchObject({root,readTime:time,count:source.count,
   sourceDigest:await sha(source.encoded),planDigest:await sha(JSON.stringify(projectPrimarySource(source,{root}).records))});
});
test.each([[{loan:300},'fixture-financial-review'],[{worksite:'other'},'fixture-worksite-review'],[{tombstone:true},'fixture-employee-removal-review'],[{shadow:true},'fixture-mirror-shadow-review'],[{configHours:9},'fixture-config-review']])('unresolved source/local conflict leaves original rows and queues intact',async (change,code)=>{
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt(fixture(change),baseline)).rejects.toThrow(code);
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});
test('protected day change rejected before writing',async()=>{
 await write({settings:[{key:'attendanceRecoveryProtection',recordKeys:[dkey]}]});
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt(fixture(),baseline)).rejects.toThrow('fixture-protected-attendance-review');
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});
test('a newer pending row during preparation invalidates the entire local adoption',async()=>{
 const baseline=await capturePrimaryLocalBaseline(options);
 await write({mainSyncOutbox:[{key:18,kind:'daily',payload:{hours:9}}]});
 const actual=await capturePrimaryLocalBaseline(options);
 await expect(attempt(fixture(),baseline)).rejects.toThrow('fixture-baseline-changed');
 expect(await capturePrimaryLocalBaseline(options)).toEqual(actual);
});
test('foreign source and mutated count cannot be accepted',async()=>{
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt(fixture(),baseline,{projectId:'other-project'})).rejects.toThrow('different-source');
 await expect(attempt({...fixture(),count:0},baseline)).rejects.toThrow('incomplete-source-coverage');
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});

test('caller mutation during digest does not change frozen source, and stale context never writes',async()=>{
 const baseline=await capturePrimaryLocalBaseline(options),source=fixture();
 const original=source.encoded;
 const pending=attempt(source,baseline);
 source.encoded='changed after preparation';
 active=false;
 await expect(pending).rejects.toThrow('fixture-context-changed');
 active=true;
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
 const nextSource={...source,encoded:original};
 const good=attempt(nextSource,baseline);
 nextSource.encoded='changed after preparation';
 const result=await good;
 expect(result.receipt.sourceBinding.sourceDigest).toBe(Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(original))).toString('hex'));
});
function relationFixture({employeeFields={},attendanceFields={},positions=[],leaders=[]}={}){
 const original=fixture();
 const docs=decodePrimarySourceDocuments(original.encoded,{root});
 docs.find(x=>x.name===root+'/employees/e1').fields={...docs.find(x=>x.name===root+'/employees/e1').fields,...employeeFields};
 const daily=docs.find(x=>x.name===root+'/attendance/2026-12-21');
 Object.assign(daily.fields.records.mapValue.fields[dkey].mapValue.fields,attendanceFields);
 for(const row of positions)docs.push(doc('positions/'+row.id.stringValue,row));
 for(const row of leaders)docs.push(doc('leaders/'+row.id.stringValue,row));
 return {...original,count:docs.length,coverage:{...original.coverage,positions:positions.length,leaders:leaders.length},encoded:encodePrimarySourceDocuments(docs,{root})};
}
test('cannot delete local positions or leaders still linked to an employee when granular collections are empty',async()=>{
 await write({employees:[{id:'e1',name:'Old name',projectId:'p1',positions:['pos1'],loans:[{id:'l1',amount:250}]}],
 positions:[{id:'pos1',leaderId:'l1'}],leaders:[{id:'l1'}]});
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt(relationFixture({employeeFields:{positions:a([s('pos1')])}}),baseline)).rejects.toThrow('fixture-position-removal-review');
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});
test('leader removal is blocked even if its local position is retained',async()=>{
 await write({positions:[{id:'pos1',leaderId:'l1'}],leaders:[{id:'l1'}]});
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt(relationFixture({positions:[{id:s('pos1'),leaderId:s('l1')}]}),baseline)).rejects.toThrow('fixture-leader-removal-review');
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});
test.each([
 [{employeeFields:{positions:a([s('ghost')])}},'fixture-position-reference-review'],
 [{positions:[{id:s('pos1'),leaderId:s('ghost')} ]},'fixture-leader-reference-review'],
 [{positions:[{id:s('pos1')}],employeeFields:{positionAssignments:m({pos1:m({payerLeaderId:s('ghost')})})}},'fixture-leader-reference-review'],
 [{attendanceFields:{selectedPosition:s('ghost')}},'fixture-position-reference-review'],
 [{attendanceFields:{positionHours:a([m({positionId:s('ghost'),hours:i(10)})])}},'fixture-position-reference-review'],
 [{positions:[{id:s('pos1')}],attendanceFields:{positionAssignments:m({pos1:m({workLeaderId:s('ghost')})})}},'fixture-leader-reference-review']
])('unresolved explicit incoming relation %j blocks adoption',async (relations,code)=>{
 const baseline=await capturePrimaryLocalBaseline(options);
 await expect(attempt(relationFixture(relations),baseline)).rejects.toThrow(code);
 expect(await capturePrimaryLocalBaseline(options)).toEqual(baseline);
});
test('valid incoming position, leader, and attendance assignments remain linked',async()=>{
 const result=await attempt(relationFixture({positions:[{id:s('pos1'),leaderId:s('l1')}],leaders:[{id:s('l1')}],
  employeeFields:{positions:a([s('pos1')]),positionAssignments:m({pos1:m({workLeaderId:s('l1')})})},
  attendanceFields:{positionHours:a([m({positionId:s('pos1'),hours:i(10)})])}}));
 expect(result.committed).toBe(true);
 const actual=await capturePrimaryLocalBaseline(options);
 expect(actual.stores.positions[0].value.leaderId).toBe('l1');
 expect(actual.stores.employees[0].value.positions).toEqual(['pos1']);
 expect(actual.stores.attendance[0].value.positionHours[0].positionId).toBe('pos1');
});
