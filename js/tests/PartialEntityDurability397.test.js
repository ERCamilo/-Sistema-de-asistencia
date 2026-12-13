import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { auth } from '../modules/data/firebase.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { PositionRepository } from '../modules/services/PositionRepository.js';
import { LeaderRepository } from '../modules/services/LeaderRepository.js';
import FirebaseService, { _testResetAuthGeneration } from 'actual/services/FirebaseService.js';
if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const OUTBOX='mainSyncOutbox';
const employees=Array.from({length:5},(_,i)=>({id:'e'+i,updatedAt:1000}));
const success=items=>({written:items.length,saved:items,failed:[]});
let db,dbName,seq=0;
function bind(service){
    for(const method of ['getAll','get','update','delete','clear','atomicMutate','replacePendingOutbox','enqueueRestoreBatch','consumeRestoreReceipt','recordRestoreDecision','commitEntityOutbox','clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease']){
        indexedDBService[method].mockImplementation((...args)=>service[method](...args));
    }
    if(indexedDBService.enqueueEntityOutbox)indexedDBService.enqueueEntityOutbox.mockImplementation((...args)=>service.enqueueEntityOutbox(...args));
}
function guards(){
    return {hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,captureEntityContext:()=>FirebaseService.captureEntitySyncContext(),isEntityContextCurrent:c=>FirebaseService.isEntitySyncContextCurrent(c),
        saveEntities:(...args)=>FirebaseService.saveEntities(...args),onCloudResult:jest.fn()};
}
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:'fixture-A'};claimLocalOwnership('fixture-A');_testResetAuthGeneration();FirebaseService.resetEntityUploadTrackers();
    dbName='partial397-'+(++seq);db=new IndexedDBService(dbName);await db.init();bind(db);
    jest.spyOn(PositionRepository,'saveMany').mockImplementation(async items=>success(items));
    jest.spyOn(LeaderRepository,'saveMany').mockImplementation(async items=>success(items));
});
afterEach(()=>{db.db?.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});
test('F02.2: committed partial result survives DB reopen and loss of upload watermark',async()=>{
    let fail=true;const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>{
        const saved=fail?items.filter(e=>e.id!=='e2'):items;
        return {written:saved.length,saved,failed:fail?[{id:'e2',code:'unavailable'}]:[]};
    });
    await MainSyncStore.enqueueEntities(employees,[],[],3,"fixture-A");
    const g=guards();await MainSyncStore.flush(g);
    expect(await db.getAll(OUTBOX)).toMatchObject([{status:'pending',attempts:1,employees:[employees[2]]}]);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    FirebaseService.resetEntityUploadTrackers();fail=false;
    await MainSyncStore.flush(g);
    expect(emp.mock.calls[1][0]).toEqual([employees[2]]);
    expect(await db.getAll(OUTBOX)).toEqual([]);
});
test('F02.2: new roster enqueue cannot delete an already attempted unresolved entry',async()=>{
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>({written:0,saved:[],failed:items.map(e=>({id:e.id,code:'unavailable'}))}));
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,"fixture-A");
    await MainSyncStore.flush(guards());
    await MainSyncStore.enqueueEntities([employees[1]],[],[],3,"fixture-A");
    const rows=await db.getAll(OUTBOX);
    expect(rows).toHaveLength(2);
    expect(rows.map(r=>r.employees[0].id)).toEqual(['e0','e1']);
});
test('F02.2: failure to enqueue a replacement does not destroy the previous durable entry',async()=>{
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,"fixture-A");
    // Force a synchronous serialization failure during the replacement transaction.
    const serialize=jest.spyOn(db,'_serializeForIDB').mockImplementationOnce(()=>{throw Error('fixture serialization failure');});
    await expect(MainSyncStore.enqueueEntities([employees[1]],[],[],3,"fixture-A")).rejects.toThrow('fixture serialization failure');
    serialize.mockRestore();
    expect(await db.getAll(OUTBOX)).toMatchObject([{employees:[employees[0]]}]);
});

test('F02.2: successful employee checkpoint survives subsequent position failure and reopen',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    const positions=[{id:'p0',updatedAt:1000}];
    PositionRepository.saveMany.mockRejectedValueOnce(Object.assign(Error('fixture offline'),{code:'unavailable'}));
    await MainSyncStore.enqueueEntities(employees,positions,[],3,"fixture-A");
    await MainSyncStore.flush(guards());
    expect(await db.getAll(OUTBOX)).toMatchObject([{employees:[],positions,status:'pending'}]);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    FirebaseService.resetEntityUploadTrackers();
    await MainSyncStore.flush(guards());
    expect(emp).toHaveBeenCalledTimes(1);
    expect(await db.getAll(OUTBOX)).toEqual([]);
});

test('F02.2: failed checkpoint never reports full cloud success; original remains retryable',async()=>{
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    const commit=db.commitEntityOutbox.bind(db);
    indexedDBService.commitEntityOutbox.mockImplementation((key,patch,ownerUid,expectedStatus,lease)=>{
        if(patch&&Array.isArray(patch.employees))return Promise.reject(Error('fixture storage failure'));
        return commit(key,patch,ownerUid,expectedStatus,lease);
    });
    await MainSyncStore.enqueueEntities(employees,[],[],3,"fixture-A");
    const g=guards();await MainSyncStore.flush(g);
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
    expect(await db.getAll(OUTBOX)).toMatchObject([{employees,status:'pending',attempts:1}]);
});

test('F02.2: purge while SDK write is pending never resurrects its outbox row',async()=>{
    let release,entered;
    const started=new Promise(resolve=>{entered=resolve;});
    const pending=new Promise(resolve=>{release=resolve;});
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(()=>{entered();return pending;});
    await MainSyncStore.enqueueEntities(employees,[],[],3,"fixture-A");
    const g=guards(),flush=MainSyncStore.flush(g);
    await started;await MainSyncStore.clearAll();release(success(employees));await flush;
    expect(await db.getAll(OUTBOX)).toEqual([]);
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
});

test('F02.2: replacement in a second DB connection preserves the row already claimed for cloud sync',async()=>{
    let release,entered;
    const started=new Promise(resolve=>{entered=resolve;});
    const pending=new Promise(resolve=>{release=resolve;});
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(()=>{entered();return pending;});
    await MainSyncStore.enqueueEntities(employees,[],[],3,"fixture-A");
    const g=guards(),flush=MainSyncStore.flush(g);await started;
    const peer=new IndexedDBService(dbName);await peer.init();
    try{
        await peer.enqueueEntityOutbox({kind:'entities',ownerUid:'fixture-A',employees:[{id:'new',updatedAt:2000}],positions:[],leaders:[],schemaVersion:3,status:'pending',ts:2000});
        expect(await peer.getAll(OUTBOX)).toHaveLength(2);
        release({written:4,saved:employees.filter(e=>e.id!=='e2'),failed:[{id:'e2',code:'unavailable'}]});
        await flush;
        expect((await peer.getAll(OUTBOX)).map(row=>row.employees.map(e=>e.id))).toEqual([['e2'],['new']]);
    }finally{peer.db.close();}
});

test('F02.3: coalescing and checkpoints cannot overwrite another owner or adopt legacy rows',async()=>{
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,"fixture-A");
    await db.update(OUTBOX,{kind:'entities',employees:[employees[1]],positions:[],leaders:[],schemaVersion:3,status:'pending'});
    claimLocalOwnership('fixture-B');
    await MainSyncStore.enqueueEntities([employees[2]],[],[],3,"fixture-B");
    await MainSyncStore.enqueueEntities([employees[3]],[],[],3,"fixture-B");
    const rows=await db.getAll(OUTBOX);
    expect(rows.map(r=>[r.ownerUid,r.employees[0].id])).toEqual([['fixture-A','e0'],[undefined,'e1'],['fixture-B','e2'],['fixture-B','e3']]);
    expect(await db.commitEntityOutbox(rows[0].key,null,'fixture-B')).toBe(false);
    expect(await db.commitEntityOutbox(rows[1].key,null,'fixture-B')).toBe(false);
    expect(await db.getAll(OUTBOX)).toHaveLength(4);
    auth.currentUser={uid:'fixture-B'};
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await MainSyncStore.flush(guards());
    expect(emp.mock.calls.map(call=>call[0])).toEqual([[employees[2]],[employees[3]]]);
    expect((await db.getAll(OUTBOX)).map(r=>r.employees[0].id)).toEqual(['e0','e1']);
});

test('F02.3: an unverified producer cannot implicitly adopt a newly changed device owner',async()=>{
    claimLocalOwnership('fixture-B');
    await MainSyncStore.enqueueEntities(employees,[],[],3);
    expect(await db.getAll(OUTBOX)).toMatchObject([{ownerUid:null,employees}]);
    auth.currentUser={uid:'fixture-B'};
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await MainSyncStore.flush(guards());
    expect(emp).not.toHaveBeenCalled();
    expect(await db.getAll(OUTBOX)).toHaveLength(1);
});

test('F02.4: two connections enqueue distinct snapshots without losing an absent employee',async()=>{
    const peer=new IndexedDBService(dbName);await peer.init();
    try{
        await Promise.all([
            MainSyncStore.enqueueEntities([employees[0]],[],[],3,'fixture-A'),
            peer.enqueueEntityOutbox({kind:'entities',ownerUid:'fixture-A',employees:[employees[1]],positions:[],leaders:[],schemaVersion:3,status:'pending',ts:2000})
        ]);
        const rows=await db.getAll(OUTBOX);
        expect(rows.flatMap(r=>r.employees.map(e=>e.id)).sort()).toEqual(['e0','e1']);
    }finally{peer.db.close();}
});
test('F02.4: repeated identical snapshots collapse without crossing a delete barrier',async()=>{
    for(let i=0;i<10;i++)await MainSyncStore.enqueueEntities([employees[0]],[],[],3,'fixture-A');
    expect(await db.getAll(OUTBOX)).toHaveLength(1);
    await db.update(OUTBOX,{kind:'delete',entity:'employee',id:'e0',schemaVersion:3,status:'pending'});
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,'fixture-A');
    expect((await db.getAll(OUTBOX)).map(r=>r.kind)).toEqual(['entities','delete','entities']);
});
test('F02.4: blocked legacy and foreign rows are visible as blocked, not as confirmed',async()=>{
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,'fixture-A');
    await MainSyncStore.enqueueEntities([employees[1]],[],[],3,'fixture-B');
    await MainSyncStore.enqueueEntities([employees[2]],[],[],3);
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({pending:3,runnable:1,blockedForeign:1,blockedUnowned:1,dead:0,verified:true});
    await MainSyncStore.flush(guards());
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({pending:2,runnable:0,blockedForeign:1,blockedUnowned:1,verified:true});
});
test('F02.4: requeue after purge cannot resurrect a dead entity entry',async()=>{
    await db.update(OUTBOX,{kind:'entities',ownerUid:'fixture-A',employees,positions:[],leaders:[],status:'dead',attempts:5});
    const original=db.getAll.bind(db);
    indexedDBService.getAll.mockImplementationOnce(async (...args)=>{const rows=await original(...args);await db.clear(OUTBOX);return rows;});
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    expect(await db.getAll(OUTBOX)).toEqual([]);
});
test('F02.4: auth transition preserves all pending rows, explicit wipe still clears all',async()=>{
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,'fixture-A');
    await MainSyncStore.enqueueEntities([employees[1]],[],[],3);
    await db.update(OUTBOX,{kind:'mirror',snapshot:{},status:'pending'});
    expect(await MainSyncStore.clearForAuthTransition()).toBe(true);
    expect((await db.getAll(OUTBOX)).map(r=>r.kind)).toEqual(['entities','entities','mirror']);
    expect(await MainSyncStore.clearAll()).toBe(true);
    expect(await db.getAll(OUTBOX)).toEqual([]);
});

test('F02.4: queue status reports inaccessible storage as unverified, not zero',async()=>{
    indexedDBService.getAll.mockRejectedValueOnce(Error('fixture IDB unavailable'));
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({pending:null,runnable:null,verified:false});
});

