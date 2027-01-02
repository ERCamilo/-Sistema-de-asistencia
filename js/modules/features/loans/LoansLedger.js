import { ensureCss } from '../../utils/LazyCss.js';
import './LoansDomActions.js';
/**
 * 💵 LoansLedger — Template for the Cuentas-por-Cobrar view.
 *
 * Two modes:
 *  - LIST: top stats + filter + table of employees with active loans
 *  - DETAIL: drilldown for one employee showing every loan + payments
 *
 * Mode switches via state.loansLedger.selectedEmployeeId (null = list).
 *
 * All buttons go through data-app-fn; handlers live in LoansController.js
 * and are bound to window.* at boot via registerLegacyGlobals().
 */

import { state } from '../../core/AppState.js';
import { formatCurrency } from '../../utils/Formatters.js';
import { formatDateShort, getDateKey } from '../../utils/DateUtils.js';
import { loanDataKey, rawOf } from './LoanDataKey.js';
import { withReplayCache } from './LoanTimeline.js';
import { formatTimeSince } from '../../utils/RelativeTime.js';
import icons from '../../ui/IconSystem.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import {
    getEmployeesWithDebt,
    getTotalExposure,
    getTotalPaidActive,
    getEmployeesWithOnlyInactiveLoans,
    getTotalActiveInterest,
    getTotalHistoricalInterest,
    getTotalHistoricalDue,
    getTotalHistoricalPaid,
    getClosedLoansCount,
    getBalance,
    getTotalDue,
    getPaidAmount,
    getPayrollDeductionOptions,
    getRefinanceCount,
    getActiveLoanTerms,
    getTotalInterestAccrued,
    getInterestAmount,
    getRefinanceInterest,
    getCalendarPeriodWeeks,
    getEmployeePeriodSalary,
    getEmployeeUpcomingDeductions,
    calculateRepaymentCapacity,
    LOAN_STATUS,
    INSTALLMENT_MODE,
    VALIDATION,
    generateInstallmentSchedule,
    sortEmployeeLoans,
    filterEmployeeLoans,
    getIndividualLoanRecords,
    formatLoanShortDate,
    refinanceBaseAmount
} from './LoansService.js';
import { detectLoanDuplicateCandidates } from './LoanDuplicateDetector.js';
import { renderLoanHistoryPanel } from './LoanHistoryPanel.js';
import { renderLoanDuplicateReview } from './LoanDuplicateReview.js';
import { LoanAccountDetail } from './LoanAccountView.js';
import { buildPortfolioModel, PortfolioMonthLine, PortfolioAlerts, PortfolioSummary } from './LoanPortfolioView.js';
import { PortfolioToolbar, PortfolioList, PortfolioDayList, PortfolioSettled, groupLoansByDay } from './LoanPortfolioList.js';
import { readLoanUiMemory } from './LoanUiMemory.js';
import { findConsolidations } from './LoanConsolidationUndo.js';
import { planLoanBackfill, listPaymentsToReview } from './LoanDataBackfill.js';
import { getActivePayrollSettings } from '../payroll/ActivePayrollSettings.js';
import { useAccountView, setCurrentDayKeys } from './LoanAccountController.js';
import { isPendingUpload } from '../../services/EntitiesSyncStamp.js';
import { entityInScope, peekEntityScope } from '../projects/ProjectContext.js';
import {
    getInstallmentPaymentChoices,
    resolveLoanPaymentDraft,
    PAYMENT_PLAN_MODE
} from './LoanPaymentPlan.js';

// Tres fechas por tarjeta: último préstamo/refinanciamiento, último pago y
// última actualización. La del orden activo se resalta.
const LOAN_DATE_SORTS = [
    { key: 'assigned', field: 'lastAssignedDate', label: 'Préstamo', title: 'fecha del último préstamo o refinanciamiento', tooltip: 'Fecha del último préstamo o refinanciamiento', icon: 'calendar', prefix: 'Préstamo' },
    { key: 'payment', field: 'lastPaymentDate', label: 'Pago', title: 'fecha del último pago', tooltip: 'Último pago', icon: 'check', prefix: 'Pago' },
    { key: 'date', field: 'lastLoanDate', label: 'Actualizado', title: 'última actualización', tooltip: 'Última actualización', icon: 'clock', prefix: 'Actualizado' }
];

function renderLoanDates(item, sortBy) {
    return LOAN_DATE_SORTS.map(option => {
        const value = item?.[option.field];
        const active = sortBy === option.key;
        const text = value ? formatLoanShortDate(value) : (option.key === 'payment' ? 'sin pagos' : '—');
        return `<span>·</span><span class="loan-card-date${active ? ' is-sorted' : ''}" style="color: ${active ? '#06b6d4' : '#94a3b8'}; font-weight: ${active ? '700' : '400'}; display: inline-flex; align-items: center; gap: 3px;" title="${escapeAttr(option.tooltip + ': ' + text)}">${icons.get(option.icon, { size: 11 })} ${escapeHTML(option.prefix)} ${escapeHTML(text)}</span>`;
    }).join('');
}

function getScopedLoanEmployees() {
    const projectScope = peekEntityScope();
    return (state.employees || []).filter(employee => entityInScope(employee, projectScope));
}

/**
 * Estado para los cálculos de la pantalla: los empleados de la obra como
 * objetos crudos, sin el proxy reactivo. Leer a través del proxy costaba un
 * `get` por cada propiedad de cada préstamo y abono; el render solo lee
 * (LoansScreenReadOnly.test.js), así que no necesita el proxy.
 */
export function readOnlyLoansState() {
    const projectScope = peekEntityScope();
    const employees = (rawOf(state.employees) || []).filter(employee => entityInScope(employee, projectScope));
    return { ...state, employees };
}

function findScopedLoanEmployee(employeeId) {
    return getScopedLoanEmployees().find(employee => String(employee.id) === String(employeeId)) || null;
}

export function LoansLedger() {
    ensureCss('payroll');
    ensureCss('loans');
    const ledger = state.loansLedger || {};
    const selectedEmployee = ledger.selectedEmployeeId
        ? findScopedLoanEmployee(ledger.selectedEmployeeId)
        : null;
    // Fase B: la ficha nueva («cuenta de préstamos»); se puede volver a la
    // anterior por dispositivo con «Vista anterior».
    const body = selectedEmployee
        ? (useAccountView() ? LoanAccountDetail(selectedEmployee) : EmployeeLoansDetail(selectedEmployee.id))
        : LedgerOverview();
    // The picker and settings modal are overlays that can appear over either mode.
    return body +
        (ledger.showEmployeePicker ? EmployeePickerOverlay() : '') +
        (ledger.showSettingsModal ? LoansSettingsModal() : '');
}

// ─── LIST VIEW ───────────────────────────────────────────────────────────────

// Totales y listas del libro: solo dependen de los préstamos de la obra (y del
// día). Antes se rehacían en cada render, también en cada tecla del buscador.
let ledgerDataCache = { key: null, value: null };
function ledgerData(scopedState) {
    const employees = scopedState.employees || [];
    const key = `${getDateKey(new Date())}|${loanDataKey(employees)}`;
    if (ledgerDataCache.key === key) return ledgerDataCache.value;

    const allWithDebt = getEmployeesWithDebt(scopedState);
    // Conteo por unidad individual en una sola pasada para los badges
    let activeLoanCount = 0;
    let settledLoanCount = 0;
    let inactiveEmpLoanCount = 0;
    let totalLoanCount = 0;
    for (const emp of employees) {
        const isInactive = emp.active === false;
        for (const loan of emp.loans || []) {
            if (loan.status === LOAN_STATUS.ACTIVE) {
                activeLoanCount += 1;
                if (isInactive) inactiveEmpLoanCount += 1;
            }
            if (loan.status === LOAN_STATUS.PAID || getBalance(loan) <= 0.01) {
                settledLoanCount += 1;
            }
            if (loan.status !== LOAN_STATUS.WRITTEN_OFF) {
                totalLoanCount += 1;
            }
        }
    }
    const value = {
        allWithDebt,
        inactiveWithDebt: allWithDebt.filter(employee => employee.active === false),
        allInactive: getEmployeesWithOnlyInactiveLoans(scopedState),
        activeLoanCount,
        settledLoanCount,
        inactiveEmpLoanCount,
        totalLoanCount,
        totalExposure: getTotalExposure(scopedState),
        totalPaid: getTotalPaidActive(scopedState),
        totalLoans: allWithDebt.reduce((sum, e) => sum + e.loanCount, 0),
        totalActiveInterest: getTotalActiveInterest(scopedState),
        totalHistoricalInterest: getTotalHistoricalInterest(scopedState),
        totalHistoricalDue: getTotalHistoricalDue(scopedState),
        totalHistoricalPaid: getTotalHistoricalPaid(scopedState),
        closedLoansCount: getClosedLoansCount(scopedState),
        // Registros por préstamo (vista «Por préstamo»), por filtro, bajo demanda.
        individual: new Map()
    };
    ledgerDataCache = { key, value };
    return value;
}

// Todo el resumen se calcula en un solo paso síncrono: cada préstamo se
// reproduce una vez y el resultado se comparte (riesgo, saldos, historial).
function LedgerOverview() {
    return withReplayCache(renderLedgerOverview);
}

function renderLedgerOverview() {
    const ledger = state.loansLedger || {};
    const scopedState = readOnlyLoansState();
    const search = (ledger.search || '').toLowerCase().trim();
    const filterView = ledger.filterView || 'active';
    const displayMode = ledger.displayMode || 'grouped';
    const sortBy = ledger.sortBy || 'balance';
    const sortOrder = ledger.sortOrder || (sortBy === 'number' ? 'asc' : 'desc');
    const amountFilter = ledger.amountFilter || 'all';
    const dateFilter = ledger.dateFilter || 'all';
    const showFilterMenu = Boolean(ledger.showFilterMenu);

    const data = ledgerData(scopedState);
    const {
        allWithDebt, inactiveWithDebt, allInactive,
        activeLoanCount, settledLoanCount, inactiveEmpLoanCount, totalLoanCount,
        totalExposure, totalPaid, totalLoans,
        totalActiveInterest, totalHistoricalInterest, totalHistoricalDue, totalHistoricalPaid, closedLoansCount
    } = data;

    const baseList = selectLedgerBaseList({ displayMode, filterView, data, scopedState, allWithDebt, allInactive, inactiveWithDebt });

    const filtered = filterEmployeeLoans(baseList, { search, amountFilter, dateFilter });
    const sorted = sortEmployeeLoans(filtered, sortBy, sortOrder);

    const hasActiveFilters = Boolean(amountFilter !== 'all' || dateFilter !== 'all');
    const activeFilterCount = (amountFilter !== 'all' ? 1 : 0) + (dateFilter !== 'all' ? 1 : 0);

    const filteredInactive = search
        ? allInactive.filter(e =>
            (e.name || '').toLowerCase().includes(search) ||
            (e.number || '').toLowerCase().includes(search))
        : allInactive;

    // Pantalla principal nueva (maqueta): línea del mes, avisos y resumen de cartera.
    // «Vista anterior» (por dispositivo) vuelve a las tarjetas de siempre.
    const portfolio = (useAccountView() || ledger.portfolio?.fromHeader) ? buildPortfolioModel(scopedState.employees || []) : null;

    return (renderLedgerMainContent({
        portfolio, totalExposure, totalHistoricalDue, totalPaid, totalHistoricalPaid, totalActiveInterest,
        totalHistoricalInterest, allWithDebt, inactiveWithDebt, totalLoans, closedLoansCount, scopedState,
        ledger, filterView, displayMode, sortBy, sortOrder, amountFilter, dateFilter, showFilterMenu,
        activeFilterCount, sorted, baseList, activeLoanCount, totalLoanCount, inactiveEmpLoanCount,
        settledLoanCount, allInactive, search, hasActiveFilters, filteredInactive
    }) +
        renderLedgerSidebarAndOverlays({
            portfolio, totalHistoricalDue, totalExposure, totalHistoricalPaid, totalPaid,
            totalHistoricalInterest, totalActiveInterest, inactiveWithDebt, allInactive, allWithDebt,
            closedLoansCount, totalLoans
        }));
}

function selectLedgerBaseList({ displayMode, filterView, data, scopedState, allWithDebt, allInactive, inactiveWithDebt }) {
    // Seleccionar lista según displayMode y filterView
    let baseList = [];
    if (displayMode === 'individual' || displayMode === 'day') {
        if (!data.individual.has(filterView)) data.individual.set(filterView, getIndividualLoanRecords(scopedState, filterView));
        baseList = data.individual.get(filterView);
    } else {
        if (filterView === 'all') {
            const seen = new Set();
            baseList = [...allWithDebt, ...allInactive].filter(e => {
                if (seen.has(e.employeeId)) return false;
                seen.add(e.employeeId);
                return true;
            });
        } else if (filterView === 'inactive-emp') {
            baseList = inactiveWithDebt;
        } else if (filterView === 'settled') {
            baseList = allInactive;
        } else {
            // 'active' (por defecto: con deuda activa)
            baseList = allWithDebt;
        }
    }
    return baseList;
}

function renderLedgerMainContent({
    portfolio, totalExposure, totalHistoricalDue, totalPaid, totalHistoricalPaid, totalActiveInterest,
    totalHistoricalInterest, allWithDebt, inactiveWithDebt, totalLoans, closedLoansCount, scopedState,
    ledger, filterView, displayMode, sortBy, sortOrder, amountFilter, dateFilter, showFilterMenu,
    activeFilterCount, sorted, baseList, activeLoanCount, totalLoanCount, inactiveEmpLoanCount,
    settledLoanCount, allInactive, search, hasActiveFilters, filteredInactive
}) {
    const pUi = ledger.portfolio || {};
    const openDays = pUi.openDays || {};
    const excludeRefinanced = Boolean(pUi.excludeRefinanced ?? readLoanUiMemory().excludeRefinanced ?? false);
    const isDay = displayMode === 'day';
    const dayMonths = portfolio && isDay ? groupLoansByDay(sorted, { excludeRefinanced, sortOrder: sortBy === 'assigned' ? sortOrder : 'desc' }) : [];
    const dayKeys = portfolio && isDay ? dayMonths.flatMap(m => m.days.map(d => d.dayKey)) : [];
    if (portfolio && isDay) setCurrentDayKeys(dayKeys);
    const isIndividualLike = displayMode === 'individual' || isDay;
    const classicDisplayMode = !portfolio && isDay ? 'individual' : displayMode;
    return `
        <div class="loans-overview${portfolio ? ' is-portfolio' : ''}">
            <main class="loans-overview__main">
                ${portfolio ? `
                <div class="lp-mobile">${PortfolioSummary(portfolio, { compact: true })}</div>
                ${PortfolioMonthLine(portfolio)}
                ${PortfolioAlerts(portfolio)}
                ${renderLoanHistoryPanel({ scope: 'general', mode: 'general', employees: portfolio.employees, timeline: portfolio.timeline, defaults: { open: readLoanUiMemory().historyOpen ?? false, view: readLoanUiMemory().historyView ?? 'period' }, variant: 'portfolio' })}
                ` : (renderLedgerMobileSummary({
                    totalExposure, totalHistoricalDue, totalPaid, totalHistoricalPaid, totalActiveInterest,
                    totalHistoricalInterest, allWithDebt, inactiveWithDebt, totalLoans, closedLoansCount,
                    scopedState
                }) +
                    renderLedgerPortfolioIntroduction(scopedState, inactiveWithDebt))}

                ${portfolio ? `
                ${PortfolioToolbar({
                    ledger, filterView, displayMode, sortBy, sortOrder, amountFilter, dateFilter, showFilterMenu, activeFilterCount,
                    shown: sorted.length, total: baseList.length,
                    dayKeys, openDays, excludeRefinanced,
                    counts: isIndividualLike
                        ? { active: activeLoanCount, all: totalLoanCount, 'inactive-emp': inactiveEmpLoanCount, settled: settledLoanCount }
                        : { active: allWithDebt.length, all: allWithDebt.length + allInactive.length, 'inactive-emp': inactiveWithDebt.length, settled: allInactive.length }
                })}
                ${isDay
                    ? PortfolioDayList(sorted, { months: dayMonths, search, hasFilters: hasActiveFilters, openDays, excludeRefinanced })
                    : PortfolioList(sorted, { employees: scopedState.employees || [], filterView, displayMode, search, hasFilters: hasActiveFilters })}
                ${filterView === 'active' ? PortfolioSettled({ total: allInactive.length, items: filteredInactive }, { open: Boolean(ledger.showInactiveHistory), employees: scopedState.employees || [] }) : ''}
                ` : (renderLedgerToolbar({
                    filterView, displayMode: classicDisplayMode, activeLoanCount, allWithDebt, totalLoanCount, allInactive,
                    inactiveEmpLoanCount, inactiveWithDebt, settledLoanCount
                }) +
                    renderLedgerPickerActions(ledger, sortBy, sortOrder) +
                    renderLedgerAdvancedFilters({
                        hasActiveFilters, showFilterMenu, activeFilterCount, sorted, baseList, displayMode: classicDisplayMode,
                        amountFilter, dateFilter
                    }) +
                    renderLedgerResults(sorted, search, hasActiveFilters, sortBy, classicDisplayMode) +
                    renderLedgerInactiveAccounts(filterView, allInactive, ledger, filteredInactive))}
            </main>

`;
}

