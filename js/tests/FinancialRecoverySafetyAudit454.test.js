// Independent acceptance audit #454 round 5, base af2e6ea9.
// H24-H29: non-destructive recovery. All data synthetic, no real network.
// Real IndexedDBService on fake-indexeddb; actual producers/collector, SDK mock.
// New contracts are deliberately stated: durable repeatable receipt,
// atomic local admission (or equivalent durable recovery journal with auditor approval),
// verified finance-linked operation, coherent snapshot revision.
import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {MainSyncStore} from '../modules/services/MainSyncStore.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {auth,getDoc,setDoc} from '../modules/data/firebase.js';
import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';
import {buildPayrollClosure,buildPayrollClosureSnapshot,voidPayrollClosure} from '../modules/features/payroll/PayrollClosure.js';
import {state} from '../modules/core/AppState.js';
import dataService from '../modules/services/DataService.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
import {resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
import {saveApplicationData,syncFirebaseMirrorDebounced,captureVerifiedEntityContext,drainMainSyncOutboxUntilEmpty} from '../modules/services/PersistenceService.js';

if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const A='fixture-A',B='fixture-B',O='mainSyncOutbox',PC='pettyCashOutbox',M='pettyCashMirrorOutbox',R='pettyCashReceipts';
const F=['payrollClosures','pettyCashProjects','pettyCashPeriods','pettyCashMovements'];
const ALL=['employees','positions','leaders','attendance','settings','projects',...F,O,PC,M,R];
const date='2026-08-15';
const clone=x=>JSON.parse(JSON.stringify(x));
const stable=value=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const loan=(amount=250)=>({id:'l1',amount:1000,payments:[{id:'a1',amount,date}]});
const main=(amount=250)=>({employees:[{id:'e1',name:'Fixture',projectId:'p1',loans:[loan(amount)]}],
    positions:[{id:'pos1',projectId:'p1'}],leaders:[{id:'lead1',projectId:'p1'}],
    attendance:{['e1-'+date]:{employeeId:'e1',projectId:'p1',date,hoursWorked:8,present:true}},settings:{schemaVersion:4,backupFrequency:'none'}});
function closure(amount=250,period='2026-08-01',employeeId='e1',paymentId='a1'){
    const options={periodStart:period,periodEnd:date,closedAt:100,rows:[{_employeeId:employeeId,_number:'1',_employeeName:'Fixture',_brutoOriginal:1000,_loans:amount,monto:1000-amount}],
        paymentRefs:[{employeeId,loanId:'l1',paymentId,amount}]};
    return buildPayrollClosure({...options,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(options))});
}
const cash=(count=1)=>({projects:[{id:'pc1',name:'Fixture cash'}],periods:[{id:'period1',projectId:'pc1'}],
    movements:Array.from({length:count},(_,i)=>({id:'m'+String(i).padStart(4,'0'),projectId:'pc1',periodId:'period1',amount:(i+1)/100,type:'expense'}))});
