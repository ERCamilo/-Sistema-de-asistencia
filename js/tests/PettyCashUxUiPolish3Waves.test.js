/**
 * Contratos de diseño UX/UI (Olas 1, 2 y 3) derivados de la auditoría Playwright + EGM.
 * Verifica en fuente:
 *   - Ola 1: 3 columnas solo en >= 1440px (o con menú colapsado a riel en >= 1280px),
 *     sin scroll horizontal oculto en .pcn-deck-selectors, deck móvil compacto con
 *     padding inferior seguro, y altura calc(100dvh - 92px) sin doble scroll vertical.
 *   - Ola 2: wrap en .pcn-filters (sin scroll anidado), trash SVG en .pcn-del (no '✕'),
 *     role="region" en escritorio, footer siempre con border-top y flex-wrap controlado,
 *     campos fiscales sin recorte excesivo, y aclaración de pendientes en POR REVISAR.
 *   - Ola 3: transiciones con prefers-reduced-motion, color-scheme: dark en inputs,
 *     barra roja cuando saldo < 0, tokens alineados al shell, signo '− ' consistente,
 *     pin de 32px en DesktopNav y atenuación de activo duplicado en .sidebar-frequent.
 */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

describe('UX/UI Polish — Ola 1 (Layout, overflow y scrolls)', () => {
    const css = read('css/pettycash-screen.css');

    test('la vista de 3 columnas se activa en >= 1440px o con menú compacto en >= 1280px', () => {
        expect(css).toMatch(/@media\s*\(min-width:\s*1440px\)/);
        expect(css).toMatch(/app-sidebar\[data-compact\]/);
        expect(css).not.toMatch(/@media\s*\(min-width:\s*1280px\)\s*\{\s*\.pcn-work\s*\{[^}]*\}\s*\.pcn-side\s+\.pcn-body\s*\{\s*display:\s*grid;/);
    });

    test('la barra superior no oculta botones CRUD tras overflow-x: auto', () => {
        const blocks = [...css.matchAll(/\.pcn-deck-selectors\s*\{[^}]+\}/g)].map((m) => m[0]);
        const desktop = blocks.find((b) => b.includes('flex-direction: row')) || '';
        expect(desktop).not.toMatch(/overflow-x:\s*auto/);
        expect(desktop).toMatch(/flex-wrap:\s*wrap/);
    });

    test('la pantalla de escritorio descuenta la altura real de la cabecera (>= 92px) para evitar scroll fantasma', () => {
        expect(css).toMatch(/height:\s*calc\(100dvh\s*-\s*9[0-9]px\)/);
    });

    test('en móvil el deck es compacto, oculta .pcn-period-head duplicado y reserva espacio inferior para nav', () => {
        expect(css).toMatch(/@media\s*\(max-width:\s*959px\)/);
        expect(css).toMatch(/\.pcn-deck-selectors\s+\.pcn-period-head/);
        expect(css).toMatch(/padding-bottom:\s*1[3-6][0-9]px/);
    });
});

describe('UX/UI Polish — Ola 2 (Claridad, Poka-Yoke, filtros y ARIA)', () => {
    const css = read('css/pettycash-screen.css');
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');
    const editorUiJs = read('js/modules/features/pettycash/PettyCashEditorUi.js');

    test('los filtros hacen wrap sin scroll horizontal anidado', () => {
        const line = css.match(/\.pcn-filters\s*\{[^}]+\}/)?.[0] || '';
        expect(line).toMatch(/flex-wrap:\s*wrap/);
        expect(line).not.toMatch(/overflow-x:\s*auto/);
    });

    test('el botón eliminar de cada tarjeta usa icono de papelera SVG en vez de "✕"', () => {
        expect(screenJs).toMatch(/class="pcn-del"[^>]*>.*<svg/s);
        expect(screenJs).not.toMatch(/class="pcn-del"[^>]*>✕<\/button>/);
    });

    test('fitEditorScreen ajusta role="region" en escritorio y role="dialog" en móvil', () => {
        expect(editorUiJs).toMatch(/setAttribute\('role',\s*wide\s*\?\s*'region'\s*:\s*'dialog'\)/);
        expect(editorUiJs).toMatch(/aria-modal/);
    });

    test('.pcn-footer base tiene border-top y mantiene botones en una fila en escritorio', () => {
        const base = css.match(/\.pcn-footer\s*\{[^}]+\}/)?.[0] || '';
        expect(base).toMatch(/border-top:\s*1px solid var\(--pcn-line\)/);
        expect(css).toMatch(/\.pcn-side\s+\.pcn-footer\s*\{[^}]*flex-wrap:\s*nowrap/);
    });

    test('el encabezado POR REVISAR aclara cuando incluye sin comprobante / otra empresa y el panel vacío suma atención real', () => {
        expect(screenJs).toMatch(/counts\?\.respaldo/);
        expect(screenJs).toMatch(/counts\?\.otra/);
        expect(screenJs).toMatch(/data-pcn-section/);
    });

    test('en escritorio las columnas del formulario evitan truncar NCF y fecha', () => {
        expect(css).toMatch(/\.pcn-grid\s*\{[^}]*minmax\(160px,\s*1fr\)/);
    });
});

