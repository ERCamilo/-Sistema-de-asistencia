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
test('bounded memoization, identity changes, oversize and raw bypass',async()=>{const p=await physical(db);const view=createBundleMetadataView({maxChars:JSON.stringify(p).length+10,maxEntries:1});view.read(p,'one',uid);view.read(p,'one',uid);expect(view.stats()).toMatchObject({hits:1,entries:1});view.read(p,'two',uid);expect(view.stats()).toMatchObject({hits:1,entries:1});view.read(p,null,uid);expect(view.stats()).toMatchObject({hits:1,entries:0});const tiny=createBundleMetadataView({maxChars:1});tiny.read(p,'one',uid);expect(tiny.stats().entries).toBe(0);});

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

test.each([
 ['Error.cause', () => new Error('fiction', {cause: {$saFingerprintRef: 0}})],
 ['Map value', () => new Map([['ref', {$saFingerprintRef: 0}]])],
 ['Set member', () => new Set([{$saFingerprintRef: 0}])],
 ['ordinary field', () => ({$saFingerprintRef: 0})]
])('warm cache cannot hide a storage reference in %s', async (_, extra) => {
 await db.readMainQueueView();
 await db.readMainQueueView();
 expect(db._pilotMetadataView.stats().hits).toBe(1);
 const p = await physical(db); p.extra = extra(); await put(db, p);
 const before = require('node:v8').serialize(await physical(db));
 await expect(db.readMainQueueView()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
 await expect(db.queueMetadata()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
 expect(db._pilotMetadataView.stats().hits).toBe(1);
 expect(require('node:v8').serialize(await physical(db)).equals(before)).toBe(true);
});

test.each([
 ['status', 'dead'], ['revision', 'newer'], ['ownerUid', 'synthetic-other'],
 ['projectId', 'synthetic-other'], ['ts', 999]
])('warm cache cannot hide corrupted identity %s', async (key, value) => {
 await db.readMainQueueView();
 await db.readMainQueueView();
 const p = await physical(db); p[key] = value; await put(db, p);
 await expect(db.readMainQueueView()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
 expect(db._pilotMetadataView.stats().hits).toBe(1);
});

test('every warm selected closure retains pending/dead metadata without false confirmation', async () => {
 const { PayrollClosureStore } = require('actual/features/payroll/PayrollClosureStore.js');
 const { setProjectsEnabled } = require('actual/config/FeatureFlags.js');
 setProjectsEnabled(false);
 const source = row(); const store = new PayrollClosureStore({db});
 expect(await store.getSyncStates([source.closureId])).toEqual({[source.closureId]:'pending'});
 expect(await store.getSyncStates([source.closureId])).toEqual({[source.closureId]:'pending'});
 await db.atomicMutate(outbox, source.key, current => ({write:true,value:{...current,status:'dead'}}));
 expect(await store.getSyncStates([source.closureId])).toEqual({[source.closureId]:'dead'});
 const p = await physical(db); p.status = 'pending'; await put(db,p);
 await expect(store.getSyncStates([source.closureId])).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
});

test('unready cache context still detects real owner transition during readonly transaction', async () => {
 const { DATASET_REPLACED_LS_KEY } = require('actual/services/CrossTabDatasetGuard.js');
 localStorage.removeItem(DATASET_REPLACED_LS_KEY);
 const original = db.db.transaction.bind(db.db);
 const spy = jest.spyOn(db.db,'transaction').mockImplementationOnce((...args)=>{
    const tx=original(...args), objectStore=tx.objectStore.bind(tx);
    tx.objectStore=name=>{const store=objectStore(name), getAll=store.getAll.bind(store);
        store.getAll=(...q)=>{const req=getAll(...q);req.addEventListener('success',()=>claimLocalOwnership('synthetic-other'));return req;};
        return store;
    }; return tx;
 });
 try {
   await expect(db.readMainQueueView()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
   expect(db._pilotMetadataView.stats().entries).toBe(0);
 } finally { spy.mockRestore(); }
 expect((await physical(db))[LOCAL_BUNDLE_POOL]).toBeDefined();
});

test('active dataset replacement fence does not certify metadata or coalesce entries', async () => {
 const { announceDatasetReplaced } = require('actual/services/CrossTabDatasetGuard.js');
 expect(announceDatasetReplaced('replace-in-progress')).toBe(true);
 await expect(db.readMainQueueView()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
 await expect(db.readMainQueueKind('daily')).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
 await expect(db.queueMetadata()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});
});

test('a valid packed row from another owner is read without retaining its bytes in the current-owner cache', async () => {
 const p = await physical(db);
 const view = createBundleMetadataView();
 view.read(p,'context-other','synthetic-other');
 view.read(p,'context-other','synthetic-other');
 expect(view.stats()).toMatchObject({entries:0,hits:0,chars:0});
});

test('a replacement fence announced during metadata cursor scan invalidates warm view and keeps physical row unchanged', async () => {
 const { announceDatasetReplaced } = require('actual/services/CrossTabDatasetGuard.js');
 await db.readMainQueueView(); await db.readMainQueueView();
 const before = await physical(db);
 const original = db.db.transaction.bind(db.db);
 const spy = jest.spyOn(db.db,'transaction').mockImplementationOnce((...args)=>{
   const tx=original(...args), objectStore=tx.objectStore.bind(tx);
   tx.objectStore=name=>{const store=objectStore(name);
     if(name==='mainSyncOutbox'){
       const openCursor=store.openCursor.bind(store);store.openCursor=(...q)=>{
         const req=openCursor(...q);req.addEventListener('success',()=>announceDatasetReplaced('replace-in-progress'),{once:true});return req;
       };
     } return store;
   };return tx;
 });
 try { await expect(db.queueMetadata()).rejects.toMatchObject({code:'local-payroll-bundle-invalid'}); }
 finally {spy.mockRestore();}
 expect(db._pilotMetadataView.stats()).toMatchObject({entries:0,chars:0});
 expect(await physical(db)).toEqual(before);
});

test('real cache invalidates on owner change and never retains the old owner row again', async () => {
 await db.readMainQueueView(); await db.readMainQueueView();
 expect(db._pilotMetadataView.stats()).toMatchObject({entries:1,hits:1});
 const before=await physical(db);
 claimLocalOwnership('synthetic-other'); bindAuthOwner(()=> 'synthetic-other'); resumeForOwner('synthetic-other');
 await db.readMainQueueView(); await db.queueMetadata();
 expect(db._pilotMetadataView.stats()).toMatchObject({entries:0,chars:0,hits:1});
 expect(await physical(db)).toEqual(before);
});

test('owner ABA invalidates warmed cache even though the physical row is identical', async () => {
 await db.readMainQueueView(); await db.readMainQueueView();
 expect(db._pilotMetadataView.stats().hits).toBe(1);
 claimLocalOwnership('synthetic-other'); claimLocalOwnership(uid); bindAuthOwner(()=>uid); resumeForOwner(uid);
 await db.readMainQueueView();
 expect(db._pilotMetadataView.stats()).toMatchObject({entries:1,hits:1});
 await db.readMainQueueView();
 expect(db._pilotMetadataView.stats().hits).toBe(2);
});

test('selected kind read rejects in-flight owner ABA then retries with one exact daily row', async () => {
 const daily={key:'fiction-daily',kind:'daily',ownerUid:uid,status:'pending',dateKey:'2026-12-01',records:{fiction:{hoursWorked:8}}};
 await db.update(outbox,daily);
 const original=db.db.transaction.bind(db.db);
 const spy=jest.spyOn(db.db,'transaction').mockImplementationOnce((...args)=>{
   const tx=original(...args), objectStore=tx.objectStore.bind(tx);
   tx.objectStore=name=>{const store=objectStore(name), index=store.index.bind(store);
     store.index=idxName=>{const idx=index(idxName), getAll=idx.getAll.bind(idx);
       idx.getAll=(...q)=>{const req=getAll(...q);req.addEventListener('success',()=>{
         claimLocalOwnership('synthetic-other'); claimLocalOwnership(uid); bindAuthOwner(()=>uid); resumeForOwner(uid);
       });return req;};return idx;
     };return store;
   };return tx;
 });
 try {await expect(db.readMainQueueKind('daily')).rejects.toMatchObject({code:'local-payroll-bundle-invalid'});}
 finally {spy.mockRestore();}
 expect(await db.readMainQueueKind('daily')).toEqual([daily]);
});
