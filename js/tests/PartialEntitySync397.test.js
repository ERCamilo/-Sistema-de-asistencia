import {auth} from '../modules/data/firebase.js';
import {EmployeeRepository} from '../modules/services/EmployeeRepository.js';
import {PositionRepository} from '../modules/services/PositionRepository.js';
import {LeaderRepository} from '../modules/services/LeaderRepository.js';
import {MainSyncStore} from '../modules/services/MainSyncStore.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';

const entities=(prefix,n)=>Array.from({length:n},(_,i)=>({id:prefix+i,updatedAt:1000}));
const employees=entities('e',5),positions=entities('p',2),leaders=entities('l',1);
const entry={key:1,kind:'entities',employees,positions,leaders,schemaVersion:3,status:'pending',ownerUid:'fixture-A',ts:1000};
const success=items=>({written:items.length,saved:items});
const failure=code=>Object.assign(Error('synthetic failure'),{code});
function guards(){
    return {hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,captureEntityContext:()=>FirebaseService.captureEntitySyncContext(),isEntityContextCurrent:c=>FirebaseService.isEntitySyncContextCurrent(c),
        saveEntities:(...args)=>FirebaseService.saveEntities(...args),onCloudResult:jest.fn()};
}
beforeEach(()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:'fixture-A'};
    _testResetAuthGeneration();FirebaseService.resetEntityUploadTrackers();
    indexedDBService.getAll.mockReset().mockResolvedValue([]);
    indexedDBService.update.mockReset().mockResolvedValue(1);
    indexedDBService.delete.mockReset().mockResolvedValue(undefined);
});
afterEach(()=>{jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});

test('F02: 4/5 employee writes cannot acknowledge the full outbox entry; retry only unconfirmed employee',async()=>{
    let fail=true;
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>{
        const saved=fail?items.filter(e=>e.id!=='e2'):items;
        return {written:saved.length,saved,failed:fail?[{id:'e2',code:'unavailable'}]:[]};
    });
    const pos=jest.spyOn(PositionRepository,'saveMany').mockImplementation(async items=>success(items));
    const lead=jest.spyOn(LeaderRepository,'saveMany').mockImplementation(async items=>success(items));
    indexedDBService.getAll.mockResolvedValue([entry]);
    const g=guards();await MainSyncStore.flush(g);
    expect(g.onCloudResult).toHaveBeenCalledWith(false,expect.any(Error),entry);
    expect(indexedDBService.delete).not.toHaveBeenCalledWith('mainSyncOutbox',1);
    const retained=indexedDBService.update.mock.calls.find(c=>c[0]==='mainSyncOutbox')?.[1];
    expect(retained).toMatchObject({key:1,status:'pending',attempts:1});
    expect(pos).toHaveBeenCalledTimes(1);expect(lead).toHaveBeenCalledTimes(1);
    fail=false;indexedDBService.getAll.mockResolvedValue([retained]);
    await MainSyncStore.flush(g);
    expect(emp.mock.calls[1][0]).toEqual([employees[2]]);
    expect(pos).toHaveBeenCalledTimes(1);expect(lead).toHaveBeenCalledTimes(1);
    expect(indexedDBService.delete).toHaveBeenCalledWith('mainSyncOutbox',1);
    expect(g.onCloudResult).toHaveBeenLastCalledWith(true,null,retained);
});

test.each([['position',PositionRepository],['leader',LeaderRepository]])('F02: partial %s writes must reject rather than report success',async(_,repo)=>{
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    jest.spyOn(PositionRepository,'saveMany').mockImplementation(async items=>success(items));
    jest.spyOn(LeaderRepository,'saveMany').mockImplementation(async items=>success(items));
    repo.saveMany.mockImplementation(async items=>({written:0,saved:[],failed:items.map(item=>({id:item.id,code:'permission-denied'}))}));
    await expect(FirebaseService.saveEntities(employees,positions,leaders,3)).rejects.toMatchObject({code:'permission-denied'});
});

