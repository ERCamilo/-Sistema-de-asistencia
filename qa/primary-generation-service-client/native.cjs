/** Actual Chromium IndexedDB diagnostic adapter + local Auth/Functions/Firestore only. */
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),fs=require('node:fs'),{pathToFileURL}=require('node:url');
const project='demo-sa-status-service';assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:9192');assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9191');
const repo=path.resolve(__dirname,'../..'),esbuild=require(path.join(repo,'node_modules/esbuild')),puppeteer=require(path.join(repo,'node_modules/puppeteer-core'));
const sdkNames=fs.readFileSync(path.join(repo,'js/modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean);
const sdkStub=sdkNames.map(n=>n==='auth'?'export const auth={currentUser:null};':n==='onAuthStateChanged'?'export const onAuthStateChanged=()=>()=>{};':'export const '+n+'=()=>{};').join('\n');
const plugin={name:'synthetic-firebase',setup(b){b.onResolve({filter:/data\/firebase\.js$/},()=>({path:'fixture-firebase',namespace:'fixture-firebase'}));b.onLoad({filter:/.*/,namespace:'fixture-firebase'},()=>({contents:sdkStub,loader:'js'}));}};
const base='projects/'+project+'/databases/(default)/documents',fire='http://127.0.0.1:9192/v1/'+base,func='http://127.0.0.1:9190/'+project+'/us-central1/';
const wire=x=>x===null?{nullValue:null}:typeof x==='number'?{integerValue:String(x)}:typeof x==='string'?{stringValue:x}:typeof x==='boolean'?{booleanValue:x}:Array.isArray(x)?{arrayValue:{values:x.map(wire)}}:{mapValue:{fields:fields(x)}};
const fields=x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wire(v)]));
const post=async(url,data,headers={})=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data),signal:AbortSignal.timeout(15000),redirect:'error'});assert.equal(r.status,200);return await r.json();};
const dbpost=(suffix,data)=>post(fire+suffix,data,{Authorization:'Bearer owner'}),put=(name,data)=>({update:{name,fields:fields(data)}});
(async()=>{
 const {preparePrimaryAttendanceIntent}=await import(pathToFileURL(path.join(repo,'js/modules/services/PrimaryCanonicalAttendanceIntent.js')).href);
 const login=await post('http://127.0.0.1:9191/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fixture-demo-key',{returnSecureToken:true});
 const uid=login.localId,token=login.idToken;assert(uid&&token);
 const root=base+'/users/'+uid,g='g-client-fixture',op='op-client-fixture',site='site-fixture',date='2027-01-02',employee='employee-fixture',gRoot=root+'/primaryGenerationsV1/'+g,control=root+'/primaryControlV1/control';
 await dbpost(':commit',{writes:[put(root+'/statusAccountFixtureV1/access',{ownerUid:uid,active:true,role:'owner',app:'SA',revision:'rev-fixture'}),
  put(root+'/statusWorksitesFixtureV1/'+site,{ownerUid:uid,projectId:site,active:true,revision:'rev-fixture'}),
  put(control,{active:g,activeKind:'replace',phase:'idle',kind:'replace',result:'committed',target:'',operation:op,revision:1,hash:'b'.repeat(64),count:2}),
  put(gRoot,{generation:g,revision:1,operation:op}),put(gRoot+'/projectRegistryV1/default',{canonicalProjectId:site}),put(gRoot+'/projectsV1/'+site,{id:site,status:'active'}),
  put(gRoot+'/employees/'+employee,{id:employee,projectId:site,positions:[]})]});
 const [anchor]=await dbpost(':batchGet',{documents:[control]}),[reservation]=await dbpost(':batchGet',{documents:[gRoot],readTime:anchor.readTime});
 const row=(key,id,h)=>({key,kind:'primaryGenerationIntentV1',ownerUid:uid,status:'pending',ts:123,originalKind:'daily',
  primaryIntent:{protocol:1,state:'bound',intentId:id,ownerUid:uid,ownerRevision:'older-owner-fixture',datasetRevision:'older-dataset-fixture',generation:g,activeKind:'replace',receiptDigest:'a'.repeat(64),controlHash:'b'.repeat(64),controlRevision:1,controlCount:2},
  originalEntry:{kind:'daily',dateKey:date,scope:{enabled:true,projectId:site,defaultProjectId:site},ts:123,status:'pending',records:{[employee+'-'+date]:{employeeId:employee,date,projectId:site,present:true,hoursWorked:h,overtimeHours:0,updatedAt:100}}}});
 const accepted=row(1,'intent-client-accepted',8),unknown=row(2,'intent-client-unknown',9),a=await preparePrimaryAttendanceIntent({row:accepted,expectedOwnerUid:uid}),b=await preparePrimaryAttendanceIntent({row:unknown,expectedOwnerUid:uid});assert(a.ok&&b.ok);
 const admission=fields({protocol:'fixture-intent-admission-v1',ownerUid:uid,intentId:'intent-client-accepted',payloadDigest:a.digest,projectId:site,date,targetedCount:1,generation:g,revision:1,operation:op,controlHash:'b'.repeat(64),controlCount:2});
 admission.reservationVersion={timestampValue:reservation.found.createTime};admission.originalReadTime={timestampValue:anchor.readTime};
 await dbpost(':commit',{writes:[{update:{name:root+'/statusIntentAdmissionFixtureV1/intent-client-accepted',fields:admission},currentDocument:{exists:false}}]});
 const created=await post(func+'saveAttendanceFixture',{data:{row:accepted,payloadDigest:a.digest}},{Authorization:'Bearer '+token});assert.equal(created.result.status,'committed');
 const expected={items:[{intentId:'intent-client-accepted',payloadDigest:a.digest},{intentId:'intent-client-unknown',payloadDigest:b.digest}]};
 const bundle=await esbuild.build({stdin:{contents:`
import {inspectPrimaryReceiptStatusesForLab} from './js/modules/services/PrimaryReceiptStatusClient.js';
import {IndexedDBService} from './js/modules/services/IndexedDBService.js';
import {createPrimaryDeviceAdmission} from './js/modules/services/PrimaryDeviceAdmission.js';
import {claimLocalOwnership} from './js/modules/services/LocalDataOwner.js';
import {MainSyncStore} from './js/modules/services/MainSyncStore.js';
import {auth} from './js/modules/data/firebase.js';
Object.assign(globalThis,{inspectPrimaryReceiptStatusesForLab,IndexedDBService,createPrimaryDeviceAdmission,claimLocalOwnership,MainSyncStore,auth});
`,resolveDir:repo},bundle:true,write:false,format:'iife',plugins:[plugin]});
 let calls=0;
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
   if(req.url==='/receipt-status'&&req.method==='POST'){
    let body='';for await(const chunk of req){body+=chunk;assert(body.length<=8192);}
    const value=JSON.parse(body);assert.deepEqual(value,expected);calls++;
    const result=await post(func+'receiptStatus',{data:value},{Authorization:'Bearer '+token});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result.result));return;
   }
   res.setHeader('Content-Type','text/html');res.end('<!doctype html><script src="/bundle.js"></script>');
  }catch(_){res.statusCode=500;res.end('{}');}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const local='http://127.0.0.1:'+server.address().port+'/';let browser;
 try{
  browser=await puppeteer.launch({executablePath:'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
  const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.url().startsWith(local)?r.continue():r.abort());await page.goto(local);
  const result=await page.evaluate(async({uid,accepted,unknown})=>{
   const service=new IndexedDBService('receipt-status-native-fixture');await service.init();
   claimLocalOwnership(uid);auth.currentUser={uid};MainSyncStore.bindAuthOwner(()=>auth.currentUser?.uid);if(!MainSyncStore.resumeForOwner(uid))throw Error('local owner admission');
   const admission=createPrimaryDeviceAdmission({readUser:()=>auth.currentUser}),token=admission.capture();if(!token)throw Error('local token');
   const put=rows=>new Promise((resolve,reject)=>{const tx=service.db.transaction(['mainSyncOutbox'],'readwrite');for(const row of rows)tx.objectStore('mainSyncOutbox').put(row);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
   await put([accepted,unknown]);const before=JSON.stringify(await service.getAll('mainSyncOutbox'));
   const lookup=async(body,{signal})=>{const r=await fetch('/receipt-status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});if(!r.ok)throw Error('status transport');return r.json();};
   const options={service,admission,token,getUser:()=>auth.currentUser,keys:[1,2],invokeStatus:lookup};
   const first=await inspectPrimaryReceiptStatusesForLab(options);if(JSON.stringify(await service.getAll('mainSyncOutbox'))!==before)throw Error('queue changed');
   const changed=await inspectPrimaryReceiptStatusesForLab({...options,invokeStatus:async(body,ctx)=>{const r=await lookup(body,ctx);const copy=structuredClone(accepted);copy.originalEntry.records[Object.keys(copy.originalEntry.records)[0]].hoursWorked=99;await put([copy]);return r;}});
   await put([accepted]);
   const changedAuth=await inspectPrimaryReceiptStatusesForLab({...options,invokeStatus:async(body,ctx)=>{const r=await lookup(body,ctx);auth.currentUser={uid};return r;}});
   if(JSON.stringify(await service.getAll('mainSyncOutbox'))!==before)throw Error('queue changed');
   service.db.close();return {first,changed,changedAuth};
  },{uid,accepted,unknown});
  assert.deepEqual(result.first.items,[{key:1,intentId:'intent-client-accepted',status:'same-generation-observation'},{key:2,intentId:'intent-client-unknown',status:'unknown-needs-review'}]);assert.equal(result.first.retirementAuthorized,false);
  assert.equal(result.changed.status,'held');assert.equal(result.changedAuth.status,'held');assert.equal(calls,3);
  await page.reload();const restored=await page.evaluate(async()=>{const service=new IndexedDBService('receipt-status-native-fixture');await service.init();const records=await service.getAll('mainSyncOutbox');service.db.close();return records;});
  assert.deepEqual(restored,[accepted,unknown]);
  console.log('PASS actual Chromium protected IndexedDB rows sent only compact IDs/digests to actual local authenticated callable, receipt/unknown diagnosed, changed row/session held, both original rows preserved after reload.');
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