test('F02.4: retry only revives dead entity work of the verified account',async()=>{
    for(const ownerUid of ['fixture-A','fixture-B',null]){
        await db.update(OUTBOX,{kind:'entities',ownerUid,employees,positions:[],leaders:[],status:'dead',attempts:5});
    }
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(1);
    expect((await db.getAll(OUTBOX)).map(r=>[r.ownerUid,r.status])).toEqual([['fixture-A','pending'],['fixture-B','dead'],[null,'dead']]);
});

test('F02.4b: expired lease cannot renew and stale checkpoint cannot remove an entity row',async()=>{
    await MainSyncStore.enqueueEntities(employees,[],[],3,'fixture-A');
    const [row]=await db.getAll(OUTBOX);
    const name='fixture-expiry',now=Date.now();
    await db.acquireLease(name,'old',1,now-100);
    expect(await db.renewLease(name,'old',120000,now)).toBe(false);
    const peer=new IndexedDBService(dbName);await peer.init();
    try{
        expect(await peer.acquireLease(name,'new',120000,now)).toBe(true);
        expect(await db.commitEntityOutbox(row.key,null,'fixture-A','pending',{name,ownerId:'old'})).toBe(false);
        expect(await peer.getAll(OUTBOX)).toHaveLength(1);
        expect(await peer.commitEntityOutbox(row.key,null,'fixture-A','pending',{name,ownerId:'new'})).toBe(true);
    }finally{peer.db.close();}
});

test('F02.4b: a lease takeover during SDK await prevents stale progress and success',async()=>{
    let release,entered;
    const started=new Promise(resolve=>{entered=resolve;});
    const pending=new Promise(resolve=>{release=resolve;});
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(()=>{entered();return pending;});
    await MainSyncStore.enqueueEntities(employees,[],[],3,'fixture-A');
    const g=guards(),flush=MainSyncStore.flush(g);
    await started;
    const peer=new IndexedDBService(dbName);await peer.init();
    try{
        expect(await peer.acquireLease('attendance-app-main-sync-outbox','other-tab',120000,Date.now()+240000)).toBe(true);
        release(success(employees));await flush;
        expect(await peer.getAll(OUTBOX)).toMatchObject([{employees,status:'pending'}]);
        expect(g.onCloudResult).not.toHaveBeenCalled();
    }finally{peer.db.close();}
});

test('F02.4c.2: older changed employee must remain unconfirmed, not disappear from outbox',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await FirebaseService.saveEntities([{...employees[0],updatedAt:2000,name:'confirmed'}],[],[],3);
    const stale={...employees[0],updatedAt:1000,name:'edited after clock rollback'};
    await MainSyncStore.enqueueEntities([stale,employees[1]],[],[],3,'fixture-A');
    const g=guards();await MainSyncStore.flush(g);
    expect(emp.mock.calls[1][0]).toEqual([employees[1]]);
    expect(await db.getAll(OUTBOX)).toMatchObject([{employees:[stale],status:'dead'}]);
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
});

test('F02.4c.2: invalid and duplicate IDs stay pending for review while valid peer is confirmed',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    const ambiguous=[{id:'e0',name:'one',updatedAt:1000},{id:'e0',name:'two',updatedAt:1000},{name:'missing ID'},{id:'a/b'},{id:' e1 '}];
    await MainSyncStore.enqueueEntities([...ambiguous,employees[1]],[],[],3,'fixture-A');
    const g=guards();await MainSyncStore.flush(g);
    expect(emp.mock.calls[0][0]).toEqual([employees[1]]);
    expect(await db.getAll(OUTBOX)).toMatchObject([{employees:ambiguous,status:'dead'}]);
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
});

test.each([['positions',PositionRepository],['leaders',LeaderRepository]])('F02.4c.2: %s duplicate numeric/string IDs cannot acknowledge one another',async(field,repo)=>{
    const ambiguous=[{id:42,updatedAt:1000,name:'first'},{id:'42',updatedAt:1000,name:'second'}];
    const valid={id:'valid',updatedAt:1000};
    const catalog=[...ambiguous,valid];
    await MainSyncStore.enqueueEntities([],field==='positions'?catalog:[],field==='leaders'?catalog:[],3,'fixture-A');
    const g=guards();await MainSyncStore.flush(g);
    expect(repo.saveMany.mock.calls[0][0]).toEqual([valid]);
    expect(await db.getAll(OUTBOX)).toMatchObject([{[field]:ambiguous,status:'dead'}]);
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
});

test('F02.4c.3: known remote conflict survives reload and is not retried with transient peer',async()=>{
    const catalog=[{id:'p-conflict',updatedAt:1000},{id:'p-offline',updatedAt:1000}];
    PositionRepository.saveMany.mockImplementationOnce(async()=>({written:0,saved:[],failed:[
        {id:'p-conflict',code:'failed-precondition',reviewReason:'remote-newer'},
        {id:'p-offline',code:'unavailable'}
    ]})).mockImplementation(async items=>success(items));
    await MainSyncStore.enqueueEntities([],catalog,[],3,'fixture-A');
    const g=guards();await MainSyncStore.flush(g);
    expect(await db.getAll(OUTBOX)).toMatchObject([{positions:catalog,status:'pending',entityReview:{positions:['remote-newer',null]}}]);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    await MainSyncStore.flush(g);
    expect(PositionRepository.saveMany.mock.calls[1][0]).toEqual([catalog[1]]);
    expect(await db.getAll(OUTBOX)).toMatchObject([{positions:[catalog[0]],status:'dead',entityReview:{positions:['remote-newer']}}]);
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({reviewEntities:1,reviewReasons:{'remote-newer':1}});
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
});

test('F02.4c.3: duplicate and invalid ID causes persist without needing a cloud call',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await MainSyncStore.enqueueEntities([{id:'x'},{id:'x'},{}],[],[],3,'fixture-A');
    await MainSyncStore.flush(guards());
    expect(emp).not.toHaveBeenCalled();
    expect(await db.getAll(OUTBOX)).toMatchObject([{status:'dead',entityReview:{employees:['duplicate-id','duplicate-id','invalid-id']}}]);
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    expect(await MainSyncStore.getQueueStatus('fixture-B')).toMatchObject({reviewEntities:0,reviewReasons:{}});
});

test('F02.4c.3: generic failed-precondition is not misclassified as a known data conflict',async()=>{
    const catalog=[{id:'p-generic',updatedAt:1000}];
    PositionRepository.saveMany.mockImplementationOnce(async()=>({written:0,saved:[],failed:[{id:catalog[0].id,code:'failed-precondition',reviewReason:'untrusted-backend-text'}]}))
        .mockImplementation(async items=>success(items));
    await MainSyncStore.enqueueEntities([],catalog,[],3,'fixture-A');
    const g=guards();await MainSyncStore.flush(g);
    expect(await db.getAll(OUTBOX)).toMatchObject([{status:'dead',entityReview:{positions:null}}]);
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({reviewEntities:0,reviewReasons:{}});
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(1);
    await MainSyncStore.flush(g);
    expect(await db.getAll(OUTBOX)).toEqual([]);
});

test('F02.4c.3: corrupt review metadata cannot release an ambiguous entity',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await db.update(OUTBOX,{kind:'entities',ownerUid:'fixture-A',employees:[employees[0]],positions:[],leaders:[],schemaVersion:3,status:'pending',entityReview:{employees:['duplicate-id',null]}});
    const g=guards();await MainSyncStore.flush(g);
    expect(emp).not.toHaveBeenCalled();
    expect(await db.getAll(OUTBOX)).toMatchObject([{employees:[employees[0]],status:'dead'}]);
    expect(g.onCloudResult.mock.calls.some(([ok])=>ok)).toBe(false);
});

test('F02.4c.3: local temporal conflict is durable and is not released by bulk retry',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await FirebaseService.saveEntities([{...employees[0],updatedAt:2000}],[],[],3);
    await MainSyncStore.enqueueEntities([employees[0]],[],[],3,'fixture-A');
    await MainSyncStore.flush(guards());
    expect(await db.getAll(OUTBOX)).toMatchObject([{status:'dead',entityReview:{employees:['local-clock-regressed']}}]);
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({reviewEntities:1,reviewReasons:{'local-clock-regressed':1}});
    expect(emp).toHaveBeenCalledTimes(1);
});

test('F02.4e: simulated quota failure aborts identical-tail replacement and preserves previous durable row',async()=>{
    await MainSyncStore.enqueueEntities(employees,[],[],3,'fixture-A');
    const original=await db.getAll(OUTBOX);
    const add=jest.spyOn(IDBObjectStore.prototype,'add').mockImplementationOnce(()=>{
        throw new DOMException('Synthetic storage quota exhausted','QuotaExceededError');
    });
    try {
        await expect(MainSyncStore.enqueueEntities(employees,[],[],3,'fixture-A')).rejects.toMatchObject({name:'QuotaExceededError'});
    }finally{add.mockRestore();}
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    expect(await db.getAll(OUTBOX)).toEqual(original);
});

test('F02.5a: outbox put request success is not durable if the transaction aborts',async()=>{
    const original=IDBObjectStore.prototype.put;
    const put=jest.spyOn(IDBObjectStore.prototype,'put').mockImplementationOnce(function(...args){
        const req=original.apply(this,args);
        req.addEventListener('success',()=>this.transaction.abort());
        return req;
    });
    try{
        await expect(db.update(OUTBOX,{kind:'settings',settings:{fixture:1},status:'pending'})).rejects.toBeDefined();
    }finally{put.mockRestore();}
    expect(await db.getAll(OUTBOX)).toEqual([]);
});

describe('F02.5b — reemplazos durables de pendientes',()=>{
    const cases=[
        ['mirror',()=>MainSyncStore.enqueueMirror({settings:{localUpdatedAt:1000},fixture:'first'}),()=>MainSyncStore.enqueueMirror({settings:{localUpdatedAt:2000},fixture:'second'})],
        ['daily',()=>MainSyncStore.enqueueDaily('2026-01-01',{e1:{hours:8}}),()=>MainSyncStore.enqueueDaily('2026-01-01',{e1:{hours:9}})],
        ['settings',()=>MainSyncStore.enqueueSettings({theme:'first'}),()=>MainSyncStore.enqueueSettings({theme:'second'})],
        ['payrollClosure',()=>MainSyncStore.enqueuePayrollClosure({id:'fixture',status:'closed'}),()=>MainSyncStore.enqueuePayrollClosure({id:'fixture',status:'voided'})]
    ];
    test.each(cases)('%s: failed replacement preserves durable previous entry after reopen',async(_,first,second)=>{
        await first();
        const original=await db.getAll(OUTBOX);
        const serialize=jest.spyOn(db,'_serializeForIDB').mockImplementationOnce(()=>{throw Error('synthetic admission failure');});
        try{await expect(second()).rejects.toThrow('synthetic admission failure');}
        finally{serialize.mockRestore();}
        db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
        expect(await db.getAll(OUTBOX)).toEqual(original);
    });
    test('same date in two works retains both scoped attendance snapshots',async()=>{
        const date='2026-01-01';
        const a={enabled:true,projectId:'A',defaultProjectId:'A'},b={enabled:true,projectId:'B',defaultProjectId:'A'};
        await MainSyncStore.enqueueDaily(date,{e1:{hours:8}},a);
        await MainSyncStore.enqueueDaily(date,{e2:{hours:9}},b);
        await MainSyncStore.enqueueDaily(date,{e1:{hours:10}},a);
        const rows=await db.getAll(OUTBOX);
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({scope:a,records:{e1:{hours:10}}}),expect.objectContaining({scope:b,records:{e2:{hours:9}}})]));
    });
    test('attempted daily entry and ownership-repair patch are not replaced by a fresh daily snapshot',async()=>{
        const date='2026-01-01';
        await db.update(OUTBOX,{kind:'daily',dateKey:date,status:'pending',attempts:1,records:{e1:{hours:8}}});
        await MainSyncStore.enqueueDailyRepairPatch(date,{e2:{hours:9}});
        await MainSyncStore.enqueueDaily(date,{e3:{hours:10}});
        expect(await db.getAll(OUTBOX)).toHaveLength(3);
    });
});

