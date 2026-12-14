#!/usr/bin/env node
// Run 5: full-page accessibility, floating controls and date navigation.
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

async function openApp(browser, origin, { width, height, count = 140 }) {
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
        await db.update('positions', {id:'pos-2',name:'Albañil',active:true,hourlyRate:150});
        for (let i = 1; i <= employeeCount; i++) {
            await db.update('employees', { id: 'emp-' + i, number: String(i), name: 'Persona ' + i, active: true, hireDate:'2020-01-01', positions: i%7===0?['pos-1','pos-2']:['pos-1'], loans: [] });
        }
        if (employeeCount === 250) {
            const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
            const date = getDateKey(new Date());
            const records = [
                { employeeId: 'emp-1', hoursWorked: 8 },
                { employeeId: 'emp-7', hoursWorked: 10, overtimeHours: 2, multiPosition: true,
                    positionHours: [{ positionId: 'pos-1', hours: 6 }, { positionId: 'pos-2', hours: 4 }],
                    notes: 'Nota de varios puestos' },
                { employeeId: 'emp-249', hoursWorked: 0, notes: 'Registro de cero horas' },
                { employeeId: 'emp-250', hoursWorked: 10, overtimeHours: 2, notes: 'Nota del último empleado' }
            ];
            for (const record of records) {
                await db.update('attendance', { ...record, date, key: record.employeeId + '-' + date,
                    present: true, selectedPosition: 'pos-1' });
            }
        }
    }, count);
    await page.goto(origin + '/index.html', { waitUntil: 'networkidle2', timeout: 60000 });
    await page.waitForFunction(() => window.App?.state?.isDataLoaded && document.querySelector('#emp-row-emp-1'), { timeout: 30000 });
    await sleep(300);
    return { page, errors };
}




async function audit(page, origin, width, scale) {
    await page.evaluate(zoom => {
        document.documentElement.style.fontSize = zoom + '%';
        window.scrollTo(0, 0);
        document.getElementById('day-view-list').scrollTop = 0;
    }, scale);
    await sleep(400);
    if (!await page.evaluate(() => Boolean(window.axe))) {
        await page.addScriptTag({ url: origin + '/node_modules/axe-core/axe.min.js' });
    }
    const result = await page.evaluate(async () => {
        const audit = await axe.run(document, { runOnly: { type: 'tag', values: [
            'wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'
        ] } });
        const center = document.querySelector('.bnav-center');
        const hit = (element, x, y) => element.contains(document.elementFromPoint(x, y));
        const rect = center?.getBoundingClientRect();
        return {
            violations: audit.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })),
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
            centerHit: !rect || [0.25, 0.5, 0.75].every(x => [0.25, 0.5, 0.75]
                .every(y => hit(center, rect.left + rect.width * x, rect.top + rect.height * y)))
        };
    });
    console.log('FULL_PAGE_AXE', width, scale, JSON.stringify(result));
    assert.deepEqual(result.violations, []);
    assert.equal(result.overflow, false);
    if (width < 600) assert.equal(result.centerHit, true);
    assert.equal(await page.$('.att-jump-to-list'), null);
    assert.equal(await page.$eval('.attendance-toolbar .att-pill-display', el => getComputedStyle(el).borderTopWidth), '0px');
    const icons = await page.$$eval('#day-stats .stat-icon svg', nodes => nodes.map(el => getComputedStyle(el).color));
    assert.equal(new Set(icons).size, 4);
    assert.ok(!icons.includes('rgb(0, 0, 0)'));
    await checkPickerFit(page, '.attendance-toolbar', width, scale);
}

async function checkPickerFit(page, root, width, scale) {
    const trigger = root + ' .att-pill-display';
    await page.click(trigger);
    await page.waitForSelector(root + ' .calendar-picker', { visible: true, timeout: 4000 });
    await sleep(380);
    const geometry = await page.$eval(root + ' .calendar-picker', picker => {
        const visible = el => {
            const box = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        };
        const box = picker.getBoundingClientRect();
        const cells = Array.from(picker.querySelectorAll('.calendar-day'));
        const firstWeek = cells.slice(0, 7);
        return {
            fits: box.left >= 0 && box.right <= innerWidth && picker.scrollWidth <= picker.clientWidth + 1,
            bottom: box.bottom <= innerHeight + 1,
            title: visible(picker.querySelector('.calendar-title')),
            columns: firstWeek.filter(visible).length,
            targets: cells.every(el => el.offsetWidth >= 24 && el.offsetHeight >= 24)
        };
    });
    const issues = await page.evaluate(async () => (await axe.run('.calendar-picker', {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] }
    })).violations.map(v => [v.id, v.nodes[0].failureSummary]));
    assert.deepEqual(issues, []);
    console.log('CALENDAR_FIT', root, width, scale, geometry);
    assert.deepEqual(geometry, { fits: true, bottom: true, title: true, columns: 7, targets: true });
    await page.click(trigger);
    await page.waitForSelector(root + ' .calendar-picker', { hidden: true });
}

async function checkScrollStability(page) {
    const drift = await page.evaluate(async () => {
        const top = sel => document.querySelector(sel).getBoundingClientRect().top + scrollY;
        const position = () => [top('#day-stats'), top('#emp-row-emp-1')];
        const start = position();
        let change = 0;
        for (const delta of [5, -5, 5]) {
            window.scrollBy({ top: delta, behavior: 'instant' });
            for (let frame = 0; frame < 6; frame++) {
                await new Promise(requestAnimationFrame);
                position().forEach((y, i) => { change = Math.max(change, Math.abs(y - start[i])); });
            }
            assertVisible(delta > 0);
        }
        function assertVisible(expected) {
            if (Boolean(document.querySelector('.date-controls-compact.visible')) !== expected) throw Error('Floating threshold');
        }
        return change;
    });
    console.log('SCROLL_DRIFT_PX', drift);
    assert.ok(drift < 1, 'the floating controls must not push the filters or employees');
}

