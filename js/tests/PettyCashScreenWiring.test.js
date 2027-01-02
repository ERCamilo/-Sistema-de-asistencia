/**
 * Lista nueva dentro de Caja chica (PettyCashUI real, IndexedDB simulado):
 * definitiva, independientemente de la preferencia experimental anterior.
 */
import { loadPettyCashScreen, PettyCashTab, registerPettyCashGlobals } from '../modules/features/pettycash/PettyCashUI.js';
import { state } from '../modules/core/AppState.js';
import { DOMDiff } from '../modules/utils/DOMDiff.js';
import { eventBus } from '../modules/core/Events.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';

const COMPANY = '130456781';
const factura = (id, over = {}) => ({
    id, projectId: 'c1', periodId: 'p1', recordNumber: Number(id.replace(/\D/g, '')) || 1, type: 'gasto', hasReceipt: true, receiptStatus: 'uploaded',
    paidTo: `Comercio ${id}`, rncEmisor: '130123454', cliente: 'Torre Naco SRL', rncCliente: COMPANY, ncf: `B01${String(Number(id.replace(/\D/g, ''))).padStart(8, '0')}`,
    date: '2026-10-12', fechaEmision: '2026-10-12', category: 'Materiales', subtotal: 1000, itbis: 180, total: 1180, amount: 1180, updatedAt: 1, ...over
});
const movimientos = () => [
    factura('g1'),                                                                                   // leída
    factura('g2', { subtotal: 850, itbis: 153, propina: 85, total: 1098, amount: 1098, ncf: 'B0100000202' }), // total no cuadra → por revisar
    factura('g3', { hasReceipt: false, receiptStatus: null, ncf: '', rncEmisor: '', rncCliente: '', amount: 350 }), // sin respaldo
    factura('g4', { rncCliente: '130123454', ncf: 'B0100000404' }),                                  // otra empresa
    factura('g5', { ncf: 'B0200000505', rncCliente: '' }),                                           // consumo
    { id: 'r1', projectId: 'c1', periodId: 'p1', recordNumber: 9, type: 'reposicion', amount: 5000, date: '2026-10-02', description: 'Reposición octubre', updatedAt: 1 }
];
const seed = (movements = movimientos(), settings = { newPettyCashScreen: true }, period = {}) => {
    state.settings = settings;
    state.pettyCash = {
        projects: [{ id: 'c1', name: 'Caja Norte', companyRnc: COMPANY }],
        periods: [{ id: 'p1', projectId: 'c1', label: 'Octubre', status: 'abierta', openingDate: '2026-10-01', closingDate: '2026-10-31', ...period }],
        movements, selectedProjectId: 'c1', selectedPeriodId: 'p1',
        movementSortBy: 'recordNumber', movementSortDirection: 'desc', movementSearchQuery: '',
        receiptQueueHiddenIds: [], form: null, periodForm: null, editMov: null
    };
};
beforeAll(() => loadPettyCashScreen());

const paint = () => { document.body.innerHTML = PettyCashTab(); };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const cards = () => [...document.querySelectorAll('[data-pcn-card]')].map((c) => c.dataset.pcnCard);

beforeAll(() => { registerPettyCashGlobals(); });
beforeEach(() => {
    window.render = jest.fn(paint);
    indexedDBService.getReceipt.mockResolvedValue(null);
    localStorage.clear();
});
afterEach(() => { state.pettyCash = null; state.settings = {}; document.body.innerHTML = ''; delete window.render; delete window.matchMedia; });

