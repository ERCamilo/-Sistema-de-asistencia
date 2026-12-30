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
    const point = await page.evaluate(async view => {
        const list = document.querySelector(view === 'week' ? '.sticky-table-container' : '#day-view-list');
        const internal = list && getComputedStyle(list).overflowY === 'auto' && list.scrollHeight > list.clientHeight;
        const scroller = internal ? list : window;
        if (internal && view === 'day') list.scrollIntoView({ block: 'start', behavior: 'instant' });
        scroller.scrollTo({top: 0, left: 0, behavior: 'instant'});
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const bounds = list.getBoundingClientRect();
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
        scroller.scrollTo({top: 0, left: 0, behavior: 'instant'});
        if (scroller !== window) window.scrollTo({top: 0, behavior: 'instant'});
        return { scrollDistance, frames: times.slice(1).map((now, index) => now - times[index]) };
    });
}

async function checkRapidAttendance(page) {
    await page.evaluate(() => window.changeViewMode('day'));
    await page.waitForSelector('#emp-row-emp-139 .check-input');
    const { keys, second } = await page.evaluate(async () => {
        const { getDateKey, parseDate, DateUtils } = await import('/js/modules/utils/DateUtils.js');
        const state = window.App.state;
        const first = getDateKey(state.selectedDate);
        const second = getDateKey(DateUtils.addDays(parseDate(first), 1));
        const firstInput = document.querySelector('#emp-row-emp-139 .check-input');
        const { setDayHours } = await import('/js/modules/ui/AttendanceHandlers.js');
        setDayHours(0);
        firstInput.click();
        firstInput.click();
        if (!firstInput.checked || !state.attendance['emp-139-' + first]?.present || !state.contextMenu) {
            throw new Error('Doble clic diario: ' + JSON.stringify({ checked: firstInput.checked,
                connected: firstInput.isConnected, present: state.attendance['emp-139-' + first]?.present,
                menu: state.contextMenu?.type }));
        }
        const secondInput = document.querySelector('#emp-row-emp-140 .check-input');
        secondInput.click();
        if (!secondInput.checked) throw new Error('El segundo clic rápido no se reflejó en el DOM');
        window.changeDate(1);
        return { second, keys: ['emp-139-' + first, 'emp-140-' + first, 'emp-139-' + second] };
    });
    await page.waitForFunction(async date => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        const input = document.querySelector('#emp-row-emp-139 .check-input');
        return getDateKey(window.App.state.selectedDate) === date && input?.checked === false;
    }, {}, second);
    await page.$eval('#emp-row-emp-139 .check-input', input => {
        input.focus({ preventScroll: true });
        input.click();
        if (document.activeElement !== input) throw new Error('El parche del check movió el foco');
    });
    await page.waitForFunction(key => window.App.state.attendance[key]?.present, {}, keys[2]);
    await page.evaluate(() => {
        const input = document.querySelector('#emp-row-emp-139 .check-input');
        input.click();
    });
    await page.waitForSelector('[data-app-fn="removeAttendance"]');
    await page.$eval('[data-app-fn="removeAttendance"]', button => button.click());
    await page.waitForFunction(key => window.App.state.attendance[key]?.deletedAt != null
        && !document.querySelector('#emp-row-emp-139 .check-input').checked, {}, keys[2]);
    await page.waitForSelector('#undo-toast.visible .undo-toast-btn');
    await page.$eval('#undo-toast.visible .undo-toast-btn', button => button.click());
    await page.waitForFunction(async ([first, fast, restored]) => {
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const records = await Promise.all([first, fast, restored].map(key => db.get('attendance', key)));
        return records.every(record => record?.present && record.deletedAt == null)
            && records.slice(0, 2).every(record => record.hoursWorked === 0)
            && document.querySelector('#emp-row-emp-139 .check-input').checked;
    }, {}, keys);
    console.log('RAPID_UNDO_EXACT', keys.length);
}

async function checkDailyScrollControls(page) {
    await page.evaluate(() => {
        window.changeViewMode('day');
        window.stateManager.setState({ settings: { ...window.App.state.settings, scrollTopButton: true } });
    });
    await page.waitForSelector('#day-view-list');
    await page.waitForFunction(() => document.getElementById('backToTop')?.hidden === false);
    await page.focus('#day-view-list');
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
        const list = document.getElementById('day-view-list');
        return list.scrollTop > 400 && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 2
            && document.getElementById('backToTop').classList.contains('visible');
    });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.focus('#backToTop');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('day-view-list').scrollTop === 0
        && window.scrollY === 0 && document.getElementById('backToTop').tabIndex === -1);
    await page.emulateMediaFeatures([]);
    console.log('DAILY_SCROLL_CONTROLS_PASS');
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
                const weekly = document.querySelector('#week-view-list');
                if (weekly && weekly.scrollWidth > weekly.clientWidth + 1) {
                    const column = weekly.querySelector('tbody .sticky-column');
                    if (getComputedStyle(column).position !== 'sticky') {
                        throw new Error('La columna de empleados debe quedar fija si la tabla desborda');
                    }
                }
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