async function checkFloating(page, width, scale = 100) {
    await page.evaluate(zoom => {
        document.documentElement.style.fontSize = zoom + '%';
        window.scrollTo({ top: 0, behavior: 'instant' });
    }, scale);
    await sleep(220);
    await page.evaluate(() => {
        const bottom = sel => document.querySelector(sel).getBoundingClientRect().bottom;
        window.scrollBy({ top: bottom('.attendance-toolbar .stepper-container') - bottom('.header') - 3, behavior: 'instant' });
    });
    await sleep(200);
    assert.equal(await page.$('.date-controls-compact.visible'), null);
    await checkScrollStability(page);
    await page.waitForSelector('.date-controls-compact.visible', { timeout: 4000 });
    await sleep(220);
    assert.ok(await page.evaluate(() => {
        const row = document.querySelector('#emp-row-emp-1');
        const hours = document.querySelector('.attendance-floating-hours');
        return row.getBoundingClientRect().top >= hours.getBoundingClientRect().bottom;
    }), 'the floating toolbar appears before the first employee scrolls underneath it');
    await checkPickerFit(page, '.date-controls-compact', width, scale);
    const result = await page.evaluate(() => {
        const compact = document.querySelector('.date-controls-compact');
        const pill = compact.querySelector('.pill-nav');
        const date = compact.querySelector('.att-pill-display');
        const stepper = compact.querySelector('.stepper-container').getBoundingClientRect();
        const value = compact.querySelector('.stepper-value').getBoundingClientRect();
        const center = r => r.left + r.width / 2;
        return { border: getComputedStyle(pill).borderTopWidth, dateBorder: getComputedStyle(date).borderTopWidth,
            delta: Math.abs(center(stepper) - center(value)),
            buttons: [...compact.querySelectorAll('.stepper-btn')].map(e => [e.offsetWidth, e.offsetHeight]) };
    });
    console.log('FLOATING', width, scale, result);
    assert.equal(result.border, '0px');
    assert.equal(result.dateBorder, '0px');
    assert.ok(result.delta <= 1);
    assert.ok(result.buttons.every(([w, h]) => w >= 44 && h >= 44));
    const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })));
    assert.deepEqual(violations, []);
}

async function checkControlMotion(page, root) {
    for (const reduced of [false, true]) {
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
        for (const delta of [0.5, -0.5, -1, 1]) {
            const hours = Math.abs(delta) < 1;
            const value = root + (hours ? ' .att-stepper-value' : ' .att-date-value');
            const button = root + (hours ? ' .stepper-btn' : ' .pill-btn') + '[data-value="' + delta + '"]';
            const before = await page.$eval(value, el => el.textContent);
            await page.click(button);
            await page.waitForFunction((sel, old) => document.querySelector(sel)?.textContent !== old &&
                !document.querySelector('[data-attendance-surface]').inert, { timeout: 5000 }, value, before);
            const result = await page.$eval(value, el => ({
                text: el.textContent,
                motions: el.getAnimations({ subtree: true }).map(a => a.effect.getKeyframes()[0].transform)
            }));
            if (hours) assert.equal(result.text, (parseFloat(before) + delta) + 'h');
            if (reduced) assert.deepEqual(result.motions, []);
            else {
                const sign = delta < 0 ? '-' : '';
                assert.ok(result.motions.includes('translateY(' + sign + '100%)'), JSON.stringify(result));
                if (!hours) assert.ok(result.motions.includes('translateX(' + sign + '28%)'));
            }
            await sleep(480);
        }
        console.log('CONTROL_MOTION_PASS', root, reduced ? 'reduced' : 'normal');
    }
    await page.emulateMediaFeatures([]);
}

async function checkLoadingLogo(page) {
    const result = await page.evaluate(async () => {
        const pending = window.selectDate('2023-05-01');
        const status = document.getElementById('attendance-date-status');
        const box = status.getBoundingClientRect();
        const date = document.querySelector('.date-controls-compact.visible .att-date-value').getBoundingClientRect();
        const logo = status.querySelector('.loader-logo .loader-helmet');
        const ring = status.querySelector('.loader-ring-progress');
        const hidden = status.querySelector('.att-loading-label').offsetWidth <= 1;
        await pending;
        const removed = !document.getElementById('attendance-date-status');
        await window.goToToday();
        return { logo: !!logo && !!ring, hidden, removed, clear: box.top > date.bottom && box.bottom <= innerHeight };
    });
    assert.deepEqual(result, { logo: true, hidden: true, removed: true, clear: true });
    console.log('LOADING_LOGO_PASS');
}

async function checkFilterFocus(page) {
    await page.evaluate(async () => {
        // Let the follow-up render from saving the selected date settle before targeting the floating controls.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const bottom = sel => document.querySelector(sel).getBoundingClientRect().bottom;
        window.scrollBy({ top: bottom('.attendance-toolbar .stepper-container') - bottom('.header') + 3,
            behavior: 'instant' });
    });
    const stepper = '.date-controls-compact.visible .stepper-btn[data-value="0.5"]';
    await page.waitForFunction(sel => document.querySelector(sel) && !document.querySelector('[data-attendance-surface]').inert,
        { timeout: 4000 }, stepper);
    await page.$eval(stepper, el => el.focus({ preventScroll: true }));
    assert.ok(await page.$eval(stepper, el => document.activeElement === el), 'the floating stepper must receive focus');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => {
        const target = document.activeElement;
        if (!target.matches('#day-stats button')) return false;
        const r = target.getBoundingClientRect();
        return target.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }, { timeout: 4000 });
    console.log('FILTER_FOCUS_PASS');
}