test('F02.5b: quota failure after scheduling cursor deletes rolls back the replacement',async()=>{
    await MainSyncStore.enqueueSettings({theme:'first'});
    const original=await db.getAll(OUTBOX);
    const add=jest.spyOn(IDBObjectStore.prototype,'add').mockImplementationOnce(()=>{
        throw new DOMException('Synthetic exhausted quota','QuotaExceededError');
    });
    try{await expect(MainSyncStore.enqueueSettings({theme:'second'})).rejects.toMatchObject({name:'QuotaExceededError'});}
    finally{add.mockRestore();}
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    expect(await db.getAll(OUTBOX)).toEqual(original);
});

test('F02.5b: two DB connections serialize replacements without losing the newer committed row',async()=>{
    const peer=new IndexedDBService(dbName);await peer.init();
    const entry=theme=>({kind:'settings',settings:{theme},status:'pending',ts:1000});
    const replace=(old,next)=>old.kind===next.kind&&old.status==='pending'&&!old.attempts;
    try{
        await MainSyncStore.enqueueSettings({theme:'initial'});
        const first=db.replacePendingOutbox(entry('first'),replace);
        const second=peer.replacePendingOutbox(entry('second'),replace);
        const keys=await Promise.all([first,second]);
        expect(new Set(keys).size).toBe(2);
        const rows=await db.getAll(OUTBOX);
        expect(rows).toHaveLength(1);
        expect(rows[0].key).toBe(Math.max(...keys));
        expect(rows[0].settings.theme).toBe(keys[0]>keys[1]?'first':'second');
    }finally{peer.db.close();}
});

test('F02.5b: explicit foreign owner, dead closure and different project cannot be replaced',async()=>{
    const original=[
        {kind:'settings',ownerUid:'fixture-B',settings:{theme:'foreign'},status:'pending'},
        {kind:'payrollClosure',closureId:'same',closure:{id:'same',projectId:'A',status:'closed'},status:'dead',attempts:5},
        {kind:'payrollClosure',closureId:'same',closure:{id:'same',projectId:'B',status:'closed'},status:'pending'}
    ];
    for(const row of original)await db.update(OUTBOX,row);
    await MainSyncStore.enqueueSettings({theme:'local'});
    await MainSyncStore.enqueuePayrollClosure({id:'same',projectId:'A',status:'voided'});
    expect(await db.getAll(OUTBOX)).toHaveLength(5);
    expect(await db.getAll(OUTBOX)).toEqual(expect.arrayContaining(original.map(row=>expect.objectContaining(row))));
});

describe('F02.5b.2 — exact payroll bundle confirmation',()=>{
    const bundle=(revision)=>({key:'payroll:fixture',kind:'payrollClosureBundle',ownerUid:'fixture-A',closureId:'fixture',
        closure:{id:'fixture',status:revision===1?'closed':'voided'},employees:[{id:'e1',updatedAt:revision}],schemaVersion:3,ts:1000,status:'pending'});
    test.each(['success','failure'])('late %s of older closure cannot delete or overwrite replacement at identical key and timestamp',async mode=>{
        const peer=new IndexedDBService(dbName);await peer.init();
        await db.update(OUTBOX,bundle(1));
        let enter,release,reject;
        const started=new Promise(r=>{enter=r;});
        const wait=new Promise((r,j)=>{release=r;reject=j;});
        const g={...guards(),savePayrollEmployees:jest.fn().mockResolvedValue(),savePayrollClosure:jest.fn().mockImplementationOnce(()=>{enter();return wait;}).mockResolvedValue()};
        const running=MainSyncStore.flush(g);
        try{
            await started;
            await peer.update(OUTBOX,bundle(2));
            if(mode==='success')release();else reject(Object.assign(Error('synthetic offline'),{code:'unavailable'}));
            await running;
            expect(await db.getAll(OUTBOX)).toEqual([bundle(2)]);
            expect(g.onCloudResult).not.toHaveBeenCalled();
            await MainSyncStore.flush(g);
            expect(g.savePayrollClosure.mock.calls.map(c=>c[0].status)).toEqual(['closed','voided']);
            expect(await db.getAll(OUTBOX)).toEqual([]);
        }finally{release();await running.catch(()=>{});peer.db.close();}
    });
    test('new bundle during employee write prevents sending obsolete closure',async()=>{
        await db.update(OUTBOX,bundle(1));
        const g={...guards(),savePayrollEmployees:jest.fn().mockImplementationOnce(()=>db.update(OUTBOX,bundle(2))).mockResolvedValue(),
            savePayrollClosure:jest.fn().mockResolvedValue()};
        await MainSyncStore.flush(g);
        expect(g.savePayrollClosure).not.toHaveBeenCalled();
        expect(await db.getAll(OUTBOX)).toEqual([bundle(2)]);
        await MainSyncStore.flush(g);
        expect(g.savePayrollClosure).toHaveBeenCalledWith(bundle(2).closure);
        expect(await db.getAll(OUTBOX)).toEqual([]);
    });
    test('account transition retains verified and explicitly unverified work without adopting',async()=>{
        await MainSyncStore.enqueueMirror({settings:{}},'fixture-A');
        await MainSyncStore.enqueueDaily('2026-01-01',{e1:{hours:8}},null,'fixture-B');
        await MainSyncStore.enqueueSettings({theme:'dark'},null);
        await MainSyncStore.enqueueDelete('employee','e1',3);
        await db.update(OUTBOX,bundle(1));
        const original=await db.getAll(OUTBOX);
        await MainSyncStore.clearForAuthTransition();
        expect(await db.getAll(OUTBOX)).toEqual(original);
        expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({runnable:2,blockedForeign:1,blockedUnowned:2});
    });
});

test('F02.5b.3: real producer stages owned delete and only outbox executes it',async()=>{
    const {enqueueCloudEmployeeDelete,clearPendingCloudDeletes,getPendingCloudDeletes}=await import('../modules/services/PersistenceService.js');
    const {state}=await import('../modules/core/AppState.js');
    const previousSettings=state.settings;state.settings={...state.settings,schemaVersion:3};
    globalThis.currentUser={uid:'fixture-A'};
    clearPendingCloudDeletes();
    try{
        await enqueueCloudEmployeeDelete('owned-fixture-delete');
        expect(await db.getAll(OUTBOX)).toMatchObject([{kind:'delete',ownerUid:'fixture-A',id:'owned-fixture-delete'}]);
        expect(getPendingCloudDeletes()).not.toContain('owned-fixture-delete');
        const g={...guards(),deleteEntity:jest.fn().mockResolvedValue(),requireVerifiedOwner:true};
        await MainSyncStore.flush(g);
        expect(g.deleteEntity.mock.calls.map(c=>c.slice(0,2))).toEqual([['employee','owned-fixture-delete']]);
        expect(await db.getAll(OUTBOX)).toEqual([]);
    }finally{clearPendingCloudDeletes();globalThis.currentUser=null;state.settings=previousSettings;}
});

test('F02.5b.3: production strict guard blocks historical rows even without owner field',async()=>{
    await db.update(OUTBOX,{kind:'settings',settings:{theme:'historical'},status:'pending'});
    const g={...guards(),saveSettings:jest.fn(),requireVerifiedOwner:true};
    await MainSyncStore.flush(g);
    expect(g.saveSettings).not.toHaveBeenCalled();
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({runnable:0,blockedUnowned:1});
    expect(await db.getAll(OUTBOX)).toHaveLength(1);
});

describe('F02.5d.2 — durable restore operation receipts',()=>{
    const snapshot={employees:[],positions:[],leaders:[],attendance:{
        'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'A',hoursWorked:8},
        'e2-2026-12-01':{employeeId:'e2',date:'2026-12-01',projectId:'B',hoursWorked:9}
    },settings:{schemaVersion:4,localUpdatedAt:1000}};
    const scope={enabled:true,projectId:'A',defaultProjectId:'A'};
    const setup=()=>MainSyncStore.enqueueRestoreBatch(snapshot,scope,'fixture-A');
    const writers=()=>({...guards(),saveDaily:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveEntities:jest.fn().mockResolvedValue()});
    test('restore registers both projects and confirms every durable operation after reopen',async()=>{
        const receipt=await setup();
        const rows=await db.getAll(OUTBOX);
        expect(rows.filter(r=>r.kind==='daily').map(r=>[r.scope.projectId,Object.keys(r.records)])).toEqual([['A',['e1-2026-12-01']],['B',['e2-2026-12-01']]]);
        expect(receipt.keys).toHaveLength(5);
        const g=writers();await MainSyncStore.flush(g);
        db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
        expect(await MainSyncStore.consumeRestoreReceipt(receipt,'fixture-B')).toBe(false);
        expect(await MainSyncStore.consumeRestoreReceipt(receipt,'fixture-A')).toBe(true);
        expect(await db.getAll(OUTBOX)).toEqual([]);
        expect(g.saveDaily).toHaveBeenCalledTimes(2);
    });
    test('empty queue after peer purge is not proof of processed restore',async()=>{
        const receipt=await setup();
        const peer=new IndexedDBService(dbName);await peer.init();
        try{await peer.clear(OUTBOX);expect(await MainSyncStore.consumeRestoreReceipt(receipt,'fixture-A')).toBe(false);}
        finally{peer.db.close();}
    });
    test('ordinary edits cannot compact an admitted restore operation',async()=>{
        const receipt=await setup();
        await MainSyncStore.enqueueDaily('2026-12-01',{},scope,'fixture-A');
        await MainSyncStore.enqueueSettings({theme:'new'},'fixture-A');
        await MainSyncStore.enqueueMirror({settings:{}},'fixture-A');
        const rows=await db.getAll(OUTBOX);
        expect(receipt.keys.every(key=>rows.some(r=>r.key===key))).toBe(true);
    });
    test('partial completion and wrong key list cannot consume receipts',async()=>{
        const receipt=await setup();
        const g=writers();g.saveSettings.mockRejectedValueOnce(Object.assign(Error('offline'),{code:'unavailable'}));
        await MainSyncStore.flush(g);
        expect(await MainSyncStore.consumeRestoreReceipt(receipt,'fixture-A')).toBe(false);
        expect(await MainSyncStore.consumeRestoreReceipt({...receipt,keys:receipt.keys.slice(0,1)},'fixture-A')).toBe(false);
        expect((await db.getAll(OUTBOX)).some(r=>r.status==='confirmed')).toBe(true);
        await MainSyncStore.flush(g);
        expect(await MainSyncStore.consumeRestoreReceipt(receipt,'fixture-A')).toBe(true);
    });
    test('atomic admission abort cannot leave partial restore rows',async()=>{
        const add=IDBObjectStore.prototype.add;let calls=0;
        const spy=jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(...args){
            if(++calls===2)throw new DOMException('synthetic quota','QuotaExceededError');
            return add.apply(this,args);
        });
        try{await expect(setup()).rejects.toMatchObject({name:'QuotaExceededError'});}
        finally{spy.mockRestore();}
        expect(await db.getAll(OUTBOX)).toEqual([]);
    });
    test('legacy attendance without resolved default cannot be silently assigned to active project',async()=>{
        const p={...snapshot,attendance:{'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',hoursWorked:8}}};
        await expect(MainSyncStore.enqueueRestoreBatch(p,{...scope,defaultProjectId:null},'fixture-A')).rejects.toMatchObject({code:'failed-precondition'});
        expect(await db.getAll(OUTBOX)).toEqual([]);
    });
});

test('restore operation verifier requires complete exact-owner receipts after reload, never mere absence',async()=>{
    const snapshot={employees:[],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}};
    const receipt=await MainSyncStore.enqueueRestoreBatch(snapshot,{enabled:false},'fixture-A');
    const g={...guards(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue(),saveEntities:jest.fn().mockResolvedValue()};
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    await MainSyncStore.flush(g);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-B')).toBe(false);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
});

