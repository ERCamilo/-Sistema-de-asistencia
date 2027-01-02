import fs from 'fs';
import path from 'path';
import { Header } from '../modules/ui/Header.js';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('PR #563 (U.1) reconciliado sobre P1: pulido UX/UI sin regresiones', () => {
    test('Header muestra título centrado en escritorio para pettycash ("Caja chica")', () => {
        const html = Header({ companyName: 'Contrutek', activeTab: 'pettycash' });
        expect(html).toContain('data-header-screen-title');
        expect(html).toContain('Caja chica');
    });

    test('css/header.css oculta .header-screen-title en móvil y lo centra en >= 1024px', () => {
        const css = read('css/header.css');
        expect(css).toContain('.header-screen-title { display: none; }');
        expect(css).toMatch(/@media\s*\(min-width:\s*1024px\)[\s\S]*\.sa-obra \.header-screen-title/);
    });

    test('css/sidebar-shell.css amplía .sidebar-pin a 32px, atenúa activo duplicado en .sidebar-frequent y oculta .page-title-row en >= 1024px', () => {
        const css = read('css/sidebar-shell.css');
        expect(css).toMatch(/\.sidebar-shortcut-row\s*\{[^}]*32px/);
        expect(css).toMatch(/\.sidebar-pin\s*\{[^}]*width:\s*32px/);
        expect(css).toMatch(/\.sidebar-frequent \.sidebar-child\.active\s*\{[^}]*background:\s*transparent/);
        expect(css).toMatch(/@media\s*\(min-width:\s*1024px\)\s*\{\s*\.page-title-row\s*\{\s*display:\s*none;\s*\}/);
    });

    test('css/pettycash-screen.css aplica tokens del shell, color-scheme dark, tabular-nums, flex-wrap manteniendo 44px y animaciones con reduced-motion', () => {
        const css = read('css/pettycash-screen.css');
        expect(css).toContain('--pcn-bg: var(--bg, #0b1320)');
        expect(css).toContain('--pcn-panel: var(--panel, #131d2e)');
        expect(css).toContain('color-scheme: dark');
        expect(css).toMatch(/\.pcn-balance-value\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
        expect(css).toMatch(/\.pcn-footer\s*\{[^}]*border-top:\s*1px solid var\(--pcn-line\)/);
        expect(css).toMatch(/\.pcn-filters\s*\{[^}]*flex-wrap:\s*wrap/);
        // No regresión de altura táctil en filtros
        expect(css).toMatch(/\.pcn-filter\s*\{[^}]*min-height:\s*44px/);
        expect(css).not.toMatch(/\.pcn-filter\s*\{[^}]*min-height:\s*36px/);
        // Animaciones siempre dentro de prefers-reduced-motion: no-preference
        expect(css).toContain('@keyframes pcnFadeIn');
        expect(css).toContain('@keyframes pcnSheetUp');
        expect(css).toContain('@keyframes pcnPaneIn');
        expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*no-preference\)[\s\S]*pcnFadeIn/);
    });
});
