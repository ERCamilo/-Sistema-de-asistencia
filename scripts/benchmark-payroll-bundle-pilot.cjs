#!/usr/bin/env node
// Persistent-profile benchmark of synthetic V24 databases; never an existing profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const periods = Number(process.env.SA527_PERIODS || 6);
const parent = process.env.SA527_PROFILE_PARENT;
const minimumPayloadBytes = Number(process.env.SA527_MIN_BYTES || 0);
if (![1, 2, 3, 4, 5, 6].includes(periods) || !Number.isSafeInteger(minimumPayloadBytes) || minimumPayloadBytes < 0 || !parent || !fs.statSync(parent).isDirectory()) {
    throw new Error('Set SA527_PROFILE_PARENT to a writable directory (Snap Chromium: ~/snap/chromium/common); SA527_PERIODS=1 to 6; SA527_MIN_BYTES=nonnegative integer.');
}
function fileBytes(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
        const child = path.join(dir, entry.name);
        return sum + (entry.isDirectory() ? fileBytes(child) : fs.statSync(child).size);
    }, 0);
}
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
        const results = [];
        for (const packed of [false, true]) {
            const profile = fs.mkdtempSync(path.join(parent, 'sa-527-persistent-' + (packed ? 'packed' : 'raw') + '-'));
            browser = await puppeteer.launch({
                executablePath: process.env.CHROMIUM_PATH || '/snap/bin/chromium', userDataDir: profile,
                headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking']
            });
            const page = await browser.newPage(), errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.setRequestInterception(true);
            page.on('request', req => req.url().startsWith(root + '/') ? req.continue() : req.abort());
            await page.goto(root);
            const initial = await page.evaluate(async ({ packed, periods, minimumPayloadBytes }) => {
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
                const db = new IndexedDBService(name, 24, { pilotPayrollBundleOwner: packed ? uid : null, pilotMinimumPayloadBytes: minimumPayloadBytes });
                await db.init();
                const baseline = await navigator.storage.estimate();
                const store = new PayrollClosureStore({ db });
                const { buildPayrollClosure, buildPayrollClosureSnapshot } = await import('/js/modules/features/payroll/PayrollClosure.js');
                const writeStart = performance.now();
                for (const [id, legacy] of [['synthetic-A', true], ['synthetic-B', false]]) {
                    replaceEntityScope({ enabled: true, projectId: id, defaultProjectId: id });
                    let cumulative = [];
                    for (let month = 1; month <= periods; month++) {
                        const base = fixture(id, month, legacy);
                        const periodStart = '2026-' + String(month).padStart(2, '0') + '-01';
                        const periodEnd = '2026-' + String(month).padStart(2, '0') + '-15';
                        const rows = base.employees.map((e,i) => ({
                            _employeeId:e.id, _employeeName:e.name, _number:e.number,
                            _brutoOriginal:1000+i, _bonuses:0, _deductions:0, _loans:100, monto:900+i
                        }));
                        const fingerprint = JSON.stringify(buildPayrollClosureSnapshot({ projectId:id, periodStart, periodEnd, rows }));
                        const closure = buildPayrollClosure({ projectId:id, periodStart, periodEnd, rows, fingerprint, closedAt:1000+month });
                        cumulative = base.employees.map((emp,i) => {
                            const loan = emp.loans[0], payment = {...loan.payments[0], id:'payment-'+month+'-'+i, payrollBatchId:id+'-batch-'+month,
                                payrollPreviewFingerprint:legacy||i===0?fingerprint:null,
                                ...(legacy||i===0?{}:{payrollPreviewFingerprintRef:id+'-batch-'+month}),
                                ...(i===0?{payrollBatchSnapshot:{previewFingerprint:fingerprint}}:{})};
                            return {...emp, loans:[{...loan,payments:[...(cumulative[i]?.loans[0]?.payments||[]),payment]}]};
                        });
                        await store.saveWithEmployees(closure, cumulative, { enqueueCloud:true, schemaVersion:4, queuedAt:1000+month });
                    }
                }
                const rows = await db.getAll('mainSyncOutbox');
                await db.update('mainSyncOutbox', { ...rows[0], key: 'synthetic-dead', status: 'dead' });
                const writeMs = performance.now()-writeStart, readStart=performance.now();
                const names = ['employees', 'payrollClosures', 'mainSyncOutbox'];
                const logical = Object.fromEntries(await Promise.all(names.map(async n => [n, await db.getAll(n)])));
                const readMs=performance.now()-readStart;
                const t0=performance.now();
                const cold=await db.readMainQueueView();
                const metadataColdMs=performance.now()-t0;
                const t1=performance.now();
                const warm=await db.readMainQueueView();
                const metadataWarmMs=performance.now()-t1;
                const t2=performance.now();
                const targeted=await db.readMainQueueKind('daily');
                const targetedMs=performance.now()-t2;
                const pick=rows=>JSON.stringify(rows.map(r=>[r.key,r.kind,r.status,r.ownerUid,r.revision,r.ts,r.closureId]));
                if (pick(cold)!==pick(logical.mainSyncOutbox)||pick(warm)!==pick(cold)||targeted.length !== 0) throw Error('Metadata projection changed');
                const metadataCache=db._pilotMetadataView.stats();

                const physical = await new Promise((resolve, reject) => {
                    const req = db.db.transaction(['mainSyncOutbox'], 'readonly').objectStore('mainSyncOutbox').getAll();
                    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
                });
                const packedCount = physical.filter(row => Object.hasOwn(row, LOCAL_BUNDLE_POOL)).length;
                if (metadataCache.hits !== packedCount) throw Error('Metadata cache was not warmed for verified packed rows');
                const encoder = new TextEncoder();
                const digest = async object => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(object)))),
                    v => v.toString(16).padStart(2, '0')).join('');
                // Only cross-profile comparison removes independently generated revisions;
                // exact same-profile reload digest below retains all metadata.
                const normalized = { ...logical, mainSyncOutbox: logical.mainSyncOutbox.map(({revision, ...row}) => row) };
                const report = { records: names.map(n => logical[n].length),
                    logical: encoder.encode(JSON.stringify(logical.mainSyncOutbox)).length,
                    physical: encoder.encode(JSON.stringify(physical)).length,
                    packed: packedCount,
                    digest: await digest(logical), fixtureDigest: await digest(normalized),
                    writeMs, readMs, metadataColdMs, metadataWarmMs, targetedMs, metadataCache, usageBefore: baseline.usage, usageAfter: (await navigator.storage.estimate()).usage };
                db.db.close();
                return report;
            }, { packed, periods, minimumPayloadBytes });
            assert.deepEqual(initial.records, [88, 2 * periods, 2 * periods + 1]);
            if (packed) assert(initial.packed <= 2 * periods + 1); else assert.equal(initial.packed, 0);
            if (packed) assert(initial.physical <= initial.logical);
            else assert.equal(initial.physical, initial.logical);
            await page.reload();
            const subsequent = await page.evaluate(async () => {
                const { IndexedDBService } = await import('/js/modules/services/IndexedDBService.js');
                const name = 'synthetic-527-bundle-native';
                const db = new IndexedDBService(name, 24); // decoder still supported when off
                await db.init();
                const names = ['employees', 'payrollClosures', 'mainSyncOutbox'];
                const logical = Object.fromEntries(await Promise.all(names.map(async n => [n, await db.getAll(n)])));
                const bytes = new TextEncoder().encode(JSON.stringify(logical));
                const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
                    v => v.toString(16).padStart(2, '0')).join('');
                db.db.close();
                return { digest };
            });
            assert.equal(subsequent.digest, initial.digest);
            assert.deepEqual(errors, []);
            await browser.close(); browser = null;
            const idir = path.join(profile, 'Default', 'IndexedDB');
            if (!fs.existsSync(idir)) throw Error('Profile IndexedDB not accessible: choose writable Snap profile parent.');
            const measurement = { packed, periods, minimumPayloadBytes, ...initial, idbFileBytes: fileBytes(idir) };
            results.push(measurement);
            console.log('SA527_NATIVE_BENCHMARK', JSON.stringify(measurement));
        }
        assert.equal(results[0].fixtureDigest, results[1].fixtureDigest);
        console.log('PASS: native IndexedDB raw/packed logical data equivalent, exact reload; no post-measurement updates.');
        console.log('SA527_BENCHMARK_COMPARISON', JSON.stringify({
            serializedQueueSavings: 1 - results[1].physical / results[0].physical,
            fileSavings: 1 - results[1].idbFileBytes / results[0].idbFileBytes,
            writeSlowdown: results[1].writeMs / results[0].writeMs, readSlowdown: results[1].readMs / results[0].readMs
        }));
    } finally {
        if (browser) await browser.close();
        server.close();
    }
}
run().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
