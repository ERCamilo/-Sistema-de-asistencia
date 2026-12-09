#!/usr/bin/env node
// Run 5: arranque real, fixture local, CPU 4×, persistencia y WCAG AA.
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

async function openApp(browser, origin, { width, height }) {
    const page = await browser.newPage();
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
    await page.goto(origin + '/design.md');
    await page.evaluate(async () => {
        localStorage.setItem('onboardingCompleted', 'true');
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        await db.init();
        await db.update('settings', { key: 'app', companyName: 'Prueba Navegación', regularHoursPerDay: 8, schemaVersion: 3, legacyNavigation: true, newBottomNav: false });
        await db.update('positions', { id: 'pos-1', name: 'Ayudante', active: true, hourlyRate: 100 });
        for (let i = 1; i <= 140; i++) {
            await db.update('employees', { id: 'emp-' + i, number: String(i), name: 'Persona ' + i, active: true, positions: ['pos-1'], loans: [] });
        }
    });
    await page.goto(origin + '/index.html', { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForFunction(() => window.App?.state?.isDataLoaded && document.querySelector('#emp-row-emp-1'), { timeout: 30000 });
    await sleep(300);
    return { page, errors };
}

const percentile = (data, p) => data.slice().sort((a, b) => a-b)[Math.min(data.length-1, Math.ceil(data.length*p)-1)];
const summary = data => ({ samples: data.length, median: percentile(data,.5), p95: percentile(data,.95), max: Math.max(...data) });

async function checks(page, mode, avoidDate = null) {
    await page.evaluate(view => window.changeViewMode(view), mode);
    await page.waitForSelector(mode === 'day' ? '#day-view-list-parent' : '.week-view-table');
    await new Promise(resolve => setTimeout(resolve, 650));
    return page.evaluate(async (view, excludedDate) => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        const { getDayHours } = await import('/js/modules/ui/AttendanceUI.js');
        const isDay = view === 'day';
        const rows = [...document.querySelectorAll(isDay ? '[id^="emp-row-"]' : '[id^="week-row-"]')];
        const target = rows.slice(0, 24);
        const sentinel = rows.at(-1);
        const results = [];
        for (const row of target) {
            const cell = isDay ? row.querySelector('.check-input') :
                [...row.querySelectorAll('.week-check-wrapper')].find(el => el.dataset.dateKey !== excludedDate);
            if (!cell) throw new Error('Missing distinct attendance date');
            const employeeId = row.id.replace(isDay ? 'emp-row-' : 'week-row-', '');
            const date = isDay ? getDateKey(window.App.state.selectedDate) : cell.dataset.dateKey;
            const expected = { employeeId, date, hoursWorked: getDayHours(date), present: true };
            if (window.App.state.attendance[employeeId + '-' + date]?.present) throw new Error('Fixture already marked');
            const start = performance.now();
            cell.click();
            const elapsed = performance.now() - start;
            const marked = isDay ? cell.checked : Boolean(cell.querySelector('.hours-badge'));
            results.push({ elapsed, marked, expected, reused: document.getElementById(sentinel.id) === sentinel });
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        return { employees: rows.length, results };
    }, mode, avoidDate);
}

async function measureScroll(page, cdp, mode) {
    // Separar el scroll de la animación de contadores y la última escritura local.
    await sleep(1050);
    const point = await page.evaluate(view => {
        const weekly = view === 'week' ? document.querySelector('.sticky-table-container') : null;
        const scroller = weekly?.scrollHeight > weekly?.clientHeight ? weekly : window;
        scroller.scrollTo(0, 0);
        const bounds = (weekly || document.querySelector('#day-view-list-parent')).getBoundingClientRect();
        const probe = { scroller, frame: null, times: [] };
        function trackFrame(now) {
            probe.times.push(now);
            probe.frame = requestAnimationFrame(trackFrame);
        }
        probe.frame = requestAnimationFrame(trackFrame);
        window.run05ScrollProbe = probe;
        return { x: Math.round(bounds.left + Math.min(bounds.width / 2, 240)),
            y: Math.round(Math.max(200, Math.min(700, bounds.top + 150))) };
    }, mode);
    await cdp.send('Input.synthesizeScrollGesture', {
        ...point, yDistance: -2800, speed: 1250, preventFling: true, gestureSourceType: 'mouse'
    });
    return page.evaluate(() => {
        const { scroller, frame, times } = window.run05ScrollProbe;
        cancelAnimationFrame(frame);
        delete window.run05ScrollProbe;
        const scrollDistance = scroller === window ? window.scrollY : scroller.scrollTop;
        scroller.scrollTo(0, 0);
        return { scrollDistance, frames: times.slice(1).map((now, index) => now - times[index]) };
    });
}

async function audit(page, mode) {
    await page.evaluate(view => window.changeViewMode(view), mode);
    await page.waitForSelector(mode === 'day' ? '#day-view-list-parent' : '.week-view-table');
    const cases = [];
    for (const width of [320, 390, 1440]) {
        await page.setViewport({ width, height: 844, isMobile: false, hasTouch: false });
        for (const scale of [100,200]) {
            const result = await page.evaluate(async zoom => {
                document.documentElement.style.fontSize = zoom + '%';
                const selectors = ['header.header', '.app-sidebar', '.bottom-nav', 'main.main-content'].filter(s => document.querySelector(s));
                const result = await window.axe.run({ include: selectors }, {
                    runOnly: { type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa'] }
                });
                return { violations:result.violations.map(v => ({ id:v.id, count:v.nodes.length, first:v.nodes.slice(0,20).map(n => ({ target:n.target, detail:n.failureSummary })) })), overflow:document.documentElement.scrollWidth > innerWidth + 1,
                overflows: [...document.querySelectorAll('main *')].filter(node => {
                    if (node.closest('.week-view-table')) return false;
                    const rect = node.getBoundingClientRect();
                    return rect.right > innerWidth + 2 && rect.width > 5;
                }).slice(0, 12).map(node => node.className) };
            }, scale);
            cases.push({ mode, width, scale, ...result });
            console.log('AXE', mode, width, scale, JSON.stringify(result));
        }
    }
    return cases;
}

async function auditDetailHours(page) {
    await page.setViewport({ width: 1440, height: 844, isMobile: false, hasTouch: false });
    await page.evaluate(() => {
        document.documentElement.style.fontSize = '100%';
        window.scrollTo(0, 0);
        window.changeViewMode('day');
    });
    const selector = '.attendance-detail [data-arg="hours"]';
    await page.waitForSelector(selector);
    await page.$eval(selector, button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForFunction(target => {
        const button = document.querySelector(target);
        const box = button?.getBoundingClientRect();
        return box && button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }, {}, selector);
    await page.locator(selector).click();
    await page.waitForSelector('.detail-hours-editor');
    const cases = [];
    for (const scale of [100, 200]) {
        const result = await page.evaluate(async zoom => {
            document.documentElement.style.fontSize = zoom + '%';
            const result = await window.axe.run('.attendance-detail', {
                runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] }
            });
            return { violations: result.violations.map(item => ({
                id: item.id, targets: item.nodes.map(node => node.target)
            })), overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        }, scale);
        cases.push(result);
        console.log('AXE hours', 1440, scale, JSON.stringify(result));
    }
    return cases;
}

(async () => {
    const server = await serve();
    const browser = await require('puppeteer-core').launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', headless:true, args:['--no-sandbox','--disable-dev-shm-usage'] });
    try {
        const { page, errors } = await openApp(browser, 'http://127.0.0.1:' + server.address().port, {width:1440,height:844,standalone:false});
        const cdp = await page.createCDPSession();
        await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
        console.log('BOOT', await page.evaluate(() => ({ settings: Object.hasOwn(window.App.state.settings,'legacyNavigation'), employees:window.App.state.employees.length, sidebar:!!document.querySelector('.app-sidebar'), panel:!!document.querySelector('.attendance-detail:not([data-error])'), setViewMode: typeof window.changeViewMode })));
        const expectedMarks = [];
        for (const mode of process.env.RUN05_AXE_ONLY ? [] : ['day','week']) {
            const result = { ...await checks(page, mode, expectedMarks[0]?.date), ...await measureScroll(page, cdp, mode) };
            assert.ok(result.employees > 100, 'El benchmark necesita más de 100 empleados');
            assert.ok(result.results.every(item => item.marked && item.reused), 'El check conserva las otras filas');
            assert.ok(result.scrollDistance > 200, 'El benchmark desplaza la lista real');

            expectedMarks.push(...result.results.map(item => item.expected));
            const handlers = summary(result.results.map(x=> x.elapsed));
            const frames = summary(result.frames);
            if (process.env.RUN05_STRICT_PERF === '1') {
                assert.ok(handlers.p95 < 16, mode + ': p95 check >=16 ms: ' + handlers.p95);
                assert.ok(frames.median <= 17.5, mode + ': median scroll below ~60 FPS: ' + frames.median + ' ms/frame');
            }
            console.log('BENCH', mode, JSON.stringify({ employees:result.employees, handlers:summary(result.results.map(x=> x.elapsed)), marked:result.results.filter(x=>x.marked).length, stableRows:result.results.filter(x=>x.reused).length, frames:summary(result.frames), scrollDistance:result.scrollDistance }));
        }
        await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
        if (!process.env.RUN05_AXE_ONLY) {
            await new Promise(resolve => setTimeout(resolve, 500));
            await page.reload({ waitUntil: 'networkidle2' });
            await page.waitForFunction(() => window.App?.state?.isDataLoaded === true);
            assert.equal(expectedMarks.length, 48);
            const ids = expectedMarks.map(record => record.employeeId + '-' + record.date);
            assert.equal(new Set(ids).size, 48, '48 claves únicas: empleado/fecha');
            const persisted = await page.evaluate(() => Object.values(window.App.state.attendance)
                .filter(record => record.present && record.deletedAt == null)
                .map(({employeeId,date,hoursWorked,present}) => ({employeeId,date,hoursWorked,present})));
            const byKey = list => list.slice().sort((a,b) => (a.employeeId+'-'+a.date).localeCompare(b.employeeId+'-'+b.date));
            assert.deepEqual(byKey(persisted), byKey(expectedMarks), 'Las 48 marcas exactas sobreviven, sin extras ni pérdidas');
            console.log('PERSISTED_EXACT', persisted.length);
        }
        await page.addScriptTag({ url: 'http://127.0.0.1:' + server.address().port + '/node_modules/axe-core/axe.min.js' });
        await page.waitForFunction(() => window.axe?.run);
        await page.evaluate(() => {
            window.stateManager.setState({ employees: window.App.state.employees.slice(0, 8) });
        });
        const results = [...await audit(page, 'day'), ...await audit(page, 'week'), ...await auditDetailHours(page)];
        assert.ok(results.every(item => item.violations.length === 0), 'Shell y Asistencia deben pasar axe-core AA');
        assert.ok(results.every(item => !item.overflow), 'La página debe contener el texto al 200 %');
        assert.deepEqual(errors, [], 'Errores del navegador');
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error=>{ console.error(error); process.exit(1); });
