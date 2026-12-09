import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';
import {auth,setDoc,doc,getDoc,runTransaction} from '../modules/data/firebase.js';
import {EmployeeRepository} from '../modules/services/EmployeeRepository.js';
import {PositionRepository} from '../modules/services/PositionRepository.js';
import {LeaderRepository} from '../modules/services/LeaderRepository.js';
import {Notification} from '../modules/components/Notification.js';
import {SyncStatus} from '../modules/services/SyncStatus.js';

const parent=()=>({schemaVersion:1,employees:[{id:'e1',updatedAt:100},{id:'e2',updatedAt:100}],positions:[{id:'p1',updatedAt:100}],leaders:[{id:'l1',updatedAt:100}],settings:{localUpdatedAt:100,theme:'dark'}});
const success=items=>({written:items.length,saved:items,failed:[]});
let snapshot,settings,employees,positions,leaders,notice,remoteParent;
const marks=()=>setDoc.mock.calls.filter(c=>c[1]?.schemaVersion===4);
beforeEach(()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:'fixture-A'};_testResetAuthGeneration();
    FirebaseService.resetEntityUploadTrackers();
    setDoc.mockReset().mockResolvedValue(undefined);
    remoteParent=parent();
    runTransaction.mockReset().mockImplementation(async(_db,fn)=>fn({
        get:async()=>({exists:()=>!!remoteParent,data:()=>remoteParent}),
        set:(ref,data,opts)=>{setDoc(ref,data,opts);}
    }));
    snapshot=jest.spyOn(FirebaseService,'createSnapshot').mockResolvedValue('snapshot-fixture');
    settings=jest.spyOn(FirebaseService,'saveSettings').mockResolvedValue(undefined);
    employees=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    positions=jest.spyOn(PositionRepository,'saveMany').mockImplementation(async items=>success(items));
    leaders=jest.spyOn(LeaderRepository,'saveMany').mockImplementation(async items=>success(items));
    notice=jest.spyOn(Notification,'success').mockImplementation(()=>{});
});
afterEach(()=>{jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});

test('F02.5c happy: complete migration only marks v4 after all catalog and settings receipts',async()=>{
    const p=parent(),result=await FirebaseService.migrateIfNeeded(p);
    expect(result).toEqual({migrated:true,count:4});
    expect(marks()).toHaveLength(1);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.invocationCallOrder[0]).toBeLessThan(employees.mock.invocationCallOrder[0]);
    expect(settings.mock.invocationCallOrder[0]).toBeLessThan(setDoc.mock.invocationCallOrder[0]);
    expect(p.schemaVersion).toBe(1);
});
test.each(['employees','positions','leaders'])('F02.5c partial %s fulfillment cannot mark schema or report success',async kind=>{
    ({employees,positions,leaders}[kind]).mockImplementationOnce(async items=>({written:0,saved:[],failed:[{id:items[0].id,code:'unavailable'}]}));
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'unavailable'});
    expect(marks()).toHaveLength(0);expect(notice).not.toHaveBeenCalled();
});
test('F02.5c no snapshot receipt means no catalog writes',async()=>{
    snapshot.mockResolvedValueOnce(undefined);
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toBeInstanceOf(Error);
    expect(employees).not.toHaveBeenCalled();expect(marks()).toHaveLength(0);
});
test('F02.5c session switch during snapshot never starts new catalog writes',async()=>{
    snapshot.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};return 'snapshot-fixture';});
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'unauthenticated'});
    expect(employees).not.toHaveBeenCalled();expect(marks()).toHaveLength(0);
});
test('F02.5c ABA during settings does not mark schema or report success',async()=>{
    settings.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};auth.currentUser={uid:'fixture-A'};});
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'unauthenticated'});
    expect(marks()).toHaveLength(0);expect(notice).not.toHaveBeenCalled();
});
test('F02.5c auth change while marking schema cannot notify success',async()=>{
    setDoc.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};});
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'unauthenticated'});
    expect(notice).not.toHaveBeenCalled();
});
test.each([
    ['missing id',p=>p.employees.push({name:'synthetic'})],
    ['duplicate id',p=>p.positions.push({...p.positions[0],name:'other'})],
    ['invalid path',p=>p.leaders.push({id:'bad/path'})]
])('F02.5c %s is not silently omitted from migration',async(_,mutate)=>{
    const p=parent();mutate(p);
    await expect(FirebaseService.migrateIfNeeded(p)).rejects.toMatchObject({code:'invalid-argument'});
    expect(employees).not.toHaveBeenCalled();expect(marks()).toHaveLength(0);
});

