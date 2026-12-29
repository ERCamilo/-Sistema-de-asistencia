#!/usr/bin/env node
// Real Settings components, IndexedDB and HTTP client. All accounts and worksites are synthetic.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const firebase = read('js/modules/data/firebase.js').match(/export\s*\{([\s\S]*?)\}/)[1]
    .replace(/\/\/[^\n]*/g, '').split(',').map(n => n.trim()).filter(Boolean)
    .map(n => n === 'auth' ? 'export const auth = {currentUser:{uid:"fixture",getIdToken:async()=>"fixture-token"}};'
        : n === 'getDocs' ? 'export const getDocs = async () => [];'
        : `export const ${n}=()=>{};`).join('\n');

const source = read('js/app.js');
const openers = source.slice(source.indexOf('async function openWorksiteConnection'), source.indexOf('window.openAdvancedAttendanceForFraction'));
const fixture = `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/dist/css/app-core.css"><link rel="stylesheet" href="/dist/css/features/settings.css">
</head><body class="has-sidebar"><main class="main-content"><div class="container" id="screen"></div></main>
<script type="module">
import {state,stateManager} from '/js/modules/core/AppState.js';
import {SettingsTab,initSettingsUI} from '/js/modules/ui/SettingsUI.js';
import {getDateKey} from '/js/modules/utils/DateUtils.js';
import {ensureCss} from '/js/modules/utils/LazyCss.js';
import {getDetachedRestore} from '/js/modules/services/DetachedRestoreGuard.js';
import {projectStore} from '/js/modules/features/projects/ProjectStore.js';
import {Project} from '/js/modules/features/projects/Project.js';
import {HolidayService} from '/js/modules/features/attendance/HolidayService.js';
import {saApiClient} from '/js/modules/services/SaApiClient.js';
import {auth} from '/js/modules/data/firebase.js';
import {indexedDBService} from '/js/modules/services/IndexedDBService.js';
const id='source';
const showNotification=(message,kind)=>{window.notice=message;if(kind==='warning')console.error(message);};
localStorage.setItem('asistencia_local_owner_uid','fixture');
localStorage.setItem('asistencia_feature_projects','true');
localStorage.setItem('asistencia_active_project_id',id);
localStorage.setItem('asistencia_default_project_id',id);
await projectStore.create(new Project({id,name:'Residencial Los Pinos'}));
saApiClient.endpoint=location.origin+'/sa-api';
stateManager.batchSetState(raw=>{
    raw.isDataLoaded=true; raw.activeTab='settings'; raw.settingsActiveTab='general';
    raw.useIndexedDB=true; raw.selectedDate=new Date(2026,1,12,12);
    raw.settingsCalendarMonth=new Date(2026,1,1);
    Object.assign(raw.settings,{companyName:'Constructora Ejemplo',holidays:['2026-02-27'],regularHoursPerDay:8,
        payPeriod:{periodStart:'2026-02-01',periodLength:14,payDay:'2026-02-14'},overtimeFactor:1.5,holidayFactor:2});
    raw.employees=[
        {id:'A',name:'Ana Campos',number:'01',projectId:id,positions:['p','q'],positionSalaries:{p:185},
            loans:[{id:'loan',startDate:'2026-01-05',principal:3200,interestRate:10,status:'active',concept:'Préstamo de prueba'}]},
        {id:'C',name:'Mateo Díaz',number:'02',projectId:id,positions:['p']},
        {id:'other',name:'Fuera de alcance',number:'02',projectId:'other',positions:['z']}
    ];
    raw.positions=[{id:'p',name:'Albañil',leaderId:'l',projectId:id,hourlyRate:150},
        {id:'q',name:'Carpintero',projectId:id,hourlyRate:175}];
    raw.leaders=[{id:'l',name:'Equipo 1',projectId:id}];
    raw.attendance={'A-2026-02-10':{employeeId:'A',date:'2026-02-10',projectId:id,present:true,
        hoursWorked:8,overtimeHours:0,selectedPosition:'p',positionHours:[{positionId:'p',hours:8,overtimeHours:0}]}};
});
// Historical attendance was released from memory and exists only in IndexedDB.
const historicalKey = 'A-2026-02-10';
await indexedDBService.batchUpdate('attendance', [{key:historicalKey,...state.attendance[historicalKey]}]);
stateManager.batchSetState(raw=>{raw.attendance={};});
window.stateFixture=state;
window.releaseAttendance=()=>stateManager.batchSetState(raw=>{raw.attendance={};});
window.readBack=()=>indexedDBService.getAll('attendance');
const context={state,icons:{get:()=>'',getAvailableSets:()=>['unicode']},holidayService:new HolidayService(state),currentUser:auth.currentUser};
initSettingsUI(context);
document.querySelector('#screen').innerHTML=SettingsTab();
${openers.replaceAll("import('./modules/", "import('/js/modules/")}
window.ready=true;
</script></body></html>`;

