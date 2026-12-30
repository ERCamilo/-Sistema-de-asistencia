import { createFirestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { instrumentFirestore } from '../modules/services/diagnostics/TrackedFirestore.js';

const ref = {path:'users/private-path/attendance'};
const snap = n => ({size:n, metadata:{fromCache:false,hasPendingWrites:false}});
const deferred = () => { let resolve; const promise = new Promise(r => { resolve=r; }); return {promise,resolve}; };
const setup = () => {
    const tracker = createFirestoreTracker({storage:()=>undefined,schedule:()=>{}});
    let uid = null;
    const login = id => { uid=id; tracker.setAuthenticatedAccount(id); };
    const wrap = sdk => instrumentFirestore(sdk,tracker,Date.now,{getCurrentUid:()=>uid});
    return {tracker,login,wrap};
};
const reads = (snapshot, late=false) => snapshot[late?'late':'current']['attendance|getDocs|server|direct']?.documents || 0;

test('a late query belongs to its initiating account, never the new account or target path',async()=>{
    const {tracker,login,wrap}=setup();
    const pending=deferred();
    const sdk={getDocs:jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(snap(2))};
    const api=wrap(sdk);
    login('private-A'); const a=api.getDocs(ref);
    login('private-B'); await api.getDocs(ref);
    pending.resolve(snap(9)); await a;
    expect(reads(tracker.accountSnapshot())).toBe(2);
    expect(reads(tracker.accountSnapshot(),true)).toBe(0);
    login('private-A');
    expect(reads(tracker.accountSnapshot(),true)).toBe(9);
    expect(reads(tracker.accountSnapshot())).toBe(0);
    expect(sdk.getDocs).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(await tracker.report())).not.toMatch(/private-A|private-B|private-path/);
    expect(JSON.stringify(tracker.accountSnapshot())).not.toMatch(/private-A|private-B|private-path/);
});

test('old listener deliveries and stop after switch cannot enter new account counters',()=>{
    const {tracker,login,wrap}=setup();
    let deliver;
    const stop=jest.fn();
    const api=wrap({onSnapshot:jest.fn((r,next)=>{deliver=next;return stop;})});
    const next=jest.fn();
    login('A'); const unsub=api.onSnapshot(ref,next);
    login('B'); deliver(snap(4)); unsub();
    expect(tracker.accountSnapshot().current).toEqual({});
    login('A');
    expect(tracker.accountSnapshot().late['attendance|listen-delivery|server|initial'].documents).toBe(4);
    expect(tracker.accountSnapshot().late['attendance|listen|stop|direct'].events).toBe(1);
    expect(next).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
});

test('logout, same-account relogin and wipe prevent mixing generations or repopulation',async()=>{
    const {tracker,login,wrap}=setup();
    const pending=deferred();
    const api=wrap({getDocs:()=>pending.promise});
    login('A');const a=api.getDocs(ref);
    login(null);expect(tracker.accountSnapshot().authenticated).toBe(false);
    login('A');pending.resolve(snap(3));await a;
    expect(reads(tracker.accountSnapshot(),true)).toBe(3);
    const p=deferred();const b=wrap({getDocs:()=>p.promise}).getDocs(ref);
    await tracker.clear();p.resolve(snap(10));await b;
    expect(tracker.accountSnapshot().authenticated).toBe(false);
    expect(tracker.accountSnapshot().late).toEqual({});
});

test('batch built under another account is not attributed to the commit account',async()=>{
    const {tracker,login,wrap}=setup();
    const batch={set:jest.fn(function(){return this;}),commit:jest.fn().mockResolvedValue('ok')};
    const api=wrap({writeBatch:()=>batch});
    login('A');const b=api.writeBatch({});b.set(ref,{});
    login('B');expect(await b.commit()).toBe('ok');
    expect(tracker.accountSnapshot().current).toEqual({});
    expect(tracker.accountSnapshot().unattributed['attendance|batch-write|ok|batch'].documents).toBe(1);
    expect(batch.commit).toHaveBeenCalledTimes(1);
});

test('transaction retries retain original context across account change',async()=>{
    const {tracker,login,wrap}=setup();
    const tx={get:jest.fn().mockResolvedValue(snap(1)),set:jest.fn(function(){return this;})};
    const api=wrap({runTransaction:async(db,fn)=>{await fn(tx);login('B');return fn(tx);}});
    login('A');
    expect(await api.runTransaction({},async t=>{await t.get(ref);t.set(ref,{});return 'done';})).toBe('done');
    expect(tracker.accountSnapshot().current).toEqual({});
    login('A');
    expect(tracker.accountSnapshot().current['attendance|transaction-read|server|transaction'].documents).toBe(1);
    expect(tracker.accountSnapshot().late['attendance|transaction-read|server|transaction'].documents).toBe(1);
    expect(tracker.accountSnapshot().late['attendance|transaction-write|ok|transaction'].documents).toBe(1);
});

test('no confirmed auth or disagreement with SDK identity remains unattributed',async()=>{
    const tracker=createFirestoreTracker({storage:()=>undefined,schedule:()=>{}});
    let uid='not-confirmed';
    const sdk={getDocs:jest.fn().mockResolvedValue(snap(3))};
    const api=instrumentFirestore(sdk,tracker,Date.now,{getCurrentUid:()=>uid});
    await api.getDocs(ref);
    tracker.setAuthenticatedAccount('A');
    await api.getDocs(ref);
    uid='A';await api.getDocs(ref);
    const summary=tracker.accountSnapshot();
    expect(reads(summary)).toBe(3);
    expect(summary.unattributed['attendance|getDocs|server|direct'].documents).toBe(6);
    expect(sdk.getDocs).toHaveBeenCalledTimes(3);
});

test('duplicate auth notification does not invalidate an in-flight operation',async()=>{
    const {tracker,login,wrap}=setup();
    const p=deferred(); const api=wrap({getDocs:()=>p.promise});
    login('A'); const result=api.getDocs(ref);login('A');
    p.resolve(snap(4));await result;
    expect(reads(tracker.accountSnapshot())).toBe(4);
    expect(reads(tracker.accountSnapshot(),true)).toBe(0);
});

test('account retention is bounded, late evicted tokens cannot restore private partitions',async()=>{
    const {tracker,login,wrap}=setup();
    const p=deferred();const api=wrap({getDocs:()=>p.promise});
    login('old');const result=api.getDocs(ref);
    for(let i=0;i<16;i++)login('next-'+i);
    login('old');p.resolve(snap(7));await result;
    expect(reads(tracker.accountSnapshot(),true)).toBe(0);
    expect(reads(tracker.accountSnapshot())).toBe(0);
    expect(tracker.accountSnapshot().unattributed['attendance|getDocs|server|direct'].documents).toBe(7);
});

test('ordinary aggregate counts operations exactly once and exports no account partitions',async()=>{
    const {tracker,login,wrap}=setup();
    const api=wrap({getDocs:async()=>snap(5)});
    login('A');await api.getDocs(ref);
    login('B');await api.getDocs(ref);
    const report=await tracker.report();
    expect(report.sessions.at(-1).counters['attendance|getDocs|server|direct'].documents).toBe(10);
    expect(report.sessions.at(-1)).not.toHaveProperty('accountBuckets');
    expect(report.sessions.at(-1)).not.toHaveProperty('current');
    expect(reads(tracker.accountSnapshot())).toBe(5);
});