function renderLedgerSidebarAndOverlays({
    portfolio, totalHistoricalDue, totalExposure, totalHistoricalPaid, totalPaid, totalHistoricalInterest,
    totalActiveInterest, inactiveWithDebt, allInactive, allWithDebt, closedLoansCount, totalLoans
}) {
    return `            ${portfolio ? `<aside class="loans-overview__summary lp-aside" aria-label="Resumen de cartera">${PortfolioSummary(portfolio)}</aside>` : `
            <aside class="loans-overview__summary" aria-label="Resumen de préstamos / adelantos">
                <div class="loans-overview__summary-header">
                    <span>Resumen de cartera</span>
                    <strong>Actualizado al período vigente</strong>
                </div>
                <table>
                    <tbody>
                        <tr title="Saldo pendiente:&#10;Dinero total que los empleados todavía deben a la empresa hoy.&#10;&#10;Fórmula:&#10;Saldo pendiente = (Capital prestado + Intereses) − Total pagado&#10;&#10;* Total facturado = Todo el dinero prestado más intereses generados desde el primer día.">
                            <th scope="row">
                                Saldo pendiente
                                <small>Total facturado ${formatCurrency(totalHistoricalDue)}</small>
                            </th>
                            <td>${formatCurrency(totalExposure)}</td>
                        </tr>
                        <tr title="Total pagado:&#10;Dinero real que ya fue cobrado o descontado de nómina en los préstamos activos.&#10;&#10;Fórmula:&#10;Total pagado = Suma de todos los abonos registrados.&#10;&#10;* Total histórico = Incluye también préstamos pasados ya saldados.">
                            <th scope="row">
                                Total pagado
                                <small>Histórico ${formatCurrency(totalHistoricalPaid)}</small>
                            </th>
                            <td>${formatCurrency(totalPaid)}</td>
                        </tr>
                        <tr title="Interés activo:&#10;Ganancia o recargo financiero total sobre los préstamos vigentes.&#10;&#10;Fórmula:&#10;Interés activo = Interés pactado original + Intereses por refinanciamiento.&#10;&#10;* Histórico = Todos los intereses generados a lo largo del tiempo.">
                            <th scope="row">
                                Interés activo
                                <small>Histórico ${formatCurrency(totalHistoricalInterest)}</small>
                            </th>
                            <td>${formatCurrency(totalActiveInterest)}</td>
                        </tr>
                        <tr title="Empleados con deuda:&#10;Cantidad de personas con préstamos pendientes de cobro (activos y exempleados inactivos).&#10;&#10;* Inactivos = Exempleados que aún deben dinero a la empresa.">
                            <th scope="row">
                                Empleados con deuda
                                <small>${inactiveWithDebt.length} inactivos · ${allInactive.length} cuentas saldadas</small>
                            </th>
                            <td>${allWithDebt.length}</td>
                        </tr>
                        <tr title="Préstamos activos:&#10;Préstamos abiertos en este momento en proceso de pago.&#10;&#10;* Cerrados = Préstamos ya saldados al 100% o anulados.">
                            <th scope="row">
                                Préstamos activos
                                <small>${closedLoansCount} cerrados</small>
                            </th>
                            <td>${totalLoans}</td>
                        </tr>
                    </tbody>
                </table>
                <p>Pasa el cursor sobre cualquier métrica para ver su explicación y fórmula de cálculo.</p>
            </aside>`}
        </div>
    `;
}

function renderLedgerMobileSummary({
    totalExposure, totalHistoricalDue, totalPaid, totalHistoricalPaid, totalActiveInterest,
    totalHistoricalInterest, allWithDebt, inactiveWithDebt, totalLoans, closedLoansCount, scopedState
}) {
    return `
                <div class="loans-overview__mobile-kpis">
                    ${kpiCard(
                        'Saldo pendiente',
                        formatCurrency(totalExposure),
                        '#f59e0b',
                        'payroll',
                        'Total facturado',
                        formatCurrency(totalHistoricalDue),
                        'Saldo pendiente:\nEs el dinero total que los empleados todavía deben a la empresa hoy.\n\nFórmula:\nSaldo pendiente = (Capital prestado + Intereses) − Total abonado\n\n* Conforme se reciben pagos, este saldo baja hasta llegar a $0.00 (saldado).'
                    )}
                    ${kpiCard(
                        'Total pagado',
                        formatCurrency(totalPaid),
                        'rgb(16, 185, 115)',
                        'check',
                        'Total histórico',
                        formatCurrency(totalHistoricalPaid),
                        'Total pagado:\nEs el dinero real que los empleados con préstamos activos ya han entregado a la empresa.\n\nFórmula:\nTotal pagado = Suma de todos los abonos y descuentos de nómina.\n\n* Total histórico = Incluye también préstamos pasados ya saldados.'
                    )}
                    ${kpiCard(
                        'Interés total',
                        formatCurrency(totalActiveInterest),
                        '#f43f5e',
                        'analytics',
                        'Total histórico',
                        formatCurrency(totalHistoricalInterest),
                        'Interés total:\nEs la ganancia o recargo financiero aplicado sobre el dinero prestado originalmente.\n\nFórmula:\nInterés total = Interés inicial + Intereses por refinanciamiento.\n\n* No incluye el capital ni descuenta los abonos realizados.'
                    )}
                    ${kpiCard(
                        'Empleados con deuda',
                        allWithDebt.length.toString(),
                        '#06b6d4',
                        'personnel',
                        'Inactivos',
                        inactiveWithDebt.length.toString(),
                        'Empleados con deuda:\nCantidad de personas (tanto empleados activos como exempleados inactivos) que tienen saldo pendiente de pago.\n\n* Los exempleados inactivos no entran a la nómina, pero su deuda sigue registrada para poder cobrarles.'
                    )}
                    ${kpiCard(
                        'Préstamos activos',
                        totalLoans.toString(),
                        '#a855f7',
                        'briefcase',
                        'Cerrados',
                        closedLoansCount.toString(),
                        'Préstamos activos:\nNúmero de préstamos que se están cobrando actualmente en la empresa.\n\n* No incluye préstamos ya saldados al 100% ni anulados.'
                    )}
                </div>

                ${renderLoanDuplicateReview({ scope: 'general', employees: scopedState.employees || [] })}

`;
}

function renderLedgerPortfolioIntroduction(scopedState, inactiveWithDebt) {
    return `                ${ConsolidationsBanner(scopedState.employees || [])}
                ${BackfillBanner(scopedState.employees || [])}
                ${ReviewPaymentsPanel(scopedState.employees || [])}

                ${renderLoanHistoryPanel({ scope: 'general', mode: 'general', employees: scopedState.employees || [] })}

                ${inactiveWithDebt.length > 0 ? `
                    <div class="loans-inactive-debt-alert" role="status">
                        <span aria-hidden="true">${icons.get('alert', { size: 18 })}</span>
                        <div>
                            <strong>${inactiveWithDebt.length} empleado${inactiveWithDebt.length === 1 ? '' : 's'} inactivo${inactiveWithDebt.length === 1 ? '' : 's'} mantiene${inactiveWithDebt.length === 1 ? '' : 'n'} préstamos activos.</strong>
                            <span>${inactiveWithDebt.length === 1 ? 'No se incluye' : 'No se incluyen'} en Nómina, pero podés gestionar ${inactiveWithDebt.length === 1 ? 'su deuda' : 'sus deudas'} desde este libro.</span>
                        </div>
                    </div>
                ` : ''}

                `;
}

function renderLedgerToolbar({
    filterView, displayMode, activeLoanCount, allWithDebt, totalLoanCount, allInactive, inactiveEmpLoanCount,
    inactiveWithDebt, settledLoanCount
}) {
    return `
                <!-- Toolbar de Vistas, Búsqueda, Filtros y Orden -->
                <div class="loans-toolbar-card" style="background: #1e293b; border-radius: 12px; padding: 14px 16px; margin-bottom: 20px; border: 1px solid #334155; display: flex; flex-direction: column; gap: 12px;">
                    <!-- Fila 1: Pestañas de Vistas de Cartera + Selector de Modo + Agregar nuevo -->
                    <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center; justify-content: space-between; border-bottom: 1px solid #334155; padding-bottom: 12px;">
                        <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;" role="tablist" aria-label="Vistas de préstamos">
                            <button type="button" role="tab" aria-selected="${filterView === 'active'}" tabindex="${filterView === 'active' ? 0 : -1}"
                                    data-app-fn="setLoansFilterView" data-arg="active"
                                    class="loan-view-tab ${filterView === 'active' ? 'active' : ''}"
                                    title="Ver préstamos o empleados con saldo pendiente de pago">
                                ${icons.get('payroll', { size: 14 })} Con saldo
                                <span class="loan-tab-badge">${displayMode === 'individual' ? activeLoanCount : allWithDebt.length}</span>
                            </button>
                            <button type="button" role="tab" aria-selected="${filterView === 'all'}" tabindex="${filterView === 'all' ? 0 : -1}"
                                    data-app-fn="setLoansFilterView" data-arg="all"
                                    class="loan-view-tab ${filterView === 'all' ? 'active' : ''}"
                                    title="Ver todos (con deuda o saldados)">
                                ${icons.get('personnel', { size: 14 })} Todos
                                <span class="loan-tab-badge">${displayMode === 'individual' ? totalLoanCount : (allWithDebt.length + allInactive.length)}</span>
                            </button>
                            <button type="button" role="tab" aria-selected="${filterView === 'inactive-emp'}" tabindex="${filterView === 'inactive-emp' ? 0 : -1}"
                                    data-app-fn="setLoansFilterView" data-arg="inactive-emp"
                                    class="loan-view-tab ${filterView === 'inactive-emp' ? 'active' : ''}"
                                    title="Ver exempleados inactivos que aún deben dinero">
                                ${icons.get('alert', { size: 14 })} Inactivos
                                <span class="loan-tab-badge">${displayMode === 'individual' ? inactiveEmpLoanCount : inactiveWithDebt.length}</span>
                            </button>
                            <button type="button" role="tab" aria-selected="${filterView === 'settled'}" tabindex="${filterView === 'settled' ? 0 : -1}"
                                    data-app-fn="setLoansFilterView" data-arg="settled"
                                    class="loan-view-tab ${filterView === 'settled' ? 'active' : ''}"
                                    title="Ver préstamos ya pagados al 100%">
                                ${icons.get('check', { size: 14 })} Saldados
                                <span class="loan-tab-badge">${displayMode === 'individual' ? settledLoanCount : allInactive.length}</span>
                            </button>
                        </div>

                        <!-- Selector de Modo de Visualización: Agrupado por empleado vs Por préstamo individual -->
                        <div class="loan-mode-toggle" role="group" aria-label="Modo de visualización" style="display: inline-flex; align-items: center; background: #0f172a; padding: 3px; border-radius: 8px; border: 1px solid #334155; gap: 3px;">
                            <button type="button" data-app-fn="setLoansDisplayMode" data-arg="grouped"
                                    class="loan-mode-btn ${displayMode === 'grouped' ? 'active' : ''}"
                                    title="Ver tarjetas agrupadas por empleado">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                                <span>Por empleado</span>
                            </button>
                            <button type="button" data-app-fn="setLoansDisplayMode" data-arg="individual"
                                    class="loan-mode-btn ${displayMode === 'individual' ? 'active' : ''}"
                                    title="Ver préstamos desglosados por unidad separados">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>
                                <span>Por préstamo</span>
                            </button>
                        </div>

`;
}

