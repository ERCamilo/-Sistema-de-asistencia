import 'fake-indexeddb/auto';
import {serialize,deserialize} from 'node:v8';
import {auth} from '../modules/data/firebase.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {MainSyncStore as queue} from '../modules/services/MainSyncStore.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {announceDatasetReplaced} from '../modules/services/CrossTabDatasetGuard.js';
import {noteBackupDatasetReplacement} from '../modules/services/OutboxOwner.js';
import {createPrimaryDeviceAdmission} from 'actual/services/PrimaryDeviceAdmission.js';
import {createPrimaryIntentFixture,classifyPrimaryIntent} from 'actual/services/PrimaryIntentFixture.js';
if(typeof globalThis.structuredClone!=='function')globalThis.structuredClone=value=>deserialize(serialize(value));
let svc,admission,fixture,seq=0;
const receiptDigest='a'.repeat(64),hash='b'.repeat(64);
function bind(token,generation='g-first',activeKind='replace'){
 const {uid,ownerRevision,datasetRevision}=token.identity;
 return {verified:true,ownerUid:uid,ownerRevision,datasetRevision,generation,activeKind,receiptDigest,
  controlHash:activeKind==='legacy'?null:hash,controlRevision:activeKind==='legacy'?null:1,controlCount:activeKind==='legacy'?null:1};
}
function control(generation='g-first'){
 return {ownerUid:'A',fromCache:false,exists:true,data:{active:generation,activeKind:'replace',phase:'idle',result:'committed',target:'',kind:'replace',operation:'op-fixture',revision:1,count:1,hash}};
}
const daily=(hours=8)=>({kind:'daily',dateKey:'2026-12-21',records:{'e1-2026-12-21':{hoursWorked:hours}},status:'pending',ts:100});
beforeEach(async()=>{
 localStorage.clear();auth.currentUser=null;queue.bindAuthOwner(()=>auth.currentUser?.uid??null);
 auth.currentUser={uid:'A'};claimLocalOwnership('A');queue.resumeForOwner('A');
 admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser,authService:FirebaseService});
 svc=new IndexedDBService('primary-device-intent-fixture-'+ ++seq,23);await svc.init();
 fixture=createPrimaryIntentFixture({service:svc,admission});
});
afterEach(()=>{svc.db?.close();auth.currentUser=null;queue.bumpGeneration();localStorage.clear();});
test('original stamp and payload survive later same-owner dataset replacement and same-day new intent',async()=>{
 const old=admission.capture(),binding=bind(old);
 const first=fixture.capture({token:old,binding,entry:daily(8),intentId:'intent-old'});
 await fixture.append(first);
 const before=await svc.getAll('mainSyncOutbox');
 expect(before).toHaveLength(1);
 expect(classifyPrimaryIntent(before[0],{binding,control:control()}).matches).toBe(true);
 expect(announceDatasetReplaced('full-replace',{onPublished:noteBackupDatasetReplacement})).toBe(true);
 const fresh=admission.capture(),newBinding=bind(fresh,'g-second');
 const next=fixture.capture({token:fresh,binding:newBinding,entry:daily(10),intentId:'intent-new'});
 await fixture.append(next);
 const all=await svc.getAll('mainSyncOutbox');
 expect(all).toHaveLength(2);expect(all[0]).toEqual(before[0]);
 expect(all[1].primaryIntent.generation).toBe('g-second');
 expect(classifyPrimaryIntent(all[0],{binding:newBinding,control:control('g-second')}).matches).toBe(false);
 expect(classifyPrimaryIntent(all[1],{binding:newBinding,control:control('g-second')}).matches).toBe(true);
});
test('unassigned legacy row and unknown new binding remain preserved and cannot be classified ready',async()=>{
 const token=admission.capture();
 await svc.update('mainSyncOutbox',{...daily(6)});
 const unknown=fixture.capture({token,binding:null,entry:daily(8),intentId:'intent-unknown'});
 await fixture.append(unknown);
 const rows=await svc.getAll('mainSyncOutbox');
 expect(rows).toHaveLength(2);
 expect(rows[0]).not.toHaveProperty('primaryIntent');
 expect(rows[1].primaryIntent.state).toBe('unverified');
 const binding=bind(token,'legacy','legacy');
 const absent={ownerUid:'A',fromCache:false,exists:false,data:null};
 expect(classifyPrimaryIntent(rows[0],{binding,control:absent}).matches).toBe(false);
 expect(classifyPrimaryIntent(rows[1],{binding,control:absent}).matches).toBe(false);
});
test('input mutation and caller-supplied stamp cannot relabel original captured data',async()=>{
 const token=admission.capture(),binding=bind(token),entry=daily(8);
 const handle=fixture.capture({token,binding,entry,intentId:'intent-frozen'});
 binding.generation='g-other';entry.records['e1-2026-12-21'].hoursWorked=99;
 await fixture.append(handle);
 const [row]=await svc.getAll('mainSyncOutbox');
 expect(row.records['e1-2026-12-21'].hoursWorked).toBe(8);
 expect(row.primaryIntent.generation).toBe('g-first');
 expect(()=>fixture.capture({token,binding,entry:{...daily(),ownerUid:'B'},intentId:'intent-forged'})).toThrow();
 await expect(fixture.append(handle)).rejects.toThrow();
 await expect(fixture.append({...handle})).rejects.toThrow();
});
test('original stale local admission cannot append into newly loaded dataset',async()=>{
 const token=admission.capture(),handle=fixture.capture({token,binding:bind(token),entry:daily(),intentId:'intent-stale'});
 expect(announceDatasetReplaced('full-replace',{onPublished:noteBackupDatasetReplacement})).toBe(true);
 await expect(fixture.append(handle)).rejects.toThrow();
 expect(await svc.getAll('mainSyncOutbox')).toEqual([]);
});
test('cached, erased, in-progress, foreign or contradictory control retains original pending intent for review',async()=>{
 const token=admission.capture(),binding=bind(token);
 await fixture.append(fixture.capture({token,binding,entry:daily(),intentId:'intent-review'}));
 const [row]=await svc.getAll('mainSyncOutbox');
 const base=control();
 for(const obs of [{...base,fromCache:true},{...base,ownerUid:'B'},{...base,data:{...base.data,active:'g-other'}},
   {...base,data:{...base.data,activeKind:'erase',kind:'erase',count:0}},
   {...base,data:{...base.data,phase:'staging'}},{ownerUid:'A',fromCache:false,exists:false,data:null},null]){
   expect(classifyPrimaryIntent(row,{binding,control:obs}).matches).toBe(false);
 }
 expect((await svc.getAll('mainSyncOutbox'))[0]).toEqual(row);
});
test('distinct intents even with same owner generation and identical hours are retained',async()=>{
 const token=admission.capture(),binding=bind(token);
 for(const intentId of ['intent-1','intent-2'])await fixture.append(fixture.capture({token,binding,entry:daily(),intentId}));
 const rows=await svc.getAll('mainSyncOutbox');
 expect(rows.map(r=>r.primaryIntent.intentId)).toEqual(['intent-1','intent-2']);
});

