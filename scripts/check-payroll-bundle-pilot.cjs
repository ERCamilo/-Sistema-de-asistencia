#!/usr/bin/env node
// Native Chromium proof only; synthetic V24 DB, production app never enables this path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const fixture = '<!doctype html><html lang="es"><meta charset="utf-8"><title>SA synthetic bundle pilot</title></html>';
const server = http.createServer((req, res) => {
    const name = new URL(req.url, 'http://127.0.0.1').pathname;
    if (name === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(fixture); return; }
    const file = path.resolve(ROOT, '.' + name);
    if (!file.startsWith(ROOT + '/js/modules/') && file !== path.join(ROOT, 'scripts/fixtures/payroll-storage-audit-fixture.js')) {
        res.writeHead(404).end(); return;
    }
    fs.readFile(file, (error, data) => {
        if (error) { res.writeHead(404).end(); return; }
        res.setHeader('Content-Type', 'text/javascript'); res.end(data);
    });
});
async function run() {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const root = 'http://127.0.0.1:' + server.address().port;
    const { default: puppeteer } = await import('puppeteer-core');
    let browser;
    try {
        browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/snap/bin/chromium',
            headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'] });
        const results = [];
        for (const packed of [false, true]) {
            const context = await browser.createBrowserContext(), page = await context.newPage(), errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.setRequestInterception(true);
            page.on('request', req => req.url().startsWith(root + '/') ? req.continue() : req.abort());
            await page.goto(root);
            const initial = await page.evaluate(async packed => {
                const { IndexedDBService } = await import('/js/modules/services/IndexedDBService.js');
                const { PayrollClosureStore } = await import('/js/modules/features/payroll/PayrollClosureStore.js');
                const { setProjectsEnabled } = await import('/js/modules/config/FeatureFlags.js');
                const { replaceEntityScope } = await import('/js/modules/features/projects/EntityProjectScope.js');
                const { claimLocalOwnership } = await import('/js/modules/services/LocalDataOwner.js');
                const { bindAuthOwner, resumeForOwner } = await import('/js/modules/services/OutboxOwner.js');
                const { fixture } = await import('/scripts/fixtures/payroll-storage-audit-fixture.js');
                const { LOCAL_BUNDLE_POOL } = await import('/js/modules/services/LocalPayrollBundleCodec.js');
                const uid = 'synthetic-527-owner', name = 'synthetic-527-bundle-native';
                claimLocalOwnership(uid); bindAuthOwner(() => uid);
                if (!resumeForOwner(uid)) throw Error('Owner fixture not admitted');
                setProjectsEnabled(true);
                const db = new IndexedDBService(name, 24, { pilotPayrollBundleOwner: packed ? uid : null });
                await db.init();
                const baseline = await navigator.storage.estimate();
                const store = new PayrollClosureStore({ db });
                for (const [id, index, legacy] of [['synthetic-A', 1, true], ['synthetic-B', 2, false]]) {
                    replaceEntityScope({ enabled: true, projectId: id, defaultProjectId: id });
                    const { closure, employees } = fixture(id, index, legacy);
                    await store.saveWithEmployees(closure, employees, { enqueueCloud: true, schemaVersion: 4, queuedAt: 1000 + index });
                }
                const rows = await db.getAll('mainSyncOutbox');
                await db.update('mainSyncOutbox', { ...rows[0], key: 'synthetic-dead', status: 'dead' });
                const names = ['employees', 'payrollClosures', 'mainSyncOutbox'];
                const logical = Object.fromEntries(await Promise.all(names.map(async n => [n, await db.getAll(n)])));
                const physical = await new Promise((resolve, reject) => {
                    const req = db.db.transaction(['mainSyncOutbox'], 'readonly').objectStore('mainSyncOutbox').getAll();
                    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
                });
                const encoder = new TextEncoder();
                const digest = async object => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(object)))),
                    v => v.toString(16).padStart(2, '0')).join('');
                // Only cross-profile comparison removes independently generated revisions;
                // exact same-profile reload digest below retains all metadata.
                const normalized = { ...logical, mainSyncOutbox: logical.mainSyncOutbox.map(({revision, ...row}) => row) };
                const report = { records: names.map(n => logical[n].length),
                    logical: encoder.encode(JSON.stringify(logical.mainSyncOutbox)).length,
                    physical: encoder.encode(JSON.stringify(physical)).length,
                    packed: physical.filter(row => Object.hasOwn(row, LOCAL_BUNDLE_POOL)).length,
                    digest: await digest(logical), fixtureDigest: await digest(normalized),
                    usageBefore: baseline.usage, usageAfter: (await navigator.storage.estimate()).usage };
                db.db.close();
                return report;
            }, packed);
            assert.deepEqual(initial.records, [88, 2, 3]);
            assert.equal(initial.packed, packed ? 3 : 0);
            if (packed) assert(initial.physical < initial.logical * 0.15);
            else assert.equal(initial.physical, initial.logical);
            await page.reload();
            const subsequent = await page.evaluate(async packed => {
                const { IndexedDBService } = await import('/js/modules/services/IndexedDBService.js');
                const { LOCAL_BUNDLE_POOL } = await import('/js/modules/services/LocalPayrollBundleCodec.js');
                const name = 'synthetic-527-bundle-native';
                const db = new IndexedDBService(name, 24); // decoder still supported when off
                await db.init();
                const names = ['employees', 'payrollClosures', 'mainSyncOutbox'];
                const logical = Object.fromEntries(await Promise.all(names.map(async n => [n, await db.getAll(n)])));
                const bytes = new TextEncoder().encode(JSON.stringify(logical));
                const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
                    v => v.toString(16).padStart(2, '0')).join('');
                const target = logical.mainSyncOutbox.find(row => row.status === 'dead');
                await db.atomicMutate('mainSyncOutbox', target.key, row => ({ write: true, value: { ...row, status: 'pending' } }));
                const after = await db.get('mainSyncOutbox', target.key);
                const physical = await new Promise((resolve, reject) => {
                    const req = db.db.transaction(['mainSyncOutbox'], 'readonly').objectStore('mainSyncOutbox').get(target.key);
                    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
                });
                db.db.close();
                // Native IDB version fence blocks a V23 reader.
                const older = new IndexedDBService(name, 23);
                let oldBlocked = false;
                try { await older.init(); older.db.close(); } catch (error) { oldBlocked = error.name === 'VersionError'; }
                return { digest, expanded: !Object.hasOwn(physical, LOCAL_BUNDLE_POOL), oldBlocked,
                    retried: JSON.stringify(after) === JSON.stringify({ ...target, status: 'pending' }) };
            }, packed);
            assert.equal(subsequent.digest, initial.digest);
            assert(subsequent.expanded && subsequent.oldBlocked && subsequent.retried);
            assert.deepEqual(errors, []);
            results.push(initial);
            console.log('SA527_NATIVE_PILOT', JSON.stringify({ packed, ...initial, resumed: subsequent.retried }));
            await context.close();
        }
        assert.equal(results[0].fixtureDigest, results[1].fixtureDigest);
        console.log('PASS: native IndexedDB raw/packed logical data equivalent, exact reload, retry and old-version fence.');
    } finally {
        if (browser) await browser.close();
        server.close();
    }
}
run().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