async function checkDateRenderRecovery(page) {
    const state = await page.evaluate(async () => {
        const { DOMDiff } = await import('/js/modules/utils/DOMDiff.js');
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        const original = DOMDiff.apply;
        const date = () => getDateKey(window.App.state.selectedDate);
        const previous = date();
        DOMDiff.apply = function (root, ...args) {
            if (root.id === 'root') throw new Error('Fallo de render inyectado Run 5');
            return original.call(this, root, ...args);
        };
        await window.changeDate(-1);
        const retry = document.querySelector('.attendance-date-recovery button');
        // Keep the injected fault active until the real click. An unrelated background render may otherwise recover first.
        if (retry) {
            retry.addEventListener('click', () => { DOMDiff.apply = original; }, { once: true, capture: true });
        } else {
            DOMDiff.apply = original;
        }
        return { restored: date() === previous, inert: document.querySelector('[data-attendance-surface]').inert, retry: Boolean(retry) };
    });
    assert.deepEqual(state, { restored: true, inert: true, retry: true });
    await page.click('.attendance-date-recovery button');
    await page.waitForFunction(() => !document.querySelector('.attendance-date-recovery')
        && !document.querySelector('[data-attendance-surface]').inert);
    console.log('DATE_RENDER_RECOVERY_PASS');
}

async function checkWeeklyRangeFailure(page) {
    const result = await page.evaluate(async () => {
        await window.selectDate('2026-11-16');
        await window.changeAttendanceWeekSpan('1');
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const original = db.getAttendanceByDateRange;
        db.getAttendanceByDateRange = async () => { throw new Error('Fallo de lectura inyectado'); };
        try {
            const initial = window.App.state.attendanceWeekSpan;
            await window.changeViewMode('week');
            return { day: Boolean(document.querySelector('#day-view-list')),
                mode: window.App.state.viewMode, span: window.App.state.attendanceWeekSpan === initial };
        } finally { db.getAttendanceByDateRange = original; }
    });
    assert.deepEqual(result, { day: true, mode: 'day', span: true });
    const week = await page.evaluate(async () => {
        await window.changeViewMode('week');
        await window.changeAttendanceWeekSpan('1');
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const original = db.getAttendanceByDateRange;
        let rejectRead;
        db.getAttendanceByDateRange = () => new Promise((_, reject) => { rejectRead = reject; });
        try {
            const pending = window.changeAttendanceWeekSpan('3');
            const surface = document.querySelector('[data-attendance-surface]');
            const locked = surface.inert && surface.getAttribute('aria-busy') === 'true';
            const loading = Boolean(document.getElementById('attendance-date-status'));
            rejectRead(new Error('Fallo de ampliación inyectado'));
            await pending;
            return { locked, loading, unlocked: !surface.inert,
                span: window.App.state.attendanceWeekSpan, columns: document.querySelector('.week-view-table').dataset.dayCount };
        } finally { db.getAttendanceByDateRange = original; }
    });
    assert.deepEqual(week, { locked: true, loading: true, unlocked: true, span: '1', columns: '7' });
    await page.evaluate(() => window.changeViewMode('day'));
    console.log('WEEKLY_RANGE_FAILURE_PASS');
}

async function injectWeeklyRenderFailure(page) {
    return page.evaluate(async () => {
        const { DOMDiff } = await import('/js/modules/utils/DOMDiff.js');
        const original = DOMDiff.apply;
        let failures = 0;
        DOMDiff.apply = function (root, ...args) {
            if (root.id !== 'root') return original.call(this, root, ...args);
            // Leave the destination DOM visible, then fail before applying the rollback.
            if (failures++ === 0) original.call(this, root, ...args);
            throw new Error('Fallo de render semanal inyectado');
        };
        await window.changeAttendanceWeekSpan('3');
        const retry = document.querySelector('.attendance-date-recovery button');
        const cell = document.querySelector('button[data-att-action="handle-week-check"]');
        cell.focus();
        if (retry) retry.addEventListener('click', () => { DOMDiff.apply = original; }, { once: true, capture: true });
        else DOMDiff.apply = original;
        return { span: window.App.state.attendanceWeekSpan, columns: Number(document.querySelector('.week-view-table').dataset.dayCount),
            locked: cell.closest('[inert]')?.getAttribute('aria-busy') === 'true',
            focusBlocked: document.activeElement === retry, retry: Boolean(retry) };
    });
}

