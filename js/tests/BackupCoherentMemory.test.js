import fs from 'fs';
import path from 'path';
import { buildUnifiedBackupSnapshot } from 'actual/services/UnifiedBackupBuilder.js';
const employee=id=>({id,projectId:'B',name:id});
const attendance=id=>({employeeId:id,date:'2026-12-30',projectId:'B',hoursWorked:8,updatedAt:1});
const key=id=>id+'-2026-12-30';
describe('coherent memory snapshot after durable reads',()=>{
 test('employee roster replaces arrays while reading attendance; new attendance retains its employee and project counts',async()=>{
  let live={employees:[employee('old')],attendance:{[key('old')]:attendance('old')},positions:[],leaders:[],settings:{companyName:'before'}};
  const initial={...live};
  const result=await buildUnifiedBackupSnapshot({state:initial,readMemoryAttendance:()=>live.attendance,readMemoryState:()=>live,
   readPayrollClosures:async()=>[],readAttendanceRecords:async()=>{
    live={...live,employees:[...live.employees,employee('new')],attendance:{...live.attendance,[key('new')]:attendance('new')},settings:{companyName:'after'}};
    return [];
   },attachProjectBackup:async exp=>{
    exp.data.projectBackup={counts:{employees:{total:exp.data.employees.length},attendance:{total:Object.keys(exp.data.attendance).length}}};
   }});
  expect(result.exportData.data.employees.map(e=>e.id)).toEqual(['old','new']);
  expect(Object.keys(result.exportData.data.attendance)).toEqual([key('old'),key('new')]);
  expect(result.exportData.data.settings.companyName).toBe('after');
  expect(result.manifest.counts).toMatchObject({employees:2,attendance:2});
  expect(result.exportData.data.projectBackup.counts).toMatchObject({employees:{total:2},attendance:{total:2}});
 });
 test('ordinary in-place edits during async catalog reads cannot mutate the captured backup',async()=>{
  const live={employees:[employee('old')],attendance:{[key('old')]:attendance('old')},settings:{companyName:'old'}};
  const result=await buildUnifiedBackupSnapshot({state:live,readMemoryState:()=>live,readPayrollClosures:async()=>[],readAttendanceRecords:async()=>[],
   attachProjectBackup:async exp=>{await Promise.resolve();live.employees[0].name='changed';live.attendance[key('old')].hoursWorked=99;live.settings.companyName='changed';exp.data.projectBackup={counts:{employees:{total:exp.data.employees.length}}};}});
  expect(result.exportData.data.employees[0].name).toBe('old');
  expect(result.exportData.data.attendance[key('old')].hoursWorked).toBe(8);
  expect(result.exportData.data.settings.companyName).toBe('old');
  expect(live.attendance[key('old')].hoursWorked).toBe(99);
 });
 test('both real handlers use one live memory state; project manifest reads captured payload',()=>{
  const src=fs.readFileSync(path.resolve(__dirname,'../app.js'),'utf8');
  for(const name of ['downloadBackupNow','exportData']){
   const a=src.indexOf('window.'+name+' = async function'),body=src.slice(a,src.indexOf('\n};',a));
   expect(body).toMatch(/readMemoryState:\s*\(\)\s*=>\s*state/);
   expect(body).not.toMatch(/readMemoryAttendance:/);
  }
  const helper=src.slice(src.indexOf('async function maybeAttachProjectBackup'),src.indexOf('function attachPettyCashBackupCoverage'));
  for(const field of ['employees','positions','leaders','attendance'])expect(helper).toContain(field+': exportData.data.'+field);
 });
});
