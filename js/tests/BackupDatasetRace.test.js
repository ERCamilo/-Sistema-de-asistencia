import fs from 'fs';
import path from 'path';
import { buildUnifiedBackupSnapshot } from 'actual/services/UnifiedBackupBuilder.js';
const src=fs.readFileSync(path.resolve(__dirname,'../app.js'),'utf8');
describe('backup dataset continuity',()=>{
 const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {resolve,promise};};
 test.each(['closures','cash','attendance','projects'])('dataset replacement during %s cannot emit a complete or partial backup',async phase=>{
   let generation=1; const d=deferred(), entered=deferred();
   const assertCurrent=()=>{if(generation!==1)throw new Error('Dataset changed');};
   const hold=async (name,value)=>{if(phase===name){entered.resolve();await d.promise;}return value;};
   const result=buildUnifiedBackupSnapshot({state:{employees:[{id:'old'}]},allowPartial:true,assertCurrent,
    readPayrollClosures:()=>hold('closures',[]),readPettyCash:()=>hold('cash',null),
    readAttendanceRecords:()=>hold('attendance',[{key:'new-2025-05-15',employeeId:'new',date:'2025-05-15'}]),
    readMemoryAttendance:()=>({}),attachProjectBackup:()=>hold('projects',null)});
   const rejection=expect(result).rejects.toThrow('Dataset changed');
   await entered.promise; generation=2; d.resolve(); await rejection;
 });
 test('both real entrypoints keep one current-dataset assertion through all async stages',()=>{
  for(const name of ['downloadBackupNow','exportData']){
   const start=src.indexOf('window.'+name+' = async function');const body=src.slice(start,src.indexOf('\n};',start));
   expect(body).toMatch(/const assertCurrent = captureBackupDatasetRead\(\)/);
   expect(body).toMatch(/assertCurrent,/);
   expect(body).toMatch(/await resolvePettyCashBeforeBackup[\s\S]*?assertCurrent\(\)/);
   expect(body).toMatch(/await createBackupBlob[\s\S]*?assertCurrent\(\)/);
  }
 });
});

import { bindAuthOwner, pauseOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { captureBackupDatasetRead, advanceDatasetEpoch, beginFullImportIsolation, endFullImportIsolation } from '../modules/services/PersistenceService.js';
import { announceDatasetReplaced } from '../modules/services/CrossTabDatasetGuard.js';
import { registerBackupBlobGuard, assertBackupBlobCurrent } from 'actual/services/UnifiedBackupBuilder.js';
describe('real dataset generation protects the file export',()=>{
 let uid;
 beforeEach(()=>{localStorage.clear();uid=null;bindAuthOwner(()=>uid);});
 afterEach(()=>{clearLocalOwnership();bindAuthOwner(undefined);});
 function login(next){uid=next;pauseOwner();claimLocalOwnership(next);resumeForOwner(next);}
 test('stable anonymous backup remains valid',()=>{const assertCurrent=captureBackupDatasetRead();expect(assertCurrent).not.toThrow();});
 test('A→B→A invalidates assertion even if account is A again',()=>{
  login('A');const assertCurrent=captureBackupDatasetRead();expect(assertCurrent).not.toThrow();
  login('B');login('A');expect(assertCurrent).toThrow('datos locales cambiaron');
 });
 test('same-account restore, including aborted import, invalidates ongoing export',()=>{
  login('A');const assertCurrent=captureBackupDatasetRead();
  beginFullImportIsolation();endFullImportIsolation({commit:false});expect(assertCurrent).toThrow();
  const next=captureBackupDatasetRead();advanceDatasetEpoch();expect(next).toThrow();
 });
 test('other-tab replacement invalidates assertion and an old export menu blob',()=>{
  login('A');const assertion=captureBackupDatasetRead(), blob=new Blob(['private']);
  registerBackupBlobGuard(blob,assertion);expect(()=>assertBackupBlobCurrent(blob)).not.toThrow();
  announceDatasetReplaced('full-replace');expect(()=>assertBackupBlobCurrent(blob)).toThrow();
  expect(()=>assertBackupBlobCurrent(new Blob(['unrelated']))).not.toThrow();
 });
});
