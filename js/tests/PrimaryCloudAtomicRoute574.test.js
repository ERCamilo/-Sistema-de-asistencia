import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { replaceLocalWithCloudAtomic } from '../modules/services/DataOps.js';
import { claimLocalOwnership, clearLocalOwnership,getLocalOwnerUid,getLocalOwnerRevision } from '../modules/services/LocalDataOwner.js';
import { bindAuthOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { isCloudDownloadFenced, readDatasetReplacement, DATASET_REPLACED_LS_KEY,setPrimaryCommitStartupHold } from '../modules/services/CrossTabDatasetGuard.js';
import { inspectPrimaryCommitStartup,classifyPrimaryCommitStartup } from '../modules/services/PrimaryReceiptStartup.js';
import { PRIMARY_CLOUD_COMMIT_RECEIPT_KEY } from '../modules/services/PrimaryCloudLocalCommit.js';
import { state,stateManager } from '../modules/core/AppState.js';
import {auth} from '../modules/data/firebase.js';
import {firebaseConfig} from '../modules/config/Config.js';

if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.crypto.subtle)Object.defineProperty(globalThis.crypto,'subtle',{value:webcrypto.subtle,configurable:true});
const old={key:'old-2025-09-01',employeeId:'old',date:'2025-09-01',hoursWorked:8};
const fresh={key:'old-2025-09-01',employeeId:'old',date:'2025-09-01',hoursWorked:5};
let db,saved,previousUser;
beforeEach(async()=>{
    saved={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB,employees:state.employees,attendance:state.attendance,settings:state.settings};
    setPrimaryCommitStartupHold(null);previousUser=auth.currentUser;auth.currentUser={uid:'A',getIdToken:async()=> 'fictional-token'};
    localStorage.clear();claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
    stateManager.silentSetState({isDataLoaded:true,useIndexedDB:true,employees:[{id:'old'}],attendance:{[old.key]:old},settings:{schemaVersion:0}});
    db=new IndexedDBService('primary-cloud-atomic-route-'+Math.random());await db.init();
    await db.update('employees',{id:'old',name:'Anterior'});
    await db.update('attendance',old);await db.update('settings',{key:'app',businessName:'Anterior'});
    await db.update('settings',{key:'other-setting',value:123});
    await db.update('pettyCashMovements',{id:'cash',amount:12});
});
afterEach(()=>{jest.restoreAllMocks();setPrimaryCommitStartupHold(null);auth.currentUser=previousUser;db.db.close();stateManager.silentSetState(saved);clearLocalOwnership();bindAuthOwner(undefined);localStorage.clear();});
const time='2026-12-21T12:34:56.123456Z';
const root='projects/'+firebaseConfig.projectId+'/databases/(default)/documents/users/A';
const wire=value=>{
    if(value===null)return {nullValue:null};
    if(Array.isArray(value))return {arrayValue:{values:value.map(wire)}};
    if(typeof value==='object')return {mapValue:{fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,wire(v)]))}};
    if(typeof value==='number')return Number.isInteger(value)?{integerValue:String(value)}:{doubleValue:value};
    if(typeof value==='boolean')return {booleanValue:value};
    return {stringValue:value};
};
const document=(path,value)=>({name:root+'/'+path,createTime:time,updateTime:time,fields:wire(value).mapValue.fields});
const response=body=>({status:200,ok:true,redirected:false,json:async()=>body});
function docs({employee={id:'old',name:'Nuevo'},attendance=fresh,settings={schemaVersion:0,businessName:'Nuevo'}}={}){
    return [document('data/current',{settings,employees:[{updatedAt:123,hireDate:'2025-01-01',createdDate:'2025-01-01T00:00:00Z',...employee}],positions:[],leaders:[]}),
        document('attendance/'+attendance.date,{date:attendance.date,records:{[attendance.key]:attendance}})];
}
function transport(documents,observe=async()=>{}){
    return jest.fn(async(target,init)=>{
        const query=JSON.parse(init.body);
        await observe(query);
        if(target.endsWith(':batchGet')){
            const found=documents.find(doc=>doc.name===query.documents[0]);
            return response([found?{found,readTime:time}:{missing:query.documents[0],readTime:time}]);
        }
        const prefix=root+'/'+query.structuredQuery.from[0].collectionId+'/';
        const rows=documents.filter(d=>d.name.startsWith(prefix)).sort((a,b)=>a.name.localeCompare(b.name));
        const cursor=query.structuredQuery.startAt?.values[0]?.referenceValue;
        const page=rows.filter(d=>!cursor||d.name>cursor).slice(0,query.structuredQuery.limit);
        return response(page.length?page.map(document=>({document,readTime:time})):[{readTime:time}]);
    });
}
function deps(){
    return {localDB:db.db,sourceFetcher:transport(docs()),fetchFullState:jest.fn(async()=>null),
        loadSettings:jest.fn(),loadEmployees:jest.fn(),loadPositions:jest.fn(),loadLeaders:jest.fn(),
        fetchAllAttendance:jest.fn(),makeLocalCommitId:()=> 'fixture-atomic-route',
        purgeBeforeWipe:jest.fn(),wipeLocal:jest.fn(),persistState:jest.fn(),reload:jest.fn(),endWipe:jest.fn()};
}
test('actual atomic candidate route commits primary dataset, verifies receipt and only then reloads',async()=>{
    const d=deps();
    expect(await replaceLocalWithCloudAtomic(d)).toEqual({ok:true,committed:true});
    expect(d.reload).toHaveBeenCalledTimes(1);
    expect(d.sourceFetcher).toHaveBeenCalledTimes(11);expect(d.fetchFullState).not.toHaveBeenCalled();
    expect(d.purgeBeforeWipe).not.toHaveBeenCalled();expect(d.wipeLocal).not.toHaveBeenCalled();expect(d.persistState).not.toHaveBeenCalled();
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
    expect(await db.get('settings','other-setting')).toEqual({key:'other-setting',value:123});
    expect(await db.get('pettyCashMovements','cash')).toEqual(expect.objectContaining({amount:12}));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({localCommitId:'fixture-atomic-route',ownerUid:'A',sourceProof:{proofVersion:2,root,readTime:time,count:2,generationControl:{document:root+'/primaryControlV1/control',readTime:time,exists:false},sourceDigest:expect.stringMatching(/^[a-f0-9]{64}$/)}});
    expect(isCloudDownloadFenced()).toBe(false);
});
test('pending durable queue blocks route before source read, with prior attendance and row preserved',async()=>{
    await db.update('mainSyncOutbox',{kind:'daily',status:'pending',payload:{keep:true}});
    const before=await db.getAll('mainSyncOutbox'),d=deps(),marker=readDatasetReplacement();
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-local-pending'});
    expect(d.sourceFetcher).not.toHaveBeenCalled();expect(d.fetchFullState).not.toHaveBeenCalled();expect(d.reload).not.toHaveBeenCalled();
    expect(await db.getAll('mainSyncOutbox')).toEqual(before);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
    expect(readDatasetReplacement()).toBe(marker);
});
test('a later durable edit while the source is read is preserved and preparation cancelled',async()=>{
    const d=deps();
    d.sourceFetcher=transport(docs(),async query=>{
        if(query.structuredQuery?.from[0].collectionId==='attendance')await db.update('attendance',{...old,hoursWorked:9});
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:false,reason:'primary-baseline-changed'});
    expect(await db.get('attendance',old.key)).toEqual(expect.objectContaining({hoursWorked:9}));
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
    expect(isCloudDownloadFenced()).toBe(false);expect(d.reload).not.toHaveBeenCalled();
});
test('a failure during the write restores the whole old dataset and cancels uncommitted preparation',async()=>{
    const d=deps(),native=IDBObjectStore.prototype.add;
    jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(value,...rest){
        if(this.name==='attendance'&&value?.employeeId==='old')throw Error('fictional storage failure');
        return native.call(this,value,...rest);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:false});
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
    expect(await db.get('employees','old')).toEqual(expect.objectContaining({id:'old'}));
    expect(await db.get('settings','app')).toEqual({key:'app',businessName:'Anterior'});
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
    expect(isCloudDownloadFenced()).toBe(false);expect(d.reload).not.toHaveBeenCalled();
});
test('a legacy local pending marker blocks before reading or discarding anything',async()=>{
    const d=deps();localStorage.setItem('asistencia_pending_cloud_deletes','fictional-legacy-record');
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-local-pending'});
    expect(d.sourceFetcher).not.toHaveBeenCalled();expect(d.fetchFullState).not.toHaveBeenCalled();expect(d.reload).not.toHaveBeenCalled();
    expect(localStorage.getItem('asistencia_pending_cloud_deletes')).toBe('fictional-legacy-record');
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
});
test('financial evidence not represented by the existing model requires review before preparation',async()=>{
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport(docs({employee:{id:'old',name:'Nuevo',loanAgreements:[{id:'fictional-agreement'}]}}));
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-financial-review-required'});
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(old)]);
    expect(d.reload).not.toHaveBeenCalled();
});