describe('REQ-R7A-01: pantalla definitiva', () => {
    test.each([{}, { newPettyCashScreen: false }, { newPettyCashScreen: true }])('preferencia antigua %j no cambia la vista', settings => {
        seed(movimientos(), settings); paint();
        expect(document.querySelector('[data-pcn-screen]')).not.toBeNull();
        expect(document.querySelector('[data-petty-cash-history]')).toBeNull();
    });
    test('encendido: saldo, filtros y tarjetas; sin la tabla vieja de pendientes ni el historial viejo', () => {
        seed();
        paint();
        expect(document.querySelector('[data-pcn-screen]')).not.toBeNull();
        expect(document.querySelector('[data-pcn-balance]').textContent).toContain('Saldo disponible');
        expect(document.querySelector('[data-petty-cash-history]')).toBeNull();
        expect(document.querySelector('[data-petty-cash-review-queue]')).toBeNull();
        expect(cards().sort()).toEqual(['g1', 'g2', 'g3', 'g4', 'g5', 'r1']);
    });
});

describe('estados y orden', () => {
    test('cada gasto muestra su estado derivado y los filtros cuentan bien', () => {
        seed(); paint();
        const state = (id) => document.querySelector(`[data-pcn-card="${id}"] [data-pcn-state]`)?.dataset.pcnState;
        expect(['g1', 'g2', 'g3', 'g4', 'g5'].map(state)).toEqual(['leida', 'revisar', 'respaldo', 'otra', 'consumo']);
        expect(document.querySelector('[data-pcn-card="r1"] [data-pcn-state]')).toBeNull();
        const count = (k) => document.querySelector(`[data-pcn-filter][data-arg="${k}"] b`).textContent;
        expect(['todos', 'revisar', 'respaldo', 'consumo', 'otra', 'leida'].map(count)).toEqual(['6', '1', '1', '1', '1', '1']);
    });
    test('por defecto lo que pide atención va primero (POR REVISAR) y el resto después', () => {
        seed(); paint();
        const order = cards();
        expect(order.slice(0, 3).sort()).toEqual(['g2', 'g3', 'g4']);
        expect(order.slice(3).sort()).toEqual(['g1', 'g5', 'r1']);
        expect(document.querySelector('[data-pcn-section="review"]').textContent).toContain('3');
    });
    test('pcToggleReviewFirst apaga el orden especial, lo recuerda y repinta', () => {
        seed(); paint();
        window.pcToggleReviewFirst();
        expect(state.pettyCash.reviewFirst).toBe(false);
        expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /petty/i.test(k)))).reviewFirst).toBe(false);
        expect(document.querySelectorAll('[data-pcn-section]')).toHaveLength(0);
        expect(cards()).toEqual(['r1', 'g5', 'g4', 'g3', 'g2', 'g1']);   // orden del historial: registro descendente
        window.pcToggleReviewFirst();
        expect(state.pettyCash.reviewFirst).toBe(true);
    });
    test('pcFilterState deja solo los de ese estado; un estado desconocido se ignora', () => {
        seed(); paint();
        window.pcFilterState('otra');
        expect(cards()).toEqual(['g4']);
        window.pcFilterState('inventado');
        expect(state.pettyCash.screenFilter).toBe('otra');
        window.pcFilterState('todos');
        expect(cards()).toHaveLength(6);
    });
    test('la búsqueda se combina con el filtro y los conteos reflejan lo buscado', () => {
        seed(); state.pettyCash.movementSearchQuery = 'g2'; paint();
        expect(cards()).toEqual(['g2']);
        expect(document.querySelector('[data-pcn-filter][data-arg="todos"] b').textContent).toBe('1');
    });
});

