// Independent audit #454 round 6, base c8ef1c73.
// Retain the atomic primitive contract in round 5. This suite tests orchestration:
// proposed explicit restoreConflictPolicy:'isolate', not a relaxation of rollback.
// Synthetic fixtures; actual IDB/outbox/producer, injected remote writers or SDK mock.
import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {MainSyncStore} from '../modules/services/MainSyncStore.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {auth,getDoc,setDoc,doc,runTransaction,getDocFromServer} from '../modules/data/firebase.js';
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
    dbName='progressive-recovery454-'+(++seq);db=new IndexedDBService(dbName);await db.init();bind();
});
afterEach(()=>{
    syncFirebaseMirrorDebounced.discard?.();db?.db?.close();jest.restoreAllMocks();
    Object.assign(state,prior);auth.currentUser=null;globalThis.currentUser=null;globalThis._isApplyingRemoteData=false;resetEntityScope();localStorage.clear();
});


import {EmployeeRepository} from '../modules/services/EmployeeRepository.js';
import {PayrollClosureRepository} from '../modules/features/payroll/PayrollClosureRepository.js';

const failConflict=()=>Object.assign(Error('fixture incompatible financial revision'),{code:'failed-precondition'});
const movement=(id,projectId='pc1',periodId='period1',amount=10)=>({id,projectId,periodId,amount,type:'expense'});
const cashRow=(col,record)=>pending('restoreCash',{col,record});
const payrollRow=c=>pending('restorePayroll',{closure:c});
const ok=()=>jest.fn().mockResolvedValue(undefined);
function guards(){
    return {hasSession:()=>!!auth.currentUser,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,
        captureEntityContext:()=>captureVerifiedEntityContext(),
        isEntityContextCurrent:c=>!!c&&c.expectedUid===auth.currentUser?.uid,
        requireVerifiedOwner:true,saveRestoreCash:ok(),saveRestorePayroll:ok(),
        saveRestoreSettings:ok(),saveRestoreDaily:ok(),saveRestoreEntities:ok(),
        onCloudResult:jest.fn()};
}
const progress=async id=>(await rows()).filter(r=>r.restoreId===id);
const statusOf=async(id,index)=>(await progress(id)).find(r=>r.restoreIndex===index);
async function plan(id,list){return db.enqueueRestoreBatch(list,A,id);}
function isolated(financial){return {immediate:true,skipValidation:true,force:true,awaitOutboxEnqueue:true,
    restoreAllProjects:true,restoreFinancialSurface:financial,restoreConflictPolicy:'isolate'};}
