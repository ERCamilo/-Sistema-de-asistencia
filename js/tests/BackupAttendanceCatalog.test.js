import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { buildUnifiedBackupSnapshot } from 'actual/services/UnifiedBackupBuilder.js';
import { buildProjectBackupManifest } from 'actual/services/ProjectBackupManifest.js';
import { prepareRestoreProjectSurface } from '../modules/features/export/ExportController.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';
if (!globalThis.structuredClone) globalThis.structuredClone = v=>JSON.parse(JSON.stringify(v));
const p='PRJ-valid-0001', old='PRJ-lost-0002', employeeId='e1', date='2025-05-15', key=employeeId+'-'+date;
describe('portable backup historical attendance catalog integrity',()=>{
 let db,projects;
 beforeEach(async()=>{
  localStorage.clear();setProjectsEnabled(true);replaceEntityScope({enabled:true,projectId:p,defaultProjectId:p});
  db=new IndexedDBService('backup-catalog-'+Math.random());await db.init();
  projects=[{id:p,name:'Valid',status:'active',createdAt:1}];
 });
 afterEach(()=>{db.db.close();resetEntityScope();setProjectsEnabled(false);localStorage.clear();});
 const attach=async exp=>{
  exp.data.projects=projects;exp.data.projectPayrollConfigs=[];
  exp.data.projectBackup=buildProjectBackupManifest({...exp.data,defaultProjectId:p,activeProjectId:p});
 };
 const row={key,employeeId,date,present:true,hoursWorked:8,updatedAt:1};
 const build=(opts={})=>buildUnifiedBackupSnapshot({
  state:{attendance:{},employees:[{id:employeeId,number:'1',name:'One',projectId:p,active:true}]},
  readPayrollClosures:async()=>[], readAttendanceRecords:()=>db.getAll('attendance'),attachProjectBackup:attach,...opts
 });
 test('durable-only missing project cannot silently generate a nonrestorable complete file',async()=>{
  await db.update('attendance',{...row,projectId:old});
  await expect(build()).rejects.toThrow('obra');
  expect(await db.getAll('attendance')).toEqual([expect.objectContaining({key,projectId:old,hoursWorked:8})]);
 });
 test('legacy without projectId and one valid default remains restorable',async()=>{
  await db.update('attendance',row);
  const r=await build();
  await expect(prepareRestoreProjectSurface(r.exportData.data)).resolves.toMatchObject({incomingScope:{defaultProjectId:p}});
  expect(r.exportData.data.attendance[key]).toMatchObject({projectId:p,hoursWorked:8});
 });
 test('valid historical employee orphan remains restorable and preserved',async()=>{
  await db.update('attendance',{...row,projectId:p});
  const r=await build({state:{attendance:{},employees:[]}});
  await expect(prepareRestoreProjectSurface(r.exportData.data)).resolves.toBeTruthy();
  expect(r.exportData.data.attendance[key]).toMatchObject({employeeId,hoursWorked:8});
 });
 test('catalogue deletion before attachment never certifies orphan complete',async()=>{
  projects.push({id:old,name:'Old',status:'active',createdAt:1});
  await db.update('attendance',{...row,projectId:old});
  await expect(build({attachProjectBackup:async exp=>{projects=projects.filter(x=>x.id!==old);await attach(exp);}})).rejects.toThrow('obra');
 });
});
