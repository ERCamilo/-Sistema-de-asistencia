import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {mergeAttendanceRecords} from '../modules/features/attendance/AttendanceMerge.js';
if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const A='projection-owner', date='2026-12-01', otherDate='2026-12-02';
const key=(id,d=date)=>id+'-'+d;
const record=(id,hoursWorked,updatedAt=100,d=date)=>({employeeId:id,date:d,projectId:'p1',hoursWorked,updatedAt});
let db,serial=0;
beforeEach(async()=>{
    localStorage.clear();auth.currentUser={uid:A};claimLocalOwnership(A);
    db=new IndexedDBService('attendance-projection490-'+(++serial));await db.init();
});
afterEach(()=>{db.db?.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});
const admit=(records,owner=A)=>db.enqueueRestoreBatch([{kind:'daily',dateKey:date,scope:{enabled:false},records}],owner,'fixture-restore');
test('restore projection keeps original durable attendance, excludes missing candidate and accepts independent update',async()=>{
    const original=record('a',8),candidate=record('a',2,200),missing=record('missing',4,200);
    await db.update('attendance',{...original,key:key('a')});
    await admit({[key('a')]:candidate,[key('missing')]:missing});
    const local={[key('a')]:candidate,[key('missing')]:missing,[key('old',otherDate)]:record('old',9,100,otherDate)};
    const incoming={[key('a')]:record('a',0,300),[key('missing')]:record('missing',7,300),[key('safe')]:record('safe',0,300)};
    await db.withRemoteRestoreProjection(['attendance'],p=>{
        const result=p.attendance(local,incoming,mergeAttendanceRecords,{startDate:date,endDate:date});
        expect(result).toEqual({[key('a')]:{...original,key:key('a')},[key('safe')]:incoming[key('safe')],[key('old',otherDate)]:local[key('old',otherDate)]});
    });
    expect(await db.get('attendance',key('a'))).toEqual({...original,key:key('a')});
});
test('protected legacy alias is recovered by employee/date identity without introducing candidate or duplicate',async()=>{
    const original=record('a',8);await db.update('attendance',{...original,key:'legacy-a'});
    await admit({[key('a')]:record('a',2,200)});
    await db.withRemoteRestoreProjection(['attendance'],p=>{
        expect(p.attendance({[key('a')]:record('a',2)}, {[key('a')]:record('a',3,300)},mergeAttendanceRecords,{startDate:date,endDate:date}))
            .toEqual({'legacy-a':{...original,key:'legacy-a'}});
    });
});
test('projection of one date does not load unrelated protected history into memory',async()=>{
    await db.update('attendance',{...record('old',8,100,otherDate),key:key('old',otherDate)});
    await db.enqueueRestoreBatch([{kind:'daily',dateKey:otherDate,scope:{enabled:false},records:{[key('old',otherDate)]:record('old',2,200,otherDate)}}],A,'other-restore');
    await db.withRemoteRestoreProjection(['attendance'],p=>{
        const fresh=record('a',0,300);
        expect(p.attendance({}, {[key('a')]:fresh},mergeAttendanceRecords,{startDate:date,endDate:date})).toEqual({[key('a')]:fresh});
    });
});
test('foreign restore does not shield current account; explicit zero remains valid',async()=>{
    await admit({[key('a')]:record('a',2,200)},'other-owner');
    await db.withRemoteRestoreProjection(['attendance'],p=>{
        expect(p.attendance({[key('a')]:record('a',8)}, {[key('a')]:record('a',0,300)},mergeAttendanceRecords,{startDate:date,endDate:date})).toEqual({[key('a')]:record('a',0,300)});
    });
});
test('range invalidation during init prevents application',async()=>{
    let current=true;const init=db.init.bind(db),apply=jest.fn();
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();current=false;});
    await expect(db.withRemoteRestoreProjection(['attendance'],apply,{isCurrent:()=>current})).rejects.toMatchObject({code:'stale-session'});
    expect(apply).not.toHaveBeenCalled();
});

