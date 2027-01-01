import {adoptCloudOperationEpoch} from '../modules/services/CloudOperationRecovery.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import { auth, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, collection } from '../modules/data/firebase.js';
import {replaceEntityScope} from 'actual/features/projects/EntityProjectScope.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const login=uid=>{auth.currentUser=uid?{uid}:null;};
beforeEach(()=>{jest.clearAllMocks();localStorage.clear();adoptCloudOperationEpoch('A',null);login('A');replaceEntityScope({enabled:false});});
afterEach(()=>{login(null);replaceEntityScope({enabled:false});jest.restoreAllMocks();});
test('explicit confirmed account cannot write or erase after account changed',async()=>{
 const expectedIdentity=FirebaseService.captureOperationIdentity();
 login('B');
 await expect(FirebaseService.saveFullState({settings:{schemaVersion:0}},{expectedIdentity})).rejects.toThrow(/Cambió la cuenta/);
 await expect(FirebaseService.syncHistory({}, {expectedIdentity})).rejects.toThrow(/Cambió la sesión/);
 await expect(FirebaseService.deleteCloudData({expectedIdentity})).rejects.toThrow(/Cambió la cuenta/);
 await expect(FirebaseService.deleteSnapshotsByType('auto',{expectedIdentity})).rejects.toThrow(/Cambió la cuenta/);
 await expect(FirebaseService.createSnapshot({},'pre-restore','pre-replace-cloud-backup',{expectedIdentity})).rejects.toThrow(/Cambió la cuenta/);
 expect(setDoc).not.toHaveBeenCalled();expect(updateDoc).not.toHaveBeenCalled();expect(deleteDoc).not.toHaveBeenCalled();expect(getDocs).not.toHaveBeenCalled();
});
test('same UID returning after an intervening account invalidates prior confirmation',async()=>{
 const expectedIdentity=FirebaseService.captureOperationIdentity();login('B');login('A');
 await expect(FirebaseService.deleteCloudData({expectedIdentity})).rejects.toThrow(/Cambió la cuenta/);
 expect(getDocs).not.toHaveBeenCalled();
});
test('account change while listing records prevents next delete batch',async()=>{
 const identity=FirebaseService.captureOperationIdentity(),entered=deferred(),release=deferred();
 getDocs.mockImplementationOnce(async()=>{entered.resolve();await release.promise;return {docs:[{id:'fixture-A',ref:{id:'fixture-A'},data:()=>({})}]};});
 const operation=FirebaseService.deleteCloudData({collections:['attendance'],expectedIdentity:identity});
 await entered.promise;login('B');release.resolve();
 await expect(operation).rejects.toThrow(/Cambió la cuenta/);
 expect(writeBatch).not.toHaveBeenCalled();expect(deleteDoc).not.toHaveBeenCalled();
});
test('account change while listing snapshots prevents deleting their chunks',async()=>{
 const identity=FirebaseService.captureOperationIdentity(),entered=deferred(),release=deferred();
 getDocs.mockImplementationOnce(async()=>{entered.resolve();await release.promise;return {docs:[{id:'fixture-A',ref:{id:'fixture-A'},data:()=>({chunkCount:2})}]};});
 const operation=FirebaseService.deleteSnapshotsByType('auto',{expectedIdentity:identity});
 await entered.promise;login('B');release.resolve();
 await expect(operation).rejects.toThrow(/Cambió la cuenta/);
 expect(writeBatch).not.toHaveBeenCalled();expect(deleteDoc).not.toHaveBeenCalled();
});
test('whole-account replacement history must not omit another worksite in the supplied frozen dataset',async()=>{
 const expectedIdentity=FirebaseService.captureOperationIdentity();
 replaceEntityScope({enabled:true,projectId:'P1',defaultProjectId:'P1'});
 const set=jest.fn();const commit=jest.fn(async()=>{});
 writeBatch.mockImplementationOnce(()=>({set,commit}));
 await FirebaseService.syncHistory({
  'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'P1'},
  'e2-2026-12-01':{employeeId:'e2',date:'2026-12-01',projectId:'P2'}
 },{expectedIdentity,wholeAccountReplacement:true});
 expect(set.mock.calls[0][1].records).toEqual(expect.objectContaining({'e1-2026-12-01':expect.any(Object),'e2-2026-12-01':expect.any(Object)}));
});

test('an explicit full cloud erase removes authoritative standalone v4 settings as well as the old mirror',async()=>{
 const {doc,getDoc}=await import('../modules/data/firebase.js');
 const cloud=new Map([['users/A/data/current',{settings:{schemaVersion:4}}],['users/A/data/settings',{settings:{schemaVersion:4,marker:'before'}}]]);
 doc.mockImplementation((_db,...path)=>path.join('/'));
 deleteDoc.mockImplementation(async key=>{cloud.delete(key);});
 getDoc.mockImplementation(async key=>({exists:()=>cloud.has(key),data:()=>cloud.get(key)}));
 const result=await FirebaseService.deleteCloudData({expectedIdentity:FirebaseService.captureOperationIdentity()});
 expect(result.deleted).toBeGreaterThan(0);
 expect(await FirebaseService.getSettings()).toBeNull();
});