describe('REQ-R7A-02: pendientes fuera de la búsqueda', () => {
    test('pagina los pendientes adicionales y no altera los movimientos guardados', () => {
        const list = Array.from({ length: 61 }, (_, i) => factura(`g${i + 1}`, { reviewPending: true }));
        seed(list); state.pettyCash.movementSearchQuery = 'imposible'; paint();
        const snapshot = JSON.stringify(state.pettyCash.movements);
        expect(document.querySelectorAll('[data-pcn-outside-search] [data-pcn-card]')).toHaveLength(50);
        expect(document.querySelector('[data-pcn-outside-search]').textContent).toContain('61');
        window.pcLoadMoreMovements();
        expect(document.querySelectorAll('[data-pcn-outside-search] [data-pcn-card]')).toHaveLength(61);
        expect(JSON.stringify(state.pettyCash.movements)).toBe(snapshot);
    });
    test('mantiene pendientes no coincidentes accesibles sin duplicar ni inflar el contador', () => {
        seed([factura('g1', { reviewPending: true }), factura('g2', { reviewPending: true }), factura('g3')]);
        state.pettyCash.movementSearchQuery = 'g2';
        paint();
        const pending = document.querySelector('[data-pcn-outside-search]');
        expect(pending).not.toBeNull();
        expect(pending.querySelector('[data-pcn-card="g1"]')).not.toBeNull();
        expect(pending.querySelector('[data-pcn-card="g2"]')).toBeNull();
        expect(cards().sort()).toEqual(['g1', 'g2']);
        expect(document.querySelector('[data-pcn-filter][data-arg="todos"] b').textContent).toBe('1');
        window.pcFilterState('respaldo');
        expect(document.querySelector('[data-pcn-outside-search]')).toBeNull();
    });
});

describe('periodo cerrado y formularios', () => {
    test('cerrado: sin acciones ni borrar', () => {
        seed(movimientos(), { newPettyCashScreen: true }, { status: 'cerrada' });
        paint();
        expect(document.querySelector('[data-pcn-cta]')).toBeNull();
        expect(document.querySelector('[data-app-fn="pcDeleteMovement"]')).toBeNull();
    });
    test('el formulario de gasto manual sigue apareciendo al abrirlo', () => {
        seed(); paint();
        window.pcOpenForm('gasto');
        expect(document.getElementById('pc-amount')).not.toBeNull();
    });
    test('la cámara de la app por defecto; la del sistema si se apaga en Tests', () => {
        seed(); paint();
        expect(document.querySelector('[data-pcn-cta]').dataset.appFn).toBe('pcOpenCamera');
        state.settings.newReceiptCamera = false; paint();
        expect(document.querySelector('[data-pcn-cta] input[capture]')).not.toBeNull();
    });
});

