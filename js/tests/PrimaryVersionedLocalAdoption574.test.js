import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import {webcrypto} from 'node:crypto';
import {TextEncoder,TextDecoder} from 'node:util';
import {ReadableStream} from 'node:stream/web';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {claimLocalOwnership,clearLocalOwnership,getLocalOwnerUid,getLocalOwnerRevision} from 'actual/services/LocalDataOwner.js';
import {announceDatasetReplaced,readDatasetReplacement,DATASET_REPLACED_LS_KEY,setPrimaryCommitStartupHold} from 'actual/services/CrossTabDatasetGuard.js';
import {captureVersionedCoherentPrimaryPlan} from 'actual/services/PrimaryCoherentSourcePlan.js';
import {captureLocalCloudDownload,preflightVersionedLocalCloudDownload,createVersionedPrimaryPreparationProof,commitVersionedLocalCloudDownload,commitLocalCloudDownload,
 verifyLocalCloudCommit,verifyUncommittedPrimaryPreparation,cancelVersionedUncommittedPreparation,sealLocalCloudCommit,sealVersionedLocalCloudCommit,isSealedVersionedCloudCommitReceipt,isSealedCloudCommitReceipt,confirmVersionedCloudPublication,confirmCoherentCloudPublication,isConfirmedVersionedPublication,PRIMARY_CLOUD_COMMIT_RECEIPT_KEY} from 'actual/services/PrimaryCloudLocalCommit.js';
import {classifyPrimaryCommitStartup,inspectPrimaryCommitStartup} from 'actual/services/PrimaryReceiptStartup.js';
if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
if(!globalThis.crypto.subtle)Object.defineProperty(globalThis.crypto,'subtle',{value:webcrypto.subtle,configurable:true});
if(!globalThis.TextEncoder)globalThis.TextEncoder=TextEncoder;
if(!globalThis.TextDecoder)globalThis.TextDecoder=TextDecoder;
const uid='A',pid='p1',projectId='demo-sa',account='projects/demo-sa/databases/(default)/documents/users/A',gen='g-first',
 root=account+'/primaryGenerationsV1/'+gen,time='2027-01-01T12:34:56.123456Z',when='2027-01-01T12:30:56.123000Z',
 date='2026-12-21',key='e1-'+date,digest='a'.repeat(64),intent='intent-day',op='op-first';