test('F02: repository returns the failures explicitly without backend message or payload',async()=>{
    const actual=jest.requireActual('../modules/services/EmployeeRepository.js').EmployeeRepository;
    jest.spyOn(actual,'saveOne').mockImplementation(async item=>{
        if(item.id==='e2')throw failure('failed-precondition');
    });
    const result=await actual.saveMany(employees);
    expect(result.written).toBe(4);
    expect(result.failed).toEqual([{id:'e2',code:'failed-precondition'}]);
    expect(JSON.stringify(result.failed)).not.toContain('synthetic failure');
});

test('F02: direct entity save aborted by account switch cannot be acknowledged',async()=>{
    let complete;const pending=new Promise(resolve=>{complete=resolve;});
    jest.spyOn(EmployeeRepository,'saveMany').mockReturnValue(pending);
    const save=FirebaseService.saveEntities(employees,positions,leaders,3);
    const rejection=expect(save).rejects.toMatchObject({code:'unauthenticated'});
    auth.currentUser={uid:'fixture-B'};
    complete(success(employees));
    await rejection;
    expect(localStorage.getItem('entityUpload.employees.v1')).toBeNull();
});

test('F02: permanent partial failure retains the entry as dead; successes are not repeated on manual retry',async()=>{
    let fail=true;
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>{
        const saved=fail?items.filter(e=>e.id!=='e2'):items;
        return {written:saved.length,saved,failed:fail?[{id:'e2',code:'failed-precondition'}]:[]};
    });
    jest.spyOn(PositionRepository,'saveMany').mockImplementation(async items=>success(items));
    jest.spyOn(LeaderRepository,'saveMany').mockImplementation(async items=>success(items));
    indexedDBService.getAll.mockResolvedValue([entry]);
    const g=guards();await MainSyncStore.flush(g);
    const retained=indexedDBService.update.mock.calls.find(c=>c[0]==='mainSyncOutbox')[1];
    expect(retained).toMatchObject({status:'dead',attempts:1});
    expect(g.onCloudResult.mock.calls[0][1]).toMatchObject({code:'failed-precondition',failedCount:1});
    expect(JSON.stringify(g.onCloudResult.mock.calls[0][1])).not.toContain('e2');
    expect(indexedDBService.delete).not.toHaveBeenCalledWith('mainSyncOutbox',1);
    indexedDBService.getAll.mockResolvedValue([retained]);await MainSyncStore.requeueDeadEntries("fixture-A");
    const revived=indexedDBService.update.mock.calls.at(-1)[1];
    fail=false;indexedDBService.getAll.mockResolvedValue([revived]);await MainSyncStore.flush(g);
    expect(emp.mock.calls[1][0]).toEqual([employees[2]]);
    expect(indexedDBService.delete).toHaveBeenCalledWith('mainSyncOutbox',1);
});

test('F02: mixed failure cannot prematurely dead-letter transient work',async()=>{
    jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>({
        written:3,saved:items.slice(2),failed:[{id:items[0].id,code:'permission-denied'},{id:items[1].id,code:'unavailable'}]
    }));
    jest.spyOn(PositionRepository,'saveMany').mockImplementation(async items=>success(items));
    jest.spyOn(LeaderRepository,'saveMany').mockImplementation(async items=>success(items));
    await expect(FirebaseService.saveEntities(employees,positions,leaders,3)).rejects.toMatchObject({code:'unavailable',failedCount:2});
});

test('F02: absent session is not a successful direct batch',async()=>{
    auth.currentUser=null;
    const actual=jest.requireActual('../modules/services/EmployeeRepository.js').EmployeeRepository;
    const result=await actual.saveMany(employees);
    expect(result).toMatchObject({written:0,saved:[],failed:employees.map(item=>({id:item.id,code:'unauthenticated'}))});
    await expect(FirebaseService.saveEntities(employees,positions,leaders,3)).rejects.toMatchObject({code:'unauthenticated'});
});