function renderLedgerPickerActions(ledger, sortBy, sortOrder) {
    return `                        <button type="button" data-app-fn="openLoansEmployeePicker"
                                style="padding: 8px 16px; background: #f59e0b; color: #000; border: none; border-radius: 8px; font-weight: 800; font-size: 0.85rem; cursor: pointer; display: inline-flex; align-items: center; gap: 8px; transition: filter 0.15s; margin-left: auto;">
                            ${icons.get('add', { size: 16 })} Agregar nuevo
                        </button>
                    </div>

                    <!-- Fila 2: Buscador + Controles de Ordenación y Menú de Filtros -->
                    <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center;">
                        <div style="flex: 1; min-width: 200px; position: relative;">
                            <input type="text" autocomplete="off"
                                    aria-label="Buscar empleado por nombre o número"
                                    placeholder="🔍 Buscar empleado por nombre o número..."
                                    value="${escapeAttr(ledger.search || '')}"
                                    data-ui-input="setLoansSearch"
                                    style="width: 100%; padding: 9px 34px 9px 12px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; color: #f1f5f9; font-size: 0.88rem;">
                            ${ledger.search ? `
                                <button type="button" data-ui-click="clearLoansSearch" title="Limpiar búsqueda" aria-label="Limpiar búsqueda"
                                        style="position: absolute; right: 8px; top: 50%; transform: translateY(-50%); background: transparent; border: none; color: #94a3b8; font-size: 0.95rem; cursor: pointer; padding: 2px 4px;">
                                    ✕
                                </button>
                            ` : ''}
                        </div>

                        <!-- Grupo de Ordenamiento -->
                        <div style="display: flex; align-items: center; gap: 4px; background: #0f172a; padding: 4px 6px; border-radius: 8px; border: 1px solid #334155;">
                            <span style="font-size: 0.7rem; color: #94a3b8; font-weight: 700; text-transform: uppercase; padding: 0 4px; display: inline-flex; align-items: center; gap: 4px;">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M6 12h12M9 18h6"/></svg>
                                Ordenar:
                            </span>
                            <button type="button" data-app-fn="setLoansSortBy" data-arg="number"
                                    title="Ordenar por número de orden / empleado (${sortBy === 'number' && sortOrder === 'asc' ? 'Menor a mayor' : 'Mayor a menor'})"
                                    class="loan-sort-btn ${sortBy === 'number' ? 'active' : ''}">
                                Nº Orden ${sortBy === 'number' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                            </button>
                            <button type="button" data-app-fn="setLoansSortBy" data-arg="balance"
                                    title="Ordenar por monto (${sortBy === 'balance' && sortOrder === 'desc' ? 'Mayor a menor' : 'Menor a mayor'})"
                                    class="loan-sort-btn ${sortBy === 'balance' ? 'active' : ''}">
                                Monto ${sortBy === 'balance' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                            </button>
                            ${LOAN_DATE_SORTS.map(option => `
                            <button type="button" data-app-fn="setLoansSortBy" data-arg="${option.key}"
                                    title="Ordenar por ${option.title} (${sortBy === option.key && sortOrder === 'asc' ? 'Más antiguo primero' : 'Más reciente primero'})"
                                    class="loan-sort-btn ${sortBy === option.key ? 'active' : ''}">
                                ${option.label} ${sortBy === option.key ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                            </button>`).join('')}
                        </div>

`;
}

function renderLedgerAdvancedFilters({
    hasActiveFilters, showFilterMenu, activeFilterCount, sorted, baseList, displayMode, amountFilter,
    dateFilter
}) {
    return `                        <!-- Botón Toggle de Filtros Avanzados -->
                        <button type="button" data-app-fn="toggleLoansFilterMenu"
                                class="loan-filter-toggle-btn ${hasActiveFilters || showFilterMenu ? 'active' : ''}"
                                style="padding: 8px 12px; background: ${showFilterMenu ? 'rgba(6, 182, 212, 0.15)' : '#0f172a'}; border: 1px solid ${showFilterMenu ? '#06b6d4' : '#334155'}; border-radius: 8px; color: ${showFilterMenu ? '#06b6d4' : '#f1f5f9'}; font-size: 0.82rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
                            <span>Filtros</span>
                            ${activeFilterCount > 0 ? `<span class="loan-tab-badge" style="background: #06b6d4; color: #081a24; padding: 0 5px;">${activeFilterCount}</span>` : ''}
                        </button>

                        <div style="font-size: 0.8rem; color: #94a3b8; white-space: nowrap; margin-left: auto;">
                            Mostrando ${sorted.length} de ${baseList.length} ${displayMode === 'individual' ? 'préstamos' : 'empleados'}
                        </div>
                    </div>

                    <!-- Panel Desplegable de Filtros Avanzados -->
                    ${showFilterMenu ? `
                    <div class="loans-filter-panel" style="background: #0f172a; border-radius: 8px; padding: 10px 14px; border: 1px solid #334155; display: flex; gap: 14px; flex-wrap: wrap; align-items: center;">
                        <!-- Filtro por Monto -->
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <label style="font-size: 0.75rem; color: #94a3b8; font-weight: 600;">Filtrar Monto:</label>
                            <select data-ui-change="setLoansAmountFilter"
                                    style="background: #1e293b; color: #f1f5f9; border: 1px solid #334155; border-radius: 6px; padding: 5px 8px; font-size: 0.8rem;">
                                <option value="all" ${amountFilter === 'all' ? 'selected' : ''}>Todos los montos</option>
                                <option value="under5k" ${amountFilter === 'under5k' ? 'selected' : ''}>Menor a $5,000</option>
                                <option value="5k-15k" ${amountFilter === '5k-15k' ? 'selected' : ''}>$5,000 a $15,000</option>
                                <option value="over15k" ${amountFilter === 'over15k' ? 'selected' : ''}>Mayor a $15,000</option>
                            </select>
                        </div>

                        <!-- Filtro por Fecha de Último Préstamo -->
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <label style="font-size: 0.75rem; color: #94a3b8; font-weight: 600;">Filtrar Fecha:</label>
                            <select data-ui-change="setLoansDateFilter"
                                    style="background: #1e293b; color: #f1f5f9; border: 1px solid #334155; border-radius: 6px; padding: 5px 8px; font-size: 0.8rem;">
                                <option value="all" ${dateFilter === 'all' ? 'selected' : ''}>Cualquier fecha</option>
                                <option value="30d" ${dateFilter === '30d' ? 'selected' : ''}>Últimos 30 días</option>
                                <option value="90d" ${dateFilter === '90d' ? 'selected' : ''}>Últimos 90 días</option>
                                <option value="year" ${dateFilter === 'year' ? 'selected' : ''}>Este año (${new Date().getFullYear()})</option>
                            </select>
                        </div>

                        ${hasActiveFilters ? `
                            <button type="button" data-app-fn="resetLoansFilters"
                                    style="background: transparent; border: 1px dashed #ef4444; color: #ef4444; border-radius: 6px; padding: 4px 8px; font-size: 0.75rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin-left: auto;">
                                ✕ Limpiar filtros
                            </button>
                        ` : ''}
                    </div>
                    ` : ''}
                </div>

`;
}

function renderLedgerResults(sorted, search, hasActiveFilters, sortBy, displayMode) {
    return `                <!-- Employee list / Loans list -->
                ${sorted.length === 0 ? `
                <div style="text-align: center; padding: 60px 20px; background: #1e293b; border-radius: 12px; border: 1px solid #334155;">
                    <div style="font-size: 3rem; margin-bottom: 12px; opacity: 0.4;">${icons.get('payroll')}</div>
                    <div style="color: #94a3b8; font-size: 0.95rem;">
                        ${search ? 'No se encontraron resultados que coincidan con la búsqueda' : (hasActiveFilters ? 'No hay resultados que coincidan con los filtros seleccionados' : 'No hay datos para mostrar en esta vista')}
                    </div>
                </div>
                ` : sorted.map(item => {
                    const isAmountSorted = sortBy === 'balance';
                    const isNumberSorted = sortBy === 'number';
                    const loanDates = renderLoanDates(item, sortBy);

                    if (displayMode === 'individual') {
                        // Tarjeta individual por préstamo (desglosada por unidad)
                        return renderLedgerLoanRecord(item, isNumberSorted, loanDates, isAmountSorted);
                    }

                    // Tarjeta agrupada por empleado
                    return `
                    <div role="button" tabindex="0"
                         data-app-fn="selectLoansEmployee" data-arg="${item.employeeId}"
                         style="background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; cursor: pointer; transition: all 0.15s; display: flex; align-items: center; gap: 10px;"
                         class="hover-accent-border">
                        <!-- Number avatar -->
                        <div style="width: 36px; height: 36px; background: ${isNumberSorted ? 'rgba(6, 182, 212, 0.18)' : 'rgba(245,158,11,0.12)'}; border: ${isNumberSorted ? '1px solid rgba(6, 182, 212, 0.4)' : 'none'}; border-radius: 8px; display: flex; align-items: center; justify-content: center; color: ${isNumberSorted ? '#06b6d4' : '#f59e0b'}; font-weight: 800; font-size: 0.8rem; flex-shrink: 0;">
                            ${item.number || '?'}
                        </div>
                        <!-- Name + sub-line, takes whatever space is left -->
                        <div style="flex: 1; min-width: 0;">
                            <div style="display: flex; align-items: center; gap: 7px; min-width: 0;">
                                <span style="color: #f1f5f9; font-weight: 700; font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHTML(item.name)}</span>
                                ${item.active === false ? '<span class="loan-employee-status loan-employee-status--inactive">Inactivo</span>' : ''}
                            </div>
                            <div style="color: #94a3b8; font-size: 0.72rem; margin-top: 2px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center;">
                                <span>${item.loanCount} préstamo${item.loanCount === 1 ? '' : 's'}</span>
                                <span>·</span>
                                <span>Pagado ${formatCurrency(item.totalPaid)}</span>
                                ${loanDates}
                            </div>
                        </div>
                        <!-- Balance pinned to the right -->
                        <div style="text-align: right; flex-shrink: 0;"
                             title="Saldo pendiente: ${formatCurrency(item.totalBalance)} (Falta por pagar)&#10;Total a devolver: ${formatCurrency(item.totalDue)} (Capital + Intereses)&#10;Total pagado: ${formatCurrency(item.totalPaid)}">
                            <div style="font-size: 1.05rem; font-weight: 900; color: ${isAmountSorted ? '#f59e0b' : '#f1f5f9'}; line-height: 1.1;">${formatCurrency(item.totalBalance)}</div>
                            <div style="font-size: 0.65rem; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em;">de ${formatCurrency(item.totalDue)}</div>
                        </div>
                    </div>
                    `;
                }).join('')}

`;
}

function renderLedgerInactiveAccounts(filterView, allInactive, ledger, filteredInactive) {
    return `                <!-- Apartado colapsable: Cuentas Saldadas (Inactivas) -->
                ${filterView === 'active' && allInactive.length > 0 ? `
                <div style="margin-top: 30px; margin-bottom: 20px;">
                    <button type="button" data-app-fn="toggleInactiveHistory"
                            style="width: 100%; display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: #1e293b; border: 1px solid #334155; border-radius: 10px; color: #e2e8f0; font-weight: 700; font-size: 0.85rem; cursor: pointer; text-align: left; outline: none; transition: border-color 0.15s;"
                            class="hover-muted-border">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span style="color: rgb(16, 185, 115); display: inline-flex; align-items: center;">${icons.get('check', { size: 16 })}</span>
                            <span>Historial de cuentas saldadas (${allInactive.length})</span>
                        </div>
                        <span style="font-size: 0.75rem; color: #64748b;">
                            ${ledger.showInactiveHistory ? 'Ocultar ▲' : 'Mostrar ▼'}
                        </span>
                    </button>
                    
                    ${ledger.showInactiveHistory ? `
                        <div style="margin-top: 8px;">
                            ${filteredInactive.length === 0 ? `
                                <div style="text-align: center; padding: 20px; color: #64748b; font-size: 0.85rem;">
                                    No se encontraron cuentas saldadas que coincidan
                                </div>
                            ` : filteredInactive.map(emp => `
                                <div role="button" tabindex="0"
                                     data-app-fn="selectLoansEmployee" data-arg="${emp.employeeId}"
                                     style="background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; cursor: pointer; transition: all 0.15s; display: flex; align-items: center; gap: 10px; opacity: 0.8;"
                                     class="hover-loan-highlight">
                                    <!-- Number avatar -->
                                    <div style="width: 36px; height: 36px; background: rgba(16,185,115,0.12); border-radius: 8px; display: flex; align-items: center; justify-content: center; color: rgb(16, 185, 115); font-weight: 800; font-size: 0.8rem; flex-shrink: 0;">
                                        ${emp.number || '?'}
                                    </div>
                                    <!-- Name + sub-line -->
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="color: #e2e8f0; font-weight: 700; font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHTML(emp.name)}</div>
                                        <div style="color: #94a3b8; font-size: 0.7rem; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                                            ${emp.loanCount} préstamo${emp.loanCount === 1 ? '' : 's'} · Totalmente pagado
                                        </div>
                                    </div>
                                    <!-- Total paid/due pinned to the right -->
                                    <div style="text-align: right; flex-shrink: 0;"
                                         title="Cuenta saldada:&#10;Total prestado y recuperado: ${formatCurrency(emp.totalPaid)}&#10;Saldo pendiente: $0.00">
                                        <div style="font-size: 0.95rem; font-weight: 800; color: rgb(16, 185, 115); line-height: 1.1;">${formatCurrency(emp.totalPaid)}</div>
                                        <div style="font-size: 0.6rem; color: #64748b; text-transform: uppercase;">recuperado</div>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    ` : ''}
                </div>
                ` : ''}
                `;
}

function renderLedgerLoanRecord(item, isNumberSorted, loanDates, isAmountSorted) {
    return `
                        <div role="button" tabindex="0"
                             data-app-fn="selectLoansEmployee" data-arg="${item.employeeId}"
                             style="background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; cursor: pointer; transition: all 0.15s; display: flex; align-items: center; gap: 10px;"
                             class="hover-accent-border">
                            <!-- Number avatar -->
                            <div style="width: 36px; height: 36px; background: ${isNumberSorted ? 'rgba(6, 182, 212, 0.18)' : 'rgba(245,158,11,0.12)'}; border: ${isNumberSorted ? '1px solid rgba(6, 182, 212, 0.4)' : 'none'}; border-radius: 8px; display: flex; align-items: center; justify-content: center; color: ${isNumberSorted ? '#06b6d4' : '#f59e0b'}; font-weight: 800; font-size: 0.8rem; flex-shrink: 0;">
                                ${item.number || '?'}
                            </div>
                            <!-- Name + concept chip + status + sub-line -->
                            <div style="flex: 1; min-width: 0;">
                                <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap;">
                                    <span style="color: #f1f5f9; font-weight: 700; font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHTML(item.name)}</span>
                                    ${item.active === false ? '<span class="loan-employee-status loan-employee-status--inactive">Inactivo</span>' : ''}
                                    <span style="background: rgba(148, 163, 184, 0.14); border: 1px solid rgba(148, 163, 184, 0.25); color: #cbd5e1; padding: 1px 7px; border-radius: 4px; font-size: 0.72rem; font-weight: 600;">
                                        ${escapeHTML(item.concept)}
                                    </span>
                                    ${item.status === LOAN_STATUS.PAID ? '<span style="background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35); color: #10b981; padding: 1px 6px; border-radius: 4px; font-size: 0.68rem; font-weight: 700;">Saldado</span>' : ''}
                                </div>
                                <div style="color: #94a3b8; font-size: 0.72rem; margin-top: 3px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center;">
                                    <span>${item.installmentMode === 'installments' ? `${item.installmentCount || 1} cuotas` : 'Pago único'}</span>
                                    <span>·</span>
                                    <span>Pagado ${formatCurrency(item.totalPaid)}</span>
                                    ${loanDates}
                                </div>
                            </div>
                            <!-- Balance pinned to the right -->
                            <div style="text-align: right; flex-shrink: 0;"
                                 title="Préstamo: ${escapeAttr(item.concept)}&#10;Saldo pendiente: ${formatCurrency(item.totalBalance)} (Falta por pagar)&#10;Total a devolver: ${formatCurrency(item.totalDue)}&#10;Pagado: ${formatCurrency(item.totalPaid)}">
                                <div style="font-size: 1.05rem; font-weight: 900; color: ${isAmountSorted ? '#f59e0b' : '#f1f5f9'}; line-height: 1.1;">${formatCurrency(item.totalBalance)}</div>
                                <div style="font-size: 0.65rem; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em;">de ${formatCurrency(item.totalDue)}</div>
                            </div>
                        </div>
                        `;
}

/** Aviso «Completar datos» (fase D): número fijo, nómina de cobro y origen de abonos. */
function BackfillBanner(employees) {
    const plan = planLoanBackfill(employees, getActivePayrollSettings(state).payPeriod);
    if (!plan.total) return '';
    const parts = [
        plan.numbers ? `${plan.numbers} sin número fijo` : '',
        plan.dueDates ? `${plan.dueDates} sin nómina de cobro` : '',
        plan.payrollPayments + plan.directPayments + plan.reviewPayments ? `${plan.payrollPayments + plan.directPayments + plan.reviewPayments} abonos sin origen` : ''
    ].filter(Boolean).join(' · ');
    return `
        <div class="la-cons-banner la-fill-banner" role="status">
            <span>🧩 <b>Completar datos de préstamos:</b> ${escapeHTML(parts)}. Solo rellena lo que falta; no cambia montos.</span>
            <button type="button" class="la-btn la-btn--sm la-btn--cap" data-app-fn="laApplyBackfill">Completar</button>
        </div>`;
}

/** Abonos fuera de los días de pago: se revisan uno por uno. */
function ReviewPaymentsPanel(employees) {
    const list = listPaymentsToReview(employees);
    if (!list.length) return '';
    return `
        <details class="la-review">
            <summary>🔎 <b>Abonos por revisar (${list.length})</b> · cayeron fuera de los días de pago: ¿fueron descuento de nómina o directos?</summary>
            <div class="la-review__list">
                ${list.map(({ emp, loan, payment }) => {
                    const ref = escapeAttr(`${emp.id}|${loan.id}|${payment.id}`);
                    return `<div class="la-review__row"><span><b>${escapeHTML(emp.name || '')}</b> #${escapeHTML(emp.number ?? '')} · ${formatDateShort(payment.date)} · <b>${formatCurrency(payment.amount)}</b>${payment.note ? ` · ${escapeHTML(payment.note)}` : ''}</span>
                        <span class="la-review__acts"><button type="button" class="la-btn la-btn--sm" data-app-fn="laReviewPayment" data-arg="${ref}" data-arg2="payroll">Nómina</button><button type="button" class="la-btn la-btn--sm" data-app-fn="laReviewPayment" data-arg="${ref}" data-arg2="direct">Directo</button></span></div>`;
                }).join('')}
            </div>
        </details>`;
}

/** Aviso de consolidaciones por deshacer (Consolidar se quitó; vuelven a ser préstamos separados). */
function ConsolidationsBanner(employees) {
    const found = employees.flatMap(emp => findConsolidations(emp));
    if (!found.length) return '';
    const people = new Set(employees.filter(emp => findConsolidations(emp).length).map(emp => emp.id)).size;
    return `
        <div class="la-cons-banner" role="status">
            <span>🔗 <b>${found.length} consolidación${found.length === 1 ? '' : 'es'} por deshacer</b> en ${people} empleado${people === 1 ? '' : 's'}. Los préstamos vuelven a ser separados; lo que deben no cambia.</span>
            <button type="button" class="la-btn la-btn--sm la-btn--refi" data-app-fn="laUndoAllConsolidations">Deshacer todas</button>
        </div>`;
}

function kpiCard(label, value, color, iconName, subLabel = '', subValue = '', tooltip = '') {
    const subHTML = (subLabel && subValue)
        ? `<div style="font-size: 0.65rem; color: #64748b; margin-top: 6px; border-top: 1px dashed #334155; padding-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(`${subLabel}: ${subValue}`)}">${subLabel}: <span style="font-weight: 700;">${subValue}</span></div>`
        : '';
    return `
        <div class="loan-kpi-card" title="${escapeAttr(tooltip)}" style="background: #1e293b; border-radius: 10px; padding: 12px; border: 1px solid #334155; border-left: 4px solid ${color}; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; cursor: help;">
            <div>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <div style="color: ${color}; flex-shrink: 0;">${icons.get(iconName, { size: 16 })}</div>
                        <div style="font-size: 0.65rem; color: #94a3b8; text-transform: uppercase; font-weight: 700; letter-spacing: 0.03em; line-height: 1.2;">${label}</div>
                    </div>
                    ${tooltip ? `<span style="font-size: 0.65rem; color: #64748b; border: 1px solid #334155; border-radius: 50%; width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; font-weight: 800;" aria-hidden="true">?</span>` : ''}
                </div>
                <div style="font-size: 1.15rem; font-weight: 900; color: #f1f5f9; word-break: break-word; line-height: 1.1; font-variant-numeric: tabular-nums;">${value}</div>
            </div>
            ${subHTML}
        </div>
    `;
}

// ─── CATÁLOGO COMPLETO DE TARJETAS DE RESUMEN (KPI) ──────────────────────────

export const LOANS_KPI_CATALOG = {
    balance: {
        id: 'balance',
        name: 'Saldo pendiente',
        description: 'Monto total adeudado hoy incluyendo recargos o intereses pendientes.',
        color: '#f59e0b',
        icon: 'payroll',
        render: (emp, data) => kpiCard(
            'Saldo pendiente',
            formatCurrency(data.totalBalance),
            '#f59e0b',
            'payroll',
            'Total con interés',
            formatCurrency(data.activeTotalDue),
            'Saldo pendiente:\nEs el dinero total que el empleado debe actualmente a la empresa.\n\nFórmula:\nSaldo pendiente = Total a devolver − Total pagado'
        )
    },
    paid: {
        id: 'paid',
        name: 'Total abonado',
        description: 'Suma amortizada en préstamos activos y porcentaje de avance hacia saldo cero.',
        color: 'rgb(16, 185, 115)',
        icon: 'check',
        render: (emp, data) => kpiCard(
            'Total abonado',
            formatCurrency(data.activePaid),
            'rgb(16, 185, 115)',
            'check',
            'Progreso de pago',
            data.active.length > 0 ? `${data.progressPct}% saldado` : (data.allLoans.length > 0 ? '100% saldado' : '0%'),
            'Total abonado:\nDinero real que el empleado ya entregó en abonos o descuentos de nómina para sus préstamos activos.\n\n* Histórico acumulado: ' + formatCurrency(data.allTimePaid)
        )
    },
    nextDeduction: {
        id: 'nextDeduction',
        name: 'Próximo descuento',
        description: 'Retención programada a aplicar en el próximo corte de nómina.',
        color: '#06b6d4',
        icon: 'calendar',
        render: (emp, data) => kpiCard(
            'Próximo descuento',
            formatCurrency(data.nextPayrollDeduction),
            '#06b6d4',
            'calendar',
            'Frecuencia',
            'Próximo cierre de nómina',
            'Próximo descuento:\nMonto a descontar en el próximo cierre de nómina.\n\n* Corresponde a las próximas cuotas o saldos pendientes del empleado.'
        )
    },
    history: {
        id: 'history',
        name: 'Historial de préstamos',
        description: 'Conteo de préstamos activos, saldados con éxito y créditos anulados.',
        color: '#a855f7',
        icon: 'briefcase',
        render: (emp, data) => kpiCard(
            'Historial de préstamos',
            `${data.active.length} ${data.active.length === 1 ? 'activo' : 'activos'}`,
            '#a855f7',
            'briefcase',
            'Historial',
            `${data.paid.length} saldados · ${data.writtenOff.length} anulados`,
            'Récord del empleado:\nHistorial de préstamos solicitados y saldados en la empresa.\n\n* ' + data.allLoans.length + ' préstamo(s) en total.'
        )
    },
    salaryPressure: {
        id: 'salaryPressure',
        name: 'Presión salarial',
        description: 'Porcentaje del sueldo del período comprometido en deducciones de préstamos.',
        color: '#ef4444',
        icon: 'analytics',
        render: (emp, data) => {
            const periodSalary = data.periodSalary || 0;
            const pressurePct = periodSalary > 0
                ? Math.min(100, Math.round((data.nextPayrollDeduction / periodSalary) * 100))
                : 0;
            const color = pressurePct > 40 ? '#ef4444' : (pressurePct > 20 ? '#f59e0b' : '#10b981');
            const label = periodSalary > 0
                ? (pressurePct > 40 ? 'Riesgo alto (>40%)' : (pressurePct > 20 ? 'Riesgo moderado' : 'Nivel seguro'))
                : 'Sin sueldo base';
            return kpiCard(
                'Presión salarial',
                periodSalary > 0 ? `${pressurePct}% de nómina` : 'No asignado',
                color,
                'analytics',
                'Semáforo',
                label,
                'Presión salarial:\nPorcentaje del sueldo neto del período comprometido en cuotas de préstamos.\n\n* Deducción: ' + formatCurrency(data.nextPayrollDeduction) + (periodSalary > 0 ? (' de ' + formatCurrency(periodSalary)) : '')
            );
        }
    },
    accruedInterest: {
        id: 'accruedInterest',
        name: 'Intereses acumulados',
        description: 'Ganancia o costo financiero total generado por intereses devengados.',
        color: '#f43f5e',
        icon: 'trending-up',
        render: (emp, data) => kpiCard(
            'Intereses acumulados',
            formatCurrency(data.activeTotalInterest),
            '#f43f5e',
            'trending-up',
            'Total histórico',
            data.allTimeInterest > 0 ? formatCurrency(data.allTimeInterest) : 'Sin recargos',
            'Intereses acumulados:\nCosto financiero total generado por intereses iniciales o refinanciamientos en los préstamos activos.'
        )
    },
    projectedPayoff: {
        id: 'projectedPayoff',
        name: 'Proyección de finiquito',
        description: 'Períodos estimados necesarios para saldar completamente la deuda.',
        color: '#38bdf8',
        icon: 'clock',
        render: (emp, data) => {
            const estPeriods = data.nextPayrollDeduction > 0
                ? Math.ceil(data.totalBalance / data.nextPayrollDeduction)
                : (data.totalBalance > 0 ? 0 : 0);
            const val = data.totalBalance <= 0
                ? 'Al día'
                : (estPeriods > 0 ? `~${estPeriods} período${estPeriods === 1 ? '' : 's'}` : 'Indefinido');
            const sub = data.totalBalance <= 0 ? 'Sin saldo pendiente' : 'Al ritmo actual de pago';
            return kpiCard(
                'Proyección de finiquito',
                val,
                '#38bdf8',
                'clock',
                'Estimación',
                sub,
                'Proyección de finiquito:\nCantidad aproximada de cortes de nómina requeridos para liquidar la deuda actual al ritmo de descuento programado.'
            );
        }
    },
    totalBorrowed: {
        id: 'totalBorrowed',
        name: 'Capital desembolsado',
        description: 'Suma de capitales originales entregados sin contar intereses.',
        color: '#818cf8',
        icon: 'dollar',
        render: (emp, data) => kpiCard(
            'Capital desembolsado',
            formatCurrency(data.totalPrincipal),
            '#818cf8',
            'dollar',
            'Histórico total',
            data.allTimePrincipal > data.totalPrincipal ? formatCurrency(data.allTimePrincipal) : `${data.active.length} préstamo(s)`,
            'Capital desembolsado:\nTotal acumulado de dinero neto prestado al empleado originalmente.'
        )
    },
    availableCapacity: {
        id: 'availableCapacity',
        name: 'Capacidad disponible',
        description: 'Margen libre para nuevos préstamos antes del límite de endeudamiento (40%).',
        color: '#10b981',
        icon: 'layers',
        render: (emp, data) => {
            const periodSalary = data.periodSalary || 0;
            const maxAllowed = periodSalary * 0.40;
            const availableQuota = Math.max(0, maxAllowed - data.nextPayrollDeduction);
            const availablePct = periodSalary > 0 ? Math.round((availableQuota / periodSalary) * 100) : 0;
            return kpiCard(
                'Capacidad disponible',
                periodSalary > 0 ? formatCurrency(availableQuota) : 'No disponible',
                '#10b981',
                'layers',
                'Margen libre',
                periodSalary > 0 ? `${availablePct}% restante` : 'Requiere salario',
                'Capacidad disponible:\nMargen de deducción que el empleado aún puede comprometer sin sobrepasar el límite de endeudamiento responsable (40%).'
            );
        }
    },
    averageInstallment: {
        id: 'averageInstallment',
        name: 'Cuota promedio',
        description: 'Monto promedio de cuota programada por préstamo o período.',
        color: '#6366f1',
        icon: 'reports',
        render: (emp, data) => {
            const count = data.active.length;
            const avgVal = count > 0 ? (data.nextPayrollDeduction / count) : 0;
            return kpiCard(
                'Cuota promedio',
                formatCurrency(avgVal),
                '#6366f1',
                'reports',
                'Por préstamo activo',
                `${count} activo${count === 1 ? '' : 's'}`,
                'Cuota promedio:\nPromedio de deducción correspondiente a cada uno de los préstamos activos del empleado.'
            );
        }
    }
};

// ─── DETAIL VIEW (one employee) ──────────────────────────────────────────────

function EmployeeLoansDetail(empId) {
    const emp = findScopedLoanEmployee(empId);
    if (!emp) {
        return `
            <div style="text-align: center; padding: 60px 20px;">
                <div style="color: #94a3b8;">Empleado no encontrado</div>
                <button data-app-fn="clearLoansEmployee" style="margin-top: 12px; padding: 8px 16px; background: #06b6d4; color: #000; border: none; border-radius: 8px; font-weight: 700; cursor: pointer;">← Volver</button>
            </div>
        `;
    }

    const allLoans = emp.loans || [];
    const active = allLoans.filter(l => l.status === LOAN_STATUS.ACTIVE);
    const paid = allLoans.filter(l => l.status === LOAN_STATUS.PAID);
    const writtenOff = allLoans.filter(l => l.status === LOAN_STATUS.WRITTEN_OFF);
    const totalBalance = active.reduce((s, l) => s + getBalance(l), 0);
    const activeTotalDue = active.reduce((s, l) => s + getTotalDue(l), 0);
    const activePaid = active.reduce((s, l) => s + getPaidAmount(l), 0);
    const allTimePaid = allLoans.reduce((s, l) => s + getPaidAmount(l), 0);
    const progressPct = activeTotalDue > 0 ? Math.round((activePaid / activeTotalDue) * 100) : (allLoans.length > 0 && active.length === 0 ? 100 : 0);
    const nextPayrollDeduction = active.reduce((sum, loan) => {
        const options = getPayrollDeductionOptions(loan);
        return sum + (options.length > 0 ? Number(options[0].amount || 0) : getBalance(loan));
    }, 0);

    const activeTotalInterest = active.reduce((s, l) => s + (getTotalInterestAccrued(l) || 0), 0);
    const allTimeInterest = allLoans.reduce((s, l) => s + (getTotalInterestAccrued(l) || 0), 0);
    const totalPrincipal = active.reduce((s, l) => s + (Number(l.principal) || 0), 0);
    const allTimePrincipal = allLoans.reduce((s, l) => s + (Number(l.principal) || 0), 0);
    const periodSalary = getEmployeePeriodSalary(emp, null, state);

    const cardContext = {
        emp,
        allLoans,
        active,
        paid,
        writtenOff,
        totalBalance,
        activeTotalDue,
        activePaid,
        allTimePaid,
        progressPct,
        nextPayrollDeduction,
        activeTotalInterest,
        allTimeInterest,
        totalPrincipal,
        allTimePrincipal,
        periodSalary
    };

    const employeeNameParts = String(emp.name || '').trim().split(/\s+/).filter(Boolean);
    const employeeFirstName = employeeNameParts.shift() || 'Sin nombre';
    const employeeRemainingName = employeeNameParts.join(' ');

    const ledger = state.loansLedger || {};
    const showAddForm = !!ledger.showAddForm;

    // Fase 2 U4: detector post-merge de posibles duplicados por creación
    // concurrente (doble señal: mismo seq + monto igual + fechas cercanas).
    // U4 solo avisa; el wizard de resolución es U5.
    const duplicateCandidates = detectLoanDuplicateCandidates(emp);

    const DEFAULT_LOANS_KPI_CARDS = ['balance', 'paid', 'nextDeduction', 'history'];
    const activeCardIds = (state.settings && Array.isArray(state.settings.loansKpiCards) && state.settings.loansKpiCards.length > 0)
        ? state.settings.loansKpiCards
        : ((state.settings && state.settings.loansKpiDensity === 'compact') ? ['balance', 'nextDeduction'] : DEFAULT_LOANS_KPI_CARDS);

    const renderedCardsHtml = activeCardIds
        .filter(id => LOANS_KPI_CATALOG[id])
        .map(id => LOANS_KPI_CATALOG[id].render(emp, cardContext))
        .join('');

    return `
        <div class="loans-employee-detail" style="max-width: 1000px; margin: 0 auto;">
            <!-- Header with back button -->
            <div class="loans-detail-header" style="background: #1e293b; border-radius: 12px; padding: 16px 18px; border: 1px solid #334155; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
                <div class="loans-detail-header__identity" style="display: flex; align-items: center; gap: 12px;">
                    <button type="button"
                            class="loans-detail-back"
                            data-app-fn="clearLoansEmployee"
                            aria-label="Volver a préstamos / adelantos">
                        <svg class="loans-detail-back__icon" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M19 12H5"></path>
                            <path d="m12 19-7-7 7-7"></path>
                        </svg>
                    </button>
                    <div class="loans-detail-header__employee">
                        <div class="loans-detail-header__name" style="color: #f1f5f9; font-weight: 800; font-size: 1.1rem;">
                            <span class="loans-detail-header__name-line">${escapeHTML(employeeFirstName)}</span>
                            ${employeeRemainingName ? `<span class="loans-detail-header__name-line">${escapeHTML(employeeRemainingName)}</span>` : ''}
                        </div>
                        <div class="loans-detail-header__number" style="color: #94a3b8; font-size: 0.8rem;">#${emp.number}</div>
                    </div>
                </div>
                <div class="loans-detail-header__balance" style="text-align: right;">
                    <div style="font-size: 0.7rem; color: #94a3b8; text-transform: uppercase; font-weight: 700;">Saldo pendiente</div>
                    <div style="font-size: 1.5rem; font-weight: 900; color: #f59e0b;">${formatCurrency(totalBalance)}</div>
                </div>
            </div>

            <div class="la-classic-note">Estás en la ficha anterior. <button type="button" class="la-link" data-app-fn="laUseClassicView" data-arg="0">Usar la cuenta de préstamos</button></div>

            <!-- Employee KPI stats cards & unified gear customization -->
            <div class="loan-kpis-header">
                <span class="loan-kpis-title">Resumen de cuenta (${activeCardIds.length} métricas)</span>
                <button type="button"
                        class="loans-unified-gear-btn loan-kpis-density-toggle"
                        data-app-fn="openLoansSettingsModal"
                        title="Personalizar tarjetas y visualización de préstamos"
                        aria-label="Personalizar préstamos">
                    ${icons.get('settings', { size: 14 })}
                    <span>Personalizar (⚙️)</span>
                </button>
            </div>
            <div class="loans-employee-kpis" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 16px;">
                ${renderedCardsHtml}
            </div>

            ${renderLoanDuplicateReview({ scope: String(emp.id), employees: [emp] })}

            ${renderLoanHistoryPanel({ scope: String(emp.id), mode: 'employee', employees: [emp] })}

            ${duplicateCandidates.length > 0 ? `
                <div style="background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.5); border-radius: 12px; padding: 14px 16px; margin-bottom: 16px;">
                    <div style="color: #fca5a5; font-weight: 800; font-size: 0.85rem; margin-bottom: 6px;">⚠️ Posibles préstamos duplicados</div>
                    <div style="color: #cbd5e1; font-size: 0.78rem; line-height: 1.5; margin-bottom: 4px;">
                        Estos pares tienen el mismo monto, fecha cercana y el mismo número de secuencia — pueden ser el MISMO préstamo anotado desde dos dispositivos.
                    </div>
                    ${duplicateCandidates.map(c => `
                        <div style="background: rgba(15,23,42,0.6); border-radius: 8px; padding: 10px 12px; margin-top: 8px;">
                            <div style="display: flex; flex-direction: column; gap: 6px;">
                                ${[c.a, c.b].map(l => `
                                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;">
                                        <span style="color: #e2e8f0; font-size: 0.78rem;">
                                            "${escapeHTML(l.concept || 'Préstamo')}" · ${formatDateShort(l.startDate)} · ${formatCurrency(l.principal)}
                                            ${getPaidAmount(l) > 0 ? ` · <span style="color:#6ee7b7;">abonado ${formatCurrency(getPaidAmount(l))}</span>` : ''}
                                        </span>
                                        <button type="button" data-app-fn="resolveDupDeleteLoan" data-arg="${escapeAttr(l.id)}"
                                                style="padding: 4px 10px; background: rgba(239,68,68,0.2); border: 1px solid rgba(239,68,68,0.6); color: #fca5a5; border-radius: 6px; font-size: 0.72rem; font-weight: 700; cursor: pointer; white-space: nowrap;">
                                            🗑️ Eliminar este
                                        </button>
                                    </div>
                                `).join('')}
                            </div>
                            <button type="button" data-app-fn="resolveDupKeepBoth" data-arg="${escapeAttr(c.a.id)}" data-arg2="${escapeAttr(c.b.id)}"
                                    style="margin-top: 8px; width: 100%; padding: 6px 10px; background: rgba(16,185,115,0.15); border: 1px solid rgba(16,185,115,0.5); color: #6ee7b7; border-radius: 6px; font-size: 0.72rem; font-weight: 700; cursor: pointer;">
                                ✓ Son préstamos distintos — conservar ambos
                            </button>
                        </div>
                    `).join('')}
                    <div style="margin-top: 8px; color: #94a3b8; font-size: 0.72rem;">Si abonaron cuotas sobre uno de los dos, conservá ese — el monto abonado se muestra en verde.</div>
                </div>
            ` : ''}

            <!-- Action buttons: New loan (Consolidar se quitó: la cuenta de préstamos lo reemplaza) -->
            ${showAddForm ? NewLoanForm(emp) : ''}

            ${!showAddForm ? `
                <div style="display: flex; gap: 10px; margin-bottom: 16px; flex-wrap: wrap;">
                    <button type="button" data-app-fn="toggleAddLoanForm"
                            style="flex: 1; min-width: 220px; padding: 14px; background: linear-gradient(135deg, #f59e0b, #fbbf24); color: #000; border: none; border-radius: 10px; font-weight: 800; font-size: 0.95rem; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 10px;">
                        ${icons.get('add')} Nuevo préstamo / adelanto
                    </button>
                </div>
            ` : ''}

            <!-- Active loans -->
            ${active.length > 0 ? `
                <div style="font-size: 0.8rem; font-weight: 700; color: #f59e0b; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px;">Activos (${active.length})</div>
                ${active.map(loan => LoanCard(loan, emp)).join('')}
            ` : ''}

            <!-- Paid loans -->
            ${paid.length > 0 ? `
                <details style="margin-top: 20px;">
                    <summary style="cursor: pointer; font-size: 0.8rem; font-weight: 700; color: rgb(16, 185, 115); text-transform: uppercase; letter-spacing: 0.05em; padding: 8px 0;">
                        Saldados (${paid.length}) ▾
                    </summary>
                    ${paid.map(loan => LoanCard(loan, emp)).join('')}
                </details>
            ` : ''}

            <!-- Written-off loans -->
            ${writtenOff.length > 0 ? `
                <details style="margin-top: 12px;">
                    <summary style="cursor: pointer; font-size: 0.8rem; font-weight: 700; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; padding: 8px 0;">
                        Anulados (${writtenOff.length}) ▾
                    </summary>
                    ${writtenOff.map(loan => LoanCard(loan, emp)).join('')}
                </details>
            ` : ''}

            ${allLoans.length === 0 ? `
                <div style="text-align: center; padding: 40px 20px; color: #64748b; background: #1e293b; border-radius: 12px; border: 1px dashed #334155;">
                    Este empleado no tiene préstamos registrados. Usa el botón arriba para crear el primero.
                </div>
            ` : ''}
        </div>
    `;
}

// ─── ONE LOAN CARD ───────────────────────────────────────────────────────────

function DisclosureControl() {
    return `
        <span class="loan-card__disclosure-control" aria-hidden="true">
            <span class="loan-card__disclosure-icon loan-card__disclosure-icon--closed">${icons.get('add', { size: 15 })}</span>
            <span class="loan-card__disclosure-icon loan-card__disclosure-icon--open">${icons.get('subtract', { size: 15 })}</span>
        </span>
    `;
}

function LoanCard(loan, emp = null) {
    const terms = getActiveLoanTerms(loan);
    const balance = getBalance(loan);
    const totalDue = getTotalDue(loan);
    const paid = getPaidAmount(loan);
    const isActive = loan.status === LOAN_STATUS.ACTIVE;
    const isPaid = loan.status === LOAN_STATUS.PAID;
    const isWrittenOff = loan.status === LOAN_STATUS.WRITTEN_OFF;
    const ledger = state.loansLedger || {};
    const showPay = ledger.showPaymentFormForLoan === loan.id;
    const showRefin = ledger.showRefinanceFormForLoan === loan.id;
    const visiblePayments = (loan.payments || []).filter(p => !p.voided);
    const refinancings = (loan.refinancings || []).filter(r => !r.voided);
    const refinCount = getRefinanceCount(loan);
    const totalInterest = getTotalInterestAccrued(loan);
    const currentInterest = getInterestAmount(loan);
    const refinInterest = getRefinanceInterest(loan);
    const hasRefinancing = refinCount > 0 && refinInterest > 0;
    const isInstallmentLoan = terms.installmentMode === INSTALLMENT_MODE.INSTALLMENTS;
    const installmentCount = terms.installments.length;
    const repaymentOptions = getPayrollDeductionOptions(loan);
    const nextCharge = repaymentOptions[0] || null;
    const repaymentLabel = isInstallmentLoan ? `En cuotas · ${installmentCount}` : 'Pago único';
    const repaymentBadge = `<span class="loan-card__repayment-badge loan-card__repayment-badge--${isInstallmentLoan ? 'installments' : 'lump'}">${repaymentLabel}</span>`;
    const accumulatedInterestBadge = `<span class="loan-card__repayment-badge ${hasRefinancing ? 'loan-card__repayment-badge--refinanced' : 'loan-card__repayment-badge--accumulated'}" title="Interés total acumulado: ${formatCurrency(totalInterest)}${hasRefinancing ? ` (incluye ${formatCurrency(refinInterest)} por refinanciamiento)` : ''}">Int. acumulado: ${formatCurrency(totalInterest)}</span>`;
    const nextChargeLabel = nextCharge
        ? nextCharge.kind === 'installment'
            ? `Próxima: cuota ${nextCharge.installmentSeq} · ${formatCurrency(nextCharge.amount)} · ${formatDateShort(nextCharge.dueDate)}`
            : nextCharge.kind === 'balance-adjustment'
                ? `Próximo cargo: saldo adicional · ${formatCurrency(nextCharge.amount)}`
                : `Próximo cargo: saldo completo · ${formatCurrency(nextCharge.amount)}`
        : '';
    const activityEntries = [
        ...visiblePayments.map(item => ({ type: 'payment', date: item.date, item })),
        ...refinancings.map(item => ({ type: 'refinancing', date: item.date, item }))
    ].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const activityMeta = [
        visiblePayments.length > 0 ? `${formatCurrency(paid)} pagado` : '',
        refinCount > 0 ? `${refinCount} refinanciamiento${refinCount === 1 ? '' : 's'}` : ''
    ].filter(Boolean).join(' · ');

    // Fase 2 U4: badge "pendiente de subir" — el préstamo tiene cambios con
    // updatedAt POSTERIOR a la última subida de entidades confirmada
    // (EntitiesSyncStamp). Solo con sesión: sin cuenta conectada, "pendiente
    // de subir" no significa nada y sería ruido.
    const hasSession = typeof window !== 'undefined' && !!window.currentUser;
    const pendingUploadBadge = (hasSession && isPendingUpload(loan.updatedAt))
        ? `<span title="Los últimos cambios de este préstamo todavía no se confirmaron en la nube. Se suben solos al sincronizar." style="background: rgba(245,158,11,0.15); border: 1px solid rgba(245,158,11,0.55); color: #fcd34d; padding: 3px 10px; border-radius: 6px; font-size: 0.7rem; font-weight: 800; white-space: nowrap;">☁️ Pendiente de subir</span>`
        : '';

    const statusBadge = isActive
        ? `<span style="background: #f59e0b; color: #000; padding: 3px 10px; border-radius: 6px; font-size: 0.7rem; font-weight: 800;">ACTIVO</span>`
        : loan.status === LOAN_STATUS.PAID
            ? `<span style="background: rgb(16, 185, 115); color: #000; padding: 3px 10px; border-radius: 6px; font-size: 0.7rem; font-weight: 800;">SALDADO</span>`
            : `<span style="background: #64748b; color: #fff; padding: 3px 10px; border-radius: 6px; font-size: 0.7rem; font-weight: 800;">ANULADO</span>`;

    return `
        <div class="loan-card" style="background: #1e293b; border-radius: 12px; padding: 16px 18px; border: 1px solid #334155; margin-bottom: 12px; ${isWrittenOff ? 'opacity: 0.6;' : ''}">
            <!-- Top line: concept + status -->
            <div class="loan-card__desktop-header" style="display: flex; justify-content: space-between; align-items: start; gap: 12px; margin-bottom: 12px; flex-wrap: wrap;">
                <div style="flex: 1; min-width: 200px;">
                    <div style="font-size: 0.95rem; font-weight: 700; color: #f1f5f9; margin-bottom: 4px;">${escapeHTML(loan.concept || 'Préstamo')}</div>
                    <div class="loan-card__repayment-line">
                        <span>${formatDateShort(terms.startDate)}</span>
                        ${repaymentBadge}
                        ${accumulatedInterestBadge}
                    </div>
                    ${isActive && nextChargeLabel ? `<div class="loan-card__next-charge">${nextChargeLabel}</div>` : ''}
                    ${loan.updatedAt ? `
                        <div style="font-size: 0.68rem; color: #64748b; margin-top: 2px;">
                            ⏱️ Último cambio: ${formatTimeSince(loan.updatedAt)}
                        </div>
                    ` : ''}
                </div>
                <div style="display: flex; flex-direction: column; gap: 6px; align-items: flex-end;">
                    ${statusBadge}
                    ${pendingUploadBadge}
                </div>
            </div>

            <!-- Desktop numbers row -->
            <div class="loan-card__metrics loan-card__metrics--desktop">
                <div title="Capital prestado:&#10;Dinero entregado originalmente al empleado.&#10;&#10;(No incluye intereses ni resta los abonos).">
                    <div class="loan-card__metric-label">Capital</div>
                    <div class="loan-card__metric-value">${formatCurrency(terms.principal)}</div>
                </div>
                <div title="Tasa de interés:&#10;Porcentaje (%) acordado por el préstamo.&#10;&#10;* Si dice (incl.), el interés ya estaba sumado en el capital inicial.">
                    <div class="loan-card__metric-label">Interés</div>
                    <div class="loan-card__metric-value">${terms.interestRate}%${terms.interestIncluded ? ' (incl.)' : ''}</div>
                </div>
                <div title="Interés actual del préstamo:&#10;Monto de interés calculado originalmente sobre el capital prestado.">
                    <div class="loan-card__metric-label">Int. actual</div>
                    <div class="loan-card__metric-value">${formatCurrency(currentInterest)}</div>
                </div>
                <div title="Total a devolver:&#10;Deuda total acordada antes de empezar a pagar.&#10;&#10;Fórmula:&#10;Total = Capital prestado + Interés acumulado.&#10;(No descuenta los pagos que ya se hicieron).">
                    <div class="loan-card__metric-label">Total</div>
                    <div class="loan-card__metric-value">${formatCurrency(totalDue)}</div>
                </div>
                <div title="Total pagado:&#10;Dinero que el empleado ya entregó en abonos o descuentos de nómina.">
                    <div class="loan-card__metric-label">Pagado</div>
                    <div class="loan-card__metric-value loan-card__metric-value--paid">${formatCurrency(paid)}</div>
                </div>
                <div title="Saldo pendiente:&#10;Dinero que el empleado todavía debe en este préstamo.&#10;&#10;Fórmula:&#10;Saldo pendiente = Total a devolver − Total pagado.&#10;(Al llegar a $0.00 el préstamo queda saldado).">
                    <div class="loan-card__metric-label">Saldo pendiente</div>
                    <div class="loan-card__metric-value ${balance > 0 ? 'loan-card__metric-value--pending' : 'loan-card__metric-value--paid'}">${formatCurrency(balance)}</div>
                </div>
            </div>

            <!-- Mobile compact summary + financial disclosure -->
            <details class="loan-card__breakdown">
                <summary class="loan-card__mobile-summary">
                    <span class="loan-card__mobile-identity">
                        <strong>
                            ${escapeHTML(loan.concept || 'Préstamo')}
                            ${Number.isFinite(Number(loan.seq)) ? `<b>#${Number(loan.seq)}</b>` : ''}
                        </strong>
                        <span>
                            ${formatDateShort(terms.startDate)}
                        </span>
                        ${repaymentBadge}
                        ${accumulatedInterestBadge}
                        ${isActive && nextChargeLabel ? `<small class="loan-card__next-charge">${nextChargeLabel}</small>` : ''}
                        ${loan.updatedAt ? `<small>⏱️ Último cambio: ${formatTimeSince(loan.updatedAt)}</small>` : ''}
                    </span>
                    <span class="loan-card__pending" title="Saldo pendiente actual: ${formatCurrency(balance)} de ${formatCurrency(totalDue)}">
                        <span>Saldo pendiente</span>
                        <strong class="${balance > 0 ? '' : 'loan-card__pending--paid'}">${formatCurrency(balance)}</strong>
                    </span>
                    <span class="loan-card__mobile-state">
                        ${statusBadge}
                        ${DisclosureControl()}
                    </span>
                </summary>
                <div class="loan-card__breakdown-body">
                    <div class="loan-card__breakdown-title">Desglose financiero</div>
                    <div class="loan-card__metrics loan-card__metrics--breakdown">
                        <div title="Capital prestado:&#10;Dinero entregado originalmente al empleado.">
                            <div class="loan-card__metric-label">Capital</div>
                            <div class="loan-card__metric-value">${formatCurrency(terms.principal)}</div>
                        </div>
                        <div title="Tasa de interés:&#10;Porcentaje (%) pactado en el préstamo.">
                            <div class="loan-card__metric-label">Interés</div>
                            <div class="loan-card__metric-value">${terms.interestRate}%${terms.interestIncluded ? ' (incl.)' : ''}</div>
                        </div>
                        <div title="Interés actual del préstamo.">
                            <div class="loan-card__metric-label">Int. actual</div>
                            <div class="loan-card__metric-value">${formatCurrency(currentInterest)}</div>
                        </div>
                        <div title="Total a devolver:&#10;Capital prestado + Intereses totales acordados.">
                            <div class="loan-card__metric-label">Total</div>
                            <div class="loan-card__metric-value">${formatCurrency(totalDue)}</div>
                        </div>
                        <div title="Total pagado:&#10;Abonos y descuentos recibidos en este préstamo.">
                            <div class="loan-card__metric-label">Pagado</div>
                            <div class="loan-card__metric-value loan-card__metric-value--paid">${formatCurrency(paid)}</div>
                        </div>
                    </div>
                </div>
            </details>

            <!-- Unified activity history -->
            ${activityEntries.length > 0 ? `
                <details class="loan-card__history loan-card__history--activity">
                    <summary>
                        <span class="loan-card__history-copy">
                            <span class="loan-card__history-title">Actividad · ${activityEntries.length} movimiento${activityEntries.length === 1 ? '' : 's'}</span>
                            <span class="loan-card__history-meta">${activityMeta}</span>
                        </span>
                        ${DisclosureControl()}
                    </summary>
                    <div class="loan-card__history-body">
                        ${activityEntries.map(({ type, item }) => type === 'payment' ? `
                            <div class="loan-card__activity-row loan-card__activity-row--payment">
                                <span class="loan-card__activity-marker" aria-hidden="true"></span>
                                <div class="loan-card__activity-copy">
                                    <div>
                                        <strong>+${formatCurrency(item.amount)}</strong>
                                        <span>${formatDateShort(item.date)}</span>
                                    </div>
                                    ${item.note ? `<small>${escapeHTML(item.note)}</small>` : ''}
                                </div>
                                ${(isActive || isPaid) ? `<button type="button" class="loan-card__activity-void"
                                                      data-app-fn="voidPaymentHandler" data-arg="${loan.id}" data-arg2="${item.id}"
                                                      title="${isPaid ? 'Anular este abono (reabre el préstamo)' : 'Anular este abono'}">✕</button>` : ''}
                            </div>
                        ` : `
                            <div class="loan-card__activity-row loan-card__activity-row--refinancing">
                                <span class="loan-card__activity-marker" aria-hidden="true"></span>
                                <div class="loan-card__activity-copy">
                                    <div>
                                        <strong>+${formatCurrency(item.interestAmount)}</strong>
                                        <span>${formatDateShort(item.date)}</span>
                                    </div>
                                    <small>${item.basis === 'pending' ? 'Interés pendiente, sin interés nuevo' : `${item.interestRate}% sobre ${item.basis === 'balance' ? 'saldo' : item.basis === 'capital' ? 'capital restante' : 'capital original'}`} (${formatCurrency(item.baseAmount)})${item.note ? ` · ${escapeHTML(item.note)}` : ''}</small>
                                </div>
                                ${isActive ? `<button type="button" class="loan-card__activity-void"
                                                      data-app-fn="voidRefinanceHandler" data-arg="${loan.id}" data-arg2="${item.id}"
                                                      title="Anular este refinanciamiento">✕</button>` : ''}
                            </div>
                        `).join('')}
                    </div>
                </details>
            ` : ''}

            <!-- Payment form -->
            ${isActive && showPay ? PaymentForm(loan, balance) : ''}

            <!-- Refinance form -->
            ${isActive && showRefin ? RefinanceForm(loan, balance, emp) : ''}

            <!-- Actions -->
            ${isActive && !showPay && !showRefin ? `
                <div class="loan-card__actions">
                    <button type="button"
                            class="loan-card__action loan-card__action--payment"
                            data-app-fn="togglePaymentForm"
                            data-arg="${loan.id}">
                        Realizar pago
                    </button>
                    <div class="loan-card__desktop-actions">
                        <button type="button"
                                class="loan-card__action loan-card__action--desktop-refinance"
                                data-app-fn="toggleRefinanceForm"
                                data-arg="${loan.id}">
                            Refinanciar
                        </button>
                        <button type="button"
                                class="loan-card__action loan-card__action--desktop-settle"
                                data-app-fn="settleLoanByFullPayment"
                                data-arg="${loan.id}">
                            Saldar
                        </button>
                        <button type="button"
                                class="loan-card__action loan-card__action--desktop-danger"
                                data-app-fn="writeOffLoanWithConfirm"
                                data-arg="${loan.id}"
                                aria-label="Anular préstamo"
                                title="Anular préstamo">
                            ${icons.get('delete', { size: 14 })}
                        </button>
                    </div>
                    <details class="loan-card__more-actions">
                        <summary class="loan-card__action loan-card__action--more">Más acciones</summary>
                        <div class="loan-card__more-menu">
                            <button type="button"
                                    class="loan-card__more-item loan-card__more-item--refinance"
                                    data-app-fn="toggleRefinanceForm"
                                    data-arg="${loan.id}">
                                <svg class="loan-card__more-icon" viewBox="0 0 24 24" aria-hidden="true">
                                    <path d="M20 7h-5V2"></path>
                                    <path d="M20 7a8 8 0 0 0-13.7-2.3L4 7"></path>
                                    <path d="M4 17h5v5"></path>
                                    <path d="M4 17a8 8 0 0 0 13.7 2.3L20 17"></path>
                                </svg>
                                Refinanciar
                            </button>
                            <button type="button"
                                    class="loan-card__more-item loan-card__more-item--settle"
                                    data-app-fn="settleLoanByFullPayment"
                                    data-arg="${loan.id}">
                                <svg class="loan-card__more-icon" viewBox="0 0 24 24" aria-hidden="true">
                                    <circle cx="12" cy="12" r="9"></circle>
                                    <path d="M15.2 8.5c-.7-.6-1.7-.9-2.8-.9-1.5 0-2.6.7-2.6 1.8 0 2.8 5.1 1.4 5.1 4.3 0 1.1-1.1 1.9-2.8 1.9-1.2 0-2.4-.4-3.2-1.1"></path>
                                    <path d="M12 5.8v12.4"></path>
                                </svg>
                                Saldar <span>(pago total)</span>
                            </button>
                            <button type="button"
                                    class="loan-card__more-item loan-card__more-item--danger"
                                    data-app-fn="writeOffLoanWithConfirm"
                                    data-arg="${loan.id}">
                                ${icons.get('delete', { size: 14 })} Anular préstamo
                            </button>
                        </div>
                    </details>
                </div>
            ` : isWrittenOff ? `
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <button type="button" data-app-fn="reopenLoanHandler" data-arg="${loan.id}"
                            style="padding: 8px 14px; background: transparent; color: #06b6d4; border: 1px solid #06b6d4; border-radius: 8px; font-weight: 700; font-size: 0.8rem; cursor: pointer;">
                        Reactivar
                    </button>
                    <button type="button" data-app-fn="deleteLoanWithConfirm" data-arg="${loan.id}"
                            style="padding: 8px 14px; background: transparent; color: #ef4444; border: 1px solid #ef4444; border-radius: 8px; font-weight: 700; font-size: 0.8rem; cursor: pointer;"
                            title="Eliminar este préstamo de forma permanente">
                        ${icons.get('delete', { size: 14 })} Eliminar
                    </button>
                </div>
            ` : ''}
        </div>
    `;
}

// ─── PAYMENT (abono) FORM ────────────────────────────────────────────────────

function PaymentForm(loan, balance) {
    const draft = (state.loansLedger || {}).paymentDraft || { amount: 0, date: '', note: '' };
    const isInstallmentLoan = getActiveLoanTerms(loan).installmentMode === INSTALLMENT_MODE.INSTALLMENTS;
    const resolvedDraft = resolveLoanPaymentDraft(loan, draft);
    const charges = isInstallmentLoan ? getPayrollDeductionOptions(loan) : [];
    const nextPendingCuota = isInstallmentLoan && resolvedDraft.installmentCount < charges.length
        ? charges[resolvedDraft.installmentCount]
        : null;

    const installmentDetail = resolvedDraft.installmentCount > 0
        ? `${resolvedDraft.installmentCount} cuota${resolvedDraft.installmentCount === 1 ? '' : 's'} completa${resolvedDraft.installmentCount === 1 ? '' : 's'}${resolvedDraft.partialAmount > 0 ? ` + abono parcial (${formatCurrency(resolvedDraft.partialAmount)})` : ''}`
        : resolvedDraft.partialAmount > 0
            ? `Abono parcial (${formatCurrency(resolvedDraft.partialAmount)})`
            : 'Sin cuotas seleccionadas';

    const saveActionLabel = resolvedDraft.amount >= balance
        ? `Pagar completo (${formatCurrency(resolvedDraft.amount)})`
        : resolvedDraft.amount > 0
            ? `Pagar ${formatCurrency(resolvedDraft.amount)}`
            : 'Guardar pago';

    return (renderLoanPaymentFields({
        isInstallmentLoan, charges, balance, resolvedDraft, nextPendingCuota, installmentDetail
    }) +
        renderLoanPaymentActions(loan, resolvedDraft, saveActionLabel, isInstallmentLoan));
}

function renderLoanPaymentFields({
    isInstallmentLoan, charges, balance, resolvedDraft, nextPendingCuota, installmentDetail
}) {
    return `
        <div class="loan-operation-form loan-operation-form--payment">
            <div class="loan-operation-form__title">Realizar pago</div>

            ${isInstallmentLoan ? (renderLoanPaymentInstallmentPicker(charges, balance, resolvedDraft) +
                renderLoanPaymentInstallmentChecklist(charges, resolvedDraft) +
                renderLoanPaymentPartialAmount(nextPendingCuota, resolvedDraft, installmentDetail)) : ''}

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 10px;">
                <div>
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Monto a pagar</label>
                    <input type="number" inputmode="decimal" autocomplete="off"
                           value="${resolvedDraft.amount || ''}" max="${balance}" min="0" step="0.01"
                           data-ui-input="setPaymentDraftField" data-ui-arg="amount"
                           placeholder="0.00"
                           class="loan-payment-plan__amount"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
                <div>
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Fecha</label>
                    <input type="date" value="${resolvedDraft.date}"
                           data-ui-change="setPaymentDraftField" data-ui-arg="date"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
                <div>
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Concepto</label>
                    <input type="text" value="${escapeAttr(resolvedDraft.note || '')}"
                           data-ui-input="setPaymentDraftField" data-ui-arg="note"
                           placeholder="opcional"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
            </div>

            <div style="margin: -2px 0 10px; color: #7f8b98; font-size: 0.68rem;">
                ${resolvedDraft.amount >= balance
                    ? 'El préstamo quedará saldado al registrar este pago.'
                    : isInstallmentLoan
                        ? 'Los pagos se aplican a las cuotas en orden cronológico de vencimiento.'
                        : 'Si ingresas el saldo pendiente completo, el préstamo se saldará automáticamente.'}
            </div>

`;
}

function renderLoanPaymentActions(loan, resolvedDraft, saveActionLabel, isInstallmentLoan) {
    return `            <div class="loan-payment-form__actions">
                <button type="button"
                        class="loan-payment-form__action loan-payment-form__action--save"
                        data-app-fn="submitPayment"
                        data-arg="${loan.id}"
                        ${resolvedDraft.amount <= 0 ? 'disabled' : ''}>
                    ${saveActionLabel}
                </button>
                ${isInstallmentLoan ? '' : `
                    <button type="button"
                            class="loan-payment-form__action loan-payment-form__action--total"
                            data-app-fn="settleLoanByFullPayment"
                            data-arg="${loan.id}">
                        Pago total
                    </button>
                `}
                <button type="button"
                        class="loan-payment-form__action loan-payment-form__action--cancel"
                        data-app-fn="togglePaymentForm"
                        data-arg="${loan.id}">
                    Cancelar
                </button>
            </div>
        </div>
    `;
}

function renderLoanPaymentInstallmentPicker(charges, balance, resolvedDraft) {
    return `
                <div style="margin-bottom: 14px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                        <span style="font-size: 0.72rem; color: #34d399; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em;">
                            Cuotas pendientes (${charges.length})
                        </span>
                        <div style="display: flex; gap: 8px;">
                            <button type="button"
                                    data-app-fn="setPaymentDraftField" data-arg="installmentCount" data-arg2="${charges.length}"
                                    style="background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 6px; padding: 3px 8px; font-size: 0.72rem; font-weight: 700; cursor: pointer; transition: all 150ms ease;">
                                Pagar todo (${formatCurrency(balance)})
                            </button>
                            ${resolvedDraft.installmentCount > 0 || resolvedDraft.partialAmount > 0 ? `
                                <button type="button"
                                        data-app-fn="setPaymentDraftField" data-arg="installmentCount" data-arg2="0"
                                        style="background: transparent; color: #94a3b8; border: 1px solid #334155; border-radius: 6px; padding: 3px 8px; font-size: 0.72rem; cursor: pointer;">
                                    Limpiar
                                </button>
                            ` : ''}
                        </div>
                    </div>

`;
}

function renderLoanPaymentInstallmentChecklist(charges, resolvedDraft) {
    return `                    <!-- Checklist de cuotas -->
                    <div class="loan-installments-checklist" style="display: flex; flex-direction: column; gap: 6px; max-height: 220px; overflow-y: auto; padding-right: 2px;">
                        ${charges.map((charge, idx) => {
                            const isChecked = idx < resolvedDraft.installmentCount;
                            const seq = charge.installmentSeq || (idx + 1);
                            return `
                                <div role="button" tabindex="0"
                                     data-app-fn="setPaymentDraftField" data-arg="toggleInstallment" data-arg2="${idx + 1}"
                                     style="display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: ${isChecked ? 'rgba(16, 185, 129, 0.12)' : '#0f172a'}; border: 1px solid ${isChecked ? 'rgba(16, 185, 129, 0.45)' : '#334155'}; border-radius: 8px; cursor: pointer; transition: all 150ms ease;">
                                    <div style="display: flex; align-items: center; gap: 10px;">
                                        <div style="width: 20px; height: 20px; border-radius: 5px; border: 2px solid ${isChecked ? '#10b981' : '#64748b'}; background: ${isChecked ? '#10b981' : 'transparent'}; display: flex; align-items: center; justify-content: center; color: #ffffff; flex-shrink: 0;">
                                            ${isChecked ? `
                                                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#ffffff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
                                                    <polyline points="20 6 9 17 4 12"></polyline>
                                                </svg>
                                            ` : ''}
                                        </div>
                                        <div>
                                            <div style="color: ${isChecked ? '#ffffff' : '#e2e8f0'}; font-weight: 700; font-size: 0.84rem;">
                                                Cuota ${seq}
                                            </div>
                                            <div style="color: #94a3b8; font-size: 0.72rem;">
                                                Vence: ${formatDateShort(charge.dueDate)}
                                            </div>
                                        </div>
                                    </div>
                                    <div style="text-align: right;">
                                        <div style="color: ${isChecked ? '#34d399' : '#f1f5f9'}; font-weight: 800; font-size: 0.88rem;">
                                            ${formatCurrency(charge.amount)}
                                        </div>
                                        <div style="font-size: 0.68rem; color: ${isChecked ? '#10b981' : '#64748b'}; font-weight: 600;">
                                            ${isChecked ? 'Seleccionada' : 'Pendiente'}
                                        </div>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>

`;
}

function renderLoanPaymentPartialAmount(nextPendingCuota, resolvedDraft, installmentDetail) {
    return `                    <!-- Abono parcial / Monto diferente a la siguiente cuota -->
                    ${nextPendingCuota ? `
                        <div style="margin-top: 10px; padding: 10px 12px; background: #0f172a; border: 1px dashed #334155; border-radius: 8px;">
                            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                                <label style="font-size: 0.72rem; color: #cbd5e1; font-weight: 700;">
                                    Abono parcial a la Cuota ${nextPendingCuota.installmentSeq || (resolvedDraft.installmentCount + 1)}
                                    <small style="color: #94a3b8; font-weight: normal;">(máx. ${formatCurrency(nextPendingCuota.amount - 0.01)})</small>
                                </label>
                                ${resolvedDraft.partialAmount > 0 ? `
                                    <span style="font-size: 0.75rem; color: #34d399; font-weight: 800;">+${formatCurrency(resolvedDraft.partialAmount)}</span>
                                ` : ''}
                            </div>
                            <input type="number" inputmode="decimal" autocomplete="off"
                                   value="${resolvedDraft.partialAmount || ''}"
                                   min="0" max="${nextPendingCuota.amount - 0.01}" step="0.01"
                                   placeholder="0.00 (menor a una cuota)"
                                   data-ui-input="setPaymentDraftField" data-ui-arg="partialAmount"
                                   style="width: 100%; padding: 8px 10px; background: #1e293b; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.88rem;">
                            <div style="margin-top: 4px; font-size: 0.68rem; color: #64748b;">
                                Si el monto cubre la cuota completa (${formatCurrency(nextPendingCuota.amount)}), se seleccionará automáticamente la cuota.
                            </div>
                        </div>
                    ` : ''}

                    <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 10px; padding: 8px 12px; background: rgba(16, 185, 129, 0.08); border: 1px solid rgba(16, 185, 129, 0.25); border-radius: 8px; font-size: 0.8rem;">
                        <span style="color: #94a3b8;">${installmentDetail}</span>
                        <span style="color: #cbd5e1;">Monto total: <strong style="color: #34d399; font-size: 0.95rem;">${formatCurrency(resolvedDraft.amount)}</strong></span>
                    </div>
                </div>
            `;
}

// ─── REPAYMENT CAPACITY METER (Fase 3: Alerta de Capacidad en Nómina) ─────────

function LoanCapacityMeter(capacity) {
    if (!capacity) return '';
    const {
        periodSalary,
        installmentAmount,
        existingDeductions = 0,
        totalDeduction = installmentAmount,
        periodLabel,
        percentage,
        instPercentage,
        existingPercentage,
        status,
        color,
        badgeText,
        warningText,
        isAvailable
    } = capacity;

    const style = (state.settings && state.settings.loansCapacityStyle) || 'gauge';
    const hasPrior = existingDeductions > 0;
    const netSalaryAvailable = isAvailable ? Math.max(0, periodSalary - totalDeduction) : 0;
    const netPercentage = (isAvailable && periodSalary > 0)
        ? Math.max(0, Math.round(((periodSalary - totalDeduction) / periodSalary) * 1000) / 10)
        : 0;

    const headerActions = `
        <div class="loan-capacity-meter__header-actions">
            <span class="loan-capacity-meter__badge" style="border-color: ${color}; color: ${color};">
                ${escapeHTML(badgeText)}
            </span>
        </div>
    `;

    // ─── OPTION B: GAUGE ANALÍTICO ──────────────────────────────────────────
    if (style === 'gauge') {
        const clampedPct = Math.min(Math.max(percentage || 0, 0), 100);
        // Semi-circle arc: radius 40, circumference for 180 deg is ~125.66
        const strokeDasharray = 125.66;
        const strokeDashoffset = strokeDasharray * (1 - (clampedPct / 100));

        const statusLabel = status === 'danger'
            ? 'Riesgo Crítico'
            : (status === 'moderate' ? 'Moderado' : 'Seguro');

        return `
            <div class="loan-capacity-meter loan-capacity-meter--${status} loan-capacity-meter--gauge">
                <div class="loan-capacity-meter__header">
                    <div class="loan-capacity-meter__title">
                        <span class="loan-capacity-meter__icon" style="color: ${color};">
                            ${status === 'danger' ? icons.get('alert', { size: 14 }) : (status === 'moderate' ? icons.get('info', { size: 14 }) : icons.get('check', { size: 14 }))}
                        </span>
                        <span>Capacidad de retención en nómina</span>
                    </div>
                    ${headerActions}
                </div>

                <div class="loan-capacity-gauge-layout">
                    <div class="loan-capacity-gauge-box">
                        <div class="loan-capacity-gauge-container">
                            <svg class="loan-capacity-gauge-svg" viewBox="0 0 100 55">
                                <defs>
                                    <linearGradient id="gauge-grad-${status}" x1="0%" y1="0%" x2="100%" y2="0%">
                                        <stop offset="0%" stop-color="#10b981" />
                                        <stop offset="40%" stop-color="#f59e0b" />
                                        <stop offset="100%" stop-color="#ef4444" />
                                    </linearGradient>
                                </defs>
                                <path d="M 10 50 A 40 40 0 0 1 90 50"
                                      fill="none"
                                      stroke="#24334e"
                                      stroke-width="9"
                                      stroke-linecap="round" />
                                <path d="M 10 50 A 40 40 0 0 1 90 50"
                                      fill="none"
                                      stroke="url(#gauge-grad-${status})"
                                      stroke-width="9"
                                      stroke-linecap="round"
                                      stroke-dasharray="${strokeDasharray}"
                                      stroke-dashoffset="${strokeDashoffset}"
                                      style="transition: stroke-dashoffset 0.4s ease;" />
                            </svg>
                            <div class="loan-capacity-gauge-center">
                                <div class="loan-capacity-gauge-val" style="color: ${color};">
                                    ${isAvailable ? `${percentage}%` : '--'}
                                </div>
                                <div class="loan-capacity-gauge-lbl">${statusLabel}</div>
                            </div>
                        </div>
                    </div>

                    <div class="loan-capacity-balance-table">
                        <div class="loan-capacity-balance-row">
                            <span class="loan-capacity-balance-lbl">Sueldo est. (${escapeHTML(periodLabel)}):</span>
                            <strong class="loan-capacity-balance-val" style="color: #f1f5f9;">${isAvailable ? formatCurrency(periodSalary) : 'No configurado'}</strong>
                        </div>
                        ${hasPrior ? `
                            <div class="loan-capacity-balance-row">
                                <span class="loan-capacity-balance-lbl">Retenciones previas en cola:</span>
                                <strong class="loan-capacity-balance-val" style="color: #94a3b8;">-${formatCurrency(existingDeductions)} <span class="loan-capacity-balance-pct">(${existingPercentage}%)</span></strong>
                            </div>
                        ` : ''}
                        <div class="loan-capacity-balance-row">
                            <span class="loan-capacity-balance-lbl">Nueva cuota propuesta:</span>
                            <strong class="loan-capacity-balance-val" style="color: ${color};">-${formatCurrency(installmentAmount)}${instPercentage != null ? ` <span class="loan-capacity-balance-pct">(${instPercentage}%)</span>` : ''}</strong>
                        </div>
                        ${hasPrior ? `
                            <div class="loan-capacity-balance-row" style="color: #cbd5e1;">
                                <span class="loan-capacity-balance-lbl" style="font-weight: 600;">Retención total proyectada:</span>
                                <strong class="loan-capacity-balance-val" style="color: ${color};">${formatCurrency(totalDeduction)} <span class="loan-capacity-balance-pct">(${percentage}%)</span></strong>
                            </div>
                        ` : ''}
                        <div class="loan-capacity-balance-row" style="padding-top: 6px; margin-top: 2px; border-top: 1px solid rgba(255,255,255,0.12);">
                            <span class="loan-capacity-balance-lbl" style="font-weight: 700; color: #f8fafc;">Salario neto disponible:</span>
                            <strong class="loan-capacity-balance-val" style="color: ${status === 'danger' ? '#f87171' : (status === 'moderate' ? '#fbbf24' : '#34d399')}; font-size: 0.92rem;">
                                ${isAvailable ? `${formatCurrency(netSalaryAvailable)} <span class="loan-capacity-balance-pct">(${netPercentage}%)</span>` : '--'}
                            </strong>
                        </div>
                    </div>
                </div>

                <div class="loan-capacity-meter__warning" style="color: ${status === 'danger' ? '#fca5a5' : (status === 'moderate' ? '#fde68a' : '#94a3b8')};">
                    ${escapeHTML(warningText)}
                </div>
            </div>
        `;
    }

    // ─── OPTION C: BARRA MULTICAPA CON SUGERENCIA ───────────────────────────
    const safeTargetPerPeriod = isAvailable ? Math.max(0, periodSalary * 0.30 - existingDeductions) : 0;
    let suggestedCount = 0;
    let suggestedInstallment = 0;
    let suggestedTotalPct = 0;

    if (isAvailable && safeTargetPerPeriod > 50 && (status === 'danger' || status === 'moderate')) {
        suggestedCount = Math.min(24, Math.max(2, Math.ceil(installmentAmount / safeTargetPerPeriod)));
        suggestedInstallment = installmentAmount / suggestedCount;
        suggestedTotalPct = Math.round(((existingDeductions + suggestedInstallment) / periodSalary) * 1000) / 10;
    }

    const priorWidth = hasPrior ? Math.min(existingPercentage, 100) : 0;
    const newWidth = Math.min(instPercentage || 0, Math.max(0, 100 - priorWidth));
    const freeWidth = Math.max(0, 100 - (priorWidth + newWidth));

    return `
        <div class="loan-capacity-meter loan-capacity-meter--${status} loan-capacity-meter--stacked">
            <div class="loan-capacity-meter__header">
                <div class="loan-capacity-meter__title">
                    <span class="loan-capacity-meter__icon" style="color: ${color};">
                        ${status === 'danger' ? icons.get('alert', { size: 14 }) : (status === 'moderate' ? icons.get('info', { size: 14 }) : icons.get('check', { size: 14 }))}
                    </span>
                    <span>Capacidad de retención en nómina</span>
                </div>
                ${headerActions}
            </div>

            ${isAvailable ? `
                <div class="loan-capacity-stacked-bar" title="Retención total: ${percentage}% (Libre: ${netPercentage}%)">
                    ${hasPrior ? `<div class="loan-capacity-seg-prior" style="width: ${priorWidth}%;" title="Previas: ${existingPercentage}%"></div>` : ''}
                    <div class="loan-capacity-seg-new" style="width: ${newWidth}%; background: ${color};" title="Nueva cuota: ${instPercentage}%"></div>
                    <div class="loan-capacity-seg-free" style="width: ${freeWidth}%;" title="Neto libre: ${netPercentage}%"></div>
                </div>
            ` : ''}

            <div class="loan-capacity-legends">
                ${hasPrior ? `
                    <div class="loan-capacity-legend-item">
                        <span class="loan-capacity-leg-dot" style="background: #64748b;"></span>
                        <span class="loan-capacity-leg-label">Previas:</span>
                        <strong class="loan-capacity-leg-val" style="color: #cbd5e1;">${formatCurrency(existingDeductions)}</strong>
                        <span class="loan-capacity-leg-pct" style="color: #94a3b8;">(${existingPercentage}%)</span>
                    </div>
                ` : ''}
                <div class="loan-capacity-legend-item">
                    <span class="loan-capacity-leg-dot" style="background: ${color};"></span>
                    <span class="loan-capacity-leg-label">Cuota:</span>
                    <strong class="loan-capacity-leg-val" style="color: ${color};">${formatCurrency(installmentAmount)}</strong>
                    ${instPercentage != null ? `<span class="loan-capacity-leg-pct" style="color: ${color};">(${instPercentage}%)</span>` : ''}
                </div>
                <div class="loan-capacity-legend-item">
                    <span class="loan-capacity-leg-dot" style="background: #10b981;"></span>
                    <span class="loan-capacity-leg-label">Neto libre:</span>
                    <strong class="loan-capacity-leg-val" style="color: #34d399;">${isAvailable ? formatCurrency(netSalaryAvailable) : '--'}</strong>
                    ${isAvailable ? `<span class="loan-capacity-leg-pct" style="color: #34d399;">(${netPercentage}%)</span>` : ''}
                </div>
                <div class="loan-capacity-legend-item">
                    <span class="loan-capacity-leg-dot" style="background: #475569;"></span>
                    <span class="loan-capacity-leg-label">Total Nómina:</span>
                    <strong class="loan-capacity-leg-val" style="color: #f1f5f9;">${isAvailable ? formatCurrency(periodSalary) : 'No configurado'}</strong>
                </div>
            </div>

            ${suggestedCount > 1 ? `
                <div class="loan-capacity-assist-bar">
                    <span class="loan-capacity-assist-text">
                        💡 <strong>Sugerencia de viabilidad:</strong> Aumentar a <strong>${suggestedCount} cuotas</strong> reduce el descuento a <strong class="loan-capacity-assist-val">${formatCurrency(suggestedInstallment)}</strong> <span class="loan-capacity-assist-pct">(${suggestedTotalPct}% · Seguro)</span>.
                    </span>
                    <button type="button"
                            class="loan-capacity-suggest-btn"
                            data-app-fn="applySuggestedInstallmentCount"
                            data-arg="${suggestedCount}">
                        Aplicar ${suggestedCount} cuotas
                    </button>
                </div>
            ` : ''}

            <div class="loan-capacity-meter__warning" style="color: ${status === 'danger' ? '#fca5a5' : (status === 'moderate' ? '#fde68a' : '#94a3b8')};">
                ${escapeHTML(warningText)}
            </div>
        </div>
    `;
}

// ─── CONSOLIDATE (consolidación de deuda) FORM ──────────────────────────────

// ─── REFINANCE (refinanciamiento) FORM ────────────────────────────────────────

function RefinanceForm(loan, balance, emp = null) {
    const draft = (state.loansLedger || {}).refinanceDraft || {
        basis: 'balance',
        mode: 'lump',
        interestRate: 0,
        installmentCount: 2,
        installmentFrequencyWeeks: 2,
        note: ''
    };
    const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
    const basis = ['pending', 'capital', 'balance'].includes(draft.basis) ? draft.basis : 'capital';
    const isInstallments = draft.mode === 'installments' || basis === 'pending';
    const remainingCapital = refinanceBaseAmount(loan, 'capital', balance);
    const pendingInterest = r2(Math.max(0, balance - remainingCapital));
    const baseAmount = refinanceBaseAmount(loan, basis, balance);
    const rate = basis === 'pending' ? 0 : Number(draft.interestRate || 0);
    const interestToAdd = r2(baseAmount * rate / 100);
    const newBalance = r2(balance + interestToAdd);
    const count = Number(draft.installmentCount || 2);
    const approxInstallment = isInstallments && count > 0 ? r2(newBalance / count) : 0;

    const resolvedEmp = emp || (state.loansLedger?.selectedEmployeeId
        ? findScopedLoanEmployee(state.loansLedger.selectedEmployeeId)
        : getScopedLoanEmployees().find(e => (e.loans || []).some(l => l.id === loan.id)));

    const calendarWeeks = getCalendarPeriodWeeks(state);
    const frequencyWeeks = isInstallments ? Number(draft.installmentFrequencyWeeks || 2) : calendarWeeks;
    const periodSalary = getEmployeePeriodSalary(resolvedEmp, frequencyWeeks, state);
    const installmentAmount = isInstallments ? approxInstallment : newBalance;
    const existingDeductions = getEmployeeUpcomingDeductions(resolvedEmp, loan.id);
    const capacity = calculateRepaymentCapacity({
        installmentAmount,
        existingDeductions,
        periodSalary,
        frequencyWeeks,
        stateObj: state
    });

    return (renderRefinanceTerms(remainingCapital, balance, basis, pendingInterest, isInstallments) +
        renderRefinanceDetails({
            basis, draft, isInstallments, baseAmount, interestToAdd, rate, newBalance, count,
            approxInstallment, capacity, loan
        }));
}

function renderRefinanceTerms(remainingCapital, balance, basis, pendingInterest, isInstallments) {
    return `
        <div class="loan-operation-form loan-operation-form--refinance">
            <div class="loan-operation-form__title">Refinanciar préstamo</div>
            <p style="color: #94a3b8; font-size: 0.82rem; margin: 0 0 12px;">Aplica un interés adicional por refinanciamiento y define la modalidad de pago.</p>

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 14px;">
                <!-- Qué pasa con el interés: tres opciones -->
                <div style="grid-column: 1 / -1;">
                    <label style="font-size: 0.72rem; color: #cbd5e1; display: block; margin-bottom: 6px; font-weight: 700;">¿Qué hacemos con el interés?</label>
                    <div class="loan-refinance-basis" role="radiogroup" aria-label="Interés del refinanciamiento">
                        ${[
                            ['pending', 'Dejarlo pendiente', 'No genera interés. El pendiente se cobra primero en el nuevo plan de cuotas.', `Interés nuevo ${formatCurrency(0)}`],
                            ['capital', 'Interés sobre el capital', 'La tasa se cobra sobre el capital que queda.', `Base ${formatCurrency(remainingCapital)}`],
                            ['balance', 'Capital + interés pendiente', 'La tasa se cobra también sobre el interés sin pagar.', `Base ${formatCurrency(balance)}`]
                        ].map(([value, title, desc, calc]) => `
                            <button type="button" role="radio" aria-checked="${basis === value}"
                                    class="loan-refinance-basis__option ${basis === value ? 'is-selected' : ''}"
                                    data-app-fn="setRefinanceDraftField" data-arg="basis" data-arg2="${value}">
                                <strong>${title}</strong>
                                <span>${desc}</span>
                                <small>${calc}</small>
                            </button>
                        `).join('')}
                    </div>
                    <div style="font-size: 0.72rem; color: #64748b; margin-top: 6px;">Capital restante ${formatCurrency(remainingCapital)} · interés pendiente ${formatCurrency(pendingInterest)} (cada abono paga primero el interés).</div>
                </div>

                <!-- Modalidad de pago toggle -->
                <div>
                    <label style="font-size: 0.72rem; color: #cbd5e1; display: block; margin-bottom: 6px; font-weight: 700;">Modalidad de pago</label>
                    <div class="segmented-control" role="group" aria-label="Modalidad de pago" style="display: flex; background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 3px; gap: 4px;">
                        <button type="button"
                                class="segmented-item ${!isInstallments ? 'active' : ''}"
                                data-app-fn="setRefinanceDraftField" data-arg="mode" data-arg2="lump"
                                style="flex: 1; padding: 8px 10px; border-radius: 6px; border: none; font-size: 0.8rem; font-weight: 700; cursor: pointer; transition: all 180ms ease; ${!isInstallments ? 'background: #7c3aed; color: #ffffff; box-shadow: 0 2px 8px rgba(124, 58, 237, 0.4);' : 'background: transparent; color: #94a3b8;'}">
                            Pago único
                        </button>
                        <button type="button"
                                class="segmented-item ${isInstallments ? 'active' : ''}"
                                data-app-fn="setRefinanceDraftField" data-arg="mode" data-arg2="installments"
                                style="flex: 1; padding: 8px 10px; border-radius: 6px; border: none; font-size: 0.8rem; font-weight: 700; cursor: pointer; transition: all 180ms ease; ${isInstallments ? 'background: #7c3aed; color: #ffffff; box-shadow: 0 2px 8px rgba(124, 58, 237, 0.4);' : 'background: transparent; color: #94a3b8;'}">
                            En cuotas
                        </button>
                    </div>
                </div>
            </div>

`;
}

function renderRefinanceDetails({
    basis, draft, isInstallments, baseAmount, interestToAdd, rate, newBalance, count, approxInstallment,
    capacity, loan
}) {
    return `            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 12px;">
                ${basis === 'pending' ? '' : `<div>
                    <label style="font-size: 0.72rem; color: #94a3b8; display: block; margin-bottom: 4px; font-weight: 600;">Tasa de interés (%)</label>
                    <input type="number" inputmode="decimal" autocomplete="off" value="${draft.interestRate || ''}"
                           min="0" max="${VALIDATION.MAX_INTEREST_PERCENT}" step="0.1"
                           data-ui-input="setRefinanceDraftField" data-ui-arg="interestRate" placeholder="0"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>`}
                ${isInstallments ? `
                <div>
                    <label style="font-size: 0.72rem; color: #94a3b8; display: block; margin-bottom: 4px; font-weight: 600;">Frecuencia</label>
                    <select data-ui-change="setRefinanceDraftField" data-ui-arg="installmentFrequencyWeeks"
                            style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.88rem;">
                        ${[1, 2, 3, 4].map(weeks => `<option value="${weeks}" ${Number(draft.installmentFrequencyWeeks || 2) === weeks ? 'selected' : ''}>Cada ${weeks} semana${weeks === 1 ? '' : 's'}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label style="font-size: 0.72rem; color: #94a3b8; display: block; margin-bottom: 4px; font-weight: 600;">Nuevas cuotas</label>
                    <input type="number" inputmode="numeric" value="${draft.installmentCount || 2}" min="1" max="${VALIDATION.MAX_INSTALLMENTS}" step="1"
                           data-ui-input="setRefinanceDraftField" data-ui-arg="installmentCount"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>` : ''}
                <div>
                    <label style="font-size: 0.72rem; color: #94a3b8; display: block; margin-bottom: 4px; font-weight: 600;">Nota (opcional)</label>
                    <input type="text" value="${escapeAttr(draft.note || '')}"
                           data-ui-input="setRefinanceDraftField" data-ui-arg="note" placeholder="motivo"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
            </div>

            <div style="display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; padding: 10px 12px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; margin-bottom: 12px; font-size: 0.82rem;">
                <span style="color: #94a3b8;">Base: <strong style="color: #f1f5f9;">${formatCurrency(baseAmount)}</strong></span>
                <span style="color: #94a3b8;">Interés a agregar: <strong style="color: #a78bfa;">+${formatCurrency(interestToAdd)} (${rate}%)</strong></span>
                <span style="color: #94a3b8;">Nuevo saldo: <strong style="color: #f59e0b;">${formatCurrency(newBalance)}</strong></span>
                ${isInstallments && count > 0 ? `<span style="color: #94a3b8;">Cuotas est.: <strong style="color: #38bdf8;">${count} × ~${formatCurrency(approxInstallment)}</strong></span>` : ''}
            </div>

            <!-- Repayment capacity meter -->
            ${LoanCapacityMeter(capacity)}

            <div class="loan-refinance-form__actions">
                <button type="button" data-app-fn="submitRefinance" data-arg="${loan.id}"
                        class="loan-refinance-form__action loan-refinance-form__action--save">
                    ${basis === 'pending' ? 'Crear nuevo plan de cuotas' : 'Aplicar refinanciamiento'}
                </button>
                <button type="button" data-app-fn="toggleRefinanceForm" data-arg="${loan.id}"
                        class="loan-refinance-form__action loan-refinance-form__action--cancel">
                    Cancelar
                </button>
            </div>
        </div>
    `;
}

// ─── NEW LOAN FORM ───────────────────────────────────────────────────────────

// ─── EMPLOYEE PICKER OVERLAY ─────────────────────────────────────────────────
//
// Shown when the user taps "+ Agregar nuevo" on the overview. Lists every
// employee with a quick filter; tapping a row closes the picker and opens the
// ledger's loan form for that employee.

function EmployeePickerOverlay() {
    const ledger = state.loansLedger || {};
    const search = (ledger.pickerSearch || '').toLowerCase().trim();
    const projectScope = peekEntityScope();
    const all = (state.employees || []).filter(employee => entityInScope(employee, projectScope)).sort((a, b) => {
        const statusOrder = Number(a.active === false) - Number(b.active === false);
        if (statusOrder !== 0) return statusOrder;
        return String(a.number || a.name || '').localeCompare(String(b.number || b.name || ''), 'es', { numeric: true });
    });
    const filtered = search
        ? all.filter(e =>
            (e.name || '').toLowerCase().includes(search) ||
            (e.number || '').toLowerCase().includes(search))
        : all;

    return renderLoanEmployeePickerDialog(ledger, filtered, search);
}

function renderLoanEmployeePickerDialog(ledger, filtered, search) {
    return `
        <div role="dialog" aria-modal="true" aria-labelledby="loans-picker-title"
             style="position: fixed; inset: 0; background: rgba(0,0,0,0.65); z-index: 9000; display: flex; align-items: center; justify-content: center; padding: 16px;"
             data-ui-click="closeLoansEmployeePicker">
            <div style="background: #1e293b; border: 1px solid #334155; border-radius: 14px; width: 100%; max-width: 520px; max-height: 80vh; display: flex; flex-direction: column; overflow: hidden;">
                <div style="padding: 16px 18px; border-bottom: 1px solid #334155; display: flex; justify-content: space-between; align-items: center; gap: 12px;">
                    <div>
                        <div id="loans-picker-title" style="color: #f1f5f9; font-weight: 800; font-size: 1rem;">Selecciona un empleado</div>
                        <div style="color: #94a3b8; font-size: 0.78rem; margin-top: 2px;">Elige a quién registrarás el préstamo</div>
                    </div>
                    <button type="button" data-app-fn="closeLoansEmployeePicker" aria-label="Cerrar"
                            style="min-width: 44px; min-height: 44px; background: transparent; color: #94a3b8; border: 1px solid #334155; border-radius: 8px; cursor: pointer; font-size: 1rem;">✕</button>
                </div>
                <div style="padding: 12px 16px; border-bottom: 1px solid #334155;">
                    <input type="text" autocomplete="off"
                           aria-label="Buscar empleado"
                           placeholder="🔍 Buscar empleado..."
                           value="${escapeAttr(ledger.pickerSearch || '')}"
                           data-ui-input="setLoansPickerSearch"
                           style="width: 100%; padding: 10px 12px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
                <div style="overflow-y: auto; padding: 8px;">
                    ${filtered.length === 0 ? `
                        <div style="text-align: center; padding: 40px 20px; color: #94a3b8; font-size: 0.9rem;">
                            ${search ? 'No se encontraron empleados' : 'No hay empleados registrados'}
                        </div>
                    ` : filtered.map(emp => `
                        <div role="button" tabindex="0"
                             data-app-fn="pickEmployeeForNewLoan" data-arg="${emp.id}"
                             style="display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 8px; cursor: pointer; transition: background 0.12s;"
                             class="hover-loan-picker">
                            <div style="width: 36px; height: 36px; background: rgba(6,182,212,0.12); border-radius: 8px; display: flex; align-items: center; justify-content: center; color: #06b6d4; font-weight: 800; font-size: 0.85rem;">
                                ${emp.number || '?'}
                            </div>
                            <div style="flex: 1; min-width: 0;">
                                <div style="display: flex; align-items: center; gap: 7px; min-width: 0;">
                                    <span style="color: #f1f5f9; font-weight: 700; font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHTML(emp.name)}</span>
                                    ${emp.active === false ? '<span class="loan-employee-status loan-employee-status--inactive">Inactivo</span>' : ''}
                                </div>
                                <div style="color: #94a3b8; font-size: 0.72rem;">${(emp.loans || []).filter(l => l.status === LOAN_STATUS.ACTIVE).length} préstamo(s) activo(s)</div>
                            </div>
                            <div style="color: #64748b; font-size: 1.1rem;">›</div>
                        </div>
                    `).join('')}
                </div>
            </div>
        </div>
    `;
}

function NewLoanForm(emp = null) {
    const draft = (state.loansLedger || {}).newLoanDraft || {};
    const isInstallments = draft.installmentMode === INSTALLMENT_MODE.INSTALLMENTS;
    const resolvedEmp = emp || (state.loansLedger?.selectedEmployeeId
        ? findScopedLoanEmployee(state.loansLedger.selectedEmployeeId)
        : null);

    const calendarWeeks = getCalendarPeriodWeeks(state);
    const frequencyWeeks = isInstallments ? Number(draft.installmentFrequencyWeeks || 2) : calendarWeeks;
    const periodSalary = getEmployeePeriodSalary(resolvedEmp, frequencyWeeks, state);

    const principal = Number(draft.principal || 0);
    const rate = Number(draft.interestRate || 0);
    const included = !!draft.interestIncluded;
    const totalDue = included ? principal : Math.round(((principal + (principal * rate / 100)) + Number.EPSILON) * 100) / 100;

    let installmentAmount = 0;
    if (isInstallments) {
        const count = Number(draft.installmentCount || 4);
        installmentAmount = count > 0 && totalDue > 0 ? Math.round(((totalDue / count) + Number.EPSILON) * 100) / 100 : 0;
    } else {
        installmentAmount = totalDue;
    }

    const existingDeductions = getEmployeeUpcomingDeductions(resolvedEmp);
    const capacity = calculateRepaymentCapacity({
        installmentAmount,
        existingDeductions,
        periodSalary,
        frequencyWeeks,
        stateObj: state
    });

    const schedulePreview = renderInstallmentSchedulePreview(draft, isInstallments);

    return (renderNewLoanInputs(draft, isInstallments) +
        renderNewLoanScheduleAndActions(isInstallments, draft, schedulePreview, capacity));
}

function renderInstallmentSchedulePreview(draft, isInstallments) {
    // Preview installment schedule live as the user types
    let schedulePreview = '';
    if (isInstallments && draft.principal > 0 && draft.installmentCount >= 2 && draft.startDate) {
        try {
            const schedule = generateInstallmentSchedule({
                principal: Number(draft.principal),
                interestRate: Number(draft.interestRate || 0),
                interestIncluded: !!draft.interestIncluded,
                startDate: draft.startDate,
                count: Number(draft.installmentCount),
                frequencyWeeks: Number(draft.installmentFrequencyWeeks)
            });
            schedulePreview = `
                <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 10px 12px; margin-top: 10px;">
                    <div style="font-size: 0.7rem; color: #94a3b8; text-transform: uppercase; font-weight: 700; margin-bottom: 6px;">Plan de cuotas (vista previa)</div>
                    ${schedule.map(inst => `
                        <div style="display: flex; justify-content: space-between; padding: 4px 0; font-size: 0.8rem; border-bottom: 1px solid rgba(255,255,255,0.05);">
                            <span style="color: #94a3b8;">Cuota ${inst.seq} · ${formatDateShort(inst.dueDate)}</span>
                            <span style="color: #f1f5f9; font-weight: 700;">${formatCurrency(inst.scheduledAmount)}</span>
                        </div>
                    `).join('')}
                </div>
            `;
        } catch { /* draft invalid, no preview */ }
    }
    return schedulePreview;
}

function renderNewLoanInputs(draft, isInstallments) {
    return `
        <div style="background: #1e293b; border: 1px solid #06b6d4; border-radius: 12px; padding: 18px; margin-bottom: 16px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px;">
                <div style="font-size: 0.9rem; font-weight: 800; color: #06b6d4; text-transform: uppercase; letter-spacing: 0.05em;">Nuevo Préstamo</div>
                <button type="button" data-app-fn="toggleAddLoanForm"
                        style="background: transparent; color: #94a3b8; border: 1px solid #334155; padding: 4px 10px; border-radius: 6px; font-size: 0.75rem; cursor: pointer;">✕ Cerrar</button>
            </div>

            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 12px;">
                <div>
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Monto del capital</label>
                    <input type="number" inputmode="decimal" autocomplete="off"
                           value="${draft.principal || ''}" min="0" step="0.01"
                           data-ui-input="setLoanDraftField" data-ui-arg="principal"
                           placeholder="0.00"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
                <div>
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Interés (%) <small style="color:#94a3b8;">max ${VALIDATION.MAX_INTEREST_PERCENT}</small></label>
                    <input type="number" inputmode="decimal" autocomplete="off"
                           value="${draft.interestRate || 0}" min="0" max="${VALIDATION.MAX_INTEREST_PERCENT}" step="0.1"
                           data-ui-input="setLoanDraftField" data-ui-arg="interestRate"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
                <div>
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Fecha</label>
                    <input type="date" value="${draft.startDate}"
                           data-ui-change="setLoanDraftField" data-ui-arg="startDate"
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
                <div style="grid-column: 1 / -1;">
                    <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Concepto</label>
                    <input type="text" autocomplete="off"
                           value="${escapeAttr(draft.concept || '')}"
                           data-ui-input="setLoanDraftField" data-ui-arg="concept"
                           placeholder="Ej: Adelanto de quincena, préstamo médico, etc."
                           style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                </div>
            </div>

            <!-- Mode toggle -->
            <div style="display: flex; gap: 8px; margin-bottom: 12px;">
                <button type="button" data-app-fn="setLoanDraftField" data-arg="installmentMode" data-arg2="lump"
                        style="flex: 1; padding: 8px; background: ${!isInstallments ? '#06b6d4' : '#0f172a'}; color: ${!isInstallments ? '#000' : '#94a3b8'}; border: 1px solid ${!isInstallments ? '#06b6d4' : '#334155'}; border-radius: 6px; font-weight: 700; font-size: 0.8rem; cursor: pointer;">
                    Pago único
                </button>
                <button type="button" data-app-fn="setLoanDraftField" data-arg="installmentMode" data-arg2="installments"
                        style="flex: 1; padding: 8px; background: ${isInstallments ? '#06b6d4' : '#0f172a'}; color: ${isInstallments ? '#000' : '#94a3b8'}; border: 1px solid ${isInstallments ? '#06b6d4' : '#334155'}; border-radius: 6px; font-weight: 700; font-size: 0.8rem; cursor: pointer;">
                    Cuotas
                </button>
            </div>

`;
}

function renderNewLoanScheduleAndActions(isInstallments, draft, schedulePreview, capacity) {
    return `            ${isInstallments ? `
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
                    <div>
                        <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Número de cuotas</label>
                        <input type="number" inputmode="numeric" autocomplete="off"
                               value="${draft.installmentCount || 4}" min="2" max="${VALIDATION.MAX_INSTALLMENTS}" step="1"
                               data-ui-input="setLoanDraftField" data-ui-arg="installmentCount"
                               style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                    </div>
                    <div>
                        <label style="font-size: 0.7rem; color: #94a3b8; display: block; margin-bottom: 4px;">Cada cuántas semanas</label>
                        <select data-ui-change="setLoanDraftField" data-ui-arg="installmentFrequencyWeeks"
                                style="width: 100%; padding: 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #f1f5f9; font-size: 0.9rem;">
                            ${VALIDATION.ALLOWED_FREQUENCY_WEEKS.map(w =>
                                `<option value="${w}" ${Number(draft.installmentFrequencyWeeks) === w ? 'selected' : ''}>${w} semana${w === 1 ? '' : 's'}</option>`
                            ).join('')}
                        </select>
                    </div>
                </div>
                ${schedulePreview}
            ` : ''}

            <!-- Repayment capacity meter -->
            ${LoanCapacityMeter(capacity)}

            <button type="button" data-app-fn="submitNewLoan"
                    style="width: 100%; margin-top: 12px; padding: 12px; background: linear-gradient(135deg, #f59e0b, #fbbf24); color: #000; border: none; border-radius: 8px; font-weight: 800; font-size: 0.95rem; cursor: pointer;">
                ${icons.get('save', { size: 16 })} Registrar préstamo
            </button>
        </div>
    `;
}

// ─── LOANS SETTINGS MODAL (Unified preferences & reorderable cards) ──────────

export function LoansSettingsModal() {
    const DEFAULT_LOANS_KPI_CARDS = ['balance', 'paid', 'nextDeduction', 'history'];
    const activeCards = (state.settings && Array.isArray(state.settings.loansKpiCards) && state.settings.loansKpiCards.length > 0)
        ? state.settings.loansKpiCards
        : ((state.settings && state.settings.loansKpiDensity === 'compact') ? ['balance', 'nextDeduction'] : DEFAULT_LOANS_KPI_CARDS);

    const allKeys = Object.keys(LOANS_KPI_CATALOG);
    const activeSet = new Set(activeCards);
    const inactiveKeys = allKeys.filter(k => !activeSet.has(k));
    const capacityStyle = (state.settings && state.settings.loansCapacityStyle) || 'gauge';

    return `
        <div class="loans-settings-modal-backdrop"
             role="dialog" aria-modal="true" aria-labelledby="loans-settings-modal-title"
             data-app-close-on-self="closeLoansSettingsModal">
            <div class="loans-settings-modal">
                <!-- Modal Header -->
                <div class="loans-settings-modal__header">
                    <div class="loans-settings-modal__title-box">
                        <div class="loans-settings-modal__icon">${icons.get('settings', { size: 20 })}</div>
                        <div>
                            <h3 id="loans-settings-modal-title" class="loans-settings-modal__title">Preferencias de Préstamos</h3>
                            <p class="loans-settings-modal__subtitle">Personaliza qué tarjetas de resumen ver, su posición exacta y estilo de indicadores.</p>
                        </div>
                    </div>
                    <button type="button"
                            class="loans-settings-modal__close-btn"
                            data-app-fn="closeLoansSettingsModal"
                            aria-label="Cerrar preferencias">
                        ✕
                    </button>
                </div>

                <!-- Modal Body (Scrollable) -->
                <div class="loans-settings-modal__body">
                    <!-- SECTION 1: Tarjetas de Resumen -->
                    <div class="loans-settings-section">
                        <div class="loans-settings-section__hdr">
                            <div>
                                <span class="loans-settings-section__title">Tarjetas de Resumen (KPIs)</span>
                                <span class="loans-settings-section__counter">${activeCards.length} activas de ${allKeys.length}</span>
                            </div>
                            <span class="loans-settings-section__hint">Usa ▲ / ▼ para definir el orden</span>
                        </div>
                        <p class="loans-settings-section__desc">
                            Elige exactamente cuántas métricas mostrar en pantalla y en qué orden de prioridad se colocarán.
                        </p>

                        <!-- Active Cards (Ordered) -->
                        <div class="loans-settings-cards-list">
                            <div class="loans-settings-subhead">En pantalla (orden de izquierda a derecha):</div>
                            ${activeCards.map((cardId, index) => {
                                const cardDef = LOANS_KPI_CATALOG[cardId];
                                if (!cardDef) return '';
                                const isFirst = index === 0;
                                const isLast = index === activeCards.length - 1;
                                return `
                                    <div class="loans-settings-card-item is-active" style="border-left-color: ${cardDef.color};">
                                        <div class="loans-settings-card-item__meta">
                                            <span class="loans-settings-card-pos">${index + 1}°</span>
                                            <span class="loans-settings-card-icon" style="color: ${cardDef.color};">
                                                ${icons.get(cardDef.icon, { size: 16 })}
                                            </span>
                                            <div class="loans-settings-card-info">
                                                <span class="loans-settings-card-name">${escapeHTML(cardDef.name)}</span>
                                                <span class="loans-settings-card-desc">${escapeHTML(cardDef.description)}</span>
                                            </div>
                                        </div>
                                        <div class="loans-settings-card-actions">
                                            <div class="loans-settings-reorder-group">
                                                <button type="button"
                                                        class="loans-settings-order-btn loans-settings-order-btn--up"
                                                        data-app-fn="moveLoansKpiCard"
                                                        data-arg="${cardId}"
                                                        data-arg2="up"
                                                        title="Subir posición"
                                                        ${isFirst ? 'disabled style="opacity: 0.3; cursor: not-allowed;"' : ''}>
                                                    ▲
                                                </button>
                                                <button type="button"
                                                        class="loans-settings-order-btn loans-settings-order-btn--down"
                                                        data-app-fn="moveLoansKpiCard"
                                                        data-arg="${cardId}"
                                                        data-arg2="down"
                                                        title="Bajar posición"
                                                        ${isLast ? 'disabled style="opacity: 0.3; cursor: not-allowed;"' : ''}>
                                                    ▼
                                                </button>
                                            </div>
                                            <button type="button"
                                                    class="loans-settings-toggle-btn is-active"
                                                    data-app-fn="toggleLoansKpiCard"
                                                    data-arg="${cardId}"
                                                    title="Ocultar esta tarjeta">
                                                Ocultar
                                            </button>
                                        </div>
                                    </div>
                                `;
                            }).join('')}

                            ${inactiveKeys.length > 0 ? `
                                <div class="loans-settings-subhead" style="margin-top: 14px;">Tarjetas disponibles para añadir:</div>
                                ${inactiveKeys.map(cardId => {
                                    const cardDef = LOANS_KPI_CATALOG[cardId];
                                    if (!cardDef) return '';
                                    return `
                                        <div class="loans-settings-card-item is-inactive">
                                            <div class="loans-settings-card-item__meta">
                                                <span class="loans-settings-card-pos is-dimmed">—</span>
                                                <span class="loans-settings-card-icon" style="color: #64748b;">
                                                    ${icons.get(cardDef.icon, { size: 16 })}
                                                </span>
                                                <div class="loans-settings-card-info">
                                                    <span class="loans-settings-card-name" style="color: #94a3b8;">${escapeHTML(cardDef.name)}</span>
                                                    <span class="loans-settings-card-desc">${escapeHTML(cardDef.description)}</span>
                                                </div>
                                            </div>
                                            <div class="loans-settings-card-actions">
                                                <button type="button"
                                                        class="loans-settings-toggle-btn is-add"
                                                        data-app-fn="toggleLoansKpiCard"
                                                        data-arg="${cardId}"
                                                        title="Activar y colocar al final">
                                                    + Activar
                                                </button>
                                            </div>
                                        </div>
                                    `;
                                }).join('')}
                            ` : ''}
                        </div>
                    </div>

                    <!-- SECTION 2: Estilo de Capacidad de Endeudamiento -->
                    <div class="loans-settings-section">
                        <div class="loans-settings-section__hdr">
                            <span class="loans-settings-section__title">Medidor de Capacidad de Pago</span>
                        </div>
                        <p class="loans-settings-section__desc">
                            Selecciona el formato visual para evaluar el porcentaje de sueldo comprometido y la viabilidad del préstamo.
                        </p>
                        <div class="loans-settings-style-grid">
                            <button type="button"
                                    class="loans-settings-style-option ${capacityStyle === 'gauge' ? 'is-selected' : ''}"
                                    data-app-fn="setLoansCapacityStyle"
                                    data-arg="gauge">
                                <div class="loans-settings-style-option__check">${capacityStyle === 'gauge' ? '✓' : ''}</div>
                                <div class="loans-settings-style-option__title">Gauge Analítico (Circular)</div>
                                <div class="loans-settings-style-option__desc">Velocímetro analítico con balanza de salario neto restante.</div>
                            </button>
                            <button type="button"
                                    class="loans-settings-style-option ${capacityStyle === 'stacked' ? 'is-selected' : ''}"
                                    data-app-fn="setLoansCapacityStyle"
                                    data-arg="stacked">
                                <div class="loans-settings-style-option__check">${capacityStyle === 'stacked' ? '✓' : ''}</div>
                                <div class="loans-settings-style-option__title">Barra Multicapa Asistida</div>
                                <div class="loans-settings-style-option__desc">Barra segmentada con retenciones previas y sugerencia de cuotas.</div>
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Modal Footer -->
                <div class="loans-settings-modal__footer">
                    <button type="button"
                            class="loans-settings-reset-btn"
                            data-app-fn="resetLoansKpiCards"
                            title="Restablecer orden y tarjetas de fábrica">
                        Restablecer valores iniciales
                    </button>
                    <button type="button"
                            class="loans-settings-done-btn"
                            data-app-fn="closeLoansSettingsModal">
                        Listo
                    </button>
                </div>
            </div>
        </div>
    `;
}
