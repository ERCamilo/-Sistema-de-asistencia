import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
import FirebaseService from '../modules/services/FirebaseService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import {state} from '../modules/core/AppState.js';
import {ensureAttendanceRange,ensureAllAttendanceHistory} from '../modules/services/PersistenceService.js';
import {beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery,adoptCloudOperationEpoch,clearPrimaryEraseHoldAfterVerifiedReplacement} from '../modules/services/CloudOperationRecovery.js';
import {isDownloadPaused} from '../modules/services/SyncPauseService.js';

test.each([false,true])('late attendance range cannot overwrite local hours, rebuilt=%s',async(rebuilt)=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const key='fixture-employee-2026-12-01';
 const local={employeeId:'fixture-employee',date:'2026-12-01',projectId:'P1',updatedAt:1000,hoursWorked:8};
 const remote={...local,updatedAt:2000,hoursWorked:0};
 const original=state.attendance;state.attendance={[key]:local};
 let enter,release;const entered=new Promise(r=>enter=r);const waiting=new Promise(r=>release=r);
 FirebaseService.getAttendanceRange.mockImplementationOnce(async()=>{enter();return waiting;});
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([{key,...local}]);
 try {
  expect(isDownloadPaused()).toBe(false);
  const load=ensureAttendanceRange('2026-12-01','2026-12-01');
  await entered;
  let receipt=beginCloudOperationRecovery(uid,{kind:'erase'});receipt=advanceCloudOperationRecovery(uid,receipt,'delete');
  expect(finishCloudOperationRecovery(uid,receipt)).toBe(true);expect(adoptCloudOperationEpoch(uid,receipt.id)).toBe(true);
  expect(isDownloadPaused()).toBe(true);
  if(rebuilt){
    let r=beginCloudOperationRecovery(uid,{kind:'replace'});r=advanceCloudOperationRecovery(uid,r,'upload-history');
    expect(clearPrimaryEraseHoldAfterVerifiedReplacement(uid,r)).toBe(true);
    expect(finishCloudOperationRecovery(uid,r)).toBe(true);expect(adoptCloudOperationEpoch(uid,r.id)).toBe(true);
    expect(isDownloadPaused()).toBe(false);
  }
  release({[key]:remote});await load;
  expect(state.attendance[key].hoursWorked).toBe(8);
  expect(indexedDBService.batchUpdate).toHaveBeenLastCalledWith('attendance',expect.arrayContaining([expect.objectContaining({key,hoursWorked:8})]));
 }finally{release({});state.attendance=original;auth.currentUser=null;localStorage.clear();jest.restoreAllMocks();}
});

