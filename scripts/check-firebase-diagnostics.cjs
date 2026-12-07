#!/usr/bin/env node
// Synthetic local tracker and real chart modules. All external requests blocked.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const ROOT=path.resolve(__dirname,'..');
// Exercise the actual application keyboard handler, not a stand-in.
const appSource=fs.readFileSync(path.join(ROOT,'js/app.js'),'utf8');
const keyStart=appSource.indexOf('function _handleAppKeydown(e) {');
const keyEnd=appSource.indexOf("document.addEventListener('click', _handleAppClick);",keyStart);
assert.ok(keyStart>=0&&keyEnd>keyStart,'No se pudo extraer el manejador real de teclado de SA');
const keyHandler=appSource.slice(keyStart,keyEnd);
const fixture=`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/firebase-diagnostics-lab.css"><title>Diagnóstico</title></head><body><div class="modal-overlay"><button id="open">Abrir diagnóstico</button></div><script type="module">
import {createFirestoreTracker} from '/js/modules/services/diagnostics/FirestoreTracking.js';
import {createIntegrityRound} from '/js/modules/services/diagnostics/IntegrityDiagnostics.js';
import {openFirebaseDiagnostics} from '/js/modules/features/diagnostics/FirebaseDiagnosticsPanel.js';
import {createStackedBars} from '/js/modules/features/diagnostics/lab/stacked-bars.js';
import {makeRoller} from '/js/modules/features/diagnostics/lab/spending-ring.js';
${keyHandler}
window.backgroundClosed=0;
window.closeModal=()=>{window.backgroundClosed++;document.querySelector('.modal-overlay')?.remove();};
document.addEventListener('keydown',_handleAppKeydown);
window.failRead=false;
window.staleSession=false;
window.openPanel=()=>openFirebaseDiagnostics({readAccountReport:()=>tracker.accountReport(),subscribeAccountContext:fn=>tracker.subscribeAccountContext(fn),readReport:()=>{window.reads++;if(window.failRead)return Promise.reject(Error('fixture'));if(window.staleSession)return Promise.resolve({storageStatus:'saved',sessions:[{session:'inactive',day:Math.floor(time/86400000)-7,counters:{'employees|getDocs|server|direct':{events:1,documents:10}},recent:[]}]});return tracker.report();},exportReport:async()=>{window.exported++;},version:'fixture',now:()=>time});
window.checkSafeCharts=()=>{
 const host=document.createElement('div');document.body.append(host);
 const marker='<img src=x onerror=alert(1)>';
 const chart=createStackedBars(host,{data:[{label:marker,short:'01/12',hasData:true,vals:[2],esc:0}],categories:[marker],isReduced:()=>true});
 chart.select(0);
 const chartSafe=host.querySelector('.stb-tip').textContent.includes(marker)&&!host.querySelector('img');
 chart.destroy();
 const roller=makeRoller(host,{sep:marker,start:1234,still:true});
 const rollerSafe=host.textContent.includes(marker)&&!host.querySelector('img');
 roller.destroy();host.remove();
 return chartSafe&&rollerSafe;
};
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
for(const source of ['local-load','zonal-initial']){
 const round=createIntegrityRound(source,{now:()=>time});
 round.fix('attendance-hours');
 round.sample('attendance-hours','remap','fixture-record','fixture-old-position','fixture-project','2026-12-02');
 tracker.recordIntegrityRound(await round.finish(1));
}
tracker.record({module:'sync',operation:'save-request',outcome:'queued',reason:'general'});
await tracker.flush();
tracker.setAuthenticatedAccount('fixture-account-A');
const accountToken=tracker.captureAccountContext('fixture-account-A');
tracker.record({module:'attendance',operation:'getDocs',outcome:'server',documents:777},accountToken);
await tracker.flush();
const peer=createFirestoreTracker({now:()=>time,schedule:()=>{},session:'peer-fixture'});
peer.setAuthenticatedAccount('fixture-account-A');
for(let i=0;i<4;i++){
 peer.record({module:'attendance',operation:'getDocs',outcome:'attempt',count:20,purpose:'attendance-range'},peer.captureAccountContext('fixture-account-A'));
 time+=5000;
}
await peer.flush();
// Account fixture also contributes to the aggregate; tests use the new expected totals.
window.changeAccount=()=>tracker.setAuthenticatedAccount('fixture-account-B');
window.exported=0;window.reads=0;
document.querySelector('#open').onclick=window.openPanel;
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
  await page.waitForSelector('.fd-account-volume');
  assert.match(await page.$eval('.fd-account-shadow',e=>e.textContent),/Cortacircuito simulado/);
  assert.match(await page.$eval('.fd-account-observations',e=>e.textContent),/Posibles lecturas repetitivas/);
  assert.match(await page.$eval('.fd-account-observations',e=>e.textContent),/Otras pestañas: hasta su último guardado/);
  assert.match(await page.$eval('.fd-account-shadow',e=>e.textContent),/Sin patrón candidato en la muestra/);
  assert.match(await page.$eval('.fd-account-shadow',e=>e.textContent),/No descarta señales de otras pestañas/);
  assert.match(await page.$eval('.fd-account-shadow',e=>e.textContent),/No se aplica ninguna restricción/);
  assert.match(await page.$eval('.fd-account-shadow',e=>e.textContent),/no se están evaluando llamadas individuales/);
  assert.match(await page.$eval('.fd-account',e=>e.textContent),/777/);
  assert.match(await page.$eval('.fd-account',e=>e.textContent),/no evidencia de bucle/);
  assert.ok(!(await page.$eval('.fd-account',e=>e.textContent)).includes('fixture-account-A'));
  assert.deepEqual(await page.$$eval('.fd-kpi .fd-number',els=>els.map(e=>e.getAttribute('aria-label'))),['1,110','3','0','191']);
  assert.equal(await page.$eval('.fd-legend-row strong',e=>e.textContent),'898');
  assert.equal(await page.$$eval('.fd-details .fd-line',lines=>lines.find(e=>e.textContent.includes('Referencias repetidas entre rondas'))?.querySelector('strong')?.textContent),'1');
  assert.ok(await page.$$eval('.fd-details .fd-line',lines=>lines.some(e=>e.textContent.includes('Carga inicial de asistencia'))));
  await page.click('.fd-legend-row');assert.equal(await page.$eval('.fd-legend-row',e=>e.getAttribute('aria-pressed')),'true');
  await page.click('[data-value="week"]');assert.equal(await page.$$eval('.fd-day',e=>e.length),7);
  assert.equal(await page.$eval('.fd-kpi .fd-number',e=>e.getAttribute('aria-label')),'1,196');
  await page.click('[data-value="writes"]');assert.equal(await page.$eval('.fd-legend-row strong',e=>e.textContent),'4');
  assert.ok(await page.$eval('.fd-day.fd-missing',e=>e.textContent));
  await page.evaluate(()=>{
   window.detailUpdates=0;window.detailObserver=new MutationObserver(records=>window.detailUpdates+=records.filter(r=>r.target===document.querySelector('.fd-day-detail')&&r.type==='childList').length);
   window.detailObserver.observe(document.querySelector('.fd-day-detail'),{childList:true});
  });
  await page.click('.fd-day.fd-missing');assert.equal(await page.evaluate(()=>window.detailUpdates),1);
  await page.evaluate(()=>window.detailObserver.disconnect());
  assert.match(await page.$eval('.fd-day-detail',e=>e.textContent),/Sin muestra/);
  const layout=await page.$eval('.fd-dialog',e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,scroll:e.scrollWidth,client:e.clientWidth,inner:innerWidth,buttons:[...e.querySelectorAll('button:not([hidden])')].filter(b=>b.getBoundingClientRect().width>0).map(b=>b.getBoundingClientRect().height)};});
  assert.ok(layout.left>=0&&layout.right<=width+1&&layout.scroll<=layout.client+1,JSON.stringify(layout));
  assert.ok(layout.buttons.every(h=>h>=44),JSON.stringify(layout.buttons));
  assert.equal(await page.evaluate(()=>window.reads),1);
  await page.click('.fd-actions button:first-child');await page.waitForFunction(()=>window.reads===2&&document.querySelector('.fd-body')?.getAttribute('aria-busy')==='false');
  await page.click('.fd-actions button:last-child');assert.equal(await page.evaluate(()=>window.exported),1);
  assert.ok(await page.$eval('.fd-events',e=>e.textContent.includes('En cola')));
  await page.evaluate(()=>window.changeAccount());
  assert.match(await page.$eval('.fd-account',e=>e.textContent),/La sesión cambió/);
  assert.ok(!(await page.$eval('.fd-account',e=>e.textContent)).includes('777'));
  await page.click('.fd-actions button:first-child');
  await page.waitForFunction(()=>document.querySelector('.fd-account')?.textContent.includes('No se detectaron señales'));
  assert.ok(!(await page.$eval('.fd-account',e=>e.textContent)).includes('777'));
  // Select the first observed day (not the last) after refresh, then resize.
  await page.evaluate(()=>[...document.querySelectorAll('.fd-day')].find((b,i,a)=>!b.classList.contains('fd-missing')&&i<a.length-1).click());
  const selectedBefore=await page.$eval('.fd-day[aria-pressed="true"]',e=>e.textContent);
  const detailBefore=await page.$eval('.fd-day-detail',e=>e.textContent);
  assert.notEqual(selectedBefore,await page.$eval('.fd-day:last-child',e=>e.textContent));
  const oldWidth=await page.$eval('.fd-bars-host .stb',e=>e.style.width);
  await page.setViewport({width:width===320?600:320,height:844,hasTouch:true});
  await page.waitForFunction(old=>document.querySelector('.fd-bars-host .stb')?.style.width!==old,{},oldWidth);
  assert.equal(await page.$eval('.fd-day[aria-pressed="true"]',e=>e.textContent),selectedBefore);
  assert.equal(await page.$eval('.fd-day-detail',e=>e.textContent),detailBefore);
  // Two host widths above the chart cap must keep the same chart DOM.
  await page.evaluate(()=>{document.querySelector('.fd-bars-host').style.width='600px';});
  await page.waitForFunction(()=>document.querySelector('.fd-bars-host .stb')?.style.width==='560px');
  await page.evaluate(()=>{window.chartAtCap=document.querySelector('.fd-bars-host .stb');document.querySelector('.fd-bars-host').style.width='650px';});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(()=>window.chartAtCap===document.querySelector('.fd-bars-host .stb')),true);
  await page.evaluate(()=>document.querySelector('.fd-bars-host').style.removeProperty('width'));
  await page.evaluate(()=>window.openPanel());
  assert.equal(await page.evaluate(()=>document.activeElement.className),'fd-close');
  await page.evaluate(()=>document.querySelector('.rng-seg').focus());
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('.fd-dialog',e=>e.open),true);
  await page.evaluate(()=>document.querySelector('.fd-close').focus());
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.fd-dialog'));
  assert.equal(await page.evaluate(()=>window.backgroundClosed),0);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'open');
  await page.evaluate(()=>window.failRead=true);
  await page.click('#open');await page.waitForFunction(()=>document.querySelector('.fd-body')?.getAttribute('aria-busy')==='false');
  assert.match(await page.$eval('.fd-dialog>p',e=>e.textContent),/No se pudo consultar/);
  await page.evaluate(()=>window.failRead=false);await page.click('.fd-actions button:first-child');
  await page.waitForSelector('.fd-dialog .rng-seg');
  await page.click('.fd-close');await page.waitForFunction(()=>!document.querySelector('.fd-dialog'));
  await page.evaluate(()=>window.staleSession=true);
  await page.click('#open');await page.waitForFunction(()=>document.querySelector('.fd-body')?.getAttribute('aria-busy')==='false');
  await page.click('[data-value="session"]');
  assert.match(await page.$eval('.fd-empty',e=>e.textContent),/No hay muestras de esta sesión dentro de los últimos siete días UTC/);
  assert.match(await page.$eval('.fd-dialog>p',e=>e.textContent),/fuera de la ventana de siete días UTC/);
  await page.click('.fd-close');await page.waitForFunction(()=>!document.querySelector('.fd-dialog'));
  assert.equal(await page.evaluate(()=>window.checkSafeCharts()),true);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(width+'px ('+motion+'): datos locales, anillo, filtros, día sin muestra, exportación, resize, Escape modal, error/reapertura, texto seguro, 0 red externa PASS');
  await page.close();
 }
}finally{if(browser)await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