async function checkWeeklyRenderRecovery(page) {
    await page.evaluate(() => window.changeViewMode('week'));
    await page.evaluate(() => window.changeAttendanceWeekSpan('1'));
    assert.deepEqual(await injectWeeklyRenderFailure(page), {
        span: '1', columns: 21, locked: true, focusBlocked: true, retry: true
    });
    const cell = 'button[data-att-action="handle-week-check"]';
    const before = await page.evaluate(() => JSON.stringify(window.App.state.attendance));
    const bounds = await page.$eval(cell, button => {
        const rect = button.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await page.mouse.click(bounds.x, bounds.y);
    assert.equal(await page.evaluate(() => JSON.stringify(window.App.state.attendance)), before);
    await page.click('.attendance-date-recovery button');
    await page.waitForFunction(() => document.querySelector('.week-view-table')?.dataset.dayCount === '7' &&
        !document.querySelector('[data-attendance-surface]').inert);
    await page.evaluate(() => window.changeViewMode('day'));
    console.log('WEEKLY_RENDER_RECOVERY_PASS');
}

async function beginResizeAttendanceRead(page) {
    await page.setViewport({ width: 800, height: 844 });
    await page.evaluate(async () => {
        await window.selectDate('2026-11-16');
        await window.changeAttendanceWeekSpan('3');
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const key = 'emp-1-2026-11-30';
        const date = '2026-11-30';
        await db.update('attendance', { key, employeeId: 'emp-1', date, present: true, hoursWorked: 10,
            overtimeHours: 2, notes: 'Nota histórica protegida', selectedPosition: 'pos-1', updatedAt: Date.now() });
        const read = db.getAttendanceByDateRange;
        const pendingReads = [];
        const reads = [];
        db.getAttendanceByDateRange = (start, end) => {
            reads.push([start, end]);
            return new Promise((resolve, reject) => pendingReads.push(() => read.call(db, start, end).then(resolve, reject)));
        };
        window.resizeAttendanceTest = { db, read, reads, pendingReads, key, date, pending: window.changeViewMode('week') };
    });
}

async function readProtectedAttendance(page) {
    return page.evaluate(async () => {
        const { db, read, key, date } = window.resizeAttendanceTest;
        const stored = (await read.call(db, date, date)).find(record => record.key === key);
        const memory = window.App.state.attendance[key];
        const fields = record => [record?.hoursWorked, record?.overtimeHours, record?.notes, record?.present];
        return { stored: fields(stored), memory: fields(memory) };
    });
}

async function checkAttendanceResize(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 800, height: 844 });
    try {
        await beginResizeAttendanceRead(page);
        await page.waitForFunction(() => window.resizeAttendanceTest.pendingReads.length === 1);
        await page.setViewport({ width: 1440, height: 844 });
        await page.evaluate(() => { window.resizeAttendanceTest.pendingReads.shift()(); });
        await page.waitForFunction(() => window.resizeAttendanceTest.pendingReads.length === 1);
        const cell = '[data-att-action="handle-week-check"][data-emp-id="emp-1"][data-date-key="2026-11-30"]';
        assert.equal(await page.$(cell), null, 'an unloaded historical date has no editable cell');
        assert.equal(await page.$eval('[data-attendance-surface]', surface => surface.inert), true);
        await page.evaluate(async () => {
            const test = window.resizeAttendanceTest;
            test.pendingReads.shift()();
            await test.pending;
            test.db.getAttendanceByDateRange = test.read;
        });
        await page.waitForSelector(cell);
        assert.match(await page.$eval(cell, button => button.getAttribute('aria-label')), /^Opciones de asistencia/);
        await page.$eval(cell, button => button.scrollIntoView({ block: 'center', inline: 'center' }));
        await page.click(cell);
        const original = [10, 2, 'Nota histórica protegida', true];
        assert.deepEqual(await readProtectedAttendance(page), { stored: original, memory: original });
        assert.deepEqual(errors, []);
        console.log('ATTENDANCE_RESIZE_HISTORICAL_RECORD_PASS');
    } finally {
        await context.close();
    }
}

async function injectLocalAttendanceReadFailure(page) {
    await page.evaluate(async () => {
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const { default: firebase } = await import('/js/modules/services/FirebaseService.js');
        const { auth } = await import('/js/modules/data/firebase.js');
        const date = '2026-10-15';
        const key = 'emp-1-' + date;
        await db.update('attendance', { key, date, employeeId: 'emp-1', present: true, hoursWorked: 10,
            overtimeHours: 2, notes: 'Solo local', selectedPosition: 'pos-1', updatedAt: Date.now() });
        const read = db.getAttendanceByDateRange;
        const remote = firebase.getAttendanceRange;
        const originalUser = auth.currentUser;
        const fixture = { date, key, remoteCalls: 0, scopedReads: 0, reject: null };
        auth.currentUser = { uid: 'synthetic-local-read' };
        db.getAttendanceByDateRange = (start, end) => {
            if (start <= date && end >= date) {
                fixture.scopedReads++;
                return new Promise((_, reject) => { fixture.reject = reject; });
            }
            return read.call(db, start, end);
        };
        firebase.getAttendanceRange = async (start, end) => {
            if (start <= date && end >= date) fixture.remoteCalls++;
            return {};
        };
        fixture.resume = () => { db.getAttendanceByDateRange = read; };
        fixture.cleanup = () => { fixture.resume(); firebase.getAttendanceRange = remote; auth.currentUser = originalUser; };
        window.localReadFixture = fixture;
    });
}

async function checkFailedLocalAttendanceRead(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 800, height: 844 });
    try {
        await injectLocalAttendanceReadFailure(page);
        await page.evaluate(() => { void window.selectDate(window.localReadFixture.date); });
        await page.waitForFunction(() => window.localReadFixture.reject);
        const before = await page.evaluate(async () => {
            const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
            const surface = document.querySelector('[data-attendance-surface]');
            return { date: getDateKey(window.App.state.selectedDate), locked: surface.inert };
        });
        assert.equal(before.locked, true);
        assert.notEqual(before.date, '2026-10-15');
        const box = await page.$eval('#emp-row-emp-1 .check-input', input => {
            input.scrollIntoView({ block: 'center', behavior: 'instant' });
            const rect = input.getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        });
        await page.mouse.click(box.x, box.y);
        assert.equal(await page.evaluate(date => Boolean(window.App.state.attendance['emp-1-' + date]), before.date), false);
        await page.evaluate(() => window.localReadFixture.reject(new Error('Fallo de lectura inyectado')));
        const retry = '.notification-action';
        await page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(button => button.textContent === 'Reintentar carga'), {}, retry);
        assert.deepEqual(await page.evaluate(async () => {
            const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
            const fixture = window.localReadFixture;
            return { date: getDateKey(window.App.state.selectedDate), calls: fixture.remoteCalls,
                leaked: Boolean(window.App.state.attendance[fixture.key]), scopedReads: fixture.scopedReads };
        }), { date: before.date, calls: 0, leaked: false, scopedReads: 1 });
        await page.evaluate(() => window.localReadFixture.resume());
        const retryButton = await page.waitForSelector('::-p-text(Reintentar carga)');
        await retryButton.click();
        await page.waitForFunction(() => !document.querySelector('[data-attendance-surface]')?.inert &&
            document.querySelector('#emp-row-emp-1 .check-input')?.checked && window.localReadFixture.remoteCalls === 1);
        const expected = [10, 2, 'Solo local', true];
        assert.deepEqual(await page.evaluate(() => {
            const record = window.App.state.attendance[window.localReadFixture.key];
            return [record.hoursWorked, record.overtimeHours, record.notes, record.present];
        }), expected);
        await page.evaluate(() => window.localReadFixture.cleanup());
        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForFunction(() => window.App?.state?.isDataLoaded);
        assert.deepEqual(await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const records = await db.getAttendanceByDateRange('2026-10-15', '2026-10-15');
            const record = records.find(row => row.employeeId === 'emp-1');
            return [record.hoursWorked, record.overtimeHours, record.notes, record.present];
        }), expected);
        assert.deepEqual(errors, []);
        console.log('ATTENDANCE_LOCAL_READ_RETRY_PRESERVES_RECORD_PASS');
    } finally {
        await context.close();
    }
}

