import fs from 'fs';
import path from 'path';
import { state } from '../modules/core/AppState.js';
import { createLoan, refinanceLoan, INSTALLMENT_MODE } from '../modules/features/loans/LoansService.js';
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

    test('NewLoanModal usa calculateRepaymentCapacity en pago único (óptimo ≤ 30%, sin style inline ni role=status)', () => {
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
        expect(meter.getAttribute('role')).toBeNull();
        expect(meter.innerHTML).not.toMatch(/\bstyle\s*=/i);
        expect(meter.textContent).toContain('$10,000');
        expect(meter.textContent).toContain('20 %');
        expect(meter.querySelector('progress.la-meter__bar--pay')).not.toBeNull();
        expect(meter.textContent).toContain('Capacidad óptima');
        expect(meter.textContent).not.toContain('Pasa del 60 %');
    });

    test('NewLoanModal en cuotas evalúa la cuota del período y redondea count igual que laSave', () => {
        const emp = makeEmployee({ biweeklySalary: 10000 });
        state.employees = [emp];
        // $8,000 total en 4 cuotas cada 2 semanas => $2,000 por cuota (20% de $10,000 -> óptimo)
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
        expect(meter.textContent).toContain('$2,000');
        expect(meter.textContent).toContain('20 %');
        expect(meter.textContent).toContain('Capacidad óptima');
        expect(meter.textContent).toContain('quincenal');

        // count fraccionario '2.6' debe redondearse a 3 ($6,000 / 3 = $2,000 -> 20%, no 23.08%)
        const roundedBody = renderModal(emp, {
            type: 'loan',
            amount: '6000',
            rate: '0',
            date: '2026-10-03',
            plan: 'installments',
            period: '2026-10-03',
            count: '2.6',
            freq: 2,
            concept: 'Redondeo'
        });
        const roundedMeter = roundedBody.querySelector('.la-meter');
        expect(roundedMeter.textContent).toContain('$2,000');
        expect(roundedMeter.textContent).toContain('20 %');

        // count no finito ('Infinity') debe caer a 2 cuotas ($6,000 / 2 = $3,000 -> 30%)
        const infCountBody = renderModal(emp, {
            type: 'loan',
            amount: '6000',
            rate: '0',
            date: '2026-10-03',
            plan: 'installments',
            period: '2026-10-03',
            count: 'Infinity',
            freq: 2,
            concept: 'Infinito'
        });
        const infCountMeter = infCountBody.querySelector('.la-meter');
        expect(infCountMeter.textContent).toContain('$3,000');
        expect(infCountMeter.textContent).toContain('30 %');
        expect(infCountBody.textContent).not.toContain('Infinity cuotas');
    });

    test('NewLoanModal escala deducciones previas cuando freq !== calendarWeeks', () => {
        // Calendario quincenal (2 sem, $10,000) con deducción previa quincenal de $2,500
        // Préstamo semanal (1 sem, sueldo $5,000) de $1,000:
        // deducción previa escalada = $1,250; total = $2,250 / $5,000 = 45 % (moderado, NO 70% riesgo alto)
        const emp = makeEmployee({ biweeklySalary: 10000 });
        createLoan(emp, { principal: 2500, interestRate: 0, startDate: '2026-09-20', dueDate: '2026-10-03' });
        state.employees = [emp];

        const body = renderModal(emp, {
            type: 'loan',
            amount: '4000',
            rate: '0',
            date: '2026-10-03',
            plan: 'installments',
            period: '2026-10-03',
            count: 4,
            freq: 1,
            concept: 'Semanal'
        });
        const meter = body.querySelector('.la-meter');
        expect(meter).not.toBeNull();
        expect(meter.textContent).toContain('45 %');
        expect(meter.textContent).toContain('$1,250');
        expect(meter.querySelector('progress.la-meter__bar--int')).not.toBeNull();
    });

    test('NewLoanModal suma deducciones previas, acota > 100% con aria-valuetext y valida rate negativo / amount inválido', () => {
        const emp = makeEmployee({ biweeklySalary: 10000 });
        createLoan(emp, { principal: 2500, interestRate: 0, startDate: '2026-09-20', dueDate: '2026-10-03' });
        state.employees = [emp];

        // 2500 previas + 1500 nueva = 4000 / 10000 -> 40% moderado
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
        expect(modMeter.textContent).toContain('previas');
        expect(modMeter.querySelector('progress.la-meter__bar--int')).not.toBeNull();

        // 2500 previas + 10000 nueva = 12500 / 10000 -> 125% riesgo crítico (value=100, aria-valuetext con 125 %)
        const critBody = renderModal(emp, {
            type: 'loan',
            amount: '10000',
            rate: '0',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Crítico'
        });
        const critMeter = critBody.querySelector('.la-meter');
        const critBar = critMeter.querySelector('progress.la-meter__bar--bad');
        expect(critBar).not.toBeNull();
        expect(critBar.getAttribute('value')).toBe('100');
        expect(critBar.getAttribute('aria-valuetext')).toContain('125 %');
        expect(critMeter.textContent).toContain('Riesgo crítico');

        // Tasa negativa se acota a 0 y no reduce el descuento mostrado
        const negRateBody = renderModal(emp, {
            type: 'loan',
            amount: '1500',
            rate: '-50',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Tasa neg'
        });
        expect(negRateBody.querySelector('.la-meter').textContent).toContain('40 %');

        // Monto inválido no rompe el medidor y no muestra '+ $0 nuevo'
        const badAmtBody = renderModal(emp, {
            type: 'loan',
            amount: 'abc',
            rate: '0',
            date: '2026-10-03',
            plan: 'lump',
            period: '2026-10-03',
            count: 2,
            freq: 2,
            concept: 'Inválido'
        });
        expect(badAmtBody.querySelector('.la-meter').textContent).toContain('25 %');
        expect(badAmtBody.querySelector('.la-meter').textContent).not.toContain('+ $0 nuevo');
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
        expect(meter.getAttribute('role')).toBeNull();
        expect(meter.textContent).toContain('Sin salario base registrado');
    });

    test('RefiModal no duplica préstamos seleccionados, respeta cuotas, etiqueta "seleccionado" y acota tasa negativa', () => {
        const emp = makeEmployee({ biweeklySalary: 10000 });
        const l1 = createLoan(emp, { principal: 2000, interestRate: 0, startDate: '2026-09-01', dueDate: '2026-09-20' });
        const l2 = createLoan(emp, { principal: 1000, interestRate: 0, startDate: '2026-09-22', dueDate: '2026-10-03' });
        state.employees = [emp];

        // Solo l1 seleccionado con 20% -> l1: 2000 + 400 = 2400; l2 previa: 1000; total: 3400 (NO 5400)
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
        expect(meter.getAttribute('role')).toBeNull();
        expect(meter.textContent).toContain('$1,000');
        expect(meter.textContent).toContain('$2,400');
        expect(meter.textContent).toContain('$3,400');
        expect(meter.textContent).toContain('seleccionado');
        expect(meter.innerHTML).not.toMatch(/\bstyle\s*=/i);

        // Tasa negativa se acota a 0 -> total queda en $3,000 (no baja de $3,000)
        const negBody = renderModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'yes',
            rate: '-25',
            basis: 'balance',
            sel: { [l1.id]: true, [l2.id]: false },
            note: ''
        });
        expect(negBody.querySelector('.la-meter').textContent).toContain('$3,000');

        // Tasa no finita ('Infinity') se acota a 0 y deshabilita Generar cargo
        const infRateBody = renderModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'yes',
            rate: 'Infinity',
            basis: 'balance',
            sel: { [l1.id]: true, [l2.id]: false },
            note: ''
        });
        expect(infRateBody.querySelector('.la-meter').textContent).toContain('$3,000');
        expect(infRateBody.textContent).not.toContain('Infinity');
        expect(infRateBody.querySelector('.la-btn--refi').hasAttribute('disabled')).toBe(true);

        // Ningún préstamo seleccionado (count === 0): solo muestra $3,000 previas sin '+ $0'
        const noneBody = renderModal(emp, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'no',
            rate: '0',
            basis: 'balance',
            sel: {},
            note: ''
        });
        const noneMeter = noneBody.querySelector('.la-meter');
        expect(noneMeter.querySelector('.la-meter__t').textContent).toContain('$3,000');
        expect(noneMeter.querySelector('.la-meter__t').textContent).not.toContain('+ $0');

        // Préstamo en cuotas seleccionado: usa cuota próxima ($2,000) + cargo ($800), NO saldo completo ($8,000)
        const empInst = makeEmployee({ biweeklySalary: 10000 });
        const lInst = createLoan(empInst, {
            principal: 8000,
            interestRate: 0,
            startDate: '2026-09-01',
            dueDate: '2026-09-20',
            installmentMode: INSTALLMENT_MODE.INSTALLMENTS,
            installmentCount: 4,
            installmentFrequencyWeeks: 2
        });
        state.employees = [empInst];
        const instBody = renderModal(empInst, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'yes',
            rate: '10',
            basis: 'balance',
            sel: { [lInst.id]: true },
            note: ''
        });
        const instMeter = instBody.querySelector('.la-meter');
        // cuota próxima $2,000 + cargo 10% de $8,000 ($800) = $2,800 (28 %, óptimo)
        expect(instMeter.textContent).toContain('$2,800');
        expect(instMeter.textContent).toContain('28 %');
        expect(instMeter.querySelector('progress.la-meter__bar--pay')).not.toBeNull();

        // Préstamo originalmente lump pero convertido a cuotas vía replacementTerms:
        // debe usar su próxima cuota ($1,500) + cargo ($600) = $2,100, NO el saldo completo ($6,000)
        const empRepl = makeEmployee({ biweeklySalary: 10000 });
        const lRepl = createLoan(empRepl, {
            principal: 6000,
            interestRate: 0,
            startDate: '2026-09-01',
            dueDate: '2026-09-20'
        });
        refinanceLoan(empRepl, lRepl.id, {
            basis: 'pending',
            interestRate: 0,
            date: '2026-09-20',
            installmentMode: INSTALLMENT_MODE.INSTALLMENTS,
            installmentCount: 4,
            installmentFrequencyWeeks: 2
        });
        state.employees = [empRepl];
        const replBody = renderModal(empRepl, {
            type: 'refi',
            period: '2026-10-03',
            reason: 'payroll_short',
            charge: 'yes',
            rate: '10',
            basis: 'balance',
            sel: { [lRepl.id]: true },
            note: ''
        });
        const replMeter = replBody.querySelector('.la-meter');
        expect(replMeter.textContent).toContain('$2,100');
        expect(replMeter.textContent).toContain('21 %');
        expect(replMeter.querySelector('progress.la-meter__bar--pay')).not.toBeNull();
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

    test('css/loan-account.css limpia .la-meter__sc muerto, mejora contraste de --bad y respeta prefers-reduced-motion', () => {
        const css = fs.readFileSync(path.join(process.cwd(), 'css/loan-account.css'), 'utf8');
        expect(css).not.toContain('.la-meter__sc');
        const reducedIdx = css.indexOf('@media (prefers-reduced-motion: no-preference)');
        expect(reducedIdx).toBeGreaterThan(-1);
        expect(css.slice(0, reducedIdx)).not.toMatch(/\.la-meter__bar::-webkit-progress-value\s*\{[^}]*transition:/);
        expect(css.slice(reducedIdx)).toMatch(/\.la-meter__bar::-webkit-progress-value\s*\{\s*transition:/);
        expect(css).toMatch(/\.la-meter__bar--bad::-webkit-progress-value\s*\{\s*background:\s*var\(--la-t-bad/);
    });
});
