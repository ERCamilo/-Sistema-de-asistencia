import {auth} from '../modules/data/firebase.js';
import FirebaseService from '../modules/services/FirebaseService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {state} from '../modules/core/AppState.js';
import {ensureAttendanceRange} from '../modules/services/PersistenceService.js';
import {claimLocalOwnership,getLocalOwnerRevision} from '../modules/services/LocalDataOwner.js';
import {adoptCloudOperationEpoch} from '../modules/services/CloudOperationRecovery.js';
test('same UID after ownership revision ABA cannot merge old attendance range',async()=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const firstRevision=getLocalOwnerRevision();
 const key='fixture-employee-2026-12-03',local={key,employeeId:'fixture-employee',date:'2026-12-03',projectId:'P1',updatedAt:1000,hoursWorked:8};
 const original=state.attendance;state.attendance={[key]:local};
 let enter,release;const entered=new Promise(r=>enter=r),waiting=new Promise(r=>release=r);
 FirebaseService.getAttendanceRange.mockImplementationOnce(async()=>{enter();return waiting;});
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([local]);
 const beforeWrites=indexedDBService.batchUpdate.mock.calls.length;
 try{
  const load=ensureAttendanceRange('2026-12-03','2026-12-03');await entered;
  claimLocalOwnership('B');claimLocalOwnership(uid);expect(getLocalOwnerRevision()).not.toBe(firstRevision);
  release({[key]:{...local,updatedAt:2000,hoursWorked:0}});
  await expect(load).rejects.toThrow(/datos locales cambiaron/i);
  expect(state.attendance[key].hoursWorked).toBe(8);expect(indexedDBService.batchUpdate.mock.calls.length).toBe(beforeWrites);
 }finally{release({});state.attendance=original;auth.currentUser=null;localStorage.clear();}
});