async function prepareHistoryDeletion(page) {
    await page.evaluate(async () => {
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const { stateManager } = await import('/js/modules/core/AppState.js');
        const state = window.App.state;
        const position = id => ({ id, name: id, active: false, hourlyRate: 120 });
        stateManager.silentSetState({
            positions: [...state.positions, position('puesto-con-historial'), position('puesto-sin-historial')],
            employees: [...state.employees, { id: 'empleado-pausado', name: 'Empleado en pausa', active: false,
                lastStatusChange: '2024-01-01', positions: [], loans: [] }]
        });
        const date = '2024-01-12';
        await db.update('attendance', { date, key: 'empleado-pausado-' + date, employeeId: 'empleado-pausado',
            present: true, hoursWorked: 10, overtimeHours: 2, selectedPosition: 'puesto-con-historial', notes: 'Historial durable' });
        const read = db.getAttendanceByDateRange;
        window.failFullHistory = () => {
            db.getAttendanceByDateRange = (a, b) => a == null && b == null
                ? Promise.reject(new Error('Fallo de lectura del historial inyectado')) : read.call(db, a, b);
        };
        window.restoreHistoryRead = () => { db.getAttendanceByDateRange = read; };
    });
}

async function checkHistoryDeletionGuard(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 800, height: 844 });
    try {
        await prepareHistoryDeletion(page);
        for (const entity of ['position', 'employee']) {
            await page.evaluate(async entity => {
                window.failFullHistory();
                if (entity === 'position') await window.deletePosition('puesto-con-historial');
                else await window.deleteEmployeeHandler('empleado-pausado');
            }, entity);
            const modal = '[data-modal-overlay]:not([data-modal-closing])';
            const retry = page.locator(modal + ' button::-p-text(Reintentar verificación)');
            await retry.wait();
            assert.equal(await page.$('[data-modal-overlay]:not([data-modal-closing]) .btn-danger'), null);
            await page.evaluate(() => window.restoreHistoryRead());
            await retry.click();
            const message = entity === 'position' ? 'tiene 1 día de asistencia registrado' : 'Sí, eliminar definitivamente';
            await page.waitForSelector('::-p-text(' + message + ')');
            const close = entity === 'position' ? 'Entendido' : 'Cancelar';
            await page.locator(modal + ' button::-p-text(' + close + ')').click();
            await page.waitForFunction(() => !document.querySelector('[data-modal-overlay]'));
        }
        await page.evaluate(() => window.deletePosition('puesto-sin-historial'));
        await page.waitForSelector('::-p-text(Sí, eliminar)');
        assert.deepEqual(await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const state = window.App.state;
            const [record] = await db.getAttendanceByDateRange('2024-01-12', '2024-01-12');
            return [state.employees.some(row => row.id === 'empleado-pausado'),
                state.positions.some(row => row.id === 'puesto-con-historial'), record.hoursWorked, record.overtimeHours, record.notes];
        }), [true, true, 10, 2, 'Historial durable']);
        assert.deepEqual(errors, []);
        console.log('DESTRUCTIVE_HISTORY_GUARD_RETRY_PASS');
    } finally {
        await context.close();
    }
}

// H15-I: the history scan before opening a dialog is not valid at confirmation.
async function checkStaleHistoryConfirmation(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 800, height: 844 });
    const modal = '[data-modal-overlay]:not([data-modal-closing])';
    try {
        await prepareHistoryDeletion(page);
        await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const state = window.App.state;
            for (const pos of state.positions.filter(p => p.id.startsWith('puesto-'))) await db.update('positions', { ...pos });
            const emp = state.employees.find(e => e.id === 'empleado-pausado');
            await db.update('employees', { ...emp });
        });
        await page.evaluate(() => window.deletePosition('puesto-sin-historial'));
        await page.waitForSelector(modal + ' button::-p-text(Sí, eliminar)');
        // A local-only historical record arrives after the initial scan.
        await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const date = '2024-01-13';
            await db.update('attendance', { key: 'empleado-pausado-' + date, date, employeeId: 'empleado-pausado',
                present: true, hoursWorked: 10, overtimeHours: 2, selectedPosition: 'puesto-sin-historial', notes: 'Llegó durante confirmación' });
        });
        await page.locator(modal + ' button::-p-text(Sí, eliminar)').click();
        await page.waitForSelector('::-p-text(tiene 1 día de asistencia registrado)');
        assert.deepEqual(await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const { getPendingCloudPositionDeletes } = await import('/js/modules/services/PersistenceService.js');
            const [record] = await db.getAttendanceByDateRange('2024-01-13', '2024-01-13');
            const state = window.App.state;
            return [state.positions.some(p => p.id === 'puesto-sin-historial'),
                state.attendance[record.key].selectedPosition, record.selectedPosition,
                record.hoursWorked, record.overtimeHours, record.notes,
                getPendingCloudPositionDeletes().includes('puesto-sin-historial')];
        }), [true, 'puesto-sin-historial', 'puesto-sin-historial', 10, 2, 'Llegó durante confirmación', false]);
        await page.locator(modal + ' button::-p-text(Entendido)').click();
        await page.waitForFunction(() => !document.querySelector('[data-modal-overlay]'));
        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForFunction(() => window.App?.state?.isDataLoaded);
        assert.deepEqual(await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const [record] = await db.getAttendanceByDateRange('2024-01-13', '2024-01-13');
            return [window.App.state.positions.some(p => p.id === 'puesto-sin-historial'), record.selectedPosition, record.hoursWorked, record.overtimeHours, record.notes];
        }), [true, 'puesto-sin-historial', 10, 2, 'Llegó durante confirmación']);
        assert.deepEqual(errors, []);
        console.log('STALE_HISTORY_CONFIRMATION_BLOCKED_PASS');
    } finally {
        await context.close();
    }
}

