import fs from 'fs';
import path from 'path';
import { state } from '../modules/core/AppState.js';
import { createLoan } from '../modules/features/loans/LoansService.js';
import { renderAccountModal } from '../modules/features/loans/LoanAccountView.js';
import { lpToggleExcludeRefi } from '../modules/features/loans/LoanAccountController.js';
import { readLoanUiMemory } from '../modules/features/loans/LoanUiMemory.js';
import { AGREEMENT_INTEREST, AGREEMENT_NEW_LOANS } from '../modules/features/loans/LoanAccount.js';
import '../modules/features/loans/LoansDomActions.js';

function makeEmployee(biweeklySalary = 10000) {
    const emp = {
        id: 'emp-p3-close-1',
        number: '301',
        name: 'Elena Cierre',
        active: true,
        salaryConfig: { period: 'biweekly', amount: biweeklySalary },
        loans: [],
        updatedAt: 0
    };
    createLoan(emp, { principal: 5000, interestRate: 10, startDate: '2026-09-10', dueDate: '2026-10-03' });
    return emp;
}

describe('Run 7 P3 closure (7C.1.9–7C.1.10 y menores de #612)', () => {
    beforeAll(() => {
        jest.useFakeTimers({
            now: new Date('2026-10-03T12:00:00'),
            doNotFake: ['requestAnimationFrame', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'nextTick', 'queueMicrotask']
        });
    });

    afterAll(() => jest.useRealTimers());

    beforeEach(() => {
        localStorage.removeItem('loans-main-ui');
        state.settings = {
            ...(state.settings || {}),
            payPeriod: { periodStart: '2026-09-19', periodLength: 14, payDay: '2026-10-03' }
        };
        state.employees = [];
        state.loansLedger = undefined;
    });

    test('AgreeModal usa los umbrales oficiales 30% / 50% en lugar de 35% / 60%', () => {
        const emp = makeEmployee(10000);
        state.employees = [emp];

        const baseModal = {
            type: 'agree',
            startPayDate: '2026-10-03',
            interestMode: AGREEMENT_INTEREST.NONE,
            rate: 0,
            onNewLoan: AGREEMENT_NEW_LOANS.INCLUDE,
            note: ''
        };

        // 30% -> óptimo (la-t-pay), 31% -> moderado (la-t-int), 50% -> moderado (la-t-int), 51% -> riesgo alto (la-t-bad)
        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 3000 });
        expect(document.body.querySelector('.la-md__b b.la-t-pay')?.textContent).toContain('30 %');

        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 3100 });
        expect(document.body.querySelector('.la-md__b b.la-t-int')?.textContent).toContain('31 %');

        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 5000 });
        expect(document.body.querySelector('.la-md__b b.la-t-int')?.textContent).toContain('50 %');

        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 5100 });
        expect(document.body.querySelector('.la-md__b b.la-t-bad')?.textContent).toContain('51 %');
    });

    test('dm() y dmy() validan calendario ISO estricto y devuelven "—" ante cadenas inválidas', () => {
        const emp = makeEmployee(10000);
        state.employees = [emp];

        // Caso feliz ISO
        emp.loans[0].startDate = '2026-09-10';
        document.body.innerHTML = renderAccountModal(emp, { type: 'close', loanId: emp.loans[0].id, reason: '', note: '' });
        expect(document.body.querySelector('.la-md__h small')?.textContent).toContain('10/09/2026');

        // XSS, fecha fuera de calendario y basura posterior en dmy()
        for (const badDate of ['<img src=x onerror=alert(1)>', '2026-13-45', '2026-02-31', '2026-10-03xyz']) {
            emp.loans[0].startDate = badDate;
            document.body.innerHTML = renderAccountModal(emp, { type: 'close', loanId: emp.loans[0].id, reason: '', note: '' });
            expect(document.body.innerHTML).not.toContain('onerror=alert');
            expect(document.body.querySelector('.la-md__h small')?.textContent).toMatch(/^— · /);
        }

        // dm() en resumen de AgreeModal ante fecha inválida
        document.body.innerHTML = renderAccountModal(emp, {
            type: 'agree',
            amount: 2000,
            startPayDate: '2026-13-45',
            interestMode: AGREEMENT_INTEREST.NONE,
            rate: 0,
            onNewLoan: AGREEMENT_NEW_LOANS.INCLUDE,
            note: ''
        });
        expect(document.body.querySelector('#la-wsum')?.textContent).toContain('desde la del —.');
    });

    test('css/loan-account.css asegura altura táctil >= 44px en .la-tabs button y .lp-vt', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'css/loan-account.css'), 'utf8');
        expect(css).toMatch(/\.la-tabs button\s*\{[^}]*min-height:\s*44px/);
        expect(css).toMatch(/\.lp-vt\s*\{[^}]*min-height:\s*44px/);
    });

    test('tablist sin IDs con múltiples tablists en página restaura el foco dentro del MISMO tablist', () => {
        const build = (activeIdx) => {
            document.body.innerHTML = `<div class="loans-overview is-portfolio">
                <div role="tablist" aria-label="Vista del historial">
                    <button type="button" role="tab" aria-selected="true" data-kind="hist">Por mes</button>
                    <button type="button" role="tab" aria-selected="false" data-kind="hist">Por periodo</button>
                </div>
                <div role="tablist" aria-label="Vistas de préstamos">
                    <button type="button" role="tab" aria-selected="${activeIdx === 0}" data-kind="port">Todos</button>
                    <button type="button" role="tab" aria-selected="${activeIdx === 1}" data-kind="port">Con saldo</button>
                </div>
            </div>`;
            document.querySelectorAll('[data-kind="port"]').forEach((btn, idx) => {
                btn.addEventListener('click', () => build(idx));
            });
        };
        build(0);
        const portFirst = document.querySelectorAll('[data-kind="port"]')[0];
        portFirst.focus();
        portFirst.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        expect(document.activeElement?.getAttribute('data-kind')).toBe('port');
        expect(document.activeElement?.textContent).toBe('Con saldo');
    });

    test('lpToggleExcludeRefi persiste la preferencia excludeRefinanced en loans-main-ui', () => {
        expect(readLoanUiMemory().excludeRefinanced).toBeUndefined();
        lpToggleExcludeRefi();
        expect(readLoanUiMemory().excludeRefinanced).toBe(true);
        lpToggleExcludeRefi();
        expect(readLoanUiMemory().excludeRefinanced).toBe(false);
    });
});
