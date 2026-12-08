import {auth} from '../modules/data/firebase.js';
import {EmployeeRepository} from '../modules/services/EmployeeRepository.js';
import FirebaseService,{_testResetAuthGeneration} from 'actual/services/FirebaseService.js';
import {MainSyncStore} from '../modules/services/MainSyncStore.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {createEntityUploadTracker} from '../modules/services/EntityUploadTracker.js';

const employee={id:'same-id',updatedAt:1000};
const row=(key,ownerUid)=>({key,kind:'entities',employees:[employee],positions:[],leaders:[],schemaVersion:3,status:'pending',ownerUid});
const success=items=>({written:items.length,saved:items});
let owner='A',generation=1;
function guards(){
    return {hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,cloudWatermark:()=>0,
        captureEntityContext:()=>({expectedUid:owner,expectedGeneration:generation}),
        isEntityContextCurrent:c=>c?.expectedUid===owner&&c.expectedGeneration===generation,
        saveEntities:jest.fn().mockResolvedValue(undefined),onCloudResult:jest.fn()};
}
beforeEach(()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:'A'};owner='A';generation=1;
    claimLocalOwnership('A');_testResetAuthGeneration();FirebaseService.resetEntityUploadTrackers();
    indexedDBService.getAll.mockReset().mockResolvedValue([]);
    indexedDBService.update.mockReset().mockResolvedValue(1);
    indexedDBService.delete.mockReset().mockResolvedValue(undefined);
});
afterEach(()=>{jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});

test('F02.3: same entity ID and timestamp must still upload in another account',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await FirebaseService.saveEntities([employee],[],[],3);
    auth.currentUser={uid:'B'};claimLocalOwnership('B');
    await FirebaseService.saveEntities([employee],[],[],3);
    expect(emp).toHaveBeenCalledTimes(2);
});

test('F02.3: legacy unscoped watermark cannot confirm a new account write',()=>{
    const key='fixture-watermark';
    localStorage.setItem(key,JSON.stringify([[employee.id,1000]]));
    const tracker=createEntityUploadTracker(key,{getOwner:()=>owner});
    expect(tracker.filterChanged([employee])).toEqual([employee]);
});

test('F02.3: outbox sends only matching owner and preserves foreign and unowned rows',async()=>{
    indexedDBService.getAll.mockResolvedValue([row(1,'B'),row(2,undefined),row(3,'A')]);
    const g=guards();await MainSyncStore.flush(g);
    expect(g.saveEntities).toHaveBeenCalledTimes(1);
    expect(g.onCloudResult).toHaveBeenCalledWith(true,null,row(3,'A'));
    expect(indexedDBService.delete.mock.calls.map(c=>c[1])).toEqual([3]);
});

test('F02.3: context changed while claiming row prevents SDK call and success',async()=>{
    indexedDBService.getAll.mockResolvedValue([row(1,'A')]);
    const g=guards();
    indexedDBService.commitEntityOutbox.mockImplementationOnce(async()=>{owner='B';generation++;return true;});
    await MainSyncStore.flush(g);
    expect(g.saveEntities).not.toHaveBeenCalled();
    expect(g.onCloudResult).not.toHaveBeenCalled();
});

test('F02.3: logout/login of same UID during cloud await does not acknowledge stale entry',async()=>{
    indexedDBService.getAll.mockResolvedValue([row(1,'A')]);
    const g=guards();
    g.saveEntities.mockImplementation(async()=>{generation++;});
    await MainSyncStore.flush(g);
    expect(indexedDBService.delete).not.toHaveBeenCalled();
    expect(g.onCloudResult).not.toHaveBeenCalled();
});

test('F02.3: scoped watermark survives reload only for its owner, and cannot regress',()=>{
    const key='fixture-account-watermark';
    const a=createEntityUploadTracker(key,{getOwner:()=>owner});
    a.markUploaded([{...employee,updatedAt:2000}]);
    a.markUploaded([employee]);
    const reload=createEntityUploadTracker(key,{getOwner:()=>owner});
    expect(reload.filterChanged([{...employee,updatedAt:1500}])).toEqual([]);
    owner='B';
    expect(reload.filterChanged([employee])).toEqual([employee]);
    reload.markUploaded([employee]);
    owner='A';
    expect(reload.filterChanged([employee])).toEqual([employee]);
});

test('F02.3: late external confirmation cannot mark a different account',async()=>{
    const context=FirebaseService.captureEntitySyncContext();
    auth.currentUser={uid:'B'};claimLocalOwnership('B');
    FirebaseService.markEmployeesUploaded([employee],context);
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await FirebaseService.saveEntities([employee],[],[],3);
    expect(emp).toHaveBeenCalledTimes(1);
});

test('F02.3: no verified context means no entity upload, even if local owner marker exists',async()=>{
    indexedDBService.getAll.mockResolvedValue([row(1,'A')]);
    const g=guards();g.captureEntityContext=()=>null;
    await MainSyncStore.flush(g);
    expect(g.saveEntities).not.toHaveBeenCalled();
    expect(g.onCloudResult).not.toHaveBeenCalled();
});

test('F02.4b: equal timestamp does not hide changed entity content',async()=>{
    const emp=jest.spyOn(EmployeeRepository,'saveMany').mockImplementation(async items=>success(items));
    await FirebaseService.saveEntities([{...employee,name:'first'}],[],[],3);
    await FirebaseService.saveEntities([{...employee,name:'changed'}],[],[],3);
    await FirebaseService.saveEntities([{...employee,name:'changed'}],[],[],3);
    expect(emp.mock.calls.map(call=>call[0][0].name)).toEqual(['first','changed']);
});

test('F02.4b: after reload a timestamp alone is not proof of equal content',()=>{
    const key='fixture-content-watermark';
    const a=createEntityUploadTracker(key,{getOwner:()=>owner});
    a.markUploaded([{...employee,name:'first'}]);
    const reload=createEntityUploadTracker(key,{getOwner:()=>owner});
    expect(reload.filterChanged([{...employee,name:'changed'}])).toEqual([{...employee,name:'changed'}]);
});

test('F02.4b: unverifiable or oversized content cannot suppress an equal-timestamp change',()=>{
    const a=createEntityUploadTracker(null,{getOwner:()=>owner});
    const large={...employee,name:'x'.repeat(1100000)};
    a.markUploaded([large]);expect(a.filterChanged([large])).toEqual([large]);
    const unverifiable={...employee,extra:undefined};
    a.markUploaded([unverifiable]);expect(a.filterChanged([unverifiable])).toEqual([unverifiable]);
});
