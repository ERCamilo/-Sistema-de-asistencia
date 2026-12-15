// Independent audit acceptance suite #454, round 2, based on 9f49ace8.
// H09-H11: legacy outbox claim/ACK, ownership and account boundaries.
// Real IndexedDBService over fake-indexeddb; cloud writers are synthetic.
// Ownerless destructive operations: proposed fail-closed contract, no silent adoption.
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { auth } from '../modules/data/firebase.js';
import FirebaseService, { _testResetAuthGeneration } from 'actual/services/FirebaseService.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const OUTBOX='mainSyncOutbox', A='fixture-A', B='fixture-B';
const deferred=()=>{let resolve,reject;const promise=new Promise((y,n)=>{resolve=y;reject=n;});return {promise,resolve,reject};};
const failure=()=>Object.assign(Error('synthetic failure'),{code:'unavailable'});
const mirror=revision=>({settings:{schemaVersion:3,localUpdatedAt:revision},employees:[]});
const daily=revision=>({record:{employeeId:'e1',hoursWorked:revision,updatedAt:revision}});
const own=(kind,fields={},ownerUid=A)=>({kind,ownerUid,status:'pending',schemaVersion:3,ts:1000,...fields});
let db,peer,seq=0;
function bind(service){
    for(const method of ['getAll','get','update','delete','clear','atomicMutate','replacePendingOutbox','commitEntityOutbox','clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease','enqueueEntityOutbox']){
        indexedDBService[method].mockImplementation((...args)=>service[method](...args));
    }
}
function account(uid){auth.currentUser={uid};claimLocalOwnership(uid);}
function guards(){
    const ok=()=>jest.fn().mockResolvedValue(undefined);
    return {hasSession:()=>!!auth.currentUser,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,
        captureEntityContext:()=>FirebaseService.captureEntitySyncContext(),isEntityContextCurrent:c=>FirebaseService.isEntitySyncContextCurrent(c),
        saveMirror:ok(),saveDaily:ok(),saveSettings:ok(),saveEntities:ok(),savePayrollEmployees:ok(),savePayrollClosure:ok(),savePayrollRecoveredClosure:ok(),deleteEntity:ok(),onCloudResult:jest.fn()};
}
const successes=g=>g.onCloudResult.mock.calls.filter(([ok])=>ok===true);
const rows=()=>db.getAll(OUTBOX);
const put=(row,service=db)=>service.update(OUTBOX,row);
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();account(A);_testResetAuthGeneration();
    const name='audit454-round2-'+(++seq);
    db=new IndexedDBService(name);await db.init();bind(db);
    peer=new IndexedDBService(name);await peer.init();
});
afterEach(()=>{peer?.db?.close();db?.db?.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});

describe('Happy paths: verified same-account operations',()=>{
    test('HP05: current owned mirror and settings drain and acknowledge exactly once',async()=>{
        await put(own('mirror',{snapshot:mirror(1000)}));
        await put(own('settings',{settings:{localUpdatedAt:1000}}));
        const g=guards();await MainSyncStore.flush(g);
        expect(g.saveMirror).toHaveBeenCalledTimes(1);
        expect(g.saveSettings).toHaveBeenCalledTimes(1);
        expect(await rows()).toEqual([]);
        expect(successes(g)).toHaveLength(2);
        await MainSyncStore.flush(g);expect(successes(g)).toHaveLength(2);
    });
    test('HP06: owned consecutive daily entries drain without crossing ownership or date boundaries',async()=>{
        await put(own('daily',{dateKey:'2026-12-01',records:daily(1)}));
        await put(own('daily',{dateKey:'2026-12-02',records:daily(2)}));
        const g=guards();g.saveDailyBatch=jest.fn().mockResolvedValue(undefined);
        await MainSyncStore.flush(g);
        const sent=[...g.saveDaily.mock.calls.map(c=>c[0]),...g.saveDailyBatch.mock.calls.flatMap(c=>c[0].map(e=>e.dateKey))];
        expect(sent).toEqual(['2026-12-01','2026-12-02']);
        expect(await rows()).toEqual([]);expect(successes(g)).toHaveLength(2);
    });
    test('HP07: verified payroll bundle writes employees before closure and acknowledges after both',async()=>{
        const employees=[{id:'e1',updatedAt:1000}],closure={id:'c1',projectId:'p1'};
        await put(own('payrollClosureBundle',{employees,closure}));
        const order=[],g=guards();
        g.savePayrollEmployees.mockImplementation(async()=>{order.push('employees');});
        g.savePayrollClosure.mockImplementation(async()=>{order.push('closure');});
        g.onCloudResult.mockImplementation(ok=>{if(ok)order.push('ack');});
        await MainSyncStore.flush(g);
        expect(order).toEqual(['employees','closure','ack']);expect(await rows()).toEqual([]);
    });
});

