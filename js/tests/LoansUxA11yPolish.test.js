/**
 * @jest-environment jsdom
 */
import { state } from '../modules/core/AppState.js';
import { LoanAccountDetail, renderAccountModal } from '../modules/features/loans/LoanAccountView.js';
import { groupLoansByDay, PortfolioToolbar, PortfolioList, PortfolioSettled } from '../modules/features/loans/LoanPortfolioList.js';
import '../modules/features/loans/LoansDomActions.js';
import { notifyError } from '../modules/features/loans/LoanAccountController.js';

function makeEmployee(overrides = {}) {
    return {
        id: 'emp-1',
        name: 'Juan Pérez',
        employeeNumber: '101',
        status: 'active',
        loans: [
            {
                id: 'loan-1',
                principal: 1000,
                interestRate: 10,
                startDate: '2026-12-10',
                dueDate: '2026-12-20',
                status: 'active',
                payments: [],
                refinancings: []
            }
        ],
        ...overrides
    };
}

describe('Loans UX & A11y polish', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        state.employees = [makeEmployee()];
        state.positions = [];
        state.payrolls = [];
        state.loansLedger = {
            selectedEmployeeId: 'emp-1',
            account: { tab: 'loans', open: {}, showVoid: false, ask: null, fixWhy: '', modal: null }
        };
    });

    test('LoanAccountView tabs expose aria-label, roving tabindex, aria-controls and role="tabpanel"', () => {
        const html = LoanAccountDetail(state.employees[0]);
        document.body.innerHTML = html;

        const tablist = document.querySelector('.la-tabs[role="tablist"]');
        expect(tablist).not.toBeNull();
        expect(tablist.getAttribute('aria-label')).toBeTruthy();

        const tabs = [...tablist.querySelectorAll('[role="tab"]')];
        expect(tabs).toHaveLength(2);
        expect(tabs[0].getAttribute('tabindex')).toBe('0');
        expect(tabs[1].getAttribute('tabindex')).toBe('-1');

        const panelId = tabs[0].getAttribute('aria-controls');
        expect(panelId).toBeTruthy();
        const panel = document.getElementById(panelId);
        expect(panel).not.toBeNull();
        expect(panel.getAttribute('role')).toBe('tabpanel');
        expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id);
    });

    test('Delegated keydown navigates [role="tablist"] tabs with ArrowRight, ArrowLeft, Home and End', () => {
        document.body.innerHTML = `
            <div class="is-portfolio">
                <div role="tablist" aria-label="Vistas">
                    <button type="button" role="tab" aria-selected="true" tabindex="0" id="t1">Uno</button>
                    <button type="button" role="tab" aria-selected="false" tabindex="-1" id="t2">Dos</button>
                    <button type="button" role="tab" aria-selected="false" tabindex="-1" id="t3">Tres</button>
                </div>
            </div>`;
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        const clicks = [];
        tabs.forEach(t => t.addEventListener('click', () => clicks.push(t.id)));

        tabs[0].focus();
        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(tabs[1]);
        expect(clicks).toEqual(['t2']);

        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(tabs[2]);
        expect(clicks).toEqual(['t2', 't3']);

        tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(tabs[0]);
        expect(clicks).toEqual(['t2', 't3', 't1']);

        tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(tabs[2]);
        expect(clicks).toEqual(['t2', 't3', 't1', 't3']);
    });

    test('PortfolioToolbar tabs expose roving tabindex', () => {
        const html = PortfolioToolbar({
            ledger: {},
            filterView: 'settled',
            displayMode: 'grouped',
            sortBy: 'balance',
            sortOrder: 'desc',
            counts: { active: 1, all: 2, 'inactive-emp': 0, settled: 1 },
            shown: 1,
            total: 2
        });
        document.body.innerHTML = html;
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        expect(tabs.find(t => t.dataset.arg === 'settled').getAttribute('tabindex')).toBe('0');
        expect(tabs.find(t => t.dataset.arg === 'active').getAttribute('tabindex')).toBe('-1');
    });

    test('Refinance modal uses shortened segmented label', () => {
        state.loansLedger.account.modal = {
            type: 'refi',
            period: '2026-12-20',
            reason: '',
            rate: 10,
            basis: 'balance',
            charge: 'yes',
            sel: { 'loan-1': true },
            note: ''
        };
        const html = renderAccountModal(state.employees[0], state.loansLedger.account.modal);
        expect(html).toContain('No, solo aplazar');
        expect(html).not.toContain('para aliviar al empleado');
    });

    test('Disabled modal CTAs show a helpful inline hint in footer', () => {
        state.loansLedger.account.modal = {
            type: 'pay',
            amount: '',
            date: '2026-12-20',
            channel: 'cash',
            target: 'account',
            note: ''
        };
        document.body.innerHTML = renderAccountModal(state.employees[0], state.loansLedger.account.modal);
        const hint = document.querySelector('.la-md__hint');
        expect(hint).not.toBeNull();
        expect(hint.textContent).toMatch(/monto/i);
    });

    test('LoanAccountView formats dates with 4-digit year (dd/mm/aaaa)', () => {
        const html = LoanAccountDetail(state.employees[0]);
        expect(html).toContain('10/12/2026');
        expect(html).not.toContain('10/12/26');
    });

    test('groupLoansByDay respects ascending sortOrder while keeping sin-fecha last', () => {
        const items = [
            { employeeId: 'e1', loan: { id: 'l1', startDate: '2026-12-20', principal: 500, interestRate: 0 } },
            { employeeId: 'e2', loan: { id: 'l2', startDate: '2026-11-05', principal: 300, interestRate: 0 } },
            { employeeId: 'e3', loan: { id: 'l3', startDate: '', principal: 100, interestRate: 0 } },
            { employeeId: 'e4', loan: { id: 'l4', startDate: '2026-12-01', principal: 200, interestRate: 0 } }
        ];
        const asc = groupLoansByDay(items, { sortOrder: 'asc' });
        expect(asc.map(m => m.monthKey)).toEqual(['2026-11', '2026-12', 'sin-fecha']);
        expect(asc[1].days.map(d => d.dayKey)).toEqual(['2026-12-01', '2026-12-20']);

        const desc = groupLoansByDay(items, { sortOrder: 'desc' });
        expect(desc.map(m => m.monthKey)).toEqual(['2026-12', '2026-11', 'sin-fecha']);
        expect(desc[0].days.map(d => d.dayKey)).toEqual(['2026-12-20', '2026-12-01']);
    });

    test('notifyError announces message via an aria-live alert region', () => {
        const prevAlert = window.showAlert;
        const prevNotif = window.showNotification;
        delete window.showAlert;
        delete window.showNotification;
        try {
            notifyError('No se pudo guardar el abono');
            const live = document.getElementById('la-live-region');
            expect(live).not.toBeNull();
            expect(live.getAttribute('role')).toBe('alert');
            expect(live.getAttribute('aria-live')).toBe('assertive');
            expect(live.textContent).toBe('No se pudo guardar el abono');
        } finally {
            window.showAlert = prevAlert;
            window.showNotification = prevNotif;
        }
    });
});