test.each(['cloud-download-in-progress','full-replace'])(
    'committed receipt can finish after interrupted %s publication without fetching or purging again',async reason=>{
        const d=deps(),native=Storage.prototype.setItem;
        const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
            if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason===reason)throw Error('fictional storage interruption');
            return native.call(this,key,value);
        });
        expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
        expect(d.reload).not.toHaveBeenCalled();expect(isCloudDownloadFenced()).toBe(true);
        expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
        expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({localCommitId:'fixture-atomic-route'});
        interrupted.mockRestore();
        const retry=deps();
        expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
        expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.fetchFullState).not.toHaveBeenCalled();expect(retry.wipeLocal).not.toHaveBeenCalled();
        expect(retry.purgeBeforeWipe).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
        expect(isCloudDownloadFenced()).toBe(false);
    }
);
test('a changed record after interrupted finalization cannot be blessed by a retry',async()=>{
    const d=deps(),native=Storage.prototype.setItem;
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='cloud-download-in-progress')throw Error('fictional interruption');
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true});
    interrupted.mockRestore();
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['attendance'],'readwrite');
        tx.objectStore('attendance').put({...fresh,hoursWorked:7});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    const retry=deps(),before=readDatasetReplacement();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.fetchFullState).not.toHaveBeenCalled();expect(retry.reload).not.toHaveBeenCalled();
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.get('attendance',fresh.key)).toEqual(expect.objectContaining({hoursWorked:7}));
});
test('a revision publication interruption never certifies the previous generation on retry',async()=>{
    const d=deps(),native=Storage.prototype.setItem,revisionKey='asistencia_cloud_download_revision_v1';
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===revisionKey){
            native.call(this,revisionKey,'fictional-previous-revision');
            throw Error('fictional revision write failure');
        }
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true});
    interrupted.mockRestore();
    expect(JSON.parse(readDatasetReplacement()).reason).toBe('cloud-download-in-progress');
    expect(localStorage.getItem(revisionKey)).toBe('fictional-previous-revision');
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
    const final=JSON.parse(readDatasetReplacement());
    expect(final.reason).toBe('full-replace');
    expect(final.cloudDownloadRevision).not.toBe('fictional-previous-revision');
    expect(localStorage.getItem(revisionKey)).toBe(final.cloudDownloadRevision);
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.fetchFullState).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
});
test('an invalid final marker cannot masquerade as a completed publication',async()=>{
    const d=deps(),native=Storage.prototype.setItem;
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='full-replace'){
            // The simulated storage layer reports success but fails to retain
            // the marker. The primary receipt stays durable.
            native.call(this,key,'');
            return;
        }
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
    expect(d.reload).not.toHaveBeenCalled();
    expect(isCloudDownloadFenced()).toBe(true);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
    interrupted.mockRestore();
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.fetchFullState).not.toHaveBeenCalled();
    expect(retry.reload).toHaveBeenCalledTimes(1);
});

