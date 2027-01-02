#!/usr/bin/env node
// Real CSS, UI, render loop and bottom navigation; synthetic movements only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const ROOT=path.resolve(__dirname,'..');
const styles=[...fs.readFileSync(path.join(ROOT,'index.html'),'utf8').matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)].map(m=>'<link rel="stylesheet" href="/'+m[1]+'">').join('');
const names=fs.readFileSync(path.join(ROOT,'js/modules/data/firebase.js'),'utf8').match(/export\s*\{([\s\S]*?)\}/)[1].replace(/\/\/[^\n]*/g,'').split(',').map(x=>x.trim()).filter(Boolean);
const firebase=names.map(n=>n==='auth'?'export const auth={currentUser:null};':'export const '+n+'=()=>{};').join('\n');
const fixture='<!doctype html><html lang="es"><title>Prueba Caja Chica</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+styles+'<div id="root"></div><script type="module">'+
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
"window.fixtureState=state;window.snapshot=()=>JSON.stringify(state.pettyCash.movements);window.query=()=>state.pettyCash.movementSearchQuery;window.tab=()=>state.activeTab;window.initial=window.snapshot();render();window.ready=true;"
].join('\n')+'</script>';
const server=http.createServer((req,res)=>{const name=new URL(req.url,'http://fixture').pathname;
if(name==='/fixture'){res.setHeader('Content-Type','text/html');return res.end(fixture);}
if(name==='/js/modules/data/firebase.js'){res.setHeader('Content-Type','text/javascript');return res.end(firebase);}
const file=path.resolve(ROOT,'.'+name);if(!file.startsWith(ROOT+path.sep)){res.writeHead(403);return res.end();}
fs.readFile(file,(err,b)=>{if(err){res.writeHead(404);return res.end();}res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream');res.end(b);});});

// Audit isolated real UI, synthetic data; no account or cloud connection.
const axePath = require.resolve('axe-core/axe.min.js');
const tags = ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'];
async function seedReceipts(page) {
    await page.evaluate(async () => {
        const { indexedDBService } = await import('/js/modules/services/IndexedDBService.js');
        const canvas = document.createElement('canvas');
        canvas.width = 300; canvas.height = 500;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 300, 500);
        ctx.fillStyle = '#000'; ctx.font = '20px sans-serif'; ctx.fillText('Factura de prueba', 10, 40);
        const preview = canvas.toDataURL('image/png');
        const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        await indexedDBService.saveReceiptOriginal('m59', photo, preview, { originalType: 'image/png' });
        await indexedDBService.saveReceiptOriginal('m58', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), preview, { originalType: 'application/pdf' });
        fixtureState.pettyCash.movements.find(m => m.id === 'm59').ocrBoxes = { total: [790, 300, 850, 700] };
    });
}

async function audit(page, width, scale, view) {
    const result = await page.evaluate(async tags => {
        const report = await axe.run('.pc-wrap', { runOnly: { type: 'tag', values: tags } });
        return report.violations.map(v => ({ id:v.id, impact:v.impact, nodes:v.nodes.map(n=>({target:n.target, summary:n.failureSummary})).slice(0,5), count:v.nodes.length }));
    }, tags);
    console.log(JSON.stringify({width,scale,view,violations:result}));
    return result.length;
}
(async()=>{
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    const browser=await require('puppeteer-core').launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
    let failures=0;
    try {
        for(const width of [320,390,1440]) for(const scale of [100,200]) {
            const ctx=await browser.createBrowserContext(),page=await ctx.newPage();
            await page.setViewport({width,height:844,isMobile:width<=640,hasTouch:width<=640,deviceScaleFactor:1});
            await page.goto('http://127.0.0.1:'+server.address().port+'/fixture');
            await page.waitForFunction(()=>window.ready&&document.querySelector('[data-pcn-card]'));
            await page.addScriptTag({path:axePath});
            await page.evaluate(scale=>{document.documentElement.style.fontSize=scale+'%';},scale);
            await seedReceipts(page);
            failures+=await audit(page,width,scale,'lista');
            await page.evaluate(()=>window.pcOpenMovement('m59'));
            await page.waitForFunction(()=>document.querySelector('[data-pcn-stage] img')?.naturalWidth > 0);
            failures+=await audit(page,width,scale,'editor-foto');
            await page.evaluate(()=>window.pcOpenMovement('m58'));
            await page.waitForSelector('.pcn-msg--pdf');
            failures+=await audit(page,width,scale,'editor-pdf-preview');
            await page.evaluate(()=>{window.pcCancelMovementEdit();window.pcOpenForm('gasto');});
            await page.waitForSelector('#pc-amount');
            failures+=await audit(page,width,scale,'gasto-manual');
            await ctx.close();
        }
    } finally {await browser.close();server.close();}
    if(failures)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;server.close();});
