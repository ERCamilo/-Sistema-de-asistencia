import {IDBFactory} from 'fake-indexeddb';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {createFirestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
import {openFirebaseDiagnostics} from '../modules/features/diagnostics/FirebaseDiagnosticsPanel.js';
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
test('H03: report includes local events observed during asynchronous save/read or labels earlier cutoff',async()=>{
    let t=base;const a=make(new IDBFactory(),'a',()=>t);a.login('A');a.record('server',3);
    await a.tracker.flush();
    const pending=a.tracker.accountReport();
    t+=5000;a.record('server',5);
    const report=await pending;
    expect(report.storageStatus).toBe('saved');
    const cutoff=report.anomalies.observedThrough;
    expect([base,t]).toContain(cutoff);
    const expected=cutoff===t?8:3;
    expect(report.current[key].documents).toBe(expected);
    expect(report.windows.minute.current.serverDocuments).toBe(expected);
    expect(report.anomalies.totals.serverDocuments).toBe(expected);
});
test('H04: wipe before DB creation prevents old uninitialized tab from joining later even without notification',async()=>{
    let t=base;const idb=new IDBFactory(),old=make(idb,'old',()=>t),wiper=make(idb,'wipe',()=>t);
    expect((await idb.databases()).length).toBe(0);
    t+=1000;expect(await wiper.tracker.clear()).toBe(true);
    t+=1000;old.login('A');old.record('server',13);await old.tracker.flush();
    const oldStatus=(await old.tracker.accountReport()).storageStatus;
    const fresh=make(idb,'fresh',()=>t);fresh.login('A');
    const report=await fresh.tracker.accountReport();
    expect({oldStatus,documents:report.current[key]?.documents??0}).toEqual({oldStatus:'invalidated',documents:0});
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
test('H05: independent legitimate read workload can trigger same candidate as a loop; never enforcement',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    // 80 independent requests, no causal retry relationship supplied to tracker.
    for(let i=0;i<80;i++){a.record('attempt');a.record('server',1);if(i%20===19)t+=5000;}
    const result=a.tracker.accountSnapshot();
    expect(result.anomalies.signals.map(x=>x.code)).toContain('repeated-reads');
    expect(result.shadow.enforced).toBe(false);
});
test('H07: other-tab pattern and local shadow are distinct, rendered without account identity',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'tab-a',()=>t),b=make(idb,'tab-b',()=>t);
    a.login('secret-A');b.login('secret-A');burst(b,ms=>t+=ms);await b.tracker.flush();a.record('server',1);await a.tracker.flush();
    const report=await a.tracker.accountReport();
    expect(report.anomalies.signals.map(x=>x.code)).toContain('repeated-reads');
    expect(report.shadow.stage).toBe('normal');
    expect(report.shadow.enforced).toBe(false);
    HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new Event('close'));};
    const panel=openFirebaseDiagnostics({readReport:async()=>({sessions:[],storageStatus:'saved'}),readAccountReport:async()=>report,now:()=>t});
    try{
        await panel.refresh();
        const node=document.querySelector('.fd-account');
        expect(node.textContent).toContain('Posibles lecturas repetitivas');
        expect(node.querySelector('.fd-account-shadow').textContent).toContain('Solo esta pestaña y sesión');
        expect(node.textContent).toContain('Otras pestañas: hasta su último guardado');
        expect(node.textContent).not.toContain('secret-A');
    }finally{panel.close();}
});