test('protected local history remains accessible without a Firebase read',async()=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const original=state.attendance;state.attendance={};
 const local={key:'known-2025-01-01',employeeId:'known',date:'2025-01-01',hoursWorked:7,updatedAt:1};
 const initialCalls=FirebaseService.getAttendanceRange.mock.calls.length;
 try {
  let receipt=beginCloudOperationRecovery(uid,{kind:'erase'});receipt=advanceCloudOperationRecovery(uid,receipt,'delete');
  expect(finishCloudOperationRecovery(uid,receipt)).toBe(true);expect(adoptCloudOperationEpoch(uid,receipt.id)).toBe(true);
  indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([local]);
  expect((await ensureAllAttendanceHistory()).count).toBe(1);
  expect(state.attendance[local.key].hoursWorked).toBe(7);
  expect(FirebaseService.getAttendanceRange.mock.calls.length).toBe(initialCalls);
 }finally{state.attendance=original;auth.currentUser=null;localStorage.clear();}
});
test('local-only navigation loads old attendance while signed out',async()=>{
 localStorage.clear();auth.currentUser=null;const original=state.attendance;state.attendance={};
 const row={key:'fixture-offline-2025-05-01',employeeId:'fixture-offline',date:'2025-05-01',hoursWorked:6,updatedAt:1};
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([row]);
 try{expect((await ensureAttendanceRange('2025-05-01','2025-05-01')).count).toBe(1);expect(state.attendance[row.key].hoursWorked).toBe(6);}
 finally{state.attendance=original;localStorage.clear();}
});
test('account switch during suspended history read rejects old remote attendance',async()=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 const original=state.attendance;state.attendance={};
 let enter,release;const entered=new Promise(r=>enter=r);const waiting=new Promise(r=>release=r);
 FirebaseService.getAttendanceRange.mockImplementationOnce(async()=>{enter();return waiting;});
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([]);
 const calls=indexedDBService.batchUpdate.mock.calls.length;
 try{
  const load=ensureAttendanceRange('2025-05-02','2025-05-02');
  await entered;auth.currentUser={uid:'B'};
  release({'fixture-a-2025-05-02':{employeeId:'fixture-a',date:'2025-05-02',hoursWorked:8}});
  await expect(load).rejects.toThrow(/datos locales cambiaron/i);
  expect(state.attendance).toEqual({});expect(indexedDBService.batchUpdate.mock.calls.length).toBe(calls);
 }finally{release({});state.attendance=original;auth.currentUser=null;localStorage.clear();}
});
test('range cannot merge cloud of different account into a still-owned local dataset',async()=>{
 const uid='B';localStorage.clear();auth.currentUser={uid};adoptCloudOperationEpoch(uid,null);
 claimLocalOwnership('A');
 const original=state.attendance;state.attendance={};
 const key='fixture-B-2025-05-03';const local={key:'fixture-A-2025-05-03',employeeId:'fixture-A',date:'2025-05-03',hoursWorked:4};
 const readCalls=indexedDBService.getAttendanceByDateRange.mock.calls.length,remoteCalls=FirebaseService.getAttendanceRange.mock.calls.length,writeCalls=indexedDBService.batchUpdate.mock.calls.length;
 try{
  await expect(ensureAttendanceRange('2025-05-03','2025-05-03')).rejects.toThrow(/datos locales cambiaron/i);
  expect(state.attendance[key]).toBeUndefined();
  expect(indexedDBService.getAttendanceByDateRange.mock.calls.length).toBe(readCalls);
  expect(FirebaseService.getAttendanceRange.mock.calls.length).toBe(remoteCalls);
  expect(indexedDBService.batchUpdate.mock.calls.length).toBe(writeCalls);
 }finally{state.attendance=original;auth.currentUser=null;localStorage.clear();}
});

test('login without established local ownership can only read local history',async()=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};adoptCloudOperationEpoch(uid,null);
 const original=state.attendance;state.attendance={};
 const local={key:'unclaimed-2025-05-04',employeeId:'unclaimed',date:'2025-05-04',hoursWorked:5};
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([local]);
 const remoteCalls=FirebaseService.getAttendanceRange.mock.calls.length;
 try{
  expect((await ensureAttendanceRange('2025-05-04','2025-05-04')).count).toBe(1);
  expect(state.attendance[local.key].hoursWorked).toBe(5);
  expect(FirebaseService.getAttendanceRange.mock.calls.length).toBe(remoteCalls);
 }finally{state.attendance=original;auth.currentUser=null;localStorage.clear();}
});
test.each(['detached','no-revision'])('matching owner but %s retains local-only history',async mode=>{
 const uid='A';localStorage.clear();auth.currentUser={uid};claimLocalOwnership(uid);adoptCloudOperationEpoch(uid,null);
 if(mode==='detached'){
  const {markDetachedRestore}=await import('../modules/services/DetachedRestoreGuard.js');expect(markDetachedRestore({previousUid:uid})).toBe(true);
 }else localStorage.removeItem('asistencia_local_owner_revision_v1');
 const original=state.attendance;state.attendance={};
 const local={key:'known-2025-05-05',employeeId:'known',date:'2025-05-05',hoursWorked:3};
 indexedDBService.getAttendanceByDateRange.mockResolvedValueOnce([local]);
 const calls=FirebaseService.getAttendanceRange.mock.calls.length;
 try{
  expect((await ensureAttendanceRange('2025-05-05','2025-05-05')).count).toBe(1);
  expect(state.attendance[local.key].hoursWorked).toBe(3);
  expect(FirebaseService.getAttendanceRange.mock.calls.length).toBe(calls);
 }finally{state.attendance=original;auth.currentUser=null;localStorage.clear();}
});
