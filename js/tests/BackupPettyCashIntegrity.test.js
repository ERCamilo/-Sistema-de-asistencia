import fs from 'fs';
import path from 'path';
import { buildUnifiedBackupSnapshot, resolvePettyCashBackupChoice } from 'actual/services/UnifiedBackupBuilder.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
const cash={projects:[{id:'P'}],periods:[{id:'a'},{id:'b'}],movements:[{id:'M',periodId:'a',amount:20}]};
const cover=(mode='partial-remote',uid='u')=>({mode,uid,catalogSynced:true,coveredPeriodIds:mode==='verified-complete'?['a','b']:['a'],missingPeriodIds:mode==='verified-complete'?[]:['b'],missingPeriodCount:mode==='verified-complete'?0:1});
const build=(readPettyCashCoverage,extra={})=>buildUnifiedBackupSnapshot({readPayrollClosures:async()=>[],readPettyCash:async()=>cash,readPettyCashCoverage,...extra});
describe('strict durable cash backup and coverage as-of the same read',()=>{
 test.each(['pettyCashProjects','pettyCashPeriods','pettyCashMovements'])('failure reading %s blocks strict but leaves tolerant callers unchanged',async store=>{
  const spy=jest.spyOn(indexedDBService,'getAll').mockImplementation(async name=>{if(name===store)throw Error('IDB failed');return [];});
  try{
   await expect(PettyCashStore.loadLocal({strict:true})).rejects.toThrow('IDB failed');
   await expect(PettyCashStore.loadLocal()).resolves.toEqual({projects:[],periods:[],movements:[]});
  }finally{spy.mockRestore();}
 });
 test('invalid durable response cannot become a successful empty store',async()=>{
  const spy=jest.spyOn(indexedDBService,'getAll').mockResolvedValue(null);
  try{await expect(PettyCashStore.loadLocal({strict:true})).rejects.toThrow();}finally{spy.mockRestore();}
 });
 test('coverage advances while loading cash; stale data must never be called verified complete',async()=>{
  let c=cover();
  await expect(build(()=>c,{readPettyCash:async()=>{c=cover('verified-complete');return cash;}})).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('coverage advances during awaited attendance after stale cash read',async()=>{
  let c=cover();
  await expect(build(()=>c,{readAttendanceRecords:async()=>{c=cover('verified-complete');return [];}})).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('verified coverage must match durable period identities',async()=>{
  await expect(build(()=>cover('verified-complete'),{readPettyCash:async()=>({...cash,periods:[{id:'a'}]})})).rejects.toMatchObject({code:'BACKUP_INCOMPLETE'});
 });
 test('stable verified coverage uses captured metadata and stable signed-in missing periods are explicitly partial',async()=>{
  const good=await build(()=>cover('verified-complete'));
  expect(good.mode).toBe('complete');
  expect(good.exportData.data.pettyCashCoverage).toMatchObject({mode:'verified-complete',coveredPeriodIds:['a','b']});
  const partial=await build(()=>cover());
  expect(partial.mode).toBe('partial');
  expect(partial.manifest.mode).toBe('partial');
  expect(partial.exportData.data.pettyCashCoverage).toMatchObject({missingPeriodIds:['b']});
 });
 test('stable signed-out local cash remains recoverable',async()=>{
  const r=await build(()=>({...cover('local-only',null),catalogSynced:false}));
  expect(r.mode).toBe('complete');expect(r.exportData.data.pettyCash).toEqual(cash);
 });
 test('explicit partial choice updates inner manifest, not just the filename',async()=>{
  const snapshot={mode:'complete',exportData:{data:{pettyCash:cash,pettyCashCoverage:cover()},backupManifest:{mode:'complete'}}};
  const out=await resolvePettyCashBackupChoice({snapshot,hasSession:true,promptChoice:async()=> 'partial'});
  expect(out.mode).toBe('partial');expect(out.exportData.backupManifest.mode).toBe('partial');
 });
 test('both real handlers select strict reading and captured coverage',()=>{
  const src=fs.readFileSync(path.resolve(__dirname,'../app.js'),'utf8');
  for(const name of ['downloadBackupNow','exportData']){
   const a=src.indexOf('window.'+name+' = async function'),body=src.slice(a,src.indexOf('\n};',a));
   expect(body).toMatch(/PettyCashStore.loadLocal\(\{\s*strict:\s*true\s*\}\)/);
   expect(body).toMatch(/readPettyCashCoverage:/);
  }
 });
});
