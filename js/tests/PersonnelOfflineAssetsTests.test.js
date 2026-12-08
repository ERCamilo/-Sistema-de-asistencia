import fs from 'fs';
import path from 'path';

describe('recursos offline del rediseño de Personal', () => {
    const projectRoot = path.resolve(__dirname, '..', '..');

    test('precarga la hoja de estilos enlazada por la aplicación', () => {
        const indexHtml = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
        const manifest = fs.readFileSync(path.join(projectRoot, 'sw-precache-manifest.js'), 'utf8');
        const loader = fs.readFileSync(path.join(projectRoot, 'js/modules/utils/LazyCss.js'), 'utf8');

        expect(indexHtml).toContain('href="css/personnel.css"');
        expect(manifest).toContain('"./css/personnel.css"');
        expect(loader).toContain("'personnel.css'");
    });

    test('mantiene las rutas del manifest dentro del origen que sirve la aplicación', () => {
        const manifest = JSON.parse(
            fs.readFileSync(path.join(projectRoot, 'manifest.json'), 'utf8')
        );

        expect(manifest.id).toBe('./index.html');
        expect(manifest.start_url).toBe('./');
        expect(manifest.scope).toBe('./');
        // Relative scope: both root deployments and subdirectories must stay same-origin.
        const manifestUrl = 'https://app.test/subdir/manifest.json';
        const scope = new URL(manifest.scope, manifestUrl);
        expect(new URL(manifest.start_url, manifestUrl).href).toBe(scope.href);
        expect(new URL(manifest.file_handlers[0].action, manifestUrl).href).toBe(scope.href);
        manifest.shortcuts.forEach(shortcut => {
            expect(new URL(shortcut.url, manifestUrl).origin).toBe(scope.origin);
            expect(new URL(shortcut.url, manifestUrl).pathname).toBe(scope.pathname);
            expect(shortcut.url).toMatch(/^\.\/\?/);
        });
    });
});
