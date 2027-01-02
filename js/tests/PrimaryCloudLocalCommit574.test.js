import 'fake-indexeddb/auto';
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { claimLocalOwnership, clearLocalOwnership, getLocalOwnerUid, getLocalOwnerRevision } from '../modules/services/LocalDataOwner.js';
import { announceDatasetReplaced, readDatasetReplacement } from '../modules/services/CrossTabDatasetGuard.js';
import { captureLocalCloudDownload, commitLocalCloudDownload, verifyLocalCloudCommit, PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from '../modules/services/PrimaryCloudLocalCommit.js';

if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.crypto.subtle)Object.defineProperty(globalThis.crypto,'subtle',{value:webcrypto.subtle,configurable:true});
const original={id:'old',name:'Anterior',loans:[]};
const originalAtt={key:'old-2025-01-01',employeeId:'old',date:'2025-01-01',hoursWorked:8};
const newAtt={key:'new-2025-01-01',employeeId:'new',date:'2025-01-01',hoursWorked:4};
const payload=()=>({employees:[{id:'new',name:'Nuevo'}],positions:[],leaders:[],attendance:{[newAtt.key]:{...newAtt}},settings:{businessName:'Nuevo negocio'}});
let db, identity, current;
const guard=()=>current&&getLocalOwnerUid()===identity.ownerUid&&getLocalOwnerRevision()===identity.revision;
async function capture(){return captureLocalCloudDownload({db:db.db,identity,isCurrent:guard});}
function fence(){
    let token;
    expect(announceDatasetReplaced('cloud-download-preparing',{
        expectedReplacementToken:readDatasetReplacement(),downloadContext:{uid:identity.ownerUid,owner:identity.ownerUid,revision:identity.revision},
        onPublished:v=>token=v
    })).toBe(true);
    return token;
}
async function commit(plan,token,prepared=payload()){return commitLocalCloudDownload({plan,prepared,entityScope:{enabled:false},cloudDownloadToken:token,isCurrent:()=>guard()&&readDatasetReplacement()===token});}
beforeEach(async()=>{
    localStorage.clear();claimLocalOwnership('A');
    identity={ownerUid:getLocalOwnerUid(),revision:getLocalOwnerRevision()};
    current=true;db=new IndexedDBService('primary-cloud-local-commit-'+Math.random());await db.init();
    await db.update('employees',original);await db.update('attendance',originalAtt);
    await db.update('settings',{key:'app',businessName:'Anterior'});
    await db.update('settings',{key:'independentSetting',value:'conservar'});
    await db.update('projects',{id:'project-one',name:'Obra ficticia'});
    await db.update('projectPayrollConfigs',{projectId:'project-one',value:'conservar'});
    await db.update('pettyCashMovements',{id:'cash',periodId:'fake-period',amount:125});
    await db.update('payrollClosures',{id:'closure',periodKey:'fake-period',closedAt:123});
});
afterEach(()=>{jest.restoreAllMocks();db.db.close();clearLocalOwnership();localStorage.clear();});
async function expectOriginal(){
    expect(await db.getAll('employees')).toEqual([expect.objectContaining(original)]);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(originalAtt)]);
    expect(await db.get('settings','app')).toEqual(expect.objectContaining({businessName:'Anterior'}));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
}
async function expectIndependent(){
    expect(await db.get('settings','independentSetting')).toEqual({key:'independentSetting',value:'conservar'});
    expect(await db.get('projects','project-one')).toEqual(expect.objectContaining({name:'Obra ficticia'}));
    expect(await db.get('projectPayrollConfigs','project-one')).toEqual(expect.objectContaining({value:'conservar'}));
    expect(await db.get('pettyCashMovements','cash')).toEqual(expect.objectContaining({amount:125}));
    expect(await db.get('payrollClosures','closure')).toEqual(expect.objectContaining({periodKey:'fake-period'}));
}
test('active owner-bound preparation; complete transaction replaces only main records and stores a local receipt',async()=>{
    const plan=await capture(),token=fence(),result=await commit(plan,token);
    expect(result).toMatchObject({ok:true,committed:true,receipt:{key:PRIMARY_CLOUD_COMMIT_RECEIPT_KEY,ownerUid:'A',revision:identity.revision,replacementToken:token,counts:{employees:1,positions:0,leaders:0,attendance:1}}});
    expect(result.receipt.payloadDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toEqual(result.receipt);
    expect(await db.getAll('employees')).toEqual([expect.objectContaining({id:'new'})]);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(newAtt)]);
    expect(await db.get('settings','app')).toEqual({key:'app',businessName:'Nuevo negocio'});
    expect(await db.getAll('sync_queue')).toEqual([]);
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);
    await expectIndependent();
});
test.each(['mainSyncOutbox','sync_queue'])('pending or unknown row in %s stops capture without changing data',async store=>{
    const row={kind:'unknown',status:'pending',payload:{preserve:true}};
    await db.update(store,row);
    const before=await db.getAll(store);
    await expect(capture()).rejects.toMatchObject({code:'primary-local-pending'});
    await expectOriginal();expect(await db.getAll(store)).toEqual(before);
});
test('later queue intent aborts the comparison and all old data survives',async()=>{
    const plan=await capture();
    await db.update('mainSyncOutbox',{kind:'daily',status:'pending',payload:{preserve:true}});
    const pending=await db.getAll('mainSyncOutbox');
    const token=fence();
    expect(await commit(plan,token)).toMatchObject({ok:false,committed:false,reason:'primary-baseline-changed'});
    await expectOriginal();expect(await db.getAll('mainSyncOutbox')).toEqual(pending);
});
test('a later local attendance edit between read and commit is not silently discarded',async()=>{
    const plan=await capture();await db.update('attendance',{...originalAtt,hoursWorked:9});
    const token=fence();
    expect(await commit(plan,token)).toMatchObject({ok:false,committed:false,reason:'primary-baseline-changed'});
    expect(await db.get('attendance',originalAtt.key)).toEqual(expect.objectContaining({hoursWorked:9}));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
});
test('failed write after clear rolls back the entire transaction and leaves independent stores',async()=>{
    const plan=await capture(),token=fence();
    const originalAdd=IDBObjectStore.prototype.add;
    jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(value,...rest){
        if(this.name==='attendance'&&value?.employeeId==='new')throw Error('fictional write failure');
        return originalAdd.call(this,value,...rest);
    });
    expect(await commit(plan,token)).toMatchObject({ok:false,committed:false});
    await expectOriginal();await expectIndependent();
});
test('a cloud operation without fenced ownership cannot commit a prepared plan',async()=>{
    const plan=await capture();
    expect(await commit(plan,'invalid')).toMatchObject({ok:false,committed:false});
    await expectOriginal();
});
test('protected attendance metadata blocks capture for explicit review',async()=>{
    await db.update('settings',{key:'attendanceRecoveryProtection',recordKeys:[originalAtt.key]});
    await expect(capture()).rejects.toMatchObject({code:'primary-local-protected-attendance'});
    await expectOriginal();
});
test('account changed before committing preserves original data',async()=>{
    const plan=await capture(),token=fence();
    current=false;
    expect(await commit(plan,token)).toMatchObject({ok:false,committed:false});
    await expectOriginal();
});

