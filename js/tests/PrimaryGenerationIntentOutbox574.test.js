import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { indexedDBService as boundary } from '../modules/services/IndexedDBService.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import { auth } from '../modules/data/firebase.js';
import { MainSyncStore } from 'actual/services/MainSyncStore.js';
import { claimLocalOwnership, clearLocalOwnership } from 'actual/services/LocalDataOwner.js';
import { createPrimaryDeviceAdmission } from 'actual/services/PrimaryDeviceAdmission.js';
import { createPrimaryGenerationIntentOutbox } from 'actual/services/PrimaryGenerationIntentOutbox.js';
import { PRIMARY_GENERATION_INTENT_KIND } from 'actual/services/PrimaryGenerationIntentKind.js';

if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
const owner='A',OUTBOX='mainSyncOutbox',date='2026-12-05';
let db,peer,admission,token,queue,other;
const body=(hours=8)=>({kind:'daily',dateKey:date,records:{fixture:{employeeId:'e',hoursWorked:hours}},scope:null,ts:123,status:'pending'});
const guards=()=>({hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,
 saveMirror:jest.fn(async()=>true),saveDaily:jest.fn(async()=>true),saveDailyBatch:jest.fn(async()=>true),saveEntities:jest.fn(async()=>true),
 saveSettings:jest.fn(async()=>true),saveLoanLedger:jest.fn(async()=>true),savePayrollEmployees:jest.fn(async()=>true),
 savePayrollClosure:jest.fn(async()=>true),savePayrollRecoveredClosure:jest.fn(async()=>true),deleteEntity:jest.fn(async()=>true),onCloudResult:jest.fn()});
