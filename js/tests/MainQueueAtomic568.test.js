import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { indexedDBService as boundary } from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from 'actual/services/MainSyncStore.js';
import { bindAuthOwner, resumeForOwner } from 'actual/services/OutboxOwner.js';
import { claimLocalOwnership } from 'actual/services/LocalDataOwner.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => require('node:v8').deserialize(require('node:v8').serialize(value));
const OUTBOX = 'mainSyncOutbox', uid = 'fiction-568-A';
let db, peer, serial = 0;
const cases = [
    ['mirror', n => MainSyncStore.enqueueMirror({settings:{schemaVersion:4,n}}), r => r.snapshot.settings.n],
    ['daily', n => MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:n}},null), r => r.records.e.hoursWorked],
    ['entities', n => MainSyncStore.enqueueEntities([{id:'e',n}],[],[],4), r => r.employees[0].n],
    ['settings', n => MainSyncStore.enqueueSettings({n}), r => r.settings.n],
    ['payrollClosure', n => MainSyncStore.enqueuePayrollClosure({id:'fiction-C',n}), r => r.closure.n]
];

beforeEach(async () => {
    localStorage.clear(); claimLocalOwnership(uid); bindAuthOwner(()=>uid); expect(resumeForOwner(uid)).toBe(true);
    db = new IndexedDBService('synthetic-568-atomic-'+serial++); await db.init();
    peer = new IndexedDBService(db.dbName); // independent IndexedDB connection
    await peer.init();
    for (const name of ['getAll','update','delete','atomicMutate']) {
        boundary[name].mockImplementation((...args)=>db[name](...args));
    }
    let readCount=0;
    boundary.readMainQueueIndex=jest.fn((...args)=>(readCount++%2 ? peer:db).readMainQueueIndex(...args));
    if (typeof db.coalesceMainQueue === 'function') {
        let mutationCount=0;
        boundary.coalesceMainQueue=jest.fn((...args)=>(mutationCount++%2 ? peer:db).coalesceMainQueue(...args));
    }
});
afterEach(() => {
    MainSyncStore.bumpGeneration();
    db.db?.close(); peer.db?.close(); localStorage.clear();
    delete boundary.readMainQueueIndex;
    if (boundary.coalesceMainQueue?.mockRestore) boundary.coalesceMainQueue.mockRestore();
});

test.each(cases)('%s: concurrent snapshots leave only the final pending snapshot',async (kind, enqueue, value) => {
    await enqueue(7);
    await Promise.all([enqueue(8),enqueue(9)]);
    const matches=(await db.getAll(OUTBOX)).filter(r=>r.kind===kind&&r.ownerUid===uid);
    expect(matches).toHaveLength(1);
    expect(value(matches[0])).toBe(9);
});
test('concurrent duplicate deletion keeps one durable tombstone',async()=>{
    await Promise.all([
        MainSyncStore.enqueueDelete('employee','e1',4,{deletedAt:100,mergedIntoId:'e2'}),
        MainSyncStore.enqueueDelete('employee','e1',4,{deletedAt:100,mergedIntoId:'e2'})
    ]);
    const all=await db.getAll(OUTBOX);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({kind:'delete',ownerUid:uid,deletedAt:100,mergedIntoId:'e2'});
});
test('an aborted stale-row deletion rolls back the replacement and retains the entire queue',async()=>{
    await MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:7}},null,'receipt-1');
    await db.update(OUTBOX,{kind:'payrollClosureBundle',ownerUid:uid,status:'pending',closure:{id:'C',n:3}});
    const before=await db.getAll(OUTBOX);
    // Abort after deletion request succeeds: transaction must not commit either put or delete.
    const original=peer.db.transaction.bind(peer.db), originalDb=db.db.transaction.bind(db.db);
    function inject(dbConn,originalTransaction) {
        return jest.spyOn(dbConn,'transaction').mockImplementation((...args)=>{
            const tx=originalTransaction(...args), objectStore=tx.objectStore.bind(tx);
            if(args[1]==='readwrite'){
                tx.objectStore=name=>{
                    const store=objectStore(name), remove=store.delete.bind(store);
                    store.delete=key=>{const req=remove(key);req.addEventListener('success',()=>tx.abort(),{once:true});return req;};
                    return store;
                };
            }
            return tx;
        });
    }
    const s1=inject(peer.db,original),s2=inject(db.db,originalDb);
    try { await expect(MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:9}},null,'receipt-2')).rejects.toThrow(); }
    finally { s1.mockRestore();s2.mockRestore(); }
    expect(await db.getAll(OUTBOX)).toEqual(before);
});

