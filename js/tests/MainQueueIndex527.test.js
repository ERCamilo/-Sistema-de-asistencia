import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { indexedDBService as boundary } from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from 'actual/services/MainSyncStore.js';
import { bindAuthOwner, resumeForOwner } from 'actual/services/OutboxOwner.js';
import { claimLocalOwnership } from 'actual/services/LocalDataOwner.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => require('node:v8').deserialize(require('node:v8').serialize(value));
const OUTBOX = 'mainSyncOutbox', uid = 'fiction-A';
let db, serial=0;
const record = (key, kind, status='pending', extra={})=>({ key, kind, status, ownerUid:uid, ts:100, ...extra });

beforeEach(async()=>{
    localStorage.clear(); claimLocalOwnership(uid); bindAuthOwner(()=>uid); expect(resumeForOwner(uid)).toBe(true);
    db=new IndexedDBService('synthetic-527-index-'+serial++); await db.init();
});
afterEach(()=>{
    MainSyncStore.bumpGeneration();
    db.db?.close(); localStorage.clear();
    delete boundary.readMainQueueIndex;
    boundary.coalesceMainQueue.mockRestore?.();
});

async function originalScan(indexName, values) {
    return (await db.getAll(OUTBOX)).filter(row=>values.includes(row[indexName]));
}

function bindQueue({ noFullScan=false }={}) {
    boundary.readMainQueueIndex=jest.fn((...args)=>db.readMainQueueIndex(...args));
    boundary.coalesceMainQueue=jest.fn((...args)=>db.coalesceMainQueue(...args));
    for(const name of ['getAll','update','delete','atomicMutate','acquireLease','renewLease','releaseLease']) {
        boundary[name].mockImplementation((...args)=> {
            if(noFullScan && name==='getAll' && args[0]===OUTBOX) throw Error('Unnecessary full queue scan');
            return db[name](...args);
        });
    }
}
async function seed() {
    const date='2026-12-03';
    await db.batchUpdate(OUTBOX,[
        record(1,'mirror','pending',{snapshot:{settings:{schemaVersion:4}}}),
        record('mirror-dead','mirror','dead'),
        record('mirror-other','mirror','pending',{ownerUid:'fiction-B'}),
        record('daily-old','daily','pending',{dateKey:date,scope:null,records:{e:{hoursWorked:8}}}),
        record('repair','daily','pending',{dateKey:date,scope:null,source:'ownership-repair'}),
        record('unassigned','daily','dead',{dateKey:'2026-12-02',ownerUid:null}),
        record('other-daily','daily','pending',{dateKey:'2026-12-01',ownerUid:'fiction-B'}),
        record('entities-old','entities','pending',{employees:[{id:'replace'}]}),
        record('entities-protected','entities','pending',{employees:[{id:'keep'}]}),
        record('settings-old','settings','pending',{settings:{a:1}}),
        record('closure-old','payrollClosure','pending',{closureId:'C1',closure:{id:'C1'}}),
        record('closure-other','payrollClosure','pending',{closureId:'C2',closure:{id:'C2'}}),
        record('bundle','payrollClosureBundle','pending',{closureId:'C1',closure:{id:'C1',fingerprint:'f'.repeat(10000)},employees:[{id:'e',loans:[]}],revision:'rev1',schemaVersion:4}),
        record('delete-old','delete','pending',{entity:'employee',id:'e1',schemaVersion:4}),
        record('unassigned-settings','settings','pending',{ownerUid:null})
    ]);
    return date;
}

test('actual V23 kind/status index returns exact selected rows in original primary-key order',async()=>{
    await seed();
    for (const [index,values] of [['kind',['mirror']],['kind',['payrollClosure','daily','mirror','daily']],['status',['pending','dead']],['status',['dead']],['kind',['missing']]]) {
        expect(await db.readMainQueueIndex(index,values)).toEqual(await originalScan(index,values));
    }
    expect(db.version).toBe(23);
});