test('receipt remains verifiable after close/reopen with source order differing from stored order',async()=>{
    const plan=await capture(),token=fence(),prepared=payload();
    prepared.employees=[{id:'z1',name:'Segundo'},{id:'a1',name:'Primero'}];
    const result=await commit(plan,token,prepared);
    expect(result.ok).toBe(true);
    const name=db.dbName;db.db.close();db=new IndexedDBService(name);await db.init();
    const verify=await verifyLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:guard});
    expect(verify).toEqual({verified:true,snapshotOnly:true,receipt:result.receipt});
    expect(readDatasetReplacement()).toBe(token);
});
test('receipt verification notices a later changed record without releasing the fence',async()=>{
    const plan=await capture(),token=fence();
    expect((await commit(plan,token)).ok).toBe(true);
    // Synthetic older writer: bypass only the fixture's normal wrapper to
    // simulate a conflicting local row arriving before recovery finalization.
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['attendance'],'readwrite');
        tx.objectStore('attendance').put({...newAtt,hoursWorked:7});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    expect(await verifyLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:guard}))
        .toMatchObject({verified:false,reason:'primary-receipt-mismatch'});
    expect(readDatasetReplacement()).toBe(token);
    expect(await db.get('attendance',newAtt.key)).toEqual(expect.objectContaining({hoursWorked:7}));
});
test('a mutable caller payload cannot replace the snapshot after hashing starts',async()=>{
    const plan=await capture(),token=fence(),prepared=payload();
    const operation=commit(plan,token,prepared);
    prepared.employees[0].id='changed-after-call';
    prepared.attendance[newAtt.key].hoursWorked=99;
    expect((await operation).ok).toBe(true);
    expect(await db.getAll('employees')).toEqual([expect.objectContaining({id:'new'})]);
    expect(await db.get('attendance',newAtt.key)).toEqual(expect.objectContaining({hoursWorked:4}));
});
test('context changes during a write roll back every original primary row',async()=>{
    const plan=await capture(),token=fence();
    const originalAdd=IDBObjectStore.prototype.add;
    jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(value,...rest){
        const request=originalAdd.call(this,value,...rest);
        if(this.name==='employees')current=false;
        return request;
    });
    expect(await commit(plan,token)).toMatchObject({ok:false,committed:false,reason:'primary-context-changed'});
    await expectOriginal();await expectIndependent();
});
test('a newly queued change during receipt hashing prevents current verification',async()=>{
    const plan=await capture(),token=fence();
    expect((await commit(plan,token)).ok).toBe(true);
    let entered,release;
    const atDigest=new Promise(resolve=>entered=resolve);
    const resume=new Promise(resolve=>release=resolve);
    const native=globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    jest.spyOn(globalThis.crypto.subtle,'digest').mockImplementationOnce(async(...args)=>{
        entered();await resume;return native(...args);
    });
    const verification=verifyLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:guard});
    await atDigest;
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['mainSyncOutbox'],'readwrite');
        tx.objectStore('mainSyncOutbox').add({kind:'daily',status:'pending',payload:{preserve:true}});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    release();
    expect(await verification).toMatchObject({verified:false,reason:'primary-baseline-changed'});
    expect(readDatasetReplacement()).toBe(token);
    expect(await db.getAll('mainSyncOutbox')).toHaveLength(1);
});