function fakeApi(width) {
    const p = {sa_project_id:'target',nombre:'Los Pinos · Etapa II',empresa:'Constructora Ejemplo',rol:'admin',
        origenes:[],conteos:{empleados:2,tarjetas:2,dias_pendientes:1},vinculaciones_pendientes:0};
    let pairs=[], employees=[{employee_id:'B',name:'Ana Campos',number:'1',position:'Albañil'},
        {employee_id:'D',name:'Diana García',number:'09',position:'Supervisión'}];
    return async b => {
        if(b.action==='me')return {owner:{estado:'aprobado'},proyectos:[p]};
        const common={saProjectId:'target',origenSaId:'source'};
        if(b.action==='inspect_connection')return {...common,nombre:p.nombre,rol:'admin',version:'a'.repeat(64),
            vinculada:p.origenes.includes('source'),pares:pairs,empleados:employees};
        if(b.action==='save_connection'){
            if(b.operacion==='vincular'){
                p.origenes=['source'];pairs=b.cambios.pares;
                return {...common,modo:'vinculada'};
            }
            p.conteos.empleados=3;
            return {...common,modo:'actualizada',personal:{insertados:1,actualizados:1},finanzas:{sueldos:2,prestamos:1}};
        }
        if(b.action==='pull_confirmed_days'){
            return {saProjectId:'target',desde:b.desde,hasta:b.hasta,huella:'fixture',cierres:[],dias:[
                {saEmployeeId:'B',origenEmployeeId:'A',fecha:'2026-02-10',estado:'editado',horasNormales:8,horasExtraAutorizadas:0,
                    decididoEn:'2026-02-11T12:00:00Z',puestosMini:[{id:'q',name:'Carpintero'}],
                    positionHours:width===360?null:[{positionId:'q',hours:8,overtimeHours:0}],nota:'Trabajo en carpintería'},
                {saEmployeeId:'C',fecha:'2026-02-11',estado:'verificado',horasNormales:7,horasExtraAutorizadas:0}
            ]};
        }
        throw new Error(b.action);
    };
}

