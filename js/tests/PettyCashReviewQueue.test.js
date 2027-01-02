import { loadPettyCashScreen, PettyCashTab } from '../modules/features/pettycash/PettyCashUI.js';
import { state } from '../modules/core/AppState.js';

function occurrences(source, text) {
    return source.split(text).length - 1;
}

describe('Caja Chica — registros pendientes de revisión', () => {
    beforeEach(() => {
        state.pettyCash = {
            projects: [{ id: 'p1', name: 'Obra' }],
            periods: [{
                id: 'per1',
                projectId: 'p1',
                label: 'Julio',
                status: 'abierta',
                openingDate: '2026-07-01'
            }],
            movements: [
                {
                    id: 'review-1',
                    projectId: 'p1',
                    periodId: 'per1',
                    recordNumber: 2,
                    type: 'gasto',
                    amount: 850,
                    date: '2026-07-30',
                    paidTo: 'Factura por revisar',
                    ncf: 'B010000002',
                    reviewPending: true
                },
                {
                    id: 'confirmed-1',
                    projectId: 'p1',
                    periodId: 'per1',
                    recordNumber: 1,
                    type: 'gasto',
                    amount: 500,
                    date: '2026-07-29',
                    paidTo: 'Movimiento confirmado'
                }
            ],
            selectedProjectId: 'p1',
            selectedPeriodId: 'per1',
            movementSortBy: 'recordNumber',
            movementSortDirection: 'desc',
            movementSearchQuery: 'confirmado',
            receiptQueueHiddenIds: [],
            form: null,
            periodForm: null,
            editMov: null
        };
    });

    afterEach(() => {
        state.pettyCash = null;
    });

    test('REQ-R7A-02: los pendientes no coincidentes siguen visibles y sin duplicados', () => {
        const html = PettyCashTab();
        expect(html).toContain('Pendientes fuera de la búsqueda');
        expect(html).toContain('Factura por revisar');
        expect(html).toContain('Movimiento confirmado');
        expect(occurrences(html, 'Factura por revisar')).toBe(1);
        expect(html.indexOf('Factura por revisar')).toBeLessThan(html.indexOf('Movimiento confirmado'));
    });

    test('los pendientes tienen acciones y no se mezclan con resultados', () => {
        document.body.innerHTML = PettyCashTab();
        const section = document.querySelector('[data-pcn-outside-search]');
        expect(section.querySelector('[data-app-fn="pcOpenMovement"][data-arg="review-1"]')).not.toBeNull();
        expect(section.querySelector('[data-app-fn="pcDeleteMovement"][data-arg="review-1"]')).not.toBeNull();
        expect(section.textContent).not.toContain('Movimiento confirmado');
    });
});

// REQ-R7A-01: esperar la vista diferida antes de comprobar el HTML definitivo.
beforeAll(() => loadPettyCashScreen());
