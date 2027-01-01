import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { replaceLocalWithCloud } from '../modules/services/DataOps.js';
import { bindAuthOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { DATASET_REPLACED_LS_KEY } from '../modules/services/CrossTabDatasetGuard.js';
import { state, stateManager } from '../modules/core/AppState.js';
if (!globalThis.structuredClone) globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
const old={key:'old-2025-05-15',employeeId:'old',date:'2025-05-15',hoursWorked:8,present:true};
const fresh={key:'new-2025-05-15',employeeId:'new',date:'2025-05-15',hoursWorked:4,present:true};
function independentOwner(){
 let owner; jest.isolateModules(()=>{owner=require('../modules/services/OutboxOwner.js');owner.bindAuthOwner(()=> 'A');owner.resumeForOwner('A');});return owner;
}
describe('cloud replacement must invalidate concurrent file backups',()=>{
 let db,saved;
 beforeEach(async()=>{
  saved={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance,settings:state.settings};
  localStorage.clear();claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
  db=new IndexedDBService('backup-cloud-replace-'+Math.random());await db.init();await db.update('attendance',old);
 });
 afterEach(()=>{db.db.close();stateManager.silentSetState(saved);clearLocalOwnership();bindAuthOwner(undefined);});
 const deps=()=>({fetchFullState:async()=>({settings:{schemaVersion:0},employees:[{id:'new',name:'New',number:'2'}]}),
  fetchAllAttendance:async()=>({[fresh.key]:fresh}),wipeLocal:async (_current,cloudDownloadToken)=>{await db.clear('attendance',{cloudDownloadToken});return {ok:true,errors:[]};},
  persistState:async (raw,replacementGuard,cloudDownloadToken)=>db.saveState(raw,{clearFirst:true,entityScope:{enabled:false},replacementGuard,cloudDownloadToken}),reload:jest.fn(),endWipe:jest.fn()});
 test('other tab with old memory, and tab loading mid-wipe, cannot mix new durable attendance',async()=>{
  const a=independentOwner(), oldGuard=a.captureBackupDatasetGeneration();
  const d=deps();let during, newlyBound;
  const realWipe=d.wipeLocal;
  d.wipeLocal=async(...args)=>{
   during=oldGuard(); newlyBound=independentOwner().captureBackupDatasetGeneration()();
   return realWipe(...args);
  };
  expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
  expect(during).toBe(false);expect(newlyBound).toBe(false);
  expect(oldGuard()).toBe(false);expect(a.captureBackupDatasetGeneration()()).toBe(false);
  expect(independentOwner().captureBackupDatasetGeneration()()).toBe(true);
  expect((await db.getAll('attendance')).map(x=>x.key)).toEqual([fresh.key]);
 });
 test('remote fetch failure leaves marker and durable state unchanged',async()=>{
  const before=localStorage.getItem(DATASET_REPLACED_LS_KEY), d=deps();d.fetchFullState=async()=>null;
  expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'no-cloud-data'});
  expect(localStorage.getItem(DATASET_REPLACED_LS_KEY)).toBe(before);
  expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
 });
 test('replacement marker publication failure aborts before destructive wipe',async()=>{
  const d=deps();d.wipeLocal=jest.fn(d.wipeLocal);
  const native=Storage.prototype.setItem;const spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(k,v){
   if(k===DATASET_REPLACED_LS_KEY)throw new DOMException('quota reached','QuotaExceededError');return native.call(this,k,v);
  });
  try{
   expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false});
   expect(d.wipeLocal).not.toHaveBeenCalled();
   expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
  }finally{spy.mockRestore();}
 });
});

test('a destructive persistence failure retains the failed replacement fence on reload',async()=>{
 localStorage.clear();claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
 const d={fetchFullState:async()=>({settings:{schemaVersion:0}}),fetchAllAttendance:async()=>({}),
  wipeLocal:async()=>({ok:true,errors:[]}),persistState:async()=>{throw Error('IDB failed')},endWipe:jest.fn(),reload:jest.fn()};
 expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'apply-failed'});
 expect(d.reload).toHaveBeenCalledTimes(1);
 expect(independentOwner().captureBackupDatasetGeneration()()).toBe(false);
});

describe('replacement fence ownership and recovery across tabs',()=>{
 let spy, originalLocks;
 const base=()=>({fetchFullState:async()=>({settings:{schemaVersion:0}}),fetchAllAttendance:async()=>({}),
  wipeLocal:jest.fn(async()=>({ok:true,errors:[]})),persistState:jest.fn(async()=>{}),endWipe:jest.fn(),reload:jest.fn()});
 beforeEach(()=>{
  localStorage.clear();claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
  originalLocks=Object.getOwnPropertyDescriptor(navigator,'locks');
  const locked=new Set();
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(name,opts,fn)=>{
   if(locked.has(name))return fn(null);
   locked.add(name);try{return await fn({name,mode:'exclusive'});}finally{locked.delete(name);}
  }}});
 });
 afterEach(()=>{
  spy?.mockRestore();spy=null;
  if(originalLocks)Object.defineProperty(navigator,'locks',originalLocks);else delete navigator.locks;
  clearLocalOwnership();bindAuthOwner(undefined);
 });
 test('failed destructive replacement with quota cannot be blessed by reload; successful retry releases fence',async()=>{
  const d=base(), native=Storage.prototype.setItem;
  d.persistState=async()=>{
   spy=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(k,v){
    if(k===DATASET_REPLACED_LS_KEY)throw new DOMException('quota reached','QuotaExceededError');return native.call(this,k,v);
   });
   throw Error('IDB failure');
  };
  expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'apply-failed'});
  expect(d.reload).toHaveBeenCalledTimes(1);
  // Quota later resolves, but a reload must not initialize a ready marker.
  spy.mockRestore();spy=null;
  expect(independentOwner().captureBackupDatasetGeneration()()).toBe(false);
  expect(await replaceLocalWithCloud(base())).toMatchObject({ok:true});
  expect(independentOwner().captureBackupDatasetGeneration()()).toBe(true);
 });
 test('concurrent destructive replacement is rejected before wipe, including when first is awaiting persistence',async()=>{
  let proceed,entered;const gate=new Promise(r=>proceed=r);const atPersist=new Promise(r=>entered=r);
  const one=base();one.persistState=async()=>{entered();await gate;};
  const first=replaceLocalWithCloud(one);await atPersist;
  const second=base();const result=await replaceLocalWithCloud(second);
  try{
   expect(result).toMatchObject({ok:false,reason:'dataset-replacement-busy'});
   expect(second.wipeLocal).not.toHaveBeenCalled();
   expect(independentOwner().captureBackupDatasetGeneration()()).toBe(false);
  }finally{proceed();await first;}
  expect(independentOwner().captureBackupDatasetGeneration()()).toBe(true);
 });
 test('generic dataset announce may not release a pending replacement owned by another operation',async()=>{
  const {announceDatasetReplaced}=require('../modules/services/CrossTabDatasetGuard.js');
  const d=base();
  d.persistState=async()=>{
   expect(announceDatasetReplaced('full-replace')).toBe(false);
   expect(independentOwner().captureBackupDatasetGeneration()()).toBe(false);
  };
  expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
 });
 test('browser without cross-tab exclusive lock aborts without destructive action',async()=>{
  Object.defineProperty(navigator,'locks',{configurable:true,value:undefined});
  const d=base();
  expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'dataset-lock-unavailable'});
  expect(d.wipeLocal).not.toHaveBeenCalled();
 });
});
