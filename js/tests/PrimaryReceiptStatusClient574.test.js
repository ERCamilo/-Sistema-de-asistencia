import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import {auth} from '../modules/data/firebase.js';
import {MainSyncStore} from 'actual/services/MainSyncStore.js';
import {claimLocalOwnership,clearLocalOwnership} from 'actual/services/LocalDataOwner.js';
import {createPrimaryDeviceAdmission} from 'actual/services/PrimaryDeviceAdmission.js';
import {preparePrimaryAttendanceIntent} from 'actual/services/PrimaryCanonicalAttendanceIntent.js';
import {inspectPrimaryReceiptStatusesForLab} from 'actual/services/PrimaryReceiptStatusClient.js';
if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
if(!globalThis.crypto?.subtle)Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
const owner='fixture-owner',date='2027-01-02',store='mainSyncOutbox';
let service,admission,token;
const row=(key,id='intent-one',hours=8)=>({key,kind:'primaryGenerationIntentV1',ownerUid:owner,status:'pending',ts:123,originalKind:'daily',
 primaryIntent:{protocol:1,state:'bound',intentId:id,ownerUid:owner,ownerRevision:'original-owner',datasetRevision:'original-dataset',
 generation:'g-original',activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:1,controlCount:2},
 originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:'fixture-site',defaultProjectId:'fixture-site'},ts:123,status:'pending',
 records:{['fixture-worker-'+date]:{employeeId:'fixture-worker',date,projectId:'fixture-site',present:true,hoursWorked:hours,overtimeHours:0,updatedAt:100}}}});