describe('abrir un registro', () => {
    test('el editor va en la columna lateral y la tarjeta queda seleccionada', async () => {
        seed(); paint();
        window.pcOpenMovement('g2'); await flush();
        expect(document.querySelector('[data-pcn-side] [data-pcn-editor]')).not.toBeNull();
        expect(document.querySelector('[data-pcn-card="g2"]').dataset.selected).toBe('true');
        expect(document.getElementById('pce-total').value).toBe('1098');
    });
    test('REQ-R7A-02: declaración manual sobrevive al repintado y al guardado sin inventar respaldo', async () => {
        seed(); paint();
        window.matchMedia = jest.fn(() => ({ matches: false }));
        window.pcOpenMovement('g3'); await flush();
        const input = document.getElementById('pce-receipt');
        expect(input.checked).toBe(false);
        input.click();
        window.pcEditorMore();
        expect(document.getElementById('pce-receipt').checked).toBe(true);
        await window.pcSaveMovementEdit();
        const movement = state.pettyCash.movements.find(m => m.id === 'g3');
        expect(movement.hasReceipt).toBe(true);
        expect(movement.receiptStatus).toBeNull();
    });
    test('REQ-R7A-02: confirmar el borrador guarda también el contador del proyecto', async () => {
        seed([factura('g2', { reviewPending: true, localDraft: true })]);
        state.pettyCash.projects[0].nextRecordNumber = 3;
        window.matchMedia = jest.fn(() => ({ matches: false }));
        const save = jest.spyOn(PettyCashStore, 'save').mockResolvedValue(undefined);
        try {
            paint(); window.pcOpenMovement('g2'); await flush();
            await window.pcSaveMovementEdit();
            expect(save.mock.calls.map(([collection, item, opts]) => [collection, item.id, opts.source])).toEqual([
                ['projects', 'c1', 'receipt-confirm'], ['movements', 'g2', 'receipt-confirm']
            ]);
            expect(state.pettyCash.movements[0].reviewPending).toBe(false);
            expect(state.pettyCash.movements[0].localDraft).toBeUndefined();
        } finally { save.mockRestore(); }
    });
    test('REQ-R7A-02: un período cerrado rechaza el guardado incluso por invocación directa', async () => {
        seed([factura('g1')], { newPettyCashScreen: true }, { status: 'cerrada' });
        paint(); window.pcOpenMovement('g1'); await flush();
        const before = JSON.stringify(state.pettyCash.movements);
        document.getElementById('pce-amount').value = '1';
        const save = jest.spyOn(PettyCashStore, 'save').mockResolvedValue(undefined);
        try {
            await window.pcSaveMovementEdit();
            expect(save).not.toHaveBeenCalled();
            expect(JSON.stringify(state.pettyCash.movements)).toBe(before);
        } finally { save.mockRestore(); }
    });
    test('REQ-R7A-03: el foco entra al editor y vuelve al registro al cerrar', async () => {
        seed(); paint();
        window.render = jest.fn(() => {
            DOMDiff.apply(document.body, PettyCashTab());
            eventBus.emit('render:complete', { activeTab: 'pettycash' });
        });
        const selector = '[data-app-fn="pcOpenMovement"][data-arg="g2"]';
        document.querySelector(selector).focus();
        window.pcOpenMovement('g2'); await flush();
        expect(document.activeElement.closest('[data-pcn-side]')).not.toBeNull();
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(document.querySelector(selector));
    });
    test('el editor ofrece ir al siguiente registro por revisar (sin repetir ni salirse de la cola)', async () => {
        seed(); paint();
        window.pcOpenMovement('g2'); await flush();
        const label = document.querySelector('[data-pcn-queue]').textContent;
        expect(label).toMatch(/\d de 3/);
        const queue = ['g2', 'g3', 'g4'].sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));   // orden de la lista: registro descendente
        const at = queue.indexOf('g2');
        window.pcEditorQueue(1); await flush();
        expect(state.pettyCash.editMov).toBe(queue[(at + 1) % 3]);
        window.pcEditorQueue(-1); await flush();
        expect(state.pettyCash.editMov).toBe('g2');
    });
    test('un registro que no pide atención muestra «– de N» y salta al primero/último', async () => {
        seed(); paint();
        window.pcOpenMovement('g1'); await flush();
        expect(document.querySelector('[data-pcn-queue]').textContent).toContain('– de 3');
        window.pcEditorQueue(1); await flush();
        expect(['g2', 'g3', 'g4']).toContain(state.pettyCash.editMov);
    });
    test('al guardar en pantalla ancha pasa solo al siguiente por revisar; en teléfono se cierra', async () => {
        seed(); paint();
        window.matchMedia = jest.fn(() => ({ matches: true }));
        window.pcOpenMovement('g2'); await flush();
        await window.pcSaveMovementEdit();
        expect(['g3', 'g4']).toContain(state.pettyCash.editMov);
        state.pettyCash.editMov = null;
        window.matchMedia = jest.fn(() => ({ matches: false }));
        window.pcOpenMovement('g3'); await flush();
        await window.pcSaveMovementEdit();
        expect(state.pettyCash.editMov).toBeNull();
    });
});