async function checkStaleEmployeeHistoryConsent(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 800, height: 844 });
    const modal = '[data-modal-overlay]:not([data-modal-closing])';
    try {
        await prepareHistoryDeletion(page);
        await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const state = window.App.state;
            const emp = state.employees.find(e => e.id === 'empleado-pausado');
            await db.update('employees', { ...emp });
            await db.update('positions', { ...state.positions.find(p => p.id === 'puesto-con-historial') });
            await window.deleteEmployeeHandler(emp.id);
        });
        await page.locator(modal + ' button::-p-text(Sí, eliminar definitivamente)').click();
        await page.waitForSelector(modal + ' button::-p-text(Sí, eliminar historial)');
        // The second confirmation authorizes the original record only.
        await page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const date = '2024-01-13';
            await db.update('attendance', { key: 'empleado-pausado-' + date, date, employeeId: 'empleado-pausado',
                present: true, hoursWorked: 9, overtimeHours: 1, selectedPosition: 'puesto-con-historial', notes: 'Registro posterior' });
        });
        await page.locator(modal + ' button::-p-text(Sí, eliminar historial)').click();
        await page.waitForSelector('::-p-text(Historial conservado)');
        const read = async () => page.evaluate(async () => {
            const { default: db } = await import('/js/modules/services/IndexedDBService.js');
            const records = await db.getAttendanceByDateRange('2024-01-12', '2024-01-13');
            return records.filter(r => r.employeeId === 'empleado-pausado').sort((a,b)=>a.date.localeCompare(b.date))
                .map(r => [r.date, r.hoursWorked, r.overtimeHours, r.notes, r.selectedPosition, r.deletedAt ?? null]);
        });
        const expected = [
            ['2024-01-12', 10, 2, 'Historial durable', 'puesto-con-historial', null],
            ['2024-01-13', 9, 1, 'Registro posterior', 'puesto-con-historial', null]
        ];
        assert.deepEqual(await read(), expected);
        assert.equal(await page.evaluate(() => window.App.state.employees.some(e=>e.id==='empleado-pausado')), false);
        assert.deepEqual(errors, []);
        console.log('STALE_EMPLOYEE_HISTORY_CONSENT_BLOCKED_PASS');
    } finally {
        await context.close();
    }
}

async function checkDates(page) {
    const result = await page.evaluate(async () => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        const before = getDateKey(window.App.state.selectedDate);
        const loader = document.getElementById('app-loader');
        let visibleFrames = 0;
        let running = true;
        const sample = () => {
            if (!running) return;
            const style = getComputedStyle(loader);
            if (style.display !== 'none' && Number(style.opacity) > 0.05) visibleFrames++;
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        await window.changeDate(-1);
        const prev = getDateKey(window.App.state.selectedDate);
        await window.changeDate(1);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        running = false;
        return { before, prev, after: getDateKey(window.App.state.selectedDate), visibleFrames,
            busy: document.querySelector('[data-attendance-surface]').inert };
    });
    console.log('DATE_NAVIGATION', result);
    assert.notEqual(result.prev, result.before);
    assert.equal(result.after, result.before);
    assert.equal(result.visibleFrames, 0);
    assert.equal(result.busy, false);
}

async function checkCalendar(page) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(150);
    const selector = '.attendance-toolbar .att-pill-display';
    await page.click(selector);
    await page.waitForSelector('.attendance-toolbar .calendar-picker');
    const date = await page.evaluate(async () => {
        const { getDateKey, DateUtils } = await import('/js/modules/utils/DateUtils.js');
        return getDateKey(DateUtils.addDays(window.App.state.selectedDate, -1));
    });
    const target = '.attendance-toolbar [data-cal-action="handle-date-click"][data-value="' + date + '"]';
    if (!await page.$(target)) {
        await page.click('.attendance-toolbar [data-cal-action="prev"]');
    }
    await page.click(target);
    await page.waitForFunction(async expected => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        return getDateKey(window.App.state.selectedDate) === expected && !window.App.state.showDatePicker
            && !document.querySelector('[data-attendance-surface]')?.inert;
    }, {}, date);
    await page.evaluate(() => window.goToToday());
    assert.equal(await page.evaluate(() => document.querySelector('[data-attendance-surface]').inert), false);
    assert.equal(await page.evaluate(async () => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        return getDateKey(window.App.state.selectedDate) === getDateKey(new Date());
    }), true);
    console.log('CALENDAR_TODAY_PASS');
}

async function checkDetailCalendar(page) {
    await page.evaluate(() => {
        window.scrollTo(0, 0);
        document.getElementById('day-view-list').scrollTop = 0;
        window.viewAttendanceEmployee('emp-1');
        window.setAttendanceDetailPanelTab('calendar');
    });
    await page.waitForSelector('.attendance-detail[data-emp-id="emp-1"]');
    await page.click('.detail-calendar-view-option[data-arg="full"]');
    const date = await page.evaluate(async () => {
        const { getDateKey, DateUtils } = await import('/js/modules/utils/DateUtils.js');
        return getDateKey(DateUtils.addDays(window.App.state.selectedDate, -1));
    });
    const target = '.attendance-detail [data-cv-select-action="selectAttendanceDetailDate"][data-cv-date="' + date + '"]';
    await page.waitForSelector(target);
    await page.click(target);
    await page.waitForFunction(async expected => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        const state = window.App.state;
        return getDateKey(state.selectedDate) === expected && state.attendanceDetailPanelTab === 'hours'
            && !document.querySelector('[data-attendance-surface]')?.inert;
    }, {}, date);
    await page.evaluate(() => window.goToToday());
    console.log('DETAIL_CALENDAR_PASS');
}

