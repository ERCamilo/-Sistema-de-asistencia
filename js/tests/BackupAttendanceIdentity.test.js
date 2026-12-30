import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { buildUnifiedBackupSnapshot } from 'actual/services/UnifiedBackupBuilder.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';
if (!globalThis.structuredClone) globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const d='2026-01-01', id='emp_1-with-dash', canonical=id+'-'+d, alias=id+'_'+d;
const a=(changes={})=>({employeeId:id,date:d,projectId:'A',hoursWorked:8,present:true,updatedAt:20,...changes});
const tombstone=a({present:false,hoursWorked:0,updatedAt:21,deletedAt:21});
const legacy=(changes={})=>{const {projectId,...rest}=a(changes);return rest;};
const build=(attendance,records,options={})=>buildUnifiedBackupSnapshot({state:{attendance},readAttendanceRecords:async()=>records,readPayrollClosures:async()=>[],...options});
describe('portable backup identity matches real restore employee/date dedup',()=>{
 beforeEach(()=>{localStorage.clear();setProjectsEnabled(true);replaceEntityScope({enabled:true,projectId:'A',defaultProjectId:'A'});});
 afterEach(()=>{resetEntityScope();setProjectsEnabled(false);localStorage.clear();});
 test('legacy alias of newer durable tombstone never resurrects 8h through actual restore',async()=>{
  const db=new IndexedDBService('backup-attendance-alias-'+Math.random());await db.init();
  try{
   const r=await build({[canonical]:a()},[{key:alias,...tombstone}]);
   await db.saveState({...r.exportData.data,employees:[],positions:[],leaders:[]},{clearFirst:true,entityScope:{enabled:false}});
   const restored=(await db.getAll('attendance'))[0];
   expect(restored).toMatchObject({employeeId:id,date:d,present:false,hoursWorked:0,deletedAt:21});
   expect(r.manifest.counts.attendance).toBe(1);expect(Object.keys(r.exportData.data.attendance)).toEqual([canonical]);
  }finally{db.db.close();}
 });
 test('legacy default A conflicts with explicit durable B on same identity',async()=>{
  await expect(build({[canonical]:legacy()},[{key:canonical,...a({projectId:'B',hoursWorked:4,updatedAt:21})}])).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('same effective project merges aliased note revision and preserves latest hours',async()=>{
  const r=await build({[alias]:legacy({noteUpdatedAt:22,notes:'note newer'})},[{key:canonical,...a({updatedAt:21,hoursWorked:9,noteUpdatedAt:18,notes:'old'})}]);
  expect(r.exportData.data.attendance).toEqual({[canonical]:expect.objectContaining({hoursWorked:9,projectId:'A',notes:'note newer',noteUpdatedAt:22})});
 });
 test('durable alias alone remains compatible and canonicalized without modifying original',async()=>{
  const row={key:alias,...tombstone};const r=await build({},[row]);
  expect(r.exportData.data.attendance[canonical]).toMatchObject(tombstone);expect(row.key).toBe(alias);
 });
 test('mismatch between key and employee/date is rejected rather than silently deduplicated',async()=>{
  await expect(build({},[{key:'other-'+d,...a()}])).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('two representations within the same memory source cannot produce a falsely complete backup',async()=>{
  await expect(build({[canonical]:a(),[alias]:tombstone},[])).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('default change during an awaited read blocks rather than changing effective ownership',async()=>{
  await expect(build({[canonical]:legacy()},[],{readPayrollClosures:async()=>{replaceEntityScope({enabled:true,projectId:'B',defaultProjectId:'B'});return [];}})).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
});