describe('H09: stale snapshots, concurrent replacement and purge',()=>{
    test.each([
        ['mirror',{snapshot:mirror(1000)},{snapshot:mirror(2000)},'saveMirror'],
        ['daily',{dateKey:'2026-12-01',records:daily(1)},{dateKey:'2026-12-01',records:daily(2)},'saveDaily'],
        ['settings',{settings:{localUpdatedAt:1000}},{settings:{localUpdatedAt:2000}},'saveSettings']
    ])('EB10 H09: replaced %s captured by getAll cannot be sent after it no longer exists',async(kind,before,after,writer)=>{
        const oldKey=await put(own(kind,before));
        let replaced=false;
        indexedDBService.getAll.mockImplementationOnce(async(...args)=>{
            const captured=await db.getAll(...args);
            await peer.replacePendingOutbox(own(kind,after),row=>row.key===oldKey);
            replaced=true;return captured;
        });
        const g=guards();await MainSyncStore.flush(g);
        expect(replaced).toBe(true);
        // Current revision can be processed now or by the next flush; old revision cannot.
        await MainSyncStore.flush(g);
        const values=g[writer].mock.calls.map(c=>kind==='daily'?c[1]:c[0]);
        expect(values).toEqual([kind==='mirror'?after.snapshot:kind==='daily'?after.records:after.settings]);
        expect(await rows()).toEqual([]);
    });
    test('EB11 H09: in-flight legacy failure must not recreate a row removed by another connection',async()=>{
        const oldKey=await put(own('mirror',{snapshot:mirror(1000)}));
        const entered=deferred(),wait=deferred(),g=guards();
        g.saveMirror.mockImplementationOnce(()=>{entered.resolve();return wait.promise;});
        const running=MainSyncStore.flush(g);
        try{
            await entered.promise;
            // Model explicit cross-tab removal, not normal coalescing of a claimed row.
            await peer.delete(OUTBOX,oldKey);
            await put(own('mirror',{snapshot:mirror(2000)}),peer);
        }finally{wait.reject(failure());await running.catch(()=>{});}
        const retained=await rows();
        expect(retained.some(row=>row.key===oldKey)).toBe(false);
        expect(retained).toMatchObject([{snapshot:mirror(2000)}]);
        expect(successes(g)).toHaveLength(0);
    });
});

describe('H10: durable ACK is not a best-effort delete',()=>{
    test.each(['mirror','daily'])('EB12 H10: IDB write transaction failure after remote %s success cannot emit verified ACK',async(kind)=>{
        const row=kind==='mirror'?own(kind,{snapshot:mirror(1000)}):own(kind,{dateKey:'2026-12-01',records:daily(1)});
        const key=await put(row);
        let rejectAck=false,attempted=false;
        const original=db.db.transaction.bind(db.db);
        const spy=jest.spyOn(db.db,'transaction').mockImplementation((stores,mode,...args)=>{
            const names=typeof stores==='string'?[stores]:Array.from(stores);
            if(rejectAck&&mode==='readwrite'&&names.includes(OUTBOX)){attempted=true;throw Error('fixture durable ACK unavailable');}
            return original(stores,mode,...args);
        });
        const g=guards();
        g[kind==='mirror'?'saveMirror':'saveDaily'].mockImplementationOnce(async()=>{rejectAck=true;});
        try{await MainSyncStore.flush(g).catch(()=>{});}
        finally{rejectAck=false;spy.mockRestore();}
        expect(attempted).toBe(true);
        expect(successes(g)).toHaveLength(0);
        expect(await db.get(OUTBOX,key)).toBeTruthy();
    });
    test('EB13 H10: daily batch ACK failure leaves durable work and cannot confirm any affected row',async()=>{
        await put(own('daily',{dateKey:'2026-12-01',records:daily(1)}));
        await put(own('daily',{dateKey:'2026-12-02',records:daily(2)}));
        const g=guards();let failed=false,attempted=false;
        const original=db.db.transaction.bind(db.db);
        const spy=jest.spyOn(db.db,'transaction').mockImplementation((stores,mode,...args)=>{
            const names=typeof stores==='string'?[stores]:Array.from(stores);
            if(failed&&mode==='readwrite'&&names.includes(OUTBOX)){attempted=true;throw Error('fixture ACK failure');}
            return original(stores,mode,...args);
        });
        g.saveDailyBatch=jest.fn().mockImplementation(async()=>{failed=true;});
        try{await MainSyncStore.flush(g).catch(()=>{});}
        finally{failed=false;spy.mockRestore();}
        expect(g.saveDailyBatch).toHaveBeenCalledTimes(1);
        expect(attempted).toBe(true);expect(successes(g)).toHaveLength(0);
        expect(await rows()).toHaveLength(2);
    });
});

