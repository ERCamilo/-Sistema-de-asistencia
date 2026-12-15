// Independent audit #454 round 4, base a446597c. H17-H23.
// Proposed operation receipt and bounded codec contracts are explicit below.
// Synthetic state, actual codec/Firebase writer with SDK mock, actual IDB over fake-indexeddb,
// and extracted real restore UI callback with injected dependencies (not browser E2E).
import 'fake-indexeddb/auto';
import fs from 'fs';
import path from 'path';
import {TextEncoder,TextDecoder} from 'node:util';
import {CompressionStream,DecompressionStream,ReadableStream} from 'node:stream/web';
import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';
import {auth,getDoc,setDoc} from '../modules/data/firebase.js';
import {gzipToBase64,gunzipFromBase64} from '../modules/services/SnapshotCodec.js';
import {prepareRestoredState,validateRestorableState} from '../modules/services/RestorePrepare.js';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {MainSyncStore} from '../modules/services/MainSyncStore.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {state} from '../modules/core/AppState.js';
import dataService from '../modules/services/DataService.js';
import {setProjectsEnabled} from '../modules/config/FeatureFlags.js';
import {replaceEntityScope,resetEntityScope} from '../modules/features/projects/EntityProjectScope.js';
import {captureVerifiedEntityContext,drainMainSyncOutboxUntilEmpty,saveApplicationData,syncFirebaseMirrorDebounced} from '../modules/services/PersistenceService.js';

if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const A='fixture-A',OUTBOX='mainSyncOutbox',date='2026-12-01';
const clone=x=>JSON.parse(JSON.stringify(x));
const snap=data=>({exists:()=>true,data:()=>data});
const dataset=()=>({employees:[{id:'e1',name:'Ana',projectId:'p1',loans:[{id:'l1',amount:1000,payments:[{id:'a1',amount:250}]}]}],
    positions:[{id:'pos1',projectId:'p1'}],leaders:[{id:'lead1',projectId:'p1'}],
    attendance:{['e1-'+date]:{employeeId:'e1',date,projectId:'p1',hoursWorked:8,present:true}},
    settings:{schemaVersion:4}});
const financial=()=>({...dataset(),pettyCash:{projects:[{id:'pc1',name:'Fixture'}],periods:[{id:'period1',projectId:'pc1'}],
    movements:[{id:'m1',projectId:'pc1',periodId:'period1',amount:350,type:'expense'}]},
    payrollClosures:[{id:'c1',projectId:'p1',fingerprint:'fixture',status:'closed',totals:{net:750}}]});