async function assertNavItems(page, section, items) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('[data-bnav-section="' + section + '"]');
    await page.waitForFunction(ids => ids.every(id => {
        const e = document.querySelector('[data-bnav-item="' + id + '"]');
        if (!e || getComputedStyle(e).visibility !== 'visible') return false;
        const r = e.getBoundingClientRect();
        return r.height > 0 && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), { timeout: 15000 }, items);
    console.log('NAV_VISIBLE', section, items);

}

async function checkNavigationMenus(page) {
    await assertNavItems(page, 'personal', ['employees', 'positions', 'leaders']);
    await assertNavItems(page, 'finanzas', ['payroll', 'loans', 'pettycash']);
    await assertNavItems(page, 'mas', ['reports', 'history', 'calendar', 'settings', 'data']);
    assert.equal(await page.evaluate(() => 'legacyNavigation' in window.App.state.settings), false);
    assert.equal(await page.evaluate(() => 'newBottomNav' in window.App.state.settings), false);
    console.log('NAVIGATION_MENUS_PASS');
}

async function checkDateButtons560(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 1440, height: 844, count: 560 });
    await page.evaluate(() => { window.setAttendanceCardSize('compact'); window.setAttendanceListColumns(2); });
    await page.waitForSelector('.att-virtual-list');
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const read = () => page.$eval('.attendance-toolbar .att-date-value', e => e.textContent);
    const before = await read();
    for (const delta of [-1, 1]) {
        const old = await read();
        const started = Date.now();
        await page.click('.attendance-toolbar [data-att-action="change-date"][data-value="' + delta + '"]');
        await page.waitForFunction(old => document.querySelector('.attendance-toolbar .att-date-value')?.textContent !== old &&
            !document.querySelector('[data-attendance-surface]')?.inert, { timeout: 30000 }, old);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        console.log('DATE_BUTTON_560_CPU4', delta, Date.now() - started, 'ms');
    }
    assert.equal(await read(), before);
    assert.deepEqual(errors, []);
    await context.close();
}

const readRichRecords = page => page.evaluate(() => Object.values(window.App.state.attendance)
    .filter(r => r.present).map(({ employeeId, date, hoursWorked, overtimeHours, notes, positionHours }) => ({
        employeeId, date, hoursWorked, overtimeHours, notes, positionHours
    })).sort((a, b) => a.employeeId.localeCompare(b.employeeId)));

async function sampleDrawerMovement(page, reduced) {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
    return page.evaluate(async () => {
        const startScroll = scrollY;
        window.openAdvancedAttendance('emp-1');
        const drawer = document.querySelector('.modal-drawer');
        const width = drawer.offsetWidth;
        const offset = () => Math.round(drawer.getBoundingClientRect().right - innerWidth);
        const sample = async () => {
            const values = [offset()];
            const finish = performance.now() + 420;
            while (performance.now() < finish && drawer.isConnected) {
                await new Promise(requestAnimationFrame);
                if (drawer.isConnected) values.push(offset());
            }
            return values;
        };
        const opening = await sample();
        const focused = drawer.contains(document.activeElement);
        const backdrop = getComputedStyle(drawer.parentElement).backdropFilter;
        drawer.querySelector('[data-modal-close]').click();
        const closing = await sample();
        return { width, opening, closing, focused, backdrop,
            scrollDrift: scrollY - startScroll, removed: !drawer.isConnected };
    });
}

async function checkDrawerMotion(page, width) {
    for (const reduce of [false, true]) {
        const result = await sampleDrawerMovement(page, reduce);
        const { opening, closing } = result;
        assert.equal(result.backdrop, 'none');
        assert.equal(result.scrollDrift, 0);
        assert.equal(result.focused, true);
        assert.equal(result.removed, true);
        assert.ok(Math.abs(opening.at(-1)) <= 1, JSON.stringify(result));
        if (reduce) {
            assert.ok(opening.every(x => Math.abs(x) <= 1), JSON.stringify(result));
        } else {
            const between = x => x > 2 && x < result.width - 2;
            assert.ok(opening[0] >= result.width - 2 && opening.filter(between).length >= 2, JSON.stringify(result));
            assert.ok(closing.filter(between).length >= 2 && closing.at(-1) >= result.width - 2, JSON.stringify(result));
            assert.ok(opening.every((x, i) => i === 0 || x <= opening[i - 1] + 1));
            assert.ok(closing.every((x, i) => i === 0 || x >= closing[i - 1] - 1));
        }
        console.log('DRAWER_MOTION_PASS', width, reduce ? 'reduced' : 'normal');
    }
    await page.emulateMediaFeatures([]);
}

