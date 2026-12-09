import fs from 'fs';
import path from 'path';
import { drainMainSyncOutboxUntilEmpty } from '../modules/services/PersistenceService.js';
import {validateRestorableState} from '../modules/services/RestorePrepare.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';

const source=fs.readFileSync(path.resolve(__dirname,'../app.js'),'utf8');
const restoreSource=source.slice(source.indexOf('window.restoreSnapshot = async'),source.indexOf('async function _ensureSelectedAttendanceRange'));
const detachedSource=source.match(/async function uploadDetachedRestoreToAccount\(\) \{[\s\S]*?\n\}/)[0];
function fixture(receipt={localOk:true,cloudRequested:true,cloudEnqueueOk:true,operationId:"restore-fixture"},{drained=true,manualPause=false}={}){
    let paused=manualPause,current=true;
    const context={expectedUid:'fixture-A',expectedGeneration:1};
    const state={employees:[],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}};
    const prepared={employees:[{id:'fixture-e'}],positions:[],leaders:[],attendance:{},dateKeys:['2026-01-01']};
    const deps={
        window:{currentUser:{uid:'fixture-A'}},
        state, stateManager:{batchSetState:fn=>fn()},
        FirebaseService:{getSnapshot:jest.fn(async()=>({state:prepared})),createSnapshot:jest.fn(async()=>'snapshot-backup'),resetEntityUploadTrackers:jest.fn()},
        Notification:Object.fromEntries(['info','warning','error','success','clearAll'].map(k=>[k,jest.fn()])),
        captureVerifiedEntityContext:()=>context,isVerifiedEntityContextCurrent:c=>current&&c===context,
        SnapshotDiffModal:{show:jest.fn()},
        Modal:{confirm:jest.fn(async()=>true)},render:jest.fn(),logError:jest.fn(),translateError:e=>e.message,
        isDownloadPaused:()=>paused, pauseCloudDownload:jest.fn(()=>{paused=true;}),resumeCloudDownload:jest.fn(()=>{paused=false;}),
        markRestoreDownloadPause:jest.fn(),clearRestoreDownloadPause:jest.fn(),
        prepareRestoredState:()=>prepared,validateRestorableState, sanitizeExportConfig:jest.fn(),invalidateAllStats:jest.fn(),buildAttendanceIndex:jest.fn(),
        Employee:class{constructor(e){Object.assign(this,e);}},Position:class{},Leader:class{},
        saveApplicationData:jest.fn(async()=>receipt),
        drainMainSyncOutboxUntilEmpty:jest.fn(async()=>drained),
        SYNC_PAUSE_ENABLED:true,isSyncPaused:()=>false,
        PettyCashStore:{loadLocal:jest.fn(async()=>({})),enqueueRestored:jest.fn(async()=>{})}
    };
    new Function(...Object.keys(deps),restoreSource)(...Object.values(deps));
    const uploadDetached=new Function(...Object.keys(deps),detachedSource+'\nreturn uploadDetachedRestoreToAccount;')(...Object.values(deps));
    return {...deps,context,changeSession:()=>{current=false;},paused:()=>paused,uploadDetached,
        restore:async()=>{await deps.window.restoreSnapshot('fixture-snapshot');const show=deps.SnapshotDiffModal.show.mock.calls[0];if(show)await show[2].onRestore();}};
}

