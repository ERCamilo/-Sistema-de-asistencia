import fs from 'fs';
import path from 'path';
import { Header } from '../modules/ui/Header.js';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

function extractMediaBlock(css, query) {
    const startIdx = css.indexOf(query);
    if (startIdx === -1) return null;
    const openIdx = css.indexOf('{', startIdx);
    if (openIdx === -1) return null;
    let depth = 0;
    for (let i = openIdx; i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        else if (css[i] === '}' && --depth === 0) return css.slice(openIdx + 1, i);
    }
    return null;
}

describe('PR #563 (U.1) reconciliado sobre P1: pulido UX/UI sin regresiones', () => {
    test('Header muestra título centrado en escritorio para pettycash ("Caja chica")', () => {
        const html = Header({ companyName: 'Contrutek', activeTab: 'pettycash' });
        expect(html).toContain('data-header-screen-title');
        expect(html).toContain('Caja chica');
    });

    test('css/header.css oculta .header-screen-title en móvil y lo centra en >= 1024px con min-width: 0 en ambos lados', () => {
        const css = read('css/header.css');
        expect(css).toContain('.header-screen-title { display: none; }');
        const desktop = extractMediaBlock(css, '@media (min-width: 1024px)');
        expect(desktop).not.toBeNull();
        expect(desktop).toContain('.sa-obra .header-screen-title');
        expect(desktop).toMatch(/\.sa-obra \.header-left\s*\{[^}]*min-width:\s*0/);
        expect(desktop).toMatch(/\.sa-obra \.header-right\s*\{[^}]*min-width:\s*0/);
    });

    test('css/sidebar-shell.css amplía .sidebar-pin a 32px, atenúa activo duplicado en .sidebar-frequent y oculta .page-title-row en >= 1024px', () => {
        const css = read('css/sidebar-shell.css');
        expect(css).toMatch(/\.sidebar-shortcut-row\s*\{[^}]*32px/);
        expect(css).toMatch(/\.sidebar-pin\s*\{[^}]*width:\s*32px/);
        expect(css).toMatch(/\.sidebar-frequent \.sidebar-child\.active\s*\{[^}]*background:\s*transparent/);
        expect(css).toMatch(/@media\s*\(min-width:\s*1024px\)\s*\{\s*\.page-title-row\s*\{\s*display:\s*none;\s*\}/);
    });

    test('css/pettycash-screen.css aplica tokens del shell, color-scheme dark, tabular-nums, flex-wrap manteniendo 44px y animaciones reales con reduced-motion', () => {
        const css = read('css/pettycash-screen.css');
        expect(css).toContain('--pcn-bg: var(--bg, #0b1320)');
        expect(css).toContain('--pcn-panel: var(--panel, #131d2e)');
        expect(css).toContain('color-scheme: dark');
        expect(css).toMatch(/\.pcn-balance-value\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
        expect(css).toMatch(/\.pcn-footer\s*\{[^}]*border-top:\s*1px solid var\(--pcn-line\)/);
        expect(css).toMatch(/\.pcn-filters\s*\{[^}]*flex-wrap:\s*wrap/);
        // Ninguna regla .pcn-filter debe bajar de 44px
        const filterRules = [...css.matchAll(/\.pcn-filter\s*\{([^}]*)\}/g)].map(m => m[1]);
        expect(filterRules.length).toBeGreaterThan(0);
        for (const body of filterRules) {
            const mh = body.match(/min-height:\s*(\d+)px/);
            if (mh) expect(Number(mh[1])).toBeGreaterThanOrEqual(44);
        }
        // Animaciones reales (.pcn-backdrop / .pcn-side) estrictamente dentro de prefers-reduced-motion: no-preference
        expect(css).not.toContain('.pcn-sheet');
        expect(css).not.toContain('.pcn-editor-pane');
        expect(css).toContain('@keyframes pcnFadeIn');
        expect(css).toContain('@keyframes pcnPaneIn');
        const motionBlock = extractMediaBlock(css, '@media (prefers-reduced-motion: no-preference)');
        expect(motionBlock).not.toBeNull();
        expect(motionBlock).toMatch(/\.pcn-backdrop\s*\{[^}]*animation:\s*pcnFadeIn/);
        expect(motionBlock).toMatch(/\.pcn-side\s*\{[^}]*animation:\s*pcnPaneIn/);
    });
});
