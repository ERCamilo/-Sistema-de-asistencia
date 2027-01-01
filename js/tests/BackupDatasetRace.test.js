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

describe('offline backup must retain the actual local dataset owner',()=>{
 let uid;
 beforeEach(()=>{localStorage.clear();uid='A';claimLocalOwnership('A');bindAuthOwner(()=>uid);resumeForOwner('A');uid=null;pauseOwner();});
 afterEach(()=>{clearLocalOwnership();bindAuthOwner(undefined);});
 test('stable interrupted authenticated dataset remains exportable',()=>{
  expect(captureBackupDatasetRead()).not.toThrow();
 });
 test('stable detached dataset loaded before authentication remains exportable',()=>{
  bindAuthOwner(()=>null);expect(captureBackupDatasetRead()).not.toThrow();
 });
 test.each(['B',null])('already stale owner %s blocks before any backup IO',async next=>{
  if(next)claimLocalOwnership(next);else clearLocalOwnership();
  const readPayrollClosures=jest.fn(async()=>[]);
  await expect(buildUnifiedBackupSnapshot({assertCurrent:captureBackupDatasetRead(),readPayrollClosures})).rejects.toThrow('datos locales cambiaron');
  expect(readPayrollClosures).not.toHaveBeenCalled();
 });
 test('cross-tab owner changes A→B→A before capture do not bless stale memory',()=>{
  claimLocalOwnership('B');claimLocalOwnership('A');
  expect(captureBackupDatasetRead()).toThrow('datos locales cambiaron');
 });
 test('cross-tab owner changes A→B→A during read invalidate exports and cached menu',async()=>{
  const assertCurrent=captureBackupDatasetRead(), blob=new Blob(['private']);
  registerBackupBlobGuard(blob,assertCurrent);
  await expect(buildUnifiedBackupSnapshot({assertCurrent,readPayrollClosures:async()=>{
   claimLocalOwnership('B');claimLocalOwnership('A');return [];
  }})).rejects.toThrow('datos locales cambiaron');
  expect(()=>assertBackupBlobCurrent(blob)).toThrow('datos locales cambiaron');
 });
 test('same owner claim does not prevent legitimate local backup',()=>{
  claimLocalOwnership('A');expect(captureBackupDatasetRead()).not.toThrow();
 });
 test('validated new session can capture the new owner dataset',()=>{
  claimLocalOwnership('B');uid='B';resumeForOwner('B');expect(captureBackupDatasetRead()).not.toThrow();
 });
});

describe('owner revision must not block original claim or wipe under quota pressure',()=>{
 let uid, spy;
 const ownerKey='asistencia_local_owner_uid';
 const revisionKey='asistencia_local_owner_revision_v1';
 beforeEach(()=>{localStorage.clear();uid='A';claimLocalOwnership('A');bindAuthOwner(()=>uid);resumeForOwner('A');uid=null;pauseOwner();});
 afterEach(()=>{spy?.mockRestore();clearLocalOwnership();bindAuthOwner(undefined);});
 const failRevision=()=>{
  const native=Storage.prototype.setItem;
  spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
   if(key===revisionKey)throw new DOMException('quota reached','QuotaExceededError');
   return native.call(this,key,value);
  });
 };
 test('quota on backup revision does not prevent changing the owner',()=>{
  failRevision();claimLocalOwnership('B');
  expect(localStorage.getItem(ownerKey)).toBe('B');
  expect(captureBackupDatasetRead()).toThrow('datos locales cambiaron');
 });
 test('quota on backup revision does not prevent clearing the owner during wipe',()=>{
  failRevision();clearLocalOwnership();
  expect(localStorage.getItem(ownerKey)).toBeNull();
  expect(captureBackupDatasetRead()).toThrow('datos locales cambiaron');
 });
 test('quota during A→B→A invalidates old guard even after owner returns',()=>{
  const original=captureBackupDatasetRead();
  failRevision();claimLocalOwnership('B');claimLocalOwnership('A');
  expect(localStorage.getItem(ownerKey)).toBe('A');
  expect(original).toThrow('datos locales cambiaron');
  expect(captureBackupDatasetRead()).toThrow('datos locales cambiaron');
 });
 test('legacy owner without a revision is not allowed if storage cannot establish revision',()=>{
  localStorage.removeItem(revisionKey);failRevision();bindAuthOwner(()=>null);
  expect(captureBackupDatasetRead()).toThrow('datos locales cambiaron');
 });
 test('legacy owner and anonymous under normal storage can establish a stable revision',()=>{
  localStorage.removeItem(revisionKey);bindAuthOwner(()=>null);
  expect(captureBackupDatasetRead()).not.toThrow();
  expect(localStorage.getItem(revisionKey)).toBeTruthy();
  localStorage.clear();bindAuthOwner(()=>null);
  expect(captureBackupDatasetRead()).not.toThrow();
  expect(localStorage.getItem(revisionKey)).toBeTruthy();
 });
});

