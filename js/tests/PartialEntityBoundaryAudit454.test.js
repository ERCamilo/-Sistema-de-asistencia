// Independent acceptance suite #454, round 3, base df1ae8c0.
// Real application producers and IndexedDBService over fake-indexeddb;
// Firebase SDK mocked. Proposed policy: unknown provenance remains blocked.
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { auth, getDoc, setDoc, runTransaction } from '../modules/data/firebase.js';
import FirebaseService, { _testResetAuthGeneration, _testBumpAuthGenerationForTest } from 'actual/services/FirebaseService.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { PositionRepository } from '../modules/services/PositionRepository.js';
import { LeaderRepository } from '../modules/services/LeaderRepository.js';
import { PayrollClosureRepository } from '../modules/features/payroll/PayrollClosureRepository.js';
import { PayrollClosureStore } from '../modules/features/payroll/PayrollClosureStore.js';
import { buildPayrollClosure, voidPayrollClosure } from '../modules/features/payroll/PayrollClosure.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { state } from '../modules/core/AppState.js';
import dataService from '../modules/services/DataService.js';
import {
    loadDeleteQueuesFromStorage, clearPendingCloudDeletes, clearPendingCloudPositionDeletes,
    clearPendingCloudLeaderDeletes, saveApplicationData, syncFirebaseMirrorDebounced,
    getPendingCloudDeletes, getPendingCloudPositionDeletes, getPendingCloudLeaderDeletes
} from '../modules/services/PersistenceService.js';

if (!globalThis.structuredClone) globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const OUTBOX='mainSyncOutbox', LEGACY='asistencia_pending_cloud_deletes', A='fixture-A', B='fixture-B';
const own=(kind,fields={},ownerUid=A)=>({kind,ownerUid,status:'pending',schemaVersion:3,ts:1000,...fields});
const emptySnap=()=>({exists:()=>false,data:()=>null});
const attendance=(n=8)=>({'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',hoursWorked:n,updatedAt:1000,present:true}});
const closure=(fingerprint='audit454-boundary')=>buildPayrollClosure({
    periodStart:'2026-08-01',periodEnd:'2026-08-15',rows:[{id:1,_employeeId:'e1',_employeeName:'Synthetic',
        _number:'1',_brutoOriginal:1000,_bonuses:0,_deductions:0,_loans:0,monto:1000}],
    fingerprint,closedAt:100,closedBy:'fixture'
});
let db,seq=0,prior;
function bind(service){
    for(const method of ['getAll','get','update','delete','clear','atomicMutate','replacePendingOutbox',
        'commitEntityOutbox','clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease','enqueueEntityOutbox']){
        indexedDBService[method].mockImplementation((...args)=>service[method](...args));
    }
}
function account(uid){
    auth.currentUser={uid};globalThis.currentUser={uid};claimLocalOwnership(uid);
    _testBumpAuthGenerationForTest(uid);
}
function guards(){
    const ok=()=>jest.fn().mockResolvedValue(undefined);
    return {hasSession:()=>!!auth.currentUser,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,
        captureEntityContext:()=>FirebaseService.captureEntitySyncContext(),isEntityContextCurrent:c=>FirebaseService.isEntitySyncContextCurrent(c),
        saveMirror:ok(),saveDaily:ok(),saveSettings:ok(),saveEntities:ok(),savePayrollEmployees:ok(),
        savePayrollClosure:ok(),savePayrollRecoveredClosure:ok(),deleteEntity:ok(),onCloudResult:jest.fn()};
}
const put=row=>db.update(OUTBOX,row);
const rows=()=>db.getAll(OUTBOX);
const successCalls=g=>g.onCloudResult.mock.calls.filter(([ok])=>ok===true);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const clearLegacy=()=>{clearPendingCloudDeletes();clearPendingCloudPositionDeletes();clearPendingCloudLeaderDeletes();};
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();clearLegacy();
    prior={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB,settings:state.settings,
        employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance,
        _lastKnownCloudUpdatedAt:state._lastKnownCloudUpdatedAt,_outgoingConflictReviewPending:state._outgoingConflictReviewPending};
    Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:3,backupFrequency:'none'},
        employees:[],positions:[],leaders:[],attendance:{},_lastKnownCloudUpdatedAt:0,_outgoingConflictReviewPending:false});
    globalThis._isApplyingRemoteData=false;account(A);_testResetAuthGeneration();setProjectsEnabled(false);
    FirebaseService.resetEntityUploadTrackers();
    syncFirebaseMirrorDebounced.discard?.();
    indexedDBService.saveState.mockResolvedValue(true);
    dataService.saveAll.mockReturnValue(false);
    getDoc.mockReset().mockResolvedValue(emptySnap());
    setDoc.mockReset().mockResolvedValue(undefined);
    db=new IndexedDBService('audit454-boundary-'+(++seq));await db.init();bind(db);
});
afterEach(()=>{
    syncFirebaseMirrorDebounced.discard?.();clearLegacy();db?.db?.close();
    jest.restoreAllMocks();auth.currentUser=null;globalThis.currentUser=null;
    globalThis._isApplyingRemoteData=false;Object.assign(state,prior);localStorage.clear();
});

