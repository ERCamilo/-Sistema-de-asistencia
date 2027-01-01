#!/usr/bin/env node
// Native Chromium read-only audit over the actual IndexedDB and closure writer.
// Isolated browser profile/loopback server, fictional data, external requests blocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const audit = fs.readFileSync(path.join(__dirname, 'audit-payroll-fingerprint-storage.cjs'), 'utf8');
const fixture = '<!doctype html><html lang="es"><meta charset="utf-8"><title>SA synthetic diagnostic</title></html>';
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(fixture); return;
    }
    const file = path.resolve(ROOT, '.' + url.pathname);
    if (!file.startsWith(ROOT + '/js/modules/') && file !== path.join(ROOT, 'scripts/fixtures/payroll-storage-audit-fixture.js')) {
        res.writeHead(404).end(); return;
    }
    fs.readFile(file, (error, data) => {
        if (error) { res.writeHead(404).end(); return; }
        res.setHeader('Content-Type', 'text/javascript');
        res.end(data);
    });
});

async function run() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { default: puppeteer } = await import('puppeteer-core');
    let browser;
    try {
        browser = await puppeteer.launch({
            executablePath: process.env.CHROMIUM_PATH || '/snap/bin/chromium',
            headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking']
        });
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setRequestInterception(true);
        page.on('request', request => request.url().startsWith(origin + '/') ? request.continue() : request.abort());
        const installAudit = () => page.addScriptTag({ content: '(()=>{const module={exports:{}};\n' + audit + '\nwindow.audit527=module.exports;})()' });
        await page.goto(origin);
        await installAudit();
        const initial = await page.evaluate(async () => {
            const { IndexedDBService } = await import('/js/modules/services/IndexedDBService.js');
            const { PayrollClosureStore } = await import('/js/modules/features/payroll/PayrollClosureStore.js');
            const { setProjectsEnabled } = await import('/js/modules/config/FeatureFlags.js');
            const { replaceEntityScope } = await import('/js/modules/features/projects/EntityProjectScope.js');
            const { fixture } = await import('/scripts/fixtures/payroll-storage-audit-fixture.js');
            const db = new IndexedDBService('synthetic-527-native');
            await db.init();
            const estimateBefore = await navigator.storage.estimate();
            setProjectsEnabled(true);
            const store = new PayrollClosureStore({ db });
            for (const [id, index, legacy] of [['synthetic-A', 1, true], ['synthetic-B', 2, false]]) {
                replaceEntityScope({ enabled: true, projectId: id, defaultProjectId: id });
                const { closure, employees } = fixture(id, index, legacy);
                await store.saveWithEmployees(closure, employees, { enqueueCloud: true, schemaVersion: 4 });
            }
            const queued = await db.getAll('mainSyncOutbox');
            await db.update('mainSyncOutbox', { ...queued[0], key: 'synthetic-dead', status: 'dead' });
            const names = ['employees', 'payrollClosures', 'mainSyncOutbox'];
            const read = async () => Object.fromEntries(await Promise.all(names.map(async name => [name, await db.getAll(name)])));
            const before = JSON.stringify(await read());
            const report = await window.audit527.readStorage(db.db);
            const unchanged = before === JSON.stringify(await read());
            const estimateAfter = await navigator.storage.estimate();
            const exact = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(before));
            const digest = Array.from(new Uint8Array(exact), n => n.toString(16).padStart(2, '0')).join('');
            db.db.close();
            return { report, unchanged, digest, usageBefore: estimateBefore.usage, usageAfter: estimateAfter.usage };
        });
        assert.equal(initial.unchanged, true);
        assert.equal(initial.report.total.occurrences, 144);
        assert.equal(initial.report.total.distinct, 2);
        assert.equal(initial.report.stores.employees.records, 88);
        assert.equal(initial.report.stores.payrollClosures.records, 2);
        assert.equal(initial.report.stores.mainSyncOutbox.records, 3);
        await page.reload();
        await installAudit();
        const after = await page.evaluate(async () => {
            const { IndexedDBService } = await import('/js/modules/services/IndexedDBService.js');
            const db = new IndexedDBService('synthetic-527-native');
            await db.init();
            const names = ['employees', 'payrollClosures', 'mainSyncOutbox'];
            const snapshot = Object.fromEntries(await Promise.all(names.map(async name => [name, await db.getAll(name)])));
            const report = await window.audit527.readStorage(db.db);
            const exact = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot)));
            const digest = Array.from(new Uint8Array(exact), n => n.toString(16).padStart(2, '0')).join('');
            db.db.close();
            return { report, digest };
        });
        assert.deepEqual(after.report, initial.report);
        assert.equal(after.digest, initial.digest);
        assert.deepEqual(errors, []);
        console.log('SA527_NATIVE_AGGREGATE', JSON.stringify(initial.report));
        console.log('SA527_ORIGIN_ESTIMATE', JSON.stringify({ before: initial.usageBefore, after: initial.usageAfter }));
        console.log('PASS: actual browser IndexedDB, read-only measurement, reload exact, no mutation.');
    } finally {
        if (browser) await browser.close();
        server.close();
    }
}
run().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