test('coherent source removal of prior employee and history is refused before writing',async()=>{
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport(docs({employee:{id:'new',name:'Nuevo'},attendance:{...fresh,key:'new-2025-09-01',employeeId:'new'}}));
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-employee-removal-review'});
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.get('attendance',old.key)).toMatchObject(old);
    expect(d.reload).not.toHaveBeenCalled();
});
test('a mixed server read-time cannot fall back to the prior incoherent transport',async()=>{
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher.mockResolvedValueOnce(response([{readTime:time}])).mockResolvedValueOnce(response([{readTime:'2026-12-21T12:34:56.123457Z'}]));
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false});
    expect(d.fetchFullState).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();expect(readDatasetReplacement()).toBe(before);
    expect(await db.get('attendance',old.key)).toMatchObject(old);
});
function granularDocs({projectName='Obra',employeeExtra={},positionExtra={},leaderExtra={},attendanceExtra={},mirrorShadow=false}={}){
    const record={...fresh,projectId:'p1',selectedPosition:'pos',...attendanceExtra};
    return [
        document('data/current',{settings:{schemaVersion:4},...(mirrorShadow?{employees:[]}:{})}),
        document('data/settings',{settings:{schemaVersion:4,businessName:'Cloud'}}),
        document('employees/old',{id:'old',name:'Nuevo',projectId:'p1',positions:['pos'],updatedAt:123,hireDate:'2025-01-01',createdDate:'2025-01-01T00:00:00Z',...employeeExtra}),
        document('positions/pos',{id:'pos',name:'Puesto',projectId:'p1',leaderId:'leader',updatedAt:123,...positionExtra}),
        document('leaders/leader',{id:'leader',name:'Líder',projectId:'p1',updatedAt:123,createdDate:'2025-01-01T00:00:00Z',...leaderExtra}),
        document('attendance/'+record.date,{date:record.date,records:{[record.key]:record}}),
        document('projectsV1/p1',{id:'p1',name:projectName}),
        document('projectRegistryV1/default',{canonicalProjectId:'p1'}),
        document('projectAliasesV1/old-p1',{legacyId:'old-p1',canonicalId:'p1'})
    ];
}
async function setupCatalogFixture(){
    await db.update('projects',{id:'p1',name:'Obra'});
    await db.update('employees',{id:'old',name:'Anterior',projectId:'p1',positions:['pos']});
    await db.update('attendance',{...old,projectId:'p1',selectedPosition:'pos'});
    await db.update('positions',{id:'pos',name:'Puesto',projectId:'p1'});
    await db.update('leaders',{id:'leader',name:'Líder',projectId:'p1'});
    localStorage.setItem('asistencia_canonical_A','p1');localStorage.setItem('asistencia_alias_A_old-p1','p1');
}
test('actual granular schema with exact worksite, alias and linked positions preserves raw fields',async()=>{
    await setupCatalogFixture();
    const d=deps();
    d.sourceFetcher=transport(granularDocs({employeeExtra:{notes:'fictional'}}));
    expect(await replaceLocalWithCloudAtomic(d)).toEqual({ok:true,committed:true});
    expect(await db.get('employees','old')).toMatchObject({projectId:'p1',notes:'fictional'});
    expect(await db.get('attendance',old.key)).toMatchObject({projectId:'p1',hoursWorked:5});
    const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    expect(receipt.sourceProof).toMatchObject({root,count:9,coverage:{employees:1,attendance:1,projectsV1:1,projectAliasesV1:1}});
    expect(await db.get('projects','p1')).toMatchObject({name:'Obra'});
});
test.each([
    [{projectName:'Different'},'primary-catalog-review'],
    [{employeeExtra:{positions:['unknown']}},'primary-position-reference-review'],
    [{attendanceExtra:{projectId:'other'}},'primary-worksite-review'],
    [{mirrorShadow:true},'primary-mirror-shadow-review'],
    [{employeeExtra:{projectId:null}},'primary-worksite-review']
])('a coherent but unresolved catalog or historical relation cannot modify local data',async (changes,reason)=>{
    await setupCatalogFixture();
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport(granularDocs(changes));
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason});
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.get('attendance',old.key)).toMatchObject({hoursWorked:8});
    expect(d.reload).not.toHaveBeenCalled();
});
test('same UID but a replaced authenticated user object cannot authorize the captured source',async()=>{
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport(docs(),async query=>{
        if(query.structuredQuery?.from[0].collectionId==='attendance')auth.currentUser={...auth.currentUser};
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false});
    expect(readDatasetReplacement()).toBe(before);expect(d.reload).not.toHaveBeenCalled();
    expect(await db.get('attendance',old.key)).toMatchObject(old);
});
async function interruptGeneration(d){
    const native=Storage.prototype.setItem;
    const interruption=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(k,v){
        if(k===DATASET_REPLACED_LS_KEY&&JSON.parse(v).reason==='cloud-download-in-progress')throw Error('fictional interruption');
        return native.call(this,k,v);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true});
    interruption.mockRestore();
}
test('a changed catalog cache after commit cannot be certified by recovery',async()=>{
    await setupCatalogFixture();
    const d=deps();d.sourceFetcher=transport(granularDocs());
    await interruptGeneration(d);
    localStorage.setItem('asistencia_alias_A_old-p1','other');
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(retry.reload).not.toHaveBeenCalled();expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(isCloudDownloadFenced()).toBe(true);
});
test.each(['remove','tamper'])('an absent or modified coherent receipt proof cannot authorize recovery',async mode=>{
    await interruptGeneration(deps());
    const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    if(mode==='remove')delete receipt.sourceProof;
    else receipt.sourceProof.sourceDigest='a'.repeat(64);
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['settings'],'readwrite');
        tx.objectStore('settings').put(receipt);
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(retry.reload).not.toHaveBeenCalled();expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(isCloudDownloadFenced()).toBe(true);
});

test.each([
    {employeeExtra:{futureField:{text:'fictional'}}},
    {positionExtra:{futureField:'fictional'}},
    {leaderExtra:{futureField:'fictional'}},
    {attendanceExtra:{futureField:'fictional'}},
    {employeeExtra:{customSalary:0}},
    {positionExtra:{baseSalary:2,salaryConfig:{amount:3,period:'day',workDays:[]}}},
    {leaderExtra:{restDayFactor:'1.5'}},
    {attendanceExtra:{deviceId:'fictional-device'}}
])('explicit source fields that disappear or change on normal reload/save are refused',async changes=>{
    await setupCatalogFixture();
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport(granularDocs(changes));
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-source-model-review'});
    expect(readDatasetReplacement()).toBe(before);expect(d.reload).not.toHaveBeenCalled();
    expect(await db.get('attendance',old.key)).toMatchObject({hoursWorked:8});
});
test('cache mutation during final marker publication must not announce success',async()=>{
    await setupCatalogFixture();
    const d=deps();d.sourceFetcher=transport(granularDocs());
    const native=Storage.prototype.setItem;
    const publication=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='full-replace')
            native.call(this,'asistencia_alias_A_old-p1','other');
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
    publication.mockRestore();
    expect(d.reload).not.toHaveBeenCalled();expect(isCloudDownloadFenced()).toBe(true);
});
test('coherent final marker must have a durable confirmed receipt and later routine alias updates are allowed',async()=>{
    await setupCatalogFixture();
    const d=deps();d.sourceFetcher=transport(granularDocs());
    expect(await replaceLocalWithCloudAtomic(d)).toEqual({ok:true,committed:true});
    const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    expect(receipt).toMatchObject({status:'published',publishedToken:readDatasetReplacement()});
    localStorage.setItem('asistencia_alias_A_other','p1');
    const review=classifyPrimaryCommitStartup({receipt,marker:readDatasetReplacement(),
        revision:localStorage.getItem('asistencia_cloud_download_revision_v1'),ownerUid:getLocalOwnerUid(),ownerRevision:getLocalOwnerRevision()});
    expect(review).toMatchObject({blocked:false,state:'ready'});
});
test('a coherent ready-looking marker without durable publication confirmation stays fenced on startup',async()=>{
    const d=deps();expect(await replaceLocalWithCloudAtomic(d)).toEqual({ok:true,committed:true});
    const receipt={...await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY),status:'ready-to-publish'};
    delete receipt.publishedToken;
    const review=await inspectPrimaryCommitStartup({readReceipt:async()=>receipt});
    expect(review).toMatchObject({blocked:true,fenceRestored:true});
    expect(isCloudDownloadFenced()).toBe(true);
});

