import {EmployeesLiveSync} from '../modules/services/EmployeesLiveSync.js';
import {PositionsLiveSync} from '../modules/services/PositionsLiveSync.js';
import {LeadersLiveSync} from '../modules/services/LeadersLiveSync.js';
import {createPettyCashLiveSync} from '../modules/services/PettyCashLiveSync.js';
const services=[EmployeesLiveSync,PositionsLiveSync,LeadersLiveSync];
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
function start(service,onApply){
    let receive;
    service.start({subscribe:cb=>{receive=cb;return ()=>{};},onApply});
    return receive;
}
async function settle(){for(let i=0;i<8;i++)await Promise.resolve();}
beforeEach(()=>{jest.useFakeTimers();for(const s of services)s.stop();jest.advanceTimersByTime(501);window._isApplyingRemoteData=false;});
afterEach(async()=>{for(const s of services)s.stop();await settle();jest.runOnlyPendingTimers();jest.useRealTimers();});
test.each([[0,1],[1,2],[2,0]])('a completed catalog callback (%i) cannot release another catalog (%i)',async(a,b)=>{
    const pending=deferred();
    start(services[a],()=>{})([]);
    start(services[b],()=>pending.promise)([]);
    jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(true);
    pending.resolve();await settle();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(false);
});
test('a stopped catalog cannot release an active cash operation',async()=>{
    const cash=createPettyCashLiveSync(),pending=deferred();
    const p=cash.applyGuarded(()=>pending.promise,[]);
    start(EmployeesLiveSync,()=>{})([]);EmployeesLiveSync.stop();
    jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(true);
    pending.resolve();await p;jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(false);
});
test('a completed cash operation and unrelated cash stop cannot release a catalog operation',async()=>{
    const cash=createPettyCashLiveSync(),pending=deferred();
    start(LeadersLiveSync,()=>pending.promise)([]);
    await cash.applyGuarded(()=>{},[]);
    cash.stop();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(true);
    pending.resolve();await settle();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(false);
});
test('an older completion in the same catalog cannot release a newer operation',async()=>{
    const a=deferred(),b=deferred(),queue=[a,b];
    const receive=start(PositionsLiveSync,()=>queue.shift().promise);
    receive([]);receive([]);
    b.resolve();await settle();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(true);
    a.resolve();await settle();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(false);
});

test('mirror and attendance legacy channels and granular callbacks release only their own guard',async()=>{
    const {setRemoteApplyChannel,hasRemoteApplyChannel}=require('../modules/services/RemoteApplyGuard.js');
    const pending=deferred();
    setRemoteApplyChannel('mirror',true);
    setRemoteApplyChannel('attendance',true);
    start(EmployeesLiveSync,()=>pending.promise)([]);
    try{
        setRemoteApplyChannel('attendance',false);
        expect(hasRemoteApplyChannel('attendance')).toBe(false);
        expect(hasRemoteApplyChannel('mirror')).toBe(true);
        expect(window._isApplyingRemoteData).toBe(true);
        setRemoteApplyChannel('mirror',false);
        expect(window._isApplyingRemoteData).toBe(true);
        pending.resolve();await settle();jest.advanceTimersByTime(501);
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{
        setRemoteApplyChannel('mirror',false);
        setRemoteApplyChannel('attendance',false);
    }
});
test('stopped unresolved catalog cannot release new generation after late completion',async()=>{
    const old=deferred(),next=deferred();
    start(EmployeesLiveSync,()=>old.promise)([]);
    EmployeesLiveSync.stop();
    start(EmployeesLiveSync,()=>next.promise)([]);
    old.resolve();await settle();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(true);
    next.resolve();await settle();jest.advanceTimersByTime(501);
    expect(window._isApplyingRemoteData).toBe(false);
});
test('failed apply releases its own hold without dropping another in-flight hold',async()=>{
    const pending=deferred();
    const error=jest.spyOn(console,'error').mockImplementation(()=>{});
    try{
        start(PositionsLiveSync,()=>pending.promise)([]);
        start(LeadersLiveSync,()=>{throw Error('fixture failure');})([]);
        jest.advanceTimersByTime(501);
        expect(window._isApplyingRemoteData).toBe(true);
        pending.resolve();await settle();jest.advanceTimersByTime(501);
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{error.mockRestore();}
});
test('app watchdog only releases attendance while mirror is active',()=>{
    const fs=require('fs');
    const {setRemoteApplyChannel,hasRemoteApplyChannel}=require('../modules/services/RemoteApplyGuard.js');
    const {shouldReleaseApplyingFlag}=require('../modules/utils/BatchedSaver.js');
    const src=fs.readFileSync('js/app.js','utf8');
    const startAt=src.indexOf('const _APPLYING_FLAG_WATCHDOG_MS =');
    const code=src.slice(startAt,src.indexOf('window.armApplyingFlagWatchdog =',startAt));
    const w={_attendanceBatchedSaver:{isActive:false}};
    const arm=new Function('window','setRemoteApplyChannel','hasRemoteApplyChannel','shouldReleaseApplyingFlag',code+'\nreturn armApplyingFlagWatchdog;')(w,setRemoteApplyChannel,hasRemoteApplyChannel,shouldReleaseApplyingFlag);
    const warn=jest.spyOn(console,'warn').mockImplementation(()=>{});
    try {
        setRemoteApplyChannel('mirror',true);
        setRemoteApplyChannel('attendance',true);
        arm();jest.advanceTimersByTime(4001);
        expect(hasRemoteApplyChannel('attendance')).toBe(false);
        expect(window._isApplyingRemoteData).toBe(true);
        setRemoteApplyChannel('mirror',false);
        expect(window._isApplyingRemoteData).toBe(false);
    }finally{setRemoteApplyChannel('mirror',false);setRemoteApplyChannel('attendance',false);warn.mockRestore();}
});
test('all production writers in app and live sync modules route flag mutation through ownership',()=>{
    const fs=require('fs');
    for(const name of ['app.js',...['Employees','Positions','Leaders','PettyCash'].map(x=>'modules/services/'+x+'LiveSync.js')]){
        expect(fs.readFileSync('js/'+name,'utf8')).not.toMatch(/window\._isApplyingRemoteData\s*=(?!=)/);
    }
});