const surface=(n=1)=>({pettyCash:cash(n),payrollClosures:[closure()]});
const opts=financial=>({restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreFinancialSurface:financial});
const receipt=(id)=>({txId:id,status:'pending',dataUrl:'data:image/png;base64,c3ludGhldGlj',createdAt:100});
const snap=data=>({exists:()=>true,data:()=>data});
const pending=(kind,fields={},ownerUid=A)=>({kind,ownerUid,status:'pending',ts:1000,schemaVersion:4,...fields});
let db,dbName,seq=0,prior;
function bind(){
    for(const method of ['getAll','get','update','delete','clear','atomicMutate','replacePendingOutbox','enqueueRestoreBatch',
        'consumeRestoreReceipt','commitEntityOutbox','clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease','enqueueEntityOutbox','saveState','readSnapshotFinancialSurface']){
        indexedDBService[method].mockImplementation((...args)=>db[method](...args));
    }
}
async function reopen(){db.db.close();db=new IndexedDBService(dbName);await db.init();bind();}
async function dump(stores=ALL){
    const result={};
    for(const store of stores)result[store]=await db.getAll(store);
    return result;
}
function assertUnchanged(before,after){expect(stable(after)).toBe(stable(before));}
async function seedMain(data=main()){
    for(const store of ['employees','positions','leaders'])for(const row of data[store])await db.update(store,row);
    for(const [key,row] of Object.entries(data.attendance))await db.update('attendance',{...row,key});
    await db.update('settings',{...data.settings,key:'app'});
    await db.update('projects',{id:'p1',name:'Active'});
    await db.update('projects',{id:'archived',name:'Archived',status:'paused'});
}
async function seedCash(data){
    for(const [col,store] of [['projects','pettyCashProjects'],['periods','pettyCashPeriods'],['movements','pettyCashMovements']])
        for(const row of data[col])await db.update(store,row);
}
async function ack(key){
    const row=await db.get(O,key);
    expect(row?.status).toBe('pending');
    expect(await db.commitEntityOutbox(null,null,null,'pending',null,[row])).toBe(true);
}
const rows=()=>db.getAll(O);
const confirmed=(id,index,count,ownerUid=A)=>({kind:'restoreReceipt',status:'confirmed',ownerUid,restoreId:id,restoreIndex:index,restoreCount:count});
const cents=records=>records.reduce((sum,row)=>sum+Math.round(row.amount*100),0);
function account(uid){auth.currentUser={uid};globalThis.currentUser={uid};claimLocalOwnership(uid);}
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();resetEntityScope();setProjectsEnabled(false);account(A);_testResetAuthGeneration();
    getDoc.mockReset();setDoc.mockReset().mockResolvedValue(undefined);
    prior=Object.fromEntries(['employees','positions','leaders','attendance','settings','isDataLoaded','useIndexedDB','_lastKnownCloudUpdatedAt','_outgoingConflictReviewPending'].map(k=>[k,state[k]]));
    Object.assign(state,{...main(),isDataLoaded:true,useIndexedDB:true,_lastKnownCloudUpdatedAt:0,_outgoingConflictReviewPending:false});
    globalThis._isApplyingRemoteData=false;dataService.saveAll.mockReturnValue(false);syncFirebaseMirrorDebounced.discard?.();
    dbName='financial-safety454-'+(++seq);db=new IndexedDBService(dbName);await db.init();bind();
});
afterEach(()=>{
    syncFirebaseMirrorDebounced.discard?.();db?.db?.close();jest.restoreAllMocks();
    Object.assign(state,prior);auth.currentUser=null;globalThis.currentUser=null;globalThis._isApplyingRemoteData=false;resetEntityScope();localStorage.clear();
});

describe('Happy paths — non-destructive durable recovery',()=>{
    test('HP14: restoring included data preserves omitted archived projects, employees, attendance, cash, closures and all unrelated queues',async()=>{
        await seedMain();
        const older=closure(100,'2026-07-01','gone','old-payment');
        await db.update('payrollClosures',older);
        await db.update('employees',{id:'gone',projectId:'archived',loans:[{id:'old-loan',amount:888,payments:[{id:'old-payment',amount:100}]}]});
        await db.update('attendance',{key:'gone-2025-01-01',employeeId:'gone',projectId:'archived',date:'2025-01-01',hoursWorked:8,recoveryProtected:true});
        await seedCash({projects:[{id:'other'}],periods:[{id:'other-period',projectId:'other'}],movements:[{id:'other-m',projectId:'other',periodId:'other-period',amount:123.45}]});
        await db.update(R,receipt('other-m'));
        await db.update(O,pending('settings',{settings:{theme:'foreign'}},B));
        await db.update(PC,{col:'movements',id:'other-m',op:'save',data:{id:'other-m',amount:123.45},ownerUid:B,status:'dead'});
        await db.update(M,{id:'other-m',status:'pending',ownerUid:B,op:'save'});
        const keep=['projects',O,PC,M,R],before=await dump(keep);
        await db.saveState(main(),opts(surface()));await reopen();
        assertUnchanged(before,await dump(keep));
        expect(await db.get('payrollClosures',older.id)).toEqual(older);
        expect((await db.get('employees','gone')).loans[0].payments[0].amount).toBe(100);
        expect(await db.get('attendance','gone-2025-01-01')).toMatchObject({recoveryProtected:true,hoursWorked:8});
        expect((await db.get('pettyCashMovements','other-m')).amount).toBe(123.45);
        expect(await db.get('payrollClosures',closure().id)).toEqual(closure());
    });
    test('HP15: replaying the identical recovery after database reopen never duplicates cents, loan payments or closures',async()=>{
        await seedMain();const data=surface(30);
        await db.saveState(main(),opts(data));await reopen();const first=await dump();
        await db.saveState(main(),opts(data));await reopen();
        assertUnchanged(first,await dump());
        expect(cents(await db.getAll('pettyCashMovements'))).toBe(465);
        expect((await db.get('employees','e1')).loans[0].payments).toEqual(loan().payments);
    });
    test('HP16: a partially acknowledged operation survives reopen and only confirms after every exact row is acknowledged',async()=>{
        const admitted=await db.enqueueRestoreBatch([pending('settings',{settings:{a:1}}),pending('settings',{settings:{b:2}})],A,'partial-reopen');
        await ack(admitted.keys[0]);await reopen();
        expect(await MainSyncStore.confirmRestoreOperation('partial-reopen',A)).toBe(false);
        expect(await MainSyncStore.confirmRestoreOperation('partial-reopen',B)).toBe(false);
        expect((await rows()).map(r=>r.status)).toEqual(['confirmed','pending']);
        await ack(admitted.keys[1]);await reopen();
        expect(await MainSyncStore.confirmRestoreOperation('partial-reopen',A)).toBe(true);
    });
    test('HP17: a local-only receipt already present on the device survives financial restore byte-for-byte',async()=>{
        await seedMain();const data=surface(),movement={...data.pettyCash.movements[0],hasReceipt:true,receiptStorage:'local-only'};
        data.pettyCash.movements[0]=movement;await seedCash(data.pettyCash);
        await db.update(R,receipt(movement.id));const before=await db.get(R,movement.id);
        await db.saveState(main(),opts(data));await reopen();
        expect(await db.get(R,movement.id)).toEqual(before);
        expect(await db.get('pettyCashMovements',movement.id)).toEqual(movement);
    });
});