test('an explicit cloud full state replacement writes authoritative v4 settings as well as mirror',async()=>{
 const {doc,getDoc}=await import('../modules/data/firebase.js');
 const cloud=new Map([['users/A/data/settings',{settings:{schemaVersion:4,marker:'old-remote'}}]]);
 doc.mockImplementation((_db,...path)=>path.join('/'));
 setDoc.mockImplementation(async (key,val)=>{cloud.set(key,val);});
 updateDoc.mockImplementation(async (key,val)=>{cloud.set(key,{...cloud.get(key),...val});});
 getDoc.mockImplementation(async key=>({exists:()=>cloud.has(key),data:()=>cloud.get(key)}));
 expect(await FirebaseService.saveFullState({settings:{schemaVersion:4,marker:'new-local'}},{expectedIdentity:FirebaseService.captureOperationIdentity()})).toBe(true);
 expect((await FirebaseService.getSettings()).settings.marker).toBe('new-local');
});
test('strict whole-history read rejects two remote records that canonicalize to the same employee/date',async()=>{
 const day={id:'2026-12-01',data:()=>({records:{'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'P1'},'e1_2026-12-01':{employeeId:'e1',date:'2026-12-01',projectId:'P2'}}})};
 getDocs.mockResolvedValueOnce({forEach:cb=>cb(day)});
 await expect(FirebaseService.getAllAttendance({strict:true})).rejects.toThrow(/contradictoria/);
});
test('ordinary direct cloud save must not overwrite a partially replaced account while review is pending',async()=>{
 const {beginCloudOperationRecovery}=await import('../modules/services/CloudOperationRecovery.js');
 const receipt=beginCloudOperationRecovery('A',{kind:'replace',snapshotId:'fixture'});
 try{
  await expect(FirebaseService.saveFullState({settings:{schemaVersion:0}})).rejects.toThrow();
  await expect(FirebaseService.syncHistory({'e1-2026-12-01':{employeeId:'e1',date:'2026-12-01'}})).rejects.toThrow();
  expect(setDoc).not.toHaveBeenCalled();expect(writeBatch).not.toHaveBeenCalled();
 }finally{const {finishCloudOperationRecovery}=await import('../modules/services/CloudOperationRecovery.js');finishCloudOperationRecovery('A',receipt);}
});
test('only the matching recorded operation at its exact phase can perform a replacement write',async()=>{
 const {beginCloudOperationRecovery,advanceCloudOperationRecovery,finishCloudOperationRecovery}=await import('../modules/services/CloudOperationRecovery.js');
 let recovery=beginCloudOperationRecovery('A',{kind:'replace',snapshotId:'fixture'});
 recovery=advanceCloudOperationRecovery('A',recovery,'upload-state');
 const expectedIdentity=FirebaseService.captureOperationIdentity();
 try{
  await expect(FirebaseService.saveFullState({settings:{schemaVersion:0}},{expectedIdentity,operationId:'wrong'})).rejects.toThrow();
  await expect(FirebaseService.syncHistory({}, {expectedIdentity,operationId:recovery.id})).rejects.toThrow();
  expect(await FirebaseService.saveFullState({settings:{schemaVersion:0}},{expectedIdentity,operationId:recovery.id})).toBe(true);
  recovery=advanceCloudOperationRecovery('A',recovery,'upload-history');
  expect(await FirebaseService.syncHistory({}, {expectedIdentity,operationId:recovery.id})).toBe(true);
 }finally{finishCloudOperationRecovery('A',recovery);}
});
test('primary cloud erase leaves actual independent synthetic cash, closure and snapshot documents untouched',async()=>{
 const {doc,collection,getDocs}=await import('../modules/data/firebase.js');
 const cloud=new Map([
 ['users/A/data/current',{}],['users/A/data/settings',{}],['users/A/employees/e1',{}],['users/A/attendance/2026-12-01',{}],
 ['users/A/pettyCash/m1',{amount:250}],['users/A/cashPeriods/c1',{}],['users/A/projects/p1',{}],
 ['users/A/payrollClosures/c1',{total:123}],['users/A/snapshots/s1',{}]
 ]);
 doc.mockImplementation((_db,...segments)=>segments.join('/'));
 collection.mockImplementation((_db,...segments)=>segments.join('/'));
 getDocs.mockImplementation(async key=>({docs:[...cloud].filter(([path])=>path.startsWith(key+'/')).map(([path,data])=>({id:path.split('/').pop(),ref:path,data:()=>data}))}));
 deleteDoc.mockImplementation(async key=>{cloud.delete(key);});
 writeBatch.mockImplementation(()=>{const keys=[];return {delete:key=>keys.push(key),commit:async()=>keys.forEach(k=>cloud.delete(k))};});
 expect((await FirebaseService.deleteCloudData({expectedIdentity:FirebaseService.captureOperationIdentity()})).deleted).toBeGreaterThan(0);
 expect([...cloud.keys()].sort()).toEqual(['users/A/cashPeriods/c1','users/A/payrollClosures/c1','users/A/pettyCash/m1','users/A/projects/p1','users/A/snapshots/s1']);
 expect(cloud.get('users/A/pettyCash/m1').amount).toBe(250);
});
test('primary erase rejects an explicitly requested independent cash collection before any effect',async()=>{
 await expect(FirebaseService.deleteCloudData({collections:['pettyCash'],expectedIdentity:FirebaseService.captureOperationIdentity()})).rejects.toThrow(/Caja Chica/);
 expect(getDocs).not.toHaveBeenCalled();expect(deleteDoc).not.toHaveBeenCalled();
});