async function run({ apiFactory = fakeApi, widths = [320, 360, 1280], screenshots } = {}) {
    let api, calls;
    const server=http.createServer(async (req,res)=>{
        const name=new URL(req.url,'http://fixture').pathname;
        if(name==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(fixture);}
        if(name==='/js/modules/data/firebase.js'){res.setHeader('Content-Type','text/javascript');return res.end(firebase);}
        if(name==='/sa-api'){
            let payload='';
            for await (const part of req) payload+=part;
            const body=JSON.parse(payload);
            calls.push(body);
            res.setHeader('Content-Type','application/json');
            try {
                assert.equal(req.headers.authorization,'Bearer fixture-token');
                return res.end(JSON.stringify({ok:true,data:await api(body)}));
            } catch(error) {
                console.error(error.message);
                return res.writeHead(422).end(JSON.stringify({ok:false,error:'PARAMETROS_INVALIDOS'}));
            }
        }
        if(!/^\/(js|fonts|dist|css)\//.test(name))return res.writeHead(404).end();
        const file=path.resolve(root,'.'+name);
        if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
        fs.readFile(file,(error,content)=>{
            if(error)return res.writeHead(404).end();
            const mime={'.css':'text/css','.js':'text/javascript','.woff2':'font/woff2'};
            res.setHeader('Content-Type', mime[path.extname(file)]||'application/octet-stream');
            res.end(content);
        });
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    let browser;
    try {
        const {default:puppeteer}=await import('puppeteer-core');
        browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
            headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
        for(const width of widths) {
            const ctx=await browser.createBrowserContext();
            const page=await ctx.newPage();
            page.setDefaultTimeout(7500);
            calls=[]; api=await apiFactory(width);
            const errors=[];
            const layer='.sa-connect-layer:not([data-modal-closing])';
            const capture=async name=>{
                // Axe debe medir los colores finales también en CI, sin depender
                // de que se haya solicitado guardar capturas de pantalla.
                if(name!=='general')await wait(layer+' .modal-visible');
                await page.evaluate(async ()=>{
                    await document.fonts.ready;
                    await new Promise(requestAnimationFrame);
                    const pending=document.getAnimations().filter(a=>
                        a.playState==='running' && a.effect?.getTiming().iterations!==Infinity);
                    await Promise.allSettled(pending.map(a=>a.finished));
                });
                const fit=await page.evaluate(selector=>{
                    const dialog=document.querySelector(selector+' [role="dialog"]');
                    if(!dialog)return true;
                    const style=getComputedStyle(dialog);
                    if(style.opacity!=='1')throw new Error('La ventana todavía no es opaca');
                    if(matchMedia('(prefers-reduced-motion: reduce)').matches && style.transitionDuration!=='0s'){
                        throw new Error('Conexiones debe respetar la preferencia de movimiento reducido');
                    }
                    const panel=dialog.querySelector('.modal-body');
                    const rect=dialog.getBoundingClientRect();
                    return panel.scrollWidth<=panel.clientWidth+1 && rect.left>=-1 && rect.right<=innerWidth+1
                        && rect.top>=-1 && rect.bottom<=innerHeight+1;
                },layer);
                if(screenshots)await page.screenshot({path:path.join(screenshots,width+'-'+name+'.png')});
                assert.ok(fit,'Desbordamiento en '+name+' a '+width+'px');
                const violations=await page.evaluate(async selector=>{
                    const panel=document.querySelector(selector+' [role="dialog"]') || document.querySelector('.sa-connect-settings');
                    const report=await axe.run(panel,{runOnly:{type:'tag',values:[
                        'wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa'
                    ]}});
                    return report.violations.map(v=>({id:v.id,targets:v.nodes.slice(0,3).map(n=>[n.target,n.failureSummary])}));
                },layer);
                if(violations.length)console.error(name,width,JSON.stringify(violations));
                assert.deepEqual(violations,[]);
            };
            page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
            page.on('console',msg=>{if(msg.type()==='error'&&!msg.text().includes('404'))console.error(msg.text().slice(0,220));});
            await page.setRequestInterception(true);
            page.on('request',r=>r.url().startsWith(origin+'/')||r.url().startsWith('data:')?r.continue():r.abort());
            await page.setViewport({width,height:width===320?568:width<600?760:900});
            await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:width===360?'no-preference':'reduce'}]);
            const wait=sel=>page.waitForSelector(sel,{visible:true});
            const click=async sel=>{await wait(sel);await page.click(sel);};
            const confirm=()=>click(layer+' [data-con="continue"]:not(:disabled)');
            try {
                await page.goto(origin);
                await page.waitForFunction(()=>window.ready);
                await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
                await click('[data-settings-hub="general"] [data-value="connections"]');
                await wait('#settings-supabase-btn');
                await capture('general');
                await click('#settings-supabase-btn');
                await wait('[data-project="target"]');
                await click('[data-project="target"]');
                await capture('existing');
                await confirm();
                await wait('[data-pair="A"]');
                assert.equal(calls.filter(b=>b.action==='save_connection').length,0);
                assert.equal(await page.$eval('.sa-connect',el=>el.textContent.includes('Fuera de alcance')),false);
                assert.ok(await page.$('[data-con="continue"]:disabled'));
                await capture('compare');
                await page.select('[data-pair="A"]','B');
                assert.match(await page.$eval('.sc-notice',el=>el.textContent), /recordará 1 equivalencia /);
                await confirm();
                await wait('[data-con="update"]');
                const link=calls.find(b=>b.action==='save_connection');
                assert.equal(link.operacion,'vincular');
                assert.deepEqual(link.cambios.pares,[{origenEmployeeId:'A',saEmployeeId:'B'}]);
                assert.ok(!JSON.stringify(link.cambios).match(/prestamos|sueldos|Anticipo|Fuera de alcance|calendario|Campos|Mateo|Albañil|Carpintero/));
                assert.deepEqual(Object.keys(link.cambios.personal.employees[0]).sort(), ['number','saEmployeeId']);
                await capture('linked');
                await click(layer+' [data-modal-close]');
                await page.waitForSelector('.sa-connect-layer',{hidden:true});
                await click('#settings-supabase-btn');
                await click(layer+' [data-con="update"]');
                await wait('[data-block="salary"]');
                assert.equal(await page.$eval('[data-block="salary"]',el=>el.checked),false);
                await click('[data-block="calendar"]');
                await click('[data-block="salary"]');
                await click('[data-block="loans"]');
                await capture('options');
                await confirm();
                await wait('.sc-list');
                await capture('update');
                const summary=await page.$eval('.sc-list',list=>{
                    const brokenLabels=[...list.querySelectorAll('p')].filter(row=>{
                        const range=document.createRange();
                        range.selectNodeContents(row.firstChild);
                        return range.getClientRects().length>1;
                    }).map(row=>row.firstChild.textContent.trim());
                    return {brokenLabels,text:list.textContent};
                });
                assert.deepEqual(summary.brokenLabels,[],'Etiquetas partidas al revisar cambios a '+width+'px');
                assert.match(summary.text,/14 días desde el 01\/02\/2026 · Pago el 14\/02\/2026/);
                await confirm();
                await wait('[data-con="receive"]');
                const update=calls.filter(b=>b.action==='save_connection').at(-1);
                assert.equal(update.operacion,'actualizar');
                assert.equal(update.cambios.personal.employees.length,2);
                assert.equal(update.cambios.estructura.asignaciones.length,3);
                assert.equal(update.cambios.sueldos.length,2);
                assert.equal(update.cambios.prestamos[0].saldoInteres,320);
                await click('[data-con="receive"]');
                assert.equal(await page.evaluate(()=>Object.keys(window.stateFixture.attendance).length),0);
                await click('[data-rev-fetch]');
                await wait('[data-rev-choice]');
                await capture('attendance');
                await page.type('[data-rev-search]', 'Mateo');
                assert.equal(await page.$$eval('[data-queue] article', rows => rows.length), 1);
                await click('[data-clear]');
                await click('[data-preview-import]');
                await wait('[data-back]');
                await capture('summary');
                await click('[data-back]');
                if (width < 600) {
                    // Guardar lo seguro primero mantiene el resto en la mesa de conciliación.
                    await click('[data-preview-import]');
                    await click('[data-rev-apply]');
                    await page.waitForFunction(()=>document.querySelector('.sa-connect .sc-ok[role=status]')?.textContent.includes('Por decidir 1'));
                    assert.equal(await page.evaluate(()=>window.stateFixture.attendance['A-2026-02-10'].selectedPosition),'p');
                    assert.ok(await page.$('[data-rev-choice]'));
                    assert.ok(await page.$('[data-preview-import]:disabled'));
                }
                const needsJob=await page.$('[data-rev-job][data-position="q"]');
                if(apiFactory===fakeApi)assert.equal(Boolean(needsJob),width===360);
                if (needsJob) {
                    await page.$eval('[data-value="remote"][data-rev-choice]', el => el.scrollIntoView({block:"center"}));
                    await capture("unassigned");
                    await click('[data-mode="remote"]');
                    await capture('split');
                    assert.ok(await page.$('[data-save-edit]:disabled'));
                    await click('[data-cancel-edit]');
                    await click('[data-rev-job][data-position="q"]');
                    await capture('chosen');
                }
                else await click('[data-rev-choice][data-value="remote"]');
                await click('[data-preview-import]');
                await click('[data-rev-apply]');
                await page.waitForFunction(n=>document.querySelector('.sa-connect .sc-ok[role=status]')?.textContent ===
                    'Jornadas guardadas en SA · '+n,{},width<600?1:2);
                assert.equal(calls.filter(b=>b.action==='pull_confirmed_days').length,width<600?3:2);
                assert.deepEqual(await page.evaluate(()=>[
                    window.stateFixture.attendance['A-2026-02-10'].selectedPosition,
                    window.stateFixture.attendance['C-2026-02-11'].hoursWorked
                ]),['q',7]);
                const written = await page.evaluate(async () => (await window.readBack()).map(row =>
                    [row.employeeId, row.date, row.projectId, row.selectedPosition, row.hoursWorked]
                ).sort((a,b) => a[0].localeCompare(b[0])));
                assert.deepEqual(written, [['A','2026-02-10','source','q',8], ['C','2026-02-11','source','p',7]]);
                if(needsJob){
                    // Tras cerrar y liberar el historial, SA vuelve a leer el puesto elegido desde IndexedDB.
                    assert.ok(await page.evaluate(async()=> (await window.readBack()).find(r=>r.employeeId==='A')?.positionReviewKey));
                    await click(layer+' [data-modal-close]');
                    await page.waitForSelector('.sa-connect-layer',{hidden:true});
                    await page.evaluate(()=>window.releaseAttendance());
                    await click('#settings-supabase-btn');
                    await click(layer+' [data-con="receive"]');
                }
                await click('[data-rev-fetch]');
                await wait('[data-rev-results] .sc-stats');
                const counts=await page.$$eval('[data-rev-results] .sc-stats strong',els=>els.map(el=>el.textContent));
                assert.deepEqual(counts,['0','0','2'],'La misma consulta debe reconocer ambas jornadas ya conciliadas');
                assert.ok(await page.$('[data-preview-import]:disabled'));
                assert.deepEqual(errors,[]);
                console.log('OK · vincular, reabrir, actualizar e importar · '+width+'px');
            } catch(error) {
                console.error(await page.evaluate(()=>document.querySelector('.sa-connect')?.innerText || window.notice || document.body.innerText.slice(0,310)));
                if(screenshots)await page.screenshot({path:path.join(screenshots,width+'-error.png')});
                throw error;
            } finally { await ctx.close(); }
        }
    } finally { await browser?.close(); server.close(); }
}
module.exports={run};
if(require.main===module)run({screenshots:process.env.SA_TEST_SHOTS}).catch(error=>{console.error(error);process.exitCode=1;});
