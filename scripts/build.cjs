#!/usr/bin/env node
/**
 * Production build → dist/ (what Cloudflare Pages publishes).
 *
 * Why: the app reached the phone as ~390 separate ES modules (~5.6 MB of
 * source). Requesting them in an import waterfall and parsing them all cost
 * ~2.75 s to first use on a 4G phone (4x CPU, brotli + HTTP/2); bundled and
 * minified it is ~1.5 s, 414 → 31 requests (measured 2026-10-11).
 *
 * Steps
 *   1. Copy the site into dist/, leaving out development-only files.
 *   2. Bundle js/app.js (and everything it imports) into dist/js/app.js —
 *      same path, so index.html, sw.js and the boot loader need no changes.
 *      Firebase stays external (loaded from gstatic at runtime).
 *   3. Regenerate dist/sw-precache-manifest.js from dist/ so the Service
 *      Worker precaches the bundle instead of the ~390 source modules.
 *
 * Source stays the source of truth: local development (any static server
 * on the repo root) and the Jest suite keep using the unbundled modules.
 *
 * Usage: npm run build            → ./dist
 *        node scripts/build.cjs --out <dir> [--json]
 * Kept honest by js/tests/BuildScript.test.js.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { transform } = require('lightningcss');
const { collectPrecacheAssets, renderManifest, MANIFEST_FILE } = require('./sw-precache.cjs');

const ROOT = path.resolve(__dirname, '..');
const ENTRY = 'js/app.js';

/** Top-level paths (relative to the repo root) that are never published. */
const EXCLUDED = new Set([
    '.git', '.github', '.githooks', '.claude', '.vscode', '.legacy-archive',
    '.firebaserc', '.gitignore',
    'node_modules', 'dist', 'css', 'docs', 'openspec', 'supabase', 'infra', 'scripts', '__mocks__',
    'package.json', 'package-lock.json', 'pnpm-lock.yaml',
    'jest.config.js', 'jest.emulator.config.cjs', 'jest.setup.js', 'babel.config.json',
    'firebase.json', 'firebase.sync-lab.json', 'firestore.rules', 'firestore.indexes.json', 'storage.rules',
    'capture_screenshots.js',
    // REQ-R1D-05: excluir prototipos, carpetas de pruebas/capturas y documentación interna de dist/
    'Onboarding-funcional.html', '_mobile_preview.html', 'pruebas', 'screenshots',
    'design.md', 'ROADMAP_BASE_SA_MINI_INTEGRACION.md', 'README.md'
]);
/** Nested paths that are never published. */
const EXCLUDED_NESTED = new Set(['js/tests']);

function copySite(root, out) {
    const walk = (rel) => {
        const from = path.join(root, rel);
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
            const childRel = rel ? `${rel}/${entry.name}` : entry.name;
            if (!rel && EXCLUDED.has(entry.name)) continue;
            if (EXCLUDED_NESTED.has(childRel)) continue;
            const src = path.join(root, childRel);
            const dest = path.join(out, childRel);
            if (entry.isDirectory()) {
                fs.mkdirSync(dest, { recursive: true });
                walk(childRel);
            } else if (entry.isFile()) {
                fs.copyFileSync(src, dest);
            }
        }
    };
    fs.mkdirSync(out, { recursive: true });
    walk('');
}

function bundle(root, out) {
    const result = esbuild.buildSync({
        entryPoints: [path.join(root, ENTRY)],
        // REQ-R4A-01: preserve js/app.js and emit same-origin chunks.
        outdir: path.join(out, 'js'),
        entryNames: 'app',
        chunkNames: 'chunks/[name]-[hash]',
        splitting: true,
        bundle: true,
        format: 'esm',
        target: 'es2020',
        minify: true,
        sourcemap: 'linked',
        legalComments: 'none',
        external: ['https://*'],
        logLevel: 'silent',
        metafile: true,
        allowOverwrite: true
    });
    const errors = result.errors || [];
    if (errors.length) throw new Error(`esbuild: ${errors.map(e => e.text).join('; ')}`);
    return result;
}

// REQ-R3C-01: preserve source order within each bundle.
const CORE_CSS = ['tokens', 'header', 'styles', 'navigation', 'attendance_ui', 'sidebar-shell', 'app-updates'];
const FEATURE_CSS = {
    diagnostics: ['firebase-diagnostics-lab'],
    profile: ['employee_profile'],
    onboarding: ['onboarding-v2'],
    'mini-import': ['mini-attendance-onboarding'],
    'projects-p2p': ['p2p-transfer', 'project-management', 'maintenance'],
    personnel: ['personnel'],
    payroll: ['payroll-redesign'],
    loans: ['loan-account'],
    settings: ['settings', 'sa-connections', 'nfc-test'],
    'voice-notes': ['voice-mvp', 'notes-center', 'voice-settings'],
    pettycash: ['pettycash-camera', 'pettycash-screen']
};

