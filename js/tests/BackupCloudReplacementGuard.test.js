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
  fetchAllAttendance:async()=>({[fresh.key]:fresh}),wipeLocal:async()=>{await db.clear('attendance');return {ok:true,errors:[]};},
  persistState:async raw=>db.saveState(raw,{clearFirst:true,entityScope:{enabled:false}}),reload:jest.fn(),endWipe:jest.fn()});
 test('other tab with old memory, and tab loading mid-wipe, cannot mix new durable attendance',async()=>{
  const a=independentOwner(), oldGuard=a.captureBackupDatasetGeneration();
  const d=deps();let during, newlyBound;
  const realWipe=d.wipeLocal;
  d.wipeLocal=async()=>{
   during=oldGuard(); newlyBound=independentOwner().captureBackupDatasetGeneration()();
   return realWipe();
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