describe('Happy paths: legitimate owned operations remain functional',()=>{
    test('HP08: an owned delete drains only through the verified outbox',async()=>{
        await MainSyncStore.enqueueDelete('employee','owned-e',3,{ownerUid:A});
        const g=guards();await MainSyncStore.flush(g);
        expect(g.deleteEntity.mock.calls.map(c=>c.slice(0,2))).toEqual([['employee','owned-e']]);
        expect(successCalls(g)).toHaveLength(1);expect(await rows()).toEqual([]);
    });
    test('HP09: same-account payroll close to undo preserves one latest owned bundle',async()=>{
        const store=new PayrollClosureStore({db}),c=closure('same-account');
        await store.saveWithEmployees(c,[{id:'e1',loans:[]}],{enqueueCloud:true,schemaVersion:3,queuedAt:100});
        const undone=voidPayrollClosure(c,{voidedAt:200,voidedBy:'fixture'});
        await store.saveWithEmployees(undone,[{id:'e1',loans:[]}],{enqueueCloud:true,schemaVersion:3,queuedAt:200});
        expect(await rows()).toMatchObject([{kind:'payrollClosureBundle',ownerUid:A,closure:{id:c.id,status:'voided'}}]);
    });
    test('HP10: verified settings and attendance writers still commit in a stable session',async()=>{
        const settings={localUpdatedAt:1000};
        await FirebaseService.saveSettings(settings);
        expect(setDoc).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({settings}));
        setDoc.mockClear();
        await FirebaseService.saveDailyAttendance('2026-12-01',attendance());
        expect(setDoc).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({date:'2026-12-01'}),{merge:true});
    });
});

describe('H12: old destructive queue must not bypass verified outbox',()=>{
    test('EB19 H12: ownerless recovered IDs cannot cause direct remote deletes on an ordinary save',async()=>{
        const ids={employees:['legacy-e'],positions:['legacy-p'],leaders:['legacy-l']};
        localStorage.setItem(LEGACY,JSON.stringify(ids));loadDeleteQueuesFromStorage();
        const spies=[EmployeeRepository,PositionRepository,LeaderRepository].map(repo=>jest.spyOn(repo,'deleteOne').mockResolvedValue(undefined));
        // Deliberately disable the verified drain. Any direct repository call is a bypass.
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(undefined);
        const receipt=await saveApplicationData({immediate:true,skipValidation:true,awaitOutboxEnqueue:true,force:true});
        await tick();
        expect(receipt?.localOk).toBe(true);
        for(const spy of spies)expect(spy).not.toHaveBeenCalled();
        // Preserve IDs for explicit recovery in either legacy storage or durable quarantine.
        const stored=localStorage.getItem(LEGACY)||'';
        const retained=JSON.stringify(await rows())+stored+JSON.stringify([
            getPendingCloudDeletes(),getPendingCloudPositionDeletes(),getPendingCloudLeaderDeletes()
        ]);
        for(const id of [...ids.employees,...ids.positions,...ids.leaders])expect(retained).toContain(id);
    });
    test('EB20 H12: switching accounts after loading legacy IDs does not assign or send those deletes',async()=>{
        localStorage.setItem(LEGACY,JSON.stringify({employees:['old-account-e'],positions:[],leaders:[]}));
        loadDeleteQueuesFromStorage();account(B);
        const del=jest.spyOn(EmployeeRepository,'deleteOne').mockResolvedValue(undefined);
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(undefined);
        const receipt=await saveApplicationData({immediate:true,skipValidation:true,awaitOutboxEnqueue:true,force:true});
        await tick();
        expect(receipt?.localOk).toBe(true);expect(del).not.toHaveBeenCalled();
        const queued=(await rows()).filter(row=>row.kind==='delete'&&row.id==='old-account-e');
        expect(queued.every(row=>!row.ownerUid)).toBe(true);
        expect(JSON.stringify(queued)+String(localStorage.getItem(LEGACY))+JSON.stringify(getPendingCloudDeletes())).toContain('old-account-e');
    });
});

