/** Actual Chromium + IndexedDB v23 + isolated real Firestore emulator. */
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),fs=require('node:fs'),{pathToFileURL}=require('node:url');
const {seedFixture,executeFixtureTransaction,inspectFixture}=require('../primary-generation-trusted-attendance/transaction-fixture.cjs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const repo=path.resolve(__dirname,'../..'),esbuild=require(path.join(repo,'node_modules/esbuild')),puppeteer=require(path.join(repo,'node_modules/puppeteer-core'));
const sdkNames=fs.readFileSync(path.join(repo,'js/modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean);
const sdkStub=sdkNames.map(n=>n==='auth'?'export const auth={currentUser:null};':n==='onAuthStateChanged'?'export const onAuthStateChanged=()=>()=>{};':'export const '+n+'=()=>{};').join('\n');
const sdkPlugin={name:'synthetic-firebase',setup(build){
 build.onResolve({filter:/data\/firebase\.js$/},()=>({path:'fixture-firebase',namespace:'fixture-firebase'}));
 build.onLoad({filter:/.*/,namespace:'fixture-firebase'},()=>({contents:sdkStub,loader:'js'}));
}};
const projectId='demo-sa-primary-generation',uid='fixture-transaction-a',relative='users/'+uid,g='g-local-adoption',root=relative+'/primaryGenerationsV1/'+g,
 database='projects/'+projectId+'/databases/(default)',base=database+'/documents',account=base+'/'+relative,absolute=base+'/'+root,
 project='p1',person='e1',pos='pos',leaderId='l',day='2026-12-21',key=person+'-'+day,op='op-local-adoption',
 mod=name=>pathToFileURL(path.resolve(repo,'js/modules/services',name+'.js')).href;
const employee={id:person,number:'005',name:'Empleado',projectId:project,positions:[pos],updatedAt:100,hireDate:'2026-12-01',createdDate:'2026-12-01T00:00:00Z',loans:[{amount:250,id:'synthetic-loan',payments:[{amount:25,id:'synthetic-paid'}]}]};
const position={id:pos,name:'Ayudante',projectId:project,updatedAt:100,hourlyRate:12};
const leader={id:leaderId,number:'01',name:'Líder',projectId:project,updatedAt:100,createdDate:'2026-12-01T00:00:00Z'};
const worksite={id:project,name:'Obra ficticia',status:'active'};
const attendance={employeeId:person,date:day,projectId:project,present:true,hoursWorked:8,overtimeHours:0,updatedAt:100,deletedAt:null,
 selectedPosition:pos,multiPosition:false,positionHours:[],notes:'old',noteUpdatedAt:100};
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(mod('PrimaryCanonicalAttendanceIntent'));
 await seedFixture(uid,[[relative+'/primaryControlV1/control',{active:g,activeKind:'replace',target:'',operation:op,revision:1,kind:'replace',phase:'idle',hash:'a'.repeat(64),count:4,result:'committed'}],
  [root,{generation:g,revision:1,operation:op}],[root+'/projectRegistryV1/default',{canonicalProjectId:project}],[root+'/projectsV1/'+project,worksite],
  [root+'/employees/'+person,employee],[root+'/positions/'+pos,position],[root+'/leaders/'+leaderId,leader],
  [root+'/attendance/'+day,{date:day,records:{[key]:attendance}}],[root+'/data/current',{schemaVersion:4}],[root+'/data/settings',{settings:{schemaVersion:4,businessName:'Restaurado'}}]]);
 const row={key:1,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:123,originalKind:'daily',primaryIntent:{
  protocol:1,state:'bound',intentId:'intent-local-adoption',ownerUid:uid,ownerRevision:'original',datasetRevision:'dataset',generation:g,activeKind:'replace',
  receiptDigest:'b'.repeat(64),controlHash:'a'.repeat(64),controlRevision:1,controlCount:4},
  originalEntry:{kind:'daily',status:'pending',ts:123,dateKey:day,scope:{enabled:true,projectId:project,defaultProjectId:project},
  records:{[key]:{...attendance,hoursWorked:9,overtimeHours:1,updatedAt:120,notes:'new',noteUpdatedAt:120}}}};
 const prepared=await preparePrimaryAttendanceIntent({row,expectedOwnerUid:uid});assert(prepared.ok);
 const remote=await executeFixtureTransaction(prepared,uid);assert.equal(remote.status,'committed',JSON.stringify(remote));
 const bundle=await esbuild.build({stdin:{contents:`
import * as core from './js/modules/services/PrimaryCloudLocalCommit.js';
import * as owner from './js/modules/services/LocalDataOwner.js';
import * as marker from './js/modules/services/CrossTabDatasetGuard.js';
import * as startup from './js/modules/services/PrimaryReceiptStartup.js';
import {captureVersionedCoherentPrimaryPlan} from './js/modules/services/PrimaryCoherentSourcePlan.js';
import {createPrimaryDeviceAdmission} from './js/modules/services/PrimaryDeviceAdmission.js';
import {captureVersionedDurablePrimaryGenerationBinding,captureDurablePrimaryGenerationBinding,isDurablePrimaryGenerationBindingCurrent} from './js/modules/services/PrimaryDurableGenerationBinding.js';
import {createPrimaryGenerationIntentOutbox} from './js/modules/services/PrimaryGenerationIntentOutbox.js';
import {preparePrimaryAttendanceIntent} from './js/modules/services/PrimaryCanonicalAttendanceIntent.js';
import {compareVersionedPrimaryIntentWithFreshServer} from './js/modules/services/PrimaryIntentGenerationComparison.js';
import { IndexedDBService } from './js/modules/services/IndexedDBService.js';
import {auth} from './js/modules/data/firebase.js';
import {MainSyncStore} from './js/modules/services/MainSyncStore.js';
import {PRIMARY_LOCAL_BASELINE_STORES} from './js/modules/services/PrimaryLocalBaseline.js';
Object.assign(globalThis,{core,owner,marker,startup,captureVersionedCoherentPrimaryPlan,PRIMARY_LOCAL_BASELINE_STORES,createPrimaryDeviceAdmission,captureVersionedDurablePrimaryGenerationBinding,captureDurablePrimaryGenerationBinding,isDurablePrimaryGenerationBindingCurrent,createPrimaryGenerationIntentOutbox,preparePrimaryAttendanceIntent,compareVersionedPrimaryIntentWithFreshServer,IndexedDBService,auth,MainSyncStore});`,resolveDir:repo},bundle:true,write:false,format:'iife',plugins:[sdkPlugin]});
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
   if(req.url==='/fixture-read'&&req.method==='POST'){
    let bodyText='';for await(const chunk of req)bodyText+=chunk;
    const {target,body}=JSON.parse(bodyText);
    assert(target===absolute+':runQuery'||target===base+':batchGet');
    const r=await fetch('http://'+host+'/v1/'+target,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
      signal:AbortSignal.timeout(15000),body:JSON.stringify(body)});
    res.statusCode=r.status;res.setHeader('Content-Type','application/json');res.end(await r.text());return;
   }
   res.setHeader('Content-Type','text/html');res.end('<!doctype html><script src="/bundle.js"></script>');
  }catch(_){res.statusCode=500;res.end('{"error":"synthetic read failed"}');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const local='http://127.0.0.1:'+server.address().port+'/';
 let browser;
 try{
  browser=await puppeteer.launch({executablePath:'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage();await page.setRequestInterception(true);
  page.on('request',req=>req.url().startsWith(local)?req.continue():req.abort());
  await page.goto(local);
  const initial=await page.evaluate(async({projectId,uid,absolute,base,account,employee,position,leader,worksite,attendance,key,project})=>{
   const check=(ok,msg)=>{if(!ok)throw Error(msg);};
   const done=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   const req=indexedDB.open('native-versioned-local-adoption',23);
   req.onupgradeneeded=()=>{
    for(const [name,keyPath] of Object.entries(PRIMARY_LOCAL_BASELINE_STORES)){
     const store=req.result.createObjectStore(name,{keyPath,autoIncrement:['sync_queue','mainSyncOutbox'].includes(name)});
     if(name==='attendance')store.createIndex('employeeDate',['employeeId','date'],{unique:true});
     if(name==='mainSyncOutbox')store.createIndex('kind','kind');
    }
    req.result.createObjectStore('payrollClosures',{keyPath:'id'});req.result.createObjectStore('pettyCashMovements',{keyPath:'id'});
   };
   const db=await done(req);owner.claimLocalOwnership(uid);localStorage.setItem('asistencia_canonical_'+uid,project);
   const identity={ownerUid:owner.getLocalOwnerUid(),revision:owner.getLocalOwnerRevision()},identityCurrent=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
   const write=rows=>new Promise((resolve,reject)=>{const tx=db.transaction(Object.keys(rows),'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
     for(const [name,records] of Object.entries(rows))for(const r of records)tx.objectStore(name).put(r);});
   const get=(store,key)=>done(db.transaction([store],'readonly').objectStore(store).get(key));
   await write({employees:[employee],positions:[position],leaders:[leader],projects:[worksite],attendance:[{...attendance,key}],
    settings:[{key:'app',schemaVersion:4,businessName:'Anterior'},{key:'independent',value:12}],payrollClosures:[{id:'closure',amount:300}],pettyCashMovements:[{id:'cash',amount:100}]});
   const scope={enabled:true,projectId:project,defaultProjectId:project};
   const fakeUser={uid,getIdToken:async()=> 'synthetic-browser-token-never-forwarded'};
   const fetcher=(url,init)=>{
        const official='https://firestore.googleapis.com/v1/';check(url.startsWith(official),'invalid target');
        const target=url.slice(official.length);check(target===absolute+':runQuery'||target===base+':batchGet','invalid path');
        return fetch('/fixture-read',{method:'POST',signal:init.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({target,body:JSON.parse(init.body)})});
   };
   async function prepareRun(localCommitId){
    const previous=marker.readDatasetReplacement(),beforeCurrent=()=>identityCurrent()&&marker.readDatasetReplacement()===previous;
    const plan=await core.captureLocalCloudDownload({db,identity,isCurrent:beforeCurrent});
    const sourcePlan=await captureVersionedCoherentPrimaryPlan({projectId,identity,getUser:()=>fakeUser,isIdentityCurrent:identityCurrent,isReadCurrent:beforeCurrent,
      readLimits:{pageSize:1},fetcher});
    core.preflightVersionedLocalCloudDownload({plan,sourcePlan,entityScope:scope,isCurrent:beforeCurrent});
    const proof=await core.createVersionedPrimaryPreparationProof({plan,sourcePlan,localCommitId,previousToken:previous,isCurrent:beforeCurrent,sourceRoot:account});
    let token;
    const context={uid,owner:uid,revision:identity.revision,localCommitId:proof.localCommitId,sourceRequired:true,preparationDigest:proof.digest,sourcePreviousReadyToken:proof.previousReadyToken,...proof.versionedContext};
    check(marker.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:previous,downloadContext:context,onPublished:v=>token=v}),'prepare failed');
    return {token,context,plan,sourcePlan};
   }
   const runCommit=p=>core.commitVersionedLocalCloudDownload({plan:p.plan,sourcePlan:p.sourcePlan,entityScope:scope,cloudDownloadToken:p.token,isCurrent:()=>identityCurrent()&&marker.readDatasetReplacement()===p.token});
   const failing=await prepareRun('native-versioned-rollback'),add=IDBObjectStore.prototype.add;
   IDBObjectStore.prototype.add=function(value,...args){if(this.name==='attendance')throw Error('synthetic write failure');return add.call(this,value,...args);};
   let aborted;try{aborted=await runCommit(failing);}finally{IDBObjectStore.prototype.add=add;}
   check(!aborted.ok&&!aborted.committed,'failure did not roll back');
   check((await get('attendance',key)).hoursWorked===8,'rollback lost attendance');
   check(!(await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)),'rollback wrote receipt');
   const noOp=await core.verifyUncommittedPrimaryPreparation({db,identity,token:failing.token,sourceRoot:account,isCurrent:identityCurrent});
   check(noOp.verified,'rollback no-op proof failed '+noOp.reason);
   check(!marker.announceDatasetReplaced('cloud-download-cancelled',{expectedReplacementToken:failing.token}),'legacy cancellation unexpectedly accepted');
   const cancelled=await core.cancelVersionedUncommittedPreparation({proof:noOp.proof});check(cancelled.ok,'exact no-op cancellation failed '+cancelled.reason);
   const success=await prepareRun('native-versioned-commit'),token=success.token,committed=await runCommit(success);
   check(committed.ok,'versioned commit: '+committed.reason);
   check((await get('attendance',key)).hoursWorked===9,'wrong local attendance');
   check((await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).sourceProof.proofVersion===3,'missing v3 receipt');
   check((await get('employees',employee.id)).loans[0].payments[0].amount===25,'embedded loan record changed');
   check((await get('payrollClosures','closure')).amount===300,'closure changed');
   check((await get('pettyCashMovements','cash')).amount===100,'cash changed');
   check((await get('settings','independent')).value===12,'setting changed');
   db.close();return {identity,token,key};
  },{projectId,uid,absolute,base,account,employee,position,leader,worksite,attendance,key,project});
  console.log('PASS Chromium actual IndexedDB failure rolls back all rows and receipt; verified no-op cancellation, then versioned atomic commit, cash/closure/settings preserved.');
  await page.reload();
  const interrupted=await page.evaluate(async({initial,account})=>{
   const check=(ok,msg)=>{if(!ok)throw Error(msg);},done=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   const db=await done(indexedDB.open('native-versioned-local-adoption',23)),get=(store,key)=>done(db.transaction([store],'readonly').objectStore(store).get(key));
   const {identity,token,key}=initial,current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
   const verify=await core.verifyLocalCloudCommit({db,identity,cloudDownloadToken:token,isCurrent:current,sourceRoot:account});
   check(verify.verified,'receipt after reload: '+verify.reason);check((await get('attendance',key)).hoursWorked===9,'stored data missing');
   localStorage.removeItem(marker.DATASET_REPLACED_LS_KEY);
   const restored=await startup.inspectPrimaryCommitStartup({readReceipt:()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
   check(restored.blocked&&restored.fenceRestored,'restart did not restore exact fence');check(marker.readDatasetReplacement()===token,'wrong recovered fence');
   let sealedToken;check(marker.announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:token,downloadContext:JSON.parse(token).downloadContext,onPublished:v=>sealedToken=v}),'seal marker transition failed');
   const sealed=await core.sealVersionedLocalCloudCommit({db,identity,cloudDownloadToken:sealedToken,isCurrent:current,sourceRoot:account});
   check(sealed.ok,'v3 seal failed '+sealed.reason);check(core.isSealedVersionedCloudCommitReceipt(sealed.receipt,sealedToken),'no verified seal');
   let ready;check(marker.announceDatasetReplaced('full-replace',{expectedReplacementToken:sealedToken,onPublished:v=>ready=v}),'ready marker failed');
   db.close();return {identity,sealedToken,ready,key};
  },{initial,account});
  console.log('PASS real page reload verifies exact stored v3 receipt, restores lost preparatory marker, then seals versioned receipt.');
  await page.reload();
  const published=await page.evaluate(async({interrupted,account})=>{
   const check=(ok,msg)=>{if(!ok)throw Error(msg);},done=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   const db=await done(indexedDB.open('native-versioned-local-adoption',23)),get=(store,key)=>done(db.transaction([store],'readonly').objectStore(store).get(key));
   const {identity,sealedToken,key}=interrupted,current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
   const recovered=await startup.inspectPrimaryCommitStartup({readReceipt:()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
   check(recovered.blocked&&recovered.fenceRestored&&marker.readDatasetReplacement()===sealedToken,'unconfirmed publication released before durable receipt');
   const sealed=await core.sealVersionedLocalCloudCommit({db,identity,cloudDownloadToken:sealedToken,isCurrent:current,sourceRoot:account});
   check(sealed.ok,'reseal failed '+sealed.reason);
   let ready;check(marker.announceDatasetReplaced('full-replace',{expectedReplacementToken:sealedToken,onPublished:v=>ready=v}),'republish marker failed');
   const result=await core.confirmVersionedCloudPublication({db,sealed:sealed.receipt,token:ready,isOwnerCurrent:current});
   check(result.ok,'confirm failed '+result.reason);check(core.isConfirmedVersionedPublication(result.receipt,ready),'unconfirmed local receipt');
   db.close();return {ready,identity,key};
  },{interrupted,account});
  console.log('PASS actual browser interruption between ready marker and durable publication restores sealed fence, then exact confirmation succeeds.');
  await page.reload();
  const secondPreparation=await page.evaluate(async({published,account,projectId,uid,absolute,base})=>{
   const check=(ok,msg)=>{if(!ok)throw Error(msg);},done=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   const db=await done(indexedDB.open('native-versioned-local-adoption',23)),get=(store,key)=>done(db.transaction([store],'readonly').objectStore(store).get(key));
   const review=await startup.inspectPrimaryCommitStartup({readReceipt:()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
   check(!review.blocked&&review.state==='ready','published source not ready before second preparation');
   const identity=published.identity,previous=marker.readDatasetReplacement(),current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision&&marker.readDatasetReplacement()===previous;
   const plan=await core.captureLocalCloudDownload({db,identity,isCurrent:current});
   const user={uid,getIdToken:async()=> 'synthetic-browser-token-never-forwarded'};
   const sourcePlan=await captureVersionedCoherentPrimaryPlan({projectId,identity,getUser:()=>user,isIdentityCurrent:current,isReadCurrent:current,
      readLimits:{pageSize:1},fetcher:(url,init)=>{
       const target=url.slice('https://firestore.googleapis.com/v1/'.length);
       check(target===absolute+':runQuery'||target===base+':batchGet','invalid path');
       return fetch('/fixture-read',{method:'POST',signal:init.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({target,body:JSON.parse(init.body)})});
      }});
   const proof=await core.createVersionedPrimaryPreparationProof({plan,sourcePlan,localCommitId:'native-second-noop',previousToken:previous,isCurrent:current,sourceRoot:account});
   let pending;
   const context={uid,owner:uid,revision:identity.revision,localCommitId:proof.localCommitId,sourceRequired:true,preparationDigest:proof.digest,
     sourcePreviousReadyToken:proof.previousReadyToken,...proof.versionedContext};
   check(marker.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:previous,downloadContext:context,onPublished:v=>pending=v}),'second prep failed');
   db.close();return {identity,previous,pending};
  },{published,account,projectId,uid,absolute,base});
  await page.reload();
  await page.evaluate(async({secondPreparation,account})=>{
   const done=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
   const db=await done(indexedDB.open('native-versioned-local-adoption',23)),get=(store,key)=>done(db.transaction([store],'readonly').objectStore(store).get(key));
   const {identity,previous,pending}=secondPreparation,current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision&&marker.readDatasetReplacement()===pending;
   const evidence=await core.verifyUncommittedPrimaryPreparation({db,identity,token:pending,sourceRoot:account,isCurrent:current});
   if(!evidence.verified)throw Error('prior v3 no-op proof failed '+evidence.reason);
   const cancelled=await core.cancelVersionedUncommittedPreparation({proof:evidence.proof});
   if(!cancelled.ok||cancelled.token!==previous||marker.readDatasetReplacement()!==previous)throw Error('prior exact v3 marker not restored '+cancelled.reason);
   const prior=await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
   if(prior.status!=='published'||prior.publishedToken!==previous)throw Error('previous receipt was altered');
   const review=await startup.inspectPrimaryCommitStartup({readReceipt:async()=>prior});
   if(review.blocked||review.state!=='ready')throw Error('original ready receipt not restored');
   db.close();
  },{secondPreparation,account});
  console.log('PASS actual browser second interrupted preparation restores exact prior v3 published marker and retains its receipt without rewriting data.');
  await page.reload();
  const bound=await page.evaluate(async({published,projectId,uid,absolute,base,project,attendance,key,day})=>{
   const check=(ok,msg)=>{if(!ok)throw Error(msg);};
   const service=new IndexedDBService('native-versioned-local-adoption');await service.init();
   const db=service.db;
   const review=await startup.inspectPrimaryCommitStartup({readReceipt:()=>service.get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
   check(!review.blocked&&review.state==='ready','published v3 receipt not ready');
   auth.currentUser={uid,getIdToken:async()=> 'synthetic-browser-token-never-forwarded'};
   MainSyncStore.bindAuthOwner(()=>auth.currentUser?.uid);check(MainSyncStore.resumeForOwner(uid),'outbox owner not admitted');
   const admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser}),token=admission.capture();check(token,'device admission missing');
   const binding=await captureVersionedDurablePrimaryGenerationBinding({admission,token,db,projectId});
   check(binding.ok&&binding.binding.generation==='g-local-adoption'&&isDurablePrimaryGenerationBindingCurrent(binding.binding,admission,token),'versioned original binding failed '+binding.reason);
   const legacy=await captureDurablePrimaryGenerationBinding({admission,token,db,projectId});check(!legacy.ok,'legacy read accepted v3');
   const queue=createPrimaryGenerationIntentOutbox({service,admission});
   const entry={kind:'daily',dateKey:day,records:{[key]:{...attendance,hoursWorked:11,updatedAt:140}},scope:{enabled:true,projectId:project,defaultProjectId:project},ts:140,status:'pending'};
   const handle=queue.capture({token,entry,intentId:'intent-browser-local',binding:binding.binding});
   check(handle.stamp.state==='bound'&&handle.stamp.generation==='g-local-adoption','intent not bound');
   const appended=await queue.append(handle);check(appended.ok,'intent append failed '+appended.reason);
   const pending=await service.getAll('mainSyncOutbox');check(pending.length===1,'unexpected pending count');
   const fetcher=(url,init)=>{
     const official='https://firestore.googleapis.com/v1/';check(url.startsWith(official),'invalid target');
     const target=url.slice(official.length);check(target===base+':batchGet','invalid fresh path');
     return fetch('/fixture-read',{method:'POST',signal:init.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({target,body:JSON.parse(init.body)})});
   };
   const compared=await compareVersionedPrimaryIntentWithFreshServer({service,key:pending[0].key,projectId,admission,token,fetcher,getUser:()=>auth.currentUser});
   check(compared.matches&&compared.writeAuthorized===false,'fresh match failed '+compared.reason);
   // Keep these exact local handles only for the synthetic remote rotation check.
   globalThis.fixtureVersioned={service,key:pending[0].key,projectId,admission,token,fetcher};
   const canonical=await preparePrimaryAttendanceIntent({row:pending[0],expectedOwnerUid:uid});check(canonical.ok,'actual durable row canonical verification failed');
   return {receiptStatus:(await service.get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).status,originalGeneration:binding.binding.generation,pending:pending.length,
      canonical:canonical.canonical,digest:canonical.digest};
  },{published,projectId,uid,absolute,base,project,attendance,key,day});
  assert.equal(bound.receiptStatus,'published');assert.equal(bound.originalGeneration,g);assert.equal(bound.pending,1);
  console.log('PASS actual fresh browser verifies published v3 receipt, captures original generation and preserves a durable bound intent without write authority.');
  // The actual durable browser row is passed only to the trusted synthetic
  // emulator transaction fixture, not a browser sender or production API.
  const originalIntent={canonical:bound.canonical,digest:bound.digest};
  const sent=await executeFixtureTransaction(originalIntent,uid);assert.equal(sent.status,'committed',JSON.stringify(sent));
  const applied=await inspectFixture(uid,root+'/attendance/'+day);
  assert.equal(applied.data.records[key].hoursWorked,11);
  const retry=await executeFixtureTransaction(originalIntent,uid);assert.equal(retry.status,'already-recorded');
  const proof=await inspectFixture(uid,relative+'/primaryIntentReceiptsV1/intent-browser-local');
  assert.equal(proof.data.payloadDigest,bound.digest);
  console.log('PASS actual durable browser intent -> exact canonical content -> atomic trusted emulator day/receipt, retry does not duplicate; local queue not retired.');
  await seedFixture(uid,[[relative+'/primaryControlV1/control',{active:'g-newer',activeKind:'replace',target:'',operation:'op-newer',revision:2,kind:'replace',phase:'idle',hash:'b'.repeat(64),count:4,result:'committed'}]]);
  await page.evaluate(async()=>{
   const f=globalThis.fixtureVersioned;
   const before=await f.service.getAll('mainSyncOutbox');
   const result=await compareVersionedPrimaryIntentWithFreshServer({...f,getUser:()=>auth.currentUser});
   if(result.matches||result.writeAuthorized||result.reason!=='server-generation-needs-review')throw Error('stale intent not held '+JSON.stringify(result));
   const after=await f.service.getAll('mainSyncOutbox');
   if(JSON.stringify(before)!==JSON.stringify(after))throw Error('pending intent changed after remote rotation');
   f.service.db.close();
  });
  console.log('PASS real change of remote generation holds original durable queue operation unchanged; no send or retirement.');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