const scope={enabled:true,projectId:pid,defaultProjectId:pid};
const employee={id:'e1',number:'005',name:'Empleado',projectId:pid,updatedAt:100,hireDate:'2026-12-01',createdDate:'2026-12-01T00:00:00Z',loans:[]};
const position={id:'pos',name:'Ayudante',projectId:pid,updatedAt:100,hourlyRate:12};
const leader={id:'l',number:'01',name:'Líder',projectId:pid,updatedAt:100,createdDate:'2026-12-01T00:00:00Z'};
const project={id:pid,name:'Obra',status:'active'};
const old={key,employeeId:'e1',date,projectId:pid,present:true,hoursWorked:8,overtimeHours:0,updatedAt:100,notes:''};
const fresh=hours=>({...old,hoursWorked:hours,updatedAt:120});
function wire(v){
 if(v===null)return {nullValue:null};
 if(Array.isArray(v))return {arrayValue:{values:v.map(wire)}};
 if(typeof v==='object')return {mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,wire(x)]))}};
 if(typeof v==='number')return Number.isInteger(v)?{integerValue:String(v)}:{doubleValue:v};
 if(typeof v==='boolean')return {booleanValue:v};
 return {stringValue:v};
}
const doc=(name,value)=>({name,fields:wire(value).mapValue.fields,createTime:when,updateTime:when});
function fetchFixture({hours=9,remoteEmployee=employee}={}){
 const receipt=account+'/primaryIntentReceiptsV1/'+intent;
 const daily=doc(root+'/attendance/'+date,{date,records:{[key]:fresh(hours)},deviceId:'fixture',_primaryIntent:{intentId:intent,generation:gen,revision:1,operation:op,payloadDigest:digest}});
 daily.fields.updatedAt={timestampValue:when};
 const proof=doc(receipt,{intentId:intent,kind:'daily',date,generation:gen,revision:1,operation:op,payloadDigest:digest});proof.fields.committedAt={timestampValue:when};
 const docs=new Map([
  [account+'/primaryControlV1/control',doc(account+'/primaryControlV1/control',{active:gen,activeKind:'replace',target:'',operation:op,revision:1,kind:'replace',phase:'idle',hash:'b'.repeat(64),count:2,result:'committed'})],
  [root,doc(root,{generation:gen,revision:1,operation:op})],
  ...[
    doc(root+'/employees/e1',remoteEmployee),doc(root+'/positions/pos',position),doc(root+'/leaders/l',leader),
    doc(root+'/projectsV1/p1',project),doc(root+'/projectRegistryV1/default',{canonicalProjectId:pid}),doc(root+'/data/current',{schemaVersion:4}),
    doc(root+'/data/settings',{settings:{schemaVersion:4,businessName:'Restaurado'}}),daily,proof
  ].map(x=>[x.name,x])
 ]);
 return async(url,options)=>{
  const path=url.slice('https://firestore.googleapis.com/v1/'.length),body=JSON.parse(options.body);let rows;
  if(path.endsWith(':batchGet'))rows=body.documents.map(n=>docs.has(n)?{found:docs.get(n),readTime:time}:{missing:n,readTime:time});
  else{
   const q=body.structuredQuery,prefix=root+'/'+q.from[0].collectionId+'/',cursor=q.startAt?.values?.[0]?.referenceValue??'';
   rows=[...docs.values()].filter(x=>x.name.startsWith(prefix)&&x.name>cursor).sort((a,b)=>a.name.localeCompare(b.name)).slice(0,q.limit).map(document=>({document,readTime:time}));
   if(!rows.length)rows=[{readTime:time}];
  }
  const bytes=new Uint8Array(new TextEncoder().encode(JSON.stringify(rows)));
  return {status:200,ok:true,redirected:false,headers:{get:()=>null},body:new ReadableStream({start(c){c.enqueue(bytes);c.close();}})};
 };
}
let db,identity,current,user;
const guard=()=>current&&getLocalOwnerUid()===uid&&getLocalOwnerRevision()===identity.revision;
beforeEach(async()=>{
 localStorage.clear();setPrimaryCommitStartupHold(null);claimLocalOwnership(uid);identity={ownerUid:uid,revision:getLocalOwnerRevision()};
 localStorage.setItem('asistencia_canonical_'+uid,pid);current=true;user={uid,getIdToken:async()=> 'synthetic-only'};
 db=new IndexedDBService('versioned-local-adoption-'+Math.random());await db.init();
 await db.update('employees',employee);await db.update('positions',position);await db.update('leaders',leader);await db.update('projects',project);
 await db.update('attendance',old);await db.update('settings',{key:'app',schemaVersion:4,businessName:'Anterior'});
 await db.update('settings',{key:'independent',value:9});await db.update('pettyCashMovements',{id:'cash',amount:250});
 await db.update('payrollClosures',{id:'closure',periodKey:'fake',closedAt:123});
});
afterEach(()=>{jest.restoreAllMocks();db.db.close();setPrimaryCommitStartupHold(null);clearLocalOwnership();localStorage.clear();});
const source=(extra={})=>captureVersionedCoherentPrimaryPlan({projectId,identity,getUser:()=>user,isIdentityCurrent:guard,isReadCurrent:guard,fetcher:fetchFixture(extra),readLimits:{pageSize:1}});
const baseline=()=>captureLocalCloudDownload({db:db.db,identity,isCurrent:guard});
async function prepare(src=undefined){
 const sourcePlan=src??await source(),plan=await baseline();
 preflightVersionedLocalCloudDownload({plan,sourcePlan,entityScope:scope,isCurrent:guard});
 const previousToken=readDatasetReplacement(),proof=await createVersionedPrimaryPreparationProof({plan,sourcePlan,localCommitId:'local-op',previousToken,isCurrent:guard,sourceRoot:account});
 const context={uid,owner:uid,revision:identity.revision,sourceRequired:true,localCommitId:proof.localCommitId,preparationDigest:proof.digest,sourcePreviousReadyToken:proof.previousReadyToken,...proof.versionedContext};
 return {sourcePlan,plan,proof,previousToken,context};
}
function fence(p,context=p.context){
 let token;
 expect(announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:p.previousToken,downloadContext:context,onPublished:v=>token=v})).toBe(true);
 return token;
}
const commit=(p,token,fn=commitVersionedLocalCloudDownload)=>fn({plan:p.plan,sourcePlan:p.sourcePlan,entityScope:scope,cloudDownloadToken:token,isCurrent:()=>guard()&&readDatasetReplacement()===token});
const receipt=()=>db.get('settings',PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
async function unchanged(){
 expect(await db.get('attendance',key)).toEqual(expect.objectContaining({hoursWorked:8}));
 expect(await receipt()).toBeFalsy();expect(await db.get('settings','app')).toEqual(expect.objectContaining({businessName:'Anterior'}));
 expect(await db.get('pettyCashMovements','cash')).toEqual(expect.objectContaining({amount:250}));
 expect(await db.get('payrollClosures','closure')).toEqual(expect.objectContaining({periodKey:'fake'}));
}
test('versioned operation commits synthetic local rows and v3 receipt atomically, verifies after reopen and remains pending',async()=>{
 const p=await prepare(),token=fence(p),result=await commit(p,token);
 expect(result).toMatchObject({ok:true,committed:true,receipt:{status:'local-committed',sourceProof:{proofVersion:3,generation:gen}}});
 expect(await db.get('attendance',key)).toEqual(expect.objectContaining({hoursWorked:9}));
 expect(await db.get('settings','app')).toEqual(expect.objectContaining({businessName:'Restaurado'}));
 expect(await db.get('pettyCashMovements','cash')).toEqual(expect.objectContaining({amount:250}));
 expect(await db.get('payrollClosures','closure')).toEqual(expect.objectContaining({periodKey:'fake'}));
 expect(await db.get('settings','independent')).toEqual({key:'independent',value:9});
 expect(await db.getAll('mainSyncOutbox')).toEqual([]);expect(await db.getAll('sync_queue')).toEqual([]);
 const name=db.dbName;db.db.close();db=new IndexedDBService(name);await db.init();
 expect(await verifyLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:guard,sourceRoot:account})).toMatchObject({verified:true,snapshotOnly:true});
 expect((await inspectPrimaryCommitStartup({readReceipt:receipt})).blocked).toBe(true);
 expect(await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:token,isCurrent:guard,sourceRoot:account})).toMatchObject({ok:false,reason:'primary-versioned-publication-review'});
 expect(readDatasetReplacement()).toBe(token);
});
test('legacy commit never consumes or adopts the versioned marker',async()=>{
 const p=await prepare(),token=fence(p);
 expect(await commit(p,token,commitLocalCloudDownload)).toMatchObject({ok:false,committed:false,reason:'primary-source-proof-invalid'});await unchanged();
});
test('source plan substitution after baseline preparation is blocked before local writes',async()=>{
 const p=await prepare(),different=await source({hours:10}),token=fence(p);
 expect(await commit({...p,sourcePlan:different},token)).toMatchObject({ok:false,committed:false,reason:'primary-source-proof-invalid'});
 await unchanged();
});
test('wrong versioned marker source digest cannot commit',async()=>{
 const p=await prepare(),token=fence(p,{...p.context,sourceDigest:'f'.repeat(64)});
 expect((await commit(p,token)).ok).toBe(false);await unchanged();
});
test('later local edit stops transaction without losing local attendance',async()=>{
 const p=await prepare();await db.update('attendance',{...old,hoursWorked:7});const token=fence(p);
 const result=await commit(p,token);expect(result).toMatchObject({ok:false,committed:false,reason:'primary-baseline-changed'});
 expect(await db.get('attendance',key)).toEqual(expect.objectContaining({hoursWorked:7}));expect(await receipt()).toBeFalsy();
});
test('injected local write failure rolls back every store and receipt',async()=>{
 const p=await prepare(),token=fence(p),add=IDBObjectStore.prototype.add;
 jest.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(v,...args){
  if(this.name==='attendance')throw Error('synthetic write failure');return add.call(this,v,...args);
 });
 expect(await commit(p,token)).toMatchObject({ok:false,committed:false});await unchanged();
});
test('different financial records are held by the existing preflight',async()=>{
 const src=await source({remoteEmployee:{...employee,loans:[{id:'loan',amount:25}]}});
 const plan=await baseline();expect(()=>preflightVersionedLocalCloudDownload({plan,sourcePlan:src,entityScope:scope,isCurrent:guard})).toThrow();
 await unchanged();
});
test('startup rejects a receipt marker for a different versioned source, or incomplete published status',async()=>{
 const p=await prepare(),token=fence(p),result=await commit(p,token);expect(result.ok).toBe(true);
 const input={receipt:result.receipt,marker:token,revision:null,ownerUid:uid,ownerRevision:identity.revision};
 const changed=JSON.parse(token);changed.downloadContext.sourceProjectionDigest='f'.repeat(64);
 expect(classifyPrimaryCommitStartup({...input,receipt:{...input.receipt,replacementToken:JSON.stringify(changed)}})).toMatchObject({blocked:true,reason:'primary-receipt-invalid'});
 expect(classifyPrimaryCommitStartup({...input,receipt:{...input.receipt,status:'published'}})).toMatchObject({blocked:true,reason:'primary-receipt-invalid'});
});