test('restore local commit includes roster and all dates even when dateKeys were supplied; rollback on unknown project',async()=>{
    const dataset={employees:[{id:'e1',projectId:'A',name:'first'},{id:'e2',projectId:'B',name:'second'}],
        positions:[],leaders:[{id:'l1',projectId:'B'}],attendance:{'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'A',hoursWorked:8},
            'e2-2026-12-01':{employeeId:'e2',date:'2026-12-01',projectId:'B',hoursWorked:9}},settings:{schemaVersion:4}};
    await db.update('projects',{id:'A'});await db.update('projects',{id:'B'});
    const opts={restoreAllProjects:true,dateKeys:['2026-12-01'],entityScope:{enabled:true,projectId:null,defaultProjectId:'A'},ensureRestoreCurrent:()=>true};
    await db.saveState(dataset,opts);
    expect(await db.getAll('employees')).toEqual(expect.arrayContaining(dataset.employees));
    expect(await db.getAll('leaders')).toEqual(dataset.leaders);
    expect(await db.getAll('attendance')).toHaveLength(2);
    const invalid={...dataset,employees:[{...dataset.employees[0],name:'changed'}, {...dataset.employees[1],projectId:'unknown'}]};
    await expect(db.saveState(invalid,opts)).rejects.toThrow();
    expect(await db.getAll('employees')).toEqual(expect.arrayContaining(dataset.employees));
});

test('financial restore outbox blocks payroll on failed entity evidence, not on independent cash',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'e1'}],positions:[],leaders:[],schemaVersion:4},
        {kind:'restoreCash',col:'movements',record:{id:'m1'}},{kind:'restorePayroll',closure:{id:'c1'}}],'fixture-A','finance-dependency');
    const g={...guards(),saveEntities:jest.fn().mockRejectedValue(Object.assign(Error('conflict'),{code:'failed-precondition'})),
        saveRestoreCash:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveRestoreCash).toHaveBeenCalledTimes(1);
    expect(g.saveRestorePayroll).not.toHaveBeenCalled();
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    expect((await db.getAll(OUTBOX)).map(row=>row.status)).toEqual(['dead','confirmed','pending']);
});
test('financial restore without a remote writer fails closed',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'restoreCash',col:'projects',record:{id:'pc1'}}],'fixture-A','finance-no-writer');
    await MainSyncStore.flush(guards());
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    expect((await db.getAll(OUTBOX))[0].status).toBe('dead');
});

test('main restore admission commits two catalogued projects and receipts in one transaction',async()=>{
    const dataset={employees:[{id:'e1',projectId:'A'},{id:'e2',projectId:'B'}],positions:[],leaders:[],
        attendance:{'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'A',hoursWorked:8},
        'e2-2026-12-01':{employeeId:'e2',date:'2026-12-01',projectId:'B',hoursWorked:10}},settings:{schemaVersion:4}};
    const scope={enabled:true,projectId:'A',defaultProjectId:'A'};
    const options={restoreAllProjects:true,entityScope:{...scope,projectId:null},ensureRestoreCurrent:()=>true};
    await db.update('projects',{id:'A'});await db.update('projects',{id:'B'});
    const receipt=await MainSyncStore.enqueueRestoreBatch(dataset,scope,'fixture-A',{state:dataset,options});
    expect(receipt.keys).toHaveLength(5);
    expect(await db.getAll('employees')).toEqual(dataset.employees);
    expect((await db.getAll('attendance')).map(r=>r.hoursWorked)).toEqual([8,10]);
    const rows=await db.getAll(OUTBOX);
    expect(rows.filter(r=>r.kind==='daily').map(r=>r.scope.projectId)).toEqual(['A','B']);
    const invalid={...dataset,employees:[...dataset.employees,{id:'bad',projectId:'unknown'}]};
    await expect(MainSyncStore.enqueueRestoreBatch(invalid,scope,'fixture-A',{state:invalid,options})).rejects.toThrow();
    expect(await db.getAll('employees')).toEqual(dataset.employees);
    expect(await db.getAll(OUTBOX)).toEqual(rows);
});
test('cash remote reconciliation retains existing local recovery revision and never publishes blocked candidate',async()=>{
    const current={id:'m1',projectId:'p1',periodId:'period1',amount:900};
    await db.update('pettyCashMovements',current);
    const admitted=await db.enqueueRestoreBatch([{kind:'restoreCash',col:'movements',record:{...current,amount:250}},
        {kind:'restoreCash',col:'movements',record:{id:'missing',amount:100}}],'fixture-A','listener-protection');
    const row=await db.get(OUTBOX,admitted.keys[0]);
    await db.update(OUTBOX,{...row,status:'dead',restoreLocalConflict:true});
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    const remote=[{...current,amount:555},{id:'missing',amount:222},{id:'unrelated',amount:8}];
    const merged=await db.reconcilePettyCashSnapshot('pettyCashMovements',()=>remote);
    expect(merged).toEqual(expect.arrayContaining([current,{id:'unrelated',amount:8}]));
    expect(merged.some(r=>r.id==='missing')).toBe(false);
    expect(await db.get('pettyCashMovements','m1')).toEqual(current);
    expect(await db.get(OUTBOX,admitted.keys[0])).toMatchObject({status:'dead',record:{amount:250}});
});
test('foreign recovery queue cannot shield the current account from a valid cash listener update',async()=>{
    await db.update('pettyCashMovements',{id:'same',amount:100});
    await db.enqueueRestoreBatch([{kind:'restoreCash',col:'movements',record:{id:'same',amount:250}}],'fixture-B','foreign-listener');
    expect(await db.reconcilePettyCashSnapshot('pettyCashMovements',()=>[{id:'same',amount:300}],{expectedUid:'fixture-A'})).toEqual([{id:'same',amount:300}]);
});

test('restore payroll proof: missing reference is retained for review while independent cash is admitted',async()=>{
    const {buildPayrollClosure,buildPayrollClosureSnapshot}=await import('../modules/features/payroll/PayrollClosure.js');
    const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,
        rows:[{_employeeId:'e1',_number:'1',_employeeName:'Fixture',_brutoOriginal:1000,_loans:250,monto:750}],
        paymentRefs:[{employeeId:'e1',loanId:'l1',paymentId:'p1',amount:250}]};
    const closure=buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
    const snapshot={employees:[{id:'e1',loans:[]}],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}};
    const financial={payrollClosures:[closure],pettyCash:{projects:[{id:'pc1'}],periods:[{id:'per1',projectId:'pc1'}],
        movements:[{id:'m1',projectId:'pc1',periodId:'per1',amount:100}]}};
    const options={restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreFinancialSurface:financial};
    await expect(MainSyncStore.enqueueRestoreBatch(snapshot,{enabled:false},'fixture-A',{state:snapshot,options})).rejects.toMatchObject({code:'failed-precondition'});
    expect(await db.getAll(OUTBOX)).toEqual([]);
    const receipt=await MainSyncStore.enqueueRestoreBatch(snapshot,{enabled:false},'fixture-A',{state:snapshot,options:{...options,restoreConflictPolicy:'isolate'}});
    const rows=await db.getAll(OUTBOX);
    expect(rows.find(row=>row.kind==='restorePayroll')).toMatchObject({status:'dead',restoreLocalConflict:true,restoreEvidenceUnavailable:true,closure:{id:closure.id}});
    expect(await db.getAll('payrollClosures')).toEqual([]);
    expect(await db.get('pettyCashMovements','m1')).toMatchObject({amount:100});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
});

test('B1 reversed dependency order executes parents first in one flush and retains group metadata after reopen',async()=>{
    const receipt=await db.enqueueRestoreBatch([
        {kind:'restoreCash',col:'movements',record:{id:'m',projectId:'p',periodId:'period'}},
        {kind:'restoreCash',col:'periods',record:{id:'period',projectId:'p'}},
        {kind:'restoreCash',col:'projects',record:{id:'p'}}],'fixture-A','reverse-graph');
    const g={...guards(),saveRestoreCash:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveRestoreCash.mock.calls.map(([,r])=>r.id)).toEqual(['p','period','m']);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
    const report=await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A');
    expect(report).toMatchObject({verified:true,total:3,confirmed:3,complete:true});
    expect(report.groups[0]).toMatchObject({index:0,status:'confirmed',dependencies:[2,1]});
    expect(await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-B')).toMatchObject({verified:false});
    await MainSyncStore.flush(g);expect(g.saveRestoreCash).toHaveBeenCalledTimes(3);
});
test.each(['cycle','missing','missing-edge','duplicate','unknown-version'])('B1 corrupt persisted graph %s never publishes any group',async kind=>{
    const receipt=await db.enqueueRestoreBatch([
        {kind:'restoreCash',col:'projects',record:{id:'p'}},
        {kind:'restoreCash',col:'periods',record:{id:'period',projectId:'p'}}],'fixture-A','corrupt-graph');
    const first=await db.get(OUTBOX,receipt.keys[0]);
    const second=await db.get(OUTBOX,receipt.keys[1]);
    if(kind==='cycle')await db.update(OUTBOX,{...first,restoreDependencies:[1]});
    if(kind==='missing')await db.update(OUTBOX,{...first,restoreDependencies:[9]});
    if(kind==='missing-edge')await db.update(OUTBOX,{...second,restoreDependencies:[]});
    if(kind==='duplicate')await db.update(OUTBOX,{...first,restoreGroup:second.restoreGroup});
    if(kind==='unknown-version')await db.update(OUTBOX,{...first,restorePlanVersion:99});
    const g={...guards(),saveRestoreCash:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveRestoreCash).not.toHaveBeenCalled();
    expect(await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A')).toMatchObject({verified:false});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
});
test('B1 payroll dependencies target all referenced employees, but not independent employee groups',async()=>{
    const rows=['a','b','unrelated'].map(id=>({kind:'entities',employees:[{id}],positions:[],leaders:[],schemaVersion:4}));
    const receipt=await db.enqueueRestoreBatch([...rows,{kind:'restorePayroll',closure:{id:'c',paymentRefs:[{employeeId:'a',loanId:'l',paymentId:'p'},{employeeId:'b',loanId:'l',paymentId:'p'}]}}],'fixture-A','exact-refs');
    const stored=await db.get(OUTBOX,receipt.keys[3]);
    expect(stored.restoreDependencies).toEqual([0,1]);
    const g={...guards(),saveEntities:jest.fn().mockImplementation(async(employees)=>{
        if(employees[0].id==='unrelated')throw Object.assign(Error('conflict'),{code:'failed-precondition'});
    }),saveRestorePayroll:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveRestorePayroll).toHaveBeenCalledTimes(1);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
});
test('B1 general retry cannot revive a restore business conflict; independent receipts survive reload',async()=>{
    const receipt=await db.enqueueRestoreBatch([
        {kind:'restoreCash',col:'movements',record:{id:'conflict'}},
        {kind:'restoreCash',col:'movements',record:{id:'safe'}}],'fixture-A','business-retry');
    const g={...guards(),saveRestoreCash:jest.fn().mockImplementation(async(_col,row)=>{
        if(row.id==='conflict')throw Object.assign(Error('conflict'),{code:'failed-precondition'});
    })};
    await MainSyncStore.flush(g);
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    const report=await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A');
    expect(report).toMatchObject({verified:true,total:2,confirmed:1,review:1,complete:false});
    await MainSyncStore.flush(g);expect(g.saveRestoreCash).toHaveBeenCalledTimes(2);
});

test('B1 actual progressive admission separates employees, attendance and exact payroll dependencies',async()=>{
    const {buildPayrollClosure,buildPayrollClosureSnapshot}=await import('../modules/features/payroll/PayrollClosure.js');
    const people=[{id:'a',loans:[{id:'l',payments:[{id:'p',amount:250,date:'2026-08-15'}]}]},{id:'b',loans:[]}];
    const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,
        rows:[{_employeeId:'a',_number:'1',_employeeName:'Fixture',_brutoOriginal:1000,_loans:250,monto:750}],
        paymentRefs:[{employeeId:'a',loanId:'l',paymentId:'p'}]};
    const closure=buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
    const snapshot={employees:people,positions:[],leaders:[],attendance:{
        'b-2026-08-15':{employeeId:'b',date:'2026-08-15',hoursWorked:8}},settings:{schemaVersion:4}};
    const options={restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreConflictPolicy:'isolate',restoreFinancialSurface:{payrollClosures:[closure]}};
    const receipt=await MainSyncStore.enqueueRestoreBatch(snapshot,{enabled:false},'fixture-A',{state:snapshot,options});
    const rows=await db.getAll(OUTBOX),a=rows.find(row=>row.employees?.[0]?.id==='a'),b=rows.find(row=>row.employees?.[0]?.id==='b');
    expect(a.employees).toHaveLength(1);expect(b.employees).toHaveLength(1);
    expect(rows.find(row=>row.kind==='daily').restoreDependencies).toEqual([b.restoreIndex]);
    expect(rows.find(row=>row.kind==='restorePayroll').restoreDependencies).toEqual([a.restoreIndex]);
    const g={...guards(),saveEntities:jest.fn().mockImplementation(async people=>{
        if(people[0]?.id==='b')throw Object.assign(Error('conflict'),{code:'failed-precondition'});
    }),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),
        saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveRestorePayroll).toHaveBeenCalledTimes(1);expect(g.saveDaily).not.toHaveBeenCalled();
    const report=await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A');
    expect(report).toMatchObject({verified:true,review:1,blocked:1,complete:false});
    expect(await MainSyncStore.getQueueStatus('fixture-A')).toMatchObject({runnable:0});
});
test('B1 targeted transport retry revalidates owner and does not resend confirmed groups',async()=>{
    const receipt=await db.enqueueRestoreBatch([
        {kind:'restoreCash',col:'movements',record:{id:'m'}},
        {kind:'restoreCash',col:'movements',record:{id:'safe'}}],'fixture-A','target-retry');
    const g={...guards(),saveRestoreCash:jest.fn().mockResolvedValue()};
    const first=await db.get(OUTBOX,receipt.keys[0]);
    await db.update(OUTBOX,{...first,status:'dead',attempts:5,restoreFailureCode:'unavailable'});
    await MainSyncStore.flush(g);
    expect(g.saveRestoreCash.mock.calls.map(([,r])=>r.id)).toEqual(['safe']);
    expect(await MainSyncStore.retryRestoreGroup(receipt.restoreId,0,'fixture-B')).toBe(false);
    expect(await MainSyncStore.retryRestoreGroup(receipt.restoreId,1,'fixture-A')).toBe(false);
    expect(await MainSyncStore.retryRestoreGroup(receipt.restoreId,0,'fixture-A')).toBe(true);
    await MainSyncStore.flush(g);
    expect(g.saveRestoreCash.mock.calls.map(([,r])=>r.id)).toEqual(['safe','m']);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
});

