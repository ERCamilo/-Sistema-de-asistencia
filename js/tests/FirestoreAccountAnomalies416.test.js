import {IDBFactory} from 'fake-indexeddb';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {createFirestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.structuredClone)globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
const base=Date.UTC(2026,11,7,10);
const make=(idb,session,now)=>{
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,channelFactory:()=>null,session,now,schedule:()=>{}});
    let uid;
    return {tracker,login:x=>{uid=x;tracker.setAuthenticatedAccount(x);},
        event:(operation,outcome,count=1,documents=0,reason='direct',token=tracker.captureAccountContext(uid))=>
            tracker.record({module:'attendance',operation,outcome,count,documents,reason},token)};
};
const codes=report=>report.anomalies.signals.map(s=>s.code);
test('large isolated server response is volume advisory, not evidence of a loop; cache is separate',()=>{
    const a=make(undefined,'a',()=>base);a.login('A');
    a.event('getDocs','server',1,2000);
    a.event('getDocs','cache',1,8000);
    const report=a.tracker.accountSnapshot();
    expect(codes(report)).toEqual(['server-volume']);
    expect(report.anomalies.mode).toBe('observation');
    expect(report.anomalies.signals[0].classification).toBe('volume');
    expect(report.anomalies.coverage).toContain('this-tab-only');
    expect(report.anomalies.totals.serverDocuments).toBe(2000);
});
test('recurrent reads spanning a calendar-minute boundary are detected; evidence ages out',()=>{
    let t=base+45000;const a=make(undefined,'a',()=>t);a.login('A');
    for(let i=0;i<4;i++){a.event('getDocs','attempt',20);t+=5000;}
    expect(codes(a.tracker.accountSnapshot())).toContain('repeated-reads');
    t+=60000;expect(codes(a.tracker.accountSnapshot())).toEqual([]);
});
test('repeated error, listener churn and integrity/save cycles produce separate candidate signals',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    for(let i=0;i<3;i++){
        a.event('getDocs','error',4);
        a.event('listen','start',4);a.event('listen','stop',3);
        a.event('integrity','start');a.event('integrity','ok',10);
        a.event('save-request','start',1,0,'post-integrity');
        t+=5000;
    }
    expect(codes(a.tracker.accountSnapshot())).toEqual(expect.arrayContaining(['repeated-errors','listener-churn','integrity-save-cycle']));
});
test('one isolated import-sized write and local saves do not imply a cloud retry loop',()=>{
    const a=make(undefined,'a',()=>base);a.login('A');
    a.event('batch-write','ok',500,500,'batch');
    a.event('save-request','start',100,0,'local');
    expect(codes(a.tracker.accountSnapshot())).toEqual(['mutation-volume']);
});
test('late and unattributed activity does not trigger warnings on a new or previous account',()=>{
    const a=make(undefined,'a',()=>base);a.login('A');
    const token=a.tracker.captureAccountContext('A');a.login('B');
    a.event('getDocs','server',1,5000,'direct',token);
    a.event('getDocs','server',1,5000,'direct',null);
    expect(codes(a.tracker.accountSnapshot())).toEqual([]);
    a.login('A');expect(codes(a.tracker.accountSnapshot())).toEqual([]);
});
test('multipage persistence combines time buckets without duplicating repeated flush or another account',async()=>{
    let t=base+45000;const idb=new IDBFactory(),now=()=>t;
    const a=make(idb,'a',now),b=make(idb,'b',now);a.login('A');b.login('A');
    for(let i=0;i<4;i++){a.event('getDocs','attempt',10);b.event('getDocs','attempt',10);t+=5000;}
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);await a.tracker.flush();
    b.login('B');b.event('getDocs','server',1,5000);await b.tracker.flush();
    const c=make(idb,'reload',now);c.login('A');const report=await c.tracker.accountReport();
    expect(report.anomalies.totals.readAttempts).toBe(80);
    expect(codes(report)).toEqual(['repeated-reads']);
    expect(report.anomalies.coverage).toContain('last-saved-other-tabs');
    expect(JSON.stringify(report)).not.toContain('accountKey');
});
test('rollback suppresses uncertain time evidence and never yields a healthy certificate',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    a.event('getDocs','server',1,2000);t-=10000;
    const report=a.tracker.accountSnapshot();
    expect(codes(report)).toEqual([]);
    expect(report.anomalies.coverage).toContain('clock-warning');
    expect(report.anomalies.mode).toBe('observation');
});

