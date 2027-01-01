import {
    groupLoansByDay,
    listDates,
    PortfolioToolbar,
    PortfolioList,
    PortfolioDayList
} from '../modules/features/loans/LoanPortfolioList.js';
import { lpToggleAllDays, setCurrentDayKeys } from '../modules/features/loans/LoanAccountController.js';
import { state } from '../modules/core/AppState.js';
import { getActiveLoanTerms, getInterestAmount, getRefinanceInterest } from '../modules/features/loans/LoansService.js';

function makeItem({ id, empId, name, number, principal, interestRate = 10, startDate, refiAmount = 0, refiDate = null, concept = 'Préstamo' }) {
    const loan = {
        id,
        principal,
        interestRate,
        interestIncluded: false,
        startDate,
        concept,
        status: 'active',
        payments: [],
        refinancings: refiAmount > 0 ? [{ id: `r-${id}`, date: refiDate || startDate, interestAmount: refiAmount }] : []
    };
    return {
        employeeId: empId,
        name,
        number,
        active: true,
        concept,
        status: 'active',
        loan,
        loanCount: 1,
        totalBalance: principal + (principal * interestRate) / 100 + refiAmount,
        totalDue: principal + (principal * interestRate) / 100 + refiAmount,
        totalPaid: 0
    };
}

describe('PR 6 — Cabecera, marca morada Refinanciado y vista Por día', () => {
    const items = [
        makeItem({ id: 'l1', empId: 'e1', name: 'Ana', number: '10', principal: 1000, interestRate: 10, startDate: '2026-12-03' }),
        makeItem({ id: 'l2', empId: 'e1', name: 'Ana', number: '10', principal: 2000, interestRate: 10, startDate: '2026-12-03', refiAmount: 50, refiDate: '2026-12-10' }),
        makeItem({ id: 'l3', empId: 'e2', name: 'Luis', number: '12', principal: 500, interestRate: 20, startDate: '2026-11-28' })
    ];

    test('PortfolioList muestra cabecera y etiqueta morada visible en lugar de .lp-rdot', () => {
        const html = PortfolioList(items, { displayMode: 'individual' });
        expect(html).toContain('lp-list-head');
        expect(html).toContain('lp-refi-badge');
        expect(html).toContain('Refinanciado');
        expect(html).not.toContain('lp-rdot');
        expect(html).toContain('is-refinanced');
    });

    test('groupLoansByDay agrupa por mes/día y suma empleados, préstamos, monto e interés con refinanciamiento', () => {
        const months = groupLoansByDay(items, { excludeRefinanced: false });
        expect(months.map(m => m.label)).toEqual(['Diciembre 2026', 'Noviembre 2026']);

        const dec3 = months[0].days[0];
        expect(dec3.dayNum).toBe('03');
        expect(dec3.weekday).toBe('jue');
        expect(dec3.employeeCount).toBe(1); // Ana tiene 2 préstamos ese día
        expect(dec3.loanCount).toBe(2);
        expect(dec3.totalPrincipal).toBe(3000);
        expect(dec3.totalInterest).toBe(350); // 100 + 200 + 50 refi
        expect(dec3.refiCount).toBe(1);
        expect(dec3.refiInterest).toBe(50);
    });

    test('groupLoansByDay excluye refinanciados de todas las sumas pero conserva el registro marcado como excluded', () => {
        const months = groupLoansByDay(items, { excludeRefinanced: true });
        const dec3 = months[0].days[0];
        expect(dec3.employeeCount).toBe(1);
        expect(dec3.loanCount).toBe(1);
        expect(dec3.totalPrincipal).toBe(1000);
        expect(dec3.totalInterest).toBe(100);
        expect(dec3.items).toHaveLength(2);
        expect(dec3.items.filter(x => x.excluded)).toHaveLength(1);
    });

    test('PortfolioDayList arranca plegado, muestra barra sticky Mes/Año y al desplegar atenúa refinanciados excluidos', () => {
        const closedHtml = PortfolioDayList(items, { openDays: {}, excludeRefinanced: true });
        expect(closedHtml).toContain('lp-month-stick');
        expect(closedHtml).toContain('Diciembre 2026');
        expect(closedHtml).toContain('aria-expanded="false"');
        expect(closedHtml).not.toContain('lp-day__body');

        const openHtml = PortfolioDayList(items, { openDays: { '2026-12-03': true }, excludeRefinanced: true });
        expect(openHtml).toContain('aria-expanded="true"');
        expect(openHtml).toContain('is-excluded');
        expect(openHtml).toContain('No suma');
        expect(openHtml).toContain('1 refinanciado excluido');
    });

    test('PortfolioToolbar muestra opción Por día, Desplegar/Plegar todo y Excluir refinanciados del total', () => {
        const base = {
            ledger: { search: '' },
            filterView: 'active',
            displayMode: 'day',
            sortBy: 'assigned',
            sortOrder: 'desc',
            counts: { active: 3, all: 3, 'inactive-emp': 0, settled: 0 },
            shown: 3,
            total: 3,
            amountFilter: 'all',
            dateFilter: 'all',
            showFilterMenu: false,
            activeFilterCount: 0,
            dayKeys: ['2026-12-03', '2026-11-28'],
            openDays: {},
            excludeRefinanced: false
        };
        const html = PortfolioToolbar(base);
        expect(html).toContain('Por día');
        expect(html).toContain('Desplegar todo');
        expect(html).toContain('Excluir refinanciados del total');

        const openAllHtml = PortfolioToolbar({ ...base, openDays: { '2026-12-03': true, '2026-11-28': true }, excludeRefinanced: true });
        expect(openAllHtml).toContain('Plegar todo');
        expect(openAllHtml).toContain('Refinanciados excluidos del total');
    });
});

