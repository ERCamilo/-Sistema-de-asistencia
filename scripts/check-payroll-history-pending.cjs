#!/usr/bin/env node
// Isolated real-browser check: IndexedDB + actual History UI, fictional records,
// no Firebase credentials or network calls. Remote repository is a fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const styles = [...fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').matchAll(/<link rel="stylesheet" href="(css\/[^"]+)"/g)]
    .map(match => '<link rel="stylesheet" href="/' + match[1] + '">').join('');
const names = fs.readFileSync(path.join(ROOT, 'js/modules/data/firebase.js'), 'utf8').match(/export\s*\{([\s\S]*?)\}/)[1]
    .replace(/\/\/[^\n]*/g, '').split(',').map(name => name.trim()).filter(Boolean);
const firebase = names.map(name => name === 'auth' ? 'export const auth={currentUser:{uid:"demo-pending"}};' : 'export const ' + name + '=()=>{};').join('\n');
const fixture = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Historial pendiente de prueba</title>${styles}</head><body><header class="header"><div class="header-content" style="min-height:60px">SA · Entorno de prueba</div></header><main class="main-content"><div class="container" id="screen"></div></main><script type="module">
import {auth} from '/js/modules/data/firebase.js';
import {state,stateManager} from '/js/modules/core/AppState.js';
import * as UI from '/js/modules/features/payroll/PayrollUI.js';
import store from '/js/modules/features/payroll/PayrollClosureStore.js';
import sync from '/js/modules/features/payroll/PayrollClosureSync.js';
import db from '/js/modules/services/IndexedDBService.js';
import {setProjectsEnabled} from '/js/modules/config/FeatureFlags.js';
import {bindAuthOwner,resumeForOwner} from '/js/modules/services/OutboxOwner.js';
import {claimLocalOwnership} from '/js/modules/services/LocalDataOwner.js';
import {buildPayrollClosure} from '/js/modules/features/payroll/PayrollClosure.js';
setProjectsEnabled(false);
globalThis.currentUser=auth.currentUser;
claimLocalOwnership(auth.currentUser.uid);bindAuthOwner(()=>auth.currentUser.uid);resumeForOwner(auth.currentUser.uid);
const rows=[{id:1,_employeeId:'e1',_employeeName:'Empleado de prueba',_number:'1',_brutoOriginal:1000,monto:1000}];
const make=(marker,time)=>buildPayrollClosure({rows,periodStart:'2026-12-04',periodEnd:'2026-12-21',fingerprint:'fp-'+marker,closedAt:time});
const local=make('local',Date.now()), remote=make('remote',Date.now()-1000);
const employee={id:'e1',loans:[{id:'l1',payments:[{id:'p1',amount:100,payrollClosureId:local.id}]}]};
await store.saveWithEmployees(local,[employee],{enqueueCloud:true,schemaVersion:4});
let [entry]=await db.query('mainSyncOutbox','kind','payrollClosureBundle');
await db.update('mainSyncOutbox',{...entry,status:'dead'});
let remoteItems=[remote];
sync.remoteRepository={loadPage:async()=>({items:remoteItems,nextCursor:null}),loadById:async id=>remoteItems.find(item=>item.id===id)};
window.localId=local.id;window.remoteId=remote.id;
stateManager.setState({payrollViewMode:'history',employees:[employee],exportConfig:{...state.exportConfig}},{silent:true});
window.PayrollUI=UI;window.paint=()=>document.getElementById('screen').innerHTML=UI.PayrollTab();
UI.init({state,services:{payroll:{}},render:paint});
window.before=JSON.stringify(await db.get('employees','e1'));
window.assertUnchanged=async()=>JSON.stringify(await db.get('employees','e1'))===before;
window.confirmFixtureSync=async()=>{await db.delete('mainSyncOutbox',entry.key);remoteItems=[local,remote];};
await UI.loadPayrollHistory({force:true});paint();window.ready=true;
</script></body></html>`;
const server = http.createServer((req,res) => {
    const name = new URL(req.url,'http://fixture').pathname;
    if (name === '/fixture') { res.setHeader('Content-Type','text/html; charset=utf-8'); res.end(fixture); return; }
    if (name === '/js/modules/data/firebase.js') { res.setHeader('Content-Type','text/javascript'); res.end(firebase); return; }
    const file=path.resolve(ROOT,'.'+name);
    if (!file.startsWith(ROOT+path.sep)) { res.writeHead(403).end(); return; }
    fs.readFile(file,(error,body)=>{
        if(error){res.writeHead(404).end();return;}
        res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream');
        res.end(body);
    });
});
(async()=>{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const {default:puppeteer}=await import('puppeteer-core');
    let browser;
    try{
        browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,
            args:['--no-sandbox','--disable-dev-shm-usage']});
        for(const width of [320,390,1280]){
            const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
            page.on('pageerror',error=>errors.push(error.message));
            await page.setViewport({width,height:844,isMobile:width<620,hasTouch:width<620});
            await page.setRequestInterception(true);
            const origin='http://127.0.0.1:'+server.address().port;
            page.on('request',req=>req.url().startsWith(origin)||req.url()==='about:blank'?req.continue():req.abort());
            await page.goto(origin+'/fixture');await page.waitForFunction(()=>window.ready);
            const localId=await page.evaluate(()=>window.localId);
            const card='[data-id="'+localId+'"].payroll-history-card';
            assert.match(await page.$eval(card,node=>node.textContent),/Error de sincronización/);
            assert.match(await page.$eval(card,node=>node.getAttribute('aria-label')),/Error de sincronización/);
            const refresh='[data-payroll-action="refresh-payroll-history"]';
            assert.equal(await page.$eval(refresh,node=>{const r=node.getBoundingClientRect();return r.height>=42&&r.left>=0&&r.right<=innerWidth;}),true);
            assert.equal(await page.$eval(card,node=>{const r=node.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;}),true);
            await page.click(card);
            await page.waitForSelector('.payroll-history-detail');
            assert.match(await page.$eval('.payroll-history-detail',node=>node.textContent),/Empleado de prueba/);
            assert.equal(await page.$('[data-payroll-action="undo-payroll-closure"]'),null);
            const back='[data-payroll-action="close-payroll-history-detail"]';
            assert.equal(await page.$eval(back,node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true);
            await page.locator(back).click();
            await page.waitForSelector(refresh,{timeout:10000});
            await page.evaluate(()=>confirmFixtureSync());
            await page.locator(refresh).click();
            await page.waitForFunction(selector=>document.querySelector(selector)&&!document.querySelector(selector).textContent.includes('Error de sincronización'),{},card);
            assert.equal(await page.$$eval(card,nodes=>nodes.length),1);
            assert.equal(await page.evaluate(()=>assertUnchanged()),true);
            assert.deepEqual(errors,[]);
            console.log('PASS '+width+'px: closure+outbox visible, detail local read-only, updated after retry, no duplicate or loan mutation');
            await context.close();
        }
    } finally { if(browser)await browser.close();server.close(); }
})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
