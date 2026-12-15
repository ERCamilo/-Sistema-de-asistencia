#!/usr/bin/env node
// Real CSS, UI, render loop and bottom navigation; synthetic movements only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const ROOT=path.resolve(__dirname,'..');
const styles=[...fs.readFileSync(path.join(ROOT,'index.html'),'utf8').matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map(m=>'<link rel="stylesheet" href="/'+m[1]+'">').join('');
const names=fs.readFileSync(path.join(ROOT,'js/modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean);
const firebase=names.map(n=>n==='auth'?'export const auth={currentUser:null};':'export const '+n+'=()=>{};').join('\n');
const fixture='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+styles+'<div id="root"></div><script type="module">'+
[
"import {state,stateManager} from '/js/modules/core/AppState.js';",
"import {render,setRootComponent} from '/js/modules/core/RenderManager.js';",
"import {PettyCashTab,registerPettyCashGlobals,loadPettyCashLocal} from '/js/modules/features/pettycash/PettyCashUI.js';",
"import {renderBottomNav,initBottomNav} from '/js/modules/ui/navigation/BottomNav.js';",
"import {setProjectsEnabled} from '/js/modules/config/FeatureFlags.js';",
"setProjectsEnabled(false);await loadPettyCashLocal();registerPettyCashGlobals();",
"const movs=Array.from({length:60},(_,i)=>({id:'m'+i,recordNumber:i+1,projectId:'p',periodId:'per',type:'gasto',amount:100+i,date:'2026-11-10',paidTo:i===0?'Ferretería Peña':'Proveedor '+i,description:i===0?'Cemento especial':'Compra',category:'Materiales',updatedAt:100+i,hasReceipt:i>0,receiptStatus:i>0?'uploaded':undefined}));",
"stateManager.setState({activeTab:'pettycash',settings:{...state.settings,newPettyCashScreen:new URLSearchParams(location.search).has('new')},pettyCash:{projects:[{id:'p',name:'Obra'}],periods:[{id:'per',projectId:'p',label:'Noviembre',status:'abierta',openingDate:'2026-11-01'}],movements:movs,selectedProjectId:'p',selectedPeriodId:'per',movementSortBy:'recordNumber',movementSortDirection:'desc',movementSearchQuery:'',movementVisibleCount:50,receiptQueueHiddenIds:[],screenFilter:'todos'}},{silent:true});",
"window.render=render;window.changeTab=t=>{stateManager.setState({activeTab:t});};window.openEmpleadosPersonal=()=>window.changeTab('employees');",
"window.editorOpens=0;const originalOpen=window.pcOpenMovement;window.pcOpenMovement=id=>{window.editorOpens++;return originalOpen(id);};",
"setRootComponent(()=>PettyCashTab()+renderBottomNav(state,{win:window}));initBottomNav({getState:()=>state,notify:()=>{},refresh:render});",
"document.addEventListener('click',e=>{const b=e.target.closest('[data-app-fn]');if(b&&typeof window[b.dataset.appFn]==='function')window[b.dataset.appFn](b.dataset.arg);});",
"window.snapshot=()=>JSON.stringify(state.pettyCash.movements);window.query=()=>state.pettyCash.movementSearchQuery;window.tab=()=>state.activeTab;window.initial=window.snapshot();render();window.ready=true;"
].join('\n')+'</script>';
const server=http.createServer((req,res)=>{const name=new URL(req.url,'http://fixture').pathname;
if(name==='/fixture'){res.setHeader('Content-Type','text/html');return res.end(fixture);}
if(name==='/js/modules/data/firebase.js'){res.setHeader('Content-Type','text/javascript');return res.end(firebase);}
const file=path.resolve(ROOT,'.'+name);if(!file.startsWith(ROOT+path.sep)){res.writeHead(403);return res.end();}
fs.readFile(file,(err,b)=>{if(err){res.writeHead(404);return res.end();}res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream');res.end(b);});});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const p=require('puppeteer-core');let b;
try{b=await p.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
for(const width of [320,360,390,1280])for(const modern of [false,true]){
const ctx=await b.createBrowserContext(),page=await ctx.newPage(),errors=[];
page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width,height:844,isMobile:width<=640,hasTouch:width<=640,deviceScaleFactor:1});await page.setRequestInterception(true);
const origin='http://127.0.0.1:'+server.address().port;
page.on('request',r=>r.url().startsWith(origin)||r.url().startsWith('data:')?r.continue():r.abort());
await page.goto(origin+'/fixture'+(modern?'?new':''));await page.waitForFunction(()=>window.ready);
const sel='.petty-cash-search-input';await page.waitForSelector(sel);
assert.equal(await page.$eval(sel,e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.opacity==='1'&&s.pointerEvents!=='none'&&r.height>=44&&r.width>100&&r.right<=innerWidth+1;}),true,'search visible and touchable at '+width);
if(width<=640){await page.click('[data-bnav-center]');await page.click('[data-bnav-capture="search"]');await page.waitForFunction(()=>document.activeElement?.matches('.petty-cash-search-input'));assert.equal(await page.evaluate(()=>tab()),'pettycash');}
else await page.click(sel);
await page.type(sel,'ferreteria pena',{delay:30});await page.waitForFunction(()=>query()==='ferreteria pena',{timeout:5000}).catch(async e=>{console.error('QUERY DEBUG',await page.evaluate(()=>({query:query(),value:document.querySelector('.petty-cash-search-input')?.value,focus:document.activeElement?.outerHTML?.slice(0,250)})));throw e;});
await page.waitForFunction(()=>document.querySelector('.pc-wrap').innerText.includes('Ferretería Peña')&&!document.querySelector('.pc-wrap').innerText.includes('Proveedor 59'));
assert.equal(await page.evaluate(()=>document.activeElement?.matches('.petty-cash-search-input')),true);
await page.click('[data-app-fn="pcClearMovementSearch"]');await page.waitForFunction(()=>query()===''&&document.querySelector('.pc-wrap').innerText.includes('Proveedor 59'));
const missing='[data-app-fn="pcFilterState"][data-arg="respaldo"]';
assert.match(await page.$eval(missing,e=>e.textContent),/Sin comprobante\s*1/);
assert.equal(await page.$eval(missing,e=>e.getBoundingClientRect().height>=44),true);
await page.click(missing);
await page.waitForFunction(()=>document.querySelector('[data-app-fn="pcFilterState"][data-arg="respaldo"]')?.getAttribute('aria-pressed')==='true'&&document.querySelector('.pc-wrap').innerText.includes('Ferretería Peña')&&!document.querySelector('.pc-wrap').innerText.includes('Proveedor 59'));
assert.match(await page.$eval('[data-app-fn="pcOpenMovement"][data-arg="m0"]',e=>e.textContent),/Sin comprobante/);
if(width<=480){
 assert.equal(await page.$eval('[data-app-fn="pcOpenMovement"][data-arg="m0"]',card=>{
  const title=card.querySelector('.pcn-card-title'),badge=card.querySelector('.pcn-state'),amount=card.querySelector('.pcn-card-amount');
  if(!title||!badge||!amount)return false;
  const box=card.getBoundingClientRect(), fits=e=>{const r=e.getBoundingClientRect();return r.left>=box.left-1&&r.right<=box.right+1&&e.scrollWidth<=e.clientWidth+1;};
  const a=badge.getBoundingClientRect(),b=amount.getBoundingClientRect(),overlap=a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
  return fits(title)&&fits(badge)&&fits(amount)&&!overlap&&document.documentElement.scrollWidth<=innerWidth;
 }),true,'mobile card text, badge and amount must fit without overlap');
}

await page.click(missing);
await page.waitForFunction(()=>document.querySelector('[data-app-fn="pcFilterState"][data-arg="respaldo"]')?.getAttribute('aria-pressed')==='false'&&document.querySelector('.pc-wrap').innerText.includes('Proveedor 59'));
{
 const primary='button[data-app-fn="pcOpenMovement"][data-arg="m59"]';
 for(const [key, count] of [['Enter',1],['Space',2]]){
  await page.focus(primary); await page.keyboard.press(key);
  await page.waitForFunction(()=>document.querySelector('[data-pcn-side]')?.contains(document.activeElement));
  assert.equal(await page.evaluate(()=>editorOpens),count,'one native activation per key');
  await page.keyboard.press('Escape');
  await page.waitForFunction(sel=>!document.querySelector('[data-pcn-side]')&&document.activeElement?.matches(sel),{},primary);
 }
}
assert.equal(await page.evaluate(()=>snapshot()===initial),true);
assert.deepEqual(errors,[]);await ctx.close();console.log('PASS '+width+'px '+(modern?'preferencia antigua=true':'preferencia antigua=false')+': visible, context search, typing/filtering beyond first 50, clear, missing receipt filter, records unchanged');
}
}finally{await b?.close();server.close();}})().catch(e=>{console.error(e);process.exitCode=1;server.close();});
