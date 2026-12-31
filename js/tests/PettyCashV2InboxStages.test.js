/**
 * TDD tests for the 5-stage Petty Cash v2 Inbox redesign.
 */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

describe('Etapa 1 — Header único, KPIs sin redundancia y menú + Registrar', () => {
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');
    const css = read('css/pettycash-screen.css');

    test('oculta Saldo total del proyecto cuando es igual al saldo del periodo', () => {
        expect(screenJs).toMatch(/Math\.abs\(Number\(projectTotal\)\s*-\s*Number\(saldo\)\)\s*>\s*0\.005/);
    });

    test('agrupa Gasto manual, Reposición y Archivos detrás de un menú + Registrar', () => {
        expect(screenJs).toMatch(/<details[^>]*class="pcn-menu pcn-menu--register"/);
        expect(screenJs).toMatch(/\+ Registrar/);
        expect(screenJs).toMatch(/data-app-fn="pcOpenForm" data-arg="gasto"/);
        expect(screenJs).toMatch(/data-app-fn="pcOpenForm" data-arg="reposicion"/);
        expect(screenJs).toMatch(/data-app-fn="pcOpenReceiptSourcePicker"/);
    });

    test('alinea el popover del menú + Registrar hacia la derecha para no salirse de pantalla', () => {
        expect(css).toMatch(/\.pcn-menu--register\s+\.pcn-menu-pop\s*\{[^}]*right:\s*0/);
    });
});

describe('Etapa 2 — Bandeja coherente y filas limpias estilo Gmail', () => {
    const screenJs = read('js/modules/features/pettycash/PettyCashScreen.js');
    const css = read('css/pettycash-screen.css');

    test('muestra resumen coherente Por atender / Listas / Todas derivado de los mismos conteos', () => {
        expect(screenJs).toMatch(/data-pcn-inbox-summary/);
        expect(screenJs).toMatch(/Por atender/);
        expect(screenJs).toMatch(/readyCount\s*=/);
    });

    test('la papelera de cada tarjeta se atenúa en escritorio y aparece al pasar el cursor o enfocar', () => {
        expect(css).toMatch(/\.pcn-card:hover\s+\.pcn-del/);
        expect(css).toMatch(/\.pcn-card:focus-within\s+\.pcn-del/);
    });
});

describe('Etapa 3 — Mesa de luz limpia (sin acciones muertas sin foto)', () => {
    const editorJs = read('js/modules/features/pettycash/PettyCashReceiptEditor.js');

    test('oculta o deshabilita Ver comprobante y Reescanear cuando no hay imagen cargada', () => {
        expect(editorJs).toMatch(/const hasLoadedMedia = !!source;/);
        expect(editorJs).toMatch(/hasLoadedMedia\s*\?\s*`<button[^>]*pcViewReceipt/);
        expect(editorJs).toMatch(/source\s*===\s*null\s*\|\|\s*rescan\.busy/);
    });
});

describe('Etapa 4 — Formulario honesto y Guardar y siguiente', () => {
    const editorJs = read('js/modules/features/pettycash/PettyCashReceiptEditor.js');

    test('no afirma "en orden" si faltan total, subtotal o RNC del emisor', () => {
        expect(editorJs).toMatch(/const missingFiscal =/);
        expect(editorJs).toMatch(/Falta:/);
    });

    test('el footer incluye Eliminar discreto a la izquierda y Guardar y siguiente cuando hay cola', () => {
        expect(editorJs).toMatch(/pcDeleteMovement/);
        expect(editorJs).toMatch(/Guardar y siguiente/);
    });
});

describe('Etapa 5 — Modo móvil real (acciones en 1 fila, más lista visible)', () => {
    const css = read('css/pettycash-screen.css');

    test('en móvil Tomar foto y + Registrar comparten una sola fila horizontal compacta', () => {
        expect(css).toMatch(/@media\s*\(max-width:\s*959px\)[\s\S]*\.pcn-deck-actions\s*\{[^}]*flex-direction:\s*row/);
    });
});

describe('Etapa 6 — Detalles de factura en 3 pestañas (Principal / Adicional / Artículos)', () => {
    const editorJs = read('js/modules/features/pettycash/PettyCashReceiptEditor.js');
    const editorUiJs = read('js/modules/features/pettycash/PettyCashEditorUi.js');
    const uiJs = read('js/modules/features/pettycash/PettyCashUI.js');
    const css = read('css/pettycash-screen.css');

    test('PettyCashEditorUi gestiona el estado tab (main | extra | items)', () => {
        expect(editorUiJs).toMatch(/tab:\s*'main'/);
        expect(editorUiJs).toMatch(/case\s+'tab':/);
    });

    test('PettyCashUI expone window.pcEditorTab conectado a editorAct', () => {
        expect(uiJs).toMatch(/window\.pcEditorTab\s*=\s*editorAct\('tab'\)/);
    });

    test('el editor renderiza las 3 pestañas con role="tablist" y paneles ocultables con hidden (sin perder inputs)', () => {
        expect(editorJs).toMatch(/role="tablist"/);
        expect(editorJs).toMatch(/data-arg="main"[^>]*>Principal/);
        expect(editorJs).toMatch(/data-arg="extra"[^>]*>Adicional/);
        expect(editorJs).toMatch(/data-arg="items"[^>]*>Artículos/);
        expect(editorJs).toMatch(/data-pcn-tabpanel="main"/);
        expect(editorJs).toMatch(/data-pcn-tabpanel="extra"/);
        expect(editorJs).toMatch(/data-pcn-tabpanel="items"/);
    });

    test('los estilos definen la barra segmentada .pcn-tabs y ocultan .pcn-tabpanel[hidden]', () => {
        expect(css).toMatch(/\.pcn-tabs\s*\{/);
        expect(css).toMatch(/\.pcn-tab\[aria-selected="true"\]\s*\{/);
        expect(css).toMatch(/\.pcn-tabpanel\[hidden\]\s*\{\s*display:\s*none/);
    });
});

describe('Etapa 7 — Bandeja a altura completa + Deck sobre el editor (estilo Mail/Linear)', () => {
    const css = read('css/pettycash-screen.css');

    test('en >= 1280px usa grid-template-areas "list deck" / "list side" con display: contents en .pcn-work', () => {
        expect(css).toMatch(/grid-template-areas:\s*"list deck"\s*"list side"/);
        expect(css).toMatch(/\.pcn-work\s*\{\s*display:\s*contents;/);
        expect(css).toMatch(/\.pcn-deck\s*\{\s*grid-area:\s*deck;/);
        expect(css).toMatch(/\.pcn-list-pane\s*\{\s*grid-area:\s*list;/);
        expect(css).toMatch(/\.pcn-side[^{]*\{\s*grid-area:\s*side;/);
    });
});