describe('H13: account-separated payroll producer, not only consumer CAS',()=>{
    test('EB21 H13: producing an identical closure ID for B cannot overwrite A’s retained bundle',async()=>{
        const c=closure('same-id-two-accounts'),original=own('payrollClosureBundle',{
            key:'payroll:'+c.id,closureId:c.id,closure:c,employees:[{id:'e1',loans:[],name:'A synthetic'}]
        });
        // Simulate A’s retained outbox after an account transition. B has a fresh local closure store.
        await put(original);account(B);
        const store=new PayrollClosureStore({db});
        const outcome=await store.saveWithEmployees(c,[{id:'e1',loans:[],name:'B synthetic'}],
            {enqueueCloud:true,schemaVersion:3,queuedAt:1000}).then(()=>true,()=>false);
        const pending=await rows();
        expect(pending).toEqual(expect.arrayContaining([expect.objectContaining({
            ownerUid:A,closureId:c.id,employees:original.employees
        })]));
        // Safe explicit rejection or coexistence are both acceptable; silent replacement is not.
        if(outcome)expect(pending).toEqual(expect.arrayContaining([expect.objectContaining({
            ownerUid:B,closureId:c.id,employees:[{id:'e1',loans:[],name:'B synthetic'}]
        })]));
    });
    test('EB22 H13: producing a closure without verified ownership must not overwrite an owned pending bundle',async()=>{
        const c=closure('same-id-unverified'),original=own('payrollClosureBundle',{
            key:'payroll:'+c.id,closureId:c.id,closure:c,employees:[{id:'e1',name:'A synthetic'}]
        });
        await put(original);
        // SDK and local owner A; application user B. No verified producer identity.
        globalThis.currentUser={uid:B};
        const store=new PayrollClosureStore({db});
        await store.saveWithEmployees(c,[{id:'e1',name:'unknown synthetic'}],
            {enqueueCloud:true,schemaVersion:3,queuedAt:1000}).catch(()=>{});
        expect(await rows()).toEqual(expect.arrayContaining([expect.objectContaining({
            ownerUid:A,closureId:c.id,employees:original.employees
        })]));
        const g=guards();await MainSyncStore.flush(g);
        const sent=g.savePayrollEmployees.mock.calls.flatMap(c=>c[0]);
        expect(sent.every(e=>e.name!=='unknown synthetic')).toBe(true);
    });
});

describe('H14: ownerless historical work must be retained without silent adoption',()=>{
    test('EB23 H14: old mirror, attendance, settings and payroll with no owner cannot be sent by the current login',async()=>{
        const historical=[
            own('mirror',{snapshot:{settings:{localUpdatedAt:1000}}},null),
            own('daily',{dateKey:'2026-12-01',records:attendance()},null),
            own('settings',{settings:{localUpdatedAt:1000}},null),
            own('payrollClosure',{closure:closure('legacy-unknown')},null)
        ];
        for(const row of historical)await put(row);
        const g=guards();await MainSyncStore.flush(g);
        for(const method of ['saveMirror','saveDaily','saveSettings','savePayrollClosure'])expect(g[method]).not.toHaveBeenCalled();
        expect(successCalls(g)).toHaveLength(0);
        expect(await rows()).toMatchObject(historical);
        expect(await MainSyncStore.getQueueStatus(A)).toMatchObject({runnable:0,blockedUnowned:4});
    });
    test('EB24 H14: auth transition does not silently purge ownerless non-destructive legacy work',async()=>{
        await put(own('mirror',{snapshot:{settings:{localUpdatedAt:1000}}},null));
        await put(own('daily',{dateKey:'2026-12-01',records:attendance()},null));
        await put(own('settings',{settings:{localUpdatedAt:1000}},null));
        const before=await rows();
        await MainSyncStore.clearForAuthTransition();
        expect(await rows()).toEqual(before);
    });
    test('EB25 H14: an explicitly unverified producer stays blocked after login and reload',async()=>{
        await MainSyncStore.enqueueSettings({theme:'unknown'},null);
        const g=guards();account(B);await MainSyncStore.flush(g);
        expect(g.saveSettings).not.toHaveBeenCalled();
        expect(await rows()).toMatchObject([{kind:'settings',ownerUid:null,ownershipUnverified:true}]);
        expect(await MainSyncStore.getQueueStatus(B)).toMatchObject({blockedUnowned:1,runnable:0});
    });
});