beforeEach(async()=>{
 localStorage.clear();auth.currentUser={uid:owner};claimLocalOwnership(owner);
 MainSyncStore.bindAuthOwner(()=>auth.currentUser?.uid);expect(MainSyncStore.resumeForOwner(owner)).toBe(true);
 admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser,authService:FirebaseService});
 token=admission.capture();expect(token).toBeTruthy();
 db=new IndexedDBService('primary-protected-outbox-'+Math.random());await db.init();
 peer=new IndexedDBService(db.dbName);await peer.init();
 for(const name of ['getAll','update','delete','clear','atomicMutate','clearMainQueueForDataOperation'])
    boundary[name]=jest.fn((...args)=>db[name](...args));
 boundary.readMainQueueIndex=jest.fn((...args)=>db.readMainQueueIndex(...args));
 boundary.coalesceMainQueue=jest.fn((...args)=>db.coalesceMainQueue(...args));
 queue=createPrimaryGenerationIntentOutbox({service:db,admission});
 other=createPrimaryGenerationIntentOutbox({service:peer,admission});
});
afterEach(()=>{
 jest.restoreAllMocks();MainSyncStore.bumpGeneration();db.db.close();peer.db.close();
 auth.currentUser=null;clearLocalOwnership();localStorage.clear();
});
function rawFixturePut(row){
 return new Promise((resolve,reject)=>{
   const tx=db.db.transaction([OUTBOX],'readwrite'),request=tx.objectStore(OUTBOX).put(row);
   tx.oncomplete=()=>resolve(request.result);tx.onabort=()=>reject(tx.error||Error('fixture abort'));
 });
}
function captured(entry=body(),intentId='intent-example',binding){
 return queue.capture({token,entry,intentId,binding});
}
async function add(entry=body(),intentId='intent-example'){
 return queue.append(captured(entry,intentId));
}
test('an absent or forged generation binding is stored as unverified, with immutable original payload',async()=>{
 const input=body(8),handle=captured(input,'intent-example',{verified:true,generation:'legacy',ownerUid:owner});
 input.records.fixture.hoursWorked=99;
 const result=await queue.append(handle);
 expect(result).toMatchObject({ok:true,committed:true,duplicate:false,intentId:'intent-example'});
 const rows=await db.getAll(OUTBOX);
 expect(rows).toHaveLength(1);
 expect(rows[0]).toMatchObject({kind:PRIMARY_GENERATION_INTENT_KIND,ownerUid:owner,status:'pending',originalKind:'daily',
    originalEntry:{records:{fixture:{hoursWorked:8}},dateKey:date},
    primaryIntent:{state:'unverified',intentId:'intent-example',generation:null,ownerUid:owner,ownerRevision:token.identity.ownerRevision,datasetRevision:token.identity.datasetRevision}});
});
test('same intent ID and exact original input across independent connections is idempotent',async()=>{
 const one=captured(body(),'intent-same'),two=other.capture({token,entry:body(),intentId:'intent-same'});
 const results=await Promise.all([queue.append(one),other.append(two)]);
 expect(results.filter(r=>r.duplicate)).toHaveLength(1);
 expect((await db.getAll(OUTBOX)).length).toBe(1);
});
test('a reused ID with a distinct payload or another kind cannot overwrite the original',async()=>{
 await add(body(8),'intent-original');
 const before=await db.getAll(OUTBOX);
 for(const entry of [body(9),{kind:'settings',settings:{x:1},ts:123,status:'pending'}]){
  const h=other.capture({token,entry,intentId:'intent-original'});
  await expect(other.append(h)).rejects.toMatchObject({code:'primary-intent-id-conflict'});
 }
 expect(await db.getAll(OUTBOX)).toEqual(before);
});
test('distinct same-day intents remain separate and legacy consolidation cannot retire either',async()=>{
 await add(body(8),'intent-a');await add(body(9),'intent-b');
 await MainSyncStore.enqueueDaily(date,{fixture:{hoursWorked:10}},null);
 await MainSyncStore.enqueueDaily(date,{fixture:{hoursWorked:11}},null);
 const rows=await db.getAll(OUTBOX);
 expect(rows.filter(row=>row.kind===PRIMARY_GENERATION_INTENT_KIND).map(row=>row.originalEntry.records.fixture.hoursWorked)).toEqual([8,9]);
 expect(rows.filter(row=>row.kind==='daily').map(row=>row.records.fixture.hoursWorked)).toEqual([11]);
});
test('a same-UID user replacement before append cannot stamp the old input into the new session',async()=>{
 const handle=captured(body());auth.currentUser={uid:owner};
 await expect(queue.append(handle)).rejects.toMatchObject({code:'primary-intent-context-changed'});
 expect(await db.getAll(OUTBOX)).toEqual([]);
});
test('legacy flush sends only ordinary work, keeps protected pending visible, and protects daily tombstone dates',async()=>{
 await add(body(),'intent-protected');
 await MainSyncStore.enqueueDaily('2026-12-06',{fixture:{hoursWorked:2}},null);
 const g=guards();await MainSyncStore.flush(g);
 expect(g.saveDaily).toHaveBeenCalledTimes(1);expect(g.saveDaily.mock.calls[0][0]).toBe('2026-12-06');
 expect(g.onCloudResult).toHaveBeenCalledTimes(1);
 expect(await MainSyncStore.pendingCount()).toBe(1);
 expect([...await MainSyncStore.getUnconfirmedDailyDateKeys()]).toEqual([date]);
 expect(await db.getAll(OUTBOX)).toEqual([expect.objectContaining({kind:PRIMARY_GENERATION_INTENT_KIND,primaryIntent:{...captured(body(),'intent-temp').stamp,intentId:'intent-protected'}})]);
});
test('a protected ordinary-kind lookalike is neither coalesced, sent, nor discarded',async()=>{
 await rawFixturePut({ownerUid:owner,kind:'daily',dateKey:date,records:{fixture:{hoursWorked:4}},status:'pending',ts:1,primaryIntent:{malformed:true}});
 await MainSyncStore.enqueueDaily(date,{fixture:{hoursWorked:6}},null);
 let rows=await db.getAll(OUTBOX);
 expect(rows.filter(r=>r.primaryIntent)).toHaveLength(1);
 const g=guards();await MainSyncStore.flush(g);
 expect(g.saveDaily).toHaveBeenCalledTimes(1);
 rows=await db.getAll(OUTBOX);expect(rows).toHaveLength(1);expect(rows[0].primaryIntent).toEqual({malformed:true});
 expect(await db.mainQueueDestructionAllowed()).toBe(false);
});
test('the shared outbox clear and explicit generic all-store clear cannot silently delete a protected intent',async()=>{
 await add();
 await db.update(OUTBOX,{kind:'daily',ownerUid:owner,status:'pending',dateKey:'2026-12-06',ts:999});
 await db.update('settings',{key:'fictional-other',value:123});
 const before=await db.getAll(OUTBOX);
 expect(await db.clear(OUTBOX)).toBe(false);expect(await db.getAll(OUTBOX)).toEqual(before);
 expect(await MainSyncStore.clearAll()).toBe(false);expect(await db.getAll(OUTBOX)).toEqual(before);
 expect(await db.clearAll()).toBe(false);expect(await db.get('settings','fictional-other')).toEqual({key:'fictional-other',value:123});
 const protectedRow=before.find(r=>r.kind===PRIMARY_GENERATION_INTENT_KIND);
 expect(await db.delete(OUTBOX,protectedRow.key)).toBe(false);
 expect(await db.getAll(OUTBOX)).toEqual(before);
});
test('malformed protected attendance date must not authorize tombstone cleanup',async()=>{
 await rawFixturePut({ownerUid:owner,kind:PRIMARY_GENERATION_INTENT_KIND,originalKind:'daily',originalEntry:{kind:'daily'},status:'pending',ts:1,primaryIntent:{}});
 await expect(MainSyncStore.getUnconfirmedDailyDateKeys()).rejects.toThrow();
 expect((await db.getAll(OUTBOX))).toHaveLength(1);
});