describe('UX/UI Polish — Ola 3 (Movimiento, coherencia visual, tokens y nits)', () => {
    const css = read('css/pettycash-screen.css');
    const navCss = read('css/sidebar-shell.css');
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');

    test('panel lateral y backdrop tienen transiciones suaves respetando prefers-reduced-motion', () => {
        expect(css).toMatch(/@keyframes\s+pcnFadeIn/);
        expect(css).toMatch(/@keyframes\s+pcnSheetUp/);
        expect(css).toMatch(/prefers-reduced-motion:\s*reduce[^}]*\.pcn-side/);
    });

    test('los inputs declaran color-scheme: dark y --pcn-* mapea tokens del shell', () => {
        const inputRule = css.match(/\.pcn-input\s*\{[^}]+\}/)?.[0] || '';
        expect(inputRule).toMatch(/color-scheme:\s*dark/);
        expect(css).toMatch(/--pcn-panel:\s*var\(--panel,/);
        expect(css).toMatch(/--pcn-line:\s*var\(--border,/);
    });

    test('la barra de progreso cambia a rojo cuando saldo < 0', () => {
        expect(screenJs).toMatch(/data-over="\$\{saldo < 0\}"/);
        expect(css).toMatch(/\.pcn-track\[data-over="true"\]\s*>\s*span\s*\{[^}]*background:\s*var\(--pcn-bad\)/);
    });

    test('el saldo negativo usa signo "− " consistente antes de RD$', () => {
        expect(screenJs).toMatch(/const rdSigned =/);
    });

    test('el pin del sidebar en escritorio mide 32px y atenúa el activo duplicado en Más usadas', () => {
        expect(navCss).toMatch(/\.sidebar-pin\s*\{[^}]*width:\s*32px/);
        expect(navCss).toMatch(/\.sidebar-frequent\s+\.sidebar-child\.active/);
    });
});

