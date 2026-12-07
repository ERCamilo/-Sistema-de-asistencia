import { IDBFactory } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
if (!globalThis.TextEncoder) globalThis.TextEncoder = TextEncoder;
import { createFirestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { instrumentFirestore } from '../modules/services/diagnostics/TrackedFirestore.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
const ref={path:'users/secret-target/attendance'};
const key='attendance|getDocs|server|direct';
const setup=(idb,session,now=()=>Date.UTC(2026,11,5))=>{
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,session,now,schedule:()=>{}});
    let uid;
    return {tracker,login:id=>{uid=id;tracker.setAuthenticatedAccount(id);},
        read:n=>instrumentFirestore({getDocs:async()=>({size:n,metadata:{fromCache:false}})},tracker,now,{getCurrentUid:()=>uid}).getDocs(ref)};
};

test('two tabs and reload aggregate only the authenticated account without duplicating flushes',async()=>{
    const idb=new IDBFactory(),a=setup(idb,'tab-a'),b=setup(idb,'tab-b');
    a.login('private-A');b.login('private-A');
    await Promise.all([a.read(3),b.read(5)]);
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);
    await a.tracker.flush();
    expect((await a.tracker.accountReport()).current[key].documents).toBe(8);
    b.login('private-B');await b.read(11);await b.tracker.flush();
    const c=setup(idb,'reload');c.login('private-A');
    const report=await c.tracker.accountReport();
    expect(report.current[key].documents).toBe(8);
    expect(report.storageStatus).toBe('saved');
    expect(JSON.stringify(report)).not.toMatch(/private-A|private-B|secret-target/);
    c.login('private-B');expect((await c.tracker.accountReport()).current[key].documents).toBe(11);
    expect(JSON.stringify(await c.tracker.report())).not.toMatch(/private-A|private-B|accountId|accountKey/);
});

test('full wipe prevents already initialized tabs from repopulating account observations',async()=>{
    const idb=new IDBFactory(),a=setup(idb,'tab-a'),b=setup(idb,'tab-b');
    a.login('private-A');b.login('private-A');
    await a.read(3);await b.read(5);
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);
    expect(await a.tracker.clear()).toBe(true);
    await b.read(13);await b.tracker.flush();
    expect((await b.tracker.accountReport()).storageStatus).toBe('invalidated');
    const c=setup(idb,'reload');c.login('private-A');
    expect((await c.tracker.accountReport()).current).toEqual({});
});

test('an account report in flight never returns previous account data after switch',async()=>{
    const idb=new IDBFactory(),a=setup(idb,'tab-a');
    a.login('private-A');await a.read(9);await a.tracker.flush();
    const result=a.tracker.accountReport();a.login('private-B');
    expect((await result).current).toEqual({});
});

test('crypto unavailable fails closed into memory-only without writing UID',async()=>{
    const idb=new IDBFactory();
    const tracker=createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>undefined,schedule:()=>{}});
    tracker.setAuthenticatedAccount('private-A');
    tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:3},tracker.captureAccountContext('private-A'));
    const report=await tracker.accountReport();
    expect(report.storageStatus).toBe('memory-only');
    expect(report.current[key].documents).toBe(3);
    expect(JSON.stringify(report)).not.toContain('private-A');
});

async function storedRows(idb){
    const db=await new Promise((resolve,reject)=>{
        const req=idb.open('sa-firebase360-account-observations-v1',1);
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    try{return await new Promise((resolve,reject)=>{
        const req=db.transaction('observations').objectStore('observations').getAll();
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });}finally{db.close();}
}

test('durable rows contain pseudonyms, never raw account or target, and use one row per bucket',async()=>{
    const idb=new IDBFactory(),a=setup(idb,'tab-a'),b=setup(idb,'tab-b');
    a.login('private-A');b.login('private-A');
    await Promise.all([a.read(1),b.read(2)]);
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);
    await a.read(3);await a.tracker.flush();
    const rows=await storedRows(idb);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map(r=>r.accountKey)).size).toBe(1);
    expect(rows[0].accountKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toMatch(/private-A|secret-target/);
    expect((await a.tracker.accountReport()).current[key].documents).toBe(6);
    expect(JSON.stringify(await a.tracker.accountReport())).not.toContain(rows[0].accountKey);
});

test('expired snapshots are excluded and pruned without renewing untouched observations',async()=>{
    const idb=new IDBFactory();let time=Date.UTC(2026,11,5);const now=()=>time;
    const a=setup(idb,'tab-a',now);a.login('private-A');await a.read(3);await a.tracker.flush();
    time+=8*86400000;
    const b=setup(idb,'tab-b',now);b.login('private-A');await b.read(5);await b.tracker.flush();
    expect((await b.tracker.accountReport()).current[key].documents).toBe(5);
    expect(await storedRows(idb)).toHaveLength(1);
});

test('the shared retention cap bounds durable rows and is reported as incomplete coverage',async()=>{
    const idb=new IDBFactory();let time=Date.UTC(2026,11,5);const now=()=>time;
    for(let i=0;i<81;i++){
        const a=setup(idb,'tab-'+i,now);a.login('private-A');await a.read(1);await a.tracker.flush();time++;
    }
    const b=setup(idb,'reload',now);b.login('private-A');
    const report=await b.tracker.accountReport();
    expect(report.current[key].documents).toBe(80);
    expect(report.retention.atCapacity).toBe(true);
    expect(await storedRows(idb)).toHaveLength(80);
});

test('a tab created before wipe cannot initialize a new epoch and restore old observations',async()=>{
    const idb=new IDBFactory();let time=Date.UTC(2026,11,5);const now=()=>time;
    const a=setup(idb,'a',now),old=setup(idb,'old',now);
    a.login('private-A');await a.read(3);await a.tracker.flush();
    time+=1000;
    expect(await a.tracker.clear()).toBe(true);
    old.login('private-A');await old.read(11);await old.tracker.flush();
    expect((await old.tracker.accountReport()).storageStatus).toBe('invalidated');
    time+=1000;
    const fresh=setup(idb,'fresh',now);fresh.login('private-A');await fresh.read(5);
    expect((await fresh.tracker.accountReport()).current[key].documents).toBe(5);
});

test('wipe notification invalidates another tab in memory without waiting for flush',async()=>{
    const idb=new IDBFactory(),channels=new Set();
    const channelFactory=()=>{
        const channel={onmessage:null,postMessage(data){
            for(const peer of channels)if(peer!==channel)queueMicrotask(()=>peer.onmessage?.({data}));
        },close(){channels.delete(channel);}};
        channels.add(channel);return channel;
    };
    const make=session=>createFirestoreTracker({storage:()=>idb,cryptoProvider:()=>webcrypto,
        channelFactory,session,schedule:()=>{}});
    const a=make('a'),b=make('b');
    a.setAuthenticatedAccount('private-A');b.setAuthenticatedAccount('private-A');
    const token=b.captureAccountContext('private-A');
    b.record({module:'attendance',operation:'getDocs',outcome:'server',documents:3},token);
    await b.flush();expect(b.accountSnapshot().current[key].documents).toBe(3);
    expect(await a.clear()).toBe(true);
    expect(b.accountSnapshot().authenticated).toBe(false);
    b.record({module:'attendance',operation:'getDocs',outcome:'server',documents:5},token);
    expect(b.accountSnapshot().current).toEqual({});
    expect((await b.accountReport()).storageStatus).toBe('invalidated');
});