beforeEach(async()=>{
 localStorage.clear();auth.currentUser={uid:owner};claimLocalOwnership(owner);
 MainSyncStore.bindAuthOwner(()=>auth.currentUser?.uid);expect(MainSyncStore.resumeForOwner(owner)).toBe(true);
 admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser,authService:FirebaseService});token=admission.capture();expect(token).toBeTruthy();
 service=new IndexedDBService('receipt-status-client-fixture-'+Math.random());await service.init();
});
afterEach(()=>{service.db.close();MainSyncStore.bumpGeneration();auth.currentUser=null;clearLocalOwnership();localStorage.clear();});
const put=r=>new Promise((resolve,reject)=>{const tx=service.db.transaction([store],'readwrite');tx.objectStore(store).put(r);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
const snapshot=()=>service.getAll(store);
const invoke=(keys,invokeStatus,extra={})=>inspectPrimaryReceiptStatusesForLab({service,admission,token,getUser:()=>auth.currentUser,keys,invokeStatus,timeoutMs:2000,...extra});
const nodup=r=>expect(r).toMatchObject({writeAuthorized:false,resendAuthorized:false,retirementAuthorized:false});
test('actual protected original rows from older local dataset are queried by only original intent and digest; no withdrawal or send',async()=>{
 const a=row(1),b=row(2,'intent-two',9);await put(a);await put(b);
 const before=await snapshot(),da=await preparePrimaryAttendanceIntent({row:a,expectedOwnerUid:owner}),db=await preparePrimaryAttendanceIntent({row:b,expectedOwnerUid:owner});
 const transport=jest.fn(async body=>({status:'diagnostic-only',items:body.items.map((x,i)=>({intentId:x.intentId,status:i?'superseded-needs-review':'retained-candidate'}))}));
 const result=await invoke([2,1],transport);
 expect(transport.mock.calls[0][0]).toEqual({items:[{intentId:'intent-two',payloadDigest:db.digest},{intentId:'intent-one',payloadDigest:da.digest}]});
 expect(JSON.stringify(transport.mock.calls[0][0])).not.toMatch(/fixture-worker|hoursWorked|original-dataset/);
 expect(result).toMatchObject({status:'diagnostic-only',items:[{key:2,intentId:'intent-two',status:'retained-candidate'},{key:1,intentId:'intent-one',status:'superseded-needs-review'}]});nodup(result);
 expect(await snapshot()).toEqual(before);
});
test.each([a=>a.primaryIntent.state='unverified',a=>a.ownerUid='other',a=>a.originalKind='mirror',a=>a.originalEntry.scope=null])('invalid original row held without request',async change=>{
 const a=row(1);change(a);await put(a);const t=jest.fn();const result=await invoke([1],t);expect(result.status).toBe('held');nodup(result);expect(t).not.toHaveBeenCalled();
});
test('duplicate keys or duplicate intent identifiers cannot query',async()=>{
 await put(row(1));await put(row(2));const t=jest.fn();
 for(const keys of [[1,1],[1,2],[],[0],Array.from({length:21},(_,i)=>i+1)]){expect((await invoke(keys,t)).status).toBe('held');}
 expect(t).not.toHaveBeenCalled();
});
test.each([
 {status:'diagnostic-only',items:[{intentId:'intent-other',status:'retained-candidate'}]},
 {status:'diagnostic-only',items:[{intentId:'intent-one',status:'unrecognized'}]},
 {status:'diagnostic-only',items:[{intentId:'intent-one',status:'retained-candidate',secret:'never show'}]},
 {status:'diagnostic-only',items:[],retirementAuthorized:true},
 {status:'held',items:[]},
 null
])('malformed or held service response stays held',async response=>{
 await put(row(1));const before=await snapshot();const result=await invoke([1],async()=>response);expect(result.status).toBe('held');nodup(result);expect(await snapshot()).toEqual(before);
});
test('same UID user object replacement during request invalidates display',async()=>{
 await put(row(1));const result=await invoke([1],async()=>{auth.currentUser={uid:owner};return {status:'diagnostic-only',items:[{intentId:'intent-one',status:'retained-candidate'}]};});
 expect(result.status).toBe('held');nodup(result);
});
test('changed original durable row after await is not treated as the queried intent',async()=>{
 await put(row(1));const result=await invoke([1],async()=>{await put(row(1,'intent-one',99));return {status:'diagnostic-only',items:[{intentId:'intent-one',status:'retained-candidate'}]};});
 expect(result.status).toBe('held');nodup(result);expect((await snapshot())[0].originalEntry.records['fixture-worker-'+date].hoursWorked).toBe(99);
});
test('caller mutating keys during request does not change initial snapshot',async()=>{
 await put(row(1));await put(row(2,'intent-two'));const keys=[1];
 const pending=invoke(keys,async body=>({status:'diagnostic-only',items:body.items.map(x=>({intentId:x.intentId,status:'unknown-needs-review'}))}));
 keys[0]=2;keys.push(1);expect((await pending).items).toEqual([{key:1,intentId:'intent-one',status:'unknown-needs-review'}]);
});
test('deadline holds and aborts injected request, does not touch queue',async()=>{
 await put(row(1));const before=await snapshot(),t=jest.fn((_body,{signal})=>new Promise(resolve=>{signal.addEventListener('abort',()=>resolve({status:'held',items:[]}));}));
 const result=await invoke([1],t,{timeoutMs:100});expect(result.status).toBe('held');nodup(result);expect(t).toHaveBeenCalled();expect(t.mock.calls[0][1].signal.aborted).toBe(true);expect(await snapshot()).toEqual(before);
});
test('valid legacy-bound or unscoped daily intent is not sent to versioned receipt lookup',async()=>{
 const legacy=row(1);Object.assign(legacy.primaryIntent,{generation:'legacy',activeKind:'legacy',controlHash:null,controlRevision:null,controlCount:null});
 const unscoped=row(2,'intent-unscoped');unscoped.originalEntry.scope={enabled:false,projectId:null,defaultProjectId:null};
 await put(legacy);await put(unscoped);const t=jest.fn(async()=>({status:'held',items:[]}));
 for(const key of [1,2])expect((await invoke([key],t)).status).toBe('held');
 expect(t).not.toHaveBeenCalled();
});
test('accessor/sparse key list held without executing accessor or transport',async()=>{
 await put(row(1));const get=jest.fn(()=>1),keys=[1];Object.defineProperty(keys,0,{get,enumerable:true});const t=jest.fn();
 expect((await invoke(keys,t)).status).toBe('held');expect(get).not.toHaveBeenCalled();expect(t).not.toHaveBeenCalled();
});

test('diagnostic does not initialize or upgrade an unavailable database',async()=>{
 const unavailable={db:null,init:jest.fn()},t=jest.fn();
 expect((await invoke([1],t,{service:unavailable})).status).toBe('held');
 expect(unavailable.init).not.toHaveBeenCalled();expect(t).not.toHaveBeenCalled();
});