describe('H11: ownership applies beyond entities',()=>{
    test('EB14 H11: foreign owned legacy rows are not uploaded, acknowledged or deleted by account A',async()=>{
        const foreign=[
            own('mirror',{snapshot:mirror(1000)},B),
            own('daily',{dateKey:'2026-12-01',records:daily(1)},B),
            own('settings',{settings:{localUpdatedAt:1000}},B),
            own('payrollClosure',{closure:{id:'c1',projectId:'p1'}},B),
            own('payrollClosureBundle',{employees:[{id:'e1'}],closure:{id:'c2',projectId:'p1'}},B),
            own('payrollRecoveredClosure',{closure:{id:'c3',projectId:'p1'}},B),
            own('delete',{entity:'employee',id:'e1'},B)
        ];
        for(const row of foreign)await put(row);
        const g=guards();await MainSyncStore.flush(g);
        for(const writer of ['saveMirror','saveDaily','saveSettings','savePayrollClosure','savePayrollEmployees','savePayrollRecoveredClosure','deleteEntity'])expect(g[writer]).not.toHaveBeenCalled();
        expect(successes(g)).toHaveLength(0);
        expect(await rows()).toMatchObject(foreign);
    });
    test('EB15 H11: daily batching does not combine foreign rows with the active owner',async()=>{
        await put(own('daily',{dateKey:'2026-12-01',records:daily(1)},A));
        await put(own('daily',{dateKey:'2026-12-02',records:daily(2)},B));
        await put(own('daily',{dateKey:'2026-12-03',records:daily(3)},A));
        const g=guards();g.saveDailyBatch=jest.fn().mockResolvedValue(undefined);
        await MainSyncStore.flush(g);
        const dates=[...g.saveDaily.mock.calls.map(c=>c[0]),...g.saveDailyBatch.mock.calls.flatMap(c=>c[0].map(e=>e.dateKey))].sort();
        expect(dates).toEqual(['2026-12-01','2026-12-03']);
        expect(await rows()).toMatchObject([{ownerUid:B,dateKey:'2026-12-02'}]);
    });
    test('EB16 H11: unknown-owner destructive legacy row remains blocked until explicit verified recovery',async()=>{
        await put(own('delete',{entity:'employee',id:'e1'},null));
        const g=guards();await MainSyncStore.flush(g);
        expect(g.deleteEntity).not.toHaveBeenCalled();expect(successes(g)).toHaveLength(0);
        expect(await rows()).toMatchObject([{kind:'delete',ownerUid:null}]);
    });
    test('EB17 H11: switching account between payroll employee and closure writes cannot send the closure',async()=>{
        const employees=[{id:'e1',updatedAt:1000}],closure={id:'c1',projectId:'p1'};
        await put(own('payrollClosureBundle',{employees,closure}));
        const g=guards();g.savePayrollEmployees.mockImplementationOnce(async()=>{account(B);});
        await MainSyncStore.flush(g).catch(()=>{});
        expect(g.savePayrollEmployees).toHaveBeenCalledTimes(1);
        expect(g.savePayrollClosure).not.toHaveBeenCalled();
        expect(successes(g)).toHaveLength(0);
        expect(await rows()).toMatchObject([{ownerUid:A,closure}]);
    });
    test('EB18 H11: bulk retry does not reactivate foreign or ownerless dead destructive work',async()=>{
        for(const ownerUid of [A,B,null])await put(own('delete',{entity:'employee',id:'e1',status:'dead',attempts:5},ownerUid));
        expect(await MainSyncStore.requeueDeadEntries(A)).toBe(1);
        expect((await rows()).map(row=>[row.ownerUid,row.status])).toEqual([[A,'pending'],[B,'dead'],[null,'dead']]);
    });
});
