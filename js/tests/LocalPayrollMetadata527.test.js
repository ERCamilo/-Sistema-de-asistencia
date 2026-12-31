import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { createBundleMetadataView, LOCAL_BUNDLE_POOL } from 'actual/services/LocalPayrollBundleCodec.js';
import { fixture } from '../../scripts/fixtures/payroll-storage-audit-fixture.js';
import { claimLocalOwnership } from 'actual/services/LocalDataOwner.js';
import { bindAuthOwner, resumeForOwner } from 'actual/services/OutboxOwner.js';
if (!globalThis.structuredClone) globalThis.structuredClone = value => require('node:v8').deserialize(require('node:v8').serialize(value));
if (!globalThis.TextEncoder) globalThis.TextEncoder = require('node:util').TextEncoder;
const uid = 'synthetic-owner', outbox = 'mainSyncOutbox';
function row() { const f = fixture('synthetic-A', 1, true); return {...f, key:'a',ownerUid:uid,projectId:'synthetic-A',closureId:f.closure.id,kind:'payrollClosureBundle',status:'pending',revision:'r1',ts:1,schemaVersion:4}; }
async function physical(db) { return new Promise((resolve,reject)=>{const r=db.db.transaction(outbox).objectStore(outbox).get('a');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); }
async function put(db,row) { return new Promise((resolve,reject)=>{const t=db.db.transaction(outbox,'readwrite');t.objectStore(outbox).put(row);t.oncomplete=resolve;t.onabort=()=>reject(t.error);}); }
let db;
beforeEach(async()=>{localStorage.clear();claimLocalOwnership(uid);bindAuthOwner(()=>uid);resumeForOwner(uid);db=new IndexedDBService('synthetic-527-meta-'+Math.random(),24,{pilotPayrollBundleOwner:uid});await db.init();await db.update(outbox,row());});
afterEach(()=>{db.db.close();localStorage.clear();});
test('metadata cold/warm yields routing only and full reader still returns canonical bytes',async()=>{const before=await db.getAll(outbox);const [p]=await db.readMainQueueView();expect(p).toMatchObject({key:'a',kind:'payrollClosureBundle',status:'pending',revision:'r1',ownerUid:uid});expect(p.employees).toBeUndefined();expect(p.closure).toBeUndefined();expect(await db.readMainQueueView()).toEqual([p]);expect(await db.getAll(outbox)).toEqual(before);});
test('warm metadata rejects any changed physical row including summary',async()=>{await db.readMainQueueView();let p=await physical(db);expect(p[LOCAL_BUNDLE_POOL]).toBeDefined();p[LOCAL_BUNDLE_POOL].checksum='00000000';await put(db,p);await expect(db.readMainQueueView()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});await expect(db.queueMetadata()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});});
test('bounded memoization, identity changes, oversize and raw bypass',async()=>{const p=await physical(db);const view=createBundleMetadataView({maxChars:JSON.stringify(p).length+10,maxEntries:1});view.read(p,'one');view.read(p,'one');expect(view.stats()).toMatchObject({hits:1,entries:1});view.read(p,'two');expect(view.stats()).toMatchObject({hits:1,entries:1});view.read(p,null);expect(view.stats()).toMatchObject({hits:1,entries:0});const tiny=createBundleMetadataView({maxChars:1});tiny.read(p,'one');expect(tiny.stats().entries).toBe(0);});

test('targeted kind never projects bundles; corrupted selected kind is rejected',async()=>{
 const p=await physical(db);p[LOCAL_BUNDLE_POOL].checksum='00000000';await put(db,p);
 await db.update(outbox,{key:'daily',kind:'daily',ownerUid:uid,status:'pending',dateKey:'2026-12-01'});
 expect(await db.readMainQueueKind('daily')).toHaveLength(1);
 expect(db._pilotMetadataView.stats()).toMatchObject({entries:0,hits:0});
 await expect(db.readMainQueueKind('payrollClosureBundle')).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
 await expect(db.readMainQueueView()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
});

test('real consumer coalesces only selected kind, counts via verified metadata, flush remains canonical',async()=>{
 const { indexedDBService: boundary }=require('../modules/services/IndexedDBService.js');
 const {MainSyncStore}=require('actual/services/MainSyncStore.js');
 const added=[];
 for(const method of ['readMainQueueView','readMainQueueKind','queueMetadata']) {
   if(!boundary[method]) added.push(method);
   boundary[method]=jest.fn((...args)=>db[method](...args));
 }
 for(const method of ['getAll','update','delete','atomicMutate','acquireLease','renewLease','releaseLease']) boundary[method].mockImplementation((...args)=>db[method](...args));
 try {
    await MainSyncStore.enqueueDaily('2026-12-01',{key:{hoursWorked:1}},null);
    await MainSyncStore.enqueueDaily('2026-12-01',{key:{hoursWorked:2}},null);
    expect(boundary.readMainQueueKind).toHaveBeenCalledWith('daily');
    expect((await db.readMainQueueKind('daily')).map(r=>r.records.key.hoursWorked)).toEqual([2]);
    expect(await MainSyncStore.pendingCount()).toBe(2);
    expect(await MainSyncStore.pendingCount()).toBe(2);
    expect(db._pilotMetadataView.stats().hits).toBeGreaterThan(0);
    const entry=(await db.getAll(outbox)).find(r=>r.kind==='payrollClosureBundle');
    const guards={hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
      savePayrollEmployees:jest.fn(async()=>{}),savePayrollClosure:jest.fn(async()=>{}),
      saveDaily:jest.fn(async()=>{}),onCloudResult:jest.fn()};
    await MainSyncStore.flush(guards);
    expect(guards.savePayrollEmployees).toHaveBeenCalledWith(entry.employees,4);
    expect(guards.savePayrollClosure).toHaveBeenCalledWith(entry.closure);
    expect(await db.getAll(outbox)).toEqual([]);
 } finally {MainSyncStore.bumpGeneration();for (const key of added)delete boundary[key];}
});