test('missing legacy index falls back to full read, filters exactly and never treats it as empty',async()=>{
    db.db.close();
    const name='synthetic-527-legacy-no-index';
    await new Promise((resolve,reject)=>{
        const request=indexedDB.open(name,22);
        request.onupgradeneeded=()=>request.result.createObjectStore(OUTBOX,{keyPath:'key',autoIncrement:true});
        request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);
    });
    db=new IndexedDBService(name);await db.init();
    expect(db.db.transaction(OUTBOX).objectStore(OUTBOX).indexNames.contains('kind')).toBe(false);
    await seed();
    expect(await db.readMainQueueIndex('kind',['daily','mirror'])).toEqual(await originalScan('kind',['daily','mirror']));
    expect(await db.readMainQueueIndex('status',['dead'])).toEqual(await originalScan('status',['dead']));
});

test('selected operations use indexed read and preserve other owners, dead entries, repair and protected entities',async()=>{
    const date=await seed();
    const before=await db.get(OUTBOX,'bundle');
    bindQueue({noFullScan:true});
    await MainSyncStore.enqueueMirror({settings:{schemaVersion:4,updated:true}});
    await MainSyncStore.enqueueDaily(date,{e:{hoursWorked:9}},null);
    await MainSyncStore.enqueueEntities([{id:'new'}],[],[],4,undefined,['keep']);
    await MainSyncStore.enqueueSettings({a:2});
    await MainSyncStore.enqueuePayrollClosure({id:'C1',closedAt:200});
    await MainSyncStore.enqueueDelete('employee','e1',4);
    const all=await db.getAll(OUTBOX);
    const keys=all.map(row=>row.key);
    expect(keys).not.toContain(1);
    expect(keys).not.toContain('daily-old');
    expect(keys).not.toContain('entities-old');
    expect(keys).not.toContain('settings-old');
    expect(keys).not.toContain('closure-old');
    for(const key of ['mirror-dead','mirror-other','repair','unassigned','other-daily','entities-protected','closure-other','bundle','delete-old','unassigned-settings'])expect(keys).toContain(key);
    expect(await db.get(OUTBOX,'bundle')).toEqual(before);
    // Mixed legacy keys do not prove chronological adjacency. Preserve both rather than dropping a delete.
    expect(all.filter(r=>r.kind==='delete'&&r.id==='e1')).toHaveLength(2);
    expect(all.filter(r=>r.kind==='daily'&&r.dateKey===date&&r.source!=='ownership-repair').map(r=>r.records.e.hoursWorked)).toEqual([9]);
    for(const kind of ['mirror','daily','entities','settings','payrollClosure','delete']) expect(boundary.coalesceMainQueue).toHaveBeenCalledWith(kind,expect.any(Function),expect.any(Function));
    expect(await MainSyncStore.getUnconfirmedDailyDateKeys()).toEqual(new Set([date,'2026-12-02']));
    expect(await MainSyncStore.pendingCount()).toBe(all.filter(r=>r.ownerUid===uid&&r.status==='pending').length);
    expect(await MainSyncStore.deadCount()).toBe(all.filter(r=>r.ownerUid===uid&&r.status==='dead').length);
    expect(await MainSyncStore.unassignedCount()).toBe(all.filter(r=>!r.ownerUid&&['pending','dead'].includes(r.status)).length);
});

test('failure of indexed lookup does not enqueue or delete a previously pending row',async()=>{
    await seed();bindQueue();
    const before=await db.getAll(OUTBOX);
    boundary.coalesceMainQueue.mockRejectedValueOnce(new Error('storage read failure'));
    await expect(MainSyncStore.enqueueMirror({settings:{}})).rejects.toThrow('storage read failure');
    expect(await db.getAll(OUTBOX)).toEqual(before);
});