test('startup restores only the exact missing versioned fence after durable local commit and stays blocked',async()=>{
 const p=await prepare(),token=fence(p),result=await commit(p,token);expect(result.ok).toBe(true);
 localStorage.removeItem(DATASET_REPLACED_LS_KEY);
 const review=await inspectPrimaryCommitStartup({readReceipt:receipt});
 expect(review).toMatchObject({blocked:true,reason:'primary-receipt-pending',fenceRestored:true});
 expect(readDatasetReplacement()).toBe(token);expect((await receipt()).status).toBe('local-committed');
});
test('uncommitted versioned preparation is provable only for its exact baseline and account source root',async()=>{
 const p=await prepare(),token=fence(p);
 expect(await verifyUncommittedPrimaryPreparation({db:db.db,identity,token,isCurrent:guard,sourceRoot:account})).toMatchObject({verified:true});
 expect(await verifyUncommittedPrimaryPreparation({db:db.db,identity,token,isCurrent:guard,sourceRoot:account+'-other'})).toMatchObject({verified:false});
 await unchanged();
});

async function sealVersioned(p,token){
 let sealedToken;
 expect(announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:token,downloadContext:p.context,onPublished:v=>sealedToken=v})).toBe(true);
 const result=await sealVersionedLocalCloudCommit({db:db.db,identity,cloudDownloadToken:sealedToken,isCurrent:guard,sourceRoot:account});
 expect(result.ok).toBe(true);
 return {sealedToken,sealed:result.receipt};
}
function readyMarker(sealedToken){
 let ready;expect(announceDatasetReplaced('full-replace',{expectedReplacementToken:sealedToken,onPublished:v=>ready=v})).toBe(true);return ready;
}
test('explicit v3 seal and publication confirms only matching source and durable receipt; old seal/confirmation cannot consume it',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken,sealed}=await sealVersioned(p,token);
 expect(isSealedVersionedCloudCommitReceipt(sealed,sealedToken)).toBe(true);
 expect(isSealedCloudCommitReceipt(sealed,sealedToken)).toBe(false);
 expect(await sealLocalCloudCommit({db:db.db,identity,cloudDownloadToken:sealedToken,isCurrent:guard,sourceRoot:account})).toMatchObject({ok:false});
 const ready=readyMarker(sealedToken);
 expect(JSON.parse(ready).versionedSource).toEqual(p.proof.versionedContext);
 const startupBefore=classifyPrimaryCommitStartup({receipt:sealed,marker:ready,revision:sealed.sealedRevision,ownerUid:uid,ownerRevision:identity.revision});
 expect(startupBefore).toMatchObject({blocked:true,reason:'primary-receipt-pending'});
 expect(await confirmCoherentCloudPublication({db:db.db,sealed,token:ready,isOwnerCurrent:guard})).toMatchObject({ok:false});
 const confirmed=await confirmVersionedCloudPublication({db:db.db,sealed,token:ready,isOwnerCurrent:guard});
 expect(confirmed).toMatchObject({ok:true,receipt:{status:'published',publishedToken:ready}});
 expect(isConfirmedVersionedPublication(confirmed.receipt,ready)).toBe(true);
 expect(await inspectPrimaryCommitStartup({readReceipt:receipt})).toMatchObject({blocked:false,state:'ready'});
});
test('crash after ready marker but before versioned receipt publication restores sealed fence and permits explicit retry',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken}=await sealVersioned(p,token),ready=readyMarker(sealedToken);
 const recovery=await inspectPrimaryCommitStartup({readReceipt:receipt});
 expect(recovery).toMatchObject({blocked:true,reason:'primary-receipt-pending',fenceRestored:true});expect(readDatasetReplacement()).toBe(sealedToken);
 const retry=await sealVersionedLocalCloudCommit({db:db.db,identity,cloudDownloadToken:sealedToken,isCurrent:guard,sourceRoot:account});
 expect(retry.ok).toBe(true);const final=readyMarker(sealedToken);
 expect(await confirmVersionedCloudPublication({db:db.db,sealed:retry.receipt,token:final,isOwnerCurrent:guard})).toMatchObject({ok:true});
 expect((await receipt()).publishedToken).toBe(final);
});
test('tampered ready versioned source marker cannot confirm or replace a valid competing marker',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken,sealed}=await sealVersioned(p,token),ready=readyMarker(sealedToken);
 const altered=JSON.parse(ready);altered.versionedSource.sourceDigest='f'.repeat(64);const other=JSON.stringify(altered);
 localStorage.setItem(DATASET_REPLACED_LS_KEY,other);
 expect(await confirmVersionedCloudPublication({db:db.db,sealed,token:other,isOwnerCurrent:guard})).toMatchObject({ok:false});
 expect(await inspectPrimaryCommitStartup({readReceipt:receipt})).toMatchObject({blocked:true,fenceRestored:false});
 expect(readDatasetReplacement()).toBe(other);
});
test('after confirmed v3 publication, a new token with the same operation and revision cannot masquerade as exact published token',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken,sealed}=await sealVersioned(p,token),ready=readyMarker(sealedToken);
 const published=await confirmVersionedCloudPublication({db:db.db,sealed,token:ready,isOwnerCurrent:guard});expect(published.ok).toBe(true);
 const another=JSON.parse(ready);another.nonce='not-original';
 const review=classifyPrimaryCommitStartup({receipt:published.receipt,marker:JSON.stringify(another),revision:published.receipt.sealedRevision,ownerUid:uid,ownerRevision:identity.revision});
 expect(review.blocked).toBe(true);
});

