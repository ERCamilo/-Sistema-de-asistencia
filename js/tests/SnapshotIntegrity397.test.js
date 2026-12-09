import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';
import {auth,getDoc,setDoc} from '../modules/data/firebase.js';
import {prepareRestoredState} from '../modules/services/RestorePrepare.js';
import {gzipToBase64,splitIntoChunks} from '../modules/services/SnapshotCodec.js';
import {TextEncoder,TextDecoder} from 'node:util';
import {CompressionStream,DecompressionStream,ReadableStream} from 'node:stream/web';

const original=()=>({employees:[{id:'e1',name:'Fixture Ñ'}],positions:[],leaders:[],attendance:{'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',hoursWorked:8,present:true}},settings:{schemaVersion:4}});
const snap=data=>({exists:()=>true,data:()=>data});
beforeEach(()=>{
    jest.clearAllMocks();auth.currentUser={uid:'fixture-A'};_testResetAuthGeneration();
    Object.assign(globalThis,{TextEncoder,TextDecoder,CompressionStream,DecompressionStream,ReadableStream});
    getDoc.mockReset();setDoc.mockReset().mockResolvedValue(undefined);
});
afterEach(()=>{jest.restoreAllMocks();auth.currentUser=null;});
test('inline valid snapshot roundtrip',async()=>{
    getDoc.mockResolvedValueOnce(snap({state:original()}));
    expect((await FirebaseService.getSnapshot('fixture')).state).toEqual(original());
});
test('snapshot read cannot return data after ABA during the manifest read',async()=>{
    getDoc.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};return snap({state:original()});});
    await expect(FirebaseService.getSnapshot('fixture')).rejects.toMatchObject({code:'unauthenticated'});
});
test('chunk manifest read after switch cannot request any chunk of other account',async()=>{
    getDoc.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};return snap({encoding:'gzip-base64-chunked',chunkCount:2});});
    await expect(FirebaseService.getSnapshot('fixture')).rejects.toMatchObject({code:'unauthenticated'});
    expect(getDoc).toHaveBeenCalledTimes(1);
});
test.each([0,1.5,-1,1001])('invalid chunk count %s must fail before chunk reads',async chunkCount=>{
    getDoc.mockResolvedValueOnce(snap({encoding:'gzip-base64-chunked',chunkCount}));
    await expect(FirebaseService.getSnapshot('fixture')).rejects.toMatchObject({code:'failed-precondition'});
    expect(getDoc).toHaveBeenCalledTimes(1);
});
test('valid compressed chunks recover same contents',async()=>{
    const parts=splitIntoChunks(await gzipToBase64(JSON.stringify(original())),100);
    getDoc.mockResolvedValueOnce(snap({encoding:'gzip-base64-chunked',chunkCount:parts.length}));
    parts.forEach((data,index)=>getDoc.mockResolvedValueOnce(snap({snapshotId:'fixture',index,data})));
    expect((await FirebaseService.getSnapshot('fixture')).state).toEqual(original());
});
test('valid gzip from wrong snapshot must not be accepted',async()=>{
    const data=await gzipToBase64(JSON.stringify(original()));
    getDoc.mockResolvedValueOnce(snap({encoding:'gzip-base64-chunked',chunkCount:1})).mockResolvedValueOnce(snap({snapshotId:'other',index:0,data}));
    await expect(FirebaseService.getSnapshot('fixture')).rejects.toMatchObject({code:'failed-precondition'});
});
test.each([{state:[]},{state:'bad'},{encoding:'unknown',state:original()},{state:null}])('invalid manifest does not return restorable state',async manifest=>{
    getDoc.mockResolvedValueOnce(snap(manifest));
    await expect(FirebaseService.getSnapshot('fixture')).rejects.toMatchObject({code:'failed-precondition'});
});
test.each([
    p=>delete p.positions,p=>p.employees.push({id:'e1'}),p=>p.leaders.push({id:'bad/path'}),
    p=>p.attendance['no-date']={employeeId:'e1'},p=>p.attendance['e1-2026-12-01']=null
])('strict restore preflight refuses incomplete or ambiguous data',mutate=>{
    const p=original();mutate(p);
    expect(()=>prepareRestoredState(p,{strict:true})).toThrow();
});
test('strict preflight accepts intentional empty catalogs and derives legacy attendance date',()=>{
    const p=original();delete p.attendance['e1-2026-12-01'].date;
    const out=prepareRestoredState(p,{strict:true,now:2000});
    expect(out.positions).toEqual([]);expect(out.dateKeys).toEqual(['2026-12-01']);
    expect(out.attendance['e1-2026-12-01'].date).toBe('2026-12-01');
});

test('new unicode snapshot uses UTF-8 byte size to decide compression',async()=>{
    const p=original();p.employees[0].notes='漢'.repeat(300000);
    await FirebaseService.createSnapshot(p,'pre-restore','pre-restore');
    expect(setDoc).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
        encoding:'gzip-base64',state:null,metadata:expect.objectContaining({size:expect.any(Number)})
    }));
    expect(setDoc.mock.calls[0][1].metadata.size).toBeGreaterThan(800000);
});
test('chunk fan-out stops after first group when session changes',async()=>{
    getDoc.mockResolvedValueOnce(snap({encoding:'gzip-base64-chunked',chunkCount:20}));
    getDoc.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};return snap({snapshotId:'fixture',index:0,data:'bad'});});
    await expect(FirebaseService.getSnapshot('fixture')).rejects.toMatchObject({code:'unauthenticated'});
    expect(getDoc.mock.calls.length).toBeLessThanOrEqual(9);
});

test('strict restore rejects a key that the daily outbox cannot enumerate even if the row has a date',()=>{
    const p=original();
    p.attendance={malformed:{employeeId:'e1',date:'2026-12-01',hoursWorked:8}};
    expect(()=>prepareRestoredState(p,{strict:true})).toThrow();
});
