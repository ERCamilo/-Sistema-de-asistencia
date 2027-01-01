import fs from 'fs';
import path from 'path';
import { buildUnifiedBackupSnapshot } from 'actual/services/UnifiedBackupBuilder.js';
const key=(id,date='2025-05-15')=>id+'-'+date;
const a=(id,changes={})=>({employeeId:id,date:'2025-05-15',projectId:'A',present:true,hoursWorked:6,updatedAt:1,...changes});
const row=(id,changes={})=>({key:key(id),...a(id,changes)});
const build=(state,readAttendanceRecords,extra={})=>buildUnifiedBackupSnapshot({state:{attendance:state},readAttendanceRecords,readPayrollClosures:async()=>[],...extra});
describe('durable attendance coverage of portable file backups',()=>{
 test.each(['downloadBackupNow','exportData'])('%s includes old records, other worksites and unsaved records',async source=>{
  const memory={[key('memory')]:a('memory',{updatedAt:42})}; const durable=[row('old'),row('another',{projectId:'B'})];
  let manifestAttendance;
  const result=await build(memory,async()=>durable,{source,attachProjectBackup:async exp=>{manifestAttendance=exp.data.attendance;}});
  expect(Object.keys(result.exportData.data.attendance).sort()).toEqual([key('another'),key('memory'),key('old')].sort());
  expect(result.exportData.data.attendance[key('another')].projectId).toBe('B');
  expect(result.manifest.counts.attendance).toBe(3);
  expect(manifestAttendance).toBe(result.exportData.data.attendance);
  expect(Object.keys(memory)).toEqual([key('memory')]);
  expect(durable[0].key).toBe(key('old'));
 });
 test('newer in-memory edit and durable tombstone win on their own keys; equal timestamps preserve memory',async()=>{
  const mem={[key('edit')]:a('edit',{updatedAt:9,hoursWorked:8}),[key('dead')]:a('dead'),[key('tie')]:a('tie',{hoursWorked:9})};
  const {exportData}=await build(mem,async()=>[row('edit'),row('dead',{updatedAt:2,present:false,hoursWorked:0,deletedAt:2}),row('tie')]);
  expect(exportData.data.attendance[key('edit')].hoursWorked).toBe(8);
  expect(exportData.data.attendance[key('dead')]).toMatchObject({deletedAt:2,present:false,hoursWorked:0});
  expect(exportData.data.attendance[key('tie')].hoursWorked).toBe(9);
 });
 test('durable read merges the live memory after asynchronous reads and leaves retention metadata local',async()=>{
  let memory={};
  const result=await build(memory,async()=>{
   memory={[key('edited')]:a('edited',{updatedAt:4,hoursWorked:8})};
   return [row('edited'),{...row('old'),lastAccessed:99,recoveryProtected:true}];
  },{readMemoryAttendance:()=>memory});
  expect(result.exportData.data.attendance[key('edited')].hoursWorked).toBe(8);
  expect(result.exportData.data.attendance[key('old')]).not.toHaveProperty('lastAccessed');
  expect(result.exportData.data.attendance[key('old')]).not.toHaveProperty('recoveryProtected');
  expect(result.exportData.data.attendance[key('old')].hoursWorked).toBe(6);
 });
 test('preserves note revision independently of hours',async()=>{
  const mem={[key('note')]:a('note',{updatedAt:5,hoursWorked:9,noteUpdatedAt:2,notes:'previous'})};
  const {exportData}=await build(mem,async()=>[row('note',{updatedAt:3,noteUpdatedAt:7,notes:'new note'})]);
  expect(exportData.data.attendance[key('note')]).toMatchObject({hoursWorked:9,notes:'new note',noteUpdatedAt:7});
 });
 test('invalid object prototype key cannot enter the backup',async()=>{
  await expect(build({},async()=>[{...row('bad'),key:'__proto__'}])).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('cross-worksite conflict for same identity cannot silently replace one record',async()=>{
  await expect(build({[key('same')]:a('same')},async()=>[row('same',{projectId:'B',updatedAt:2})])).rejects.toMatchObject({code:'BACKUP_INCOMPLETE',failures:[expect.objectContaining({store:'attendance'})]});
 });
 test.each([null,{},[{employeeId:'bad'}],[row('dup'),row('dup')]])('invalid durable response is rejected (%p)',async records=>{
  await expect(build({},async()=>records)).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('read failure rejects complete export and marks explicitly partial export',async()=>{
  const read=async()=>{throw new Error('IDB locked')};
  await expect(build({},read)).rejects.toMatchObject({code:'BACKUP_INCOMPLETE',failures:[{store:'attendance',message:'IDB locked'}]});
  const partial=await build({},read,{allowPartial:true});
  expect(partial.manifest).toMatchObject({mode:'partial',failures:[{store:'attendance',message:'IDB locked'}]});
 });
 test('both production handlers provide the durable reader and project manifest uses final payload',()=>{
  const src=fs.readFileSync(path.resolve(__dirname,'../app.js'),'utf8');
  for(const name of ['downloadBackupNow','exportData']){
    const start=src.indexOf('window.'+name+' = async function');
    expect(src.slice(start,src.indexOf('\n};',start))).toMatch(/readAttendanceRecords:\s*\(\)\s*=>\s*indexedDBService.getAll\('attendance'\)/);
  }
  const segment=src.slice(src.indexOf('async function maybeAttachProjectBackup'),src.indexOf('function attachPettyCashBackupCoverage'));
  expect(segment).toContain('attendance: exportData.data.attendance');
 });
});