test('actual sync flush and dead requeue retain canonical full queue read',async()=>{
    await db.update(OUTBOX,record('bundle','payrollClosureBundle','pending',{closureId:'C',closure:{id:'C',fingerprint:'exact'},employees:[{id:'e',loans:[{id:'l',payments:[{id:'p',amount:100}]}]}],revision:'rev1',schemaVersion:4}));
    bindQueue();
    const original=await db.get(OUTBOX,'bundle');
    const guards={hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
       savePayrollEmployees:jest.fn(async()=>{throw Object.assign(new Error('permanent'),{code:'permission-denied'});}),
       savePayrollClosure:jest.fn(async()=>{}),onCloudResult:jest.fn()};
    await MainSyncStore.flush(guards);
    expect((await db.get(OUTBOX,'bundle')).status).toBe('dead');
    expect(boundary.readMainQueueIndex).not.toHaveBeenCalled();
    expect(await MainSyncStore.requeueDeadEntries()).toBe(1);
    guards.savePayrollEmployees.mockResolvedValue(undefined);
    await MainSyncStore.flush(guards);
    expect(guards.savePayrollEmployees).toHaveBeenLastCalledWith(original.employees,4);
    expect(guards.savePayrollClosure).toHaveBeenCalledWith(original.closure);
    expect(await db.getAll(OUTBOX)).toEqual([]);
    expect(boundary.readMainQueueIndex).not.toHaveBeenCalled();
});

test('multiple values share one readonly snapshot and keep mixed IndexedDB primary keys in order', async()=>{
    await seed();
    await db.batchUpdate(OUTBOX,[
        record(new Date(1000),'daily','dead',{dateKey:'2026-12-05'}),
        record(['fiction',1],'entities','pending')
    ]);
    const before=await originalScan('kind',['entities','daily']);
    const reading=db.readMainQueueIndex('kind',['entities','daily']);
    await db.update(OUTBOX,record('later','daily','pending',{dateKey:'2026-12-09'}));
    expect(await reading).toEqual(before);
    expect(await db.readMainQueueIndex('kind',['entities','daily'])).toEqual(await originalScan('kind',['entities','daily']));
});

test('abort after first successful indexed request rejects the whole selection without returning partial data',async()=>{
    await seed();
    const before=await db.getAll(OUTBOX), original=db.db.transaction.bind(db.db);
    const spy=jest.spyOn(db.db,'transaction').mockImplementationOnce((...args)=>{
        const tx=original(...args), objectStore=tx.objectStore.bind(tx);
        tx.objectStore=name=>{
            const store=objectStore(name), index=store.index.bind(store);
            store.index=idxName=>{
                const idx=index(idxName), getAll=idx.getAll.bind(idx);
                idx.getAll=(...q)=>{const req=getAll(...q);req.addEventListener('success',()=>tx.abort(),{once:true});return req;};
                return idx;
            };return store;
        };return tx;
    });
    try { await expect(db.readMainQueueIndex('kind',['mirror','daily'])).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect(await db.getAll(OUTBOX)).toEqual(before);
});

test('invalid selection is an error, never a false empty result',async()=>{
    await expect(db.readMainQueueIndex('ownerUid',[uid])).rejects.toThrow('Selección de cola inválida');
    await expect(db.readMainQueueIndex('kind',[])).rejects.toThrow('Selección de cola inválida');
    await expect(db.readMainQueueIndex('status',['pending',null])).rejects.toThrow('Selección de cola inválida');
});

test('failure of daily index read cannot certify a date as safe to discard',async()=>{
    await seed();bindQueue();
    boundary.readMainQueueIndex.mockRejectedValueOnce(new Error('storage read failed'));
    await expect(MainSyncStore.getUnconfirmedDailyDateKeys()).rejects.toThrow('storage read failed');
});

test('legacy index with valid NAME but wrong keyPath cannot omit pending dates or duplicate an updated daily',async()=>{
    db.db.close();
    const name='synthetic-527-legacy-malformed-index';
    await new Promise((resolve,reject)=>{
        const request=indexedDB.open(name,22);
        request.onupgradeneeded=()=>{
            const store=request.result.createObjectStore(OUTBOX,{keyPath:'key',autoIncrement:true});
            store.createIndex('kind','status',{unique:false});
            store.createIndex('status','kind',{unique:false});
        };
        request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);
    });
    db=new IndexedDBService(name);await db.init();
    const date=await seed();
    expect(db.db.transaction(OUTBOX).objectStore(OUTBOX).index('kind').keyPath).toBe('status');
    bindQueue({noFullScan:true});
    expect(await MainSyncStore.getUnconfirmedDailyDateKeys()).toEqual(new Set([date,'2026-12-02']));
    const before=await db.getAll(OUTBOX);
    expect(await MainSyncStore.pendingCount()).toBe(before.filter(r=>r.ownerUid===uid&&r.status==='pending').length);
    await MainSyncStore.enqueueDaily(date,{e:{hoursWorked:9}},null);
    const after=await db.getAll(OUTBOX);
    expect(after.filter(r=>r.kind==='daily'&&r.dateKey===date&&r.source!=='ownership-repair').map(r=>r.records.e.hoursWorked)).toEqual([9]);
    expect(after.find(r=>r.key==='repair')).toEqual(before.find(r=>r.key==='repair'));
});