const source=fs.readFileSync(path.resolve(__dirname,'../app.js'),'utf8');
const restoreSource=source.slice(source.indexOf('window.restoreSnapshot = async'),source.indexOf('async function _ensureSelectedAttendanceRange'));
function uiFixture(payload=dataset()){
    let paused=false,current=true;
    const context={expectedUid:A,expectedGeneration:1};
    const local={...dataset(),isLoadingSnapshots:false,pettyCash:{movements:[{id:'existing',amount:99}]},payrollClosures:[{id:'existing-closure'}]};
    const deps={
        window:{currentUser:{uid:A}},state:local,stateManager:{batchSetState:fn=>fn()},
        FirebaseService:{getSnapshot:jest.fn(async()=>({state:clone(payload)})),createSnapshot:jest.fn(async()=>'backup-id'),resetEntityUploadTrackers:jest.fn()},
        Notification:Object.fromEntries(['info','warning','error','success','clearAll'].map(k=>[k,jest.fn()])),
        captureVerifiedEntityContext:()=>context,isVerifiedEntityContextCurrent:c=>current&&c===context,
        SnapshotDiffModal:{show:jest.fn()},Modal:{confirm:jest.fn(async()=>true)},render:jest.fn(),logError:jest.fn(),translateError:e=>e.message,
        isDownloadPaused:()=>paused,pauseCloudDownload:jest.fn(()=>{paused=true;}),resumeCloudDownload:jest.fn(()=>{paused=false;}),
        markRestoreDownloadPause:jest.fn(),clearRestoreDownloadPause:jest.fn(),
        prepareRestoredState,validateRestorableState,sanitizeExportConfig:jest.fn(),invalidateAllStats:jest.fn(),buildAttendanceIndex:jest.fn(),
        Employee:class{constructor(e){Object.assign(this,e);}},Position:class{constructor(p){Object.assign(this,p);}},Leader:class{constructor(l){Object.assign(this,l);}},
        saveApplicationData:jest.fn(async()=>({localOk:true,cloudRequested:true,cloudEnqueueOk:true,operationId:'restore-fixture'})),
        drainMainSyncOutboxUntilEmpty:jest.fn(async()=>true),
        SYNC_PAUSE_ENABLED:true,isSyncPaused:()=>false,
        PettyCashStore:{loadLocal:jest.fn(async()=>clone(local.pettyCash)),enqueueRestored:jest.fn(async()=>({queued:0,skipped:0}))}
    };
    new Function(...Object.keys(deps),restoreSource)(...Object.values(deps));
    return {...deps,context,paused:()=>paused,changeSession:()=>{current=false;deps.window.currentUser={uid:'fixture-B'};},
        async restore(){await deps.window.restoreSnapshot('fixture');const show=deps.SnapshotDiffModal.show.mock.calls[0];if(show)await show[2].onRestore();}};
}
let db,seq=0,prior;
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();resetEntityScope();setProjectsEnabled(false);
    Object.assign(globalThis,{TextEncoder,TextDecoder,CompressionStream,DecompressionStream,ReadableStream});
    auth.currentUser={uid:A};globalThis.currentUser={uid:A};claimLocalOwnership(A);_testResetAuthGeneration();
    getDoc.mockReset();setDoc.mockReset().mockResolvedValue(undefined);
    prior=Object.fromEntries(['employees','positions','leaders','attendance','settings','isDataLoaded','useIndexedDB','_lastKnownCloudUpdatedAt','_outgoingConflictReviewPending'].map(k=>[k,state[k]]));
    Object.assign(state,{...dataset(),isDataLoaded:true,useIndexedDB:true,_lastKnownCloudUpdatedAt:0,_outgoingConflictReviewPending:false});
    globalThis._isApplyingRemoteData=false;syncFirebaseMirrorDebounced.discard?.();
    indexedDBService.saveState.mockResolvedValue(true);dataService.saveAll.mockReturnValue(false);
    db=new IndexedDBService('backup-audit454-'+(++seq));await db.init();
    for(const method of ['getAll','get','update','delete','clear','atomicMutate','replacePendingOutbox','commitEntityOutbox','clearOutboxForAuthTransition','acquireLease','renewLease','releaseLease','enqueueEntityOutbox']){
        indexedDBService[method].mockImplementation((...args)=>db[method](...args));
    }
});
afterEach(()=>{
    syncFirebaseMirrorDebounced.discard?.();db?.db?.close();jest.restoreAllMocks();
    Object.assign(state,prior);auth.currentUser=null;globalThis.currentUser=null;
    globalThis._isApplyingRemoteData=false;resetEntityScope();localStorage.clear();
});
async function createManifest(payload){
    setDoc.mockClear();
    const id=await FirebaseService.createSnapshot(payload,'pre-restore','pre-restore');
    const manifest=setDoc.mock.calls.map(c=>c[1]).find(v=>v?.metadata);
    expect(typeof id).toBe('string');expect(manifest).toBeTruthy();
    return {id,manifest:clone(manifest)};
}

describe('Happy paths: restore must remain useful',()=>{
    test('HP11: new inline snapshot returns exact Unicode and loan/payment data',async()=>{
        const original=dataset(),{id,manifest}=await createManifest(original);
        getDoc.mockResolvedValueOnce(snap(manifest));
        const recovered=(await FirebaseService.getSnapshot(id)).state;
        expect(recovered.employees).toEqual(original.employees);expect(recovered.attendance).toEqual(original.attendance);
    });
    test('HP12: valid compressed content respects a sufficient output budget',async()=>{
        const raw=JSON.stringify(dataset()),encoded=await gzipToBase64(raw);
        expect(await gunzipFromBase64(encoded,{maxOutputBytes:65536})).toBe(raw);
    });
    test('HP13: strict restore preserves leader, employee, project, loan and payment identities',()=>{
        const original=dataset(),before=clone(original);
        const prepared=prepareRestoredState(original,{now:2000,strict:true});
        expect(prepared.employees[0].loans).toEqual(before.employees[0].loans);
        expect(prepared.leaders[0]).toMatchObject(before.leaders[0]);
        expect(prepared.attendance['e1-'+date]).toMatchObject({projectId:'p1',hoursWorked:8});
        expect(original).toEqual(before);
    });
});