describe('barra superior compacta', () => {
    const twoPeriods = () => {
        seed();
        state.pettyCash.periods.push({ id: 'p0', projectId: 'c1', label: 'Septiembre', status: 'cerrada', openingDate: '2026-09-01', closingDate: '2026-09-30' });
    };
    test('una sola barra: caja, periodo y acciones pequeñas, sin las tarjetas grandes de periodo', () => {
        twoPeriods(); paint();
        const bar = document.querySelector('[data-pcn-topbar]');
        expect(bar).not.toBeNull();
        expect(bar.querySelector('select[data-ui-change="pcSelectProject"]')).not.toBeNull();
        expect(bar.querySelector('select[data-pcn-period]').options).toHaveLength(2);
        expect(bar.querySelector('select[data-pcn-period]').value).toBe('p1');
        for (const fn of ['pcEditProject', 'pcEditProjectFiscal', 'pcDeleteProject', 'pcNewProject', 'pcNewPeriod']) {
            expect(bar.querySelector(`[data-app-fn="${fn}"]`)).not.toBeNull();
        }
        expect(document.querySelector('button[data-app-fn="pcSelectPeriod"]')).toBeNull();
        expect(document.body.textContent.split('Saldo total del proyecto')).toHaveLength(2);   // una sola vez (dentro de la tarjeta), no una fila grande aparte
    });
    test('elegir otro periodo en la lista usa el manejador de siempre', () => {
        twoPeriods(); paint();
        const select = document.querySelector('select[data-pcn-period]');
        expect(select.hasAttribute('onchange')).toBe(false);
        select.value = 'p0';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        expect(document.querySelector('select[data-pcn-period]').value).toBe('p0');
    });
    test('con más de un periodo, el saldo total del proyecto va dentro de la tarjeta de saldo', () => {
        twoPeriods(); paint();
        expect(document.querySelector('[data-pcn-balance] [data-pcn-project-total]')).not.toBeNull();
        seed(); paint();
        expect(document.querySelector('[data-pcn-project-total]')).toBeNull();
    });
    test('sin interruptor, la misma barra compacta', () => {
        seed(movimientos(), {}); paint();
        expect(document.querySelector('[data-pcn-topbar]')).not.toBeNull();
        expect(document.querySelector('[data-app-fn="pcNewPeriod"]')).not.toBeNull();
    });
});

describe('encabezado en la barra superior compartida', () => {
    test('con caja y periodo, el título, la barra de caja y el periodo van en el deck superior antes del saldo', () => {
        seed(); paint();
        const deck = document.querySelector('[data-pcn-screen] [data-pcn-deck]');
        const selectors = deck.querySelector('.pcn-deck-selectors');
        const order = [...selectors.children].map((el) => (el.matches('.pcn-page-title') ? 'title' : el.hasAttribute('data-pcn-topbar') ? 'topbar' : el.matches('.pcn-period-head') ? 'period' : '?'));
        expect(order.slice(0, 3)).toEqual(['title', 'topbar', 'period']);
        expect(deck.querySelector('[data-pcn-balance]')).not.toBeNull();
        expect(document.querySelector('.pc-wrap > .pcn-page-title')).toBeNull();
    });
    test('los botones de periodo (Excel, Cerrar periodo) siguen al final de la columna', () => {
        seed(); paint();
        const main = document.querySelector('[data-pcn-screen] .pcn-main');
        expect(main.lastElementChild.querySelector('[data-app-fn="pcExportExcel"]')).not.toBeNull();
    });
    test('sin ninguna caja, la barra queda arriba como antes', () => {
        seed(); state.pettyCash.projects = []; state.pettyCash.periods = []; state.pettyCash.selectedProjectId = null; state.pettyCash.selectedPeriodId = null; paint();
        expect(document.querySelector('[data-pcn-screen]')).toBeNull();
        expect(document.querySelector('[data-pcn-topbar]')).not.toBeNull();
    });
    test('con el editor abierto el encabezado sigue en el deck superior, no encima del editor', async () => {
        seed(); paint();
        window.pcOpenMovement('g2'); await flush();
        expect(document.querySelector('[data-pcn-screen] [data-pcn-deck] [data-pcn-topbar]')).not.toBeNull();
        expect(document.querySelector('[data-pcn-side] [data-pcn-topbar]')).toBeNull();
    });
});
