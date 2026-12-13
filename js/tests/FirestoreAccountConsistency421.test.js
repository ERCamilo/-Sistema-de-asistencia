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
    let t=base;const idb=new IDBFactory();
    expect((await idb.databases()).length).toBe(0);
    const old=make(idb,'old',()=>t),wiper=make(idb,'wipe',()=>t);
    t+=1000;expect(await wiper.tracker.clear()).toBe(true);
    t+=1000;old.login('A');old.record('server',13);await old.tracker.flush();
    const oldStatus=(await old.tracker.accountReport()).storageStatus;
    const fresh=make(idb,'fresh',()=>t);fresh.login('A');
    const report=await fresh.tracker.accountReport();
    expect({oldStatus,documents:report.current[key]?.documents??0}).toEqual({oldStatus:'invalidated',documents:0});
});


test('H03: overlapping reports combine live local data and other tabs once, and preserve auth isolation',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t),b=make(idb,'b',()=>t);
    a.login('A');b.login('A');a.record('server',3);b.record('server',11);
    await Promise.all([a.tracker.flush(),b.tracker.flush()]);
    const first=a.tracker.accountReport();t+=1000;a.record('server',5);
    const second=a.tracker.accountReport();t+=1000;a.record('server',7);
    for(const report of await Promise.all([first,second])){
        expect(report.current[key].documents).toBe(26);
        expect(report.anomalies.totals.serverDocuments).toBe(26);
        expect(report.windows.minute.current.serverDocuments).toBe(26);
        expect(report.localUnflushed).toBe(true);
        expect(JSON.stringify(report)).not.toMatch(/accountKey|private-target/);
    }
    await a.tracker.flush();
    expect((await a.tracker.accountReport()).localUnflushed).toBe(false);
    expect((await a.tracker.accountReport()).current[key].documents).toBe(26);
    const stale=a.tracker.accountReport();a.login('B');
    expect(await stale).toMatchObject({authenticated:false,current:{},storageStatus:'stale-context'});
});

test('H04: old tab with a future startup clock cannot bypass durable generation after wipe',async()=>{
    let t=base;const idb=new IDBFactory(),old=make(idb,'old',()=>t+3600000),wiper=make(idb,'wipe',()=>t);
    // Ensure pre-wipe admission has completed without authenticating old tab.
    await idb.databases();
    t+=1000;expect(await wiper.tracker.clear()).toBe(true);
    old.login('A');old.record('server',13);await old.tracker.flush();
    expect((await old.tracker.accountReport()).storageStatus).toBe('invalidated');
    t+=1000;const fresh=make(idb,'fresh',()=>t);fresh.login('A');fresh.record('server',5);
    expect((await fresh.tracker.accountReport()).current[key].documents).toBe(5);
});

test('H04: concurrent wipes cannot restore an old identity or permit a suspended tab to save',async()=>{
    let t=base;const idb=new IDBFactory(),a=make(idb,'a',()=>t),b=make(idb,'b',()=>t),old=make(idb,'old',()=>t);
    a.login('A');b.login('A');old.login('A');
    a.record('server',3);b.record('server',5);old.record('server',7);
    await Promise.all([a.tracker.flush(),b.tracker.flush(),old.tracker.flush()]);
    t+=1000;expect(await Promise.all([a.tracker.clear(),b.tracker.clear()])).toEqual([true,true]);
    old.record('server',13);await old.tracker.flush();
    expect((await old.tracker.accountReport()).storageStatus).toBe('invalidated');
    t+=1000;const fresh=make(idb,'fresh',()=>t);fresh.login('A');fresh.record('server',2);
    const report=await fresh.tracker.accountReport();
    expect(report.storageStatus).toBe('saved');
    expect(report.current[key].documents).toBe(2);
});

test('H04: loss of storage after successful persistence is not reported as a verified wipe',async()=>{
    const idb=new IDBFactory();let available=true;
    const tr=createFirestoreTracker({storage:()=>available?idb:null,cryptoProvider:()=>webcrypto,now:()=>base,session:'a',schedule:()=>{},channelFactory:()=>null});
    tr.setAuthenticatedAccount('A');
    tr.record({module:'attendance',operation:'getDocs',outcome:'server',documents:3},tr.captureAccountContext('A'));
    await tr.flush();
    expect((await tr.accountReport()).storageStatus).toBe('saved');
    available=false;
    expect(await tr.clear()).toBe(false);
});
