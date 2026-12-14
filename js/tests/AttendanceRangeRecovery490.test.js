import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {createAttendanceRangeLoader} from '../modules/services/AttendanceRangeLoader.js';
import {mergeAttendanceRecords} from '../modules/features/attendance/AttendanceMerge.js';
if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const uid='range-A', day='2026-12-01', key=id=>id+'-'+day;
const r=(id,hours,updatedAt=100)=>({key:key(id),employeeId:id,date:day,projectId:'p1',hoursWorked:hours,updatedAt});
let db,n=0;
beforeEach(async()=>{localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);db=new IndexedDBService('range490-'+(++n));await db.init();});
afterEach(()=>{db.db?.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});
const merge=(stored,incoming)=>({...mergeAttendanceRecords(stored?{[incoming.key]:stored}:{},{[incoming.key]:incoming})[incoming.key],lastAccessed:Math.max(stored?.lastAccessed||0,incoming.lastAccessed||0),...(stored?.recoveryProtected?{recoveryProtected:true}:{})});
function harness(local,remote,overrides={}){
    let memory=local;
    const deps={fetchRange:async()=>remote,readAttendance:()=>memory,writeAttendance:jest.fn(next=>{memory=next;}),
        persistRecords:records=>db.mergeAttendanceRange(records,merge,()=>true,{startDate:day,endDate:day}),
        publishCommitted:async (result,startDate,endDate)=>db.withRemoteRestoreProjection(['attendance'],p=>{
            const current=Object.fromEntries(Object.entries(memory).filter(([k])=>!result.suppressedKeys.includes(k)));
            deps.writeAttendance(p.attendance(current,Object.fromEntries(result.records.map(row=>[row.key,row])),mergeAttendanceRecords,{startDate,endDate}));
        }),onApplied:jest.fn(),now:()=>500,...overrides};
    return {deps,loader:createAttendanceRangeLoader(deps),read:()=>memory};
}
async function admit(records,owner=uid,service=db){return service.enqueueRestoreBatch([{kind:'daily',dateKey:day,scope:{enabled:false},records}],owner,'range-restore');}
test('range keeps durable original and omits withheld candidate, accepts independent zero',async()=>{
    const original={...r('a',8),recoveryProtected:true};
    await db.update('attendance',original);
    await admit({[key('a')]:r('a',2,200),[key('missing')]:r('missing',4,200)});
    const h=harness({[key('a')]:r('a',2,200),[key('missing')]:r('missing',4,200)},{[key('a')]:r('a',0,300),[key('safe')]:r('safe',0,300)});
    await h.loader.ensureRange(day,day);
    expect(h.read()[key('a')]).toEqual(original);
    expect(h.read()[key('missing')]).toBeUndefined();
    expect(h.read()[key('safe')].hoursWorked).toBe(0);
    expect(await db.get('attendance',key('a'))).toEqual(original);
    expect(await db.get('attendance',key('missing'))).toBeUndefined();
});
test('range does not publish memory if durable commit fails',async()=>{
    const original=r('a',8),h=harness({[key('a')]:original},{[key('a')]:r('a',3,300)},{persistRecords:async()=>{throw Error('quota');}});
    await expect(h.loader.ensureRange(day,day)).rejects.toThrow('quota');
    expect(h.read()[key('a')]).toEqual(original);expect(h.deps.writeAttendance).not.toHaveBeenCalled();expect(h.deps.onApplied).not.toHaveBeenCalled();
});
test('a late durable edit wins over earlier fetched history',async()=>{
    const newer={...r('a',9,500),recoveryProtected:true};await db.update('attendance',newer);
    const h=harness({}, {[key('a')]:r('a',3,300)});
    await h.loader.ensureRange(day,day);
    expect(h.read()[key('a')]).toMatchObject({hoursWorked:9,recoveryProtected:true});
    expect(await db.get('attendance',key('a'))).toMatchObject({hoursWorked:9,recoveryProtected:true});
});
test('restore admitted from a second connection between fetch and write wins',async()=>{
    const original=r('a',8);await db.update('attendance',original);
    const peer=new IndexedDBService(db.dbName);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();await admit({[key('a')]:r('a',2,200)},uid,peer);});
    try{const h=harness({}, {[key('a')]:r('a',1,300)});await h.loader.ensureRange(day,day);expect(h.read()[key('a')]).toEqual(original);}
    finally{peer.db.close();}
});
test('context cancellation while fetch is pending rejects without writes or success',async()=>{
    let release,current=true;const pending=new Promise(resolve=>{release=resolve;});
    const persistRecords=jest.fn(),h=harness({}, {}, {fetchRange:()=>pending,persistRecords,isCurrent:()=>current});
    const request=h.loader.ensureRange(day,day);current=false;release({[key('a')]:r('a',4)});
    await expect(request).rejects.toThrow();expect(persistRecords).not.toHaveBeenCalled();expect(h.deps.onApplied).not.toHaveBeenCalled();
});