test('concurrent reuse of one intent ID for distinct payloads commits exactly one original',async()=>{
 const h1=captured(body(8),'intent-race'),h2=other.capture({token,entry:body(9),intentId:'intent-race'});
 const outcomes=await Promise.allSettled([queue.append(h1),other.append(h2)]);
 expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 expect(outcomes.find(r=>r.status==='rejected').reason).toMatchObject({code:'primary-intent-id-conflict'});
 expect((await db.getAll(OUTBOX))).toHaveLength(1);
});
test('protected dead rows do not get revived by legacy retry',async()=>{
 await rawFixturePut({kind:PRIMARY_GENERATION_INTENT_KIND,ownerUid:owner,status:'dead',ts:1,primaryIntent:{fixture:true}});
 const before=await db.getAll(OUTBOX);
 expect(await MainSyncStore.requeueDeadEntries()).toBe(0);
 expect(await db.getAll(OUTBOX)).toEqual(before);
});
test('capture rejects accessors instead of executing them',()=>{
 const getter=jest.fn(()=>8);
 const x=body();Object.defineProperty(x.records.fixture,'hoursWorked',{enumerable:true,get:getter});
 expect(()=>captured(x)).toThrow('primary-intent-payload-unrepresentable');
 expect(getter).not.toHaveBeenCalled();
 const array=[];Object.defineProperty(array,0,{enumerable:true,get:getter});
 expect(()=>captured({...body(),records:array})).toThrow('primary-intent-payload-unrepresentable');
 expect(getter).not.toHaveBeenCalled();
});

test('an impossible protected daily date refuses to certify cleanup',async()=>{
 await add({...body(),dateKey:'2026-02-30'},'intent-bad-date');
 await expect(MainSyncStore.getUnconfirmedDailyDateKeys()).rejects.toThrow();
});
test('legacy bundle ACK cannot remove a row marked protected while the submission was in flight',async()=>{
 const key=await db.update(OUTBOX,{kind:'payrollClosureBundle',ownerUid:owner,revision:'fictional-bundle',schemaVersion:4,employees:[],status:'pending',ts:1,closureId:'fictional',closure:{id:'fictional'}});
 const g=guards();
 g.savePayrollClosure.mockImplementation(async()=>{const row=await db.get(OUTBOX,key);await rawFixturePut({...row,primaryIntent:{fixture:true}});return true;});
 await MainSyncStore.flush(g);
 expect(await db.get(OUTBOX,key)).toMatchObject({primaryIntent:{fixture:true}});
 expect(g.onCloudResult).not.toHaveBeenCalledWith(true,null,expect.anything());
});
test('ordinary daily ACK refused by storage cannot report success for a now protected row',async()=>{
 const key=await db.update(OUTBOX,{...body(),ownerUid:owner});
 const g=guards();
 g.saveDaily.mockImplementation(async()=>{const row=await db.get(OUTBOX,key);await rawFixturePut({...row,primaryIntent:{fixture:true}});return true;});
 await MainSyncStore.flush(g);
 expect(await db.get(OUTBOX,key)).toMatchObject({primaryIntent:{fixture:true}});
 expect(g.onCloudResult).not.toHaveBeenCalledWith(true,null,expect.anything());
});
test('explicit wipe refuses protected rows before touching independent storage',async()=>{
 const {wipeAllLocalTraces,wipeMainLocalTraces}=await import('../modules/services/LocalWipeService.js');
 await add();
 const original=await db.getAll(OUTBOX);
 localStorage.setItem('onboardingCompleted','fixture');sessionStorage.setItem('attendance-backup','fixture');
 const check=async()=>!(await db.getAll(OUTBOX)).some(r=>r.primaryIntent);
 const beginWipe=jest.fn(),clearMainStorage=jest.fn(),clearVoiceStorage=jest.fn(),clearFirestoreTracking=jest.fn(),clearIndexedDB=jest.fn(),clearStore=jest.fn();
 const args={beginWipe,verifyNoProtectedIntents:check,purgePendingCloudWrites:()=>MainSyncStore.clearAll(),clearMainStorage,clearVoiceStorage,clearFirestoreTracking,clearIndexedDB,clearStore};
 expect((await wipeAllLocalTraces(args)).ok).toBe(false);
 expect(await wipeMainLocalTraces(args)).toMatchObject({ok:false,stoppedBeforeClear:true});
 for(const fn of [beginWipe,clearMainStorage,clearVoiceStorage,clearFirestoreTracking,clearIndexedDB,clearStore])expect(fn).not.toHaveBeenCalled();
 expect(localStorage.getItem('onboardingCompleted')).toBe('fixture');expect(sessionStorage.getItem('attendance-backup')).toBe('fixture');
 expect(await db.getAll(OUTBOX)).toEqual(original);
});

