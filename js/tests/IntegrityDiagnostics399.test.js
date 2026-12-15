import {webcrypto} from 'crypto';
import {IDBFactory} from 'fake-indexeddb';
import {TextEncoder as NodeTextEncoder} from 'util';
import {createIntegrityRound,sanitizeIntegrityRound,summarizeIntegrityRounds,INTEGRITY_KEY_STORAGE} from '../modules/services/diagnostics/IntegrityDiagnostics.js';
import {createFirestoreTracker,firestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
import {validateDataIntegrity} from '../modules/services/PersistenceService.js';
import {wipeAllLocalTraces} from '../modules/services/LocalWipeService.js';
import {buildFirebaseDiagnostics} from '../modules/features/diagnostics/FirebaseDiagnosticsModel.js';
import {state} from '../modules/core/AppState.js';
import {mergeAttendanceRecords} from '../modules/features/attendance/AttendanceMerge.js';
const crypto=webcrypto;
const oldEncoder=globalThis.TextEncoder,originalClone=globalThis.structuredClone;
beforeAll(()=>{globalThis.TextEncoder=NodeTextEncoder;if(!originalClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));});
afterAll(()=>{globalThis.TextEncoder=oldEncoder;globalThis.structuredClone=originalClone;});
const storage=()=>{const data=new Map();return {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};};
const sample=(source,store,ref='private-position')=>{
 const r=createIntegrityRound(source,{crypto,storage:()=>store});
 r.fix('attendance-hours');r.sample('attendance-hours','remap','private-record',ref,'private-project','2026-11-11');
 return r;
};
test('HMAC stable across rounds, source and actions; rotate after local wipe; no raw IDs or key exported',async()=>{
 const store=storage(),a=await sample('post-mirror',store).finish(1),b=await sample('zonal-initial',store).finish(1),c=await sample('local-save',store,'another-position').finish(1);
 expect(a.fingerprintsAvailable).toBe(true);
 expect(a.samples[0].fingerprint).toBe(b.samples[0].fingerprint);
 expect(a.samples[0].fingerprint).not.toBe(c.samples[0].fingerprint);
 expect(summarizeIntegrityRounds([a,b,c])).toMatchObject({fixes:3,recurrent:1,sampledUnique:2});
 expect(JSON.stringify([a,b,c])).not.toMatch(/private-|2026-11-11|another-position/);
 const secret=store.getItem(INTEGRITY_KEY_STORAGE);expect(JSON.stringify(a)).not.toContain(secret);
 store.removeItem(INTEGRITY_KEY_STORAGE);expect((await sample('manual',store).finish(1)).samples[0].fingerprint).not.toBe(a.samples[0].fingerprint);
});
test('bounded sample, no insecure fallback or private strings when crypto unavailable',async()=>{
 const r=createIntegrityRound('private-source',{crypto:null,storage:()=>null});
 for(let i=0;i<300;i++)r.sample('attendance-hours','remove','raw'+i,'raw-ref');
 r.fix('attendance-hours',300);
 expect(await r.finish(300)).toMatchObject({source:'manual',fixes:300,omitted:300,samples:[],fingerprintsAvailable:false});
 expect(sanitizeIntegrityRound({source:'private',samples:[{category:'attendance-hours',action:'remove',fingerprint:'private'}]}).samples).toEqual([]);
});
test('retention cap and wipe prevent late samples',async()=>{
 const t=createFirestoreTracker({storage:()=>null,schedule:()=>{},now:()=>1000});
 for(let i=0;i<15;i++)t.recordIntegrityRound({at:1000+i,fixes:1,source:'manual',categories:{'attendance-hours':1},samples:[]});
 expect(t.snapshot().integrityRounds).toHaveLength(12);
 await t.clear();t.recordIntegrityRound({at:1000,fixes:1});
 expect(t.snapshot().integrityRounds).toEqual([]);
});
test('reproduces recurrent stale remote attendance with newer timestamp and unchanged repair stamp',async()=>{
 const prev={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance};
 let done;
 const published=new Promise(resolve=>{done=resolve;});
 const observed=[];
 const publish=jest.spyOn(firestoreTracker,'recordIntegrityRound').mockImplementation(round=>{
  if(round.fixes)observed.push(round);
  if(observed.some(r=>r.source==='local-load')&&observed.some(r=>r.source==='zonal-initial'))done();
 });
 try{
  state.employees=[];state.positions=[{id:'valid-position',name:'Ayudante'}];state.leaders=[];
  const record={date:'2026-11-11',employeeId:'fixture-e',updatedAt:10,hoursWorked:8,selectedPosition:'ghost-id',positionHours:[{positionId:'ghost-id',hours:8}],notes:'retain',noteUpdatedAt:12};
  const incoming=JSON.parse(JSON.stringify({row:{...record,updatedAt:20}}));
  state.attendance={row:{...record}};
  expect(await validateDataIntegrity('local-load')).toBe(2);
  expect(state.attendance.row.updatedAt).toBe(10);
  expect(await validateDataIntegrity('local-save')).toBe(0);
  state.attendance=mergeAttendanceRecords(state.attendance,incoming);
  expect(state.attendance.row.selectedPosition).toBe('ghost-id');
  expect(await validateDataIntegrity('zonal-initial')).toBe(2);
  expect(state.attendance.row.notes).toBe('retain');
  await published;
  expect(observed.sort((a,b)=>a.source.localeCompare(b.source)).map(r=>[r.source,r.categories])).toEqual([
   ['local-load',{'attendance-hours':1,'attendance-selected':1}],['zonal-initial',{'attendance-hours':1,'attendance-selected':1}]
  ]);
 }finally{publish.mockRestore();Object.assign(state,prev);}
});

