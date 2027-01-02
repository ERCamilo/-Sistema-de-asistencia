/** Chromium IndexedDB + synthetic real Firestore emulator, explicit v4 local lifecycle and origin-bound pending queue, no sender. */
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),fs=require('node:fs');
const host=process.env.FIRESTORE_EMULATOR_HOST;assert.equal(host,'127.0.0.1:9187');
const repo=path.resolve(__dirname,'../..'),esbuild=require(path.join(repo,'node_modules/esbuild')),puppeteer=require(path.join(repo,'node_modules/puppeteer-core'));
const sdkNames=fs.readFileSync(path.join(repo,'js/modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean);
const sdkStub=sdkNames.map(n=>n==='auth'?'export const auth={currentUser:null};':n==='onAuthStateChanged'?'export const onAuthStateChanged=()=>()=>{};':'export const '+n+'=()=>{};').join('\n');
const plugin={name:'synthetic-firebase',setup(b){b.onResolve({filter:/data\/firebase\.js$/},()=>({path:'fixture-firebase',namespace:'fixture-firebase'}));b.onLoad({filter:/.*/,namespace:'fixture-firebase'},()=>({contents:sdkStub,loader:'js'}));}};
const projectId='demo-sa-primary-generation',uid='fixture-migrated-local',base='projects/'+projectId+'/databases/(default)/documents',account=base+'/users/'+uid,absolute=account+'/primaryGenerationsV1/g-resume',index=account+'/primaryMigrationManifestsV1/op-resume',day='2026-12-21',key='e1-'+day;
const singles=['data/current','data/settings','projectRegistryV1/default'],collections=['employees','positions','leaders','attendance','projectsV1','projectAliasesV1'];
(async()=>{
 const bundle=await esbuild.build({stdin:{contents:`
import * as core from './js/modules/services/PrimaryCloudLocalCommit.js';
import * as owner from './js/modules/services/LocalDataOwner.js';
import * as marker from './js/modules/services/CrossTabDatasetGuard.js';
import * as startup from './js/modules/services/PrimaryReceiptStartup.js';
import {captureMigratedCoherentPrimaryPlanForLab} from './js/modules/services/PrimaryCoherentSourcePlan.js';
import {PRIMARY_LOCAL_BASELINE_STORES} from './js/modules/services/PrimaryLocalBaseline.js';
import {createPrimaryDeviceAdmission} from './js/modules/services/PrimaryDeviceAdmission.js';
import {captureMigratedDurablePrimaryGenerationBindingForLab,captureVersionedDurablePrimaryGenerationBinding,captureDurablePrimaryGenerationBinding,isDurablePrimaryGenerationBindingCurrent} from './js/modules/services/PrimaryDurableGenerationBinding.js';
import {createPrimaryGenerationIntentOutbox} from './js/modules/services/PrimaryGenerationIntentOutbox.js';
import {compareMigratedPrimaryIntentWithFreshServerForLab,compareVersionedPrimaryIntentWithFreshServer} from './js/modules/services/PrimaryIntentGenerationComparison.js';
import {IndexedDBService} from './js/modules/services/IndexedDBService.js';
import {auth} from './js/modules/data/firebase.js';
import {MainSyncStore} from './js/modules/services/MainSyncStore.js';
Object.assign(globalThis,{core,owner,marker,startup,captureMigratedCoherentPrimaryPlanForLab,PRIMARY_LOCAL_BASELINE_STORES,createPrimaryDeviceAdmission,captureMigratedDurablePrimaryGenerationBindingForLab,captureVersionedDurablePrimaryGenerationBinding,captureDurablePrimaryGenerationBinding,isDurablePrimaryGenerationBindingCurrent,createPrimaryGenerationIntentOutbox,compareMigratedPrimaryIntentWithFreshServerForLab,compareVersionedPrimaryIntentWithFreshServer,IndexedDBService,auth,MainSyncStore});`,resolveDir:repo},bundle:true,write:false,format:'iife',plugins:[plugin]});
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
   if(req.url==='/fixture-read'&&req.method==='POST'){
    let text='';for await(const chunk of req)text+=chunk;
    const {target,body}=JSON.parse(text);
    if(target===base+':batchGet')assert(body.documents.length===1&&body.documents.every(n=>[account+'/primaryControlV1/control',absolute,index,account+'/primaryMigrationReceiptsV1/op-resume',...singles.map(p=>absolute+'/'+p)].includes(n)||(n.startsWith(index+'/chunks/')&&/^\d{4}$/.test(n.slice((index+'/chunks/').length)))));
    else assert(target===absolute+':runQuery'&&collections.includes(body.structuredQuery.from[0].collectionId)&&body.readTime);
    const r=await fetch('http://'+host+'/v1/'+target,{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},signal:AbortSignal.timeout(15000),body:JSON.stringify(body)});
    res.statusCode=r.status;res.setHeader('Content-Type','application/json');res.end(await r.text());return;
   }
   res.setHeader('Content-Type','text/html');res.end('<!doctype html><script src="/bundle.js"></script>');
  }catch(_){res.statusCode=500;res.end('{"error":"fixture read failed"}');}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const local='http://127.0.0.1:'+server.address().port+'/';let browser;
 try{browser=await puppeteer.launch({executablePath:'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
 for(const fail of [true,false]){
  const ctx=await browser.createBrowserContext(),page=await ctx.newPage();await page.setRequestInterception(true);page.on('request',r=>r.url().startsWith(local)?r.continue():r.abort());await page.goto(local);
  const initial=await page.evaluate(async({projectId,uid,account,absolute,base,day,key,fail})=>{
   const check=(ok,msg)=>{if(!ok)throw Error(msg);},done=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);});
   const req=indexedDB.open('migrated-v4-native',23);req.onupgradeneeded=()=>{
    for(const [name,keyPath] of Object.entries(PRIMARY_LOCAL_BASELINE_STORES)){const s=req.result.createObjectStore(name,{keyPath,autoIncrement:['sync_queue','mainSyncOutbox'].includes(name)});if(name==='attendance')s.createIndex('employeeDate',['employeeId','date'],{unique:true});if(name==='mainSyncOutbox')s.createIndex('kind','kind');}
    req.result.createObjectStore('payrollClosures',{keyPath:'id'});req.result.createObjectStore('pettyCashMovements',{keyPath:'id'});
   };
   const db=await done(req);owner.claimLocalOwnership(uid);localStorage.setItem('asistencia_canonical_'+uid,'p1');
   const identity={ownerUid:owner.getLocalOwnerUid(),revision:owner.getLocalOwnerRevision()},current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
   const get=(s,k)=>done(db.transaction([s],'readonly').objectStore(s).get(k)),write=rows=>new Promise((yes,no)=>{const tx=db.transaction(Object.keys(rows),'readwrite');tx.oncomplete=yes;tx.onabort=()=>no(tx.error);for(const [name,values] of Object.entries(rows))for(const v of values)tx.objectStore(name).put(v);});
   await write({employees:[{id:'e1',number:'005',name:'Fixture',projectId:'p1',updatedAt:100,hireDate:'2026-12-01',createdDate:'2026-12-01T00:00:00Z',loans:[]}],positions:[{id:'p',name:'Puesto',projectId:'p1',updatedAt:100,hourlyRate:12}],leaders:[{id:'l',name:'Leader',number:'01',projectId:'p1',updatedAt:100,createdDate:'2026-12-01T00:00:00Z'}],projects:[{id:'p1',name:'Obra',status:'active'}],attendance:[{key,employeeId:'e1',date:day,projectId:'p1',hoursWorked:5,present:true,overtimeHours:0,updatedAt:100}],settings:[{key:'app',schemaVersion:4,businessName:'Prior'},{key:'independent',value:9}],payrollClosures:[{id:'closure',amount:300}],pettyCashMovements:[{id:'cash',amount:100}]});
   const scope={enabled:true,projectId:'p1',defaultProjectId:'p1'},fakeUser={uid,getIdToken:async()=> 'fictional-only'};
   const fetcher=(url,init)=>{const prefix='https://firestore.googleapis.com/v1/';check(url.startsWith(prefix),'invalid target');const target=url.slice(prefix.length);check(target===absolute+':runQuery'||target===base+':batchGet','invalid path');return fetch('/fixture-read',{method:'POST',signal:init.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({target,body:JSON.parse(init.body)})});};
   const previous=marker.readDatasetReplacement(),guard=()=>current()&&marker.readDatasetReplacement()===previous;
   const plan=await core.captureLocalCloudDownload({db,identity,isCurrent:guard}),sourcePlan=await captureMigratedCoherentPrimaryPlanForLab({projectId,identity,getUser:()=>fakeUser,isIdentityCurrent:current,isReadCurrent:guard,fetcher,readLimits:{pageSize:5}});
   core.preflightMigratedLocalCloudDownloadForLab({plan,sourcePlan,entityScope:scope,isCurrent:guard});
   const proof=await core.createMigratedPrimaryPreparationProofForLab({plan,sourcePlan,localCommitId:'native-migrated-local',previousToken:previous,isCurrent:guard,sourceRoot:account});
   const context={uid,owner:uid,revision:identity.revision,sourceRequired:true,localCommitId:proof.localCommitId,preparationDigest:proof.digest,sourcePreviousReadyToken:proof.previousReadyToken,...proof.versionedContext};let token;
   check(marker.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:previous,downloadContext:context,onPublished:v=>token=v}),'fence failed');
   const add=IDBObjectStore.prototype.add;if(fail)IDBObjectStore.prototype.add=function(v,...args){if(this.name==='attendance')throw Error('synthetic write failure');return add.call(this,v,...args);};
   let res;try{res=await core.commitMigratedLocalCloudDownloadForLab({plan,sourcePlan,entityScope:scope,cloudDownloadToken:token,isCurrent:()=>current()&&marker.readDatasetReplacement()===token});}finally{IDBObjectStore.prototype.add=add;}
   if(fail){check(!res.ok&&!res.committed,'expected rollback');check((await get('attendance',key)).hoursWorked===5,'rollback lost attendance');check(!(await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)),'rollback wrote receipt');}
   else {check(res.ok,'commit '+res.reason);check((await get('attendance',key)).hoursWorked===8,'wrong migrated hours');check((await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).sourceProof.proofVersion===4,'wrong receipt');}
   check((await get('payrollClosures','closure')).amount===300,'closure changed');check((await get('pettyCashMovements','cash')).amount===100,'cash changed');check((await get('settings','independent')).value===9,'independent setting changed');
   db.close();return {identity,token};
  },{projectId,uid,account,absolute,base,day,key,fail});
  if(fail)console.log('PASS real Chromium IDB injected write failure aborts all v4 rows and receipt, prior financial/history/settings unchanged');
  else{
   await page.reload();const interrupted=await page.evaluate(async({initial,account,key})=>{
    const done=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);}),check=(ok,msg)=>{if(!ok)throw Error(msg);},db=await done(indexedDB.open('migrated-v4-native',23)),get=(s,k)=>done(db.transaction([s],'readonly').objectStore(s).get(k));
    const {identity,token}=initial,current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision,opts={db,identity,cloudDownloadToken:token,isCurrent:current,sourceRoot:account};
    check((await core.verifyMigratedLocalCloudCommitForLab(opts)).verified,'explicit v4 receipt verification refused');
    check(!(await core.verifyLocalCloudCommit(opts)).verified,'ordinary read accepted v4');check(!(await core.sealVersionedLocalCloudCommit(opts)).ok,'v3 seal accepted v4');
    check((await startup.inspectPrimaryCommitStartup({readReceipt:()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)})).blocked,'ordinary startup bypassed hold');
    check((await get('attendance',key)).hoursWorked===8,'stored v4 day missing');check(marker.readDatasetReplacement()===token,'fence changed');
    localStorage.removeItem(marker.DATASET_REPLACED_LS_KEY);
    const restored=await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:account,readReceipt:()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
    check(restored.blocked&&restored.fenceRestored&&marker.readDatasetReplacement()===token,'missing migrated prep fence not restored');
    let inProgress;check(marker.announceDatasetReplaced('cloud-download-in-progress',{expectedReplacementToken:token,downloadContext:JSON.parse(token).downloadContext,onPublished:v=>inProgress=v}),'v4 in-progress marker failed');
    const sealed=await core.sealMigratedLocalCloudCommitForLab({...opts,cloudDownloadToken:inProgress});check(sealed.ok,'v4 seal failed '+sealed.reason);
    check(!marker.announceDatasetReplaced('full-replace',{expectedReplacementToken:inProgress}),'ordinary marker erroneously accepted v4');
    const ready=core.publishMigratedReadyMarkerForLab({sealed:sealed.receipt,token:inProgress,isOwnerCurrent:current});check(ready.ok&&!ready.confirmed,'v4 ready proposal failed');
    check(marker.getPrimaryCommitStartupHold()?.reason==='primary-migrated-publication-pending','continuous hold absent');
    check((await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).status==='ready-to-publish','unconfirmed marker treated as committed publication');
    db.close();return {identity,inProgress,ready:ready.token};
   },{initial,account,key});
   console.log('PASS real v4 restart restores exact lost preparing fence and seals; exits page after ready marker but before durable confirmation');
   await page.reload();await page.evaluate(async({interrupted,account,key})=>{
    const done=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);}),check=(ok,msg)=>{if(!ok)throw Error(msg);},
     db=await done(indexedDB.open('migrated-v4-native',23)),get=(s,k)=>done(db.transaction([s],'readonly').objectStore(s).get(k)),
     {identity,inProgress}=interrupted,current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
    const restored=await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:account,readReceipt:()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});
    check(restored.blocked&&restored.fenceRestored&&marker.readDatasetReplacement()===inProgress,'unconfirmed migrated ready marker not held/restored');
    const sealed=await core.sealMigratedLocalCloudCommitForLab({db,identity,cloudDownloadToken:inProgress,isCurrent:current,sourceRoot:account});check(sealed.ok,'v4 reseal '+sealed.reason);
    const ready=core.publishMigratedReadyMarkerForLab({sealed:sealed.receipt,token:inProgress,isOwnerCurrent:current});check(ready.ok&&!ready.confirmed,'ready failed');
    const published=await core.confirmMigratedCloudPublicationForLab({db,sealed:sealed.receipt,token:ready.token,isOwnerCurrent:current});check(published.ok,'durable confirmation '+published.reason);
    check(marker.getPrimaryCommitStartupHold(),'hold released before reviewed startup');check((await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)).status==='published','missing published receipt');
    check((await get('attendance',key)).hoursWorked===8,'wrong migrated hours');db.close();
   },{interrupted,account,key});
   console.log('PASS actual reload before confirmation restores sealed fence, reseals and confirms exact durable v4 receipt without writing remote data');
   await page.reload();await page.evaluate(async({account})=>{
    const done=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);}),db=await done(indexedDB.open('migrated-v4-native',23)),
      get=(s,k)=>done(db.transaction([s],'readonly').objectStore(s).get(k)),readReceipt=()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    if(!(await startup.inspectPrimaryCommitStartup({readReceipt})).blocked)throw Error('ordinary startup accepted v4');
    let reads=0;const review=await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:account,readReceipt:()=>{reads++;return readReceipt();}});
    if(review.blocked||review.state!=='ready'||reads<2||marker.getPrimaryCommitStartupHold())throw Error('dedicated startup review failed');
    db.close();
   },{account});
   console.log('PASS actual fresh browser rechecks published v4 receipt under lock and explicit startup review opens only exact operation; ordinary startup still refused');
   const next=await page.evaluate(async({projectId,uid,account,absolute,base,key})=>{
    const check=(ok,msg)=>{if(!ok)throw Error(msg);},done=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);}),db=await done(indexedDB.open('migrated-v4-native',23)),
      get=(s,k)=>done(db.transaction([s],'readonly').objectStore(s).get(k));
    const identity={ownerUid:owner.getLocalOwnerUid(),revision:owner.getLocalOwnerRevision()},current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
    const previousToken=marker.readDatasetReplacement(),previousReceipt=await get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY),guard=()=>current()&&marker.readDatasetReplacement()===previousToken;
    const fakeUser={uid,getIdToken:async()=> 'fictional-only'},scope={enabled:true,projectId:'p1',defaultProjectId:'p1'};
    const fetcher=(url,init)=>{const prefix='https://firestore.googleapis.com/v1/';check(url.startsWith(prefix),'invalid target');const target=url.slice(prefix.length);check(target===absolute+':runQuery'||target===base+':batchGet','invalid path');return fetch('/fixture-read',{method:'POST',signal:init.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({target,body:JSON.parse(init.body)})});};
    const plan=await core.captureLocalCloudDownload({db,identity,isCurrent:guard}),sourcePlan=await captureMigratedCoherentPrimaryPlanForLab({projectId,identity,getUser:()=>fakeUser,isIdentityCurrent:current,isReadCurrent:guard,fetcher,readLimits:{pageSize:5}});
    core.preflightMigratedLocalCloudDownloadForLab({plan,sourcePlan,entityScope:scope,isCurrent:guard});
    const proof=await core.createMigratedPrimaryPreparationProofForLab({plan,sourcePlan,localCommitId:'native-migrated-second',previousToken,isCurrent:guard,sourceRoot:account}),context={uid,owner:uid,revision:identity.revision,sourceRequired:true,localCommitId:proof.localCommitId,preparationDigest:proof.digest,sourcePreviousReadyToken:proof.previousReadyToken,...proof.versionedContext};
    let token;check(marker.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:previousToken,downloadContext:context,onPublished:v=>token=v}),'second preparation failed');
    db.close();return {identity,token,previousToken,previousReceipt};
   },{projectId,uid,account,absolute,base,key});
   console.log('PASS fresh migrated local context with previous published receipt prepares second operation without changing durable rows; exits page');
   await page.reload();await page.evaluate(async({next,account,key})=>{
    const check=(ok,msg)=>{if(!ok)throw Error(msg);},done=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);}),db=await done(indexedDB.open('migrated-v4-native',23)),
      get=(s,k)=>done(db.transaction([s],'readonly').objectStore(s).get(k)),readReceipt=()=>get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY);
    const {identity,token,previousToken,previousReceipt}=next,current=()=>owner.getLocalOwnerUid()===identity.ownerUid&&owner.getLocalOwnerRevision()===identity.revision;
    check((await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:account,readReceipt})).blocked,'interrupted second preparation released');
    const opts={db,identity,token,isCurrent:current,sourceRoot:account};
    check(!(await core.verifyUncommittedPrimaryPreparation(opts)).verified,'ordinary cancellation accepted v4');
    const proof=await core.verifyUncommittedMigratedPreparationForLab(opts);check(proof.verified,'migrated cancellation proof '+proof.reason);
    check(!(await core.cancelVersionedUncommittedPreparation({proof:proof.proof})).ok,'old cancellation consumed v4 capability');
    const cancelled=await core.cancelMigratedUncommittedPreparationForLab({proof:proof.proof});check(cancelled.ok&&cancelled.token===previousToken&&marker.readDatasetReplacement()===previousToken,'wrong recovered previous ready marker');
    check(JSON.stringify(await readReceipt())===JSON.stringify(previousReceipt),'previous receipt changed');
    check((await get('attendance',key)).hoursWorked===8,'prior rows changed');check((await get('payrollClosures','closure')).amount===300,'prior closure changed');
    const review=await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:account,readReceipt});check(!review.blocked&&review.state==='ready','prior valid receipt not reopened');
    db.close();
   },{next,account,key});
   console.log('PASS actual interrupted second v4 preparation cancels only verified no-op, restores exact published predecessor marker+receipt and explicit startup reviews it; no writes');
   await page.reload();
   const pending=await page.evaluate(async({projectId,uid,account,base,day,key})=>{
    const check=(ok,msg)=>{if(!ok)throw Error(msg);},service=new IndexedDBService('migrated-v4-native');await service.init();const db=service.db;
    const reviewed=await startup.inspectMigratedPrimaryCommitStartupForLab({expectedRoot:account,readReceipt:()=>service.get('settings',core.PRIMARY_CLOUD_COMMIT_RECEIPT_KEY)});check(!reviewed.blocked&&reviewed.state==='ready','original v4 receipt not ready');
    auth.currentUser={uid,getIdToken:async()=> 'fictional-only'};MainSyncStore.bindAuthOwner(()=>auth.currentUser?.uid);check(MainSyncStore.resumeForOwner(uid),'owner outbox not admitted');
    const admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser}),token=admission.capture();check(!!token,'local admission missing');
    const binding=await captureMigratedDurablePrimaryGenerationBindingForLab({admission,token,db,projectId});
    check(binding.ok&&binding.binding.generation==='g-resume'&&isDurablePrimaryGenerationBindingCurrent(binding.binding,admission,token),'v4 binding '+binding.reason);
    check(!(await captureVersionedDurablePrimaryGenerationBinding({admission,token,db,projectId})).ok,'v3 accepted v4');
    check(!(await captureDurablePrimaryGenerationBinding({admission,token,db,projectId})).ok,'legacy accepted v4');
    const q=createPrimaryGenerationIntentOutbox({service,admission}),prior=await service.get('attendance',key),entry={kind:'daily',dateKey:day,records:{[key]:{...prior,hoursWorked:10,updatedAt:200}},scope:{enabled:true,projectId:'p1',defaultProjectId:'p1'},ts:200,status:'pending'};
    const handle=q.capture({token,entry,intentId:'intent-migrated-browser',binding:binding.binding});check(handle.stamp.state==='bound'&&handle.stamp.generation==='g-resume','intent origin lost');
    const appended=await q.append(handle);check(appended.ok,'queue append failed '+appended.reason);const rows=await service.getAll('mainSyncOutbox');check(rows.length===1,'wrong pending count');
    const fetcher=(url,init)=>{const prefix='https://firestore.googleapis.com/v1/';check(url.startsWith(prefix),'invalid remote');const target=url.slice(prefix.length);check(target===base+':batchGet','invalid fresh target');return fetch('/fixture-read',{method:'POST',signal:init.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({target,body:JSON.parse(init.body)})});};
    const options={service,key:rows[0].key,projectId,admission,token,fetcher,getUser:()=>auth.currentUser};
    const comparison=await compareMigratedPrimaryIntentWithFreshServerForLab(options);check(comparison.matches&&comparison.writeAuthorized===false,'origin fresh comparison failed '+comparison.reason);
    check(!(await compareVersionedPrimaryIntentWithFreshServer(options)).matches,'v3 comparison accepted migrated receipt');
    globalThis.pendingV4Fixture={options,original:JSON.stringify(rows[0])};return {generation:handle.stamp.generation,count:rows.length};
   },{projectId,uid,account,base,day,key});
   assert.deepEqual(pending,{generation:'g-resume',count:1});console.log('PASS actual fresh Chromium v4 durable receipt binds local pending intent to original generation; comparison read-only, no send or retirement');
   // Rotate only the fictional emulator account control to represent a later migration.
   const f=Object.fromEntries(Object.entries({active:'g-later',activeKind:'replace',target:'',operation:'op-later',revision:2,kind:'replace',phase:'idle',hash:'d'.repeat(64),count:8,result:'committed'}).map(([k,v])=>[k,typeof v==='number'?{integerValue:String(v)}:{stringValue:v}]));
   const rotated=await fetch('http://'+host+'/v1/'+base+':commit',{method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({writes:[{update:{name:account+'/primaryControlV1/control',fields:f}}]})});assert.equal(rotated.status,200);
   await page.evaluate(async()=>{
    const {options,original}=globalThis.pendingV4Fixture,comparison=await compareMigratedPrimaryIntentWithFreshServerForLab(options);
    if(comparison.matches||comparison.writeAuthorized)throw Error('approved stale origin');
    const rows=await options.service.getAll('mainSyncOutbox');if(rows.length!==1||JSON.stringify(rows[0])!==original)throw Error('original pending changed');
   });
   console.log('PASS later synthetic control generation holds original v4 local pending row unchanged, no relabel/no retirement');


  }await ctx.close();
 }
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
