/** Synthetic loopback-only Chromium two-tab historical-recovery regression. */
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),fs=require('node:fs');
const repo=process.argv[2]||path.resolve(__dirname,'../..');assert(repo&&fs.existsSync(path.join(repo,'js/modules/features/projects/ProjectHistoricalClosureRecovery.js')));
const esbuild=require(path.join(repo,'node_modules/esbuild')),puppeteer=require(path.join(repo,'node_modules/puppeteer-core'));
const sdkNames=fs.readFileSync(path.join(repo,'js/modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean);
const sdkStub=sdkNames.map(n=>n==='auth'?'export const auth={currentUser:null};':n==='onAuthStateChanged'?'export const onAuthStateChanged=()=>()=>{};':'export const '+n+'=()=>{};').join('\n');
const plugin={name:'synthetic-firebase',setup(b){b.onResolve({filter:/data\/firebase\.js$/},()=>({path:'fixture-firebase',namespace:'fixture-firebase'}));b.onLoad({filter:/.*/,namespace:'fixture-firebase'},()=>({contents:sdkStub,loader:'js'}));}};
(async()=>{
 const bundle=await esbuild.build({stdin:{contents:`
 import {IndexedDBService} from './js/modules/services/IndexedDBService.js';
 import {saveHistoricalClosureRecovery} from './js/modules/features/projects/ProjectHistoricalClosureRecovery.js';
 import {buildPayrollClosure,buildPayrollClosureSnapshot} from './js/modules/features/payroll/PayrollClosure.js';
 import * as marker from './js/modules/services/CrossTabDatasetGuard.js';
 import * as owner from './js/modules/services/LocalDataOwner.js';
 Object.assign(globalThis,{IndexedDBService,saveHistoricalClosureRecovery,buildPayrollClosure,buildPayrollClosureSnapshot,marker,owner});
 `,resolveDir:repo},bundle:true,write:false,format:'iife',plugins:[plugin]});
 const server=http.createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle.outputFiles[0].text);}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><script src="/bundle.js"></script>');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const local='http://127.0.0.1:'+server.address().port+'/';let browser;
 try{
  browser=await puppeteer.launch({executablePath:'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']});
  async function tab(){const p=await browser.newPage();await p.setRequestInterception(true);p.on('request',r=>r.url().startsWith(local)?r.continue():r.abort());await p.goto(local);return p;}
  const a=await tab();
  const seeded=await a.evaluate(async()=>{
   owner.claimLocalOwnership('fictional-owner');
   const fixture={projectId:'deleted-project',periodStart:'2026-10-01',periodEnd:'2026-10-15',closedAt:400,rows:[{_employeeId:'deleted-employee',_number:'34',_employeeName:'Ficticio',_employeePosition:'Albañil',_brutoOriginal:1000,_loans:100,_deductions:50,monto:850}]};
   globalThis.source=buildPayrollClosure({...fixture,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(fixture))});
   globalThis.service=new IndexedDBService('fictional-historical-gate');
   await service.init();await service.update('projects',{id:'target',name:'Obra ficticia',status:'active',createdAt:1});await service.update('payrollClosures',source);
   const original=service.db.transaction.bind(service.db);
   service.db.transaction=(stores,mode,...rest)=>{const tx=original(stores,mode,...rest);if(mode==='readwrite'&&Array.isArray(stores)&&stores.includes('mainSyncOutbox')&&stores.includes('payrollClosures'))globalThis.recoveryTransactionOpened=true;return tx;};
   globalThis.recovery=saveHistoricalClosureRecovery({sourceId:source.id,targetProjectId:'target',idb:service,getUid:()=> 'fictional-owner',now:()=>1000,
     verifyCloudSource:args=>new Promise(r=>{globalThis.releaseRemoteVerification=()=>r({verifiedForUid:args.uid,sourceProjectId:args.sourceProjectId});globalThis.verificationReached=true;})})
      .then(result=>({status:'created',created:result.created}),error=>({status:'held',code:error.code||null,message:error.message}));
   return source;
  });
  await a.waitForFunction(()=>globalThis.verificationReached===true,{timeout:10000});
  const b=await tab();
  await b.evaluate(async()=>{
   globalThis.blockService=new IndexedDBService('fictional-historical-gate');await blockService.init();
   globalThis.keepBlocker=true;const started=performance.now();
   const tx=blockService.db.transaction(['mainSyncOutbox'],'readwrite');
   globalThis.blockerDone=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('blocker aborted'));});
   const store=tx.objectStore('mainSyncOutbox');
   const loop=()=>{const request=store.get(-1);request.onsuccess=()=>{globalThis.blockerReady=true;if(keepBlocker&&performance.now()-started<12000)loop();};};
   loop();
  });
  await b.waitForFunction(()=>globalThis.blockerReady===true,{timeout:10000});
  await a.evaluate(()=>releaseRemoteVerification());
  await a.waitForFunction(()=>globalThis.recoveryTransactionOpened===true,{timeout:10000});
  const fenced=await b.evaluate(()=>marker.announceDatasetReplaced('cloud-download-preparing',{expectedReplacementToken:marker.readDatasetReplacement(),
   downloadContext:{uid:'fictional-owner',owner:'fictional-owner',revision:owner.getLocalOwnerRevision(),localCommitId:'fictional-tab-replacement'}}));
  assert.equal(fenced,true,'tab B must publish actual synthetic preparing marker before queued tx resumes');
  await b.evaluate(async()=>{keepBlocker=false;await blockerDone;blockService.db.close();});
  const result=await a.evaluate(async()=>{const outcome=await recovery;const closures=await service.getAll('payrollClosures'),outbox=await service.getAll('mainSyncOutbox'),employees=await service.getAll('employees');service.db.close();return {outcome,closures,outbox,employees};});
  assert.deepEqual(result.closures.find(c=>c.id===seeded.id),seeded);
  assert.equal(result.employees.length,0);
  console.log('Synthetic experiment result: '+JSON.stringify({outcome:result.outcome.status,closureCount:result.closures.length,queuedCount:result.outbox.length}));
  assert.equal(result.outcome.status,'held','late recovery must not create a historical copy after another tab fences replacement');
  assert.deepEqual(result.closures,[seeded]);assert.deepEqual(result.outbox,[]);
  console.log('PASS real Chromium, two tabs, native IDB queued transaction, actual preparation fence; original preserved, no late historical copy or pending row.');
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
