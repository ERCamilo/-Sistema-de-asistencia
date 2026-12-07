import { IDBFactory } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { createFirestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { instrumentFirestore } from '../modules/services/diagnostics/TrackedFirestore.js';
if (!globalThis.TextEncoder) globalThis.TextEncoder=TextEncoder;
if (!globalThis.structuredClone) globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));

const base=Date.UTC(2026,11,7,10,0,0);
const minute=60000,hour=60*minute,day=24*hour;
const ref={path:'users/private-target/attendance'};
const setup=(idb,session,now)=>{
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,channelFactory:()=>null,now,session,schedule:()=>{}});
    let uid=null;
    const login=id=>{uid=id;tracker.setAuthenticatedAccount(id);};
    const read=(n,fromCache=false,hasPendingWrites=false)=>instrumentFirestore({getDocs:async()=>({size:n,metadata:{fromCache,hasPendingWrites}})},tracker,now,{getCurrentUid:()=>uid}).getDocs(ref);
    const event=(operation,outcome,documents=0,count=1,reason='direct')=>tracker.record({module:'attendance',operation,outcome,documents,count,reason},tracker.captureAccountContext(uid));
    return {tracker,login,read,event};
};

test('UTC calendar windows count only observations in that minute, hour and day',async()=>{
    let t=base;const a=setup(undefined,'a',()=>t);a.login('private-A');
    await a.read(3); await a.read(2,true); await a.read(4,false,true);
    a.event('setDoc','ok',1); a.event('getDoc','error'); a.event('listen','start'); a.event('transaction','start',0,1,'transaction');
    t+=minute;await a.read(5);
    let w=a.tracker.accountSnapshot().windows;
    expect(w.minute.current).toMatchObject({serverDocuments:5,cacheDocuments:0,pendingDocuments:0,readAttempts:1});
    expect(w.hour.current).toMatchObject({serverDocuments:8,cacheDocuments:2,pendingDocuments:4,mutationsConfirmed:1,errors:1,listenerStarts:1,transactionAttempts:1});
    expect(w.day.current.serverDocuments).toBe(8);
    t+=hour;w=a.tracker.accountSnapshot().windows;
    expect(w.hour.current.serverDocuments).toBe(0);expect(w.day.current.serverDocuments).toBe(8);
    t=Date.UTC(2026,11,8);w=a.tracker.accountSnapshot().windows;
    expect(w.day.current.serverDocuments).toBe(0);
    expect(w.day.start).toBe(t);
});

test('persisted windows aggregate tabs and reload without double counting; prior-day totals do not carry forward',async()=>{
    const idb=new IDBFactory();let t=base;const now=()=>t;
    const a=setup(idb,'a',now),b=setup(idb,'b',now);
    a.login('A');b.login('A');await Promise.all([a.read(3),b.read(5)]);
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);await a.tracker.flush();
    const c=setup(idb,'c',now);c.login('A');
    expect((await c.tracker.accountReport()).windows.minute.current.serverDocuments).toBe(8);
    b.login('B');await b.read(17);await b.tracker.flush();
    expect((await c.tracker.accountReport()).windows.day.current.serverDocuments).toBe(8);
    t+=day;await c.read(2);
    expect((await c.tracker.accountReport()).windows.day.current.serverDocuments).toBe(2);
    expect((await c.tracker.accountReport()).current['attendance|getDocs|server|direct'].documents).toBe(10);
});

test('late operations remain separate and rollback never places observations in an earlier window',async()=>{
    let t=base;const a=setup(undefined,'a',()=>t);a.login('A');
    let finish;const pending=new Promise(r=>finish=r);
    let uid='A';
    const api=instrumentFirestore({getDocs:()=>pending},a.tracker,()=>t,{getCurrentUid:()=>uid});
    const result=api.getDocs(ref);uid='B';a.login('B');t+=minute;
    finish({size:7,metadata:{fromCache:false}});await result;
    expect(a.tracker.accountSnapshot().windows.minute.current.serverDocuments).toBe(0);
    a.login('A');expect(a.tracker.accountSnapshot().windows.minute.late.serverDocuments).toBe(7);
    t=base;await a.read(9);
    const w=a.tracker.accountSnapshot().windows;
    expect(w.clockWarning).toBe(true);
    expect(w.minute.current.serverDocuments).toBe(0);
    expect(w.minute.late.serverDocuments).toBe(0);
});