test('B1 A/B/A during progress read never returns old operation details',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'settings',settings:{a:1}}],'fixture-A','auth-race-plan');
    const read=db.getAll.bind(db);
    indexedDBService.getAll.mockImplementationOnce(async(...args)=>{
        const value=await read(...args);
        auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};
        return value;
    });
    expect(await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A')).toEqual({verified:false});
    expect(await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A')).toMatchObject({verified:true,total:1});
});

async function b2Fixture({pending=false,strict=false}={}){
    const {buildPayrollClosure,buildPayrollClosureSnapshot}=await import('../modules/features/payroll/PayrollClosure.js');
    const person=(id,amount)=>({id,loans:[{id:'l',payments:[{id:'p',amount,date:'2026-08-15'}]}]});
    const closure=(id,amount,periodEnd='2026-08-15')=>{
        const opts={periodStart:'2026-08-01',periodEnd,closedAt:100,
            rows:[{_employeeId:id,_number:id,_employeeName:'Fixture',_brutoOriginal:1000,_loans:amount,monto:1000-amount}],
            paymentRefs:[{employeeId:id,loanId:'l',paymentId:'p'}]};
        return buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
    };
    const existing=person('a',900),candidate=person('a',250),safe=person('b',100),dependent=closure('a',250),independent=closure('b',100,'2026-08-16');
    await db.update('employees',existing);
    if(pending)await db.update(OUTBOX,{kind:'entities',ownerUid:'fixture-A',employees:[existing],positions:[],leaders:[],status:'pending'});
    const snapshot={employees:[candidate,safe],positions:[],leaders:[],attendance:{
        'a-2026-08-15':{employeeId:'a',date:'2026-08-15',hoursWorked:8},
        'b-2026-08-16':{employeeId:'b',date:'2026-08-16',hoursWorked:9}},settings:{schemaVersion:4}};
    const options={restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,
        restoreFinancialSurface:{payrollClosures:[dependent,independent]},...(strict?{}:{restoreConflictPolicy:'isolate'})};
    return {snapshot,options,existing,candidate,safe,dependent,independent};
}
test.each([false,true])('B2 employee conflict isolates local dependents and admits safe employee and closure; pending=%s',async pending=>{
    const f=await b2Fixture({pending});
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=(await db.getAll(OUTBOX)).filter(row=>row.restoreId===receipt.restoreId);
    const a=rows.find(row=>row.employees?.[0]?.id==='a'),b=rows.find(row=>row.employees?.[0]?.id==='b');
    expect(await db.get('employees','a')).toEqual(f.existing);
    expect(await db.get('employees','b')).toEqual(f.safe);
    expect(a).toMatchObject({status:'dead',restoreLocalConflict:true,employees:[f.candidate],restoreConflictEvidence:{original:f.existing}});
    expect(b.status).toBe('pending');
    expect(await db.get('attendance','a-2026-08-15')).toBeUndefined();
    expect(await db.get('attendance','b-2026-08-16')).toMatchObject({hoursWorked:9});
    expect(await db.get('payrollClosures',f.dependent.id)).toBeUndefined();
    expect(await db.get('payrollClosures',f.independent.id)).toEqual(f.independent);
    expect(rows.find(row=>row.closure?.id===f.dependent.id)).toMatchObject({restoreLocalConflict:true});
    const report=await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A');
    expect(report.complete).toBe(false);
});
test('B2 conflicting existing closure retains both revisions, independent employee and cash continue',async()=>{
    const f=await b2Fixture();
    // Same identity and valid shape, but different immutable content.
    const old={...f.independent,fingerprint:'different-valid-fingerprint'};
    await db.update('payrollClosures',old);
    f.options.restoreFinancialSurface.pettyCash={projects:[{id:'pc'}],periods:[{id:'per',projectId:'pc'}],
        movements:[{id:'m',projectId:'pc',periodId:'per',amount:123.45}]};
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=(await db.getAll(OUTBOX)).filter(row=>row.restoreId===receipt.restoreId);
    expect(await db.get('payrollClosures',old.id)).toEqual(old);
    expect(rows.find(row=>row.closure?.id===old.id)).toMatchObject({status:'dead',restoreLocalConflict:true,
        closure:f.independent,restoreConflictEvidence:{original:old}});
    expect(await db.get('employees','b')).toEqual(f.safe);
    expect(await db.get('pettyCashMovements','m')).toMatchObject({amount:123.45});
});
test('B2 strict mode preserves all original state and admits nothing on employee conflict',async()=>{
    const f=await b2Fixture({strict:true});
    await expect(MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options})).rejects.toThrow();
    expect(await db.get('employees','a')).toEqual(f.existing);
    expect(await db.get('employees','b')).toBeUndefined();
    expect(await db.getAll(OUTBOX)).toEqual([]);
});

test('B2 defer and explicit exclusion preserve the candidate and original, reject stale decision versions and never report full recovery',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const row=(await db.getAll(OUTBOX)).find(row=>row.restoreId===receipt.restoreId&&row.employees?.[0]?.id==='a');
    const decide=(version,kind,owner='fixture-A')=>MainSyncStore.recordRestoreDecision(receipt.restoreId,row.restoreIndex,owner,version,kind,'fixture review');
    expect(await decide(1,'defer','fixture-B')).toBe(false);
    expect(await decide(1,'defer')).toBe(true);
    expect(await decide(1,'exclude')).toBe(false);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    expect(await decide(2,'exclude')).toBe(true);
    expect(await decide(3,'defer')).toBe(false);
    const retained=await db.get(OUTBOX,row.key);
    expect(retained).toMatchObject({status:'dead',employees:[f.candidate],restoreConflictEvidence:{version:3,original:f.existing},
        restoreDecision:{kind:'exclude',by:'fixture-A',reason:'fixture review',reviewedVersion:2},restoreDecisionHistory:[{kind:'defer',reviewedVersion:1}]});
    expect(await db.get('employees','a')).toEqual(f.existing);
    expect(await MainSyncStore.getRestoreProgress(receipt.restoreId,'fixture-A')).toMatchObject({verified:true,excluded:1,complete:false});
    expect(await MainSyncStore.requeueDeadEntries('fixture-A')).toBe(0);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
});
test('B2 a decision against a changed local revision is rejected without losing either version',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const row=(await db.getAll(OUTBOX)).find(row=>row.restoreId===receipt.restoreId&&row.employees?.[0]?.id==='a');
    await db.update('employees',{...f.existing,name:'changed after review'});
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,row.restoreIndex,'fixture-A',1,'exclude','fixture')).toBe(false);
    expect(await db.get(OUTBOX,row.key)).toEqual(row);
    expect(await db.get('employees','a')).toMatchObject({name:'changed after review'});
});
test('B2 quota error during isolated admission still rolls back independent writes and evidence',async()=>{
    const f=await b2Fixture();
    const before=await db.getAll('employees'),serialize=db._serializeForIDB.bind(db);
    const spy=jest.spyOn(db,'_serializeForIDB').mockImplementation(row=>{
        if(row?.restoreConflictEvidence)throw new DOMException('fixture quota','QuotaExceededError');
        return serialize(row);
    });
    try{await expect(MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options})).rejects.toThrow();}
    finally{spy.mockRestore();}
    expect(await db.getAll('employees')).toEqual(before);
    expect(await db.getAll(OUTBOX)).toEqual([]);
    expect(await db.getAll('attendance')).toEqual([]);
    expect(await db.getAll('payrollClosures')).toEqual([]);
});

test('B2 previously admitted unresolved restore for same employee cannot be bypassed by another exact candidate',async()=>{
    const f=await b2Fixture();
    const first=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const second=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=(await db.getAll(OUTBOX)).filter(row=>row.restoreId===second.restoreId);
    expect(rows.find(row=>row.employees?.[0]?.id==='a')).toMatchObject({status:'dead',restoreConflictEvidence:{reason:'pending-employee',original:f.existing}});
    expect(rows.find(row=>row.employees?.[0]?.id==='b')).toMatchObject({status:'dead'});
    expect(await db.get('employees','a')).toEqual(f.existing);
    expect(await MainSyncStore.confirmRestoreOperation(first.restoreId,'fixture-A')).toBe(false);
});

test('B2b historical closure without paymentRefs depends on included employee, not unrelated employees',async()=>{
    const f=await b2Fixture();
    const {buildPayrollClosure,buildPayrollClosureSnapshot}=await import('../modules/features/payroll/PayrollClosure.js');
    const closure=(id,end)=>{
        const opts={periodStart:'2026-08-01',periodEnd:end,closedAt:100,
            rows:[{_employeeId:id,_number:id,_employeeName:'Fixture',_brutoOriginal:1000,_loans:0,monto:1000}],paymentRefs:[]};
        return buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
    };
    const a=closure('a','2026-08-20'),b=closure('b','2026-08-21'),historical=closure('deleted-old','2026-08-22');
    f.options.restoreFinancialSurface.payrollClosures=[a,b,historical];
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=(await db.getAll(OUTBOX)).filter(r=>r.restoreId===receipt.restoreId);
    const empA=rows.find(r=>r.employees?.[0]?.id==='a'),empB=rows.find(r=>r.employees?.[0]?.id==='b');
    expect(rows.find(r=>r.closure?.id===a.id)).toMatchObject({restoreDependencies:[empA.restoreIndex],status:'dead'});
    expect(rows.find(r=>r.closure?.id===b.id)).toMatchObject({restoreDependencies:[empB.restoreIndex],status:'pending'});
    expect(await db.get('payrollClosures',a.id)).toBeUndefined();
    expect(await db.get('payrollClosures',b.id)).toEqual(b);
    expect(await db.get('payrollClosures',historical.id)).toEqual(historical);
});