function zonalHarness(initial){
    const fs=require('fs');
    const source=fs.readFileSync('js/app.js','utf8');
    const start=source.indexOf('window.updateAttendanceSubscription = function () {');
    const body=source.slice(start,source.indexOf('// Iniciar primera suscripción',start));
    const state={attendance:initial,selectedDate:new Date(2026,11,1,12),activeTab:'attendance',viewMode:'day'};
    const subscriptions=[];
    const context={pauseRevision:0,epoch:{value:0}};
    const window={_attendanceBatchedSaver:{add:jest.fn(),isActive:true},updateEmployeeRow:jest.fn()};
    const dependencies={
        window,state,indexedDBService:db,mergeAttendanceRecords,
        FirebaseService:{subscribeToAttendanceZonal:options=>{const unsub=jest.fn();subscriptions.push({options,unsub});return unsub;}},
        _isCurrentAuthCallback:()=>true,isDownloadPaused:()=>false,isLocalDataWipeInProgress:()=>false,isDetachedRestoreSyncBlocked:()=>false,
        getDateKey:d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'),
        acquireRemoteApplyGuard:()=>jest.fn(),getDownloadPauseRevision:()=>context.pauseRevision,
        stampDatasetEpochOptions:()=>({__datasetEpochRef:context.epoch,__datasetEpoch:context.epoch.value}),
        getLocalOwnerUid:()=>A,peekEntityScope:()=>({projectId:'p1'}),projectContext:{selectionRequest:0},
        isDatasetMutationIsolationInProgress:()=>false,validateDataIntegrity:jest.fn(async()=>0),debug:{log:jest.fn()},
        invalidateAllStats:jest.fn(),buildAttendanceIndex:jest.fn(),invalidateEmployeeStats:jest.fn(),render:jest.fn(),isInitialLoad:false
    };
    new Function(...Object.keys(dependencies),body)(...Object.values(dependencies));
    window.updateAttendanceSubscription();
    return {state,window,subscriptions,dependencies,context};
}
test('actual zonal initial and modified callbacks preserve the durable original and do not sanitize while recovery is active',async()=>{
    const original=record('a',8),candidate=record('a',2,200),missing=record('missing',5,200);
    await db.update('attendance',{...original,key:key('a')});
    await admit({[key('a')]:candidate,[key('missing')]:missing});
    const h=zonalHarness({[key('a')]:candidate,[key('missing')]:missing});
    const cb=h.subscriptions[0].options;
    await cb.onInitialLoad({[key('a')]:record('a',0,300),[key('safe')]:record('safe',4,300)});
    expect(h.state.attendance[key('a')].hoursWorked).toBe(8);
    expect(h.state.attendance[key('missing')]).toBeUndefined();
    expect(h.state.attendance[key('safe')].hoursWorked).toBe(4);
    expect(h.dependencies.validateDataIntegrity).not.toHaveBeenCalled();
    expect(h.dependencies.buildAttendanceIndex).toHaveBeenCalledWith();
    await cb.onModified(date,{[key('a')]:record('a',1,400),[key('safe')]:record('safe',0,400)});
    expect(h.state.attendance[key('a')].hoursWorked).toBe(8);
    expect(h.state.attendance[key('safe')].hoursWorked).toBe(0);
    expect(h.dependencies.buildAttendanceIndex).toHaveBeenCalledWith(date);
    expect(h.window.updateEmployeeRow).toHaveBeenCalledWith('a');
    expect(h.window._attendanceBatchedSaver.add).toHaveBeenCalledWith(date,{isCurrent:expect.any(Function)});
});
test('actual zonal subscription keeps same range active and discards obsolete callbacks including a projection in flight',async()=>{
    const h=zonalHarness({});
    const first=h.subscriptions[0],old=first.options;
    h.window.updateAttendanceSubscription();
    expect(h.subscriptions).toHaveLength(1);
    expect(first.unsub).not.toHaveBeenCalled();
    let release,entered;
    const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{entered=resolve;});
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();entered();await gate;});
    const pending=old.onModified(date,{[key('a')]:record('a',8)});
    await started;
    h.state.selectedDate=new Date(2027,2,1,12);
    h.window.updateAttendanceSubscription();
    expect(first.unsub).toHaveBeenCalledTimes(1);
    release();await pending;
    await old.onInitialLoad({[key('a')]:record('a',9)});
    expect(h.state.attendance).toEqual({});
    expect(h.window._attendanceBatchedSaver.add).not.toHaveBeenCalled();
    expect(h.subscriptions).toHaveLength(2);
});
test('admission in a second IDB connection before projection wins over a newer remote attendance',async()=>{
    const original=record('a',8),candidate=record('a',2,200);
    await db.update('attendance',{...original,key:key('a')});
    const peer=new IndexedDBService(db.dbName);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{
        await init();
        await peer.enqueueRestoreBatch([{kind:'daily',dateKey:date,scope:{enabled:false},records:{[key('a')]:candidate}}],A,'cross-tab');
    });
    try{
        await db.withRemoteRestoreProjection(['attendance'],p=>{
            expect(p.attendance({}, {[key('a')]:record('a',1,300)},mergeAttendanceRecords,{startDate:date,endDate:date}))
                .toEqual({[key('a')]:{...original,key:key('a')}});
        });
    }finally{peer.db.close();}
});
test('zonal projection ordinary path still accepts a legitimate zero-hour edit and retains unrelated attendance',async()=>{
    const previous=record('a',8),unrelated=record('old',6,100,otherDate);
    const h=zonalHarness({[key('a')]:previous,[key('old',otherDate)]:unrelated});
    await h.subscriptions[0].options.onModified(date,{[key('a')]:record('a',0,300)});
    expect(h.state.attendance).toEqual({[key('a')]:record('a',0,300),[key('old',otherDate)]:unrelated});
    expect(h.dependencies.buildAttendanceIndex).toHaveBeenCalledWith(date);
});