function twoProjects(n=2){
    return {pettyCash:{projects:[{id:'pc1'},{id:'pc2'}],
        periods:[{id:'period1',projectId:'pc1'},{id:'period2',projectId:'pc2'}],
        movements:[movement('conflict'),...Array.from({length:n},(_,i)=>movement('safe-'+i,'pc2','period2',1.23))]},payrollClosures:[]};
}
async function seedConflict(){
    await seedMain();
    await seedCash({projects:[{id:'pc1'},{id:'pc2'}],periods:[{id:'period1',projectId:'pc1'},{id:'period2',projectId:'pc2'}],movements:[movement('conflict','pc1','period1',99)]});
}
describe('Round 6 controls — preserve atomicity and successful recovery',()=>{
    test('HP18: project, period, movement and closure are acknowledged in valid dependency order; replay sends nothing',async()=>{
        const c=closure(),g=guards();
        await plan('happy',[cashRow('projects',{id:'pc1'}),cashRow('periods',{id:'period1',projectId:'pc1'}),cashRow('movements',movement('m')),payrollRow(c)]);
        await MainSyncStore.flush(g);await reopen();
        expect(await MainSyncStore.confirmRestoreOperation('happy',A)).toBe(true);
        expect(g.saveRestoreCash.mock.calls.map(([col,row])=>[col,row.id])).toEqual([['projects','pc1'],['periods','period1'],['movements','m']]);
        expect(g.saveRestorePayroll).toHaveBeenCalledTimes(1);
        await MainSyncStore.flush(g);
        expect(g.saveRestoreCash).toHaveBeenCalledTimes(3);expect(g.saveRestorePayroll).toHaveBeenCalledTimes(1);
    });
    test('HP19: failed parent must not publish its dependent movement, even after reload',async()=>{
        const g=guards();g.saveRestoreCash.mockRejectedValueOnce(failConflict());
        await plan('parent',[cashRow('projects',{id:'pc1'}),cashRow('periods',{id:'period1',projectId:'pc1'}),cashRow('movements',movement('m'))]);
        await MainSyncStore.flush(g);await reopen();await MainSyncStore.flush(g);
        expect(g.saveRestoreCash.mock.calls.map(([,r])=>r.id)).toEqual(['pc1']);
        expect(await MainSyncStore.confirmRestoreOperation('parent',A)).toBe(false);
        expect((await statusOf('parent',2)).record).toEqual(movement('m'));
    });
    test('HP20: same operation evidence is not visible to a different owner after reopening',async()=>{
        const admitted=await plan('owner',[cashRow('movements',movement('m'))]);await ack(admitted.keys[0]);await reopen();
        expect(await MainSyncStore.confirmRestoreOperation('owner',A)).toBe(true);
        expect(await MainSyncStore.confirmRestoreOperation('owner',B)).toBe(false);
    });
    test('HP21: explicit atomic primitive still rolls back all its stores on technical failure',async()=>{
        await seedMain();const before=await dump(),data=twoProjects();
        const serialize=db._serializeForIDB.bind(db);
        const spy=jest.spyOn(db,'_serializeForIDB').mockImplementation(row=>{
            if(row?.id==='safe-1')throw new DOMException('fixture quota','QuotaExceededError');return serialize(row);
        });
        try{await expect(db.saveState(main(),opts(data))).rejects.toThrow();}finally{spy.mockRestore();}
        await reopen();assertUnchanged(before,await dump());
    });
});
describe('H30 — progress only blocked by actual dependencies',()=>{
    test.each([false,true])('EB59 conflict in cash A does not block independent cash B or payroll, reverse=%s',async reverse=>{
        const a=cashRow('movements',movement('conflict')),b=cashRow('movements',movement('safe','pc2','period2'));
        const g=guards();g.saveRestoreCash.mockImplementation(async(_col,row)=>{if(row.id==='conflict')throw failConflict();});
        await plan('independent',reverse?[b,a,payrollRow(closure())]:[a,b,payrollRow(closure())]);
        await MainSyncStore.flush(g);await reopen();await MainSyncStore.flush(g);
        expect(g.saveRestoreCash.mock.calls.map(([,r])=>r.id)).toEqual(reverse?['safe','conflict']:['conflict','safe']);
        expect(g.saveRestorePayroll).toHaveBeenCalledTimes(1);
        expect(await MainSyncStore.confirmRestoreOperation('independent',A)).toBe(false);
        const retained=(await progress('independent')).find(r=>r.record?.id==='conflict');
        expect(retained?.record).toEqual(a.record);
    });
    test('EB60 failed project blocks its descendants but independent project branch proceeds',async()=>{
        const g=guards();g.saveRestoreCash.mockImplementation(async(_col,r)=>{if(r.id==='pc1')throw failConflict();});
        await plan('branches',[cashRow('projects',{id:'pc1'}),cashRow('periods',{id:'period1',projectId:'pc1'}),cashRow('movements',movement('blocked')),
            cashRow('projects',{id:'pc2'}),cashRow('periods',{id:'period2',projectId:'pc2'}),cashRow('movements',movement('safe','pc2','period2'))]);
        await MainSyncStore.flush(g);await reopen();await MainSyncStore.flush(g);
        expect(g.saveRestoreCash.mock.calls.map(([,r])=>r.id)).toEqual(['pc1','pc2','period2','safe']);
        expect((await statusOf('branches',2)).record.id).toBe('blocked');
        expect((await statusOf('branches',5)).status).toBe('confirmed');
    });
    test('EB61 300 independent movements admitted despite one divergent record, original and candidate retained',async()=>{
        await seedConflict();const financial=twoProjects(299);
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        const result=await saveApplicationData(isolated(financial));await reopen();
        expect(await db.get('pettyCashMovements','conflict')).toEqual(movement('conflict','pc1','period1',99));
        const actual=await db.getAll('pettyCashMovements');
        expect(actual.filter(r=>r.projectId==='pc2')).toHaveLength(299);
        expect(cents(actual)).toBe(9900+299*123);
        // Proposed public receipt contract: durable conflict details under owner/operation.
        expect(result?.operationId).toEqual(expect.any(String));
        const retained=(await rows()).find(r=>r.ownerUid===A&&r.restoreId===result.operationId&&r.record?.id==='conflict');
        expect(retained?.record).toEqual(financial.pettyCash.movements[0]);
        expect(await MainSyncStore.confirmRestoreOperation(result.operationId,A)).toBe(false);
    },30000);
    test('EB62 retry a resolved branch after reopen does not resend a confirmed independent record',async()=>{
        const g=guards();let blocked=true;
        g.saveRestoreCash.mockImplementation(async(_col,r)=>{if(r.id==='conflict'&&blocked)throw failConflict();});
        await plan('retry',[cashRow('movements',movement('conflict')),cashRow('movements',movement('safe','pc2','period2'))]);
        await MainSyncStore.flush(g);await reopen();
        expect((await statusOf('retry',1)).status).toBe('confirmed');
        // Controlled test-only resolution: requeue only the previously failed exact row.
        const row=await statusOf('retry',0);await db.update(O,{...row,status:'pending',attempts:0});blocked=false;
        await MainSyncStore.flush(g);await reopen();
        expect(g.saveRestoreCash.mock.calls.filter(([,r])=>r.id==='safe')).toHaveLength(1);
        expect(await MainSyncStore.confirmRestoreOperation('retry',A)).toBe(true);
    });
});
describe('H31 — durable admission for main-only restore as well',()=>{
    test('EB63 admission failure cannot overwrite durable main state without an operation receipt',async()=>{
        await seedMain(main(900));const before=await dump();
        jest.spyOn(db,'enqueueRestoreBatch').mockRejectedValueOnce(new DOMException('fixture quota','QuotaExceededError'));
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        const result=await saveApplicationData({immediate:true,skipValidation:true,force:true,awaitOutboxEnqueue:true,restoreAllProjects:true});
        expect(result?.cloudEnqueueOk).not.toBe(true);await reopen();
        assertUnchanged(before,await dump());
    });
});
describe('#484 — verify exact payroll payments, not merely employee IDs',()=>{
    function installRemote(remote){
        const store=new Map([['users/'+A+'/employees/e1',clone(remote)]]);
        doc.mockImplementation((_db,...parts)=>({path:parts.join('/')}));
        const read=async ref=>store.has(ref.path)?snap(clone(store.get(ref.path))):{exists:()=>false,data:()=>null};
        getDoc.mockImplementation(read);getDocFromServer.mockImplementation(read);
        runTransaction.mockImplementation(async(_db,fn)=>{
            const writes=[];
            const result=await fn({get:read,set:(ref,value)=>writes.push([ref.path,clone(value)])});
            for(const [key,value] of writes)store.set(key,value);return result;
        });
        return store;
    }
    async function bundle(remote){
        const incoming={...main().employees[0],updatedAt:100,loans:[{...loan(),updatedAt:100,payments:[{id:'a1',amount:250,date,updatedAt:100,source:'payroll',payrollChargeKeys:['charge-1'],voided:false}]}]};
        const c=closure();const store=installRemote(remote(incoming));
        await db.update(O,pending('payrollClosureBundle',{closureId:c.id,closure:c,employees:[incoming]}));
        const result=await drainMainSyncOutboxUntilEmpty({requiredContext:captureVerifiedEntityContext(),maxAttempts:1,delayMs:0});
        return {result,store,c};
    }
    const employeePath='users/'+A+'/employees/e1';
    test('HP22 exact payroll payment plus independent remote loan is accepted without losing the latter',async()=>{
        const {result,store}=await bundle(incoming=>({...incoming,loans:[...incoming.loans,{id:'other-loan',principal:500,payments:[]}]}));
        expect(result).toBe(true);expect(store.get(employeePath).loans.map(l=>l.id).sort()).toEqual(['l1','other-loan']);
        expect(await rows()).toEqual([]);
    });
    test.each(['deleted','amount','voided','charge'])('EB64 payroll closure cannot be confirmed after incompatible remote payment: %s',async kind=>{
        const {result,store,c}=await bundle(incoming=>{
            const remote=clone(incoming);remote.updatedAt=200;
            if(kind==='deleted'){remote.loans=[];remote.deletedItemIds={loans:['l1']};}
            else{const p=remote.loans[0].payments[0];p.updatedAt=200;
                if(kind==='amount')p.amount=300;if(kind==='voided')p.voided=true;if(kind==='charge')p.payrollChargeKeys=['other-charge'];}
            return remote;
        });
        expect(result).toBe(false);
        expect((await rows()).some(r=>r.closureId===c.id&&['pending','dead'].includes(r.status))).toBe(true);
        expect([...store.keys()].some(key=>key.endsWith('/'+c.id))).toBe(false);
    });
    afterEach(()=>{
        doc.mockReset().mockReturnValue({});getDocFromServer.mockReset().mockResolvedValue({exists:()=>false,data:()=>null});
        runTransaction.mockReset().mockImplementation(async(_db,fn)=>fn({get:jest.fn(async()=>({exists:()=>false,data:()=>null})),set:jest.fn()}));
    });
});
describe('H32/H33 — coherent backup and honest attachment coverage',()=>{
    test('EB65 divergent durable loan revision without a payroll closure must not be silently certified as a coherent financial backup',async()=>{
        await seedMain(main(900));await seedCash(cash());
        const input=main(250);
        let id;try{id=await FirebaseService.createSnapshot(input,'pre-restore',{reason:'pre-restore',collectLocalFinancial:true});}
        catch(_){expect(setDoc).not.toHaveBeenCalled();return;}
        const manifest=setDoc.mock.calls.map(c=>c[1]).find(v=>v?.metadata);
        expect(manifest).toBeTruthy();getDoc.mockResolvedValueOnce(snap(manifest));
        const recovered=(await FirebaseService.getSnapshot(id)).state;
        // Coherent durable revision, or explicit rejection. An alternate labelled partial
        // backup must be evaluated separately, not masquerade as verified full recovery.
        expect(recovered.employees[0].loans[0].payments[0].amount).toBe(900);
    });
    test('HP23 local receipt bytes and unrelated pending mirror survive independent recovery primitive',async()=>{
        await seedMain();await db.update(R,receipt('outside'));
        await db.update(M,{id:'outside',op:'delete',status:'pending',ownerUid:B});
        const before=await dump([R,M]);await db.saveState(main(),opts(surface()));await reopen();
        assertUnchanged(before,await dump([R,M]));
    });
});