test('failure of the durable publication confirmation leaves a recoverable exact fence',async()=>{
    const d=deps(),native=IDBObjectStore.prototype.put;
    const interrupted=jest.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(value,...rest){
        if(this.name==='settings'&&value?.key===PRIMARY_CLOUD_COMMIT_RECEIPT_KEY&&value.status==='published')
            throw Error('fictional receipt disk failure');
        return native.call(this,value,...rest);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
    expect(d.reload).not.toHaveBeenCalled();expect(isCloudDownloadFenced()).toBe(true);
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({status:'ready-to-publish'});
    interrupted.mockRestore();
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({status:'published'});
});
test('if storage prevents reverting the unconfirmed ready marker, startup restores the exact fence rather than enabling sync',async()=>{
    await setupCatalogFixture();
    const d=deps(),native=Storage.prototype.setItem;
    d.sourceFetcher=transport(granularDocs());
    let sawReady=false;
    const interrupted=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY){
            const reason=JSON.parse(value).reason;
            if(reason==='full-replace'){
                sawReady=true;native.call(this,'asistencia_alias_A_old-p1','other');
            }
            if(sawReady&&reason==='cloud-download-in-progress')throw Error('fictional storage failure');
        }
        return native.call(this,key,value);
    });
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,committed:true,reason:'local-download-recovery-required'});
    expect(d.reload).not.toHaveBeenCalled();
    expect(JSON.parse(readDatasetReplacement()).reason).toBe('full-replace');
    interrupted.mockRestore();
    const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    expect(receipt.status).toBe('ready-to-publish');
    const review=await inspectPrimaryCommitStartup({readReceipt:async()=>receipt});
    expect(review).toMatchObject({blocked:true,fenceRestored:true});
    expect(readDatasetReplacement()).toBe(receipt.sealedToken);
});
test('a source without explicit historical dates or freshness is not stamped as a new edit by hydration',async()=>{
    await setupCatalogFixture();
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport(granularDocs({employeeExtra:{updatedAt:0}}));
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-source-model-review'});
    expect(readDatasetReplacement()).toBe(before);
});
test.each([
    ['p1','Puésto'],
    ['p2','Puesto']
])('duplicate normalized position name is not silently merged during a later startup (%s)',async(projectId,name)=>{
    await setupCatalogFixture();
    const documents=granularDocs();
    if(projectId==='p2'){
        await db.update('projects',{id:'p2',name:'Otra obra'});
        documents.push(document('projectsV1/p2',{id:'p2',name:'Otra obra'}));
    }
    documents.push(document('positions/pos2',{id:'pos2',name,projectId,updatedAt:123,hourlyRate:7}));
    const d=deps(),before=readDatasetReplacement();d.sourceFetcher=transport(documents);
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-position-name-review'});
    expect(readDatasetReplacement()).toBe(before);expect(await db.get('attendance',old.key)).toMatchObject({hoursWorked:8});
    expect(d.reload).not.toHaveBeenCalled();
});
test('active leader from a different worksite cannot be silently remapped at startup',async()=>{
    await setupCatalogFixture();
    await db.update('projects',{id:'p2',name:'Otra obra'});
    const documents=granularDocs({positionExtra:{leaderId:'leader2',crossProjectLeaderId:'leader'}});
    documents.push(document('projectsV1/p2',{id:'p2',name:'Otra obra'}),
        document('leaders/leader2',{id:'leader2',name:'Otro líder',projectId:'p2',updatedAt:123,createdDate:'2025-01-01T00:00:00Z'}));
    const d=deps(),before=readDatasetReplacement();d.sourceFetcher=transport(documents);
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-cross-project-leader-review'});
    expect(readDatasetReplacement()).toBe(before);expect(d.reload).not.toHaveBeenCalled();
});
async function completedAndPendingViews(){
    expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
    const published=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    const pending={...published,status:'ready-to-publish'};delete pending.publishedToken;
    return {published,pending,ready:readDatasetReplacement()};
}
test('startup re-reads an unconfirmed receipt inside the shared dataset operation lock',async()=>{
    const {published,pending,ready}=await completedAndPendingViews();
    const readReceipt=jest.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(published);
    const locks={request:jest.fn(async(name,options,callback)=>callback({name,mode:'exclusive'}))};
    const review=await inspectPrimaryCommitStartup({readReceipt,locks});
    expect(locks.request).toHaveBeenCalledWith('sa-restore-main-dataset-v1',{mode:'exclusive',ifAvailable:true},expect.any(Function));
    expect(readReceipt).toHaveBeenCalledTimes(2);
    expect(review).toMatchObject({blocked:false,state:'ready'});expect(readDatasetReplacement()).toBe(ready);
});
test.each(['busy','unavailable'])('startup never restores an unconfirmed ready marker without the operation lock (%s)',async mode=>{
    const {pending,ready}=await completedAndPendingViews();
    const readReceipt=jest.fn(async()=>pending);
    const locks=mode==='busy'?{request:jest.fn(async(name,options,callback)=>callback(null))}:null;
    const review=await inspectPrimaryCommitStartup({readReceipt,locks});
    expect(review).toMatchObject({blocked:true,fenceRestored:false});
    expect(readReceipt).toHaveBeenCalledTimes(1);expect(readDatasetReplacement()).toBe(ready);
});
test('startup does not accept a structurally valid but wrongly bound published source proof',async()=>{
    const {published,ready}=await completedAndPendingViews();
    const damaged={...published,sourceProof:{...published.sourceProof,sourceDigest:'a'.repeat(64)}};
    const review=await inspectPrimaryCommitStartup({readReceipt:async()=>damaged});
    expect(review).toMatchObject({blocked:true,reason:'primary-receipt-invalid'});
    expect(readDatasetReplacement()).toBe(ready);
});
test.each(['settings-only','leader-only','position-only'])('a source with no employees (%s) is held before destructive preparation until ordinary startup supports it',async mode=>{
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['employees','attendance'],'readwrite');
        tx.objectStore('employees').clear();tx.objectStore('attendance').clear();
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    stateManager.silentSetState({employees:[],attendance:{}});
    const d=deps(),before=readDatasetReplacement();
    d.sourceFetcher=transport([document('data/current',{
        settings:{schemaVersion:0,businessName:'Fictional empty roster'},
        employees:[],
        positions:mode==='position-only'?[{id:'position-only',name:'Position',updatedAt:123}]:[],
        leaders:mode==='leader-only'?[{id:'leader-only',name:'Leader',updatedAt:123,createdDate:'2025-01-01T00:00:00Z'}]:[]
    })]);
    expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-empty-roster-review'});
    expect(readDatasetReplacement()).toBe(before);expect(d.reload).not.toHaveBeenCalled();
    expect(await db.get('settings','app')).toEqual({key:'app',businessName:'Anterior'});
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
});