function actualRangeHarness(initial,remote){
    const source=require('fs').readFileSync('js/modules/services/PersistenceService.js','utf8');
    const start=source.indexOf('let _attendanceRangeLoaderKey;');
    const code=source.slice(start,source.indexOf('/** Ensures an explicit date range',start));
    const {captureWriterAuth}=require('../modules/services/WriterAuthContext.js');
    const {getLocalOwnerUid}=require('../modules/services/LocalDataOwner.js');
    const pause=require('../modules/services/SyncPauseService.js');
    const state={attendance:initial},scope={enabled:true,projectId:'p1'};
    const dependencies={state,indexedDBService:db,FirebaseService:{getAttendanceRange:jest.fn(async()=>remote)},
        _datasetEpochRef:{value:0},captureWriterAuth,getLocalOwnerUid,peekEntityScope:()=>scope,
        isDownloadPaused:pause.isDownloadPaused,getDownloadPauseRevision:pause.getDownloadPauseRevision,
        isDetachedRestoreSyncBlocked:()=>false,isDatasetMutationIsolationInProgress:()=>false,isLocalDataWipeInProgress:()=>false,
        createAttendanceRangeLoader,mergeAttendanceRecords,stateManager:{silentSetState:patch=>Object.assign(state,patch)},
        attendanceDateForRecord:(k,r)=>r.date||k.slice(-10),invalidateAllStats:jest.fn(),buildAttendanceIndex:jest.fn()};
    const getLoader=new Function(...Object.keys(dependencies),code+'\nreturn _getAttendanceRangeLoader;')(...Object.values(dependencies));
    return {state,scope,pause,dependencies,getLoader};
}
test('actual persistence range path rejects a pending candidate and counts only published records',async()=>{
    const original=r('a',8),missing=r('missing',4,200);
    await db.update('attendance',original);
    await admit({[key('a')]:r('a',2,200),[key('missing')]:missing});
    const h=actualRangeHarness({[key('missing')]:missing},{[key('a')]:r('a',0,300),[key('safe')]:r('safe',0,300)});
    const result=await h.getLoader().ensureRange(day,day);
    expect(result).toEqual({count:2,dateKeys:[day]});
    expect(h.state.attendance[key('a')]).toEqual(original);
    expect(h.state.attendance[key('missing')]).toBeUndefined();
    expect(h.state.attendance[key('safe')].hoursWorked).toBe(0);
});
test('actual range uses local history during pause; pause-resume invalidates an in-flight read',async()=>{
    const original=r('a',8);await db.update('attendance',original);
    const h=actualRangeHarness({}, {[key('a')]:r('a',1,300)});
    await h.pause.pauseCloudDownload('fixture');
    await h.getLoader().ensureRange(day,day);
    expect(h.state.attendance[key('a')].hoursWorked).toBe(8);
    expect(h.dependencies.FirebaseService.getAttendanceRange).not.toHaveBeenCalled();
    await h.pause.resumeCloudDownload();
    let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
    h.dependencies.FirebaseService.getAttendanceRange.mockImplementationOnce(async()=>{entered();await gate;return {[key('a')]:r('a',1,300)};});
    const request=h.getLoader().ensureRange(day,day);
    await started;await h.pause.pauseCloudDownload('fixture');await h.pause.resumeCloudDownload();release();
    await expect(request).rejects.toMatchObject({code:'stale-session'});
    expect(h.state.attendance[key('a')].hoursWorked).toBe(8);
});
test('actual range rejects auth ABA and owner mismatch without publishing another account data',async()=>{
    const h=actualRangeHarness({}, {});
    let release,entered;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
    h.dependencies.FirebaseService.getAttendanceRange.mockImplementationOnce(async()=>{entered();await gate;return {[key('a')]:r('a',1,300)};});
    const request=h.getLoader().ensureRange(day,day);
    await started;auth.currentUser={uid:'B'};auth.currentUser={uid};release();
    await expect(request).rejects.toMatchObject({code:'stale-session'});expect(h.state.attendance).toEqual({});
    auth.currentUser={uid:'B'};
    await expect(h.getLoader().ensureRange(day,day)).rejects.toMatchObject({code:'stale-session'});
    expect(h.state.attendance).toEqual({});
});
test('actual signed-out range can still read owned local history without a cloud query',async()=>{
    auth.currentUser=null;
    await db.update('attendance',r('a',8));
    const h=actualRangeHarness({}, {[key('a')]:r('a',1,300)});
    await h.getLoader().ensureRange(day,day);
    expect(h.state.attendance[key('a')].hoursWorked).toBe(8);
    expect(h.dependencies.FirebaseService.getAttendanceRange).not.toHaveBeenCalled();
});
test('actual range reprojection catches a restore admitted after durable commit but before memory publication',async()=>{
    const old=r('a',8),remote=r('a',1,300);
    await db.update('attendance',old);
    const h=actualRangeHarness({}, {[key('a')]:remote});
    const real=db.mergeAttendanceRange.bind(db);
    jest.spyOn(db,'mergeAttendanceRange').mockImplementationOnce(async(...args)=>{
        const result=await real(...args);
        const peer=new IndexedDBService(db.dbName);await peer.init();
        try {
            // Durable original changes with recovery before publication.
            await peer.update('attendance',old);
            await admit({[key('a')]:r('a',2,200)},uid,peer);
        } finally {peer.db.close();}
        return result;
    });
    await h.getLoader().ensureRange(day,day);
    expect(h.state.attendance[key('a')]).toEqual(old);
    expect(await db.get('attendance',key('a'))).toEqual(old);
});
test('actual range transaction abort on serialization failure leaves all original records and memory intact',async()=>{
    const a=r('a',8),b=r('b',9);
    await db.update('attendance',a);await db.update('attendance',b);
    const h=actualRangeHarness({[key('a')]:a,[key('b')]:b},{[key('a')]:r('a',1,300),[key('b')]:r('b',2,300)});
    const serialize=db._serializeForIDB.bind(db);
    jest.spyOn(db,'_serializeForIDB').mockImplementation(row=>{if(row.key===key('b'))throw Error('quota fixture');return serialize(row);});
    await expect(h.getLoader().ensureRange(day,day)).rejects.toThrow('quota fixture');
    expect(await db.get('attendance',key('a'))).toEqual(a);
    expect(await db.get('attendance',key('b'))).toEqual(b);
    expect(h.state.attendance).toEqual({[key('a')]:a,[key('b')]:b});
    expect(h.dependencies.buildAttendanceIndex).not.toHaveBeenCalled();
});