test('even the same generation id cannot match a contradictory sealed manifest or revision',async()=>{
 const token=admission.capture(),binding=bind(token);
 await fixture.append(fixture.capture({token,binding,entry:daily(),intentId:'intent-sealed'}));
 const [row]=await svc.getAll('mainSyncOutbox'),verified=control();
 expect(classifyPrimaryIntent(row,{binding,control:verified}).matches).toBe(true);
 for(const change of [{hash:'c'.repeat(64)},{revision:2},{count:0}]){
  expect(classifyPrimaryIntent(row,{binding,control:{...verified,data:{...verified.data,...change}}}).matches).toBe(false);
 }
 expect(classifyPrimaryIntent(row,{binding:{...binding,controlHash:'c'.repeat(64)},control:verified}).matches).toBe(false);
});
test('explicit verified legacy binding and verified server absence align, never a cached absence',async()=>{
 const token=admission.capture(),binding=bind(token,'legacy','legacy');
 await fixture.append(fixture.capture({token,binding,entry:daily(),intentId:'intent-legacy-verified'}));
 const [row]=await svc.getAll('mainSyncOutbox');
 const absence={ownerUid:'A',exists:false,fromCache:false,data:null};
 expect(classifyPrimaryIntent(row,{binding,control:absence}).matches).toBe(true);
 expect(classifyPrimaryIntent(row,{binding,control:{...absence,fromCache:true}}).matches).toBe(false);
 expect(classifyPrimaryIntent(row,{binding,control:{...absence,data:undefined}}).matches).toBe(false);
});
test('malformed or different local binding is retained as unverified, not stamped with a guessed generation',async()=>{
 const token=admission.capture(),binding={...bind(token),ownerRevision:'other-revision'};
 await fixture.append(fixture.capture({token,binding,entry:daily(),intentId:'intent-wrong-binding'}));
 const [row]=await svc.getAll('mainSyncOutbox');
 expect(row.primaryIntent).toMatchObject({state:'unverified',generation:null});
 expect(classifyPrimaryIntent(row,{binding:bind(token),control:control()}).matches).toBe(false);
});