async function interruptPreparingPublication(d,run=replaceLocalWithCloudAtomic){
    const native=Storage.prototype.setItem;let captured;
    const interruption=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='cloud-download-preparing'){
            captured=value;native.call(this,key,value);throw Error('fictional crash after durable marker before local transaction');
        }
        return native.call(this,key,value);
    });
    try{expect(await run(d)).toMatchObject({ok:false,reason:'dataset-marker-failed'});}
    finally{interruption.mockRestore();}
    // A JavaScript exception allows the live page to undo the marker. Model
    // abrupt browser termination before that catch runs: retain the exact
    // actual preparation marker captured from the operation instead.
    expect(captured).toBeTruthy();localStorage.setItem(DATASET_REPLACED_LS_KEY,captured);
    expect(JSON.parse(readDatasetReplacement()).reason).toBe('cloud-download-preparing');
}
test('cold retry can cancel a provably uncommitted preparation without reading Firebase or overwriting local data',async()=>{
    await interruptPreparingPublication(deps());
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toBeFalsy();
    // Startup has not hydrated primary application state while the fence is active.
    stateManager.silentSetState({isDataLoaded:false,useIndexedDB:true});
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'primary-preparation-cancelled',committed:false});
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
    expect(isCloudDownloadFenced()).toBe(false);
    expect(JSON.parse(readDatasetReplacement()).reason).toBe('cloud-download-cancelled');
    expect(await db.get('attendance',old.key)).toMatchObject(old);
    expect(await db.get('employees','old')).toMatchObject({name:'Anterior'});
    expect(await db.get('settings','other-setting')).toEqual({key:'other-setting',value:123});
    expect(await db.get('pettyCashMovements','cash')).toMatchObject({amount:12});
});
test('a later interrupted preparation preserves the earlier published receipt and generation',async()=>{
    expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
    const earlier=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY),previous=JSON.parse(readDatasetReplacement());
    // The prior successful publication rotates the boot generation. Load
    // fresh modules like a new page, rather than letting a stale page write.
    await jest.isolateModulesAsync(async()=>{
        const {replaceLocalWithCloudAtomic:run}=await import('../modules/services/DataOps.js');
        const {stateManager:freshState}=await import('../modules/core/AppState.js');
        const {claimLocalOwnership:claim}=await import('../modules/services/LocalDataOwner.js');
        const {bindAuthOwner:bind,resumeForOwner:resume}=await import('../modules/services/OutboxOwner.js');
        const {auth:freshAuth}=await import('../modules/data/firebase.js');
        freshAuth.currentUser={uid:'A',getIdToken:async()=> 'fictional-token'};
        claim('A');bind(()=> 'A');resume('A');
        freshState.silentSetState({isDataLoaded:true,useIndexedDB:true,employees:[{id:'old'}],attendance:{[fresh.key]:fresh},settings:{schemaVersion:0}});
        const second=deps();second.makeLocalCommitId=()=> 'fixture-next-atomic-route';
        await interruptPreparingPublication(second,run);
        const retry=deps();
        expect(await run(retry)).toMatchObject({ok:false,reason:'primary-preparation-cancelled',committed:false});
        const marker=JSON.parse(readDatasetReplacement());
        expect(marker.atomicCommitId).toBe(previous.atomicCommitId);
        expect(marker.cloudDownloadRevision).toBe(previous.cloudDownloadRevision);
        expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toEqual(earlier);
        expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
        expect(await db.get('attendance',fresh.key)).toMatchObject(fresh);
        const {inspectPrimaryCommitStartup:inspect}=await import('../modules/services/PrimaryReceiptStartup.js');
        const review=await inspect({readReceipt:()=>db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
        expect(review).toMatchObject({blocked:false,state:'ready'});
    });
});
test('a changed local row after interrupted preparation is not certified as a no-op',async()=>{
    await interruptPreparingPublication(deps());
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['attendance'],'readwrite');
        tx.objectStore('attendance').put({...old,hoursWorked:9});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    const before=readDatasetReplacement(),retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.reload).not.toHaveBeenCalled();
    expect(readDatasetReplacement()).toBe(before);
    expect(await db.get('attendance',old.key)).toMatchObject({hoursWorked:9});
});
test('a durable pending queue added after preparation is preserved and the fence is held',async()=>{
    await interruptPreparingPublication(deps());
    await new Promise((resolve,reject)=>{
        const tx=db.db.transaction(['mainSyncOutbox'],'readwrite');
        tx.objectStore('mainSyncOutbox').add({kind:'daily',status:'pending',payload:{keep:'fictional'}});
        tx.oncomplete=resolve;tx.onabort=reject;
    });
    const before=readDatasetReplacement(),retry=deps(),pending=await db.getAll('mainSyncOutbox');
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(readDatasetReplacement()).toBe(before);expect(await db.getAll('mainSyncOutbox')).toEqual(pending);
    expect(retry.reload).not.toHaveBeenCalled();expect(retry.sourceFetcher).not.toHaveBeenCalled();
});
test('an older preparation without explicit original baseline evidence remains protected',async()=>{
    await interruptPreparingPublication(deps());
    const marker=JSON.parse(readDatasetReplacement());
    delete marker.downloadContext.preparationDigest;
    localStorage.setItem(DATASET_REPLACED_LS_KEY,JSON.stringify(marker));
    const retry=deps(),before=readDatasetReplacement();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(readDatasetReplacement()).toBe(before);expect(retry.reload).not.toHaveBeenCalled();
});

