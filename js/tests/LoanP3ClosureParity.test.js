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

        // 30% -> óptimo (la-t-pay)
        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 3000 });
        expect(document.body.querySelector('.la-md__b b.la-t-pay')?.textContent).toContain('30 %');

        // 34% -> moderado (la-t-int, antes erróneamente verde por umbral 35%)
        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 3400 });
        expect(document.body.querySelector('.la-md__b b.la-t-int')?.textContent).toContain('34 %');

        // 55% -> riesgo alto (la-t-bad, antes erróneamente amarillo por umbral 60%)
        document.body.innerHTML = renderAccountModal(emp, { ...baseModal, amount: 5500 });
        expect(document.body.querySelector('.la-md__b b.la-t-bad')?.textContent).toContain('55 %');
    });

    test('dm() y dmy() validan formato ISO y devuelven "—" ante cadenas inválidas', () => {
        const emp = makeEmployee(10000);
        emp.loans[0].startDate = '<img src=x onerror=alert(1)>';
        state.employees = [emp];

        document.body.innerHTML = renderAccountModal(emp, {
            type: 'close',
            loanId: emp.loans[0].id,
            reason: '',
            note: ''
        });
        expect(document.body.innerHTML).not.toContain('onerror=alert');
        expect(document.body.textContent).toContain('—');
    });

    test('css/loan-account.css asegura altura táctil >= 44px en .la-tabs button y .lp-vt', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'css/loan-account.css'), 'utf8');
        expect(css).toMatch(/\.la-tabs button\s*\{[^}]*min-height:\s*44px/);
        expect(css).toMatch(/\.lp-vt\s*\{[^}]*min-height:\s*44px/);
    });

    test('tablist con flechas restaura el foco tras un re-render síncrono del DOM', () => {
        const build = (activeIdx) => {
            document.body.innerHTML = `<div class="la"><div role="tablist" id="tl-p3">
                <button type="button" role="tab" id="tab-a" aria-selected="${activeIdx === 0}">A</button>
                <button type="button" role="tab" id="tab-b" aria-selected="${activeIdx === 1}">B</button>
            </div></div>`;
            document.getElementById('tab-a').addEventListener('click', () => build(0));
            document.getElementById('tab-b').addEventListener('click', () => build(1));
        };
        build(0);
        const tabA = document.getElementById('tab-a');
        tabA.focus();
        tabA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        expect(document.activeElement?.id).toBe('tab-b');
    });

    test('lpToggleExcludeRefi persiste la preferencia excludeRefinanced en loans-main-ui', () => {
        expect(readLoanUiMemory().excludeRefinanced).toBeUndefined();
        lpToggleExcludeRefi();
        expect(readLoanUiMemory().excludeRefinanced).toBe(true);
        lpToggleExcludeRefi();
        expect(readLoanUiMemory().excludeRefinanced).toBe(false);
    });
});