describe('UX/UI Polish — Ola 4 (2.ª ronda Goldfish)', () => {
    const css = read('css/pettycash-screen.css');
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');
    const editorUiJs = read('js/modules/features/pettycash/PettyCashEditorUi.js');
    const uiJs = read('js/modules/features/pettycash/PettyCashUI.js');

    test('en modal móvil bloquea scroll del fondo y marca .pcn-deck / .pcn-list-pane como inert', () => {
        expect(editorUiJs).toMatch(/documentElement\.style\.overflow/);
        expect(editorUiJs).toMatch(/inert/);
    });

    test('en móvil .pcn-tools se mantiene en una sola fila horizontal y .pcn-split mide 44px', () => {
        expect(css).toMatch(/@media\s*\(max-width:\s*959px\)[\s\S]*\.pcn-tools\s*\{[^}]*flex-wrap:\s*nowrap/);
        expect(css).toMatch(/\.pcn-split\s*\{[^}]*height:\s*44px/);
    });

    test('baja la saturación cian: filtro activo usa tinta suave y botón de orden es neutro', () => {
        expect(css).toMatch(/\.pcn-filter\[aria-pressed="true"\]\s*\{[^}]*color-mix\(/);
        expect(css).toMatch(/\.pcn-sort-select,\s*\.pcn-sort-dir\s*\{[^}]*background:\s*#172033/);
    });

    test('badge RESTO usa gris neutro (ámbar solo para POR REVISAR)', () => {
        expect(css).toMatch(/\[data-pcn-section="rest"\]\s+b\s*\{[^}]*background:\s*var\(--pcn-line\)/);
    });

    test('botón eliminar centrado verticalmente y con aria-label único por registro', () => {
        expect(css).toMatch(/\.pcn-del\s*\{[^}]*top:\s*50%[^}]*translateY\(-50%\)/);
        expect(screenJs).toMatch(/aria-label="Eliminar \$\{esc\(formatPettyCashRecordNumber\(m\.recordNumber\)\)\}/);
    });

    test('en escritorio apilado (<1440px) el placeholder vacío es compacto y el botón Guardar no queda oculto', () => {
        expect(css).toMatch(/\.pcn-side\s+\.pcn-win--empty\s*\{[^}]*min-height:\s*96px/);
        expect(css).toMatch(/\.pcn-card\s*\{[^}]*transition:\s*border-color/);
    });

    test('ordena con etiqueta corta "N.º registro", placeholder móvil corto y CRUD de proyecto junto al select de Proyecto', () => {
        expect(uiJs).toMatch(/value="recordNumber"[^>]*>N\.º registro<\/option>/);
        expect(uiJs).toMatch(/placeholder="Buscar factura, NCF o monto"/);
        const start = uiJs.indexOf('function _compactTopbar(');
        const topbar = uiJs.slice(start, uiJs.indexOf('function _officialLinkDiagnostic(', start));
        expect(topbar).toMatch(/pcDeleteProject/);
        expect(topbar.indexOf('pcDeleteProject')).toBeLessThan(topbar.indexOf('data-pcn-period'));
    });
});

describe('UX/UI Polish — Ola 5 (Recorte flex, menús Más y separación visual)', () => {
    const css = read('css/pettycash-screen.css');
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');
    const editorJs = read('js/modules/features/pettycash/PettyCashReceiptEditor.js');
    const uiJs = read('js/modules/features/pettycash/PettyCashUI.js');

    test('los acordeones y bloques de .pcn-form no se aplastan ni cortan en flexbox', () => {
        expect(css).toMatch(/\.pcn-form\s*>\s*\*\s*\{[^}]*flex:\s*0\s+0\s+auto/);
        expect(css).toMatch(/\.pcn-fold\s*\{[^}]*flex:\s*0\s+0\s+auto/);
    });

    test('la barra de progreso roja se llena al 100% si saldo < 0 aunque fondo sea 0', () => {
        expect(screenJs).toMatch(/reposiciones\s*>\s*0[\s\S]{0,120}gastos\s*>\s*0\s*\?\s*100\s*:\s*0/);
    });

    test('la botonera superior agrupa acciones secundarias de proyecto detrás de un menú Más y usa botones reales', () => {
        const start = uiJs.indexOf('function _compactTopbar(');
        const topbar = uiJs.slice(start, uiJs.indexOf('function _officialLinkDiagnostic(', start));
        expect(topbar).toMatch(/<details[^>]*class="pcn-menu"/);
        expect(topbar).toMatch(/pcEditProject/);
        expect(topbar).toMatch(/pcEditProjectFiscal/);
        expect(topbar).toMatch(/pcDeleteProject/);
        expect(topbar).toMatch(/pcNewProject/);
        expect(css).toMatch(/\.pcn-link\s*\{[^}]*border:\s*1px\s+solid/);
    });

    test('los chips de campos sobre la foto se envuelven completos con separador visual distinto de las acciones', () => {
        expect(css).toMatch(/\.pcn-chips\s*\{[^}]*flex-wrap:\s*wrap/);
        expect(css).toMatch(/\.pcn-chips\s*\{[^}]*border-bottom:\s*1px\s+solid/);
    });

    test('debajo de la foto solo quedan visibles las acciones principales y las demás van en menú Más', () => {
        expect(editorJs).toMatch(/<details[^>]*class="pcn-menu pcn-menu--tools"/);
        expect(editorJs).toMatch(/Más/);
        expect(editorJs).toMatch(/Ver comprobante/);
        expect(editorJs).toMatch(/Reescanear/);
    });
});