test('actual zonal queued write is invalidated by pause ABA, epoch or project selection',async()=>{
    const h=zonalHarness({});
    const cb=h.subscriptions[0].options;
    await cb.onModified(date,{[key('a')]:record('a',8)});
    const getContext=()=>h.window._attendanceBatchedSaver.add.mock.calls.at(-1)[1].isCurrent;
    const first=getContext();expect(first()).toBe(true);
    h.context.pauseRevision+=2;expect(first()).toBe(false);
    await cb.onModified(date,{[key('a')]:record('a',9,200)});
    const second=getContext();expect(second()).toBe(true);
    h.context.epoch.value++;expect(second()).toBe(false);
    await cb.onModified(date,{[key('a')]:record('a',10,300)});
    const third=getContext();expect(third()).toBe(true);
    h.dependencies.projectContext.selectionRequest+=2;expect(third()).toBe(false);
});
test('valid received dates may persist after ordinary navigation; cancelled callback cannot add new dates',async()=>{
    const h=zonalHarness({});
    const cb=h.subscriptions[0].options;
    await cb.onModified(date,{[key('a')]:record('a',8)});
    const valid=h.window._attendanceBatchedSaver.add.mock.calls.at(-1)[1].isCurrent;
    h.state.selectedDate=new Date(2027,2,1,12);h.window.updateAttendanceSubscription();
    expect(valid()).toBe(true);
    await cb.onModified(date,{[key('a')]:record('a',9,300)});
    expect(h.window._attendanceBatchedSaver.add).toHaveBeenCalledTimes(1);
});
test('actual attendance-only batch persists selected date without touching settings, catalog or protected rows',async()=>{
    const {createRemoteAttendanceSaver}=require('../modules/services/RemoteApplyGuard.js');
    const original=record('a',8),other=record('other',6,100,otherDate);
    await db.update('attendance',{...original,key:key('a')});
    await db.update('attendance',{...other,key:key('other',otherDate)});
    await db.update('settings',{key:'app',baseHours:10});
    await db.update('positions',{id:'p',name:'durable'});
    await admit({[key('a')]:record('a',2,200)});
    const state={employees:[],positions:[{id:'p',name:'stale'}],leaders:[],
        settings:{baseHours:8},attendance:{[key('a')]:record('a',1,300),
            [key('safe')]:record('safe',0,300),[key('other',otherDate)]:record('other',1,300,otherDate)}};
    const save=jest.fn(async options=>{await db.saveState(state,{...options,entityScope:{enabled:false}});return true;});
    const saver=createRemoteAttendanceSaver({save});
    saver.add(date,{isCurrent:()=>true});await saver.flushNow();
    expect(save).toHaveBeenCalledTimes(1);
    expect(await db.get('attendance',key('a'))).toEqual({...original,key:key('a')});
    expect(await db.get('attendance',key('safe'))).toMatchObject({hoursWorked:0});
    expect(await db.get('attendance',key('other',otherDate))).toEqual({...other,key:key('other',otherDate)});
    expect(await db.get('settings','app')).toEqual({key:'app',baseHours:10});
    expect(await db.get('positions','p')).toEqual({id:'p',name:'durable'});
});
