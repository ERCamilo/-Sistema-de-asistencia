import 'fake-indexeddb/auto';
import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import localDB from '../modules/services/IndexedDBService.js';
import {auth,setDoc,getDoc} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {buildPayrollClosure,buildPayrollClosureSnapshot} from '../modules/features/payroll/PayrollClosure.js';

if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const A='fixture-A';
const main=()=>({employees:[{id:'e1',loans:[{id:'loan1',amount:1000,payments:[{id:'payment1',amount:250}]}]}],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}});
const options={reason:'pre-restore',collectLocalFinancial:true};
const closureFixture=()=>{
    const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,rows:[{_employeeId:'e1',_number:'1',_employeeName:'Synthetic',_brutoOriginal:1000,_loans:250,monto:750}]};
    return buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
};
let db,closure,read,seq=0;
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:A};globalThis.currentUser={uid:A};claimLocalOwnership(A);_testResetAuthGeneration();
    setDoc.mockReset().mockResolvedValue(undefined);getDoc.mockReset();
    db=new IndexedDBService('financial-collector397-'+(++seq));await db.init();
    read=jest.fn(()=>db.readSnapshotFinancialSurface());localDB.readSnapshotFinancialSurface=read;
    closure=closureFixture();
    await db.update('payrollClosures',closure);
    await db.update('pettyCashProjects',{id:'pc1',name:'Synthetic'});
    await db.update('pettyCashPeriods',{id:'period1',projectId:'pc1',status:'cerrada'});
    await db.update('pettyCashMovements',{id:'m1',projectId:'pc1',periodId:'period1',amount:350,hasReceipt:true,localDraft:false});
});
afterEach(()=>{db.db.close();auth.currentUser=null;globalThis.currentUser=null;localStorage.clear();jest.restoreAllMocks();});
const manifest=()=>setDoc.mock.calls.map(c=>c[1]).find(v=>v?.metadata);
test('F02.5e.1 local snapshot includes durable financial data even if cash tab was never opened',async()=>{
    const original=main();
    const id=await FirebaseService.createSnapshot(original,'pre-restore',options);
    const data=manifest();
    expect(read).toHaveBeenCalledTimes(1);
    expect(data.state.payrollClosures).toEqual([closure]);
    expect(data.state.pettyCash.movements).toEqual(expect.arrayContaining([expect.objectContaining({id:'m1',amount:350})]));
    expect(data.metadata.financialCoverage).toMatchObject({mode:'local-only',receiptBlobsIncluded:false});
    getDoc.mockResolvedValueOnce({exists:()=>true,data:()=>data});
    expect((await FirebaseService.getSnapshot(id)).state.employees).toEqual(original.employees);
    expect(original.payrollClosures).toBeUndefined();
});
test('F02.5e.1 incomplete in-memory cash is not authoritative for backup',async()=>{
    const input={...main(),pettyCash:{projects:[],periods:[],movements:[]}};
    await FirebaseService.createSnapshot(input,'pre-restore',options);
    expect(manifest().state.pettyCash.movements[0].id).toBe('m1');
});
test('F02.5e.1 financial read rejection must not publish a backup',async()=>{
    read.mockRejectedValueOnce(Error('fixture read failure'));
    await expect(FirebaseService.createSnapshot(main(),'pre-restore',options)).rejects.toThrow('fixture read failure');
    expect(setDoc).not.toHaveBeenCalled();
});
test('F02.5e.1 other local owner cannot publish local financial data',async()=>{
    claimLocalOwnership('fixture-B');
    await expect(FirebaseService.createSnapshot(main(),'pre-restore',options)).rejects.toMatchObject({code:'unauthenticated'});
    expect(read).not.toHaveBeenCalled();expect(setDoc).not.toHaveBeenCalled();
});
test('F02.5e.1 ABA during financial read invalidates the whole snapshot',async()=>{
    read.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:A};return {payrollClosures:[closure],pettyCash:{projects:[],periods:[],movements:[]}};});
    await expect(FirebaseService.createSnapshot(main(),'pre-restore',options)).rejects.toMatchObject({code:'unauthenticated'});
    expect(setDoc).not.toHaveBeenCalled();
});
test('F02.5e.1 supplied remote migration backup never borrows local financial records',async()=>{
    await FirebaseService.createSnapshot(main(),'pre-restore','pre-migration-v4');
    expect(read).not.toHaveBeenCalled();expect(manifest().state.payrollClosures).toBeUndefined();
});

test('F02.5e.1 freeze main payload while reading financial records; keep input immutable',async()=>{
    const input=main();
    let resume,entered;
    const waiting=new Promise(resolve=>{resume=resolve;});
    const started=new Promise(resolve=>{entered=resolve;});
    read.mockImplementationOnce(async()=>{entered();await waiting;return db.readSnapshotFinancialSurface();});
    const pending=FirebaseService.createSnapshot(input,'pre-restore',options);
    await started;
    input.employees[0].loans[0].payments[0].amount=999;
    resume();
    await pending;
    expect(manifest().state.employees[0].loans[0].payments[0].amount).toBe(250);
    expect(input.employees[0].loans[0].payments[0].amount).toBe(999);
});
test('F02.5e.1 owner changes while collecting even if SDK session remains unchanged',async()=>{
    read.mockImplementationOnce(async()=>{const surface=await db.readSnapshotFinancialSurface();claimLocalOwnership('fixture-B');return surface;});
    await expect(FirebaseService.createSnapshot(main(),'pre-restore',options)).rejects.toMatchObject({code:'unauthenticated'});
    expect(setDoc).not.toHaveBeenCalled();
});
test('F02.5e.1 malformed partial financial result is not accepted as empty data',async()=>{
    read.mockResolvedValueOnce({payrollClosures:[],pettyCash:{projects:[],periods:[]}});
    await expect(FirebaseService.createSnapshot(main(),'pre-restore',options)).rejects.toMatchObject({code:'failed-precondition'});
    expect(setDoc).not.toHaveBeenCalled();
});
test('F02.5e.1 intentionally empty durable financial collections are valid, not unknown remote coverage',async()=>{
    for(const store of ['payrollClosures','pettyCashProjects','pettyCashPeriods','pettyCashMovements'])await db.clear(store);
    await FirebaseService.createSnapshot(main(),'pre-restore',options);
    expect(manifest().state.pettyCash).toEqual({projects:[],periods:[],movements:[]});
    expect(manifest().state.payrollClosures).toEqual([]);
    expect(manifest().state.pettyCashCoverage).toEqual({mode:'local-only',remoteSynced:false});
});
test('current payroll identity-only payment refs are compatible with coherent backup',async()=>{
    const input=main();
    const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,rows:[{_employeeId:'e1',_number:'1',_employeeName:'Fixture',_brutoOriginal:1000,_loans:250,monto:750}],
        paymentRefs:[{employeeId:'e1',loanId:'loan1',paymentId:'payment1'}]};
    await db.clear('payrollClosures');
    await db.update('payrollClosures',buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))}));
    await db.update('employees',input.employees[0]);
    await FirebaseService.createSnapshot(input,'pre-restore',options);
    expect(manifest().state.payrollClosures[0].paymentRefs).toEqual(opts.paymentRefs);
    input.employees[0].loans[0].payments[0].amount=900;
    setDoc.mockClear();
    await expect(FirebaseService.createSnapshot(input,'pre-restore',options)).rejects.toMatchObject({code:'failed-precondition'});
    expect(setDoc).not.toHaveBeenCalled();
});