test('versioned marker with no durable receipt always holds, and verified no-op cancellation restores exact prior marker once',async()=>{
 const p=await prepare(),token=fence(p);
 const absent=await inspectPrimaryCommitStartup({readReceipt:async()=>undefined});
 expect(absent).toMatchObject({blocked:true,reason:'primary-versioned-receipt-missing'});
 expect(announceDatasetReplaced('cloud-download-cancelled',{expectedReplacementToken:token})).toBe(false);
 const evidence=await verifyUncommittedPrimaryPreparation({db:db.db,identity,token,isCurrent:guard,sourceRoot:account});
 expect(evidence.verified).toBe(true);
 expect(await cancelVersionedUncommittedPreparation({proof:{...evidence.proof}})).toMatchObject({ok:false});
 const cancelled=await cancelVersionedUncommittedPreparation({proof:evidence.proof});
 expect(cancelled).toMatchObject({ok:true,token:p.previousToken});
 expect(readDatasetReplacement()).toBe(p.previousToken);await unchanged();
 expect(await cancelVersionedUncommittedPreparation({proof:evidence.proof})).toMatchObject({ok:false});
});
test('unconfirmed versioned ready marker is never evidence of receipt absence or completion',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken}=await sealVersioned(p,token),ready=readyMarker(sealedToken);
 expect(classifyPrimaryCommitStartup({receipt:null,marker:ready,revision:JSON.parse(ready).cloudDownloadRevision,ownerUid:uid,ownerRevision:identity.revision}))
   .toMatchObject({blocked:true,reason:'primary-versioned-receipt-missing'});
});
test('modified prior-ready token cannot certify a versioned no-op cancellation',async()=>{
 const p=await prepare(),token=fence(p);
 const altered=JSON.parse(token);altered.downloadContext.sourcePreviousReadyToken='not-a-ready-marker';
 localStorage.setItem(DATASET_REPLACED_LS_KEY,JSON.stringify(altered));
 expect(await verifyUncommittedPrimaryPreparation({db:db.db,identity,token:readDatasetReplacement(),isCurrent:guard,sourceRoot:account})).toMatchObject({verified:false});
 await unchanged();
});

