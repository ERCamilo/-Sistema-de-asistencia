import {auth} from '../modules/data/firebase.js';
import FirebaseService from '../modules/services/FirebaseService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {state} from '../modules/core/AppState.js';
import {ensureAttendanceRange} from '../modules/services/PersistenceService.js';
import {eraseCloudData} from '../modules/services/DataOps.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import {adoptCloudOperationEpoch} from '../modules/services/CloudOperationRecovery.js';
test('range lock is retained through local attendance persistence, refusing concurrent primary erase',async()=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const original=state.attendance;
 const saved=Object.getOwnPropertyDescriptor(navigator,'locks');
 const held=new Set();
 const locks={request:async(name,options,f)=>{
  if(held.has(name))return f(null);
  held.add(name);try{return await f({name,mode:options.mode});}finally{held.delete(name);}
 }};
 Object.defineProperty(navigator,'locks',{value:locks,configurable:true});
 const key='fixture-employee-2026-12-02',local={key,employeeId:'fixture-employee',date:'2026-12-02',projectId:'P1',updatedAt:1000,hoursWorked:8};
 state.attendance={[key]:local};
 let enter,release;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);
 FirebaseService.getAttendanceRange.mockResolvedValueOnce({});
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([local]);
 indexedDBService.batchUpdate.mockImplementationOnce(async()=>{enter();await wait;return 1;});
 const cloudDelete=jest.fn(async()=>({deleted:1}));
 try{
  const range=ensureAttendanceRange('2026-12-02','2026-12-02');await entered;
  const result=await eraseCloudData({},{locks,canDiscardMainQueue:async()=>true,purgePending:async()=>true,deleteCloud:cloudDelete});
  expect(result).toMatchObject({ok:false,reason:'dataset-replacement-busy'});expect(cloudDelete).not.toHaveBeenCalled();
  release();expect((await range).count).toBe(1);expect(state.attendance[key].hoursWorked).toBe(8);
  expect(await eraseCloudData({},{locks,canDiscardMainQueue:async()=>true,purgePending:async()=>true,deleteCloud:cloudDelete})).toMatchObject({ok:true});
  expect(cloudDelete).toHaveBeenCalledTimes(1);
 }finally{release();state.attendance=original;auth.currentUser=null;localStorage.clear();if(saved)Object.defineProperty(navigator,'locks',saved);else delete navigator.locks;}
});
