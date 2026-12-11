#!/usr/bin/env node
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const ROOT=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/'){res.setHeader('content-type','text/html');return res.end('<!doctype html><title>Local outbox fixture</title>');}
 const f=path.resolve(ROOT,'.'+u.pathname);
 if(!f.startsWith(path.join(ROOT,'js')+path.sep)||!f.endsWith('.js'))return res.writeHead(404).end();
 fs.readFile(f,(e,b)=>{if(e)return res.writeHead(404).end();res.setHeader('content-type','text/javascript');res.end(b);});
});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 const {default:puppeteer}=await import('puppeteer-core');
 browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
 const origin='http://127.0.0.1:'+server.address().port,context=await browser.createBrowserContext(),errors=[],external=[];
 const pages=await Promise.all([context.newPage(),context.newPage()]);
 for(const page of pages){
  page.on('pageerror',e=>errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request',r=>{if(r.url().startsWith(origin+'/'))r.continue();else{external.push(r.url());r.abort();}});
  await page.goto(origin);
  await page.evaluate(async()=>{
   const {IndexedDBService}=await import('/js/modules/services/IndexedDBService.js');
   window.fixture=new IndexedDBService('attendance-app-db');
   await window.fixture.init();
  });
 }
 const [a,b]=pages;
 const key=await a.evaluate(async()=>{
  const db=window.fixture;
  const key=await db.enqueueEntityOutbox({kind:'entities',ownerUid:'fixture-A',status:'pending',schemaVersion:3,employees:[{id:'e1',updatedAt:1}],positions:[],leaders:[]});
  await db.acquireLease('fixture-lock','old',1,Date.now()-1000);
  return key;
 });
 assert.equal(await b.evaluate(()=>window.fixture.acquireLease('fixture-lock','new',120000)),true);
 assert.equal(await a.evaluate(key=>window.fixture.commitEntityOutbox(key,null,'fixture-A','pending',{name:'fixture-lock',ownerId:'old'}),key),false);
 assert.equal(await b.evaluate(key=>window.fixture.commitEntityOutbox(key,null,'fixture-A','pending',{name:'fixture-lock',ownerId:'new'}),key),true);
 assert.equal(await a.evaluate(()=>window.fixture.count('mainSyncOutbox')),0);
 const count=Number(process.env.OUTBOX_SNAPSHOTS_PER_TAB||40);
 assert(Number.isSafeInteger(count)&&count>0&&count<=500);
 const times=await Promise.all(pages.map((page,p)=>page.evaluate(async({p,count})=>{
  const db=window.fixture,results=[];
  for(let i=0;i<count;i++){
   const employees=Array.from({length:100},(_,j)=>({id:'e'+j,name:'synthetic '+j,updatedAt:1000+i,loans:[{id:'loan-'+j,amount:10}],positionId:'p'+p}));
   const start=performance.now();
   await db.enqueueEntityOutbox({kind:'entities',ownerUid:'fixture-A',status:'pending',schemaVersion:3,employees,positions:[],leaders:[],ts:Date.now()});
   results.push(performance.now()-start);
  }
  return results;
 },{p,count})));
 const stats=await a.evaluate(async()=>{
  const rows=await window.fixture.getAll('mainSyncOutbox');
  return {rows:rows.length,jsonBytes:new TextEncoder().encode(JSON.stringify(rows)).byteLength,entities:rows.reduce((n,r)=>n+r.employees.length,0)};
 });
 assert.equal(stats.rows,2*count);assert.equal(stats.entities,200*count);
 const health=await a.evaluate(async()=>{
  const {measureDeviceStorage}=await import('/js/modules/services/DeviceDiagnostics.js');
  const start=performance.now();
  const report=await measureDeviceStorage({includeOutbox:true,navigator:{storage:{estimate:async()=>({usage:100,quota:1000})}}});
  return {...report.outbox,elapsed:performance.now()-start};
 });
 assert.equal(health.available,true);assert.equal(health.entries,stats.rows);
 assert.equal(health.estimatedBytes+stats.rows+1,stats.jsonBytes);
 assert.equal(health.pressure,stats.rows>=1000||health.estimatedBytes>=10*1024*1024?'warning':'normal');

 const sorted=times.flat().sort((a,b)=>a-b);
 const percentile=p=>sorted[Math.ceil(sorted.length*p)-1];
 const identical=await a.evaluate(async()=>{
  const db=window.fixture;await db.clear('mainSyncOutbox');
  const row={kind:'entities',ownerUid:'fixture-A',status:'pending',schemaVersion:3,employees:[{id:'e1',updatedAt:1}],positions:[],leaders:[]};
  for(let i=0;i<40;i++)await db.enqueueEntityOutbox({...row,ts:i});
  return db.count('mainSyncOutbox');
 });
 assert.equal(identical,1);
 const mark=await a.evaluate(async()=>{
  const {createEntityUploadTracker}=await import('/js/modules/services/EntityUploadTracker.js');
  const tracker=createEntityUploadTracker('fixture-durable-fingerprint',{getOwner:()=> 'fixture-A'});
  const items=Array.from({length:100},(_,i)=>({id:'e'+i,updatedAt:1000,name:'synthetic-private-name-'+i,loans:[{id:'l'+i,amount:10}]}));
  const start=performance.now();await tracker.markUploadedVerified(items);
  const elapsed=performance.now()-start,raw=localStorage.getItem('fixture-durable-fingerprint');
  return {elapsed,bytes:new TextEncoder().encode(raw).byteLength,containsPayload:raw.includes('synthetic-private-name'),version:JSON.parse(raw).version};
 });
 await a.reload();
 const reload=await a.evaluate(async()=>{
  const {createEntityUploadTracker}=await import('/js/modules/services/EntityUploadTracker.js');
  let owner='fixture-A';
  const tracker=createEntityUploadTracker('fixture-durable-fingerprint',{getOwner:()=>owner});
  const items=Array.from({length:100},(_,i)=>({id:'e'+i,updatedAt:1000,name:'synthetic-private-name-'+i,loans:[{id:'l'+i,amount:10}]}));
  const start=performance.now(),unchanged=(await tracker.filterChangedVerified(items)).length,elapsed=performance.now()-start;
  items[0].name='edited-with-same-timestamp';
  const changed=(await tracker.filterChangedVerified(items)).map(i=>i.id);
  owner='fixture-B';const other=(await tracker.filterChangedVerified(items)).length;
  return {unchanged,changed,other,elapsed};
 });
 assert.equal(mark.version,3);assert.equal(mark.containsPayload,false);assert.equal(reload.unchanged,0);assert.deepEqual(reload.changed,['e0']);assert.equal(reload.other,100);
 for(const [index,page] of pages.entries()){
  await page.evaluate(async(index)=>{
   const {createEntityUploadTracker}=await import('/js/modules/services/EntityUploadTracker.js');
   window.peerTracker=createEntityUploadTracker('fixture-peer-fingerprint',{getOwner:()=> 'fixture-A'});
   window.peerItem={id:'peer'+index,updatedAt:1000,name:'synthetic'};
   window.peerTracker.filterChanged([window.peerItem]);
  },index);
 }
 await Promise.all(pages.map(page=>page.evaluate(()=>window.peerTracker.markUploadedVerified([window.peerItem]))));
 const peerRemaining=await a.evaluate(async()=>{
  const {createEntityUploadTracker}=await import('/js/modules/services/EntityUploadTracker.js');
  const tracker=createEntityUploadTracker('fixture-peer-fingerprint',{getOwner:()=> 'fixture-A'});
  return (await tracker.filterChangedVerified([0,1].map(i=>({id:'peer'+i,updatedAt:1000,name:'synthetic'})))).length;
 });
 assert.equal(peerRemaining,0);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log(JSON.stringify({browser:await browser.version(),realTabs:2,leaseTakeover:'PASS',distinctSnapshots:stats,health,enqueueMs:{median:percentile(.5),p95:percentile(.95),max:sorted.at(-1)},identical40Rows:identical,fingerprint:{mark,reload,peerRemaining},externalRequests:external.length,pageErrors:errors.length},null,2));
 await context.close();
}finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