describe('H17: a purged or empty queue is not an operation receipt',()=>{
    test('EB31 H17: same-account purge after restore admission cannot prove cloud confirmation',async()=>{
        const context=captureVerifiedEntityContext();
        expect(context?.expectedUid).toBe(A);
        await db.update(OUTBOX,{kind:'settings',ownerUid:A,status:'pending',settings:{theme:'restore'},restoreOperationId:'restore-purged'});
        jest.spyOn(MainSyncStore,'flush').mockImplementationOnce(async()=>{await db.clear(OUTBOX);});
        // Proposed explicit operation-receipt option; ordinary generic queue drain remains separate.
        expect(await drainMainSyncOutboxUntilEmpty({requiredContext:context,requiredOperationId:'restore-purged',maxAttempts:1,delayMs:0})).toBe(false);
    });
    test('EB32 H17: an unknown restore operation cannot be confirmed by an already empty queue',async()=>{
        const context=captureVerifiedEntityContext();
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        expect(await drainMainSyncOutboxUntilEmpty({requiredContext:context,requiredOperationId:'never-admitted',maxAttempts:1,delayMs:0})).toBe(false);
    });
    test('EB33 H17: restore callback must forward the admitted operation identity to its verifier',async()=>{
        const f=uiFixture();await f.restore();
        expect(f.drainMainSyncOutboxUntilEmpty).toHaveBeenCalledWith(expect.objectContaining({requiredOperationId:'restore-fixture'}));
    });
});

describe('H18: complete multi-project recovery, not the active project only',()=>{
    test('EB34 H18: full restore admission covers two projects on the same date',async()=>{
        const multi=dataset();multi.employees.push({id:'e2',projectId:'p2'});
        // Both projects must exist in the durable catalogue before restore admission.
        await db.update('projects',{id:'p1',name:'Fixture P1',status:'active'});
        await db.update('projects',{id:'p2',name:'Fixture P2',status:'active'});
        multi.attendance['e2-'+date]={employeeId:'e2',date,projectId:'p2',hoursWorked:10,present:true};
        Object.assign(state,multi);setProjectsEnabled(true);replaceEntityScope({enabled:true,projectId:'p1',defaultProjectId:'p1'});
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        // Proposed explicit full-restore option. Do not disable ordinary scoped saves globally.
        const receipt=await saveApplicationData({immediate:true,skipValidation:true,awaitOutboxEnqueue:true,force:true,
            dateKeys:[date],restoreAllProjects:true,restoreOperationId:'multi-fixture'});
        expect(receipt?.localOk).toBe(true);
        const daily=(await db.getAll(OUTBOX)).filter(row=>row.kind==='daily');
        const admitted=daily.flatMap(row=>Object.values(row.records||{}));
        expect(admitted.map(r=>[r.employeeId,r.projectId,r.hoursWorked]).sort()).toEqual([['e1','p1',8],['e2','p2',10]]);
        expect(daily.every(row=>row.ownerUid===A)).toBe(true);
    });
    test('EB35 H18: ordinary single-project saves still exclude other projects',async()=>{
        const multi=dataset();multi.attendance['e2-'+date]={employeeId:'e2',date,projectId:'p2',hoursWorked:10,present:true};
        Object.assign(state,multi);setProjectsEnabled(true);replaceEntityScope({enabled:true,projectId:'p1',defaultProjectId:'p1'});
        jest.spyOn(MainSyncStore,'flush').mockResolvedValue(true);
        await saveApplicationData({immediate:true,skipValidation:true,awaitOutboxEnqueue:true,force:true,dateKeys:[date]});
        const daily=(await db.getAll(OUTBOX)).filter(row=>row.kind==='daily');
        expect(daily.flatMap(row=>Object.values(row.records||{}).map(r=>r.employeeId))).toEqual(['e1']);
    });
});

