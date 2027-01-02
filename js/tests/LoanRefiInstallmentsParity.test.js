import { state } from '../modules/core/AppState.js';
import { createLoan, getActiveLoanTerms, INSTALLMENT_MODE } from '../modules/features/loans/LoansService.js';
import { refinanceAccount, REFINANCE_REASON } from '../modules/features/loans/LoanAccount.js';
import { renderAccountModal } from '../modules/features/loans/LoanAccountView.js';
import { selectLoansEmployee } from '../modules/features/loans/LoansController.js';
import { laOpen, laField, laSave } from '../modules/features/loans/LoanAccountController.js';

function makeEmployee(loans = [], biweeklySalary = 10000) {
    return {
        id: 'emp-refi-inst-1',
        number: '201',
        name: 'Lucía Refinancia',
        active: true,
        salaryConfig: { period: 'biweekly', amount: biweeklySalary },
        loans,
        updatedAt: 0
    };
}

describe('P3 Slice 2 (7C.1.8): refinanciamiento contractual en cuotas en LoanAccount', () => {
    beforeAll(() => {
        jest.useFakeTimers({
            now: new Date('2026-10-03T12:00:00'),
            doNotFake: ['requestAnimationFrame', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'nextTick', 'queueMicrotask']
        });
    });

    afterAll(() => jest.useRealTimers());

    beforeEach(() => {
        state.settings = {
            ...(state.settings || {}),
            payPeriod: { periodStart: '2026-09-19', periodLength: 14, payDay: '2026-10-03' }
        };
        state.employees = [];
        state.loansLedger = undefined;
        window.showAlert = jest.fn();
    });

    test('refinanceAccount persiste replacementTerms cuando replacement=true e installmentCount >= 2', () => {
        const emp = makeEmployee();
        const l1 = createLoan(emp, { principal: 4000, interestRate: 10, startDate: '2026-09-01', dueDate: '2026-09-20' });
        state.employees = [emp];

        // balance = 4400, 10% sobre saldo = +440 -> totalDue = 4840 en 4 cuotas cada 2 semanas (1210 c/u)
        const res = refinanceAccount(emp, {
            loanIds: [l1.id],
            reason: REFINANCE_REASON.AGREEMENT,
            date: '2026-10-03',
            basis: 'balance',
            interestRate: 10,
            replacement: true,
            installmentCount: 4,
            installmentFrequencyWeeks: 2,
            note: 'Plan contractual'
        });

        expect(res.events).toHaveLength(1);
        const ev = res.events[0];
        expect(ev.kind).toBe('replacement');
        expect(ev.replacementTerms).toBeTruthy();
        expect(ev.replacementTerms.installmentMode).toBe(INSTALLMENT_MODE.INSTALLMENTS);
        expect(ev.replacementTerms.installmentCount).toBe(4);
        expect(ev.replacementTerms.installmentFrequencyWeeks).toBe(2);
        expect(ev.replacementTerms.totalDue).toBe(4840);
        expect(ev.replacementTerms.installments).toHaveLength(4);
        expect(getActiveLoanTerms(l1).installmentMode).toBe(INSTALLMENT_MODE.INSTALLMENTS);
    });

    test('refinanceAccount soporta basis="pending" sin interés nuevo y mantiene el flujo lump por defecto', () => {
        const emp = makeEmployee();
        const l1 = createLoan(emp, { principal: 3000, interestRate: 10, startDate: '2026-09-01', dueDate: '2026-09-20' });
        const l2 = createLoan(emp, { principal: 1000, interestRate: 10, startDate: '2026-09-01', dueDate: '2026-09-20' });
        state.employees = [emp];

        const pendingRes = refinanceAccount(emp, {
            loanIds: [l1.id],
            reason: REFINANCE_REASON.AGREEMENT,
            date: '2026-10-03',
            basis: 'pending',
            interestRate: 25,
            replacement: true,
            installmentCount: 3,
            installmentFrequencyWeeks: 1
        });
        expect(pendingRes.events[0].basis).toBe('pending');
        expect(pendingRes.events[0].interestRate).toBe(0);
        expect(pendingRes.events[0].interestAmount).toBe(0);
        expect(pendingRes.events[0].replacementTerms.installmentCount).toBe(3);
        expect(pendingRes.events[0].replacementTerms.installmentFrequencyWeeks).toBe(1);

        // Sin replacement: flujo clásico de pago único (sin replacementTerms)
        const lumpRes = refinanceAccount(emp, {
            loanIds: [l2.id],
            reason: REFINANCE_REASON.PAYROLL_SHORT,
            date: '2026-10-03',
            basis: 'balance',
            interestRate: 10
        });
        expect(lumpRes.events[0].replacementTerms).toBeUndefined();

        // replacement=true con installmentCount inválido debe rechazar explícitamente
        expect(() => refinanceAccount(emp, {
            loanIds: [l2.id],
            reason: REFINANCE_REASON.AGREEMENT,
            date: '2026-10-03',
            basis: 'balance',
            interestRate: 10,
            replacement: true,
            installmentCount: 0
        })).toThrow(/cantidad válida de cuotas/);
    });

    test('RefiModal permite elegir cuotas y frecuencia, y refleja la cuota real en el medidor de capacidad', () => {
        const emp = makeEmployee();
        const l1 = createLoan(emp, { principal: 8000, interestRate: 0, startDate: '2026-09-01', dueDate: '2026-09-20' });
        state.employees = [emp];

        // 8000 + 0% = 8000 en 4 cuotas cada 2 semanas -> 2000 por cuota (20%, óptimo)
        document.body.innerHTML = renderAccountModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: REFINANCE_REASON.AGREEMENT,
            charge: 'no',
            rate: '0',
            basis: 'balance',
            plan: 'installments',
            count: 4,
            freq: 2,
            sel: { [l1.id]: true },
            note: ''
        });
        expect(document.body.textContent).toContain('4 cuotas de');
        expect(document.body.textContent).toContain('$2,000');
        expect(document.body.textContent).toContain('primera cuota el 17/10');
        const meter = document.body.querySelector('.la-meter');
        expect(meter).not.toBeNull();
        expect(meter.textContent).toContain('20 %');
        expect(meter.querySelector('progress.la-meter__bar--pay')).not.toBeNull();

        // basis='pending' fuerza modo cuotas y oculta el interés nuevo
        document.body.innerHTML = renderAccountModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: REFINANCE_REASON.AGREEMENT,
            charge: 'yes',
            rate: '15',
            basis: 'pending',
            plan: 'lump',
            count: 'Infinity',
            freq: 2,
            sel: { [l1.id]: true },
            note: ''
        });
        expect(document.body.querySelector('#la-rate')).toBeNull();
        expect(document.body.textContent).toContain('2 cuotas de');
        expect(document.body.textContent).not.toContain('Infinity cuotas');
    });

    test('flujo completo laOpen("refi") -> cuotas -> laSave() guarda replacementTerms', () => {
        const emp = makeEmployee();
        const l1 = createLoan(emp, { principal: 6000, interestRate: 0, startDate: '2026-09-01', dueDate: '2026-09-20' });
        state.employees = [emp];
        selectLoansEmployee(emp.id);
        const live = state.employees[0];
        const liveLoan = live.loans.find(l => l.id === l1.id);

        laOpen('refi', liveLoan.id);
        laField('reason', REFINANCE_REASON.AGREEMENT);
        laField('plan', 'installments');
        laField('count', '3');
        laField('freq', '2');
        laField('rate', '10');
        laSave();

        expect(liveLoan.refinancings).toHaveLength(1);
        const ev = liveLoan.refinancings[0];
        expect(ev.kind).toBe('replacement');
        expect(ev.replacementTerms.installmentCount).toBe(3);
        expect(ev.replacementTerms.installmentFrequencyWeeks).toBe(2);
        expect(ev.replacementTerms.totalDue).toBe(6600);
        expect(ev.replacementTerms.installments).toHaveLength(3);
    });

    test('bloquea count > MAX_INSTALLMENTS (52), normaliza freq inválido y evita trampa charge=no + basis=pending', () => {
        const emp = makeEmployee();
        const l1 = createLoan(emp, { principal: 4000, interestRate: 0, startDate: '2026-09-01', dueDate: '2026-09-20' });
        const l2 = createLoan(emp, { principal: 2000, interestRate: 0, startDate: '2026-09-05', dueDate: '2026-09-20' });
        state.employees = [emp];

        // count = 53 (> 52) debe deshabilitar el botón y mostrar hint
        document.body.innerHTML = renderAccountModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: REFINANCE_REASON.AGREEMENT,
            charge: 'yes',
            rate: '10',
            basis: 'balance',
            plan: 'installments',
            count: 53,
            freq: 5,
            sel: { [l1.id]: true, [l2.id]: true },
            note: ''
        });
        expect(document.body.querySelector('.la-btn--refi').hasAttribute('disabled')).toBe(true);
        expect(document.body.textContent).toContain('2 y 52 cuotas');
        // freq inválido (5) debe normalizarse a 2 semanas
        expect(document.body.textContent).toContain('cada 2 semanas');
        // múltiples préstamos en cuotas aclara que son planes separados
        expect(document.body.textContent).toContain('2 planes separados');

        // { charge: 'no', basis: 'pending' } NO debe ocultar el control para salir de charge='no'
        document.body.innerHTML = renderAccountModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: REFINANCE_REASON.AGREEMENT,
            charge: 'no',
            rate: '10',
            basis: 'pending',
            plan: 'lump',
            count: 2,
            freq: 2,
            sel: { [l1.id]: true },
            note: ''
        });
        expect(document.body.textContent).toContain('¿Cobrar interés por refinanciar?');
        // charge='no' + basis='capital' no debe mostrar encabezado 'Capital'
        document.body.innerHTML = renderAccountModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: REFINANCE_REASON.AGREEMENT,
            charge: 'no',
            rate: '10',
            basis: 'capital',
            plan: 'installments',
            count: 4,
            freq: 2,
            sel: { [l1.id]: true },
            note: ''
        });
        expect(document.body.querySelector('.la-tbl thead').textContent).toContain('Saldo');
        expect(document.body.querySelector('.la-tbl thead').textContent).not.toContain('Capital');
        expect(document.body.querySelector('.la-btn--refi').textContent).toBe('Crear plan en cuotas');
    });
});