test('if the cancellation marker is not stored exactly, retain the proven original fence',async()=>{
    await interruptPreparingPublication(deps());
    const before=readDatasetReplacement(),native=Storage.prototype.setItem;
    const retry=deps(),interruption=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='cloud-download-cancelled'){
            native.call(this,key,'');return;
        }
        return native.call(this,key,value);
    });
    try{expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required',committed:false});}
    finally{interruption.mockRestore();}
    expect(readDatasetReplacement()).toBe(before);expect(retry.reload).not.toHaveBeenCalled();
    expect(await db.get('attendance',old.key)).toMatchObject(old);
});
test('a valid competing marker during no-op cancellation is never overwritten',async()=>{
    await interruptPreparingPublication(deps());
    const competing=JSON.stringify({tab:'fictional-other-tab',at:1,nonce:'fictional-other',reason:'full-replace',atomicCommitId:'other-operation'});
    const native=Storage.prototype.setItem,retry=deps();
    const interference=jest.spyOn(Storage.prototype,'setItem').mockImplementation(function(key,value){
        if(key===DATASET_REPLACED_LS_KEY&&JSON.parse(value).reason==='cloud-download-cancelled'){
            native.call(this,key,competing);return;
        }
        return native.call(this,key,value);
    });
    try{expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required',committed:false});}
    finally{interference.mockRestore();}
    expect(readDatasetReplacement()).toBe(competing);expect(retry.reload).not.toHaveBeenCalled();
    expect(await db.get('attendance',old.key)).toMatchObject(old);
});
test('a tampered preparation digest cannot authorize a no-op',async()=>{
    await interruptPreparingPublication(deps());
    const marker=JSON.parse(readDatasetReplacement());marker.downloadContext.preparationDigest='a'.repeat(64);
    localStorage.setItem(DATASET_REPLACED_LS_KEY,JSON.stringify(marker));
    const before=readDatasetReplacement(),retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toMatchObject({ok:false,reason:'local-download-recovery-required'});
    expect(readDatasetReplacement()).toBe(before);expect(retry.reload).not.toHaveBeenCalled();
});
test('a committed receipt can resume after a cold start without pretending it was a no-op',async()=>{
    await interruptGeneration(deps());
    stateManager.silentSetState({isDataLoaded:false,useIndexedDB:true});
    const retry=deps();
    expect(await replaceLocalWithCloudAtomic(retry)).toEqual({ok:true,committed:true});
    expect(retry.sourceFetcher).not.toHaveBeenCalled();expect(retry.reload).toHaveBeenCalledTimes(1);
    expect(await db.get('attendance',fresh.key)).toMatchObject(fresh);
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toMatchObject({status:'published'});
});

test('actual atomic route will not adopt legacy collections once any valid generation control exists',async()=>{
 const documents=docs();
 documents.push(document('primaryControlV1/control',{active:'g-fixture',activeKind:'replace',target:'',operation:'op-fixture',revision:2,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:1,result:'committed'}));
 const d=deps(),before=readDatasetReplacement();d.sourceFetcher=transport(documents);
 expect(await replaceLocalWithCloudAtomic(d)).toMatchObject({ok:false,reason:'primary-generation-source-review'});
 expect(d.sourceFetcher).toHaveBeenCalledTimes(2);expect(d.fetchFullState).not.toHaveBeenCalled();
 expect(readDatasetReplacement()).toBe(before);expect(d.reload).not.toHaveBeenCalled();
 expect(await db.get('attendance',old.key)).toMatchObject(old);
});

async function freshDurableAdmission(work,{changeMarker=false}={}){
 await jest.isolateModulesAsync(async()=>{
    const {createPrimaryDeviceAdmission}=await import('../modules/services/PrimaryDeviceAdmission.js');
    const {captureDurablePrimaryGenerationBinding,isDurablePrimaryGenerationBindingCurrent}=await import('../modules/services/PrimaryDurableGenerationBinding.js');
    const {claimLocalOwnership:claim}=await import('../modules/services/LocalDataOwner.js');
    const {bindAuthOwner:bind,resumeForOwner:resume,noteBackupDatasetReplacement}=await import('../modules/services/OutboxOwner.js');
    const {announceDatasetReplaced}=await import('../modules/services/CrossTabDatasetGuard.js');
    const {auth:freshAuth}=await import('../modules/data/firebase.js');
    freshAuth.currentUser={uid:'A',getIdToken:async()=> 'fictional-token'};
    claim('A');bind(()=>freshAuth.currentUser?.uid);resume('A');
    if(changeMarker)expect(announceDatasetReplaced('full-replace',{onPublished:noteBackupDatasetReplacement})).toBe(true);
    const admission=createPrimaryDeviceAdmission({readUser:()=>freshAuth.currentUser});
    const token=admission.capture();expect(token).toBeTruthy();
    const read=()=>captureDurablePrimaryGenerationBinding({admission,token,db:db.db,projectId:firebaseConfig.projectId});
    await work({read,admission,token,freshAuth,isDurablePrimaryGenerationBindingCurrent,captureDurablePrimaryGenerationBinding});
 });
}
async function writeSyntheticReceipt(receipt){
 await new Promise((resolve,reject)=>{
    const tx=db.db.transaction(['settings'],'readwrite');tx.objectStore('settings').put(receipt);
    tx.oncomplete=resolve;tx.onabort=reject;
 });
}
test('fresh authenticated page derives a durable original-generation binding only from its verified published source receipt',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
 await freshDurableAdmission(async ({read,admission,token,isDurablePrimaryGenerationBindingCurrent})=>{
    const observed=await read();
    expect(observed).toMatchObject({ok:true,binding:{verified:true,ownerUid:'A',
      ownerRevision:receipt.revision,datasetRevision:receipt.publishedToken,generation:'legacy',activeKind:'legacy',
      receiptDigest:receipt.sourceProof.bindingDigest,controlHash:null,controlRevision:null,controlCount:null}});
    expect(isDurablePrimaryGenerationBindingCurrent(observed.binding,admission,token)).toBe(true);
    expect(isDurablePrimaryGenerationBindingCurrent({...observed.binding},admission,token)).toBe(false);
    expect(await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).toEqual(receipt);
 });
});
test('a valid historical proof v1 without generation evidence cannot become a verified generation binding',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
 const {bindCoherentSourceProof,verifyCoherentSourceProofBinding}=await import('../modules/services/PrimaryCoherentSourcePlan.js');
 const {generationControl:_generation,bindingDigest:_bound,...oldFields}=receipt.sourceProof;
 const oldProof=await bindCoherentSourceProof({...oldFields,proofVersion:1},receipt.payloadDigest,receipt.ownerUid,{revision:receipt.revision,localCommitId:receipt.localCommitId});
 expect(await verifyCoherentSourceProofBinding(oldProof,receipt.payloadDigest,receipt.ownerUid,root,{revision:receipt.revision,localCommitId:receipt.localCommitId})).toBe(true);
 await writeSyntheticReceipt({...receipt,sourceProof:oldProof});
 expect(classifyPrimaryCommitStartup({receipt:{...receipt,sourceProof:oldProof},marker:readDatasetReplacement(),
    revision:localStorage.getItem('asistencia_cloud_download_revision_v1'),ownerUid:getLocalOwnerUid(),ownerRevision:getLocalOwnerRevision()})).toMatchObject({blocked:false,state:'ready'});
 await freshDurableAdmission(async ({read})=>expect(await read()).toMatchObject({ok:false,reason:'primary-generation-unverified'}));
});
test('a different ready local dataset marker cannot borrow the previous generation binding',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 await freshDurableAdmission(async ({read})=>expect(await read()).toMatchObject({ok:false,reason:'primary-binding-dataset-changed'}),{changeMarker:true});
});
test('a same-UID user object replaced during durable evidence verification does not receive a binding',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 await freshDurableAdmission(async ({read,freshAuth})=>{
    const original=globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    const mock=jest.spyOn(globalThis.crypto.subtle,'digest').mockImplementation(async (...args)=>{
        freshAuth.currentUser={...freshAuth.currentUser};
        return original(...args);
    });
    try{expect(await read()).toMatchObject({ok:false,reason:'primary-binding-context-changed'});}
    finally{mock.mockRestore();}
 });
});
test('tampering a source control observation without rebinding its receipt blocks the durable binding',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
 await writeSyntheticReceipt({...receipt,sourceProof:{...receipt.sourceProof,generationControl:{...receipt.sourceProof.generationControl,readTime:'2026-12-21T12:34:56.123457Z'}}});
 await freshDurableAdmission(async ({read})=>expect(await read()).toMatchObject({ok:false,reason:'primary-generation-unverified'}));
});