test('F02.5c v3 without inline roster migrates settings only',async()=>{
    remoteParent={schemaVersion:3,settings:{theme:'dark'}};
    expect(await FirebaseService.migrateIfNeeded(remoteParent)).toEqual({migrated:true,count:0});
    expect(employees).not.toHaveBeenCalled();expect(positions).not.toHaveBeenCalled();expect(leaders).not.toHaveBeenCalled();
    expect(settings).toHaveBeenCalledTimes(1);expect(marks()).toHaveLength(1);
});
test('F02.5c missing legacy timestamps use the same deterministic baseline on retry',async()=>{
    const p=parent();delete p.employees[0].updatedAt;remoteParent=p;
    positions.mockResolvedValueOnce({written:0,saved:[],failed:[{id:'p1',code:'unavailable'}]});
    await expect(FirebaseService.migrateIfNeeded(p)).rejects.toBeInstanceOf(Error);
    await FirebaseService.migrateIfNeeded(p);
    expect(employees.mock.calls[0][0]).toEqual(employees.mock.calls[1][0]);
    expect(employees.mock.calls[0][0][0].updatedAt).toBe(0);
    expect(snapshot.mock.calls[0][0].employees[0].updatedAt).toBeUndefined();
    expect(p.employees[0].updatedAt).toBeUndefined();
});
test('F02.5c settings read failure cannot seed blindly or mark schema',async()=>{
    settings.mockRestore();
    getDoc.mockRejectedValueOnce(Object.assign(Error('synthetic offline'),{code:'unavailable'}));
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'unavailable'});
    expect(setDoc).not.toHaveBeenCalled();expect(notice).not.toHaveBeenCalled();
});
test.each(['employee','position','leader'])('F02.5c %s migration copy never overwrites a divergent existing document',async kind=>{
    const [repo,spy]=({employee:[EmployeeRepository,employees],position:[PositionRepository,positions],leader:[LeaderRepository,leaders]})[kind];
    spy.mockRestore();
    const write=jest.fn(),local={id:'fixture',updatedAt:100,name:'original'};
    runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:async()=>({exists:()=>true,data:()=>({...local,updatedAt:200,name:'newer'})}),set:write}));
    const result=await repo.saveMany([local],{mergeRemote:true,migrationCopy:true,suppressSyncStatus:true,ensureCurrent:()=>true});
    expect(result).toMatchObject({written:0,saved:[],failed:[{id:'fixture',code:'failed-precondition'}]});
    expect(write).not.toHaveBeenCalled();
});
test.each(['employee','position','leader'])('F02.5c %s retry recognizes an identical granular copy without rewriting',async kind=>{
    const [repo,spy]=({employee:[EmployeeRepository,employees],position:[PositionRepository,positions],leader:[LeaderRepository,leaders]})[kind];
    spy.mockRestore();
    const write=jest.fn(),local={id:'fixture',updatedAt:100,name:'original'};
    runTransaction.mockImplementationOnce(async(_db,fn)=>fn({get:async()=>({exists:()=>true,data:()=>({name:'original',updatedAt:100,id:'fixture'})}),set:write}));
    expect(await repo.saveMany([local],{mergeRemote:true,migrationCopy:true,suppressSyncStatus:true,ensureCurrent:()=>true})).toMatchObject({written:1,saved:[local],failed:[]});
    expect(write).not.toHaveBeenCalled();
});
test('F02.5c snapshot success after a session change is not a valid receipt',async()=>{
    snapshot.mockRestore();
    setDoc.mockImplementationOnce(async()=>{auth.currentUser={uid:'fixture-B'};});
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'unauthenticated'});
    expect(employees).not.toHaveBeenCalled();expect(marks()).toHaveLength(0);
});


test('F02.5c concurrent legacy catalog edit cannot be hidden by final schema marker',async()=>{
    settings.mockImplementationOnce(async()=>{remoteParent={...parent(),employees:[...parent().employees,{id:'e3',updatedAt:200}]};});
    await expect(FirebaseService.migrateIfNeeded(parent())).rejects.toMatchObject({code:'failed-precondition'});
    expect(marks()).toHaveLength(0);expect(notice).not.toHaveBeenCalled();
});
test('F02.5c failed migration must not confirm upload watermark; completed retry can',async()=>{
    const p=parent();
    positions.mockResolvedValueOnce({written:0,saved:[],failed:[{id:'p1',code:'unavailable'}]});
    await expect(FirebaseService.migrateIfNeeded(p)).rejects.toBeInstanceOf(Error);
    expect(localStorage.getItem('entityUpload.employees.v1')).toBeNull();
    await FirebaseService.migrateIfNeeded(p);
    expect(localStorage.getItem('entityUpload.employees.v1')).not.toBeNull();
});