test('observations separate deletes, transaction/batch writes and unknown snapshots without pretending to know billing',()=>{
    const a=setup(undefined,'a',()=>base);a.login('A');
    a.event('deleteDoc','ok',1);
    a.event('batch-write','ok',4,4,'batch');
    a.event('transaction-write','ok',2,2,'transaction');
    a.event('getDocs','unknown',6);
    a.event('listen-delivery','server',3,1,'initial');
    a.event('listen','stop');
    const w=a.tracker.accountSnapshot().windows.minute.current;
    expect(w).toMatchObject({mutationsConfirmed:7,directDeletesConfirmed:1,unknownDocuments:6,serverDocuments:3,listenerDeliveries:1,listenerStops:1});
});

test('pre-A2 durable rows are identified as incomplete temporal coverage, never reinterpreted as current usage',async()=>{
    const idb=new IDBFactory();const a=setup(idb,'a',()=>base);
    a.login('A');await a.read(12);await a.tracker.flush();
    const db=await new Promise((resolve,reject)=>{
        const req=idb.open('sa-firebase360-account-observations-v1',1);
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    await new Promise((resolve,reject)=>{
        const tx=db.transaction('observations','readwrite'),store=tx.objectStore('observations');
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
        const req=store.getAll();
        req.onsuccess=()=>{for(const row of req.result){delete row.windows;store.put(row);}};
    });db.close();
    const b=setup(idb,'reload',()=>base);b.login('A');await b.read(2);
    const report=await b.tracker.accountReport();
    expect(report.windows.legacySnapshots).toBe(1);
    expect(report.windows.minute.current.serverDocuments).toBe(2);
    expect(report.current['attendance|getDocs|server|direct'].documents).toBe(14);
});

test('future snapshots from a tab with an advanced clock cannot inflate current windows',async()=>{
    const idb=new IDBFactory();const a=setup(idb,'future',()=>base+hour);
    a.login('A');await a.read(30);await a.tracker.flush();
    const b=setup(idb,'normal',()=>base);
    b.login('A');await b.read(2);
    const report=await b.tracker.accountReport();
    expect(report.windows.clockWarning).toBe(true);
    expect(report.windows.day.current.serverDocuments).toBe(2);
    expect(report.windows.hour.current.serverDocuments).toBe(2);
});

test('window memory is bounded independently of event volume and elapsed minutes',()=>{
    let t=base;const a=setup(undefined,'a',()=>t);a.login('A');
    for(let i=0;i<2000;i++){
        a.event('getDocs','server',1);t+=minute;
    }
    a.event('getDocs','server',2);
    const windows=a.tracker.accountSnapshot().windows;
    expect(windows.minute.current.serverDocuments).toBe(2);
    expect(JSON.stringify(windows).length).toBeLessThan(5000);
    expect(Object.keys(windows).sort()).toEqual(['basis','clockWarning','day','hour','legacySnapshots','logicalLegacySnapshots','minute','schema','skippedEvents']);
});


test('v1 snapshots preserve SDK counters but report missing logical source coverage',async()=>{
    const idb=new IDBFactory();const a=setup(idb,'a',()=>base);
    a.login('A');await a.read(6);await a.tracker.flush();
    const db=await new Promise((resolve,reject)=>{
        const req=idb.open('sa-firebase360-account-observations-v1',1);
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    await new Promise((resolve,reject)=>{
        const tx=db.transaction('observations','readwrite'),store=tx.objectStore('observations');
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
        const req=store.getAll();
        req.onsuccess=()=>{for(const row of req.result){
            row.windows.version=1;
            for(const window of ['minute','hour','day'])for(const kind of ['current','late']){
                for(const key of ['saveRequests','saveExecutes','localSaveRequests','postIntegritySaveRequests','integrityRounds','integrityFixes'])delete row.windows[window][kind][key];
            }
            store.put(row);
        }};
    });db.close();
    const b=setup(idb,'reload',()=>base);b.login('A');await b.read(2);
    b.event('save-request','start',0,1,'post-integrity');
    const report=await b.tracker.accountReport();
    expect(report.windows.logicalLegacySnapshots).toBe(1);
    expect(report.windows.minute.current).toMatchObject({serverDocuments:8,saveRequests:1,postIntegritySaveRequests:1});
});