test('sparse selections are rejected instead of returning an empty index result',async()=>{
    await expect(db.readMainQueueIndex('kind',Array(1))).rejects.toThrow('Selección de cola inválida');
});

test('legacy store with a different primary key falls back and keeps actual getAll order',async()=>{
    db.db.close();const name='synthetic-527-legacy-keypath';
    await new Promise((resolve,reject)=>{
        const request=indexedDB.open(name,22);
        request.onupgradeneeded=()=>{
            const store=request.result.createObjectStore(OUTBOX,{keyPath:'legacyId',autoIncrement:true});
            store.createIndex('kind','kind',{unique:false});store.createIndex('status','status',{unique:false});
        };
        request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);
    });
    db=new IndexedDBService(name);await db.init();
    await db.batchUpdate(OUTBOX,[
        {legacyId:1,key:'z',kind:'daily',status:'pending'},
        {legacyId:2,key:'a',kind:'mirror',status:'dead'},
        {legacyId:3,kind:'entities',status:'pending'}
    ]);
    const store=db.db.transaction(OUTBOX).objectStore(OUTBOX);
    expect(store.keyPath).toBe('legacyId');
    expect(await db.readMainQueueIndex('kind',['mirror','daily'])).toEqual(await originalScan('kind',['mirror','daily']));
    expect(await db.readMainQueueIndex('status',['dead','pending'])).toEqual(await originalScan('status',['dead','pending']));
});

test('multiEntry/unique legacy index definitions do not alter exact selection',async()=>{
    db.db.close();const name='synthetic-527-legacy-index-flags';
    await new Promise((resolve,reject)=>{
        const request=indexedDB.open(name,22);
        request.onupgradeneeded=()=>{
            const store=request.result.createObjectStore(OUTBOX,{keyPath:'key',autoIncrement:true});
            store.createIndex('kind','kind',{multiEntry:true});
            store.createIndex('status','status',{unique:true});
        };
        request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);
    });
    db=new IndexedDBService(name);await db.init();
    await db.batchUpdate(OUTBOX,[
        record('one','daily','pending'),
        record('two',['daily','mirror'],'dead'),
        record('three','mirror','unknown')
    ]);
    expect(await db.readMainQueueIndex('kind',['daily','mirror'])).toEqual(await originalScan('kind',['daily','mirror']));
    expect(await db.readMainQueueIndex('status',['pending','dead'])).toEqual(await originalScan('status',['pending','dead']));
});