test('B2b review details expose only exact owner candidate and original, stale review cannot decide',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const row=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    const get=owner=>MainSyncStore.getRestoreReview(receipt.restoreId,row.restoreIndex,owner);
    expect(await get('fixture-B')).toEqual({verified:false});
    expect(await get('fixture-A')).toMatchObject({verified:true,version:1,original:f.existing,candidate:f.candidate,canDecide:true});
    await db.update('employees',{...f.existing,name:'changed'});
    expect(await get('fixture-A')).toMatchObject({verified:true,canDecide:false,stale:true,original:f.existing,candidate:f.candidate});
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,row.restoreIndex,'fixture-A',1,'exclude','stale')).toBe(false);
    expect(await db.get(OUTBOX,row.key)).toEqual(row);
});
test('B2b review details fail closed on ABA while reading original',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const row=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    indexedDBService.get.mockImplementationOnce(async(...args)=>{
        const value=await db.get(...args);
        auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};
        return value;
    });
    expect(await MainSyncStore.getRestoreReview(receipt.restoreId,row.restoreIndex,'fixture-A')).toEqual({verified:false});
});

test.each(['ack','error','checkpoint'])('B2b2 stale restore entity %s cannot change a replacement at the same key',async mode=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a',updatedAt:1}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','exact-entity-'+mode);
    const peer=new IndexedDBService(dbName);await peer.init();
    const key=receipt.keys[0], original=await db.get(OUTBOX,key);
    const replacement={...original,employees:[{id:'a',updatedAt:2}],started:true};
    const g={...guards(),saveEntities:jest.fn(async(_e,_p,_l,_v,_context,progress,_review,fence)=>{
        expect(await fence()).toBe(true);
        await peer.update(OUTBOX,replacement);
        if(mode==='checkpoint')await progress('employees',[],[]);
        if(mode==='error')throw Object.assign(Error('offline'),{code:'unavailable'});
    })};
    try{
        await MainSyncStore.flush(g);
        expect(await db.get(OUTBOX,key)).toEqual(replacement);
        expect(g.onCloudResult).not.toHaveBeenCalled();
        expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    }finally{peer.db.close();}
});
test('B2b2 restore entity remote fence rejects a changed row and leaves replacement intact',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a',updatedAt:1}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','exact-fence');
    const key=receipt.keys[0],original=await db.get(OUTBOX,key);
    const replacement={...original,employees:[{id:'a',updatedAt:2}],started:true};
    const g={...guards(),saveEntities:jest.fn(async(_e,_p,_l,_v,_ctx,_progress,_review,fence)=>{
        await db.update(OUTBOX,replacement);
        if(!await fence())throw Object.assign(Error('stale'),{code:'aborted'});
    })};
    await MainSyncStore.flush(g);
    expect(await db.get(OUTBOX,key)).toEqual(replacement);
    expect(g.onCloudResult).not.toHaveBeenCalled();
});
test('B2b2 exact checkpoint updates expected revision and permits subsequent ACK',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a',updatedAt:1}],positions:[{id:'p'}],leaders:[],schemaVersion:4}],'fixture-A','checkpoint-exact');
    const g={...guards(),saveEntities:jest.fn(async(_e,_p,_l,_v,_ctx,progress,_review,fence)=>{
        expect(await fence()).toBe(true);
        await progress('employees',[],[]);
        expect(await fence()).toBe(true);
        await progress('positions',[],[]);
        expect(await fence()).toBe(true);
    })};
    await MainSyncStore.flush(g);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
    await MainSyncStore.flush(g);
    expect(g.saveEntities).toHaveBeenCalledTimes(1);
});

test('B2b2 replacement before claim is never sent using the stale captured payload',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a',updatedAt:1}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','before-claim');
    const key=receipt.keys[0],original=await db.get(OUTBOX,key);
    const replacement={...original,employees:[{id:'a',updatedAt:2}]};
    const read=db.getAll.bind(db);
    indexedDBService.getAll.mockImplementationOnce(async(...args)=>{
        const rows=await read(...args);
        await db.update(OUTBOX,replacement);
        return rows;
    });
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveEntities).not.toHaveBeenCalled();
    expect(await db.get(OUTBOX,key)).toEqual(replacement);
    await MainSyncStore.flush(g);
    expect(g.saveEntities.mock.calls[0][0]).toEqual(replacement.employees);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
});

test('B2b2 partial exact checkpoint survives transport failure and reload without replaying confirmed employees',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a',updatedAt:1}],positions:[{id:'p'}],leaders:[],schemaVersion:4}],'fixture-A','partial-exact');
    const g={...guards(),saveEntities:jest.fn(async(emps,pos,_l,_v,_ctx,progress,_review,fence)=>{
        expect(await fence()).toBe(true);
        if(emps.length){
            await progress('employees',[],[]);
            throw Object.assign(Error('offline after employees'),{code:'unavailable'});
        }
        expect(pos).toEqual([{id:'p'}]);
        await progress('positions',[],[]);
    })};
    await MainSyncStore.flush(g);
    expect(await db.get(OUTBOX,receipt.keys[0])).toMatchObject({employees:[],positions:[{id:'p'}],status:'pending',attempts:1});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    await MainSyncStore.flush(g);
    expect(g.saveEntities.mock.calls.map(c=>c[0])).toEqual([[{id:'a',updatedAt:1}],[]]);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
});

test('B2b2 key-only legacy checkpoint cannot acknowledge a restore entity',async()=>{
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a'}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','no-key-only');
    const key=receipt.keys[0],row=await db.get(OUTBOX,key);
    expect(await db.commitEntityOutbox(key,null,'fixture-A')).toBe(false);
    expect(await db.commitEntityOutbox(key,{employees:[]},'fixture-A')).toBe(false);
    expect(await db.get(OUTBOX,key)).toEqual(row);
});

test('B2b3 exact reconciled employee resumes, then dependent closure is safely admitted without replaying independent groups',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=await db.getAll(OUTBOX),a=rows.find(r=>r.employees?.[0]?.id==='a'),c=rows.find(r=>r.closure?.id===f.dependent.id);
    const decide=(row,version=1,owner='fixture-A')=>MainSyncStore.recordRestoreDecision(receipt.restoreId,row.restoreIndex,owner,version,'resume-exact','synthetic reconciliation');
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(await decide(a)).toBe(false);
    expect(await decide(c)).toBe(false);
    expect(await db.get('employees','a')).toEqual(f.existing);
    // Reconciliation is an external, authorized action, not performed by resume.
    await db.update('employees',f.candidate);
    expect(await MainSyncStore.getRestoreReview(receipt.restoreId,a.restoreIndex,'fixture-A')).toMatchObject({canResumeExact:true,stale:true});
    expect(await decide(a,2)).toBe(false);
    expect(await decide(a,1,'fixture-B')).toBe(false);
    expect(await decide(a)).toBe(true);
    expect(await decide(c)).toBe(false);
    await MainSyncStore.flush(g);
    expect(await db.get(OUTBOX,a.key)).toMatchObject({status:'confirmed',restoreResolution:{original:f.existing,candidate:f.candidate},restoreDecision:{kind:'resume-exact',reviewedVersion:1}});
    expect(await decide(c)).toBe(true);
    expect(await db.get('payrollClosures',f.dependent.id)).toEqual(f.dependent);
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    await MainSyncStore.flush(g);
    expect(g.saveEntities.mock.calls.flatMap(args=>args[0]).map(e=>e.id)).toEqual(['b','a']);
    expect(g.saveRestorePayroll.mock.calls.map(args=>args[0].id)).toEqual([f.independent.id,f.dependent.id]);
    expect(await db.get(OUTBOX,c.key)).toMatchObject({status:'confirmed',restoreDecision:{kind:'resume-exact'}});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    expect(await db.get('attendance','a-2026-08-15')).toBeUndefined();
});
test('B2b3 dependent closure rejects changed payment evidence after parent ACK, never materializes candidate',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=await db.getAll(OUTBOX),a=rows.find(r=>r.employees?.[0]?.id==='a'),c=rows.find(r=>r.closure?.id===f.dependent.id);
    const decide=row=>MainSyncStore.recordRestoreDecision(receipt.restoreId,row.restoreIndex,'fixture-A',1,'resume-exact','fixture');
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    await db.update('employees',f.candidate);expect(await decide(a)).toBe(true);
    await MainSyncStore.flush(g);
    await db.update('employees',f.existing);
    expect(await decide(c)).toBe(false);
    expect(await db.get('payrollClosures',f.dependent.id)).toBeUndefined();
    expect(await db.get(OUTBOX,c.key)).toEqual(c);
});
test('B2b3 exact resume is blocked by competing unresolved operation and exclusion remains final',async()=>{
    const f=await b2Fixture({pending:true});
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const a=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    const decide=(version,kind)=>MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,'fixture-A',version,kind,'fixture');
    await db.update('employees',f.candidate);
    expect(await decide(1,'resume-exact')).toBe(false);
    await db.update('employees',f.existing);expect(await decide(1,'exclude')).toBe(true);
    await db.update('employees',f.candidate);expect(await decide(2,'resume-exact')).toBe(false);
    expect(await db.get(OUTBOX,a.key)).toMatchObject({status:'dead',restoreDecision:{kind:'exclude'}});
});
test('B2b3 resume cannot publish after reconciled local revision changes again',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const a=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    await db.update('employees',f.candidate);
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,'fixture-A',1,'resume-exact','fixture')).toBe(true);
    await db.update('employees',f.existing);
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveEntities.mock.calls.flatMap(args=>args[0]).map(e=>e.id)).not.toContain('a');
    expect(await db.get(OUTBOX,a.key)).toMatchObject({status:'pending',restoreResolution:{candidate:f.candidate}});
    expect(await db.get('employees','a')).toEqual(f.existing);
});
test('B2b3 queued deletion after explicit resume blocks even an otherwise identical local revision',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const a=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    await db.update('employees',f.candidate);
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,'fixture-A',1,'resume-exact','fixture')).toBe(true);
    await db.update(OUTBOX,{kind:'delete',ownerUid:'fixture-A',entity:'employee',id:'a',status:'pending',schemaVersion:4});
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    expect(g.saveEntities.mock.calls.flatMap(args=>args[0]).map(e=>e.id)).not.toContain('a');
    expect(await db.get(OUTBOX,a.key)).toMatchObject({status:'pending',restoreResolution:{candidate:f.candidate}});
});
test('B2b3 dependent closure does not overwrite a newer local closure even with confirmed parent',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=await db.getAll(OUTBOX),a=rows.find(r=>r.employees?.[0]?.id==='a'),c=rows.find(r=>r.closure?.id===f.dependent.id);
    await db.update('employees',f.candidate);
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,'fixture-A',1,'resume-exact','fixture')).toBe(true);
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    await MainSyncStore.flush(g);
    const voided={...f.dependent,status:'voided',voidedAt:200};
    await db.update('payrollClosures',voided);
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,c.restoreIndex,'fixture-A',1,'resume-exact','fixture')).toBe(false);
    expect(await db.get('payrollClosures',c.closure.id)).toEqual(voided);
    expect(await db.get(OUTBOX,c.key)).toEqual(c);
});