async function checkDrawerInterruptedOpening(page) {
    await page.evaluate(() => {
        window.openAdvancedAttendance('emp-1');
        document.querySelector('.modal-drawer [data-modal-close]').click();
        window.openAdvancedAttendance('emp-1');
    });
    await page.waitForFunction(() => document.querySelectorAll('.modal-drawer').length === 1);
    assert.ok(await page.$eval('.modal-drawer', drawer => drawer.classList.contains('drawer-visible')
        && drawer.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.modal-drawer', { hidden: true });
    console.log('DRAWER_INTERRUPTED_OPENING_PASS');
}

async function waitForStoredAttendance(page, key, notes, hoursWorked) {
    await page.waitForFunction(async (id, text, hours) => {
        const { default: db } = await import('/js/modules/services/IndexedDBService.js');
        const record = await db.get('attendance', id);
        return record?.notes === text && record.hoursWorked === hours;
    }, { timeout: 5000, polling: 100 }, key, notes, hoursWorked);
}

async function checkMultiPositionSave(page, original) {
    const key = original.employeeId + '-' + original.date;
    const picker = '.attendance-card-note[data-id="' + original.employeeId + '"]';
    await page.waitForSelector(picker, { visible: true });
    await page.$eval(picker, el => el.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(selector => {
        const el = document.querySelector(selector);
        const r = el?.getBoundingClientRect();
        return !!r && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }, { timeout: 5000 }, picker);
    await page.click(picker);
    await page.waitForSelector('#advancedAttendanceForm');
    const save = '.drawer-visible [data-button-index="1"]';
    const ready = await page.waitForFunction(selector => {
        const button = document.querySelector(selector);
        const drawer = button?.closest('.modal-drawer');
        if (!drawer || drawer.getAnimations().some(animation => animation.playState === 'running')) return false;
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0
            && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }, { timeout: 6000 }, save);
    await ready.dispose();
    assert.match(await page.$eval(save, el => el.textContent), /Guardar Cambios/);
    await page.$eval('#posHours_pos-1', el => {
        el.value = '7';
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.$eval('#notes', el => { el.value = 'Guardada desde el botón'; });
    await page.click(save);
    await page.waitForSelector('#advancedAttendanceForm', { hidden: true });
    await waitForStoredAttendance(page, key, 'Guardada desde el botón', original.hoursWorked + 1);
    await page.waitForSelector('#undo-toast.visible .undo-toast-btn');
    await page.click('#undo-toast.visible .undo-toast-btn');
    await waitForStoredAttendance(page, key, original.notes, original.hoursWorked);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => window.App?.state.isDataLoaded);
    const restored = (await readRichRecords(page)).find(record => record.employeeId === original.employeeId);
    assert.deepEqual(restored, original);
    console.log('MULTI_POSITION_SAVE_UNDO_RELOAD_PASS');
}

async function checkRichRecords(browser, origin) {
    const context = await browser.createBrowserContext();
    const { page, errors } = await openApp(context, origin, { width: 1440, height: 844, count: 250 });
    await page.evaluate(() => { window.setAttendanceCardSize('relaxed'); window.setAttendanceListColumns(2); });
    await page.waitForSelector('.att-virtual-list');
    const before = await readRichRecords(page);
    assert.equal(before.length, 4);
    assert.match(await page.$eval('#emp-row-emp-7', row => row.innerText), /Nota de varios puestos/);
    await page.evaluate(() => { const list = document.getElementById('day-view-list'); list.scrollTop = list.scrollHeight; });
    await page.waitForSelector('#emp-row-emp-250');
    assert.match(await page.$eval('#emp-row-emp-249', row => row.innerText), /Registro de cero horas/);
    assert.ok(await page.$eval('#emp-row-emp-249 .check-input', input => input.checked));
    await page.evaluate(() => window.changeDate(-1));
    await page.waitForFunction(async date => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        return getDateKey(window.App.state.selectedDate) !== date &&
            !document.querySelector('#day-view-list .check-input:checked');
    }, { timeout: 15000 }, before[0].date);
    assert.equal(await page.$$('#day-view-list .check-input:checked').then(nodes => nodes.length), 0);
    await page.evaluate(() => window.changeDate(1));
    await page.waitForFunction(async date => {
        const { getDateKey } = await import('/js/modules/utils/DateUtils.js');
        return getDateKey(window.App.state.selectedDate) === date &&
            document.querySelector('#emp-row-emp-250 .check-input')?.checked;
    }, { timeout: 15000 }, before[0].date);
    assert.deepEqual(await readRichRecords(page), before);
    await page.waitForSelector('#emp-row-emp-250');
    assert.ok(await page.$eval('#emp-row-emp-250 .check-input', input => input.checked));
    await page.evaluate(() => window.changeViewMode('week'));
    await page.waitForSelector('.week-view-table');
    await page.evaluate(() => window.setSearchFilter('Persona 250'));
    await page.waitForFunction(() => document.querySelectorAll('[id^=week-row-]').length === 1);
    assert.match(await page.$eval('#week-totals-row', row => row.innerText), /10\.0h/);
    assert.deepEqual(await readRichRecords(page), before);
    await page.evaluate(() => {
        window.changeViewMode('day');
        window.setSearchFilter('Persona 7');
    });
    await checkMultiPositionSave(page, before.find(record => record.employeeId === 'emp-7'));
    assert.deepEqual(errors, []);
    await context.close();
    console.log('RICH_RECORDS_PASS');
}

(async () => {
    const server = await serve();
    const browser = await require('puppeteer-core').launch({
        executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome',
        headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        for (const width of [356, 320, 390, 1440]) {
            const context = await browser.createBrowserContext();
            const { page, errors } = await openApp(context, origin, {width, height: 844});
            await page.waitForFunction(() => window.appBootLoader?.getState() === 'ready');
            await page.evaluate(() => { window.setAttendanceCardSize('compact'); window.setAttendanceListColumns(2); });
            for (const scale of [100, 200]) await audit(page, origin, width, scale);
            await checkFloating(page, width, 200);
            await checkFloating(page, width);
            if (width === 356) await checkControlMotion(page, '.date-controls-compact');
            await checkLoadingLogo(page);
            if (width === 356) await checkFilterFocus(page);
            await checkDates(page);
            if (width === 390) await checkDateRenderRecovery(page);
            await checkCalendar(page);
            if (width === 356) {
                await checkControlMotion(page, '.attendance-toolbar');
                await page.setViewport({ width, height: 640, isMobile: true, hasTouch: true });
                await checkPickerFit(page, '.attendance-toolbar', width, 100);
                await checkFloating(page, width);
            }
            if (width === 390 || width === 1440) {
                await checkDrawerMotion(page, width);
                await checkDrawerInterruptedOpening(page);
            }
            if (width === 1440) {
                await checkDetailCalendar(page);
                await checkWeeklyRangeFailure(page);
                await checkWeeklyRenderRecovery(page);
            }
            if (width === 390) await checkNavigationMenus(page);
            assert.deepEqual(errors, []);
            await context.close();
        }
        await checkAttendanceResize(browser, origin);
        await checkFailedLocalAttendanceRead(browser, origin);
        await checkHistoryDeletionGuard(browser, origin);
        await checkStaleHistoryConfirmation(browser, origin);
        await checkStaleEmployeeHistoryConsent(browser, origin);
        await checkRichRecords(browser, origin);
        await checkDateButtons560(browser, origin);
    } finally {
        await browser.close();
        server.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
