import {IDBFactory} from 'fake-indexeddb';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {createFirestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.structuredClone)globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
const base=Date.UTC(2026,11,7,12),minute=60000;
const key='attendance|getDocs|server|direct';
function make(idb,session,now){
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,now,session,schedule:()=>{},channelFactory:()=>null});
    let uid;
    return {tracker,login:id=>{uid=id;tracker.setAuthenticatedAccount(id);},
        record:(outcome,documents=0,count=1)=>tracker.record({module:'attendance',operation:'getDocs',outcome,documents,count},tracker.captureAccountContext(uid))};
}
function burst(a,advance){
    for(let i=0;i<4;i++){a.record('attempt',0,20);advance(5000);}
    return a.tracker.accountSnapshot();
}

test('H01: silence alone after protection must not imply recovery or normality',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    for(const stage of ['warning','reduced','protection']){
        expect(burst(a,ms=>t+=ms).shadow.stage).toBe(stage);t+=40000;
    }
    t+=20000; // first genuinely empty, non-overlapping window
    const first=a.tracker.accountSnapshot();
    t+=minute;const second=a.tracker.accountSnapshot();
    expect(first.anomalies.totals.readAttempts).toBe(0);
    expect(second.anomalies.totals.readAttempts).toBe(0);
    expect([first.shadow.stage,second.shadow.stage]).not.toContain('normal');
    expect(first.shadow.recoveryPlan.status).not.toBe('review-one');
});
test('H02: logout/login same account cannot seed new session shadow using previous generation alone',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    expect(burst(a,ms=>t+=ms).shadow.stage).toBe('warning');
    const before=a.tracker.accountSnapshot().current;
    a.login(null);a.login('A');
    const result=a.tracker.accountSnapshot();
    expect(result.current).toEqual(before);
    expect(result.shadow.stage).not.toBe('warning');
});
test('H02: switching A to B to A preserves history but not session decision evidence',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    burst(a,ms=>t+=ms);a.login('B');a.login('A');
    const result=a.tracker.accountSnapshot();
    expect(result.anomalies.totals.readAttempts).toBe(80);
    expect(result.shadow.stage).not.toBe('warning');
});
test('H06: after backward clock and full new stable interval detector can observe fresh pattern again',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    a.record('server',1);t-=10000;a.record('server',2);
    expect(a.tracker.accountSnapshot().anomalies.coverage).toContain('clock-warning');
    t=base+2*minute;
    for(let i=0;i<13;i++){a.record('server',1);t+=5000;}
    const result=burst(a,ms=>t+=ms);
    expect(result.anomalies.signals.map(x=>x.code)).toContain('repeated-reads');
    expect(result.shadow.stage).toBe('warning');
});


test('H01: silence, cache and attempts are not quiet server evidence; two distinct clean samples are required',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    for(const stage of ['warning','reduced','protection']){
        expect(burst(a,ms=>t+=ms).shadow.stage).toBe(stage);t+=40000;
    }
    t+=20000;
    expect(a.tracker.accountSnapshot().shadow.stage).toBe('unknown');
    t+=minute;a.record('cache',5);t+=5000;a.record('attempt');
    expect(a.tracker.accountSnapshot().shadow.stage).toBe('unknown');
    t+=minute;a.record('server',0);t+=5000;a.record('server',1);
    const first=a.tracker.accountSnapshot().shadow;
    expect(first.stage).toBe('recovery');expect(first.quietSamples).toBe(1);
    expect(first.recoveryPlan.confirmedRecoveries).toBe(0);
    t+=minute;a.record('server',1);t+=5000;a.record('server',2);
    expect(a.tracker.accountSnapshot().shadow.stage).toBe('normal');
});

test('H02: a late operation cannot seed evidence in the new session',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    const old=a.tracker.captureAccountContext('A');
    a.login(null);a.login('A');
    for(let i=0;i<4;i++){
        a.tracker.record({module:'attendance',operation:'getDocs',outcome:'attempt',count:20},old);t+=5000;
    }
    const result=a.tracker.accountSnapshot();
    expect(result.shadow.stage).toBe('unknown');
    expect(result.late['attendance|getDocs|attempt|direct'].events).toBe(80);
    expect(result.anomalies.totals.readAttempts).toBe(0);
    t+=minute; // independent window; a refresh must not count overlapping evidence
    expect(burst(a,ms=>t+=ms).shadow.stage).toBe('warning');
});

test('H06: repeated rollback renews quarantine and discarded bins never reappear',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    a.record('server',1000);
    t-=10000;a.record('server',2000);
    t+=30000;a.record('server',3000);
    t-=5000;a.record('server',4000);
    expect(a.tracker.accountSnapshot().anomalies.coverage).toContain('clock-warning');
    t+=5000;a.record('server',5000);
    t+=55000;a.record('server',6000);
    expect(a.tracker.accountSnapshot().anomalies.signals).toEqual([]);
    t+=5000;a.record('server',7);
    const result=a.tracker.accountSnapshot();
    expect(result.anomalies.coverage).not.toContain('clock-warning');
    expect(result.anomalies.totals.serverDocuments).toBe(7);
    expect(result.current[key].documents).toBe(21007);
});

test('H06: a recovered persisted tab aggregates only its new temporal epoch',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t);a.login('A');
    a.record('server',1000);await a.tracker.flush();
    t-=10000;a.record('server',2000);
    t+=5000;a.record('server',3000);
    t+=60000;a.record('server',7);await a.tracker.flush();
    const b=make(idb,'b',()=>t);b.login('A');
    const report=await b.tracker.accountReport();
    expect(report.anomalies.coverage).not.toContain('clock-warning');
    expect(report.anomalies.totals.serverDocuments).toBe(7);
    expect(report.current[key].documents).toBe(6007);
    expect(report.shadow.stage).toBe('unknown');
});

test('H06: a rollback between panel refreshes cannot continue escalation from the previous time epoch',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    expect(burst(a,ms=>t+=ms).shadow.stage).toBe('warning');
    t-=10000;a.record('server',1);
    t+=5000;a.record('server',1);
    t+=60000;
    expect(burst(a,ms=>t+=ms).shadow.stage).toBe('warning');
});