async function resumeAttendanceFixture(){
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const rows=await db.getAll(OUTBOX),a=rows.find(r=>r.employees?.[0]?.id==='a'),daily=rows.find(r=>r.kind==='daily'&&r.dateKey==='2026-08-15');
    const decide=row=>MainSyncStore.recordRestoreDecision(receipt.restoreId,row.restoreIndex,'fixture-A',1,'resume-exact','fixture');
    const g={...guards(),saveEntities:jest.fn().mockResolvedValue(),saveRestorePayroll:jest.fn().mockResolvedValue(),saveDaily:jest.fn().mockResolvedValue(),saveSettings:jest.fn().mockResolvedValue(),saveMirror:jest.fn().mockResolvedValue()};
    g.saveRestoreDaily=g.saveDaily;
    await db.update('employees',f.candidate);expect(await decide(a)).toBe(true);
    await MainSyncStore.flush(g);
    return {f,receipt,daily,decide,g};
}
test('B2c retained attendance resumes after employee ACK without resending independent days',async()=>{
    const {receipt,daily,decide,g}=await resumeAttendanceFixture();
    expect(await decide(daily)).toBe(true);
    expect(await db.get('attendance','a-2026-08-15')).toMatchObject({hoursWorked:8});
    db.db.close();db=new IndexedDBService(dbName);await db.init();bind(db);
    await MainSyncStore.flush(g);
    expect(g.saveDaily.mock.calls.map(c=>c[0])).toEqual(['2026-08-16','2026-08-15']);
    expect(await db.get(OUTBOX,daily.key)).toMatchObject({status:'confirmed',restoreDecision:{kind:'resume-exact'}});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
});
test('B2c existing different attendance prevents whole group readmission',async()=>{
    const {daily,decide}=await resumeAttendanceFixture();
    const existing={...daily.records['a-2026-08-15'],key:'a-2026-08-15',hoursWorked:10,recoveryProtected:true};
    await db.update('attendance',existing);
    expect(await decide(daily)).toBe(false);
    expect(await db.get('attendance',existing.key)).toEqual(existing);
    expect(await db.get(OUTBOX,daily.key)).toEqual(daily);
});
test('B2c local attendance change after resume prevents obsolete publication',async()=>{
    const {daily,decide,g}=await resumeAttendanceFixture();
    expect(await decide(daily)).toBe(true);
    await db.update('attendance',{...daily.records['a-2026-08-15'],key:'a-2026-08-15',hoursWorked:10});
    await MainSyncStore.flush(g);
    expect(g.saveDaily.mock.calls.map(c=>c[0])).toEqual(['2026-08-16']);
    expect(await db.get(OUTBOX,daily.key)).toMatchObject({status:'pending'});
});
test('B2c competing daily write blocks readmission even with absent local record',async()=>{
    const {daily,decide}=await resumeAttendanceFixture();
    await db.update(OUTBOX,{kind:'daily',dateKey:daily.dateKey,records:daily.records,ownerUid:'fixture-A',status:'pending'});
    expect(await decide(daily)).toBe(false);
    expect(await db.get('attendance','a-2026-08-15')).toBeUndefined();
});

test('B2c stale unstarted resumed employee can reopen review without modifying either record',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const a=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    const decide=(v,k,owner='fixture-A')=>MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,owner,v,k,'fixture');
    await db.update('employees',f.candidate);
    expect(await decide(1,'resume-exact')).toBe(true);
    expect(await decide(2,'reopen')).toBe(false);
    const changed={...f.existing,name:'another revision'};
    await db.update('employees',changed);
    expect(await MainSyncStore.getRestoreReview(receipt.restoreId,a.restoreIndex,'fixture-A')).toMatchObject({verified:true,canReopen:true,version:2});
    expect(await decide(1,'reopen')).toBe(false);
    expect(await decide(2,'reopen','fixture-B')).toBe(false);
    expect(await decide(2,'reopen')).toBe(true);
    expect(await db.get('employees','a')).toEqual(changed);
    expect(await db.get(OUTBOX,a.key)).toMatchObject({status:'dead',restoreLocalConflict:true,employees:[f.candidate],
        restoreConflictEvidence:{version:3,original:changed},restoreDecision:{kind:'reopen'},
        restoreDecisionHistory:[{kind:'resume-exact'}],restoreResolutionHistory:[{original:f.existing,candidate:f.candidate}]});
    expect(await decide(2,'resume-exact')).toBe(false);
    expect(await decide(3,'resume-exact')).toBe(false);
    await db.update('employees',f.candidate);
    expect(await decide(3,'resume-exact')).toBe(true);
});
test('B2c attempted resumed employee cannot reset claim through reopen',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const a=(await db.getAll(OUTBOX)).find(r=>r.restoreId===receipt.restoreId&&r.employees?.[0]?.id==='a');
    await db.update('employees',f.candidate);
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,'fixture-A',1,'resume-exact','fixture')).toBe(true);
    const row=await db.get(OUTBOX,a.key);
    await db.update(OUTBOX,{...row,started:true});
    await db.update('employees',f.existing);
    expect(await MainSyncStore.recordRestoreDecision(receipt.restoreId,a.restoreIndex,'fixture-A',2,'reopen','fixture')).toBe(false);
    expect(await db.get(OUTBOX,a.key)).toEqual({...row,started:true});
});
test('B2c technical failure rolls back newly admitted attendance and decision together',async()=>{
    const {daily,decide}=await resumeAttendanceFixture();
    const original=db._serializeForIDB.bind(db);
    const spy=jest.spyOn(db,'_serializeForIDB').mockImplementation(row=>{
        if(row?.restoreResolution?.store==='attendance')throw new DOMException('quota fixture','QuotaExceededError');
        return original(row);
    });
    try{expect(await decide(daily)).toBe(false);}finally{spy.mockRestore();}
    expect(await db.get('attendance','a-2026-08-15')).toBeUndefined();
    expect(await db.get(OUTBOX,daily.key)).toEqual(daily);
});
test('B2c identical existing protected attendance retains protection when resumed',async()=>{
    const {daily,decide,g}=await resumeAttendanceFixture();
    const existing={...daily.records['a-2026-08-15'],key:'a-2026-08-15',recoveryProtected:true};
    await db.update('attendance',existing);
    expect(await decide(daily)).toBe(true);
    await MainSyncStore.flush(g);
    expect(await db.get('attendance',existing.key)).toEqual(existing);
    expect(await db.get(OUTBOX,daily.key)).toMatchObject({status:'confirmed'});
});
test('B2c absent exact writer never falls back to ordinary daily writer',async()=>{
    const {daily,decide,g}=await resumeAttendanceFixture();
    expect(await decide(daily)).toBe(true);
    delete g.saveRestoreDaily;
    await MainSyncStore.flush(g);
    expect(g.saveDaily.mock.calls.map(c=>c[0])).toEqual(['2026-08-16']);
    expect(await db.get(OUTBOX,daily.key)).toMatchObject({status:'dead',restoreFailureCode:'failed-precondition'});
});

test('C1 payroll remote import cannot void a protected closure, independent closure imports normally',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {voidPayrollClosure}=await import('../modules/features/payroll/PayrollClosure.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture(),store=new PayrollClosureStore({db});
    await db.update('payrollClosures',f.dependent);
    const receipt=await db.enqueueRestoreBatch([{kind:'restorePayroll',closure:f.dependent}],'fixture-A','protected-payroll');
    const remote=voidPayrollClosure(f.dependent,{voidedAt:500,voidedBy:'fixture'});
    await expect(store.importRemote(remote)).rejects.toMatchObject({name:'PayrollClosureConflictError'});
    expect(await db.get('payrollClosures',f.dependent.id)).toEqual(f.dependent);
    await store.importRemote(f.independent);
    expect(await db.get('payrollClosures',f.independent.id)).toMatchObject({id:f.independent.id});
    expect(await db.get(OUTBOX,receipt.keys[0])).toMatchObject({status:'pending'});
});
test('C1 withheld payroll candidate stays absent under remote import, even if identical',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture(),store=new PayrollClosureStore({db});
    const receipt=await db.enqueueRestoreBatch([{kind:'restorePayroll',closure:f.dependent}],'fixture-A','withheld-payroll');
    const row=await db.get(OUTBOX,receipt.keys[0]);
    await db.update(OUTBOX,{...row,status:'dead',restoreLocalConflict:true});
    await expect(store.importRemote(f.dependent)).rejects.toMatchObject({name:'PayrollClosureConflictError'});
    expect(await db.get('payrollClosures',f.dependent.id)).toBeUndefined();
});
test('C1 stopped payroll listener cannot commit after entering IDB import',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture(),store=new PayrollClosureStore({db});
    let current=true;
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();current=false;});
    await expect(store.importRemote(f.independent,{isCurrent:()=>current})).rejects.toMatchObject({code:'PAYROLL_CLOSURE_SYNC_CANCELLED'});
    expect(await db.get('payrollClosures',f.independent.id)).toBeUndefined();
});
test('C1 foreign cash callback must not mutate current local owner data',async()=>{
    const original={id:'local',amount:900};
    await db.update('pettyCashMovements',original);
    await expect(db.reconcilePettyCashSnapshot('pettyCashMovements',()=>[{id:'foreign',amount:250}],{expectedUid:'fixture-B'})).rejects.toMatchObject({code:'stale-session'});
    expect(await db.getAll('pettyCashMovements')).toEqual([original]);
});
test('C1 protected identical echo does not ACK, normal void is accepted after real receipt',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {voidPayrollClosure}=await import('../modules/features/payroll/PayrollClosure.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture(),store=new PayrollClosureStore({db});
    await db.update('payrollClosures',f.dependent);
    const receipt=await db.enqueueRestoreBatch([{kind:'restorePayroll',closure:f.dependent}],'fixture-A','echo-payroll');
    expect(await store.importRemote(f.dependent)).toEqual(f.dependent);
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
    await MainSyncStore.flush({...guards(),saveRestorePayroll:jest.fn().mockResolvedValue()});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
    const remote=voidPayrollClosure(f.dependent,{voidedAt:500,voidedBy:'fixture'});
    expect(await store.importRemote(remote)).toMatchObject({status:'voided'});
});
test('C1 foreign restore queue does not block current owner payroll',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture(),store=new PayrollClosureStore({db});
    await db.enqueueRestoreBatch([{kind:'restorePayroll',closure:f.dependent}],'fixture-B','foreign-payroll');
    await store.importRemote(f.dependent);
    expect(await db.get('payrollClosures',f.dependent.id)).toMatchObject({id:f.dependent.id});
});
test('C1 payroll listener reports protected conflict but imports independent detail in same batch',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {PayrollClosureSync}=await import('../modules/features/payroll/PayrollClosureSync.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture();
    await db.enqueueRestoreBatch([{kind:'restorePayroll',closure:f.dependent}],'fixture-A','listener-batch');
    let notify;
    const remoteRepository={subscribeRecent:jest.fn(cb=>{notify=cb;return ()=>{};}),loadById:jest.fn(async id=>id===f.dependent.id?f.dependent:f.independent)};
    const sync=new PayrollClosureSync({localStore:new PayrollClosureStore({db}),remoteRepository});
    const result=new Promise((resolve,reject)=>sync.subscribeRecent(resolve,{onError:reject}));
    notify([f.dependent,f.independent]);
    expect(await result).toMatchObject({imported:1,conflicts:[{id:f.dependent.id}]});
    expect(await db.get('payrollClosures',f.dependent.id)).toBeUndefined();
    expect(await db.get('payrollClosures',f.independent.id)).toMatchObject({id:f.independent.id});
});
test('C1 manual pull under ABA rejects before importing old detail',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {PayrollClosureSync}=await import('../modules/features/payroll/PayrollClosureSync.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture();
    const remoteRepository={loadById:jest.fn(async()=>{
        auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};
        return f.independent;
    })};
    const sync=new PayrollClosureSync({localStore:new PayrollClosureStore({db}),remoteRepository});
    await expect(sync.pullDetail(f.independent.id)).rejects.toMatchObject({code:'PAYROLL_CLOSURE_SYNC_CANCELLED'});
    expect(await db.get('payrollClosures',f.independent.id)).toBeUndefined();
});
test('C1 restore admitted while listener waits for IDB must protect exact closure',async()=>{
    const {PayrollClosureStore}=await import('../modules/features/payroll/PayrollClosureStore.js');
    const {voidPayrollClosure}=await import('../modules/features/payroll/PayrollClosure.js');
    const {setProjectsEnabled}=await import('../modules/config/FeatureFlags.js');
    setProjectsEnabled(false);
    const f=await b2Fixture(),store=new PayrollClosureStore({db});
    await db.update('payrollClosures',f.dependent);
    const peer=new IndexedDBService(dbName);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{
        await init();
        await peer.enqueueRestoreBatch([{kind:'restorePayroll',closure:f.dependent}],'fixture-A','cross-tab-listener');
    });
    try{
        await expect(store.importRemote(voidPayrollClosure(f.dependent,{voidedAt:500,voidedBy:'fixture'}))).rejects.toMatchObject({name:'PayrollClosureConflictError'});
        expect(await db.get('payrollClosures',f.dependent.id)).toEqual(f.dependent);
    }finally{peer.db.close();}
});