describe('H24 — recovery journal and durable operation evidence',()=>{
    test('EB45: confirmed operation evidence remains queryable after successful verification followed by reload',async()=>{
        const admitted=await db.enqueueRestoreBatch([pending('settings',{settings:{a:1}})],A,'confirmed-reload');
        await ack(admitted.keys[0]);
        expect(await MainSyncStore.confirmRestoreOperation('confirmed-reload',A)).toBe(true);
        await reopen();
        // Proposed idempotent confirmation contract: the UI can crash after verifying
        // but before reporting success. A new session of the SAME owner can recover evidence.
        expect(await MainSyncStore.confirmRestoreOperation('confirmed-reload',A)).toBe(true);
        expect(await MainSyncStore.confirmRestoreOperation('confirmed-reload',B)).toBe(false);
    });
    test('EB46: purge of one unfinished row after a partial ACK cannot be mistaken for full confirmation after reopen',async()=>{
        const admitted=await db.enqueueRestoreBatch([pending('settings',{settings:{a:1}}),pending('settings',{settings:{b:2}})],A,'partial-purge');
        await ack(admitted.keys[0]);await db.delete(O,admitted.keys[1]);await reopen();
        expect(await MainSyncStore.confirmRestoreOperation('partial-purge',A)).toBe(false);
        expect(await MainSyncStore.confirmRestoreOperation('partial-purge',B)).toBe(false);
        expect(await rows()).toMatchObject([confirmed('partial-purge',0,2)]);
    });
    test('EB47: missing index, duplicated index or foreign receipt never completes an operation',async()=>{
        for(const row of [confirmed('mixed',0,3),confirmed('mixed',0,3),confirmed('mixed',2,3,B)])await db.update(O,row);
        const before=await rows();await reopen();
        expect(await MainSyncStore.confirmRestoreOperation('mixed',A)).toBe(false);
        expect(await MainSyncStore.confirmRestoreOperation('mixed',B)).toBe(false);
        assertUnchanged(before,await rows());
    });
});

describe('H25 — no local data loss when admission or a late write fails',()=>{
    test('EB48: admission quota failure must not commit replacement of a pre-existing loan revision without durable recovery evidence',async()=>{
        await seedMain(main(900));await seedCash(cash());
        await db.update(O,pending('settings',{settings:{unrelated:true}},B));
        const before=await dump();
        // Actual save producer and actual local DB. Inject failure at the outbox admission boundary.
        // Conservative proposed contract: no local overwrite until atomic admission; a different
        // durable recovery-journal design needs explicit auditor approval and equivalent tests.
        const fail=jest.spyOn(db,'enqueueRestoreBatch').mockRejectedValueOnce(new DOMException('synthetic quota','QuotaExceededError'));
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        const result=await saveApplicationData({immediate:true,skipValidation:true,force:true,awaitOutboxEnqueue:true,restoreAllProjects:true,restoreFinancialSurface:surface()});
        expect(fail).toHaveBeenCalled();expect(result?.cloudEnqueueOk).not.toBe(true);
        await reopen();assertUnchanged(before,await dump());
    });
    test('EB49: pending newer loan payment cannot be silently overwritten by an older financial recovery',async()=>{
        await seedMain(main(900));
        await db.update(O,pending('entities',{employees:main(900).employees,positions:[],leaders:[]}));
        const before=await dump();
        // No destructive implicit decision about a pending financial revision.
        await expect(db.saveState(main(250),opts(surface()))).rejects.toThrow();
        await reopen();assertUnchanged(before,await dump());
    });
    test('EB50: late quota/serialization failure rolls back every prior financial and main write, including archived history and queues',async()=>{
        await seedMain(main(900));await db.update(R,receipt('retained'));
        await db.update(PC,{col:'movements',id:'retained',op:'delete',status:'dead',ownerUid:B});
        const before=await dump(),data=surface(40),original=db._serializeForIDB.bind(db);
        let hit=false;
        const spy=jest.spyOn(db,'_serializeForIDB').mockImplementation(value=>{
            if(value?.id==='m0039'){hit=true;throw new DOMException('synthetic quota','QuotaExceededError');}
            return original(value);
        });
        try{await expect(db.saveState(main(),opts(data))).rejects.toThrow();expect(hit).toBe(true);}
        finally{spy.mockRestore();}
        await reopen();assertUnchanged(before,await dump());
    });
});

