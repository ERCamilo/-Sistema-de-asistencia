import {encodePrimarySourceDocuments} from 'actual/services/PrimarySourceDocumentCodec.js';
import {projectPrimarySource} from 'actual/services/PrimarySourceProjection.js';
const root='projects/demo-sa/databases/(default)/documents/users/fixture';
const time='2026-12-21T12:34:56.123456Z';
const s=stringValue=>({stringValue}),i=n=>({integerValue:String(n)}),d=doubleValue=>({doubleValue}),m=fields=>({mapValue:{fields}}),a=values=>({arrayValue:{values}}),t=timestampValue=>({timestampValue});
const doc=(path,fields)=>({name:root+'/'+path,fields,createTime:time,updateTime:time});
const coverage0={employees:0,positions:0,leaders:0,attendance:0,projectsV1:0,projectAliasesV1:0,'data/current':0,'data/settings':0,'projectRegistryV1/default':0};
function capture(docs){
 const coverage={...coverage0};
 for(const row of docs){const p=row.name.slice(root.length+1);coverage[p in coverage?p:p.split('/')[0]]++;}
 return {root,readTime:time,coverage,count:docs.length,encoded:encodePrimarySourceDocuments(docs,{root})};
}
const employee=(id='e1',extra={})=>({id:s(id),number:s('005'),name:s('Fixture'),projectId:s('p1'),...extra});
const attendance=(extra={})=>({employeeId:s('e1'),date:s('2026-12-21'),hoursWorked:d(5.5),projectId:s('p1'),...extra});
const day=(fields={})=>doc('attendance/2026-12-21',{date:s('2026-12-21'),updatedAt:t(time),records:m({'e1-2026-12-21':m(attendance())}),...fields});
function v4(extra=[]){
 return [
 doc('data/current',{settings:m({schemaVersion:i(4),localUpdatedAt:i(1)}),updatedAt:t(time)}),
 doc('data/settings',{settings:m({schemaVersion:i(4),localUpdatedAt:i(2)}),updatedAt:t(time)}),
 doc('employees/e1',employee()),doc('positions/pos',{id:s('pos'),name:s('Puesto')}),doc('leaders/l',{id:s('l'),name:s('Leader')}),
 day(),doc('projectsV1/p1',{id:s('p1'),name:s('Project'),updatedAt:i(1)}),
 doc('projectAliasesV1/old',{legacyId:s('old'),canonicalId:s('p1'),createdAt:t(time)}),
 doc('projectRegistryV1/default',{canonicalProjectId:s('p1'),createdAt:t(time)}),...extra];
}
test('schema v4 uses granular settings/entity/attendance and retains original evidence plus catalog separately',()=>{
 const source=capture(v4());const result=projectPrimarySource(source,{root});
 expect(result.records).toMatchObject({employees:[{id:'e1',number:'005',projectId:'p1'}],positions:[{id:'pos'}],leaders:[{id:'l'}],
  attendance:[{key:'e1-2026-12-21',employeeId:'e1',date:'2026-12-21',hoursWorked:5.5,projectId:'p1'}],
  settings:[{key:'app',schemaVersion:4,localUpdatedAt:2}]});
 expect(result.catalog).toMatchObject({projects:[{id:'p1'}],aliases:[{legacyId:'old',canonicalId:'p1'}],registry:{canonicalProjectId:'p1'}});
 expect(result.source.encoded).toBe(source.encoded);expect(result.source.coverage).toEqual(source.coverage);
});
test('legacy inline schema does not confuse absent collection with an empty authoritative array',()=>{
 const raw=doc('data/current',{settings:m({schemaVersion:i(1)}),employees:a([m(employee())]),positions:a([]),leaders:a([]),attendance:m({'e1_2026-12-21':m(attendance())})});
 const projected=projectPrimarySource(capture([raw]),{root});
 expect(projected.records.employees[0].id).toBe('e1');
 expect(projected.records.attendance[0].key).toBe('e1-2026-12-21');
 expect(()=>projectPrimarySource(capture([raw,doc('employees/e1',employee())]),{root})).toThrow();
 const missing=doc('data/current',{settings:m({schemaVersion:i(1)}),employees:a([]),positions:a([])});
 expect(()=>projectPrimarySource(capture([missing]),{root})).toThrow();
});
test('packed employee fingerprints are exactly restored; tombstones are not resurrected',()=>{
 const docs=v4([doc('employees/gone',employee('gone',{deletedAt:i(123)}))]);
 docs[2]=doc('employees/e1',employee('e1',{
  _saPayrollPackingRevisionV2:i(2),_saPayrollFingerprintPoolV1:a([m({id:s('ref'),fingerprint:s('exact-evidence')})]),
  loans:a([m({id:s('loan'),amount:i(250),payments:a([m({payrollPreviewFingerprintRefV1:s('ref')})])})])
 }));
 const result=projectPrimarySource(capture(docs),{root});
 expect(result.records.employees).toHaveLength(1);
 expect(result.records.employees[0].loans[0].payments[0].payrollPreviewFingerprint).toBe('exact-evidence');
 expect(result.records.employees[0]).not.toHaveProperty('_saPayrollFingerprintPoolV1');
 expect(result.tombstoneIds).toEqual(['gone']);
});
test.each([
 () => {const x=v4();x[2]=doc('employees/e1',employee('wrong'));return x;},
 () => {const x=v4();x[2]=doc('employees/e1',employee('e1',{loans:a([m({amount:i('9007199254740993')})])}));return x;},
 () => {const x=v4();x[2]=doc('employees/e1',employee('e1',{updatedAt:t(time)}));return x;},
 () => v4().filter(x=>!x.name.endsWith('/data/settings')),
 () => {const x=v4();x[0]=doc('data/current',{settings:m({schemaVersion:i(5)})});return x;},
 () => {const x=v4();x[5]=day({records:m({'wrong-key':m(attendance())})});return x;},
 () => {const x=v4();x[5]=day({records:m({'e1-2026-12-21':m(attendance({date:s('2026-12-20')}))})});return x;},
 () => {const x=v4();x[5]=day({records:m({'e1-2026-12-21':m(attendance()),'e1_2026-12-21':m(attendance())})});return x;},
 () => {const x=v4();x[7]=doc('projectAliasesV1/old',{legacyId:s('old'),canonicalId:s('missing')});return x;},
 () => {const x=v4();x[2]=doc('employees/e1',employee('e1',{loans:a([m({payments:a([m({payrollPreviewFingerprintRefV1:s('not-found')})])})])}));return x;}
])('rejects unsupported, lossy or contradictory source rather than silently adopting',make=>{
 expect(()=>projectPrimarySource(capture(make()),{root})).toThrow();
});
test('requires complete explicit coverage and bounded time evidence',()=>{
 const source=capture(v4());
 expect(()=>projectPrimarySource({...source,coverage:{...source.coverage,employees:0}},{root})).toThrow();
 expect(()=>projectPrimarySource({...source,count:0},{root})).toThrow();
 expect(()=>projectPrimarySource({...source,readTime:'2026-12-21T12:34:56.123455Z'},{root})).toThrow();
 expect(()=>projectPrimarySource(source,{root:root+'-other'})).toThrow();
});
test('valid legacy missing attendance date is filled solely from verified daily document; conflicting key is blocked',()=>{
 const docs=v4();const row=attendance();delete row.date;
 docs[5]=day({records:m({'e1_2026-12-21':m(row)})});
 expect(projectPrimarySource(capture(docs),{root}).records.attendance[0]).toMatchObject({key:'e1-2026-12-21',date:'2026-12-21'});
});

