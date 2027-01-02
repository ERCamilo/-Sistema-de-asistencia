import fs from 'fs';
import path from 'path';
import { state } from '../modules/core/AppState.js';
import { createLoan } from '../modules/features/loans/LoansService.js';
import { renderAccountModal } from '../modules/features/loans/LoanAccountView.js';

function makeEmployee({ biweeklySalary = 10000, loans = [] } = {}) {
    return {
        id: 'emp-cap-1',
        number: '101',
        name: 'Carlos Capacidad',
        active: true,
        ...(biweeklySalary > 0 ? { salaryConfig: { period: 'biweekly', amount: biweeklySalary } } : {}),
        loans,
        updatedAt: 0
    };
}

function renderModal(emp, modal) {
    document.body.innerHTML = renderAccountModal(emp, modal);
    return document.body;
}

describe('P3 Slice 1 (7C.1.7): paridad del medidor de capacidad de pago en LoanAccountView', () => {
    beforeAll(() => {
        jest.useFakeTimers({
            now: new Date('2026-10-03T12:00:00'),
            doNotFake: ['requestAnimationFrame', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'nextTick', 'queueMicrotask']
        });
    });

    afterAll(() => {
        jest.useRealTimers();
    });

    beforeEach(() => {
        state.settings = {
            ...(state.settings || {}),
            payPeriod: { periodStart: '2026-09-19', periodLength: 14, payDay: '2026-10-03' }
        };
        state.employees = [];
        state.attendance = {};
        state.positions = [];
    });

    test('NewLoanModal usa calculateRepaymentCapacity en pago único (óptimo ≤ 30% y sin style inline)', () => {
        // periodLength = 14 -> 2 semanas -> 10 días laborables * 1000 = $10,000 aprox
        const emp = makeEmployee({ biweeklySalary: 10000 });
        state.employees = [emp];
        const body = renderModal(emp, {
            type: 'loan',
            amount: '2000',
            rate: '0',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Adelanto'
        });
        const meter = body.querySelector('.la-meter');
        expect(meter).not.toBeNull();
        expect(meter.innerHTML).not.toMatch(/\bstyle\s*=/i);
        expect(meter.textContent).toContain('$10,000');
        expect(meter.querySelector('progress.la-meter__bar--pay')).not.toBeNull();
        expect(meter.textContent).toContain('Capacidad óptima');
        expect(meter.textContent).not.toContain('Pasa del 60 %');
    });

    test('NewLoanModal en cuotas evalúa la cuota del período y no el saldo total', () => {
        const emp = makeEmployee({ biweeklySalary: 10000 });
        state.employees = [emp];
        // $8,000 total en 4 cuotas cada 2 semanas => $2,000 por cuota (<= 30% de $10,000 -> óptimo)
        const body = renderModal(emp, {
            type: 'loan',
            amount: '8000',
            rate: '0',
            date: '2026-10-03',
            plan: 'installments',
            period: '2026-10-03',
            count: 4,
            freq: 2,
            concept: 'Equipo'
        });
        const meter = body.querySelector('.la-meter');
        expect(meter).not.toBeNull();
        expect(meter.textContent).toContain('Capacidad óptima');
        expect(meter.textContent).toContain('quincenal');
    });

    test('NewLoanModal suma deducciones previas y marca moderado (31–50%) y riesgo alto (>50%)', () => {
        const emp = makeEmployee({ biweeklySalary: 10000 });
        createLoan(emp, { principal: 2500, interestRate: 0, startDate: '2026-09-20', dueDate: '2026-10-03' });
        state.employees = [emp];

        // 2500 previas + 1500 nueva = 4000 / ~10000 -> ~40% moderado
        const modBody = renderModal(emp, {
            type: 'loan',
            amount: '1500',
            rate: '0',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Moderado'
        });
        const modMeter = modBody.querySelector('.la-meter');
        expect(modMeter).not.toBeNull();
        expect(modMeter.textContent).toContain('previas');
        expect(modMeter.querySelector('progress.la-meter__bar--int')).not.toBeNull();

        // 2500 previas + 3500 nueva = 6000 / ~10000 -> ~60% riesgo alto
        const highBody = renderModal(emp, {
            type: 'loan',
            amount: '3500',
            rate: '0',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Alto'
        });
        const highMeter = highBody.querySelector('.la-meter');
        expect(highMeter).not.toBeNull();
        expect(highMeter.querySelector('progress.la-meter__bar--bad')).not.toBeNull();
        expect(highMeter.textContent).toContain('Riesgo alto');
    });

    test('NewLoanModal muestra aviso explícito cuando no hay salario base', () => {
        const emp = makeEmployee({ biweeklySalary: 0 });
        state.employees = [emp];
        const body = renderModal(emp, {
            type: 'loan',
            amount: '1000',
            rate: '0',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Sin sueldo'
        });
        const meter = body.querySelector('.la-meter--unknown');
        expect(meter).not.toBeNull();
        expect(meter.textContent).toContain('Sin salario base registrado');
    });

    test('RefiModal incluye medidor de capacidad y no duplica la deducción del préstamo seleccionado', () => {
        const emp = makeEmployee({ biweeklySalary: 10000 });
        const l1 = createLoan(emp, { principal: 2000, interestRate: 0, startDate: '2026-09-01', dueDate: '2026-09-20' });
        const l2 = createLoan(emp, { principal: 1000, interestRate: 0, startDate: '2026-09-22', dueDate: '2026-10-03' });
        state.employees = [emp];

        // Solo l1 seleccionado con 20% de interés -> l1: 2000 + 400 = 2400; l2 previa: 1000; total: 3400 (NO 5400)
        const body = renderModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'yes',
            rate: '20',
            basis: 'balance',
            sel: { [l1.id]: true, [l2.id]: false },
            note: ''
        });
        const meter = body.querySelector('.la-meter');
        expect(meter).not.toBeNull();
        expect(meter.textContent).toContain('$1,000');
        expect(meter.textContent).toContain('$2,400');
        expect(meter.textContent).toContain('$3,400');
        expect(meter.innerHTML).not.toMatch(/\bstyle\s*=/i);

        // Sin interés: solo l1 (2000) + l2 previa (1000) = 3000 -> óptimo (<= 30%)
        const noIntBody = renderModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'no',
            rate: '20',
            basis: 'balance',
            sel: { [l1.id]: true, [l2.id]: false },
            note: ''
        });
        const noIntMeter = noIntBody.querySelector('.la-meter');
        expect(noIntMeter.textContent).toContain('$3,000');
        expect(noIntMeter.querySelector('progress.la-meter__bar--pay')).not.toBeNull();
    });

    test('RefiModal muestra aviso cuando no hay salario base', () => {
        const emp = makeEmployee({ biweeklySalary: 0 });
        const l1 = createLoan(emp, { principal: 2000, interestRate: 0, startDate: '2026-09-01', dueDate: '2026-09-20' });
        state.employees = [emp];
        const body = renderModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'no',
            rate: '0',
            basis: 'balance',
            sel: { [l1.id]: true },
            note: ''
        });
        expect(body.querySelector('.la-meter--unknown')).not.toBeNull();
        expect(body.textContent).toContain('Sin salario base registrado');
    });

    test('css/loan-account.css alinea los umbrales del medidor a 30% / 50%', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'css/loan-account.css'), 'utf8');
        expect(css).toContain('30%');
        expect(css).toContain('50%');
        expect(css).not.toMatch(/linear-gradient\(90deg,\s*var\(--la-pay\)\s*0\s*35%/);
    });
});