describe('H26 — financial admission and confirmation must be linked to the same restore',()=>{
    test('EB51: actual restore producer durably admits main, cash and payroll as one identified owner operation',async()=>{
        await seedMain();const data=surface();
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        const result=await saveApplicationData({immediate:true,skipValidation:true,force:true,awaitOutboxEnqueue:true,
            restoreAllProjects:true,restoreFinancialSurface:data});
        expect(result).toMatchObject({localOk:true,cloudEnqueueOk:true,operationId:expect.any(String)});
        await reopen();
        const queued=[...await rows(),...await db.getAll(PC)];
        const ownOperation=queued.filter(row=>row.restoreId===result.operationId&&row.ownerUid===A);
        const payload=JSON.stringify(ownOperation);
        // Exact ID and amount assertions rather than requiring a particular financial kind name.
        for(const value of ['m0000','period1','pc1',closure().id])expect(payload).toContain(value);
        expect(ownOperation.some(row=>JSON.stringify(row).includes('"amount":0.01'))).toBe(true);
        expect((await db.get('pettyCashMovements','m0000'))?.amount).toBe(0.01);
        expect(await db.get('payrollClosures',closure().id)).toEqual(closure());
    });
    test('EB52: main-only ACK cannot report complete financial restore while linked cash write remains pending',async()=>{
        await db.update(O,confirmed('financial-partial',0,1));
        await db.update(PC,{col:'movements',id:'m0000',op:'save',data:cash().movements[0],status:'pending',ownerUid:A,
            restoreId:'financial-partial',restoreIndex:1,restoreCount:2});
        const before=await dump([O,PC]);
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        expect(await drainMainSyncOutboxUntilEmpty({requiredContext:captureVerifiedEntityContext(),requiredOperationId:'financial-partial',maxAttempts:1,delayMs:0})).toBe(false);
        await reopen();assertUnchanged(before,await dump([O,PC]));
    });
    test('EB53: a linked financial dead-letter remains visible and cannot be treated as a successful main-only receipt',async()=>{
        await db.update(O,confirmed('financial-dead',0,1));
        await db.update(PC,{col:'movements',id:'m0000',op:'save',data:cash().movements[0],status:'dead',attempts:5,
            ownerUid:A,restoreId:'financial-dead',restoreIndex:1,restoreCount:2});
        const before=await dump([O,PC]);
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        expect(await drainMainSyncOutboxUntilEmpty({requiredContext:captureVerifiedEntityContext(),requiredOperationId:'financial-dead',maxAttempts:1,delayMs:0})).toBe(false);
        await reopen();assertUnchanged(before,await dump([O,PC]));
    });
});

describe('H27 — receipt and mirror preservation',()=>{
    test('EB54: pending private-mirror deletion is a financial conflict, not consent to resurrect the same movement',async()=>{
        await seedMain(main(900));const data=surface();
        await db.update(M,{id:'m0000',op:'delete',ownerUid:A,status:'pending'});
        const before=await dump();
        await expect(db.saveState(main(),opts(data))).rejects.toThrow();
        await reopen();assertUnchanged(before,await dump());
    });
    test('EB55: a backup without receipt bytes cannot fabricate them or erase another receipt; explicitly report unavailable bytes',async()=>{
        await seedMain();await db.update(R,receipt('unrelated'));
        const data=surface();data.pettyCash.movements[0]={...data.pettyCash.movements[0],hasReceipt:true,receiptStorage:'local-only'};
        const before=await db.get(R,'unrelated');
        const result=await db.saveState(main(),opts(data));await reopen();
        expect(await db.get(R,'unrelated')).toEqual(before);expect(await db.get(R,'m0000')).toBeUndefined();
        expect(await db.get('pettyCashMovements','m0000')).toMatchObject({receiptRecovery:'not-recoverable-from-backup'});
        expect(result.financialRestore).toMatchObject({unrecoverableReceiptCount:1});
    });
});

