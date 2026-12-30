// REQ-R4D-01: check the production graph, including all static startup chunks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseSync } from '@babel/core';

const root = path.resolve(__dirname, '../..');
const deferredModules = [
    'MiniAttendanceImportModal.js', 'FirebaseDiagnosticsPanel.js', 'AccountObservationPanel.js',
    'P2PRosterUI.js', 'DuplicatesScreenBoot.js', 'ProjectDuplicatesScreenBoot.js',
    'ProjectReconciliationUI.js', 'AnalyticsUI.js', 'PayrollUI.js', 'LoansLedger.js',
    'LoansController.js', 'PettyCashScreen.js', 'PettyCashCamera.js', 'PettyCashCornerEditor.js',
    'VoiceUI.js', 'VoiceSettingsUI.js', 'VoiceNameEnrollmentUI.js', 'VoicePettyCashUI.js'
];

function inspectStartup(entry) {
    const seen = new Set();
    const sources = new Set();
    function visit(file) {
        if (seen.has(file)) return;
        seen.add(file);
        const js = fs.readFileSync(file, 'utf8');
        const map = JSON.parse(fs.readFileSync(file + '.map', 'utf8'));
        for (const source of map.sources) sources.add(path.basename(source));
        const ast = parseSync(js, { configFile: false, babelrc: false }).program;
        for (const node of ast.body) {
            const spec = node.source?.value;
            if (spec?.startsWith('./')) visit(path.resolve(path.dirname(file), spec));
        }
    }
    visit(entry);
    return { sources, bytes: [...seen].reduce((bytes, file) => bytes + fs.statSync(file).size, 0) };
}

test('REQ-R4D-01: carga inicial acotada, módulos diferidos ausentes y 100% de chunks cacheados', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'run4-js-'));
    try {
        const script = path.join(root, 'scripts/build.cjs');
        const raw = execFileSync(process.execPath, [script, '--out', out, '--json'], { cwd: root, encoding: 'utf8' });
        const build = JSON.parse(raw);
        const dir = path.join(out, 'js/chunks');
        const files = fs.readdirSync(dir).filter(name => name.endsWith('.js'));
        const startup = inspectStartup(path.join(out, 'js/app.js'));
        const allChunkSources = new Set(files.flatMap(file =>
            JSON.parse(fs.readFileSync(path.join(dir, file + '.map'), 'utf8')).sources.map(source => path.basename(source))));
        // Fixed v1.7.175 baseline in REQ-R4D-03. Budget includes static shared chunks.
        expect(build.bundleBytes).toBeLessThan(3648582 * 0.85);
        expect(startup.bytes).toBeLessThan(3648582 * 0.80);
        expect(fs.readFileSync(script, 'utf8')).toMatch(/splitting:\s*true/);
        expect(files.length).toBeGreaterThan(1);
        expect(files).toHaveLength(build.chunks);
        expect(deferredModules.filter(file => startup.sources.has(file))).toEqual([]);
        expect(deferredModules.filter(file => !allChunkSources.has(file))).toEqual([]);
        expect(files.filter(name => !build.precache.includes('./js/chunks/' + name))).toEqual([]);
        expect(build.precache.some(url => url.endsWith('.map'))).toBe(false);
    } finally {
        fs.rmSync(out, { recursive: true, force: true });
    }
}, 60000);