describe('Endgame Ronda 1 — TDD (Rojo -> Fix -> Verde)', () => {
    test('[Crítico] lpToggleAllDays(1, ...) expande todos los días cuando _coerceArg pasa número 1', () => {
        state.loansLedger = { portfolio: { openDays: {} } };
        lpToggleAllDays(1, '2026-12-03,2026-11-28');
        expect(state.loansLedger.portfolio.openDays).toEqual({ '2026-12-03': true, '2026-11-28': true });
        lpToggleAllDays(0, '');
        expect(state.loansLedger.portfolio.openDays).toEqual({});
    });

    test('[Muy alto] groupLoansByDay usa getActiveLoanTerms, getInterestAmount y getRefinanceInterest (incluye adjustments y replacementTerms)', () => {
        const replaced = {
            id: 'lr',
            principal: 1000,
            interestRate: 10,
            interestIncluded: false,
            startDate: '2026-12-05',
            status: 'active',
            payments: [],
            refinancings: [
                {
                    id: 'r1',
                    date: '2026-12-06',
                    interestAmount: 80,
                    replacementTerms: { principal: 1200, interestRate: 15, interestIncluded: false, startDate: '2026-12-06' }
                },
                {
                    id: 'r2',
                    date: '2026-12-07',
                    adjustment: true,
                    interestAmount: 25
                }
            ]
        };
        const it = { employeeId: 'e1', name: 'Eva', number: '1', loan: replaced, loanCount: 1, totalBalance: 0, totalDue: 0, totalPaid: 0 };
        const day = groupLoansByDay([it])[0].days[0];
        const expectedPrincipal = getActiveLoanTerms(replaced).principal;
        const expectedInterest = getInterestAmount(replaced) + getRefinanceInterest(replaced);
        expect(day.totalPrincipal).toBe(expectedPrincipal);
        expect(day.totalInterest).toBe(expectedInterest);
        expect(day.refiCount).toBe(1);
    });

    test('[Medio] fechas imposibles (2026-02-31, 2026-13-45) caen en sin-fecha', () => {
        const bad1 = makeItem({ id: 'b1', empId: 'e1', name: 'A', number: '1', principal: 100, startDate: '2026-02-31' });
        const bad2 = makeItem({ id: 'b2', empId: 'e2', name: 'B', number: '2', principal: 200, startDate: '2026-13-45' });
        const months = groupLoansByDay([bad1, bad2]);
        expect(months).toHaveLength(1);
        expect(months[0].monthKey).toBe('sin-fecha');
        expect(months[0].days[0].dayKey).toBe('sin-fecha');
    });

    test('[Medio] principal no numérico no contamina totalPrincipal con NaN', () => {
        const bad = makeItem({ id: 'n1', empId: 'e1', name: 'A', number: '1', principal: 'abc', startDate: '2026-12-01' });
        const ok = makeItem({ id: 'n2', empId: 'e2', name: 'B', number: '2', principal: 500, startDate: '2026-12-01' });
        const day = groupLoansByDay([bad, ok])[0].days[0];
        expect(Number.isFinite(day.totalPrincipal)).toBe(true);
        expect(day.totalPrincipal).toBe(500);
    });

    test('[Medio bajo] listDates reporta hasRefi aunque el refinanciamiento no tenga fecha', () => {
        const d = listDates([{ startDate: '2026-12-01', refinancings: [{ id: 'r1', interestAmount: 20 }] }]);
        expect(d.hasRefi).toBe(true);
        expect(d.refi).toBeNull();
    });

    test('[Tabla 2.2] Desplegar todo no serializa dayKeys en data-arg2 y lpToggleAllDays(1) usa setCurrentDayKeys', () => {
        const html = PortfolioToolbar({
            ledger: { search: '' },
            filterView: 'active',
            displayMode: 'day',
            sortBy: 'assigned',
            sortOrder: 'desc',
            counts: { active: 2, all: 2, 'inactive-emp': 0, settled: 0 },
            shown: 2,
            total: 2,
            amountFilter: 'all',
            dateFilter: 'all',
            showFilterMenu: false,
            activeFilterCount: 0,
            dayKeys: ['2026-12-03', '2026-11-28'],
            openDays: {},
            excludeRefinanced: false
        });
        expect(html).not.toContain('data-arg2="2026-12-03,2026-11-28"');

        state.loansLedger = { portfolio: { openDays: {} } };
        setCurrentDayKeys(['2026-12-03', '2026-11-28']);
        lpToggleAllDays(1);
        expect(state.loansLedger.portfolio.openDays).toEqual({ '2026-12-03': true, '2026-11-28': true });
    });

    test('[Tabla 2.3] las filas de préstamos dentro de un día usan <button type="button"> nativo', () => {
        const sample = [makeItem({ id: 'btn1', empId: 'e1', name: 'Ana', number: '10', principal: 1000, startDate: '2026-12-03' })];
        const openHtml = PortfolioDayList(sample, { openDays: { '2026-12-03': true }, excludeRefinanced: false });
        expect(openHtml).toMatch(/<button type="button" class="lp-emp/);
        expect(openHtml).not.toMatch(/<div class="lp-emp[^"]*" role="button"/);
    });

    test('la barra sticky de mes muestra el total del mes y el día abierto marca empleados para resalte amarillo', () => {
        const sample = [
            makeItem({ id: 'm1', empId: 'e1', name: 'Ana', number: '10', principal: 1000, interestRate: 10, startDate: '2026-12-03' }),
            makeItem({ id: 'm2', empId: 'e2', name: 'Luis', number: '12', principal: 2000, interestRate: 10, startDate: '2026-12-04', refiAmount: 50 })
        ];
        const all = groupLoansByDay(sample, { excludeRefinanced: false })[0];
        expect(all.totalPrincipal).toBe(3000);
        expect(all.totalInterest).toBe(350);
        expect(all.employeeCount).toBe(2);
        expect(all.loanCount).toBe(2);

        const filtered = groupLoansByDay(sample, { excludeRefinanced: true })[0];
        expect(filtered.totalPrincipal).toBe(1000);
        expect(filtered.totalInterest).toBe(100);

        const html = PortfolioDayList(sample, { openDays: { '2026-12-04': true }, excludeRefinanced: false });
        expect(html).toContain('lp-month-stick__tot');
        expect(html).toContain('$3,000.00');
        expect(html).toContain('+$350.00'.replace('+', '+ '));
        expect(html).toContain('lp-day is-open is-refinanced');
        expect(html).toContain('lp-day__cell--emps');
    });

    test('la tarjeta del día muestra «Voz» / «Creado», badge «↻ Refi» sutil, interés limpio y tooltip completo', () => {
        const voiceItem = makeItem({
            id: 'v1',
            empId: 'e34',
            name: 'Andres Sanchez',
            number: '034',
            principal: 5000,
            interestRate: 30,
            startDate: '2026-12-01',
            refiAmount: 250
        });
        voiceItem.concept = 'voice - el 16/11/2026 a las 15:06';
        voiceItem.loan.concept = 'voice - el 16/11/2026 a las 15:06';
        voiceItem.loan.refinancings = [{ id: 'r1', date: '2026-12-04', interestAmount: 250 }];
        voiceItem.loan.edits = [
            { id: 'ed1', at: Date.parse('2026-12-29T12:00:00Z') },
            { id: 'ed2', at: Date.parse('2026-12-29T13:00:00Z'), voided: true }
        ];
        voiceItem.loan.updatedAt = Date.parse('2026-12-29T12:00:00Z');

        const html = PortfolioDayList([voiceItem], {
            openDays: { '2026-12-01': true },
            excludeRefinanced: false,
            now: Date.parse('2026-12-31T12:00:00Z')
        });
        document.body.innerHTML = html;
        const row = document.querySelector('.lp-day__body .lp-emp');
        expect(row).not.toBeNull();
        expect(row.classList.contains('is-refinanced')).toBe(true);

        const sub = row.querySelector('.lp-who2 small').textContent.replace(/\s+/g, ' ').trim();
        expect(sub).toContain('Voz');
        expect(sub).toContain('Creado 16/11/2026');
        expect(sub).toContain('↻ Refi');
        expect(sub).not.toContain('voice - el');
        expect(sub).not.toContain('04/12/2026');

        const balSub = row.querySelector('.lp-bal small').textContent.trim();
        expect(balSub).toBe('+ $1,750.00 int.');
        expect(balSub).not.toContain('29/12/2026');

        const tip = row.getAttribute('title');
        expect(tip).toContain('Modo de creación: Voz');
        expect(tip).toContain('Fecha de creación: 16/11/2026 3:06pm');
        expect(tip).toContain('Fecha del préstamo: 01/12/2026');
        expect(tip).toContain('Monto prestado (capital): $5,000.00');
        expect(tip).toContain('Interés: $1,750.00');
        expect(tip).toContain('Total a devolver/pagar: $6,750.00');
        expect(tip).toContain('Refinanciado: 04/12/2026');
        expect(tip).toMatch(/Última modificación: .+ \d{1,2}:\d{2}(am|pm)/);
        expect(tip).toContain('Modificaciones: 1');
    });

    test('la tarjeta manual con misma fecha de creación no repite «Creado» y el tooltip dice Manual', () => {
        const manualItem = makeItem({
            id: 'mn1',
            empId: 'e1',
            name: 'Ana López',
            number: '005',
            principal: 1000,
            interestRate: 10,
            startDate: '2026-12-03'
        });
        manualItem.concept = 'Préstamo';
        manualItem.loan.concept = 'Préstamo';
        manualItem.loan.createdAt = Date.parse('2026-12-03T15:00:00Z');

        const html = PortfolioDayList([manualItem], {
            openDays: { '2026-12-03': true },
            excludeRefinanced: false,
            now: Date.parse('2026-12-04T15:00:00Z')
        });
        document.body.innerHTML = html;
        const row = document.querySelector('.lp-day__body .lp-emp');
        const sub = row.querySelector('.lp-who2 small').textContent.replace(/\s+/g, ' ').trim();
        expect(sub).not.toContain('Creado');
        expect(sub).not.toContain('Voz');

        const tip = row.getAttribute('title');
        expect(tip).toContain('Modo de creación: Manual');
        expect(tip).toMatch(/Fecha de creación: 03\/12\/2026 \d{1,2}:\d{2}(am|pm)/);
        expect(tip).toContain('Fecha del préstamo: 03/12/2026');
        expect(tip).toContain('Modificaciones: 0');
    });

    test('en tarjetas que no son Por día: fecha del préstamo bajo el nombre y (Voz/Creado) fecha | última mod. bajo el monto', () => {
        const voiceItem = makeItem({
            id: 'v2',
            empId: 'e34',
            name: 'Andres Sanchez',
            number: '034',
            principal: 5000,
            interestRate: 30,
            startDate: '2026-12-01',
            refiAmount: 250
        });
        voiceItem.concept = 'voice - el 16/11/2026 a las 15:06';
        voiceItem.loan.concept = 'voice - el 16/11/2026 a las 15:06';
        voiceItem.loan.updatedAt = Date.parse('2026-12-29T12:00:00Z');

        const html = PortfolioList([voiceItem], {
            displayMode: 'individual',
            now: Date.parse('2026-12-31T12:00:00Z')
        });
        document.body.innerHTML = html;
        const row = document.querySelector('.lp-emp');
        expect(row.querySelector('.lp-who2 small').textContent.replace(/\s+/g, ' ').trim()).toBe('01/12/2026 ↻ Refi');
        expect(row.querySelector('.lp-bal small').textContent.trim()).toBe('Voz 16/11/2026 | 29/12/2026');
    });

    test('las tarjetas de revisión Por día (.lp-day__head) muestran tooltip detallado con totales y última modificación 12h', () => {
        const sample = [
            makeItem({ id: 'd1', empId: 'e1', name: 'Ana', number: '10', principal: 1000, interestRate: 10, startDate: '2026-12-04' }),
            makeItem({ id: 'd2', empId: 'e2', name: 'Luis', number: '12', principal: 2000, interestRate: 10, startDate: '2026-12-04', refiAmount: 50 })
        ];
        sample[0].loan.updatedAt = Date.parse('2026-12-29T14:30:00Z');
        sample[0].loan.edits = [{ id: 'ed1', at: Date.parse('2026-12-29T14:30:00Z') }];

        const html = PortfolioDayList(sample, {
            openDays: {},
            excludeRefinanced: false,
            now: Date.parse('2026-12-31T12:00:00Z')
        });
        document.body.innerHTML = html;
        const head = document.querySelector('.lp-day__head');
        const tip = head.getAttribute('title');
        expect(tip).toContain('Día: 04/12/2026');
        expect(tip).toContain('Empleados: 2');
        expect(tip).toContain('Préstamos: 2');
        expect(tip).toContain('Monto prestado (capital): $3,000.00');
        expect(tip).toContain('Interés total: $350.00');
        expect(tip).toContain('Total a devolver/pagar: $3,350.00');
        expect(tip).toContain('Refinanciados: 1');
        expect(tip).toMatch(/Última modificación: .+ \d{1,2}:\d{2}(am|pm)/);
        expect(tip).toContain('Modificaciones: 1');
    });
});


