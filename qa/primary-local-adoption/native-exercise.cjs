const http=require('node:http');
const path=require('node:path');
const fs=require('node:fs');
const root=process.argv[2];
const captured=process.argv[3]?JSON.parse(fs.readFileSync(process.argv[3],'utf8')):null;
const esbuild=require(path.join(root,'node_modules/esbuild'));
const puppeteer=require(path.join(root,'node_modules/puppeteer-core'));
(async()=>{
const bundle=await esbuild.build({stdin:{contents:`
import {capturePrimaryLocalBaseline,PRIMARY_LOCAL_BASELINE_STORES} from './js/modules/services/PrimaryLocalBaseline.js';
import {adoptPreparedPrimaryFixture,adoptCapturedPrimaryFixture,PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY} from './js/modules/services/PrimaryLocalAdoptionFixture.js';
import {projectPrimarySource} from './js/modules/services/PrimarySourceProjection.js';
Object.assign(globalThis,{capturePrimaryLocalBaseline,PRIMARY_LOCAL_BASELINE_STORES,adoptPreparedPrimaryFixture,adoptCapturedPrimaryFixture,PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY,projectPrimarySource});`,resolveDir:root},bundle:true,write:false,format:'iife'});
const server=http.createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].text);}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><script src="/bundle.js"></script>')}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
 browser=await puppeteer.launch({executablePath:'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
 const page=await browser.newPage();
 await page.setRequestInterception(true);
 page.on('request',req=>req.url().startsWith('http://127.0.0.1:'+server.address().port+'/')?req.continue():req.abort());
 await page.goto('http://127.0.0.1:'+server.address().port+'/');
 const result=await page.evaluate(async(captured)=>{
  const eq=(a,b,msg)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error(msg);};
  const reqDone=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  function open(name='primary-local-baseline-fixture-7901'){
   const request=indexedDB.open(name,23);
   request.onupgradeneeded=()=>{
    for(const [name,keyPath] of Object.entries(PRIMARY_LOCAL_BASELINE_STORES)){
     const store=request.result.createObjectStore(name,{keyPath,autoIncrement:['sync_queue','mainSyncOutbox'].includes(name)});
     if(name==='attendance')store.createIndex('employeeDate',['employeeId','date'],{unique:true});
    }
    request.result.createObjectStore('payrollClosures',{keyPath:'id'});
    request.result.createObjectStore('pettyCashMovements',{keyPath:'id'});
   };
   return reqDone(request);
  }
  let db=await open(),active=true;
  let context={ownerUid:'fixture-uid',revision:'fixture-revision'};
  const opts=()=>({db,context,isCurrent:()=>active});
  async function write(rows){
   await new Promise((resolve,reject)=>{const tx=db.transaction(Object.keys(rows),'readwrite');
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
    for(const [name,values] of Object.entries(rows))for(const value of values)tx.objectStore(name).put(value);
   });
  }
  async function get(name,key){const tx=db.transaction(name,'readonly');return reqDone(tx.objectStore(name).get(key));}
  const old={key:'a-2020-01-01',employeeId:'a',date:'2020-01-01',projectId:'old-p',hoursWorked:8};
  await write({employees:[{id:'a',loans:[{id:'l',amount:250}]}],attendance:[old],
   settings:[{key:'app',schemaVersion:4},{key:'attendanceRecoveryProtection',recordKeys:[old.key]}],
   projects:[{id:'old-p'}],projectPayrollConfigs:[{projectId:'old-p',rate:1500}],
   mainSyncOutbox:[{key:91,kind:'daily',payload:{hours:8}},{key:92,kind:'payrollClosure',payload:{payments:[250]}}],
   sync_queue:[{id:17,kind:'legacy'}],payrollClosures:[{id:'closure1',total:250}],pettyCashMovements:[{id:'cash1',amount:90}]});
  let baseline=await capturePrimaryLocalBaseline(opts());
  const makeRecords=()=>({employees:[{id:'a',loans:[{id:'l',amount:250}]}],positions:[],leaders:[],attendance:[{...old,hoursWorked:10}],settings:[{key:'app',schemaVersion:4}]});
  const bad=makeRecords();bad.attendance.push({...bad.attendance[0],key:'duplicate'});
  let rolled=false;try{await adoptPreparedPrimaryFixture({...opts(),baseline,records:bad,operationId:'fixture-bad'});}catch(_){rolled=true;}
  if(!rolled)throw Error('unique constraint did not rollback');
  eq(await capturePrimaryLocalBaseline(opts()),baseline,'rollback mismatch');
  const racing=write({mainSyncOutbox:[{key:93,kind:'daily',payload:{hours:9}}]});
  await racing;
  let rejected=false;try{await adoptPreparedPrimaryFixture({...opts(),baseline,records:makeRecords(),operationId:'fixture-stale'});}catch(_){rejected=true;}
  if(!rejected)throw Error('queue changes not detected');
  baseline=await capturePrimaryLocalBaseline(opts());
  await adoptPreparedPrimaryFixture({...opts(),baseline,records:makeRecords(),operationId:'fixture-good'});
  db.close();db=await open(); // native durable reload, not memory cache
  const next=await capturePrimaryLocalBaseline(opts());
  eq(next.stores.mainSyncOutbox,baseline.stores.mainSyncOutbox,'main queue changed');
  eq(next.stores.sync_queue,baseline.stores.sync_queue,'legacy queue changed');
  eq(next.stores.attendance[0].value.hoursWorked,10,'new hours missing');
  eq(await get('payrollClosures','closure1'),{id:'closure1',total:250},'closure changed');
  eq(await get('pettyCashMovements','cash1'),{id:'cash1',amount:90},'cash changed');
  eq(next.stores.projectPayrollConfigs,baseline.stores.projectPayrollConfigs,'local config changed');
  const receipt=await get('settings',PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY);
  eq(receipt.originalQueueKeys,{mainSyncOutbox:[91,92,93],sync_queue:[17]},'receipt queue keys');
  db.close();
  if(captured){
   context={ownerUid:'projection-fixture',revision:'fixture-revision-2'};
   const name='primary-local-baseline-fixture-7902';
   db=await open(name);
   const projected=projectPrimarySource(captured,{root:captured.root});
   const oldEmp={...projected.records.employees.find(e=>e.id==='e1'),name:'Before adoption'};
   const oldDay={...projected.records.attendance[0],hoursWorked:8};
   await write({employees:[oldEmp],attendance:[oldDay],settings:[{key:'app',schemaVersion:4}],
    projects:projected.catalog.projects,projectPayrollConfigs:projected.catalog.payrollConfigs,
    mainSyncOutbox:[{key:91,kind:'daily',payload:{hours:8}},{key:92,kind:'payrollClosure',payload:{payments:[250]}}],
    sync_queue:[{id:17,kind:'legacy'}],payrollClosures:[{id:'closure1',total:250}],pettyCashMovements:[{id:'cash1',amount:90}]});
   let before=await capturePrimaryLocalBaseline(opts());
   await write({mainSyncOutbox:[{key:93,kind:'daily',payload:{hours:9}}]});
   let denied=false;try{await adoptCapturedPrimaryFixture({...opts(),projectId:'demo-sa-primary-generation',baseline:before,source:captured,operationId:'fixture-stale-capture'});}catch(e){denied=e.code==='fixture-baseline-changed';}
   if(!denied)throw Error('captured plan ignored later queue change');
   before=await capturePrimaryLocalBaseline(opts());
   await adoptCapturedPrimaryFixture({...opts(),projectId:'demo-sa-primary-generation',baseline:before,source:captured,operationId:'fixture-good-capture'});
   db.close();db=await open(name);
   const after=await capturePrimaryLocalBaseline(opts());
   eq(after.stores.employees.find(x=>x.key==='e1').value.name,'Original','historical employee not adopted');
   eq(after.stores.attendance[0].value.hoursWorked,5.5,'historical hours not adopted');
   eq(after.stores.mainSyncOutbox,before.stores.mainSyncOutbox,'original queue changed');
   eq(after.stores.sync_queue,before.stores.sync_queue,'legacy queue changed');
   eq(after.stores.projectPayrollConfigs,before.stores.projectPayrollConfigs,'project configuration changed');
   eq(await get('payrollClosures','closure1'),{id:'closure1',total:250},'closure changed');
   eq(await get('pettyCashMovements','cash1'),{id:'cash1',amount:90},'cash changed');
   const stored=await get('settings',PRIMARY_LOCAL_ADOPTION_RECEIPT_KEY);
   const sha=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
   eq(stored.sourceBinding.sourceDigest,await sha(captured.encoded),'source binding differs');
   eq(stored.sourceBinding.planDigest,await sha(JSON.stringify(projected.records)),'plan binding differs');
   db.close();
  }
  return 'PASS: native Chromium rollback, stale baseline rejection, commit/reopen, untouched original queues, project configuration, independent cash and closure.'+(captured?' CAPTURED SOURCE → exact projection → durable receipt/reopen verified.':'');
 },captured);
 console.log(result);
}finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1});
