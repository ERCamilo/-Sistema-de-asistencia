/**
 * npm run build → dist/: lo que publica Cloudflare Pages.
 *
 * Contrato: dist/ es el sitio de siempre, pero con js/app.js empaquetado
 * (misma ruta, así index.html y sw.js no cambian), sin archivos de desarrollo,
 * y con un manifiesto de precache que apunta al paquete, no a los ~390 módulos.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

const projectRoot = path.resolve(__dirname, '../..');

// esbuild no corre dentro de jsdom: el build se ejecuta como lo hará
// Cloudflare, en un proceso Node aparte.
function runBuild(out) {
    const stdout = execFileSync(process.execPath, [path.join(projectRoot, 'scripts/build.cjs'), '--out', out, '--json'], {
        cwd: projectRoot, encoding: 'utf8'
    });
    return JSON.parse(stdout.trim().split('\n').pop());
}

describe('scripts/build.cjs', () => {
    let out;
    let result;
    let repoDistBefore;
    const repoDist = path.join(projectRoot, 'dist');
    const repoManifest = path.join(projectRoot, 'sw-precache-manifest.js');
    let repoManifestBefore;
    const read = rel => fs.readFileSync(path.join(out, rel), 'utf8');
    const exists = rel => fs.existsSync(path.join(out, rel));

    beforeAll(() => {
        out = fs.mkdtempSync(path.join(os.tmpdir(), 'asistencia-dist-'));
        repoDistBefore = fs.existsSync(repoDist) ? fs.statSync(repoDist).mtimeMs : null;
        repoManifestBefore = fs.readFileSync(repoManifest, 'utf8');
        result = runBuild(out);
    }, 60000);

    afterAll(() => {
        fs.rmSync(out, { recursive: true, force: true });
    });

    test('publica el sitio: páginas, PWA, estilos, cabeceras de Cloudflare y .well-known', () => {
        for (const rel of ['index.html', 'sw.js', 'manifest.json', '_headers', 'privacy.html', 'delete-account.html',
            'icon-192.png', 'css/app-core.css', 'css/features/profile.css', 'fonts/ibm-plex-sans-400.woff2', 'js/boot-loader.js', 'js/p2p/P2PCore.js']) {
            expect(exists(rel)).toBe(true);
        }
        const wellKnown = fs.readdirSync(path.join(projectRoot, '.well-known'));
        expect(wellKnown.length).toBeGreaterThan(0);
        for (const name of wellKnown) expect(exists(`.well-known/${name}`)).toBe(true);
    });

    test('REQ-R3C-02: el HTML de producción carga el núcleo y precarga las fuentes', () => {
        const index = read('index.html');
        expect(index.match(/<link rel="stylesheet"[^>]+>/g)).toEqual(['<link rel="stylesheet" href="css/app-core.css">']);
        expect(index).toContain('<link rel="preload" as="font" type="font/woff2" href="fonts/ibm-plex-sans-400.woff2" crossorigin>');
        expect(index).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
        expect(fs.readdirSync(path.join(out, 'css')).sort()).toEqual(['app-core.css', 'features']);
        expect(fs.readdirSync(path.join(out, 'css/features'))).toHaveLength(11);
        expect(fs.readdirSync(path.join(out, 'fonts')).filter(file => file.endsWith('.woff2'))).toHaveLength(7);
        expect(read('sw.js')).toBe(fs.readFileSync(path.join(projectRoot, 'sw.js'), 'utf8'));
        expect(read('index.html')).toContain('<script type="module" src="js/app.js"></script>');
    });

    test('no publica archivos de desarrollo (REQ-R1D-05)', () => {
        for (const rel of ['js/tests', 'node_modules', 'docs', 'openspec', 'supabase', 'scripts', 'infra', '.github', '.git',
            'package.json', 'pnpm-lock.yaml', 'jest.config.js', 'firestore.rules', 'dist',
            'Onboarding-funcional.html', '_mobile_preview.html', 'pruebas', 'screenshots',
            'design.md', 'ROADMAP_BASE_SA_MINI_INTEGRACION.md', 'README.md', 'ExtractedDashboard.js']) {
            expect(exists(rel)).toBe(false);
        }
    });

    test('REQ-R4A-03: app.js y los chunks solo importan módulos emitidos o externos', () => {
        const bundle = read('js/app.js');
        const chunks = fs.readdirSync(path.join(out, 'js/chunks')).filter(file => file.endsWith('.js'));
        expect(chunks.length).toBeGreaterThan(0);
        const imports = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;
        for (const file of ['js/app.js', ...chunks.map(name => 'js/chunks/' + name)]) {
            for (const [, spec] of read(file).matchAll(imports)) {
                const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
                expect(spec).not.toMatch(/^\.\.\//);
                expect(target).toMatch(/^js\/chunks\/[^/]+\.js$/);
                expect(exists(target)).toBe(true);
                expect(result.precache).toContain('./' + target);
            }
        }
        expect([bundle, ...chunks.map(name => read('js/chunks/' + name))]
            .some(source => source.includes('https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js'))).toBe(true);
        expect(bundle).toMatch(/\/\/# sourceMappingURL=app\.js\.map\s*$/);
        expect(exists('js/app.js.map')).toBe(true);
        expect(result.bundledModules).toBeGreaterThan(300);
        expect(result.bundleBytes).toBeLessThan(4 * 1024 * 1024);
    });

    test('el manifiesto de precache apunta al paquete, no a los módulos sueltos', () => {
        const manifest = read('sw-precache-manifest.js');
        expect(manifest).toContain('"./js/app.js"');
        expect(manifest).toContain('"./js/boot-loader.js"');
        expect(manifest).toContain('"./css/app-core.css"');
        expect(manifest).toContain('"./css/features/profile.css"');
        expect(manifest).toContain('"./fonts/ibm-plex-mono-400.woff2"');
        expect(manifest).not.toContain('"./css/employee_profile.css?v=2"');
        // El catálogo declarativo se publica/cachea; la política vive dentro del paquete.
        expect(manifest).toContain('"./app-release.json"');
        expect(JSON.parse(read('app-release.json')).version).toBe(JSON.parse(fs.readFileSync(path.join(projectRoot, 'app-release.json'), 'utf8')).version);
        expect(manifest).not.toContain('"./js/modules/services/PersistenceService.js"');
        expect(manifest).not.toContain('"./js/modules/features/payroll/PayrollUI.js"');
        const chunks = fs.readdirSync(path.join(out, 'js/chunks')).filter(file => file.endsWith('.js'));
        expect(chunks.length).toBe(result.chunks);
        expect(result.chunkBytes).toBeGreaterThan(0);
        for (const name of chunks) expect(manifest).toContain(JSON.stringify('./js/chunks/' + name));
        expect(result.precache.some(asset => asset.endsWith('.map'))).toBe(false);
        expect(result.precache.length).toBeLessThan(60 + chunks.length);
    });

    test('compilar hacia otra carpeta no modifica el repositorio', () => {
        // El manifiesto de desarrollo sigue listando los módulos sueltos…
        expect(fs.readFileSync(repoManifest, 'utf8')).toBe(repoManifestBefore);
        expect(repoManifestBefore).toContain('"./js/modules/services/PersistenceService.js"');
        // …y un dist/ local (si alguien compiló antes) queda intacto.
        expect(fs.existsSync(repoDist) ? fs.statSync(repoDist).mtimeMs : null).toBe(repoDistBefore);
    });

    test('todos los activos no-JS de APP_SHELL y el manifiesto de sw.js existen en dist/ (coherencia PWA)', () => {
        const swSrc = read('sw.js');
        const shellMatch = swSrc.match(/const\s+APP_SHELL\s*=\s*\[([\s\S]*?)\];/);
        expect(shellMatch).not.toBeNull();
        const shellEntries = [...shellMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
        expect(shellEntries.some((entry) => entry.startsWith('./screenshots/') || entry.endsWith('.css'))).toBe(false);

        for (const entry of shellEntries) {
            if (entry === './' || entry.endsWith('.js')) continue;
            const rel = entry.replace(/^\.\//, '').split('?')[0];
            expect({ entry, exists: exists(rel) }).toEqual({ entry, exists: true });
        }

        const manifestSrc = read('sw-precache-manifest.js');
        const mfMatch = manifestSrc.match(/self\.SW_PRECACHE_MANIFEST\s*=\s*\[([\s\S]*?)\];/);
        expect(mfMatch).not.toBeNull();
        const mfEntries = [...mfMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
        expect(mfEntries.length).toBeGreaterThan(0);
        for (const entry of mfEntries) {
            const rel = entry.replace(/^\.\//, '').split('?')[0];
            expect({ entry, exists: exists(rel) }).toEqual({ entry, exists: true });
        }
    });
});
