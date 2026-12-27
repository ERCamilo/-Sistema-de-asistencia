// REQ-R3D-01: permanent guard for the published CSS and offline fonts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const files = fs.readdirSync(path.join(root, 'css')).filter(name => name.endsWith('.css'));
const fontNames = [
    ...[400, 500, 600, 700].map(weight => 'ibm-plex-sans-' + weight + '.woff2'),
    ...[400, 600, 700].map(weight => 'ibm-plex-mono-' + weight + '.woff2')
];
const layers = '@layer tokens, reset, base, layout, components, features, utilities;';

test('REQ-R3A: published HTML and CSS use local Plex fonts', () => {
    for (const page of ['index.html', 'privacy.html', 'delete-account.html']) {
        expect(read(page)).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    }
    const css = read('css/tokens.css');
    for (const name of fontNames) {
        const header = fs.readFileSync(path.join(root, 'fonts', name)).subarray(0, 4);
        expect(header.toString()).toBe('wOF2');
        expect(css).toContain(name);
    }
    expect(css.match(/font-display:\s*swap/g)).toHaveLength(7);
    expect(css).toMatch(/--font-sans:\s*'IBM Plex Sans'/);
    expect(css).toMatch(/--font-mono:\s*'IBM Plex Mono'/);
    expect(read('THIRD_PARTY_NOTICES.md')).toContain('SIL OFL 1.1');
});

test('REQ-R3B: every source sheet is layered and transitions name their properties', () => {
    expect(read('css/tokens.css').startsWith(layers)).toBe(true);
    for (const name of ['bg', 'panel', 'panel-2', 'hover', 'border', 'text', 'text-dim',
        'text-faint', 'accent', 'on-accent', 'good', 'warn', 'bad']) {
        expect(read('css/tokens.css')).toMatch(new RegExp('--' + name + ':\\s*oklch'));
    }
    expect(read('css/tokens.css')).toContain('--shadow:');
    for (const file of files) {
        const css = read('css/' + file);
        expect(css).toMatch(/@layer (tokens|reset|base|layout|components|features|utilities)\s*\{/);
        expect(css).not.toMatch(/\b(?:transition\s*:\s*all|Roboto|Inter)\b/);
    }
});

test('REQ-R3C: production keeps one initial stylesheet and reduces its CSS payload', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'run3-css-'));
    try {
        execFileSync(process.execPath, ['scripts/build.cjs', '--out', out], { cwd: root });
        const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
        expect(html.match(/<link\b[^>]*rel="stylesheet"[^>]*>/g))
            .toEqual(['<link rel="stylesheet" href="css/app-core.css">']);
        const dir = path.join(out, 'css', 'features');
        const deferred = fs.readdirSync(dir).sort();
        expect(deferred).toEqual(['diagnostics.css', 'loans.css', 'mini-import.css', 'onboarding.css',
            'payroll.css', 'personnel.css', 'pettycash.css', 'profile.css', 'projects-p2p.css',
            'settings.css', 'voice-notes.css']);
        const core = fs.statSync(path.join(out, 'css', 'app-core.css')).size;
        const total = core + deferred.reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
        expect(core).toBeLessThan(1056186 * 0.3);
        expect(total).toBeLessThan(1056186 * 0.85);
    } finally {
        fs.rmSync(out, { recursive: true, force: true });
    }
}, 60000);

test('el registro del ángulo de sincronización precede a la capa base', () => {
    expect(read('css/styles.css')).toMatch(
        /\}\s*\}\s*\/\*[^*]*@property[^*]*\*\/\s*@property --cloud-angle\s*\{[^}]*\}\s*@layer base\s*\{/
    );
});