test('C1b deferred remote full save cannot overwrite protected employee or materialize withheld attendance',async()=>{
    const f=await b2Fixture();
    const receipt=await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    const remote={...f.snapshot,employees:[f.candidate,{...f.safe,name:'independent remote'}],attendance:{...f.snapshot.attendance,'b-2026-08-16':{...f.snapshot.attendance['b-2026-08-16'],hoursWorked:11}}};
    await db.saveState(remote,{entityScope:{enabled:false},remoteApply:true});
    expect(await db.get('employees','a')).toEqual(f.existing);
    expect(await db.get('attendance','a-2026-08-15')).toBeUndefined();
    // Both independently admitted records are still pending too.
    expect(await db.get('employees','b')).toEqual(f.safe);
    expect(await db.get('attendance','b-2026-08-16')).toMatchObject({hoursWorked:9});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(false);
});
test('C1b remote granular save retains protected attendance even with legacy alternate key',async()=>{
    const record={key:'a-2026-08-15',employeeId:'a',date:'2026-08-15',hoursWorked:8};
    await db.update('attendance',record);
    await db.enqueueRestoreBatch([{kind:'daily',dateKey:record.date,records:{[record.key]:record},scope:{enabled:false}}],'fixture-A','remote-day');
    await db.saveState({attendance:{'a_2026-08-15':{...record,key:'a_2026-08-15',hoursWorked:1},'b-2026-08-15':{employeeId:'b',date:record.date,hoursWorked:9}}},{dateKey:record.date,entityScope:{enabled:false},remoteApply:true});
    expect(await db.get('attendance',record.key)).toEqual(record);
    expect(await db.get('attendance','a_2026-08-15')).toBeUndefined();
    expect(await db.get('attendance','b-2026-08-15')).toMatchObject({hoursWorked:9});
});
test('C1b remote persistence permits independent catalog but preserves pending catalog and settings',async()=>{
    await db.update('positions',{id:'p',name:'local'});
    await db.update('settings',{key:'app',baseHours:10});
    await db.enqueueRestoreBatch([{kind:'entities',employees:[],positions:[{id:'p',name:'local'}],leaders:[],schemaVersion:4},{kind:'settings',settings:{baseHours:10}}],'fixture-A','remote-catalog');
    await db.saveState({employees:[],positions:[{id:'p',name:'remote'},{id:'q',name:'independent'}],leaders:[],attendance:{},settings:{baseHours:8}},{entityScope:{enabled:false},remoteApply:true});
    expect(await db.get('positions','p')).toEqual({id:'p',name:'local'});
    expect(await db.get('positions','q')).toEqual({id:'q',name:'independent'});
    expect(await db.get('settings','app')).toEqual({key:'app',baseHours:10});
});
test('C1b remote save admission in another connection wins before batch write',async()=>{
    const original={id:'a',name:'original',loans:[]};
    await db.update('employees',original);
    const peer=new IndexedDBService(dbName);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{
        await init();
        await peer.enqueueRestoreBatch([{kind:'entities',employees:[original],positions:[],leaders:[],schemaVersion:4}],'fixture-A','remote-race');
    });
    try{
        await db.saveState({employees:[{...original,name:'stale'}, {id:'b',name:'safe'}],positions:[],leaders:[],attendance:{}},{entityScope:{enabled:false},remoteApply:true});
        expect(await db.get('employees','a')).toEqual(original);
        expect(await db.get('employees','b')).toEqual({id:'b',name:'safe'});
    }finally{peer.db.close();}
});
test('C1b auth ABA during remote save prevents persistence',async()=>{
    await db.update('employees',{id:'a',name:'original'});
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{
        await init();auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};
    });
    await expect(db.saveState({employees:[{id:'a',name:'stale'}],positions:[],leaders:[],attendance:{}},{entityScope:{enabled:false},remoteApply:true})).rejects.toMatchObject({code:'stale-session'});
    expect(await db.get('employees','a')).toEqual({id:'a',name:'original'});
});
test('C1b foreign recovery rows do not shield current owner and confirmed rows no longer shield',async()=>{
    await db.update('employees',{id:'a',name:'original'});
    await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a'}],positions:[],leaders:[],schemaVersion:4}],'fixture-B','foreign-remote');
    const save=name=>db.saveState({employees:[{id:'a',name}],positions:[],leaders:[],attendance:{}},{entityScope:{enabled:false},remoteApply:true});
    await save('remote');expect(await db.get('employees','a')).toEqual({id:'a',name:'remote'});
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'a',name:'remote'}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','remote-confirm');
    await save('blocked');expect(await db.get('employees','a')).toEqual({id:'a',name:'remote'});
    await MainSyncStore.flush({...guards(),saveEntities:jest.fn().mockResolvedValue()});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
    await save('new remote');expect(await db.get('employees','a')).toEqual({id:'a',name:'new remote'});
});
test('C1b remote persistence never clears protected local data',async()=>{
    const original={id:'a',name:'original'};await db.update('employees',original);
    await expect(db.saveState({employees:[],positions:[],leaders:[],attendance:{}},{entityScope:{enabled:false},remoteApply:true,clearFirst:true})).rejects.toThrow();
    await expect(db.saveState({employees:[],positions:[],leaders:[],attendance:{}},{entityScope:{enabled:false},remoteApply:true,restoreAllProjects:true})).rejects.toThrow();
    expect(await db.get('employees','a')).toEqual(original);
});

test('C1b2a projection keeps durable employee instead of candidate, protects absence and remote tombstone, permits independent record',async()=>{
    const f=await b2Fixture();
    await MainSyncStore.enqueueRestoreBatch(f.snapshot,{enabled:false},'fixture-A',{state:f.snapshot,options:f.options});
    await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'missing',name:'withheld'}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','withheld-memory');
    const {mergeIncomingEmployees,resetIncomingMergeBaseline}=await import('../modules/services/EmployeesIncomingMerge.js');
    resetIncomingMergeBaseline();
    let projected;
    await db.withRemoteRestoreProjection(['employees'],p=>{
        projected=p.entities('employees',[f.candidate,{id:'missing',name:'provisional'}],
            [{...f.candidate,deletedAt:999},{id:'missing',name:'remote'},{id:'c',name:'independent'}],mergeIncomingEmployees);
    });
    expect(projected).toEqual(expect.arrayContaining([f.existing,f.safe,{id:'c',name:'independent'}]));
    expect(projected.some(e=>e.id==='missing')).toBe(false);
    expect(projected.find(e=>e.id==='a').loans[0].payments[0].amount).toBe(900);
});
test('C1b2a protected omission preserves durable record even with empty mirror snapshot',async()=>{
    await db.update('positions',{id:'p',name:'local'});
    await db.update('settings',{key:'app',baseHours:10});
    await db.enqueueRestoreBatch([{kind:'entities',employees:[],positions:[{id:'p',name:'candidate'}],leaders:[],schemaVersion:4},{kind:'settings',settings:{baseHours:8}}],'fixture-A','protected-projection');
    await db.withRemoteRestoreProjection(['positions','settings'],p=>{
        expect(p.entities('positions',[{id:'p',name:'stale'}],[])).toEqual([{id:'p',name:'local'}]);
        expect(p.settings({baseHours:1},{baseHours:8})).toEqual({baseHours:10});
        expect(p.active).toBe(true);
    });
});
test('C1b2a projection rejects auth ABA before calling memory apply',async()=>{
    const apply=jest.fn(),init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};});
    await expect(db.withRemoteRestoreProjection(['employees'],apply)).rejects.toMatchObject({code:'stale-session'});
    expect(apply).not.toHaveBeenCalled();
});
test('C1b2a projection reads latest recovery admitted by another connection before applying',async()=>{
    const local={id:'a',name:'original'},peer=new IndexedDBService(dbName);
    await db.update('employees',local);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();await peer.enqueueRestoreBatch([{kind:'entities',employees:[local],positions:[],leaders:[],schemaVersion:4}],'fixture-A','cross-tab-projection');});
    try{
        await db.withRemoteRestoreProjection(['employees'],p=>expect(p.entities('employees',[],[{id:'a',name:'remote'}])).toEqual([local]));
    }finally{peer.db.close();}
});
test('C1b2a projection defers merge marker without reviving missing protected record or hiding independent update',async()=>{
    await db.update('employees',{id:'target',name:'durable'});
    await db.enqueueRestoreBatch([{kind:'entities',employees:[{id:'target',name:'candidate'}],positions:[],leaders:[],schemaVersion:4}],'fixture-A','merge-marker-projection');
    const local=[{id:'source',name:'local copy'},{id:'target',name:'stale memory'}];
    const remote=[{id:'source',mergedIntoId:'target',deletedAt:100},{id:'target',name:'remote'},{id:'b',name:'safe'}];
    await db.withRemoteRestoreProjection(['employees'],p=>{
        const merge=jest.fn((_local,incoming)=>incoming);
        const result=p.entities('employees',local,remote,merge,{deferIds:new Set(['source'])});
        expect(merge).toHaveBeenCalledWith([], [{id:'b',name:'safe'}]);
        expect(result).toEqual([{id:'b',name:'safe'},{id:'source',name:'local copy'},{id:'target',name:'durable'}]);
    });
});
test('C1b2a projection releases after ACK and ignores foreign protected rows',async()=>{
    const local={id:'a',name:'local'};
    await db.update('employees',local);
    await db.enqueueRestoreBatch([{kind:'entities',employees:[local],positions:[],leaders:[],schemaVersion:4}],'fixture-B','foreign-projection');
    const project=()=>db.withRemoteRestoreProjection(['employees'],p=>{
        expect(p.active).toBe(false);
        expect(p.entities('employees',[local],[{id:'a',name:'remote'}])).toEqual([{id:'a',name:'remote'}]);
    });
    await project();
    const receipt=await db.enqueueRestoreBatch([{kind:'entities',employees:[local],positions:[],leaders:[],schemaVersion:4}],'fixture-A','confirmed-projection');
    await MainSyncStore.flush({...guards(),saveEntities:jest.fn().mockResolvedValue()});
    expect(await MainSyncStore.confirmRestoreOperation(receipt.restoreId,'fixture-A')).toBe(true);
    await project();
});
test('C1b2a pending settings without durable original fail closed',async()=>{
    await db.enqueueRestoreBatch([{kind:'settings',settings:{baseHours:8}}],'fixture-A','missing-settings-projection');
    await expect(db.withRemoteRestoreProjection(['settings'],p=>p.settings({baseHours:10},{baseHours:8}))).rejects.toThrow('Protected settings missing');
});
test.each(['Employees','Positions','Leaders'])('C1b2a %s listener invalidates old callback and stale asynchronous apply',async kind=>{
    const services={
        Employees:()=>import('../modules/services/EmployeesLiveSync.js'),
        Positions:()=>import('../modules/services/PositionsLiveSync.js'),
        Leaders:()=>import('../modules/services/LeadersLiveSync.js')
    };
    const live=(await services[kind]())[kind+'LiveSync'];live.stop();
    let oldCallback,newCallback,release;
    const gate=new Promise(resolve=>{release=resolve;});
    const applied=[];
    try{
        live.start({subscribe:cb=>{oldCallback=cb;return ()=>{};},onApply:async(data,current)=>{await gate;if(current())applied.push(data);}});
        oldCallback('old');
        live.stop();
        live.start({subscribe:cb=>{newCallback=cb;return ()=>{};},onApply:(data,current)=>{if(current())applied.push(data);}});
        oldCallback('late');newCallback('new');release();
        await gate;await Promise.resolve();
        expect(applied).toEqual(['new']);
    }finally{live.stop();}
});
test('C1b2a stopping an unresolved asynchronous employee callback releases its echo guard',async()=>{
    const {EmployeesLiveSync:live}=await import('../modules/services/EmployeesLiveSync.js');
    jest.useFakeTimers();
    let callback;
    try{
        live.stop();
        live.start({subscribe:cb=>{callback=cb;return ()=>{};},onApply:()=>new Promise(()=>{})});
        callback([]);
        expect(window._isApplyingRemoteData).toBe(true);
        live.stop();jest.advanceTimersByTime(501);
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{live.stop();jest.useRealTimers();}
});
