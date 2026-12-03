import { IDBFactory } from 'fake-indexeddb';
import { createFirestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { instrumentFirestore } from '../modules/services/diagnostics/TrackedFirestore.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));

const emp={path:'users/secret-uid/employees/private-employee'};
const attendance={path:'users/secret-uid/attendance/2026-12-02'};
const snap=(n,fromCache=false,hasPendingWrites=false)=>({size:n,metadata:{fromCache,hasPendingWrites}});
const spyTracker=()=>({record:jest.fn()});
const events=(tracker,operation,outcome)=>tracker.record.mock.calls.map(([e])=>e).filter(e=>e.operation===operation && (!outcome||e.outcome===outcome));

test('direct calls preserve SDK arguments/results and separate attempt, cache, server and errors',async()=>{
    const error=Object.assign(new Error('secret payload'),{code:'permission-denied'});
    const sdk={getDoc:jest.fn().mockResolvedValue({exists:()=>true,metadata:{fromCache:true}}),
        getDocs:jest.fn().mockResolvedValue(snap(6)),getDocFromServer:jest.fn().mockResolvedValue({exists:()=>false,metadata:{fromCache:false}}),
        setDoc:jest.fn().mockResolvedValue(undefined),deleteDoc:jest.fn().mockRejectedValue(error),
        query:jest.fn().mockReturnValue({type:'query'})};
    const t=spyTracker(),api=instrumentFirestore(sdk,t);
    const input={secret:'never log'};
    const q=api.query({path:'users/secret-uid/employees'},input);
    expect(await api.getDocs(q)).toEqual(snap(6));
    expect(await api.getDoc(emp)).toBe(await sdk.getDoc.mock.results[0].value);
    await api.getDocFromServer(emp);
    await api.setDoc(emp,input,{merge:true});
    await expect(api.deleteDoc(attendance)).rejects.toBe(error);
    expect(sdk.setDoc).toHaveBeenCalledWith(emp,input,{merge:true});
    expect(sdk.getDoc).toHaveBeenCalledTimes(1);
    expect(events(t,'getDocs','server')[0]).toMatchObject({module:'employees',documents:6});
    expect(events(t,'getDoc','cache')[0].documents).toBe(1);
    expect(events(t,'getDocFromServer','server')[0].documents).toBe(0);
    expect(events(t,'deleteDoc','error')[0].error).toBe('permission-denied');
    expect(JSON.stringify(t.record.mock.calls)).not.toMatch(/secret|private-employee|2026-12-02/);
});

test('listener records lifecycle and delta, not all documents on every callback; preserves callbacks',()=>{
    const stop=jest.fn(),sdk={onSnapshot:jest.fn().mockReturnValue(stop)};
    const t=spyTracker(),api=instrumentFirestore(sdk,t);
    const next=jest.fn(),fail=jest.fn(),options={includeMetadataChanges:true};
    const unsub=api.onSnapshot(attendance,options,next,fail);
    const [,opts,onNext,onError]=sdk.onSnapshot.mock.calls[0];
    expect(opts).toBe(options);
    const first=snap(100,true),second={...snap(100),docChanges:()=>[{type:'modified'},{type:'removed'}]};
    onNext(first); onNext(second);
    onError({code:'unavailable'});
    unsub();unsub();
    expect(next.mock.calls).toEqual([[first],[second]]);
    expect(fail).toHaveBeenCalledTimes(1);
    expect(events(t,'listen-delivery').map(e=>[e.documents,e.outcome,e.reason])).toEqual([[100,'cache','initial'],[1,'server','change']]);
    expect(events(t,'listen','start')).toHaveLength(1);
    expect(events(t,'listen','stop')).toHaveLength(1);
    expect(sdk.onSnapshot).toHaveBeenCalledTimes(1);
});

test('transaction retries count reads per attempt but committed writes only once and preserve chaining',async()=>{
    const tx={get:jest.fn().mockResolvedValue({exists:()=>true,metadata:{fromCache:false}}),set:jest.fn(function(){return this;})};
    const sdk={runTransaction:jest.fn(async(db,fn)=>{await fn(tx);return fn(tx);})};
    const t=spyTracker(),api=instrumentFirestore(sdk,t);
    const options={maxAttempts:4};
    expect(await api.runTransaction({},async writer=>{
        await writer.get(emp);
        expect(writer.set(emp,{a:1})).toBe(writer);
        return 'result';
    },options)).toBe('result');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
    expect(sdk.runTransaction.mock.calls[0][2]).toBe(options);
    expect(tx.get).toHaveBeenCalledTimes(2);
    expect(events(t,'transaction-read','server')).toHaveLength(2);
    expect(events(t,'transaction-write','ok')).toEqual([expect.objectContaining({module:'employees',documents:1,count:1})]);
});

test('failed batch does not count confirmed documents, successful batch counts by collection',async()=>{
    const batch={set:jest.fn(function(){return this;}),delete:jest.fn(function(){return this;}),commit:jest.fn().mockRejectedValueOnce({code:'unavailable'}).mockResolvedValueOnce(undefined)};
    const sdk={writeBatch:jest.fn(()=>batch)},t=spyTracker(),api=instrumentFirestore(sdk,t);
    const b=api.writeBatch({});expect(b.set(emp,{}).delete(attendance)).toBe(b);
    await expect(b.commit()).rejects.toEqual({code:'unavailable'});
    expect(events(t,'batch-write','ok')).toHaveLength(0);
    expect(events(t,'batch-write','error').every(e=>e.documents===0)).toBe(true);
    await b.commit();
    expect(events(t,'batch-write','ok').map(e=>e.documents)).toEqual([1,1]);
});

test('local diagnostics preserve snapshots across reload, bound events and discard private fields',async()=>{
    const idb=new IDBFactory(), now=()=>Date.UTC(2026,11,2);
    const a=createFirestoreTracker({storage:()=>idb,now,schedule:()=>{},session:'synthetic-a'});
    for(let i=0;i<150;i++) a.record({module:'employees',operation:'getDoc',outcome:'server',documents:1,secret:'private'});
    a.record({module:'secret-uid',operation:'secret-op',outcome:'secret-outcome',reason:'secret-reason',error:'secret-error',payload:{password:'private'}});
    await a.flush();
    const b=createFirestoreTracker({storage:()=>idb,now,schedule:()=>{},session:'synthetic-b'});
    b.record({module:'attendance',operation:'setDoc',outcome:'ok',documents:1});
    const result=await b.report();
    expect(result.sessions).toHaveLength(2);
    expect(result.sessions[0].recent).toHaveLength(100);
    expect(result.sessions[0].counters['employees|getDoc|server|direct'].documents).toBe(150);
    expect(result.storageStatus).toBe('saved');
    expect(JSON.stringify(result)).not.toMatch(/secret|private|password|payload/);
});

test('local storage failure and tracker failures do not prevent business writes',async()=>{
    const tracker=createFirestoreTracker({storage:()=>undefined,schedule:()=>{},session:'test'});
    tracker.record({module:'attendance',operation:'setDoc',outcome:'ok',documents:1});
    expect((await tracker.report()).storageStatus).toBe('memory-only');
    const sdk={setDoc:jest.fn().mockResolvedValue('ok')};
    const api=instrumentFirestore(sdk,{record:()=>{throw Error('diagnostic-only');}});
    expect(await api.setDoc(attendance,{})).toBe('ok');
    expect(sdk.setDoc).toHaveBeenCalledTimes(1);
});

test('retention expires old tab/day snapshots and a full wipe cannot be undone by scheduled flush',async()=>{
    const idb=new IDBFactory();let time=Date.UTC(2026,10,20),schedule;
    const a=createFirestoreTracker({storage:()=>idb,now:()=>time,schedule:fn=>{schedule=fn;},session:'old'});
    a.record({module:'employees',operation:'getDoc',outcome:'server',documents:3});await a.flush();
    time=Date.UTC(2026,11,2);
    const b=createFirestoreTracker({storage:()=>idb,now:()=>time,schedule:fn=>{schedule=fn;},session:'new'});
    b.record({module:'attendance',operation:'getDocs',outcome:'server',documents:1});
    expect((await b.report()).sessions.map(s=>s.session)).toEqual(['new']);
    expect(await b.clear()).toBe(true);
    schedule(); b.record({module:'employees',operation:'getDoc',outcome:'server',documents:3});await b.flush();
    const c=createFirestoreTracker({storage:()=>idb,now:()=>time,schedule:()=>{},session:'after'});
    expect((await c.report()).sessions.map(s=>s.session)).toEqual(['after']);
});
