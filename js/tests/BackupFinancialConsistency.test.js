import { buildUnifiedBackupSnapshot } from 'actual/services/UnifiedBackupBuilder.js';
const a={id:'A',loans:[{id:'L',payments:[]}]};
const payment={id:'P',amount:45,payrollClosureId:'C'};
const closure={id:'C',status:'closed',paymentRefs:[{employeeId:'A',loanId:'L',paymentId:'P'}]};
const build=(readMemoryState,readPayrollClosures,extra={})=>buildUnifiedBackupSnapshot({readMemoryState,readPayrollClosures,readAttendanceRecords:async()=>[],...extra});
describe('financial consistency of manual backup spanning awaited reads',()=>{
 test('closure & loan payment completed between reads cannot produce a complete backup with missing closure',async()=>{
  let state={employees:[a]},closures=[];
  const result=build(()=>state,async()=>closures,{allowPartial:true,readPettyCash:async()=>{
    state={employees:[{...a,loans:[{id:'L',payments:[payment]}]}]};
    closures=[closure];return null;
  }});
  await expect(result).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('closure cancellation/mutation after memory snapshot cannot be certified as unchanged',async()=>{
  let closures=[closure];
  const result=build(()=>({employees:[{...a,loans:[{id:'L',payments:[payment]}]}]}),async()=>closures,{
   attachProjectBackup:async()=>{closures=[{...closure,status:'voided'}];}
  });
  await expect(result).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('financial edit without closure during load cannot be mixed with a stale durable snapshot',async()=>{
  let state={employees:[a]};
  const result=build(()=>state,async()=>[],{readAttendanceRecords:async()=>{state={employees:[{...a,loans:[{id:'L',payments:[{id:'manual',amount:30}]}]}]};return [];}});
  await expect(result).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('verification read failure is not allowed to emit a partial or complete backup',async()=>{
  let calls=0;
  await expect(build(()=>({employees:[a]}),async()=>{if(++calls===1)return [];throw Error('IO failed');},{allowPartial:true})).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('unchanged legacy orphan payment is preserved and ordinary employee creation is allowed',async()=>{
  const historic={...a,loans:[{id:'L',payments:[payment]}]};
  let state={employees:[historic]};
  const result=await build(()=>state,async()=>[],{readAttendanceRecords:async()=>{state={employees:[historic,{id:'B',loans:[],bonuses:[],deductions:[],advances:[]}]};return [];}});
  expect(result.mode).toBe('complete');
  expect(result.exportData.data.employees).toHaveLength(2);
  expect(result.exportData.data.employees[0]).toEqual(historic);
 });
});
