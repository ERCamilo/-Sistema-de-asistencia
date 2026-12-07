#!/usr/bin/env node
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const ROOT=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/'){res.setHeader('content-type','text/html');return res.end('<!doctype html><title>Local capacity test</title>');}
 const f=path.resolve(ROOT,'.'+u.pathname);
 if(!f.startsWith(path.join(ROOT,'js/modules/services/diagnostics')+path.sep)||!f.endsWith('.js'))return res.writeHead(404).end();
 fs.readFile(f,(e,b)=>{if(e)return res.writeHead(404).end();res.setHeader('content-type','text/javascript');res.end(b);});
});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 const {default:puppeteer}=await import('puppeteer-core');
 browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
 const origin='http://127.0.0.1:'+server.address().port,context=await browser.createBrowserContext(),errors=[],external=[];
 const pages=await Promise.all(Array.from({length:4},()=>context.newPage()));
 for(const page of pages){
  page.on('pageerror',e=>errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request',r=>{if(r.url().startsWith(origin+'/'))r.continue();else{external.push(r.url());r.abort();}});
  await page.goto(origin);
 }
 const seed=await Promise.all(pages.map((page,p)=>page.evaluate(async(p)=>{
  const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
  const base=Date.UTC(2026,11,7,12);
  const modules=['employees','positions','leaders','attendance','pettyCash','cashPeriods','projects','payrollClosures','snapshots','settings'];
  const reasons=['direct','transaction','batch','initial','change','delivery'];
  let t=base;
  const start=performance.now();
  for(let n=0;n<20;n++){
   const uid=n<15?'fixture-A':'fixture-B';
   t=base+p*20+n;
   const tr=createFirestoreTracker({now:()=>t,schedule:()=>{},session:'seed-'+p+'-'+n,channelFactory:()=>null});
   tr.setAuthenticatedAccount(uid);
   const token=tr.captureAccountContext(uid);
   for(const module of modules)for(const reason of reasons)for(const outcome of ['server','cache','attempt']){
    tr.record({module,operation:'getDocs',outcome,reason,documents:outcome==='server'?1:0},token);
   }
   await tr.flush();
  }
  return performance.now()-start;
 },p)));
 const stats=await pages[0].evaluate(async()=>{
  const db=await new Promise((ok,fail)=>{const q=indexedDB.open('sa-firebase360-account-observations-v1');q.onsuccess=()=>ok(q.result);q.onerror=()=>fail(q.error);});
  const rows=await new Promise((ok,fail)=>{const q=db.transaction('observations').objectStore('observations').getAll();q.onsuccess=()=>ok(q.result);q.onerror=()=>fail(q.error);});db.close();
  return {rows:rows.length,bytes:new TextEncoder().encode(JSON.stringify(rows)).byteLength,rawUID:/fixture-A|fixture-B/.test(JSON.stringify(rows))};
 });
 assert.equal(stats.rows,80);assert.equal(stats.rawUID,false);
 const run=async(throttle)=>{
  for(const page of pages){await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await page.emulateCPUThrottling(throttle);}
  return Promise.all(pages.map((page,p)=>page.evaluate(async(p)=>{
   const {createFirestoreTracker}=await import('/js/modules/services/diagnostics/FirestoreTracking.js');
   const t=Date.UTC(2026,11,7,12)+100;
   const tr=createFirestoreTracker({now:()=>t,schedule:()=>{},session:'read-'+p+'-'+Math.random(),channelFactory:()=>null});
   const uid=p===3?'fixture-B':'fixture-A';tr.setAuthenticatedAccount(uid);
   const results=[];
   for(let i=0;i<5;i++){const start=performance.now(),r=await tr.accountReport();results.push({ms:performance.now()-start,documents:r.windows.minute.current.serverDocuments,atCapacity:r.retention?.atCapacity,status:r.storageStatus});}
   return results;
  },p)));
 };
 const desktop=await run(1),throttled=await run(4);
 for(const rounds of [desktop,throttled])for(let p=0;p<4;p++)for(const r of rounds[p]){
  assert.equal(r.documents,p===3?1200:3600);assert.equal(r.atCapacity,true);assert.equal(r.status,'saved');
 }
 const percentiles=rounds=>{const a=rounds.flat().map(r=>r.ms).sort((a,b)=>a-b);return {medianMs:a[Math.floor(a.length/2)],p95Ms:a[Math.ceil(a.length*.95)-1],maxMs:a.at(-1)};};
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log(JSON.stringify({browser:await browser.version(),seedMs:seed,rows:stats.rows,rowJsonBytes:stats.bytes,realTabs:4,combinationsPerRow:180,reportSamplesPerMode:20,desktop:percentiles(desktop),cpu4x:percentiles(throttled),externalRequests:external.length,pageErrors:errors.length},null,2));
 await context.close();
}finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
