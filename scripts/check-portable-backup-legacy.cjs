const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
process.chdir(path.resolve(__dirname, '..'));
const vm = require('node:vm');
const old = '87e0c99df402870bcaca0f7a92f89932227ba5a6';
(async () => {
    const bundle = await esbuild.build({ stdin: { contents: [
        "export { encodePortableBackup, parsePortableBackup } from './js/modules/services/PortableBackupCodec.js';",
        "export { gzipBytes, decodeBackupFileBytes } from './js/modules/services/SnapshotCodec.js';",
        "export { LegacyMigrator } from './js/modules/utils/LegacyMigrator.js';"
    ].join('\n'), resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'cjs', write: false });
    const mod = { exports: {} }; new Function('module','exports',bundle.outputFiles[0].text)(mod, mod.exports);
    const { encodePortableBackup, parsePortableBackup, gzipBytes, decodeBackupFileBytes, LegacyMigrator } = mod.exports;
    const fp = JSON.stringify({ rows: Array.from({ length: 1000 }, (_, i) => ({ number: String(i), amount: i * 19, hours: 8 })) });
    const original = { data: { employees: [{ updatedAt: 1, fingerprint: fp }, { updatedAt: 1, fingerprint: fp }], positions: [] } };
    const packed = encodePortableBackup(JSON.stringify(original));
    const legacyApp = execFileSync('git', ['show', old + ':js/app.js'], { encoding:'utf8' });
    const start = legacyApp.indexOf('window.loadBackupFromFile = function');
    const end = legacyApp.indexOf('\n};',start) + 3;
    const source = legacyApp.slice(start,end);
    const gz = await gzipBytes(packed);
    let wrote = 0, errors = [], notified = [], succeeded = 0;
    class FakeReader {
        readAsArrayBuffer(file) {
            this.done = this.onload({ target: { result: file } });
            pending = this.done;
        }
    }
    let pending;
    const sandbox = {
        window: {},
        FileReader: FakeReader,
        decodeBackupFileBytes,
        LegacyMigrator,
        logError: e => errors.push(e),
        showNotification: (...args) => notified.push(args),
        translateError: e => e.message,
        indexedDBService: new Proxy({}, { get() { wrote++; return () => { wrote++; }; } }),
        applyBackupData: () => { wrote++; },
        restoreBackupWithProjectChoice: () => { wrote++; },
        showRestoreModal: () => { wrote++; }
    };
    vm.runInNewContext(source, sandbox);
    let onError;
    sandbox.window.loadBackupFromFile(gz, { onSuccess: () => succeeded++, onError: e => { onError = e; } });
    await pending;
    assert.equal(onError?.message, 'Formato de archivo inválido');
    assert.equal(wrote,0); assert.equal(succeeded,0); assert.equal(errors.length,1); assert.equal(notified.length,1);
    const legacyExport = execFileSync('git', ['show', old + ':js/modules/features/export/ExportController.js'], { encoding:'utf8' });
    const ss = legacyExport.indexOf('export function confirmImportFull()');
    const ee = legacyExport.indexOf('\nexport function backToImportFullPaste()',ss);
    const src = legacyExport.slice(ss,ee).replace('export function','function');
    let confirmation = 0, writes = 0, notify = [];
    const box = { state:{importFullText:packed}, pendingFullImport: null, pendingConfirmedFullImport:null, window:{showConfirm(){ confirmation++; }}, applyFullImport(){ writes++; }, notify (...a) { notify.push(a); }, console:{error(){}} };
    vm.runInNewContext(src+'\nconfirmImportFull();',box);
    assert.equal(confirmation,0); assert.equal(writes,0); assert.equal(box.pendingConfirmedFullImport,null);
    assert.ok(notify[0][0].includes('Formato de datos inválido'));
    const current = fs.readFileSync('js/app.js', 'utf8');
    const currentStart = current.indexOf('window.loadBackupFromFile = function');
    const currentEnd = current.indexOf('\n};', currentStart) + 3;
    let compared = [];
    Object.assign(sandbox, {
        parsePortableBackup,
        isProjectsEnabled: () => false,
        diagnoseProjectBackup: () => null,
        state: {},
        RestoreUI: { showComparisonModal: data => compared.push(data) }
    });
    vm.runInNewContext(current.slice(currentStart,currentEnd), sandbox);
    sandbox.window.loadBackupFromFile(gz);
    await pending;
    assert.deepEqual(compared[0], original);
    const tampered = JSON.parse(packed);
    tampered.fingerprints[0].value += 'corruption';
    sandbox.window.loadBackupFromFile(await gzipBytes(JSON.stringify(tampered)));
    await pending;
    assert.equal(compared.length, 1);
    assert.equal(wrote, 0);
    console.log('Current reader: compact GZIP reaches comparison with complete original; corrupted GZIP stops before confirmation.');
    console.log('Legacy 1.7.238: 2/2 actual entrypoint bodies refused compact file and FULL text; zero confirmation, storage access or writes.');
})().catch(error => { console.error(error); process.exitCode=1; });
