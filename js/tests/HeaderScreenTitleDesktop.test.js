/**
 * Contratos de UI para el título centrado de pantalla en el header desktop (≥1024px)
 * y el ocultamiento de títulos internos redundantes para ganar espacio vertical.
 */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

describe('Desktop Header — título de pantalla centrado', () => {
    const headerJs = read('js/modules/ui/Header.js');
    const headerCss = read('css/header.css');
    const sidebarCss = read('css/sidebar-shell.css');
    const pettyCss = read('css/pettycash-screen.css');

    test('Header.js mapea pettycash a "Caja chica" en _HEADER_SUBTITLE', () => {
        expect(headerJs).toMatch(/'pettycash'\s*:\s*'Caja chica'/);
    });

    test('Header.js renderiza data-header-screen-title usando subtitle validado con Object.hasOwn', () => {
        expect(headerJs).toMatch(/Object\.hasOwn\(_HEADER_SUBTITLE,\s*activeTab\)/);
        expect(headerJs).toMatch(/subtitle\s*\?\s*`<span class="header-screen-title" data-header-screen-title>\$\{escapeHTML\(subtitle\)\}<\/span>`\s*:\s*''/);
    });

    test('css/header.css oculta .header-screen-title en móvil y lo centra en grid de 3 columnas en ≥1024px', () => {
        expect(headerCss).toMatch(/\.header-screen-title\s*\{\s*display:\s*none;?\s*\}/);
        const desktopBlock = headerCss.slice(headerCss.indexOf('/* Desktop centered screen title */'));
        expect(headerCss).toContain('/* Desktop centered screen title */');
        expect(desktopBlock).toMatch(/@media\s*\(min-width:\s*1024px\)/);
        expect(desktopBlock).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/);
        expect(desktopBlock).toMatch(/\.sa-obra\s+\.sa-context\s+\.header-context-sub\s*\{\s*display:\s*none;?\s*\}/);
    });

    test('css/sidebar-shell.css oculta .page-title-row en desktop ≥1024px', () => {
        expect(sidebarCss).toMatch(/@media\s*\(min-width:\s*1024px\)\s*\{\s*\.page-title-row\s*\{\s*display:\s*none;?\s*\}\s*\}/);
    });

    test('css/pettycash-screen.css oculta .pcn-deck-selectors .pcn-page-title desde ≥1024px', () => {
        const idx1024 = pettyCss.indexOf('@media (min-width: 1024px)');
        const idx1280 = pettyCss.indexOf('@media (min-width: 1280px)');
        expect(idx1024).toBeGreaterThan(-1);
        expect(idx1280).toBeGreaterThan(idx1024);
        const block1024 = pettyCss.slice(idx1024, idx1280);
        expect(block1024).toMatch(/\.pcn-deck-selectors\s+\.pcn-page-title\s*\{\s*display:\s*none;?\s*\}/);
    });
});