test('legacy slug collision remaps only to the unique matching project',async()=>{
 const prev={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance};
 try{
  state.employees=[];state.leaders=[];
  state.positions=[{id:'pos-a',name:'Ayudante',projectId:'A'},{id:'pos-b',name:'Ayudante',projectId:'B'}];
  state.attendance={row:{employeeId:'fixture',date:'2026-11-11',projectId:'B',updatedAt:10,selectedPosition:'ayudante-1769317018450',positionHours:[{positionId:'ayudante-1769317018450',hours:8}]}};
  expect(await validateDataIntegrity('manual')).toBe(2);
  expect(state.attendance.row.selectedPosition).toBe('pos-b');
  expect(state.attendance.row.positionHours[0].positionId).toBe('pos-b');
  expect(state.attendance.row.projectId).toBe('B');
 }finally{Object.assign(state,prev);}
});
test('positive cap retains 256 samples, exact grouped count and omitted count',async()=>{
 const store=storage(),r=createIntegrityRound('local-save',{crypto,storage:()=>store});
 for(let i=0;i<300;i++)r.sample('attendance-hours','remove','record-'+i,'ref');
 r.fix('attendance-hours',300);
 const report=await r.finish(300);
 expect(report).toMatchObject({fixes:300,omitted:44,fingerprintsAvailable:true});
 expect(report.samples).toHaveLength(256);
 expect(summarizeIntegrityRounds([report]).sampledUnique).toBe(256);
});