function compileCss(root, outfile, sources) {
    const { outputFiles } = esbuild.buildSync({
        write: false,
        stdin: {
            contents: sources.map(name => '@import "./' + name + '.css";').join('\n'),
            resolveDir: path.join(root, 'css'),
            loader: 'css'
        },
        outfile,
        bundle: true,
        minify: true,
        external: ['*.woff2'],
        logLevel: 'warning'
    });
    // Optimizar las reglas después de resolver los imports, sin combinar capas o paquetes independientes.
    const { code } = transform({ filename: outfile, code: Buffer.from(outputFiles[0].contents), minify: true });
    fs.mkdirSync(path.dirname(outfile), { recursive: true });
    fs.writeFileSync(outfile, code);
}

function rewriteStyles(out) {
    const index = path.join(out, 'index.html');
    const source = fs.readFileSync(index, 'utf8');
    const styles = /<link\b(?=[^>]*\brel=["']stylesheet["'])(?=[^>]*\bhref=["'](?:\.\/)?css\/)[^>]+>/gi;
    let first = true;
    const rewritten = source.replace(styles, () => {
        if (!first) return '';
        first = false;
        const preloads = ['sans', 'mono'].map(family =>
            '<link rel="preload" as="font" type="font/woff2" href="fonts/ibm-plex-' + family + '-400.woff2" crossorigin>'
        );
        return [...preloads, '<link rel="stylesheet" href="css/app-core.css">'].join('\n    ');
    });
    if (first) throw new Error('Missing source stylesheets in index.html');
    fs.writeFileSync(index, rewritten);
}

function buildStyles(root, out) {
    const listed = [...CORE_CSS, ...Object.values(FEATURE_CSS).flat()].map(name => name + '.css');
    const sources = fs.readdirSync(path.join(root, 'css')).filter(name => name.endsWith('.css'));
    if (new Set(listed).size !== listed.length || listed.length !== sources.length ||
        sources.some(name => !listed.includes(name))) {
        throw new Error('CSS bundle mapping must contain every source sheet exactly once');
    }
    compileCss(root, path.join(out, 'css/app-core.css'), CORE_CSS);
    for (const [feature, group] of Object.entries(FEATURE_CSS)) {
        compileCss(root, path.join(out, 'css/features', feature + '.css'), group);
    }
    rewriteStyles(out);
}

function build({ root = ROOT, out = path.join(ROOT, 'dist'), log = console.log } = {}) {
    const started = Date.now();
    fs.rmSync(out, { recursive: true, force: true });
    copySite(root, out);
    const result = bundle(root, out);
    buildStyles(root, out);
    const assets = collectPrecacheAssets(out);
    fs.writeFileSync(path.join(out, MANIFEST_FILE), renderManifest(assets));

    const bundled = Object.keys(result.metafile.inputs).length;
    const bytes = fs.statSync(path.join(out, ENTRY)).size;
    const chunksDir = path.join(out, 'js/chunks');
    const files = fs.readdirSync(chunksDir).filter(name => name.endsWith('.js'));
    const chunkBytes = files.reduce((sum, name) => sum + fs.statSync(path.join(chunksDir, name)).size, 0);
    log(`✓ dist ready in ${Date.now() - started} ms — ${bundled} modules → ${ENTRY} (${(bytes / 1024).toFixed(0)} KB), ${files.length} chunks (${(chunkBytes / 1024).toFixed(0)} KB), ${assets.length} precached assets`);
    return { out, bundledModules: bundled, bundleBytes: bytes, chunks: files.length, chunkBytes, precache: assets, warnings: result.warnings };
}

module.exports = { build, EXCLUDED, EXCLUDED_NESTED };

if (require.main === module) {
    const i = process.argv.indexOf('--out');
    const out = i > -1 ? path.resolve(process.argv[i + 1]) : undefined;
    const json = process.argv.includes('--json');
    try {
        const result = build({ ...(out ? { out } : {}), log: json ? () => {} : console.log });
        if (json) {
            const { bundledModules, bundleBytes, chunks, chunkBytes, precache } = result;
            console.log(JSON.stringify({ out: result.out, bundledModules, bundleBytes, chunks, chunkBytes, precache }));
        }
    } catch (error) {
        console.error(`✗ build failed: ${error.message}`);
        process.exitCode = 1;
    }
}
