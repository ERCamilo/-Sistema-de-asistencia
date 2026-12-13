import {IDBFactory} from 'fake-indexeddb';
import {webcrypto} from 'node:crypto';
import {TextEncoder} from 'node:util';
import {createFirestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.structuredClone)globalThis.structuredClone=v=>JSON.parse(JSON.stringify(v));
const base=Date.UTC(2026,11,7,12),day=86400000;
const key='attendance|getDocs|server|direct';
function make(idb,session,now,channelFactory=()=>null){
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,now,session,schedule:()=>{},channelFactory});
    let uid;
    return {tracker,login:id=>{uid=id;tracker.setAuthenticatedAccount(id);},record:n=>tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:n},tracker.captureAccountContext(uid))};
}
test('expired observations must not become recent again just because a long-lived tab receives a new event',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t);
    a.login('A');a.record(3);await a.tracker.flush();
    t+=8*day;
    expect((await a.tracker.accountReport()).current[key]?.documents??0).toBe(0);
    a.record(5);await a.tracker.flush();
    const b=make(idb,'b',()=>t);b.login('A');
    expect((await b.tracker.accountReport()).current[key].documents).toBe(5);
});
test('wipe cannot be acknowledged as verified if earlier database exists but storage is inaccessible to a new tracker',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t);
    a.login('A');a.record(3);await a.tracker.flush();
    const b=make(undefined,'b',()=>t);
    expect(await b.tracker.clear()).toBe(false);
});
test('full diagnostic wipe should not allow an already active peer to repopulate the general history',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t),b=make(idb,'b',()=>t);
    a.login('A');b.login('A');a.record(3);b.record(5);
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);
    t+=1000;expect(await a.tracker.clear()).toBe(true);
    b.record(13);await b.tracker.flush();
    t+=1000;const c=make(idb,'c',()=>t);
    const report=await c.tracker.report();
    expect(report.sessions.reduce((sum,row)=>sum+(row.counters[key]?.documents??0),0)).toBe(0);
});
test('delayed wipe message cannot invalidate a tab already admitted in the new durable generation',async()=>{
    let t=base;const idb=new IDBFactory(),peers=new Set(),messages=[];
    const channelFactory=()=>{const c={onmessage:null,postMessage(data){messages.push(data);},close(){peers.delete(c);}};peers.add(c);return c;};
    const a=make(idb,'a',()=>t,channelFactory);
    a.login('A');a.record(3);await a.tracker.flush();
    t+=1000;expect(await a.tracker.clear()).toBe(true);
    t+=1000;const fresh=make(idb,'fresh',()=>t,channelFactory);
    fresh.login('A');fresh.record(5);await fresh.tracker.flush();
    // Model delivery of a delayed/unversioned notification, not real BC recipient semantics.
    for(const peer of [...peers])peer.onmessage?.({data:messages[0]});
    expect((await fresh.tracker.accountReport()).storageStatus).toBe('saved');
});
test('late events for evicted account context never enter a newly created bucket',()=>{
    let t=base;const a=make(undefined,'a',()=>t);
    a.login('A');const old=a.tracker.captureAccountContext('A');
    for(let i=0;i<17;i++){a.login('B'+i);a.record(1);t++;}
    a.login('A');
    a.tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:99},old);
    const r=a.tracker.accountSnapshot();
    expect(r.current[key]).toBeUndefined();expect(r.late[key]).toBeUndefined();
    expect(r.unattributed[key].documents).toBe(99);
});
test('retention cap across different accounts excludes foreign data, no exact billing claims',async()=>{
    let t=base;const idb=new IDBFactory();
    for(let i=0;i<81;i++){
        const a=make(idb,'s'+i,()=>t);a.login(i%2?'B':'A');a.record(1);await a.tracker.flush();t++;
    }
    const a=make(idb,'new',()=>t);a.login('A');
    const r=await a.tracker.accountReport();
    expect(r.current[key].documents).toBe(40);
    expect(r.retention.atCapacity).toBe(true);
    expect(r.anomalies.coverage).toContain('retention-capacity');
});

test('UTC day rollover preserves a late token, persists distinct segments, and expires by calendar day',async()=>{
    let t=base+12*60*60*1000-1000;const idb=new IDBFactory(),a=make(idb,'a',()=>t);
    a.login('A');a.record(3);const token=a.tracker.captureAccountContext('A');await a.tracker.flush();
    t+=2000;a.tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:5},token);
    expect((await a.tracker.accountReport()).current[key].documents).toBe(8);
    t+=6*day;
    const r=await a.tracker.accountReport();
    expect(r.current[key].documents).toBe(5);
    expect(r.retention.utcCalendarDays).toBe(7);
});

test('aggregate v1 data survives schema migration, then wipe removes it with generation fence',async()=>{
    let t=base;const idb=new IDBFactory();
    const db=await new Promise((resolve,reject)=>{
        const q=idb.open('sa-firebase360-diagnostics-v1',1);
        q.onupgradeneeded=()=>q.result.createObjectStore('sessions',{keyPath:'key'});
        q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
    });
    await new Promise((resolve,reject)=>{
        const tx=db.transaction('sessions','readwrite');
        tx.objectStore('sessions').put({key:'legacy',session:'legacy',day:Math.floor(t/day),at:t,startedAt:t,counters:{[key]:{documents:7,events:1,durationMs:0,removed:0}},recent:[],integrityRounds:[]});
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
    });db.close();
    const a=make(idb,'a',()=>t);
    expect((await a.tracker.report()).sessions.find(row=>row.session==='legacy').counters[key].documents).toBe(7);
    t+=1000;expect(await a.tracker.clear()).toBe(true);
    t+=1000;const b=make(idb,'b',()=>t);
    expect((await b.tracker.report()).sessions.some(row=>row.session==='legacy')).toBe(false);
});

test('an unauthenticated peer cannot repopulate aggregate after another tab wipes it',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t),b=make(idb,'b',()=>t);
    b.tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:5});
    await b.tracker.flush();
    t+=1000;expect(await a.tracker.clear()).toBe(true);
    b.tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:13});
    await b.tracker.flush();
    expect((await b.tracker.report()).storageStatus).toBe('invalidated');
    t+=1000;const c=make(idb,'c',()=>t);
    expect((await c.tracker.report()).sessions.reduce((sum,row)=>sum+(row.counters[key]?.documents??0),0)).toBe(0);
});