test('a receipt exchanged during asynchronous digest verification invalidates the binding',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
 await freshDurableAdmission(async ({read})=>{
    const original=globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);let changed=false;
    const mock=jest.spyOn(globalThis.crypto.subtle,'digest').mockImplementation(async(...args)=>{
        if(!changed){
            changed=true;
            await writeSyntheticReceipt({...receipt,counts:{...receipt.counts,attendance:999}});
        }
        return original(...args);
    });
    try{expect(await read()).toMatchObject({ok:false,reason:'primary-binding-receipt-changed'});}
    finally{mock.mockRestore();}
 });
});
test('missing separately persisted generation never certifies a source binding on fresh page',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 localStorage.removeItem('asistencia_cloud_download_revision_v1');
 await freshDurableAdmission(async ({read})=>expect(await read()).toMatchObject({ok:false,reason:'primary-generation-unverified'}));
});
test('caller-constructed admission lookalike cannot read or mint durable generation evidence',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 await freshDurableAdmission(async ({token,captureDurablePrimaryGenerationBinding})=>{
    const dbRead=jest.fn(()=>{throw Error('must not read');});
    expect(await captureDurablePrimaryGenerationBinding({admission:{isCurrent:()=>true},
        token,db:{version:23,transaction:dbRead},projectId:firebaseConfig.projectId})).toMatchObject({ok:false,reason:'primary-binding-context-changed'});
    expect(dbRead).not.toHaveBeenCalled();
 });
});

test('a newly captured durable queue intent retains the verified original generation across page admission',async()=>{
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 const receipt=await db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
 await freshDurableAdmission(async ({read,admission,token})=>{
    const observed=await read();expect(observed.ok).toBe(true);
    const {createPrimaryGenerationIntentOutbox}=await import('../modules/services/PrimaryGenerationIntentOutbox.js');
    const {IndexedDBService:FreshDB}=await import('actual/services/IndexedDBService.js');
    const freshDb=new FreshDB(db.dbName);await freshDb.init();
    const queue=createPrimaryGenerationIntentOutbox({service:freshDb,admission});
    const entry={kind:'daily',dateKey:'2026-12-10',records:{fixture:{hoursWorked:7}},ts:123,status:'pending'};
    const handle=queue.capture({token,binding:observed.binding,entry,intentId:'intent-durable-bound'});
    expect(await queue.append(handle)).toMatchObject({ok:true,committed:true,duplicate:false});
    try {
      expect(await freshDb.getAll('mainSyncOutbox')).toEqual([expect.objectContaining({
        originalEntry:entry,primaryIntent:expect.objectContaining({state:'bound',generation:'legacy',
        receiptDigest:receipt.sourceProof.bindingDigest,ownerUid:'A',datasetRevision:receipt.publishedToken})})]);
    } finally { freshDb.db.close(); }
 });
});

