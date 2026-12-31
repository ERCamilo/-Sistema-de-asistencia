/**
 * TDD contracts for PettyCash UX v3:
 * 1. Contextual editor queue navigation (pending vs reviewed vs filtered list)
 * 2. Compact sticky inbox header: expandable search, Filtros dropdown, separate
 *    sort controls (default: invoiceDate desc), collapsible sections & DGII NCF
 *    subgroups (only shown when count > 0)
 * 3. Excel button visible in top deck actions; Cerrar periodo inside Periodo menu
 */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

describe('PettyCash UX v3 — 1. Navegador contextual del editor', () => {
    const uiJs = read('js/modules/features/pettycash/PettyCashUI.js');
    const editorJs = read('js/modules/features/pettycash/PettyCashReceiptEditor.js');

    test('PettyCashUI usa queueForMovement contextual en vez de solo attentionQueueIds', () => {
        expect(uiJs).toMatch(/function queueForMovement\(period,\s*currentId\)/);
        expect(uiJs).toMatch(/queue:\s*\(\(\)\s*=>\s*\{[\s\S]*queueForMovement\(period,\s*mov\.id\)/);
        expect(uiJs).toMatch(/window\.pcEditorQueue\s*=[\s\S]*queueForMovement\(/);
    });

    test('queueNavHTML muestra title contextual en el contador', () => {
        expect(editorJs).toMatch(/title="\$\{esc\(queue\.label \|\| ''\)\}"/);
    });
});

describe('PettyCash UX v3 — 2. Header sticky, filtros dropdown, orden separado y grupos NCF', () => {
    const uiJs = read('js/modules/features/pettycash/PettyCashUI.js');
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');
    const reviewJs = read('js/modules/features/pettycash/PettyCashReceiptReview.js');
    const css = read('css/pettycash-screen.css');

    test('el orden por defecto es invoiceDate descendente', () => {
        expect(uiJs).toMatch(/movementSortBy:\s*'invoiceDate'/);
        expect(uiJs).toMatch(/movementSortDirection:\s*'desc'/);
    });

    test('PettyCashReceiptReview exporta classifyNcfGroup y groupByNcfType con tipos DGII RD', () => {
        expect(reviewJs).toMatch(/export function classifyNcfGroup\(/);
        expect(reviewJs).toMatch(/export function groupByNcfType\(/);
        expect(reviewJs).toMatch(/B01|E31/);
        expect(reviewJs).toMatch(/B04|E34/);
    });

    test('PettyCashScreen renderiza cabecera sticky con Filtros dropdown y secciones colapsables', () => {
        expect(screenJs).toMatch(/data-pcn-inbox-sticky/);
        expect(screenJs).toMatch(/data-pcn-filters-menu/);
        expect(screenJs).toMatch(/pcToggleGroup/);
        expect(screenJs).toMatch(/groupByNcfType\(/);
        expect(css).toMatch(/\.pcn-inbox-sticky\s*\{[^}]*position:\s*sticky/);
    });

    test('PettyCashUI incluye búsqueda expandible con botón de lupa', () => {
        expect(uiJs).toMatch(/pcToggleSearchBar/);
        expect(uiJs).toMatch(/pcn-search-expand/);
    });
});

describe('PettyCash UX v3 — 3. Excel visible fuera y Cerrar periodo dentro de Periodo', () => {
    const uiJs = read('js/modules/features/pettycash/PettyCashUI.js');
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');

    test('PettyCashScreen muestra botón Excel visible en .pcn-deck-actions', () => {
        expect(screenJs).toMatch(/const excelBtn = `<button[^>]*data-app-fn="pcExportExcel"/);
        const deckIdx = screenJs.indexOf('class="pcn-deck-actions"');
        expect(deckIdx).toBeGreaterThan(-1);
        const deckSlice = screenJs.slice(deckIdx, deckIdx + 240);
        expect(deckSlice).toMatch(/\$\{excelBtn\}/);
    });

    test('PettyCashUI agrupa Cerrar periodo dentro de data-pcn-period-menu y quita _periodFooterHTML de _periodPanelNew', () => {
        expect(uiJs).toMatch(/data-pcn-period-menu/);
        const menuIdx = uiJs.indexOf('data-pcn-period-menu');
        const menuSlice = uiJs.slice(menuIdx, menuIdx + 900);
        expect(menuSlice).toMatch(/pcClosePeriod/);
        expect(menuSlice).toMatch(/pcNewPeriod/);
        const panelNewIdx = uiJs.indexOf('function _periodPanelNew(');
        const panelNewEnd = uiJs.indexOf('function _conciliacionBlock(');
        const panelNewSlice = uiJs.slice(panelNewIdx, panelNewEnd);
        expect(panelNewSlice).not.toMatch(/_periodFooterHTML/);
    });
});