test('protected row appearing during failed legacy submission is neither retired nor reclassified',async()=>{
 const key=await db.update(OUTBOX,{...body(),ownerUid:owner});
 const g=guards();g.saveDaily.mockImplementation(async()=>{
   const row=await db.get(OUTBOX,key);await rawFixturePut({...row,primaryIntent:{fixture:true}});throw Error('fictional temporary failure');
 });
 await MainSyncStore.flush(g);
 expect(await db.get(OUTBOX,key)).toMatchObject({...body(),primaryIntent:{fixture:true}});
 expect((await db.get(OUTBOX,key)).attempts).toBeUndefined();
});
test('explicit wipe entry point refuses protected intent without publishing a new dataset marker',async()=>{
 const {wipeLocalDataset}=await import('../modules/services/LocalWipeService.js');
 const {readDatasetReplacement}=await import('../modules/services/CrossTabDatasetGuard.js');
 await add();const marker=readDatasetReplacement(),wipe=jest.fn(),announce=jest.fn();
 const result=await wipeLocalDataset({locks:{request:async(_n,_o,work)=>work({})},wipe,announce,
   verifyClients:async()=>({ok:true,controller:'fixture'}),verifyNoProtectedIntents:async()=>false});
 expect(result).toMatchObject({ok:false,errors:[{step:'protected-primary-intents'}]});
 expect(wipe).not.toHaveBeenCalled();expect(announce).not.toHaveBeenCalled();expect(readDatasetReplacement()).toBe(marker);
});
test('a protected-intent refusal at the purge barrier does not delete independent data',async()=>{
 const {wipeAllLocalTraces}=await import('../modules/services/LocalWipeService.js');
 localStorage.setItem('onboardingCompleted','fixture');sessionStorage.setItem('attendance-backup','fixture');
 const clearMainStorage=jest.fn(),clearIndexedDB=jest.fn(),clearVoiceStorage=jest.fn(),clearFirestoreTracking=jest.fn();
 const result=await wipeAllLocalTraces({beginWipe:()=>true,verifyNoProtectedIntents:async()=>true,
   purgePendingCloudWrites:async()=>false,clearMainStorage,clearIndexedDB,clearVoiceStorage,clearFirestoreTracking});
 expect(result).toMatchObject({ok:false,errors:[{step:'purge-pending-cloud-writes'}]});
 for(const fn of [clearMainStorage,clearIndexedDB,clearVoiceStorage,clearFirestoreTracking])expect(fn).not.toHaveBeenCalled();
 expect(localStorage.getItem('onboardingCompleted')).toBe('fixture');expect(sessionStorage.getItem('attendance-backup')).toBe('fixture');
});

test('narrow replacement reports that it stopped before clear when the purge refuses',async()=>{
 const {wipeMainLocalTraces}=await import('../modules/services/LocalWipeService.js');
 const clearMainStorage=jest.fn(),clearStore=jest.fn();
 const result=await wipeMainLocalTraces({beginWipe:()=>true,verifyNoProtectedIntents:async()=>true,
   purgePendingCloudWrites:async()=>false,clearMainStorage,clearStore});
 expect(result).toMatchObject({ok:false,stoppedBeforeClear:true,errors:[{step:'purge-pending-cloud-writes'}]});
 expect(clearMainStorage).not.toHaveBeenCalled();expect(clearStore).not.toHaveBeenCalled();
});
