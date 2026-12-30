#!/usr/bin/env node
// S9: fixture local de 560 empleados, navegación, persistencia y axe-core.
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
        if (blocked) req.abort();
        else req.continue();
    });
    await page.setViewport({ width, height, isMobile: width < 600, hasTouch: width < 600 });
    await page.goto(origin + '/design.md');
    await page.evaluate(async (employeeCount) => {
        localStorage.setItem('onboardingCompleted', 'true');
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        await db.init();
        await db.update('settings', { key: 'app', companyName: 'Prueba Navegación', regularHoursPerDay: 8, schemaVersion: 3, legacyNavigation: true, newBottomNav: false });
        await db.update('positions', { id: 'pos-1', name: 'Ayudante', active: true, hourlyRate: 100 });
        for (let i = 1; i <= employeeCount; i++) {
            await db.update('employees', { id: 'emp-' + i, number: String(i), name: 'Persona ' + i, active: true, positions: ['pos-1'], loans: [] });
        }
    }, 560);
    await page.goto(origin + '/index.html', { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForFunction(() => window.App?.state?.isDataLoaded && document.querySelector('#emp-row-emp-1'), { timeout: 30000 });
    await sleep(300);
    return { page, errors };
}

const snapshot = page => page.evaluate(() => {
    const list = document.getElementById('day-view-list');
    const rows = [...list.querySelectorAll('.employee-row')];
    return { virtual: list.classList.contains('att-virtual-list'), count: rows.length,
        first: rows[0]?.id, last: rows.at(-1)?.id };
});

async function scrollList(page, bottom) {
    await page.evaluate(end => {
        const list = document.getElementById('day-view-list');
        list.scrollTop = end ? list.scrollHeight : 0;
    }, bottom);
    await page.waitForSelector(bottom ? '#emp-row-emp-560' : '#emp-row-emp-1');
}

async function checkPointerAndFilters(page) {
    await page.evaluate(() => window.setAttendanceListColumns(2));
    await page.waitForSelector('.att-virtual-list');
    assert.ok((await snapshot(page)).count < 100);
    await page.click('#emp-row-emp-1 .check-box');
    await sleep(1200);
    await scrollList(page, true);
    assert.equal((await snapshot(page)).virtual, true);
    console.log('POINTER_SCROLL_PASS');
    await scrollList(page, false);
    await page.evaluate(() => document.querySelector('#emp-row-emp-1 .check-input').click());
    const remove = '[data-app-fn="removeAttendance"][data-arg="emp-1"]';
    await page.waitForSelector(remove);
    await page.$eval(remove, button => button.click());
    await sleep(1500);
    await page.evaluate(() => window.setSearchFilter('560'));
    await page.waitForFunction(() => document.querySelector('#emp-row-emp-560')
        && document.querySelectorAll('#day-view-list .employee-row').length === 1);
    console.log('SEARCH_PASS', await snapshot(page));
    await page.evaluate(() => window.setSearchFilter(''));
    await page.waitForSelector('.att-virtual-list');
    await scrollList(page, true);
    await page.$eval('#emp-row-emp-560 .check-input', input => input.click());
    await sleep(1700);
    await page.evaluate(() => window.setEmployeeFilter('present'));
    await page.waitForFunction(() => document.querySelectorAll('#day-view-list .employee-row').length === 1
        && document.querySelector('#emp-row-emp-560'));
    console.log('FILTER_PASS', await snapshot(page));
    await page.evaluate(() => window.setEmployeeFilter(null));
    await page.waitForSelector('.att-virtual-list');
}

async function auditS9Mode(page, origin, mode, width) {
    if (!await page.evaluate(() => Boolean(window.axe))) {
        await page.addScriptTag({ url: origin + '/node_modules/axe-core/axe.min.js' });
    }
    for (const scale of [100, 200]) {
        const result = await page.evaluate(async zoom => {
            document.documentElement.style.fontSize = zoom + '%';
            window.scrollTo(0, 0);
            document.getElementById('day-view-list').scrollTop = 0;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const list = document.getElementById('day-view-list');
            const toggle = document.querySelector('.att-virtual-toggle');
            const selectors = ['#day-view-list-parent', ...(toggle ? ['.att-virtual-toggle'] : [])];
            const audit = await axe.run({ include: selectors }, {
                runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] }
            });
            return {
                violations: audit.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })),
                overflow: document.documentElement.scrollWidth > innerWidth + 1,
                virtual: list.classList.contains('att-virtual-list'),
                count: list.querySelectorAll('.employee-row').length,
                toggle: toggle ? { label: toggle.textContent.trim(), controls: toggle.getAttribute('aria-controls'), pressed: toggle.hasAttribute('aria-pressed') } : null
            };
        }, scale);
        console.log('AXE_S9', mode, width, scale, JSON.stringify(result));
        assert.deepEqual(result.violations, []);
        assert.equal(result.overflow, false);
        assert.equal(result.virtual, mode === 'virtual');
        assert.ok(mode === 'virtual' ? result.count < 100 : result.count === 560);
        if (width === 1440) {
            assert.deepEqual(result.toggle, { label: mode === 'virtual' ? 'Mostrar lista completa' : 'Activar lista optimizada', controls: 'day-view-list', pressed: false });
        } else assert.equal(result.toggle, null);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '100%'; });
}

