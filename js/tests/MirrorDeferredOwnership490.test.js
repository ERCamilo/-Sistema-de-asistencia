import * as guards from '../modules/services/RemoteApplyGuard.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
beforeEach(()=>{jest.useFakeTimers();window._isApplyingRemoteData=false;});
afterEach(()=>{jest.useRealTimers();});
test('new mirror apply cancels previous timer without dropping its own guard',async()=>{
    const scope=guards.createLatestRemoteApply();
    const old=scope.begin(()=>true),persist=jest.fn();
    old.schedule(persist,500);
    const next=scope.begin(()=>true);
    jest.advanceTimersByTime(501);
    expect(persist).not.toHaveBeenCalled();
    expect(old.isCurrent()).toBe(false);
    expect(window._isApplyingRemoteData).toBe(true);
    next.finish();expect(window._isApplyingRemoteData).toBe(false);
});
test('old completion after cancellation cannot release the new lease or run followup',async()=>{
    const scope=guards.createLatestRemoteApply(),gate=deferred(),followup=jest.fn();
    const old=scope.begin(()=>true);
    old.schedule(async()=>{await gate.promise;if(old.isCurrent())followup();old.finish();},500);
    jest.advanceTimersByTime(500);
    const next=scope.begin(()=>true);
    gate.resolve();await gate.promise;await Promise.resolve();
    expect(followup).not.toHaveBeenCalled();
    expect(window._isApplyingRemoteData).toBe(true);
    next.finish();expect(window._isApplyingRemoteData).toBe(false);
});
test('invalid context at timer expiry skips persistence and releases only this lease',()=>{
    const scope=guards.createLatestRemoteApply(),persist=jest.fn(),other=guards.acquireRemoteApplyGuard();
    let current=true;
    const op=scope.begin(()=>current);
    op.schedule(persist,500);current=false;
    jest.advanceTimersByTime(501);
    expect(persist).not.toHaveBeenCalled();
    expect(window._isApplyingRemoteData).toBe(true);
    other();expect(window._isApplyingRemoteData).toBe(false);
});
test('auth cancellation releases abandoned work immediately and invalidates old callbacks',()=>{
    const scope=guards.createLatestRemoteApply();
    const op=scope.begin(()=>true);
    scope.cancel();expect(op.isCurrent()).toBe(false);
    expect(window._isApplyingRemoteData).toBe(false);
    const next=scope.begin(()=>true);op.finish();
    expect(next.isCurrent()).toBe(true);expect(window._isApplyingRemoteData).toBe(true);
    next.finish();
});
test('deferred rejection is contained and releases the lease',async()=>{
    const scope=guards.createLatestRemoteApply(),error=jest.fn();
    const op=scope.begin(()=>true);
    op.schedule(async()=>{throw Error('quota');},500,error);
    jest.advanceTimersByTime(500);
    for(let i=0;i<5;i++)await Promise.resolve();
    expect(error).toHaveBeenCalledWith(expect.any(Error));
    expect(window._isApplyingRemoteData).toBe(false);
});