test('separates the catalog payrollConfig from the project identity without overwriting local-only values',()=>{
 const docs=v4();docs[6]=doc('projectsV1/p1',{id:s('p1'),name:s('Project'),payrollConfig:m({updatedAt:i(100),regularHoursPerDay:i(8),seeded:{booleanValue:false}})});
 const result=projectPrimarySource(capture(docs),{root});
 expect(result.catalog.projects[0]).not.toHaveProperty('payrollConfig');
 expect(result.catalog.payrollConfigs).toEqual([{projectId:'p1',updatedAt:100,regularHoursPerDay:8,seeded:false}]);
});
test('v2 and v3 choose authoritative entities using exactly the current migration boundaries',()=>{
 const v2=[
 doc('data/current',{settings:m({schemaVersion:i(2)}),employees:a([m(employee('old'))]),positions:a([m({id:s('p-inline')})]),leaders:a([])}),
 doc('employees/e1',employee())];
 const result=projectPrimarySource(capture(v2),{root});
 expect(result.records.employees.map(x=>x.id)).toEqual(['e1']);expect(result.records.positions.map(x=>x.id)).toEqual(['p-inline']);
 expect(result.mirrorEntityShadows).toEqual(['employees']);
 const v3=[doc('data/current',{settings:m({schemaVersion:i(3)}),positions:a([m({id:s('stale')})])}),doc('positions/p',{id:s('p')})];
 expect(projectPrimarySource(capture(v3),{root}).records.positions.map(x=>x.id)).toEqual(['p']);
});
test('rejects two populated attendance representations and malformed project payroll configuration',()=>{
 const docs=v4();
 docs[0]=doc('data/current',{settings:m({schemaVersion:i(4)}),attendance:m({'e1-2026-12-21':m(attendance())})});
 expect(()=>projectPrimarySource(capture(docs),{root})).toThrow();
 const config=v4();config[6]=doc('projectsV1/p1',{id:s('p1'),name:s('Project'),payrollConfig:m({updatedAt:i(100),projectId:s('other')})});
 expect(()=>projectPrimarySource(capture(config),{root})).toThrow();
});
test('explicitly empty daily document cannot resurrect stale inline attendance for that day',()=>{
 const docs=v4();
 docs[0]=doc('data/current',{settings:m({schemaVersion:i(4)}),attendance:m({'e1-2026-12-21':m(attendance())})});
 docs[5]=day({records:m({})});
 expect(()=>projectPrimarySource(capture(docs),{root})).toThrow('mixed-attendance-sources');
});
test('nonempty inline history plus another explicitly empty granular day requires explicit reconciliation',()=>{
 const docs=v4();
 docs[0]=doc('data/current',{settings:m({schemaVersion:i(4)}),attendance:m({'e1-2026-12-21':m(attendance())})});
 docs[5]=doc('attendance/2026-12-22',{date:s('2026-12-22'),records:m({})});
 expect(()=>projectPrimarySource(capture(docs),{root})).toThrow('mixed-attendance-sources');
});
test('verified empty day without nonempty inline history remains a valid empty attendance projection',()=>{
 const docs=v4();docs[5]=day({records:m({})});
 expect(projectPrimarySource(capture(docs),{root}).records.attendance).toEqual([]);
});