describe('H15: revalidate authentication inside the actual remote writer',()=>{
    test.each([
        ['settings',()=>FirebaseService.saveSettings({localUpdatedAt:1000})],
        ['daily',()=>FirebaseService.saveDailyAttendance('2026-12-01',attendance())]
    ])('EB26 H15: account switch during %s remote read prevents new write',async(_,write)=>{
        getDoc.mockImplementationOnce(async()=>{account(B);return emptySnap();});
        const result=await write().then(()=>null,e=>e);
        expect(getDoc).toHaveBeenCalledTimes(1);
        expect(setDoc).not.toHaveBeenCalled();
        expect(result).toBeInstanceOf(Error);
    });
    test('EB27 H15: daily batch account switch after transaction reads prevents all tx.set',async()=>{
        const write=jest.fn(),read=jest.fn(async()=>{account(B);return emptySnap();});
        runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:read,set:write}));
        const result=await FirebaseService.saveDailyAttendanceBatch([
            {dateKey:'2026-12-01',records:attendance()},{dateKey:'2026-12-02',records:attendance()}
        ]).then(()=>null,e=>e);
        expect(read).toHaveBeenCalled();expect(write).not.toHaveBeenCalled();expect(result).toBeInstanceOf(Error);
    });
    test('EB28 H15: payroll closure transaction cannot write after same UID logout/login changes generation',async()=>{
        const write=jest.fn(),read=jest.fn(async()=>{
            account(B);account(A);return emptySnap();
        });
        runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:read,set:write}));
        const result=await PayrollClosureRepository.saveOne(closure('generation-race')).then(()=>null,e=>e);
        expect(read).toHaveBeenCalled();expect(write).not.toHaveBeenCalled();expect(result).toBeInstanceOf(Error);
    });
    test('EB29 H15: SDK retry of a previously valid daily batch must recheck auth before a new attempt',async()=>{
        const firstSet=jest.fn(),retrySet=jest.fn();
        runTransaction.mockImplementationOnce(async(_db,fn)=>{
            await fn({get:async()=>emptySnap(),set:firstSet});
            // First attempt never committed. SDK retries the callback after identity changes.
            account(B);
            return fn({get:async()=>emptySnap(),set:retrySet});
        });
        const result=await FirebaseService.saveDailyAttendanceBatch([{dateKey:'2026-12-01',records:attendance()}]).then(()=>null,e=>e);
        expect(firstSet).toHaveBeenCalledTimes(1);expect(retrySet).not.toHaveBeenCalled();expect(result).toBeInstanceOf(Error);
    });
});

describe('H16: deterministic operation budget and synthetic performance observation',()=>{
    test('EB30 H16: 100 owned dates batch without repeating confirmed rows or one network call per date',async()=>{
        const total=100,records=Object.fromEntries(Array.from({length:100},(_,i)=>['e'+i,{employeeId:'e'+i,hoursWorked:8,updatedAt:1000}]));
        const dates=Array.from({length:total},(_,i)=>new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10));
        for(const dateKey of dates)await put(own('daily',{dateKey,records}));
        const g=guards();g.saveDailyBatch=jest.fn().mockResolvedValue(undefined);
        const before=await rows(),bytes=new TextEncoderFallback().encode(JSON.stringify(before)).length;
        const start=performance.now();await MainSyncStore.flush(g);const elapsed=performance.now()-start;
        const sent=[...g.saveDaily.mock.calls.map(c=>c[0]),...g.saveDailyBatch.mock.calls.flatMap(c=>c[0].map(e=>e.dateKey))].sort();
        expect(sent).toEqual(dates);expect(successCalls(g)).toHaveLength(total);expect(await rows()).toEqual([]);
        expect(g.saveDailyBatch.mock.calls.length+g.saveDaily.mock.calls.length).toBeLessThan(total);
        const requests=g.saveDailyBatch.mock.calls.length+g.saveDaily.mock.calls.length;
        await MainSyncStore.flush(g);
        expect(g.saveDailyBatch.mock.calls.length+g.saveDaily.mock.calls.length).toBe(requests);
        // No machine-dependent millisecond threshold. Report synthetic baseline; physical device/Chromium benchmark separate.
        console.info('audit454 H16 synthetic benchmark',JSON.stringify({dates:total,recordsPerDate:100,bytes,elapsedMs:Math.round(elapsed),remoteCalls:requests}));
    },30000);
});
// Node provides TextEncoder even if jsdom does not expose it globally.
function TextEncoderFallback(){return new (require('node:util').TextEncoder)();}