test('primary storage writer in flight invalidates earlier read-only admission even before IDB opens',async()=>{
    // Some legacy update promises resolve on request success. Wait for a
    // readonly barrier spanning the fixture writes before asserting quiet.
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['employees','attendance','settings','projects','projectPayrollConfigs','payrollClosures'],'readonly');
        for(const name of tx.objectStoreNames)tx.objectStore(name).count();
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    const prior=db.capturePrimaryWriteQuiescence();
    expect(prior()).toBe(true);
    const native=db.init.bind(db);
    let release;
    jest.spyOn(db,'init').mockImplementationOnce(()=>new Promise(resolve=>release=()=>resolve(native())));
    const write=db.atomicUpdate([{storeName:'employees',data:{id:'other',name:'Pendiente'}}]);
    expect(db.capturePrimaryWriteQuiescence()).toBeNull();expect(prior()).toBe(false);
    release();await write;
    expect(typeof db.capturePrimaryWriteQuiescence()).toBe('function');
    expect(prior()).toBe(false);
});
test('embedded financial evidence differing from the proposed primary rows requires separate review',async()=>{
    await db.update('employees',{...original,loans:[{id:'fictional-loan',amount:100}]});
    const plan=await capture(),token=fence();
    expect(await commit(plan,token)).toMatchObject({ok:false,committed:false,reason:'primary-financial-review-required'});
    expect(await db.get('employees','old')).toEqual(expect.objectContaining({loans:[{id:'fictional-loan',amount:100}]}));
    expect(await db.get('attendance',originalAtt.key)).toEqual(expect.objectContaining(originalAtt));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
});