describe('H28 — no mixed financial/main revision in a published backup',()=>{
    test('EB56: concurrent payroll commit between main capture and financial read yields a coherent snapshot or explicit rejection',async()=>{
        const input=main(0);input.employees[0].loans[0].payments=[];
        await seedMain(input);
        const entered=deferred(),resume=deferred();
        indexedDBService.readSnapshotFinancialSurface.mockImplementationOnce(async()=>{entered.resolve();await resume.promise;return db.readSnapshotFinancialSurface();});
        const creating=FirebaseService.createSnapshot(input,'pre-restore',{reason:'pre-restore',collectLocalFinancial:true}).then(id=>({id}),error=>({error}));
        // A design that captures all stores atomically may not call the legacy collector.
        const first=await Promise.race([entered.promise.then(()=>true),creating.then(()=>false)]);
        if(first){
            try{
                // One atomic new revision contains both the payment and its closure.
                await db.saveState(main(250),opts({payrollClosures:[closure(250)]}));
                input.employees[0].loans[0].payments=clone(main(250).employees[0].loans[0].payments);
            }finally{resume.resolve();}
        }
        const result=await creating;
        if(result.error){expect(setDoc).not.toHaveBeenCalled();return;}
        expect(typeof result.id).toBe('string');
        const manifest=setDoc.mock.calls.map(c=>c[1]).find(v=>v?.metadata);
        expect(manifest).toBeTruthy();
        getDoc.mockResolvedValueOnce(snap(manifest));
        const recovered=(await FirebaseService.getSnapshot(result.id)).state;
        const payments=recovered.employees[0].loans[0].payments;
        const closures=recovered.payrollClosures;
        expect(Array.isArray(closures)).toBe(true);
        // Either both are absent (old coherent revision), or both reflect the new commit.
        expect([JSON.stringify([0,0]),JSON.stringify([1,1])]).toContain(JSON.stringify([payments.length,closures.length]));
        if(closures.length){
            expect(payments[0]).toMatchObject({id:'a1',amount:250});
            expect(closures[0].paymentRefs).toEqual(closure(250).paymentRefs);
            expect(closures[0].totals.loans).toBe(250);
        }
    },15000);
});

describe('H29 — bounded large synthetic financial recovery with exact cents',()=>{
    test('EB57: 300 movements plus existing unrelated balance, retry and reopen preserve exact IDs and total cents',async()=>{
        await seedMain();await seedCash({projects:[{id:'other'}],periods:[{id:'other-period',projectId:'other'}],movements:[{id:'other-m',projectId:'other',periodId:'other-period',amount:99.99}]});
        const data=surface(300),started=performance.now();
        await db.saveState(main(),opts(data));await reopen();await db.saveState(main(),opts(data));await reopen();
        const all=await db.getAll('pettyCashMovements');
        expect(all).toHaveLength(301);
        expect(new Set(all.map(row=>row.id)).size).toBe(301);
        expect(cents(all)).toBe(45150+9999);
        expect(await db.get('payrollClosures',closure().id)).toEqual(closure());
        console.info('audit454 H29 synthetic financial restore',JSON.stringify({movements:300,cycles:2,elapsedMs:Math.round(performance.now()-started),payloadBytes:new TextEncoder().encode(JSON.stringify(data)).length}));
    },30000);
    test('EB58: conflict on last of 300 movements rolls back all earlier inserts, balances, old closures and unrelated pending entries',async()=>{
        await seedMain(main(900));const data=surface(300);
        await seedCash({projects:data.pettyCash.projects,periods:data.pettyCash.periods,movements:[{...data.pettyCash.movements[299],amount:999.99}]});
        await db.update('payrollClosures',voidPayrollClosure(closure(),{voidedAt:200,voidedBy:'fixture',voidReason:'fixture'}));
        await db.update(O,pending('settings',{settings:{foreign:true}},B));
        await db.update(R,receipt('m0299'));
        const before=await dump();
        await expect(db.saveState(main(),opts(data))).rejects.toThrow();
        await reopen();assertUnchanged(before,await dump());
    },30000);
});
