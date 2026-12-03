#!/usr/bin/env node
// Synthetic local tracker and real chart modules. All external requests blocked.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const ROOT=path.resolve(__dirname,'..');
const fixture=`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/firebase-diagnostics-lab.css"><title>Diagnóstico</title></head><body><button id="open">Abrir diagnóstico</button><script type="module">
import {createFirestoreTracker} from '/js/modules/services/diagnostics/FirestoreTracking.js';
import {openFirebaseDiagnostics} from '/js/modules/features/diagnostics/FirebaseDiagnosticsPanel.js';
let time=Date.UTC(2026,11,1,16);
const tracker=createFirestoreTracker({now:()=>time,schedule:()=>{},session:'fixture'});
tracker.record({module:'employees',operation:'getDocs',outcome:'server',documents:86});
tracker.record({module:'cashPeriods',operation:'setDoc',outcome:'ok',documents:4,count:4});
await tracker.flush();time+=86400000;
tracker.record({module:'employees',operation:'getDocs',outcome:'server',documents:125});
tracker.record({module:'attendance',operation:'getDocs',outcome:'cache',documents:121});
tracker.record({module:'pettyCash',operation:'getDocs',outcome:'pending',documents:87});
tracker.record({module:'attendance',operation:'setDoc',outcome:'ok',documents:3,count:3});
tracker.record({module:'sync',operation:'integrity',outcome:'ok',reason:'repair',count:191});
await tracker.flush();
window.exported=0;window.reads=0;
document.querySelector('#open').onclick=()=>openFirebaseDiagnostics({readReport:()=>{window.reads++;return tracker.report();},exportReport:async()=>{window.exported++;},version:'fixture',now:()=>time});
window.ready=true;
</script></body></html>`;
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');if(u.pathname==='/'){res.setHeader('content-type','text/html');return res.end(fixture);}
 const f=path.resolve(ROOT,'.'+u.pathname);if(!f.startsWith(ROOT+path.sep)){res.writeHead(403).end();return;}
 fs.readFile(f,(e,b)=>{if(e){res.writeHead(404).end();return;}res.setHeader('content-type',path.extname(f)==='.css'?'text/css':'text/javascript');res.end(b);});
});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{
 const {default:puppeteer}=await import('puppeteer-core');
 browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
 const origin='http://127.0.0.1:'+server.address().port;
 for(const motion of ['reduce','no-preference']) for(const width of [320,390,1440]){
  const page=await browser.newPage(),errors=[],external=[];
  await page.setViewport({width,height:844,hasTouch:true});await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:motion}]);
  page.on('pageerror',e=>errors.push(e.message));await page.setRequestInterception(true);
  page.on('request',r=>{if(r.url().startsWith(origin)||r.url().startsWith('data:'))r.continue();else{external.push(r.url());r.abort();}});
  await page.goto(origin);await page.waitForFunction(()=>window.ready);await page.click('#open');
  await page.waitForSelector('.fd-dialog .rng-seg');await page.waitForFunction(()=>document.querySelector('.fd-body')?.getAttribute('aria-busy')==='false');
  assert.deepEqual(await page.$$eval('.fd-kpi .fd-number',els=>els.map(e=>e.getAttribute('aria-label'))),['333','3','0','191']);
  assert.equal(await page.$eval('.fd-legend-row strong',e=>e.textContent),'125');
  await page.click('.fd-legend-row');assert.equal(await page.$eval('.fd-legend-row',e=>e.getAttribute('aria-pressed')),'true');
  await page.click('[data-value="week"]');assert.equal(await page.$$eval('.fd-day',e=>e.length),7);
  assert.equal(await page.$eval('.fd-kpi .fd-number',e=>e.getAttribute('aria-label')),'419');
  await page.click('[data-value="writes"]');assert.equal(await page.$eval('.fd-legend-row strong',e=>e.textContent),'4');
  assert.ok(await page.$eval('.fd-day.fd-missing',e=>e.textContent));
  await page.click('.fd-day.fd-missing');assert.match(await page.$eval('.fd-day-detail',e=>e.textContent),/Sin muestra/);
  const layout=await page.$eval('.fd-dialog',e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,scroll:e.scrollWidth,client:e.clientWidth,inner:innerWidth,buttons:[...e.querySelectorAll('button:not([hidden])')].filter(b=>b.getBoundingClientRect().width>0).map(b=>b.getBoundingClientRect().height)};});
  assert.ok(layout.left>=0&&layout.right<=width+1&&layout.scroll<=layout.client+1,JSON.stringify(layout));
  assert.ok(layout.buttons.every(h=>h>=44),JSON.stringify(layout.buttons));
  assert.equal(await page.evaluate(()=>window.reads),1);
  await page.click('.fd-actions button:first-child');await page.waitForFunction(()=>window.reads===2&&document.querySelector('.fd-body')?.getAttribute('aria-busy')==='false');
  await page.click('.fd-actions button:last-child');assert.equal(await page.evaluate(()=>window.exported),1);
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fd-dialog'));
  assert.equal(await page.evaluate(()=>document.activeElement.id),'open');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(width+'px ('+motion+'): datos locales, anillo, filtros, día sin muestra, exportación, foco y 0 red externa PASS');
  await page.close();
 }
}finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