function actualMirrorHarness(){
    const source=require('fs').readFileSync('js/app.js','utf8');
    const start=source.indexOf('async function applyRemoteData()');
    const code=source.slice(start,source.indexOf('} // ← cierra applyRemoteData()',start))+'}';
    let pauseRevision=0,restoreActive=false,authCurrent=true;
    const epoch={value:0};
    const state={employees:[],positions:[],leaders:[],settings:{schemaVersion:1}};
    const scope=guards.createLatestRemoteApply();
    const fx={
        sanitizeExportConfig:jest.fn(),getDownloadPauseRevision:()=>pauseRevision,
        stampDatasetEpochOptions:()=>({__datasetEpochRef:epoch,__datasetEpoch:epoch.value}),
        _isCurrentAuthCallback:()=>authCurrent,isDownloadPaused:()=>false,isLocalDataWipeInProgress:()=>false,
        isDetachedRestoreSyncBlocked:()=>false,isDatasetMutationIsolationInProgress:()=>false,
        mirrorOperations:scope,state,loadAndMigrateEmployees:jest.fn(async({remoteData})=>remoteData),
        FirebaseService:{},debug:{log:jest.fn()},
        indexedDBService:{withRemoteRestoreProjection:jest.fn(async(_fields,apply,{isCurrent})=>{
            if(!isCurrent())throw Error('stale');
            apply({active:restoreActive,settingsProtected:false,settings:(_local,remote)=>remote});
        })},
        projectIncomingMirrorRoster:(_projection,_local,incoming)=>incoming,isMergedAway:()=>false,
        stateManager:{batchSetState:fn=>fn()},applyIconSet:jest.fn(),sanitizePositions:jest.fn(()=>false),
        invalidateAllStats:jest.fn(),saveToIndexedDB:jest.fn(async()=>true),
        purgeMergedPositionsFromLocalStore:jest.fn(async()=>0),validateDataIntegrity:jest.fn(async()=>1),
        recordSanitizeRound:jest.fn(n=>n>0),saveApplicationData:jest.fn(),
        getProjectReconciliationSnapshot:()=>({employeeRows:[]}),refreshProjectReconciliationSnapshot:jest.fn(async()=>{}),
        isInitialLoad:false,render:jest.fn(),_checkSanitizationCloudSyncPrompt:jest.fn()
    };
    const apply=(id)=>new Function(...Object.keys(fx),'remoteData',code+'\nreturn applyRemoteData();')(...Object.values(fx),{
        employees:[{id}],positions:[],leaders:[],settings:{schemaVersion:1},schemaVersion:1
    });
    return {fx,state,scope,apply,epoch,pause:()=>pauseRevision++,setRestore:v=>restoreActive=v,invalidate:()=>authCurrent=false};
}
async function microtasks(){for(let i=0;i<20;i++)await Promise.resolve();}
test('actual mirror cancels earlier deferred persist when a newer snapshot applies',async()=>{
    const h=actualMirrorHarness();
    try{
        await h.apply('old');
        const pending=deferred();
        h.fx.loadAndMigrateEmployees.mockImplementationOnce(async({remoteData})=>{await pending.promise;return remoteData;});
        const next=h.apply('new');
        jest.advanceTimersByTime(501);
        expect(h.fx.saveToIndexedDB).not.toHaveBeenCalled();
        expect(window._isApplyingRemoteData).toBe(true);
        pending.resolve();await next;
        expect(h.state.employees).toEqual([{id:'new'}]);
        jest.advanceTimersByTime(501);await microtasks();
        expect(h.fx.saveToIndexedDB).toHaveBeenCalledTimes(1);
        expect(h.fx.validateDataIntegrity).toHaveBeenCalledTimes(1);
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{h.scope.cancel();}
});
test('actual mirror skips expired pause or dataset timer',async()=>{
    const h=actualMirrorHarness();
    try{
        await h.apply('old');h.pause();
        jest.advanceTimersByTime(501);await microtasks();
        expect(h.fx.saveToIndexedDB).not.toHaveBeenCalled();
        expect(window._isApplyingRemoteData).toBe(false);
        await h.apply('new');h.epoch.value++;
        jest.advanceTimersByTime(501);await microtasks();
        expect(h.fx.saveToIndexedDB).not.toHaveBeenCalled();
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{h.scope.cancel();}
});
test('actual mirror rechecks newly admitted restore and skips destructive followup',async()=>{
    const h=actualMirrorHarness();
    try{
        await h.apply('a');h.setRestore(true);
        jest.advanceTimersByTime(501);await microtasks();
        expect(h.fx.saveToIndexedDB).toHaveBeenCalledTimes(1);
        expect(h.fx.purgeMergedPositionsFromLocalStore).not.toHaveBeenCalled();
        expect(h.fx.validateDataIntegrity).not.toHaveBeenCalled();
        expect(h.fx.saveApplicationData).not.toHaveBeenCalled();
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{h.scope.cancel();}
});
test('actual mirror never sanitizes or pushes if durable save fails',async()=>{
    const h=actualMirrorHarness();
    try{
        h.fx.saveToIndexedDB.mockResolvedValueOnce(false);
        await h.apply('a');jest.advanceTimersByTime(501);await microtasks();
        expect(h.fx.purgeMergedPositionsFromLocalStore).not.toHaveBeenCalled();
        expect(h.fx.validateDataIntegrity).not.toHaveBeenCalled();
        expect(h.fx.saveApplicationData).not.toHaveBeenCalled();
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{h.scope.cancel();}
});
test('actual mirror checks admission after the asynchronous purge before validation',async()=>{
    const h=actualMirrorHarness();
    try{
        h.fx.purgeMergedPositionsFromLocalStore.mockImplementationOnce(async()=>{h.setRestore(true);return 0;});
        await h.apply('a');jest.advanceTimersByTime(501);await microtasks();
        expect(h.fx.purgeMergedPositionsFromLocalStore).toHaveBeenCalled();
        expect(h.fx.validateDataIntegrity).not.toHaveBeenCalled();
        expect(h.fx.saveApplicationData).not.toHaveBeenCalled();
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{h.scope.cancel();}
});