async function benchmark(page, iteration, perfFailures) {
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const expectedMarks = [];
    try {
        for (const mode of ['day', 'week']) {
            const { employees, results } = await checks(page, mode, expectedMarks[0]?.date);
            const { frames, scrollDistance } = await measureScroll(page, cdp, mode);
            assert.equal(employees, 140, 'El benchmark usa el padrón completo');
            assert.ok(frames.length >= 2, 'Chromium devolvió muestras de desplazamiento');
            assert.ok(results.every(item => item.marked && item.reused), 'El check conserva las otras filas');
            assert.ok(scrollDistance > 200, 'El benchmark desplaza la lista real');
            expectedMarks.push(...results.map(item => item.expected));
            const handlerStats = summary(results.map(item => item.elapsed));
            const frameStats = summary(frames);
            console.log('BENCH', mode, iteration, JSON.stringify({
                employees, handlers: handlerStats, frames: frameStats, scrollDistance
            }));
            if (frameStats.median > 17.5) perfFailures.push(mode + ' #' + iteration + ': ' + frameStats.median + ' ms/frame');
            if (handlerStats.p95 >= 16) perfFailures.push(mode + ' #' + iteration + ': p95 check ' + handlerStats.p95 + ' ms');
        }
        return expectedMarks;
    } finally {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        await cdp.detach();
    }
}

// A render must not enqueue another render just by reading attendance.
// Exercise real UI with marked records (an empty fixture hides the defect).
async function checkIdleAttendanceRenders(page) {
    await page.evaluate(async () => {
        const { eventBus } = await import('/js/modules/core/Events.js');
        window.run05IdleRenders = 0;
        eventBus.on('render:complete', () => window.run05IdleRenders++);
    });
    const modes = [
        ['day', 'relaxed', 1], ['day', 'compact', 1],
        ['day', 'relaxed', 2], ['day', 'compact', 2], ['week', 'relaxed', 1]
    ];
    for (const [mode, size, columns] of modes) {
        await page.evaluate(async ({mode, size, columns}) => {
            window.changeViewMode(mode);
            if (mode === 'day') {
                window.setAttendanceCardSize(size);
                window.setAttendanceListColumns(columns);
            }
            window.scrollTo({top: 0, left: 0, behavior: 'instant'});
        }, {mode, size, columns});
        await page.waitForFunction(({mode,size,columns}) => {
            if (mode === 'week') return !!document.querySelector('#week-view-list');
            const list = document.querySelector('#day-view-list');
            return list?.classList.contains('employee-list-cols-' + columns)
                && list.querySelector('.employee-row')?.classList.contains('employee-row-compact') === (size === 'compact');
        }, {}, {mode,size,columns});
        // Let the undo notification, saves and view-switch work finish.
        await sleep(6500);
        const before = await page.evaluate(() => ({
            count: window.run05IdleRenders,
            records: Object.values(window.App.state.attendance).filter(r => r.present).length
        }));
        assert.ok(before.records >= 24, 'Regression fixture needs actual attendance');
        await sleep(2500);
        const after = await page.evaluate(() => window.run05IdleRenders);
        assert.equal(after - before.count, 0, mode + '/' + size + '/' + columns + ': render loop in idle');
        console.log('IDLE_RENDER_PASS', mode, size, columns);
    }
}

async function persistAndCheck(page, expectedMarks) {
    await sleep(500);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => window.App?.state?.isDataLoaded === true);
    assert.equal(expectedMarks.length, 48);
    const keys = expectedMarks.map(record => record.employeeId + '-' + record.date);
    assert.equal(new Set(keys).size, 48, '48 claves únicas: empleado/fecha');
    const persisted = await page.evaluate(() => Object.entries(window.App.state.attendance)
        .map(([key, { employeeId, date, hoursWorked, present }]) => [key, { employeeId, date, hoursWorked, present }]));
    assert.deepEqual(Object.fromEntries(persisted),
        Object.fromEntries(expectedMarks.map((record, index) => [keys[index], record])),
        'Las 48 marcas exactas sobreviven, sin extras ni pérdidas');
    console.log('PERSISTED_EXACT', persisted.length);
    await checkRapidAttendance(page);
}

(async () => {
    const server = await serve();
    const browser = await require('puppeteer-core').launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', headless:true, args:['--no-sandbox','--disable-dev-shm-usage'] });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const viewport = { width: 1440, height: 844 };
    try {
        const { page, errors } = await openApp(browser, origin, viewport);
        const perfFailures = [];
        if (process.env.RUN05_IDLE_ONLY === '1') {
            const daily = await checks(page, 'day');
            assert.equal(daily.employees, 140);
            assert.ok(daily.results.every(r => r.marked));
            await checks(page, 'week', daily.results[0].expected.date);
            await checkIdleAttendanceRenders(page);
            assert.deepEqual(errors, [], 'Errores del navegador');
            return;
        }
        if (!process.env.RUN05_AXE_ONLY) {
            const expectedMarks = await benchmark(page, 1, perfFailures);
            await checkIdleAttendanceRenders(page);
            for (const iteration of [2, 3]) {
                const context = await browser.createBrowserContext();
                try {
                    const repeat = await openApp(context, origin, viewport);
                    await benchmark(repeat.page, iteration, perfFailures);
                    assert.deepEqual(repeat.errors, [], 'Errores del navegador en la repetición');
                } finally {
                    await context.close();
                }
            }
            await persistAndCheck(page, expectedMarks);
            await checkDailyScrollControls(page);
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
        if (process.env.RUN05_STRICT_PERF === '1') assert.deepEqual(perfFailures, [], 'Meta de rendimiento');
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error=>{ console.error(error); process.exit(1); });
