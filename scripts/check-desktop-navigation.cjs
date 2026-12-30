#!/usr/bin/env node
/**
 * Verificación en Chromium de la navegación real de escritorio y móvil.
 * CHROMIUM_PATH=/snap/bin/chromium node scripts/check-desktop-navigation.cjs
 * Sirve SA en localhost con datos sintéticos; no usa Firebase real.
 * Valida el umbral de 1024px, rail de 72px y menú de 256px, persistencia,
 * rutas, teclado y movimiento reducido.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');

function serve() {
    const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.md': 'text/plain' };
    const server = http.createServer((req, res) => {
        const file = path.resolve(ROOT, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
        if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403).end(); return; }
        fs.readFile(file, (err, data) => {
            if (err) { res.writeHead(404).end(); return; }
            res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
            res.end(data);
        });
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function openApp(browser, origin, { width, height, standalone }) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', req => {
        const host = new URL(req.url()).hostname;
        const blocked = ['googleapis.com', 'firebaseio.com', 'cloudfunctions.net', 'firebaseapp.com', 'supabase.co']
            .some(suffix => host.endsWith(suffix)) || host.includes('n8n');
        if (blocked) req.abort(); else req.continue();
    });
    await page.setViewport({ width, height, isMobile: width < 600, hasTouch: width < 600 });
    if (standalone) {
        await page.evaluateOnNewDocument(() => {
            const original = window.matchMedia.bind(window);
            window.matchMedia = query => (/display-mode:\s*standalone/.test(query)
                ? { matches: true, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }
                : original(query));
        });
    }
    await page.goto(origin + '/design.md');
    await page.evaluate(async () => {
        localStorage.setItem('onboardingCompleted', 'true');
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        await db.init();
        await db.update('settings', { key: 'app', companyName: 'Prueba Navegación', regularHoursPerDay: 8, schemaVersion: 3, legacyNavigation: false });
        await db.update('positions', { id: 'pos-1', name: 'Ayudante', active: true, hourlyRate: 100 });
        for (const i of [1, 2]) {
            await db.update('employees', { id: 'emp-' + i, number: String(i), name: 'Persona ' + i, active: true, positions: ['pos-1'], loans: [] });
        }
    });
    await page.goto(origin + '/index.html', { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForFunction(() => window.appHistory && window.appHistory.current && window.App?.state, { timeout: 30000 });
    await sleep(300);
    return { context, page, errors };
}


async function check(browser, origin, width) {
    const { context, page, errors } = await openApp(browser, origin, { width, height: 844, standalone:false });
    const sel = '.app-sidebar';
    await page.waitForSelector(sel);
    const visible = await page.$eval(sel, e=>getComputedStyle(e).display !== 'none');
    assert.equal(visible, width >= 1024);
    assert.equal(await page.$eval('.bottom-nav', e=>getComputedStyle(e).display !== 'none'),width<1024);
    if(width<1024) {
        assert.equal(await page.evaluate(()=>parseFloat(getComputedStyle(document.body).paddingLeft)||0),0);
    } else {
        const box = () => page.$eval(sel,e=>({width:Math.round(e.getBoundingClientRect().width),padding:Math.round(parseFloat(getComputedStyle(document.body).paddingLeft))}));
        assert.deepEqual(await box(),{width:256,padding:256});
        await page.waitForFunction(() => document.querySelector('.sidebar-rail-brand img')?.naturalWidth > 0);
        assert.equal(await page.$eval('.sidebar-rail-brand img',e=>e.getAttribute('src')),'icon.svg');
        assert.equal(await page.$('.sidebar-brand-box'),null);
        const favorite = id => sel+' [data-dnav-frequent="'+id+'"]';
        assert.equal(await page.$eval('.sidebar-frequent-hint',e=>e.textContent),'Sugeridas');
        assert.equal(await page.$$eval('[data-dnav-frequent]',els=>els.length),3);
        assert.equal(await page.$$eval('[data-dnav-frequent]',els=>els.every(e=>e.getBoundingClientRect().height>=44&&e.getBoundingClientRect().width>=44)),true);
        const pin = id => sel+' [data-dnav-shortcuts] [data-dnav-pin="'+id+'"]';
        await page.focus(pin('employees')); await page.keyboard.press('Enter');
        await page.waitForSelector('[data-dnav-pinned="employees"]',{visible:true});
        assert.equal(await page.$$eval('[data-dnav-frequent]',els=>els.length),0);
        assert.equal(await page.evaluate(()=>window.App.state.activeTab),'attendance');
        assert.equal(await page.$eval(pin('employees'),e=>e.getAttribute('aria-pressed')),'true');
        assert.equal(await page.$eval(pin('employees'),e=>e.getBoundingClientRect().width>=24&&e.getBoundingClientRect().width<=32&&e.getBoundingClientRect().height>=44),true);
        await page.click(pin('employees'));
        await page.waitForSelector(favorite('employees'),{visible:true});
        assert.equal(await page.$('[data-dnav-pinned="employees"]'),null);
        assert.equal(await page.$$eval('[data-dnav-frequent]',els=>els.length),3);
        const group = id=>sel+' [data-dnav-section="'+id+'"]';
        const item = id=>sel+' [data-dnav-item="'+id+'"]';
        assert.equal(await page.$eval(item('attendance-day'), e=>e.getAttribute('aria-current')),'page');
        assert.equal(await page.$eval(group('personal'),e=>e.getBoundingClientRect().height>=44),true);
        await page.click(group('personal'));await sleep(300);
        assert.equal(await page.$eval(group('personal'),e=>e.getAttribute('aria-expanded')),'true');
        await page.click(item('employees'));
        await page.waitForFunction(()=>window.App.state.activeTab==='employees');
        await page.waitForFunction(()=>document.querySelector('[data-dnav-item="employees"]')?.getAttribute('aria-current')==='page');
        await page.waitForFunction(()=>document.querySelector('[data-dnav-frequent="employees"]')?.getAttribute('aria-current')==='page');
        const beforeRerender = await page.evaluate(()=>localStorage.getItem('sa.desktopNav.usage.v1'));
        await page.evaluate(()=>window.render());await sleep(250);
        assert.equal(await page.evaluate(()=>localStorage.getItem('sa.desktopNav.usage.v1')),beforeRerender);
        await page.click(pin('employees'));
        await page.waitForSelector('[data-dnav-pinned="employees"]',{visible:true});
        await page.click(sel+' [data-dnav-toggle]');await sleep(350);
        assert.deepEqual(await box(),{width:72,padding:72});
        await page.reload({waitUntil:'networkidle2'});await page.waitForSelector(sel+'[data-compact]',{visible:true});
        assert.deepEqual(await box(),{width:72,padding:72});
        await page.click(group('asistencia'));await sleep(350);
        assert.deepEqual(await box(),{width:256,padding:256});
        assert.equal(await page.$eval(group('asistencia'),e=>e.getAttribute('aria-expanded')),'true');
        await page.focus(item('attendance-week')); await page.keyboard.press('Enter');
        await page.waitForFunction(()=>window.App.state.activeTab==='attendance'&&window.App.state.viewMode==='week');
        await page.waitForFunction(()=>document.querySelector('[data-dnav-item="attendance-week"]')?.getAttribute('aria-current')==='page');
        await page.waitForSelector('[data-dnav-pinned="employees"]',{visible:true});
        assert.equal(await page.$$eval('[data-dnav-frequent]',els=>els.length),0);
        await page.click('[data-dnav-pinned="employees"]');
        await page.waitForFunction(()=>window.App.state.activeTab==='employees');
        await page.waitForFunction(()=>document.querySelector('[data-dnav-pinned="employees"]')?.getAttribute('aria-current')==='page');
        await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
        assert.equal(await page.$eval(sel,e=>getComputedStyle(e).transitionDuration),'0s');
        if (process.env.SIDEBAR_SCREENSHOTS) await page.screenshot({path:path.join(process.env.SIDEBAR_SCREENSHOTS,'sa-desktop-nav-'+width+'.png')});
    }
    assert.deepEqual(errors,[]);
    await context.close();
    console.log('PASS '+width+'px: responsive, sidebar visibility'+(width>=1024?', routes, logo, pinned/frequent shortcuts, keyboard, compact persistence, reduced motion':''));
}
(async()=>{
 const {default: puppeteer}=await import('puppeteer-core');
 const server=await serve(), origin='http://127.0.0.1:'+server.address().port;
 const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/snap/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{for(const w of [320,390,768,1024,1440]) await check(browser,origin,w);}finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