test.each([
    ['local failure',{localOk:false,cloudRequested:false,cloudEnqueueOk:false}],
    ['partial admission',{localOk:true,cloudRequested:true,cloudEnqueueOk:false}],
    ['not attempted',{localOk:true,cloudRequested:false,cloudEnqueueOk:false}],
    ['missing receipt',undefined]
])('F02.5a snapshot %s cannot drain or announce success',async(_,receipt)=>{
    const f=fixture(receipt);
    if(receipt===undefined)f.saveApplicationData.mockResolvedValue(undefined);
    await f.restore();
    expect(f.drainMainSyncOutboxUntilEmpty).not.toHaveBeenCalled();
    expect(f.Notification.success).not.toHaveBeenCalled();
    expect(f.paused()).toBe(true);
    expect(f.clearRestoreDownloadPause).toHaveBeenCalled();
    expect(f.clearRestoreDownloadPause.mock.invocationCallOrder[0]).toBeLessThan(f.saveApplicationData.mock.invocationCallOrder[0]);
});
test.each([true,false])('F02.5a valid receipt only resumes and confirms when drain succeeds (%s)',async drained=>{
    const f=fixture(undefined,{drained});
    await f.restore();
    expect(f.drainMainSyncOutboxUntilEmpty).toHaveBeenCalledWith(expect.objectContaining({requiredContext:f.context}));
    expect(f.Notification.success).toHaveBeenCalledTimes(drained?1:0);
    expect(f.paused()).toBe(!drained);
});
test('F02.5a successful restoration preserves a pre-existing manual pause',async()=>{
    const f=fixture(undefined,{manualPause:true});
    await f.restore();
    expect(f.Notification.success).toHaveBeenCalledTimes(1);
    expect(f.resumeCloudDownload).not.toHaveBeenCalled();
    expect(f.paused()).toBe(true);
});
test('F02.5a snapshot fetched for obsolete login never opens comparison',async()=>{
    const f=fixture();
    f.FirebaseService.getSnapshot.mockImplementationOnce(async()=>{f.changeSession();return {state:{}};});
    await f.restore();
    expect(f.SnapshotDiffModal.show).not.toHaveBeenCalled();
    expect(f.saveApplicationData).not.toHaveBeenCalled();
});
test('F02.5a session changes while comparison is open: no backup or local mutation',async()=>{
    const f=fixture();
    await f.window.restoreSnapshot('fixture');
    f.changeSession();
    await f.SnapshotDiffModal.show.mock.calls[0][2].onRestore();
    expect(f.FirebaseService.createSnapshot).not.toHaveBeenCalled();
    expect(f.saveApplicationData).not.toHaveBeenCalled();
});
test.each([
    [{localOk:true,cloudRequested:true,cloudEnqueueOk:false},true],
    [{localOk:true,cloudRequested:true,cloudEnqueueOk:true,operationId:"restore-fixture"},false]
])('F02.5a detached restore does not proceed to petty cash on incomplete main receipt/drain',async(receipt,drained)=>{
    const f=fixture(receipt,{drained});
    expect(await f.uploadDetached()).toEqual({ok:false});
    expect(f.PettyCashStore.enqueueRestored).not.toHaveBeenCalled();
});
test('F02.5a empty queue after switching accounts is not confirmation of original restore',async()=>{
    globalThis.currentUser={uid:'fixture-A'};
    localStorage.setItem('asistencia_local_owner_uid','fixture-A');
    const flush=jest.spyOn(MainSyncStore,'flush').mockResolvedValue();
    const status=jest.spyOn(MainSyncStore,'getQueueStatus').mockImplementation(async()=>{
        globalThis.currentUser={uid:'fixture-B'};
        localStorage.setItem('asistencia_local_owner_uid','fixture-B');
        return {verified:true,pending:0,dead:0};
    });
    try{expect(await drainMainSyncOutboxUntilEmpty({requiredContext:{expectedUid:'fixture-A'},maxAttempts:1})).toBe(false);}
    finally{flush.mockRestore();status.mockRestore();globalThis.currentUser=null;localStorage.removeItem('asistencia_local_owner_uid');}
});

test('F02.5d absent backup receipt requires explicit confirmation before mutation',async()=>{
    const f=fixture();
    f.FirebaseService.createSnapshot.mockResolvedValue(undefined);
    f.Modal.confirm.mockResolvedValue(false);
    await f.restore();
    expect(f.Modal.confirm).toHaveBeenCalledTimes(1);
    expect(f.saveApplicationData).not.toHaveBeenCalled();
    expect(f.Notification.success).not.toHaveBeenCalled();
});
test('F02.5d invalid payload must not modify state or create backup',async()=>{
    const f=fixture();
    f.FirebaseService.getSnapshot.mockResolvedValue({state:{employees:[]}});
    await f.restore();
    expect(f.SnapshotDiffModal.show).not.toHaveBeenCalled();
    expect(f.saveApplicationData).not.toHaveBeenCalled();
});

test('F02.5d obsolete restore completion cannot announce success or resume another session',async()=>{
    const f=fixture();
    f.drainMainSyncOutboxUntilEmpty.mockImplementationOnce(async()=>{f.changeSession();return true;});
    await f.restore();
    expect(f.Notification.success).not.toHaveBeenCalled();
    expect(f.resumeCloudDownload).not.toHaveBeenCalled();
});