test('purge generation changes during the read: no stale intent is inserted',async()=>{
    await MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:7}},null);
    const before=await db.getAll(OUTBOX);
    const original=peer.db.transaction.bind(peer.db);
    const spy=jest.spyOn(peer.db,'transaction').mockImplementation((...args)=>{
        const tx=original(...args), objectStore=tx.objectStore.bind(tx);
        if(args[1]==='readwrite') tx.objectStore=name=>{
            const store=objectStore(name), index=store.index.bind(store);
            store.index=idx=>{
                const i=index(idx), getAll=i.getAll.bind(i);
                i.getAll=(...q)=>{const req=getAll(...q);req.addEventListener('success',()=>MainSyncStore.bumpGeneration(),{once:true});return req;};
                return i;
            };return store;
        };
        return tx;
    });
    try { await expect(MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:9}},null)).rejects.toThrow('Cambió la sesión'); }
    finally { spy.mockRestore(); }
    expect(await db.getAll(OUTBOX)).toEqual(before);
});

test('an abort after successful add retains all original rows',async()=>{
    await MainSyncStore.enqueuePayrollClosure({id:'fiction-C',n:7});
    await db.update(OUTBOX,{kind:'payrollClosure',ownerUid:uid,status:'dead',closureId:'fiction-C',closure:{id:'fiction-C',n:6}});
    const before=await db.getAll(OUTBOX), original=peer.db.transaction.bind(peer.db);
    const spy=jest.spyOn(peer.db,'transaction').mockImplementation((...args)=>{
        const tx=original(...args), objectStore=tx.objectStore.bind(tx);
        if(args[1]==='readwrite') tx.objectStore=name=>{
            const store=objectStore(name), add=store.add.bind(store);
            store.add=(...q)=>{const req=add(...q);req.addEventListener('success',()=>tx.abort(),{once:true});return req;};
            return store;
        };
        return tx;
    });
    try { await expect(MainSyncStore.enqueuePayrollClosure({id:'fiction-C',n:9})).rejects.toThrow(); }
    finally {spy.mockRestore();}
    expect(await db.getAll(OUTBOX)).toEqual(before);
});

test('old cloud failure cannot recreate a superseded owned row',async()=>{
    await MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:7}},null,'receipt-old');
    let startCloud,rejectCloud;
    const started=new Promise(resolve=>{startCloud=resolve;});
    const cloud=new Promise((resolve,reject)=>{rejectCloud=reject;});
    const guards={hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
        saveDaily:jest.fn(()=>{startCloud();return cloud;}),onCloudResult:jest.fn()};
    const flushing=MainSyncStore.flush(guards);
    await started;
    await MainSyncStore.enqueueDaily('2026-12-03',{e:{hoursWorked:9}},null,'receipt-new');
    rejectCloud(Object.assign(new Error('offline'),{code:'unavailable'}));
    await flushing;
    const all=await db.getAll(OUTBOX);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({receiptId:'receipt-new',records:{e:{hoursWorked:9}},status:'pending'});
});

test('invalid plan cannot retire a row from a different kind',async()=>{
    const original={kind:'settings',ownerUid:uid,status:'pending',settings:{n:7}};
    await db.update(OUTBOX,original);
    const before=await db.getAll(OUTBOX);
    await expect(db.coalesceMainQueue('daily',()=>({entry:{kind:'daily',ownerUid:uid,status:'pending'},remove:before}))).rejects.toThrow('Plan');
    expect(await db.getAll(OUTBOX)).toEqual(before);
});

test('noncanonical legacy primary key keeps readable rows and rejects unsafe replacement',async()=>{
    const name='synthetic-568-legacy-key-'+serial++;
    await new Promise((resolve,reject)=>{
        const request=indexedDB.open(name,22);
        request.onupgradeneeded=()=>{
            const store=request.result.createObjectStore(OUTBOX,{keyPath:'legacyId',autoIncrement:true});
            store.createIndex('kind','kind');
            store.add({legacyId:11,key:99,kind:'daily',ownerUid:uid,status:'pending',dateKey:'2026-12-03'});
        };
        request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);
    });
    const legacy=new IndexedDBService(name);await legacy.init();
    try {
        const before=await legacy.getAll(OUTBOX);
        expect(await legacy.readMainQueueIndex('kind',['daily'])).toEqual(before);
        await expect(legacy.coalesceMainQueue('daily',rows=>({entry:{kind:'daily',ownerUid:uid,status:'pending'},remove:rows}))).rejects.toThrow('Clave de cola incompatible');
        expect(await legacy.getAll(OUTBOX)).toEqual(before);
    } finally { legacy.db.close(); }
});