test('pseudonymous rounds survive tracker reload in the same local database',async()=>{
 const idb=new IDBFactory(),store=storage(),now=()=>100000;
 const oldClone=globalThis.structuredClone;
 if(!oldClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
 try{
  const t=createFirestoreTracker({now,session:'first',storage:()=>idb,schedule:()=>{}});
  const round=createIntegrityRound('local-save',{now,crypto,storage:()=>store});
  round.fix('attendance-hours');round.sample('attendance-hours','remove','private-record','private-reference');
  t.recordIntegrityRound(await round.finish(1));await t.flush();
  const next=createFirestoreTracker({now,session:'second',storage:()=>idb,schedule:()=>{}});
  const again=createIntegrityRound('post-mirror',{now,crypto,storage:()=>store});
  again.fix('attendance-hours');again.sample('attendance-hours','remove','private-record','private-reference');
  next.recordIntegrityRound(await again.finish(1));
  const report=await next.report();
  expect(summarizeIntegrityRounds(report.sessions.flatMap(s=>s.integrityRounds))).toMatchObject({rounds:2,recurrent:1,sampledUnique:1});
  expect(JSON.stringify(report)).not.toMatch(/private-record|private-reference/);
 }finally{globalThis.structuredClone=oldClone;}
});

test('finishing a previously collected round after wipe never recreates the HMAC key',async()=>{
 const store=storage(),t=createFirestoreTracker({storage:()=>null,schedule:()=>{},now:()=>1000});
 const r=createIntegrityRound('local-save',{crypto,storage:()=>store,isActive:()=>t.isActive()});
 r.fix('attendance-hours');r.sample('attendance-hours','remove','record','ref');
 await t.clear();store.removeItem(INTEGRITY_KEY_STORAGE);
 expect((await r.finish(1)).samples).toEqual([]);
 expect(store.getItem(INTEGRITY_KEY_STORAGE)).toBeUndefined();
});
test('scheduler failure does not prevent the next integrity round from scheduling',()=>{
 const schedule=jest.fn().mockImplementationOnce(()=>{throw Error('timer');});
 const t=createFirestoreTracker({storage:()=>null,schedule,now:()=>1000});
 t.recordIntegrityRound({at:1000,fixes:1});t.recordIntegrityRound({at:1000,fixes:1});
 expect(schedule).toHaveBeenCalledTimes(2);
});
test('guards are aggregated only, even when passed as a sample with a valid fingerprint',async()=>{
 const r=createIntegrityRound('manual',{crypto,storage:()=>storage()});
 r.guard('guard-attendance',5);r.sample('guard-attendance','preserve','record','ref');
 expect(await r.finish(0)).toMatchObject({guards:{'guard-attendance':5},samples:[]});
 expect(sanitizeIntegrityRound({fixes:1,samples:[{category:'guard-attendance',action:'preserve',fingerprint:'a'.repeat(32)}]}).samples).toEqual([]);
});
test('guard-only validations cannot evict repair evidence',()=>{
 const t=createFirestoreTracker({storage:()=>null,schedule:()=>{},now:()=>1000});
 for(let i=0;i<3;i++)t.recordIntegrityRound({at:i,fixes:1,categories:{'attendance-hours':1},samples:[{category:'attendance-hours',action:'remap',fingerprint:'a'.repeat(32)}]});
 for(let i=0;i<20;i++)t.recordIntegrityRound({at:10+i,fixes:0,guards:{'guard-attendance':1}});
 const rounds=t.snapshot().integrityRounds;
 expect(rounds.filter(r=>r.fixes)).toHaveLength(3);
 expect(rounds.filter(r=>!r.fixes)).toHaveLength(12);
 expect(summarizeIntegrityRounds(rounds)).toMatchObject({fixes:3,recurrent:1,rounds:15});
});

test('verified wipe pauses tracker before removing secret even if a validation finishes during cleanup',async()=>{
 const idb=new IDBFactory();
 const t=createFirestoreTracker({storage:()=>idb,schedule:()=>{},now:()=>1000});
 const r=createIntegrityRound('local-save',{crypto,storage:()=>localStorage,isActive:t.isActive});
 r.fix('attendance-hours');r.sample('attendance-hours','remove','fixture','ref');
 localStorage.setItem(INTEGRITY_KEY_STORAGE,'b'.repeat(64));
 const result=await wipeAllLocalTraces({
  beginWipe:()=>{},purgePendingCloudWrites:async()=>true,clearFirestoreTracking:t.clear,
  clearMainStorage:()=>true,clearIndexedDB:async()=>{await r.finish(1);return true;},
  clearVoiceStorage:async()=>true,clearOwnership:()=>{}
 });
 expect(result.ok).toBe(true);
 expect(localStorage.getItem(INTEGRITY_KEY_STORAGE)).toBeNull();
 expect(t.isActive()).toBe(false);
});
test('unverifiable diagnostic wipe still removes integrity secret and pauses tracker',async()=>{
 const t=createFirestoreTracker({storage:()=>null,schedule:()=>{},now:()=>1000});
 const r=createIntegrityRound('local-save',{crypto,storage:()=>localStorage,isActive:t.isActive});
 r.fix('attendance-hours');r.sample('attendance-hours','remove','fixture','ref');
 localStorage.setItem(INTEGRITY_KEY_STORAGE,'b'.repeat(64));
 const result=await wipeAllLocalTraces({
  beginWipe:()=>{},purgePendingCloudWrites:async()=>true,clearFirestoreTracking:t.clear,
  clearMainStorage:()=>true,clearIndexedDB:async()=>{await r.finish(1);return true;},
  clearVoiceStorage:async()=>true,clearOwnership:()=>{}
 });
 expect(result.ok).toBe(false);
 expect(result.errors).toContainEqual({step:'clear-firestore-tracking',error:'reported-false'});
 expect(localStorage.getItem(INTEGRITY_KEY_STORAGE)).toBeNull();
 expect(t.isActive()).toBe(false);
});
test('panel aggregates both partitions, not just latest 12 rounds',()=>{
 const t=createFirestoreTracker({storage:()=>null,schedule:()=>{},now:()=>1000});
 t.recordIntegrityRound({at:1,fixes:1,categories:{'attendance-hours':1},samples:[{category:'attendance-hours',action:'remap',fingerprint:'a'.repeat(32)}]});
 t.recordIntegrityRound({at:2,fixes:1,categories:{'attendance-hours':1},samples:[{category:'attendance-hours',action:'remap',fingerprint:'a'.repeat(32)}]});
 for(let i=0;i<20;i++)t.recordIntegrityRound({at:10+i,guards:{'guard-attendance':1}});
 expect(buildFirebaseDiagnostics({sessions:[t.snapshot()]},'today','reads',1000).integrity).toMatchObject({rounds:14,fixes:2,recurrent:1,guards:{'guard-attendance':12}});
});