async function checkAccess(page, origin) {
    await scrollList(page, false);
    await page.evaluate(async () => {
        const { revealVirtualAttendanceEmployee } = await import('/js/modules/ui/AttendanceUI.js');
        revealVirtualAttendanceEmployee('emp-560');
    });
    await page.waitForSelector('#emp-row-emp-560');
    assert.equal((await snapshot(page)).count, 560);
    console.log('VOICE_REVEAL_PASS');
    await page.$eval('.att-virtual-toggle', button => button.click());
    await page.waitForSelector('.att-virtual-list');
    await auditS9Mode(page, origin, 'virtual', 1440);
    const toggle = () => page.$eval('.att-virtual-toggle', button => button.click());
    const full = () => page.waitForFunction(() => document.querySelectorAll('#day-view-list .employee-row').length === 560);
    await toggle();
    await full();
    console.log('FULL_PASS');
    await auditS9Mode(page, origin, 'full', 1440);
    await toggle();
    await page.waitForSelector('.att-virtual-list');
    await page.$eval('#day-view-list', list => list.focus());
    await page.keyboard.press('Tab');
    await full();
    console.log('KEYBOARD_PASS');
    await toggle();
    await page.waitForSelector('.att-virtual-list');
    for (const width of [320, 390]) {
        await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true });
        await full();
        await auditS9Mode(page, origin, 'full', width);
    }
    console.log('MOBILE_FALLBACK', await snapshot(page));
}

async function checkPersistenceAndBulk(page) {
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => window.App?.state?.isDataLoaded);
    const persisted = await page.evaluate(async () => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        return window.App.state.attendance['emp-560-' + getDateKey(window.App.state.selectedDate)]?.present;
    });
    assert.equal(persisted, true);
    console.log('RELOAD_PASS');
    await page.setViewport({ width: 1440, height: 844, isMobile: false, hasTouch: false });
    await page.evaluate(() => window.setAttendanceListColumns(2));
    await page.waitForSelector('.att-virtual-list');
    await page.evaluate(() => window.markVisibleEmployeesPresent());
    await page.waitForFunction(async () => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        const date = getDateKey(window.App.state.selectedDate);
        return window.App.state.employees.every(e => window.App.state.attendance[e.id + '-' + date]?.present);
    });
    assert.ok((await snapshot(page)).count < 100);
    console.log('BULK_560_PASS');
}

(async () => {
    const server = await serve();
    const browser = await require('puppeteer-core').launch({
        executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome',
        headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        const { page, errors } = await openApp(browser, origin, { width: 1440, height: 844 });
        const cdp = await page.createCDPSession();
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await checkPointerAndFilters(page);
        await checkAccess(page, origin);
        await checkPersistenceAndBulk(page);
        assert.deepEqual(errors, []);
        console.log('ERRORS', JSON.stringify(errors));
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