describe('H19-H20: unique immutable snapshots and content integrity',()=>{
    test('EB36 H19: concurrent creates at an identical clock tick return different snapshot IDs',async()=>{
        jest.spyOn(Date,'now').mockReturnValue(1780000000000);
        const a=dataset(),b=dataset();b.employees[0].name='Bna';
        const ids=await Promise.all([FirebaseService.createSnapshot(a,'pre-restore','pre-restore'),
            FirebaseService.createSnapshot(b,'pre-restore','pre-restore')]);
        expect(ids.every(id=>typeof id==='string'&&id.length>0)).toBe(true);
        expect(new Set(ids).size).toBe(2);
        expect(setDoc.mock.calls.filter(c=>c[1]?.metadata)).toHaveLength(2);
    });
    test('EB37 H20: a syntactically valid inline manifest with same-size changed content is rejected',async()=>{
        const {id,manifest}=await createManifest(dataset());
        expect(manifest.state.employees[0].name).toBe('Ana');
        manifest.state.employees[0].name='Eva'; // same byte length
        getDoc.mockResolvedValueOnce(snap(manifest));
        await expect(FirebaseService.getSnapshot(id)).rejects.toThrow();
    });
    test('EB38 H20: valid recompressed altered JSON must fail snapshot content verification',async()=>{
        const original=dataset();original.employees[0].notes='N'.repeat(810000);
        const {id,manifest}=await createManifest(original);
        expect(manifest.encoding).toBe('gzip-base64');
        const altered=JSON.parse(await gunzipFromBase64(manifest.compressedState));
        altered.employees[0].name='Eva';
        manifest.compressedState=await gzipToBase64(JSON.stringify(altered));
        getDoc.mockResolvedValueOnce(snap(manifest));
        await expect(FirebaseService.getSnapshot(id)).rejects.toThrow();
    });
});

describe('H21: bound decompression before materializing oversized output',()=>{
    test('EB39 H21: small configurable byte budget rejects larger valid output',async()=>{
        const raw='漢'.repeat(30000),encoded=await gzipToBase64(raw);
        // 90KB decoded vs 64KiB; safe bounded test, not a resource exhaustion attempt.
        await expect(gunzipFromBase64(encoded,{maxOutputBytes:65536})).rejects.toThrow();
    });
    test('EB40 H21: exact UTF-8 boundary is accepted and one byte below rejected',async()=>{
        const raw='ñ漢',encoded=await gzipToBase64(raw);
        expect(await gunzipFromBase64(encoded,{maxOutputBytes:5})).toBe(raw);
        await expect(gunzipFromBase64(encoded,{maxOutputBytes:4})).rejects.toThrow();
    });
});

describe('H22: financial fidelity and honest partial recovery',()=>{
    test('EB41 H22: snapshot roundtrip retains financial fixture including loan payment, petty cash and historical closure',async()=>{
        const original=financial(),{id,manifest}=await createManifest(original);
        getDoc.mockResolvedValueOnce(snap(manifest));
        const recovered=(await FirebaseService.getSnapshot(id)).state;
        expect(recovered.employees[0].loans).toEqual(original.employees[0].loans);
        expect(recovered.pettyCash.movements).toEqual(expect.arrayContaining([expect.objectContaining({id:'m1',amount:350})]));
        expect(recovered.payrollClosures).toEqual(original.payrollClosures);
        // This validates a supplied fixture, not completeness of the real backup collector.
    });
    test('EB42 H22: when financial data was not restored, explicitly identify affected modules instead of implying full recovery',async()=>{
        const f=uiFixture(financial());await f.restore();
        const cash=f.state.pettyCash?.movements?.some(m=>m.id==='m1'&&m.amount===350);
        const payroll=f.state.payrollClosures?.some(c=>c.id==='c1'&&c.totals?.net===750);
        if(!cash||!payroll){
            const notices=[...f.Notification.warning.mock.calls,...f.Notification.error.mock.calls].map(c=>String(c[0])).join(' ');
            if(!cash)expect(notices).toMatch(/caja chica/i);
            if(!payroll)expect(notices).toMatch(/n[oó]mina|cierres/i);
        }
        expect(f.Notification.success.mock.calls.some(c=>/sistema restaurado con [eé]xito|restauraci[oó]n completa/i.test(String(c[0])))).toBe(false);
    });
});

describe('H23: obsolete operation cannot strand the current interface',()=>{
    test('EB43 H23: session change while safety backup is pending clears its stale loading state without resuming another session',async()=>{
        const f=uiFixture();
        f.FirebaseService.createSnapshot.mockImplementationOnce(async()=>{f.changeSession();return 'backup-id';});
        await f.restore();
        expect(f.state.isLoadingSnapshots).toBe(false);expect(f.saveApplicationData).not.toHaveBeenCalled();
        expect(f.Notification.success).not.toHaveBeenCalled();expect(f.resumeCloudDownload).not.toHaveBeenCalled();
    });
    test('EB44 H23: session change during drain cannot leave the old restoration marked busy',async()=>{
        const f=uiFixture();
        f.drainMainSyncOutboxUntilEmpty.mockImplementationOnce(async()=>{f.changeSession();return true;});
        await f.restore();
        expect(f.state.isLoadingSnapshots).toBe(false);
        expect(f.Notification.success).not.toHaveBeenCalled();expect(f.resumeCloudDownload).not.toHaveBeenCalled();
    });
});