async function withFreshProtectedIntent(work,{unverified=false}={}){
 expect(await replaceLocalWithCloudAtomic(deps())).toEqual({ok:true,committed:true});
 await freshDurableAdmission(async({read,admission,token,freshAuth})=>{
    const observed=await read();expect(observed.ok).toBe(true);
    const {IndexedDBService:FreshDB}=await import('actual/services/IndexedDBService.js');
    const {createPrimaryGenerationIntentOutbox}=await import('../modules/services/PrimaryGenerationIntentOutbox.js');
    const {comparePrimaryIntentWithFreshServer}=await import('../modules/services/PrimaryIntentGenerationComparison.js');
    const freshDb=new FreshDB(db.dbName);await freshDb.init();
    try{
       const queue=createPrimaryGenerationIntentOutbox({service:freshDb,admission});
       const handle=queue.capture({token,binding:unverified?undefined:observed.binding,
          entry:{kind:'daily',dateKey:'2026-12-10',records:{fixture:{hoursWorked:7}},ts:123,status:'pending'},
          intentId:'intent-fresh-comparison'});
       expect(await queue.append(handle)).toMatchObject({ok:true,committed:true});
       const rows=await freshDb.getAll('mainSyncOutbox');expect(rows).toHaveLength(1);const key=rows[0].key;
       const controlName=root+'/primaryControlV1/control',readTime='2027-01-01T12:00:00.123456Z';
       const response=body=>({status:200,ok:true,redirected:false,json:async()=>body});
       const missing=()=>response([{missing:controlName,readTime}]);
       const compare=opts=>comparePrimaryIntentWithFreshServer({service:freshDb,key,projectId:firebaseConfig.projectId,
          admission,token,getUser:()=>freshAuth.currentUser,...opts});
       await work({compare,missing,response,controlName,readTime,freshDb,freshAuth,key,rows});
    }finally{freshDb.db.close();}
 });
}
test('fresh original-generation match compares a real durable row and receipt without consuming or authorizing it',async()=>{
 await withFreshProtectedIntent(async({compare,missing,readTime,freshDb,rows})=>{
    const fetcher=jest.fn(async()=>missing());
    expect(await compare({fetcher})).toEqual({matches:true,reason:'original-generation-matches',readTime,writeAuthorized:false});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 });
});
test('an unverified original intent is held without reading server or relabeling',async()=>{
 await withFreshProtectedIntent(async({compare,freshDb,rows})=>{
    const fetcher=jest.fn();
    expect(await compare({fetcher})).toMatchObject({matches:false,reason:'original-intent-needs-review',writeAuthorized:false});
    expect(fetcher).not.toHaveBeenCalled();expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 },{unverified:true});
});
test('a changed remote generation does not turn legacy original into a permitted new send',async()=>{
 await withFreshProtectedIntent(async({compare,response,controlName,readTime,freshDb,rows})=>{
    const fields={active:{stringValue:'g-fixture'},activeKind:{stringValue:'replace'},target:{stringValue:''},
       operation:{stringValue:'op-fixture'},revision:{integerValue:'2'},kind:{stringValue:'replace'},phase:{stringValue:'idle'},
       hash:{stringValue:'a'.repeat(64)},count:{integerValue:'1'},result:{stringValue:'committed'}};
    const fetcher=jest.fn(async()=>response([{found:{name:controlName,fields,createTime:readTime,updateTime:readTime},readTime}]));
    expect(await compare({fetcher})).toMatchObject({matches:false,reason:'server-generation-needs-review',writeAuthorized:false});
    expect(fetcher).toHaveBeenCalledTimes(1);expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 });
});
test('an old native client row change during the read prevents a matching comparison from certifying stale content',async()=>{
 await withFreshProtectedIntent(async({compare,missing,freshDb,key,rows})=>{
    const fetcher=jest.fn(async()=>{
       await new Promise((resolve,reject)=>{
          const tx=freshDb.db.transaction(['mainSyncOutbox'],'readwrite');
          const altered={...rows[0],originalEntry:{...rows[0].originalEntry,records:{fixture:{hoursWorked:99}}}};
          tx.objectStore('mainSyncOutbox').put(altered);
          tx.oncomplete=resolve;tx.onabort=reject;
       });
       return missing();
    });
    expect(await compare({fetcher})).toMatchObject({matches:false,reason:'original-intent-changed',writeAuthorized:false});
    expect((await freshDb.get('mainSyncOutbox',key)).originalEntry.records.fixture.hoursWorked).toBe(99);
 });
});
test('same-UID session replacement during server request leaves original intent intact',async()=>{
 await withFreshProtectedIntent(async({compare,missing,freshAuth,freshDb,rows})=>{
    expect(await compare({fetcher:async()=>{freshAuth.currentUser={...freshAuth.currentUser};return missing();}}))
       .toMatchObject({matches:false,reason:'primary-fresh-context-changed',writeAuthorized:false});
    expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 });
});

test('a receipt rewritten during fresh server comparison is not accepted even if the queued row is unchanged',async()=>{
 await withFreshProtectedIntent(async({compare,missing,freshDb,rows})=>{
    const receipt=await freshDb.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    const fetcher=jest.fn(async()=>{
       await new Promise((resolve,reject)=>{
          const tx=freshDb.db.transaction(['settings'],'readwrite');
          tx.objectStore('settings').put({...receipt,counts:{...receipt.counts,attendance:999}});
          tx.oncomplete=resolve;tx.onabort=reject;
       });
       return missing();
    });
    expect(await compare({fetcher})).toMatchObject({matches:false,reason:'local-binding-changed',writeAuthorized:false});
    expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 });
});
test('unavailable fresh server response never silently permits the original queue row',async()=>{
 await withFreshProtectedIntent(async({compare,freshDb,rows})=>{
    expect(await compare({fetcher:async()=>({status:403,ok:false,redirected:false})}))
       .toEqual({matches:false,reason:'primary-fresh-unavailable',writeAuthorized:false});
    expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 });
});

test('fresh control evidence must be strictly newer than durable adoption with exact microsecond ordering',async()=>{
 await withFreshProtectedIntent(async({compare,response,controlName,freshDb,rows})=>{
    const receipt=await freshDb.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    const original=receipt.sourceProof.readTime;
    const micro=Number(original.slice(-7,-1));expect(micro).toBeGreaterThan(0);expect(micro).toBeLessThan(999999);
    const offset=delta=>original.slice(0,-7)+String(micro+delta).padStart(6,'0')+'Z';
    for(const time of [offset(-1),original]){
       expect(await compare({fetcher:async()=>response([{missing:controlName,readTime:time}])}))
          .toEqual({matches:false,reason:'server-observation-not-newer',writeAuthorized:false});
    }
    const newer=offset(1);
    expect(await compare({fetcher:async()=>response([{missing:controlName,readTime:newer}])}))
       .toEqual({matches:true,reason:'original-generation-matches',readTime:newer,writeAuthorized:false});
    expect(await freshDb.getAll('mainSyncOutbox')).toEqual(rows);
 });
});