test('transaction callback repetition is only a candidate and distinct from independent transactions',()=>{
    let t=base;const a=make(undefined,'a',()=>t);a.login('A');
    for(let i=0;i<3;i++){
        a.event('transaction','attempt',4,0,'transaction');a.event('transaction','start',4,0,'transaction');t+=5000;
    }
    expect(codes(a.tracker.accountSnapshot())).not.toContain('transaction-retries');
    a.login('B');
    for(let i=0;i<3;i++){
        a.event('transaction','attempt',1,0,'transaction');a.event('transaction','start',4,0,'transaction');t+=5000;
    }
    const s=a.tracker.accountSnapshot().anomalies.signals.find(s=>s.code==='transaction-retries');
    expect(s).toMatchObject({classification:'candidate-pattern',observed:12,support:{transactionRequests:3}});
});

test('a pre-A3 snapshot does not masquerade as measured silence',async()=>{
    const idb=new IDBFactory(),a=make(idb,'old',()=>base);a.login('A');
    a.event('getDocs','server',1,1000);await a.tracker.flush();
    const db=await new Promise((resolve,reject)=>{
        const req=idb.open('sa-firebase360-account-observations-v1',1);
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    await new Promise((resolve,reject)=>{
        const tx=db.transaction('observations','readwrite'),store=tx.objectStore('observations');
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
        const req=store.getAll();req.onsuccess=()=>{for(const row of req.result){delete row.anomaly;store.put(row);}};
    });db.close();
    const b=make(idb,'new',()=>base);b.login('A');
    const report=await b.tracker.accountReport();
    expect(report.anomalies.coverage).toContain('pre-anomaly-snapshots');
    expect(codes(report)).toEqual([]);
    expect(report.windows.minute.current.serverDocuments).toBe(1000);
});

test('no session and a wiped tracker cannot report signals for old context',async()=>{
    const a=make(undefined,'a',()=>base);a.login('A');a.event('getDocs','server',1,1000);
    expect(codes(a.tracker.accountSnapshot())).toEqual(['server-volume']);
    a.login(null);expect(codes(a.tracker.accountSnapshot())).toEqual([]);
    expect(a.tracker.accountSnapshot().anomalies.coverage).toContain('no-authenticated-account');
    await a.tracker.clear();expect(codes(a.tracker.accountSnapshot())).toEqual([]);
});


// Calibration fixtures, not production traffic or measured billing.
test('a synthetic startup with the documented 239-document volume and a few reads does not imply a loop',()=>{
    let t=base;const a=make(undefined,'startup',()=>t);a.login('A');
    for(const size of [224,10,5]){
        a.event('getDocs','attempt');a.event('getDocs','server',1,size);t+=5000;
    }
    expect(a.tracker.accountSnapshot().anomalies.totals.serverDocuments).toBe(239);
    expect(codes(a.tracker.accountSnapshot())).toEqual([]);
});
test('one large restore/import and many local save requests remain volume-only in the fixture',()=>{
    let t=base;const a=make(undefined,'restore',()=>t);a.login('A');
    a.event('getDocs','attempt');a.event('getDocs','server',1,2000);
    a.event('batch','attempt');a.event('batch-write','ok',500,500,'batch');
    a.event('save-request','start',100,0,'local');
    expect(codes(a.tracker.accountSnapshot())).toEqual(['server-volume','mutation-volume']);
});
test('synthetic repeated startup-size requests can cross volume and repeated-read criteria independently',()=>{
    let t=base;const a=make(undefined,'repeated',()=>t);a.login('A');
    for(let i=0;i<4;i++){
        a.event('getDocs','attempt',15);a.event('getDocs','server',1,239);t+=5000;
    }
    expect(codes(a.tracker.accountSnapshot())).toEqual(['server-volume','repeated-reads']);
});
