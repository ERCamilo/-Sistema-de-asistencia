import 'fake-indexeddb/auto';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
import {recordObservedAckInFixtureJournal,FIXTURE_ACK_JOURNAL_DB} from '../../qa/primary-generation-migration/ack-journal-fixture.js';
if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
const day='2027-01-01',receiptKey='fixture-origin-receipt';
const row={key:1,kind:'primaryGenerationIntentV1',status:'pending',ownerUid:'fixture-owner',originalKind:'daily',primaryIntent:{intentId:'intent-fixture',generation:'g-fixture',ownerUid:'fixture-owner'},originalEntry:{dateKey:day,records:{a:{hoursWorked:8}}}};
const receipt={key:receiptKey,status:'published',ownerUid:'fixture-owner',localCommitId:'fixture-local',sourceProof:{proofVersion:4,bindingDigest:'a'.repeat(64)}};
const observation={matches:true,reason:'original-receipt-evidence-matches',readTime:'2027-01-01T11:00:00.000000000Z',writeAuthorized:false,retirementAuthorized:false};
let db;
const open=name=>new Promise((resolve,reject)=>{const q=indexedDB.open(name,1);q.onupgradeneeded=()=>{q.result.createObjectStore('mainSyncOutbox',{keyPath:'key'});q.result.createObjectStore('settings',{keyPath:'key'});};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
const req=(db,store,key)=>new Promise((resolve,reject)=>{const q=db.transaction(store,'readonly').objectStore(store).get(key);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
const put=(db,store,v)=>new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(v);tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
const remove=name=>new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(name);q.onsuccess=resolve;q.onerror=reject;});
const journalKey='fixture-observed-ack:intent-fixture';
const args=()=>({db,row,receipt,observation,isCurrent:()=>true});
beforeEach(async()=>{await remove(FIXTURE_ACK_JOURNAL_DB);db=await open(FIXTURE_ACK_JOURNAL_DB);await put(db,'mainSyncOutbox',row);await put(db,'settings',receipt);});
afterEach(async()=>{db.close();await remove(FIXTURE_ACK_JOURNAL_DB);});
test('diagnostic journal writes atomically, never changes original pending row and survives restart',async()=>{
 const out=await recordObservedAckInFixtureJournal(args());
 expect(out).toMatchObject({ok:true,recorded:true,duplicate:false,retirementAuthorized:false});
 expect(await req(db,'mainSyncOutbox',1)).toEqual(row);
 expect(await req(db,'settings',receiptKey)).toEqual(receipt);
 const recorded=await req(db,'settings',journalKey);expect(recorded).toMatchObject({status:'observed-not-retired',intentId:'intent-fixture',generation:'g-fixture'});
 db.close();db=await open(FIXTURE_ACK_JOURNAL_DB);
 expect(await req(db,'settings',journalKey)).toEqual(recorded);expect(await req(db,'mainSyncOutbox',1)).toEqual(row);
 const repeated=await recordObservedAckInFixtureJournal({...args(),observation:{...observation,readTime:'2027-01-01T11:00:01.000000000Z'}});
 expect(repeated).toMatchObject({ok:true,duplicate:true,retirementAuthorized:false});
 expect(await req(db,'settings',journalKey)).toEqual(recorded);
});
test('changed exact row or receipt, mismatched diagnostic and context change are held',async()=>{
 const changed=structuredClone(row);changed.originalEntry.records.a.hoursWorked=9;await put(db,'mainSyncOutbox',changed);
 expect(await recordObservedAckInFixtureJournal(args())).toMatchObject({ok:false,retirementAuthorized:false});
 expect(await req(db,'mainSyncOutbox',1)).toEqual(changed);
 await put(db,'mainSyncOutbox',row);await put(db,'settings',{...receipt,localCommitId:'changed'});
 expect(await recordObservedAckInFixtureJournal(args())).toMatchObject({ok:false});await put(db,'settings',receipt);
 expect(await recordObservedAckInFixtureJournal({...args(),observation:{...observation,matches:false}})).toMatchObject({ok:false});
 expect(await recordObservedAckInFixtureJournal({...args(),isCurrent:()=>false})).toMatchObject({ok:false});
 expect(await req(db,'settings',journalKey)).toBeUndefined();
});
test('synthetic injected failed journal write preserves both prior records and no acknowledgement',async()=>{
 expect(await recordObservedAckInFixtureJournal({...args(),abortFixtureWrite:true})).toMatchObject({ok:false,retirementAuthorized:false});
 expect(await req(db,'settings',journalKey)).toBeUndefined();expect(await req(db,'mainSyncOutbox',1)).toEqual(row);expect(await req(db,'settings',receiptKey)).toEqual(receipt);
 expect(await recordObservedAckInFixtureJournal(args())).toMatchObject({ok:true});
});
test('non-fixture DB refused and a same-ID different payload never overwrites earlier journal',async()=>{
 const other=await open('not-a-fixture-journal');
 try{expect(await recordObservedAckInFixtureJournal({...args(),db:other})).toMatchObject({ok:false});}finally{other.close();await remove('not-a-fixture-journal');}
 await recordObservedAckInFixtureJournal(args());const saved=await req(db,'settings',journalKey);
 const changed=structuredClone(row);changed.originalEntry.records.a.hoursWorked=9;await put(db,'mainSyncOutbox',changed);
 expect(await recordObservedAckInFixtureJournal({...args(),row:changed})).toMatchObject({ok:false});
 expect(await req(db,'settings',journalKey)).toEqual(saved);expect(await req(db,'mainSyncOutbox',1)).toEqual(changed);
});
test('impossible calendar timestamp cannot create even diagnostic evidence',async()=>{
 expect(await recordObservedAckInFixtureJournal({...args(),observation:{...observation,readTime:'2027-02-30T11:00:00.000000000Z'}})).toMatchObject({ok:false,retirementAuthorized:false});
 expect(await req(db,'settings',journalKey)).toBeUndefined();
});
test('if context changes just after durable commit, report the recorded state truthfully; pending still intact',async()=>{
 let checks=0;
 const outcome=await recordObservedAckInFixtureJournal({...args(),isCurrent:()=>++checks<5});
 expect(outcome).toMatchObject({ok:false,recorded:true,reason:'fixture-context-changed-after-commit',retirementAuthorized:false});
 expect(await req(db,'settings',journalKey)).toMatchObject({status:'observed-not-retired'});
 expect(await req(db,'mainSyncOutbox',1)).toEqual(row);
});