describe('Tooltips financieros de LoanPortfolioList (Endgame R1)', () => {
    test('PortfolioSettled muestra capital e interés reales en lugar de atribuir todo al capital', () => {
        const emp = makeEmployee({
            loans: [{
                id: 'loan-paid',
                principal: 1000,
                interestRate: 20,
                startDate: '2026-12-01',
                status: 'paid',
                payments: [{ amount: 1200, date: '2026-12-15' }],
                refinancings: []
            }]
        });
        document.body.innerHTML = PortfolioSettled(
            { total: 1, items: [{ employeeId: 'emp-1', name: 'Juan Pérez', number: '101', totalPaid: 1200, loanCount: 1 }] },
            { open: true, employees: [emp] }
        );
        const title = document.querySelector('.lp-emp[title]')?.getAttribute('title') || '';
        expect(title).toContain('Monto prestado (capital): $1,000.00');
        expect(title).toContain('Interés: $200.00');
        expect(title).toContain('Total a devolver/pagar: $1,200.00');
        expect(title).toContain('Pagado: $1,200.00');
        expect(title).toContain('Saldo: $0.00');
    });

    test('PortfolioList conserva Pagado y Saldo en el tooltip', () => {
        const emp = makeEmployee({
            loans: [{
                id: 'loan-1',
                principal: 1000,
                interestRate: 10,
                startDate: '2026-12-10',
                status: 'active',
                payments: [{ amount: 300, date: '2026-12-12' }],
                refinancings: []
            }]
        });
        document.body.innerHTML = PortfolioList(
            [{
                employeeId: 'emp-1',
                name: 'Juan Pérez',
                number: '101',
                active: true,
                status: 'active',
                loanCount: 1,
                principal: 1000,
                totalDue: 1100,
                totalPaid: 300,
                totalBalance: 800
            }],
            { displayMode: 'grouped', employees: [emp] }
        );
        const title = document.querySelector('.lp-emp[title]')?.getAttribute('title') || '';
        expect(title).toContain('Pagado: $300.00');
        expect(title).toContain('Saldo: $800.00');
    });

    test('PortfolioList agrupado no multiplica item.principal cuando un préstamo tiene terms.principal no finito', () => {
        const emp = makeEmployee({
            loans: [
                { id: 'l1', principal: 500, interestRate: 0, startDate: '2026-12-01', status: 'active', payments: [], refinancings: [] },
                { id: 'l2', principal: 'abc', interestRate: 0, startDate: '2026-12-02', status: 'active', payments: [], refinancings: [] }
            ]
        });
        document.body.innerHTML = PortfolioList(
            [{
                employeeId: 'emp-1',
                name: 'Juan Pérez',
                number: '101',
                active: true,
                status: 'active',
                loanCount: 2,
                principal: 500,
                totalDue: 500,
                totalPaid: 0,
                totalBalance: 500
            }],
            { displayMode: 'grouped', employees: [emp] }
        );
        const title = document.querySelector('.lp-emp[title]')?.getAttribute('title') || '';
        expect(title).toContain('Monto prestado (capital): $500.00');
        expect(title).toContain('Total a devolver/pagar: $500.00');
    });

    test('PortfolioList escapa caracteres HTML y comillas en nombre y concepto (anti-XSS)', () => {
        const evilName = 'Ana " onclick="alert(1)<img src=x onerror=alert(2)>';
        const evilConcept = 'Material <script>alert(3)</script> " onmouseover="alert(4)';
        const loan = { id: 'l-xss', principal: 200, interestRate: 0, startDate: '2026-12-01', status: 'active', concept: evilConcept, payments: [], refinancings: [] };
        const emp = makeEmployee({ name: evilName, loans: [loan] });
        document.body.innerHTML = PortfolioList(
            [{
                employeeId: 'emp-1',
                name: evilName,
                number: '101',
                active: true,
                status: 'active',
                loanCount: 1,
                loan,
                concept: evilConcept,
                principal: 200,
                totalDue: 200,
                totalPaid: 0,
                totalBalance: 200
            }],
            { displayMode: 'individual', employees: [emp] }
        );
        const card = document.querySelector('.lp-emp');
        expect(card).not.toBeNull();
        expect(card.getAttribute('onclick')).toBeNull();
        expect(card.getAttribute('onmouseover')).toBeNull();
        expect(card.querySelector('img')).toBeNull();
        expect(card.querySelector('script')).toBeNull();
        expect(card.getAttribute('title')).toContain('Fecha del préstamo: 01/12/2026');
    });
});