test('versioned ready startup rechecks durable receipt under the same lock before unblocking',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken,sealed}=await sealVersioned(p,token),ready=readyMarker(sealedToken);
 const published=await confirmVersionedCloudPublication({db:db.db,sealed,token:ready,isOwnerCurrent:guard});expect(published.ok).toBe(true);
 const reread=jest.fn().mockResolvedValueOnce(published.receipt).mockResolvedValueOnce({...published.receipt,payloadDigest:'f'.repeat(64)});
 expect(await inspectPrimaryCommitStartup({readReceipt:reread})).toMatchObject({blocked:true});expect(reread).toHaveBeenCalledTimes(2);
 expect(await inspectPrimaryCommitStartup({readReceipt:receipt})).toMatchObject({blocked:false,state:'ready'});
});
test('changed versioned sealed receipt metadata cannot be verified or resealed',async()=>{
 const p=await prepare(),token=fence(p);expect((await commit(p,token)).ok).toBe(true);
 const {sealedToken,sealed}=await sealVersioned(p,token);
 // Synthetic persisted corruption outside the active application guard.
 await new Promise((resolve,reject)=>{
  const tx=db.db.transaction(['settings'],'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  tx.objectStore('settings').put({...sealed,sealedRevision:'wrong-revision'});
 });
 expect(await verifyLocalCloudCommit({db:db.db,identity,cloudDownloadToken:sealedToken,isCurrent:guard,sourceRoot:account})).toMatchObject({verified:false});
 expect(await sealVersionedLocalCloudCommit({db:db.db,identity,cloudDownloadToken:sealedToken,isCurrent:guard,sourceRoot:account})).toMatchObject({ok:false});
});