describe('same-owner dataset replacement must not be blessed when backup begins before storage event',()=>{
 let uid;
 beforeEach(()=>{localStorage.clear();uid='A';claimLocalOwnership('A');bindAuthOwner(()=>uid);resumeForOwner('A');});
 afterEach(()=>{clearLocalOwnership();bindAuthOwner(undefined);});
 test('replacement marker already changed before capture rejects backup',async()=>{
  announceDatasetReplaced('full-replace');
  const readPayrollClosures=jest.fn(async()=>[]);
  await expect(buildUnifiedBackupSnapshot({assertCurrent:captureBackupDatasetRead(),readPayrollClosures})).rejects.toThrow('datos locales cambiaron');
  expect(readPayrollClosures).not.toHaveBeenCalled();
 });
 test('same owner reconnect cannot bless an already replaced dataset',()=>{
  uid=null;pauseOwner();announceDatasetReplaced('full-replace');uid='A';resumeForOwner('A');
  expect(captureBackupDatasetRead()).toThrow('datos locales cambiaron');
 });
 test('own committed replacement allows a later new backup but invalidates prior one',()=>{
  const old=captureBackupDatasetRead();advanceDatasetEpoch();
  expect(old).toThrow('datos locales cambiaron');
  expect(captureBackupDatasetRead()).not.toThrow();
 });
});

describe('quota on cross-tab replacement marker cannot certify stale backups',()=>{
 const key='asistencia_dataset_replaced_v1';
 let spy;
 afterEach(()=>{spy?.mockRestore();localStorage.clear();bindAuthOwner(undefined);});
 function independentTab(uid){
  let tab; jest.isolateModules(()=>{
   const owner=require('../modules/services/OutboxOwner.js');
   const marker=require('../modules/services/CrossTabDatasetGuard.js');
   owner.bindAuthOwner(()=>uid);
   if(uid)owner.resumeForOwner(uid);
   tab={owner,marker};
  });return tab;
 }
 function failMarker(){
  const native=Storage.prototype.setItem;
  spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(k,value){
   if(k===key)throw new DOMException('quota reached','QuotaExceededError');
   return native.call(this,k,value);
  });
 }
 test('independent tabs A and B sharing one account reject in-flight and new backups when replacement publication fails',()=>{
  localStorage.clear();claimLocalOwnership('A');
  const a=independentTab('A'), b=independentTab('A');
  const old=a.owner.captureBackupDatasetGeneration();
  expect(old()).toBe(true);
  failMarker();
  expect(b.marker.announceDatasetReplaced('full-replace')).toBe(false);
  expect(localStorage.getItem(key)).toBeNull();
  expect(old()).toBe(false);
  expect(a.owner.captureBackupDatasetGeneration()()).toBe(false);
  expect(b.owner.captureBackupDatasetGeneration()()).toBe(false);
 });
 test('missing marker cannot authorize backup if storage quota prevents initialization',()=>{
  localStorage.clear();failMarker();
  const a=independentTab(null);
  expect(a.owner.captureBackupDatasetGeneration()()).toBe(false);
 });
 test('normal anonymous and detached startup establish marker and can export',()=>{
  localStorage.clear();
  const a=independentTab(null);
  expect(a.owner.captureBackupDatasetGeneration()()).toBe(true);
  expect(localStorage.getItem(key)).toBeTruthy();
  localStorage.clear();claimLocalOwnership('A');
  const b=independentTab(null);
  expect(b.owner.captureBackupDatasetGeneration()()).toBe(true);
  expect(localStorage.getItem(key)).toBeTruthy();
 });
 test('own successful replacement invalidates old assertion while next one is valid',()=>{
  localStorage.clear();bindAuthOwner(()=>null);
  const old=captureBackupDatasetRead();advanceDatasetEpoch();
  expect(old).toThrow();expect(captureBackupDatasetRead()).not.toThrow();
 });
 test('removal of known marker triggers stale-tab reload callback',()=>{
  localStorage.clear();const a=independentTab(null);
  const win=new EventTarget(), onReplaced=jest.fn();const off=a.marker.installCrossTabDatasetGuard({win,onReplaced});
  const old=JSON.stringify({at:1,tab:'other',reason:'full-replace',nonce:'old'});
  try{
   win.dispatchEvent(Object.assign(new Event('storage'),{key,newValue:null,oldValue:old}));
   expect(onReplaced).toHaveBeenCalledTimes(1);
  }finally{off();}
 });
});

test('pending replacement pauses old tab without reloading until durable completion',()=>{
 const {installCrossTabDatasetGuard,DATASET_REPLACED_LS_KEY}=require('../modules/services/CrossTabDatasetGuard.js');
 const win=new EventTarget(), onReplacing=jest.fn(), onReplaced=jest.fn();
 const off=installCrossTabDatasetGuard({win,onReplacing,onReplaced});
 const signal=reason=>win.dispatchEvent(Object.assign(new Event('storage'),{key:DATASET_REPLACED_LS_KEY,newValue:JSON.stringify({at:1,tab:'other-tab',nonce:'n',reason})}));
 try{
  signal('replace-in-progress');expect(onReplacing).toHaveBeenCalledTimes(1);expect(onReplaced).not.toHaveBeenCalled();
  signal('full-replace');expect(onReplaced).toHaveBeenCalledTimes(1);
 }finally{off();}
});
