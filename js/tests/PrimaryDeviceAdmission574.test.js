import FirebaseService from 'actual/services/FirebaseService.js';
import {auth} from '../modules/data/firebase.js';
import {MainSyncStore as queue} from '../modules/services/MainSyncStore.js';
import {claimLocalOwnership,clearLocalOwnership,getLocalOwnerRevision} from '../modules/services/LocalDataOwner.js';
import {readDatasetReplacement,announceDatasetReplaced,DATASET_REPLACED_LS_KEY} from '../modules/services/CrossTabDatasetGuard.js';
import {noteBackupDatasetReplacement,markExplicitLogout} from '../modules/services/OutboxOwner.js';
import {markDetachedRestore,clearDetachedRestore,DETACHED_RESTORE_LS_KEY} from '../modules/services/DetachedRestoreGuard.js';
import {beginCloudOperationRecovery,finishCloudOperationRecovery,adoptCloudOperationEpoch} from '../modules/services/CloudOperationRecovery.js';
import {capturePrimarySourceFromServer} from 'actual/services/PrimarySourceServerCapture.js';
import {createPrimaryDeviceAdmission} from 'actual/services/PrimaryDeviceAdmission.js';
let admission;
function login(uid){
 queue.pauseForAuthChange();
 auth.currentUser={uid};
 claimLocalOwnership(uid);
 queue.resumeForOwner(uid);
}
function storageImage(){
 return Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).sort().map(key=>[key,localStorage.getItem(key)]);
}
beforeEach(()=>{
 localStorage.clear();auth.currentUser=null;queue.bindAuthOwner(()=>auth.currentUser?.uid??null);
 admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser,authService:FirebaseService});
});
afterEach(()=>{auth.currentUser=null;queue.bumpGeneration();localStorage.clear();});
test('reader admits only already admitted authenticated local dataset, without writes',()=>{
 expect(admission.capture()).toBeNull();
 auth.currentUser={uid:'A'};claimLocalOwnership('A');
 expect(admission.capture()).toBeNull();
 expect(queue.resumeForOwner('A')).toBe(true);
 const before=storageImage(),token=admission.capture();
 expect(token.identity).toMatchObject({uid:'A',ownerUid:'A',ownerRevision:getLocalOwnerRevision(),datasetRevision:readDatasetReplacement()});
 expect(admission.isCurrent(token)).toBe(true);
 expect(storageImage()).toEqual(before);
 expect(admission.isCurrent({...token})).toBe(false);
});
test('account A→B→A invalidates original capture without an intermediate read',()=>{
 login('A');const old=admission.capture();
 login('B');login('A');expect(admission.isCurrent(old)).toBe(false);
 expect(admission.capture().identity.ownerUid).toBe('A');
});
test('same UID new auth object and queue reconnect both invalidate old capture',()=>{
 login('A');const old=admission.capture();auth.currentUser={uid:'A'};
 expect(admission.isCurrent(old)).toBe(false);
 const next=admission.capture();queue.pauseForAuthChange();queue.resumeForOwner('A');
 expect(admission.isCurrent(next)).toBe(false);
});
test('same tab acknowledged replacement creates distinct dataset; unacknowledged marker cannot be admitted',()=>{
 login('A');const old=admission.capture();
 expect(announceDatasetReplaced('full-replace',{onPublished:noteBackupDatasetReplacement})).toBe(true);
 expect(admission.isCurrent(old)).toBe(false);
 expect(admission.capture().identity.datasetRevision).toBe(readDatasetReplacement());
 expect(announceDatasetReplaced('full-replace')).toBe(true);
 expect(admission.capture()).toBeNull();
});
test('missing marker, owner mismatch or detached restore blocks without creating local metadata',()=>{
 login('A');const old=admission.capture();
 localStorage.removeItem(DATASET_REPLACED_LS_KEY);
 const before=storageImage();expect(admission.capture()).toBeNull();expect(admission.isCurrent(old)).toBe(false);expect(storageImage()).toEqual(before);
 login('A');markDetachedRestore({previousUid:'A'});
 expect(admission.capture()).toBeNull();clearDetachedRestore();
 clearLocalOwnership();expect(admission.capture()).toBeNull();
});
test('explicit logout prevents an older token from being re-used',()=>{
 login('A');const first=admission.capture();
 markExplicitLogout(true);queue.pauseForAuthChange();auth.currentUser=null;
 login('A');expect(admission.isCurrent(first)).toBe(false);
});

test('local cloud recovery invalidates a former admission; a new verified epoch cannot revive old token',()=>{
 login('fixture-recovery-s3');const original=admission.capture();
 const receipt=beginCloudOperationRecovery('fixture-recovery-s3',{kind:'replace'});
 expect(admission.isCurrent(original)).toBe(false);expect(admission.capture()).toBeNull();
 expect(finishCloudOperationRecovery('fixture-recovery-s3',receipt)).toBe(true);
 expect(admission.capture()).toBeNull();
 expect(adoptCloudOperationEpoch('fixture-recovery-s3',receipt.id)).toBe(true);
 expect(admission.capture().identity.localCloudEpoch).toBe(receipt.id);
 expect(admission.isCurrent(original)).toBe(false);
});
test('actual source capture discards delayed verified server clock after account ABA before any second query',async()=>{
 login('A');
 const user=auth.currentUser;user.getIdToken=async()=> 'synthetic-session-token';
 const token=admission.capture();
 let resolve;
 const fetcher=jest.fn(()=>new Promise(r=>{resolve=r;}));
 const flight=capturePrimarySourceFromServer({projectId:'demo-sa',uid:'A',getUser:()=>auth.currentUser,
  isCurrent:()=>admission.isCurrent(token),fetcher,timeoutMs:1000});
 await Promise.resolve();await Promise.resolve();
 expect(fetcher).toHaveBeenCalledTimes(1);
 login('B');login('A');auth.currentUser=user;
 resolve({status:200,ok:true,redirected:false,json:async()=>[{readTime:'2026-12-21T12:34:56.123456Z'}]});
 await expect(flight).rejects.toThrow('capture-context-changed');
 expect(fetcher).toHaveBeenCalledTimes(1);
});
test.each(['false','1','null','""','','{broken','[]','{"previousUid":"A"}'])('any present detached restore marker is unresolved: %j',raw=>{
 login('A');const old=admission.capture();
 expect(old).not.toBeNull();
 localStorage.setItem(DETACHED_RESTORE_LS_KEY,raw);
 expect(admission.isCurrent(old)).toBe(false);
 expect(admission.capture()).toBeNull();
 expect(localStorage.getItem(DETACHED_RESTORE_LS_KEY)).toBe(raw);
 localStorage.removeItem(DETACHED_RESTORE_LS_KEY);
 expect(admission.isCurrent(old)).toBe(false);
 expect(admission.capture()).not.toBeNull();
});
test('unreadable detached restore storage fails closed without disturbing original data',()=>{
 login('A');const old=admission.capture(),original=Storage.prototype.getItem;
 const mock=jest.spyOn(Storage.prototype,'getItem').mockImplementation(function(key){
  if(key===DETACHED_RESTORE_LS_KEY)throw new Error('fixture storage failure');
  return original.call(this,key);
 });
 try{expect(admission.isCurrent(old)).toBe(false);expect(admission.capture()).toBeNull();}
 finally{mock.mockRestore();}
 expect(admission.isCurrent(old)).toBe(false);
 expect(admission.capture()).not.toBeNull();
});
