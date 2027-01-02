import './LoansDomActions.js';
/**
 * 📋 LoanPortfolioList — barra de filtros y lista de la pantalla principal de
 * Préstamos con el diseño de la maqueta (paleta «Neón»).
 *
 *   - Fila 1: Por empleado / Por préstamo, vistas (Con saldo, Todos,
 *     Inactivos, Saldados) y «+ Agregar nuevo».
 *   - Fila 2: buscador, Ordenar (Fecha del préstamo, Monto, Nº empleado) y
 *     «Filtros avanzados» (monto, fecha, último pago, última actualización).
 *   - Lista en una sola tarjeta: «Creado dd/mm/aaaa» y, si hubo
 *     refinanciamiento, un punto morado con su fecha; a la derecha el saldo y
 *     la última modificación («hace X h» si fue hoy). Al pasar el cursor se ve
 *     el total a devolver.
 *
 * Usa los mismos datos y acciones que la vista anterior (setLoansFilterView,
 * setLoansSortBy, setLoansSearch…); solo cambia el dibujo.
 */

import { formatCurrency } from '../../utils/Formatters.js';
import { formatTimeSince } from '../../utils/RelativeTime.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import { LOAN_STATUS, getActiveLoanTerms, getInterestAmount, getRefinanceInterest, round2 } from './LoansService.js';

const dmy = key => (key ? `${key.slice(8, 10)}/${key.slice(5, 7)}/${key.slice(0, 4)}` : '—');
const MONTHS_LONG = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const safeNum = value => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};
const toTs = value => {
    if (typeof value === 'number') return value;
    const ts = Date.parse(value);
    return Number.isNaN(ts) ? 0 : ts;
};
const pl = (n, s, p = s + 's') => `${n} ${n === 1 ? s : p}`;

function isValidIsoDateKey(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return false;
    const y = Number(value.slice(0, 4));
    const m = Number(value.slice(5, 7));
    const d = Number(value.slice(8, 10));
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

function dayWeekday(key) {
    if (!isValidIsoDateKey(key)) return '';
    const d = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))));
    return Number.isNaN(d.getTime()) ? '' : WEEKDAYS_SHORT[d.getUTCDay()];
}

function monthLabel(monthKey) {
    if (!monthKey || monthKey === 'sin-fecha' || monthKey.length < 7) return 'Sin fecha';
    const m = Number(monthKey.slice(5, 7)) - 1;
    const name = MONTHS_LONG[m];
    return name ? `${name} ${monthKey.slice(0, 4)}` : monthKey;
}

function activeRefinancings(loan) {
    return (loan?.refinancings || []).filter(r => r && !r.voided && !r.adjustment);
}

/** Capital e interés proyectado total alineados con LoansService (incluye replacementTerms y ajustes). */
function loanTotalsForDay(loan, item) {
    if (!loan) {
        return { principal: round2(safeNum(item?.principal)), interest: 0, refiInterest: 0 };
    }
    const terms = getActiveLoanTerms(loan);
    const principal = round2(Number.isFinite(terms.principal) ? terms.principal : safeNum(item?.principal));
    const refiInterest = round2(safeNum(getRefinanceInterest(loan)));
    const baseInterest = round2(safeNum(getInterestAmount(loan)));
    return { principal, interest: round2(baseInterest + refiInterest), refiInterest };
}

/** Agrupa préstamos individuales por mes y día, con opción de excluir refinanciados de los totales. */
export function groupLoansByDay(items = [], { excludeRefinanced = false, sortOrder = 'desc' } = {}) {
    const dayMap = new Map();
    for (const item of items) {
        const loan = item.loan;
        const startRaw = loan?.startDate;
        const dayKey = isValidIsoDateKey(startRaw) ? startRaw.slice(0, 10) : 'sin-fecha';
        let entry = dayMap.get(dayKey);
        if (!entry) {
            entry = {
                dayKey,
                monthKey: dayKey === 'sin-fecha' ? 'sin-fecha' : dayKey.slice(0, 7),
                dayNum: dayKey === 'sin-fecha' ? '—' : dayKey.slice(8, 10),
                weekday: dayKey === 'sin-fecha' ? '' : dayWeekday(dayKey),
                items: [],
                employees: new Set(),
                loanCount: 0,
                totalPrincipal: 0,
                totalInterest: 0,
                refiCount: 0,
                refiInterest: 0
            };
            dayMap.set(dayKey, entry);
        }
        const refis = activeRefinancings(loan);
        const isRefi = refis.length > 0;
        const { principal, interest, refiInterest: refiInt } = loanTotalsForDay(loan, item);
        const excluded = Boolean(excludeRefinanced && isRefi);
        entry.items.push({ item, isRefi, excluded, principal, interest, refiInt });
        if (isRefi) entry.refiCount += 1;
        if (!excluded) {
            entry.employees.add(String(item.employeeId));
            entry.loanCount += 1;
            entry.totalPrincipal = round2(entry.totalPrincipal + principal);
            entry.totalInterest = round2(entry.totalInterest + interest);
            if (isRefi) entry.refiInterest = round2(entry.refiInterest + refiInt);
        }
    }
    const dir = sortOrder === 'asc' ? 1 : -1;
    const days = [...dayMap.values()]
        .map(d => ({ ...d, employeeCount: d.employees.size }))
        .sort((a, b) => (a.dayKey === 'sin-fecha' ? 1 : b.dayKey === 'sin-fecha' ? -1 : a.dayKey.localeCompare(b.dayKey) * dir));
    const monthMap = new Map();
    for (const day of days) {
        let group = monthMap.get(day.monthKey);
        if (!group) {
            group = {
                monthKey: day.monthKey,
                label: monthLabel(day.monthKey),
                days: [],
                employees: new Set(),
                loanCount: 0,
                totalPrincipal: 0,
                totalInterest: 0
            };
            monthMap.set(day.monthKey, group);
        }
        group.days.push(day);
        for (const empId of day.employees) group.employees.add(empId);
        group.loanCount += day.loanCount;
        group.totalPrincipal = round2(group.totalPrincipal + day.totalPrincipal);
        group.totalInterest = round2(group.totalInterest + day.totalInterest);
    }
    return [...monthMap.values()].map(g => ({
        monthKey: g.monthKey,
        label: g.label,
        days: g.days,
        employeeCount: g.employees.size,
        loanCount: g.loanCount,
        totalPrincipal: g.totalPrincipal,
        totalInterest: g.totalInterest
    }));
}

/** Fecha inicial, último refinanciamiento y última modificación de un grupo de préstamos. */
export function listDates(loans = []) {
    const starts = loans.map(loan => loan.startDate).filter(Boolean).sort();
    const activeRefis = loans.flatMap(loan => activeRefinancings(loan));
    const refis = activeRefis.map(r => r.date).filter(Boolean).sort();
    let mod = 0;
    for (const loan of loans) {
        mod = Math.max(mod, toTs(loan.updatedAt), toTs(loan.createdAt));
        for (const p of loan.payments || []) mod = Math.max(mod, toTs(p.updatedAt), toTs(p.recordedAt));
        for (const r of loan.refinancings || []) mod = Math.max(mod, toTs(r.updatedAt));
    }
    return { created: starts[0] || null, refi: refis.at(-1) || null, hasRefi: activeRefis.length > 0, modified: mod || null };
}

/** «hace X h» si fue hoy; si no, la fecha. */
export function modifiedText(ts, now = Date.now()) {
    if (!ts) return '—';
    const day = d => new Date(d).toLocaleDateString('en-CA');
    if (day(ts) === day(now)) return formatTimeSince(ts, now);
    return dmy(day(ts));
}

function loansOf(item, employeesById, filterView) {
    if (item.loan) return [item.loan];
    const emp = employeesById.get(String(item.employeeId));
    const loans = (emp?.loans || []).filter(loan => loan.status !== LOAN_STATUS.WRITTEN_OFF);
    const open = loans.filter(loan => loan.status === LOAN_STATUS.ACTIVE);
    return filterView === 'settled' || !open.length ? loans : open;
}

const SORTS = [['assigned', 'Fecha del préstamo'], ['balance', 'Monto'], ['number', 'Nº empleado']];
const MORE_SORTS = [['payment', 'Último pago'], ['date', 'Última actualización']];

function isVoiceLoan(loan, concept = '') {
    const text = String(concept || loan?.concept || '').trim();
    return Boolean(loan?.source === 'voice' || loan?.voice || /^voice\b/i.test(text));
}

function formatTime12(hour, minute) {
    const h = Number(hour);
    const m = Number(minute);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return '';
    const suffix = h >= 12 ? 'pm' : 'am';
    const h12 = h % 12 || 12;
    return `${h12}:${String(m).padStart(2, '0')}${suffix}`;
}

function formatTsTime12(ts) {
    if (!ts) return '';
    const n = typeof ts === 'number' ? ts : Date.parse(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    return formatTime12(d.getHours(), d.getMinutes());
}

function loanCreatedInfo(loan, concept = '') {
    const text = String(concept || loan?.concept || '');
    const m = text.match(/voice\s*-\s*el\s*(\d{2})\/(\d{2})\/(\d{4})(?:\s+a\s+las\s+(\d{1,2}):(\d{2}))?/i);
    if (m) {
        return {
            dateKey: `${m[3]}-${m[2]}-${m[1]}`,
            time12: m[4] !== undefined ? formatTime12(Number(m[4]), Number(m[5])) : ''
        };
    }
    if (loan?.createdAt) {
        const ts = typeof loan.createdAt === 'number' ? loan.createdAt : Date.parse(loan.createdAt);
        if (Number.isFinite(ts) && ts > 0) {
            const d = new Date(ts);
            return {
                dateKey: d.toLocaleDateString('en-CA'),
                time12: formatTime12(d.getHours(), d.getMinutes())
            };
        }
    }
    return { dateKey: '', time12: '' };
}

function loanCreatedDateKey(loan, concept = '') {
    return loanCreatedInfo(loan, concept).dateKey;
}

function countLoanModifications(loans = []) {
    let count = 0;
    for (const loan of loans) {
        for (const edit of loan?.edits || []) {
            if (edit && !edit.voided) count += 1;
        }
    }
    return count;
}

function refiBadge(date) {
    return `<span class="lp-refi-badge" title="Refinanciado${date ? ' el ' + dmy(date) : ''}">↻ Refi</span>`;
}

function buildLoanCardSub({ loan, concept, status, isRefi, refiDate, excluded = false, extraText = '' }) {
    const parts = [];
    const voice = isVoiceLoan(loan, concept);
    const createdKey = loanCreatedDateKey(loan, concept);
    const startKey = isValidIsoDateKey(loan?.startDate) ? loan.startDate.slice(0, 10) : '';
    if (voice) parts.push('Voz');
    if (createdKey && startKey && createdKey !== startKey) parts.push(`Creado ${dmy(createdKey)}`);
    const rawConcept = String(concept || loan?.concept || '').trim();
    if (!voice && rawConcept && rawConcept.toLowerCase() !== 'préstamo' && rawConcept.toLowerCase() !== 'prestamo') {
        parts.push(escapeHTML(rawConcept));
    }
    if (extraText) parts.push(escapeHTML(extraText));
    if (status === LOAN_STATUS.PAID) parts.push('saldado');
    let out = parts.join(' · ');
    if (isRefi) out += `${out ? ' ' : ''}${refiBadge(refiDate)}`;
    if (excluded) out += `${out ? ' ' : ''}<span class="lp-excl-tag">No suma</span>`;
    return out;
}

function buildLoanCardTooltip({ loans = [], loan = null, concept = '', principal = 0, interest = 0, totalDue = null, paid = null, balance = null, isRefi = false, refiDate = '', modified = 0, now = Date.now(), excluded = false }) {
    const lines = [];
    if (excluded) lines.push('Excluido del total porque fue refinanciado');
    const voice = loans.some(l => isVoiceLoan(l)) || isVoiceLoan(loan, concept);
    const created = loan
        ? loanCreatedInfo(loan, concept)
        : (loans.map(l => loanCreatedInfo(l)).find(info => info.dateKey) || { dateKey: '', time12: '' });
    const startKey = loan && isValidIsoDateKey(loan.startDate)
        ? loan.startDate.slice(0, 10)
        : (loans.map(l => l?.startDate).filter(isValidIsoDateKey).sort()[0]?.slice(0, 10) || '');
    const cap = round2(principal);
    const intr = round2(interest);
    const total = totalDue !== null && Number.isFinite(Number(totalDue)) ? round2(Number(totalDue)) : round2(cap + intr);
    const modBase = modifiedText(modified, now);
    const modTime = modified ? formatTsTime12(modified) : '';
    const modLine = modBase === '—' || !modTime || /(am|pm)$/i.test(modBase) ? modBase : `${modBase} ${modTime}`;
    lines.push(`Modo de creación: ${voice ? 'Voz' : 'Manual'}`);
    lines.push(`Fecha de creación: ${created.dateKey ? `${dmy(created.dateKey)}${created.time12 ? ` ${created.time12}` : ''}` : '—'}`);
    lines.push(`Fecha del préstamo: ${startKey ? dmy(startKey) : '—'}`);
    lines.push(`Monto prestado (capital): ${formatCurrency(cap)}`);
    lines.push(`Interés: ${formatCurrency(intr)}`);
    lines.push(`Total a devolver/pagar: ${formatCurrency(total)}`);
    if (paid !== null && Number.isFinite(Number(paid))) lines.push(`Pagado: ${formatCurrency(round2(Number(paid)))}`);
    if (balance !== null && Number.isFinite(Number(balance))) lines.push(`Saldo: ${formatCurrency(round2(Number(balance)))}`);
    if (isRefi) lines.push(`Refinanciado: ${refiDate ? dmy(refiDate) : 'Sí'}`);
    lines.push(`Última modificación: ${modLine}`);
    lines.push(`Modificaciones: ${countLoanModifications(loans.length ? loans : (loan ? [loan] : []))}`);
    return lines.join('\n');
}

/**
 * @param {object} ctx  lo que ya calcula LedgerOverview: ledger, filterView, displayMode,
 *                      sortBy, sortOrder, counts {active, all, inactive, settled}, shown, total,
 *                      amountFilter, dateFilter, showFilterMenu, activeFilterCount,
 *                      dayKeys, openDays, excludeRefinanced
 */
export function PortfolioToolbar(ctx) {
    const {
        ledger, filterView, displayMode, sortBy, sortOrder, counts,
        amountFilter, dateFilter, showFilterMenu, activeFilterCount,
        dayKeys = [], openDays = {}, excludeRefinanced = false
    } = ctx;
    const isIndividualLike = displayMode === 'individual' || displayMode === 'day';
    const tab = (key, label) => `<button type="button" role="tab" class="lp-vt" aria-selected="${filterView === key}" tabindex="${filterView === key ? 0 : -1}" data-app-fn="setLoansFilterView" data-arg="${key}">${label}<em>${counts[key]}</em></button>`;
    const arrow = key => (sortBy === key ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : '');
    const sortBtn = ([key, label]) => `<button type="button" data-app-fn="setLoansSortBy" data-arg="${key}" aria-pressed="${sortBy === key}">${label}${arrow(key)}</button>`;
    const more = MORE_SORTS.find(([key]) => key === sortBy);
    const allOpen = dayKeys.length > 0 && dayKeys.every(k => openDays[k]);
    return `<div class="lp-tb">
        <div class="lp-tb__row">
            <span class="lp-seg" role="group" aria-label="Ver">
                <button type="button" data-app-fn="setLoansDisplayMode" data-arg="grouped" aria-pressed="${displayMode !== 'individual' && displayMode !== 'day'}">Por empleado</button>
                <button type="button" data-app-fn="setLoansDisplayMode" data-arg="individual" aria-pressed="${displayMode === 'individual'}">Por préstamo</button>
                <button type="button" data-app-fn="setLoansDisplayMode" data-arg="day" aria-pressed="${displayMode === 'day'}">Por día</button>
            </span>
            <span class="lp-tabs" role="tablist" aria-label="Vistas de préstamos">${tab('active', 'Con saldo')}${tab('all', 'Todos')}${tab('inactive-emp', 'Inactivos')}${tab('settled', 'Saldados')}</span>
            <button type="button" class="lp-add" data-app-fn="openLoansEmployeePicker">+ Agregar nuevo</button>
        </div>
        <div class="lp-tb__row">
            <span class="lp-search"><input type="search" autocomplete="off" placeholder="Buscar empleado por nombre o número…" aria-label="Buscar empleado" value="${escapeAttr(ledger.search || '')}" data-ui-input="setLoansSearch"></span>
            <span class="lp-sort" role="group" aria-label="Ordenar"><span>Ordenar</span>${SORTS.map(sortBtn).join('')}${more ? sortBtn(more) : ''}</span>
            <button type="button" class="lp-fbtn" data-app-fn="toggleLoansFilterMenu" aria-expanded="${showFilterMenu}">Filtros avanzados${activeFilterCount ? `<em>${activeFilterCount}</em>` : ''}</button>
        </div>
        ${displayMode === 'day' ? `<div class="lp-tb__row lp-day-controls">
            <button type="button" class="lp-day-btn" data-app-fn="lpToggleAllDays" data-arg="${allOpen ? '0' : '1'}" ${dayKeys.length ? '' : 'disabled'}>${allOpen ? '▴ Plegar todo' : '▾ Desplegar todo'}</button>
            <button type="button" class="lp-day-btn lp-day-btn--refi" data-app-fn="lpToggleExcludeRefi" aria-pressed="${Boolean(excludeRefinanced)}">${excludeRefinanced ? '✓ Refinanciados excluidos del total' : 'Excluir refinanciados del total'}</button>
        </div>` : ''}
        ${showFilterMenu ? `<div class="lp-adv">
            <div><h5>Saldo</h5>
                <select aria-label="Filtrar por saldo" data-ui-change="setLoansAmountFilter">
                    ${[['all', 'Todos los montos'], ['under5k', 'Menor a $5,000'], ['5k-15k', '$5,000 a $15,000'], ['over15k', 'Mayor a $15,000']].map(([v, l]) => `<option value="${v}" ${amountFilter === v ? 'selected' : ''}>${l}</option>`).join('')}
                </select></div>
            <div><h5>Fecha del último préstamo</h5>
                <select aria-label="Filtrar por fecha" data-ui-change="setLoansDateFilter">
                    ${[['all', 'Cualquier fecha'], ['30d', 'Últimos 30 días'], ['90d', 'Últimos 90 días'], ['year', `Este año (${new Date().getFullYear()})`]].map(([v, l]) => `<option value="${v}" ${dateFilter === v ? 'selected' : ''}>${l}</option>`).join('')}
                </select></div>
            <div><h5>Ordenar por</h5><span class="lp-sort">${MORE_SORTS.map(sortBtn).join('')}</span></div>
            <div class="lp-adv__foot"><span>Mostrando ${ctx.shown} de ${ctx.total} ${isIndividualLike ? 'préstamos' : 'empleados'}.</span>${activeFilterCount ? '<button type="button" data-app-fn="resetLoansFilters">Limpiar filtros</button>' : ''}</div>
        </div>` : ''}
    </div>`;
}

function renderListHeader(mode) {
    if (mode === 'day') {
        return `<div class="lp-list-head lp-list-head--day" aria-hidden="true">
            <span>Día</span><span>Empleados</span><span>Préstamos</span><span class="is-r">Monto total</span><span class="is-r">Interés total</span><span class="lp-day-chev-sp"></span>
        </div>`;
    }
    return `<div class="lp-list-head" aria-hidden="true">
        <span class="lp-lh-av">N°</span>
        <span>${mode === 'individual' ? 'Empleado / Fechas y concepto' : 'Empleado / Fechas y préstamos'}</span>
        <span class="is-r">Saldo / Actualizado</span>
    </div>`;
}

function buildListCardSubAndMeta({ loans = [], loan = null, concept = '', status = '', loanCount = 0, isRefi = false, refiDate = '', createdFromList = '', modified = 0, now = Date.now(), settled = false }) {
    const startKey = loan && isValidIsoDateKey(loan.startDate)
        ? loan.startDate.slice(0, 10)
        : (createdFromList || '');
    const parts = [];
    if (startKey) parts.push(dmy(startKey));
    if (loan) {
        const voice = isVoiceLoan(loan, concept);
        const rawConcept = String(concept || loan?.concept || '').trim();
        if (!voice && rawConcept && rawConcept.toLowerCase() !== 'préstamo' && rawConcept.toLowerCase() !== 'prestamo') {
            parts.push(escapeHTML(rawConcept));
        }
    } else if (loanCount > 0) {
        parts.push(pl(loanCount, 'préstamo'));
    }
    if (settled || status === LOAN_STATUS.PAID) parts.push('saldado');
    let sub = parts.join(' · ');
    if (isRefi) sub += `${sub ? ' ' : ''}${refiBadge(refiDate)}`;

    const voice = loan ? isVoiceLoan(loan, concept) : loans.some(l => isVoiceLoan(l));
    const created = loan
        ? loanCreatedInfo(loan, concept)
        : (loans.map(l => loanCreatedInfo(l)).find(info => info.dateKey) || { dateKey: '', time12: '' });
    const createdLabel = `${voice ? 'Voz' : 'Creado'} ${created.dateKey ? dmy(created.dateKey) : '—'}`;
    const modLabel = modifiedText(modified, now);
    const meta = `${createdLabel} | ${modLabel}`;
    return { sub, meta };
}

function buildDayCardTooltip(day, { excludeRefinanced = false, now = Date.now() } = {}) {
    const loans = (day.items || []).map(x => x.item?.loan).filter(Boolean);
    const d = listDates(loans);
    const modBase = modifiedText(d.modified, now);
    const modTime = d.modified ? formatTsTime12(d.modified) : '';
    const modLine = modBase === '—' || !modTime || /(am|pm)$/i.test(modBase) ? modBase : `${modBase} ${modTime}`;
    const dayTitle = day.dayKey === 'sin-fecha'
        ? 'Sin fecha'
        : `${dmy(day.dayKey)}${day.weekday ? ` (${day.weekday})` : ''}`;
    const totalDue = round2(safeNum(day.totalPrincipal) + safeNum(day.totalInterest));
    const lines = [
        `Día: ${dayTitle}`,
        `Empleados: ${day.employeeCount}`,
        `Préstamos: ${day.loanCount}`,
        `Monto prestado (capital): ${formatCurrency(day.totalPrincipal)}`,
        `Interés total: ${formatCurrency(day.totalInterest)}`,
        `Total a devolver/pagar: ${formatCurrency(totalDue)}`
    ];
    if (day.refiCount > 0) {
        if (excludeRefinanced) {
            lines.push(`Refinanciados: ${day.refiCount} (excluidos del total)`);
        } else {
            lines.push(`Refinanciados: ${day.refiCount}${day.refiInterest > 0 ? ` · +${formatCurrency(day.refiInterest)} refi` : ''}`);
        }
    }
    lines.push(`Última modificación: ${modLine}`);
    lines.push(`Modificaciones: ${countLoanModifications(loans)}`);
    return lines.join('\n');
}

/** Lista en una sola tarjeta con cabecera y marca morada visible de refinanciado. */
export function PortfolioList(items, { employees = [], filterView = 'active', displayMode = 'grouped', search = '', hasFilters = false, now = Date.now() } = {}) {
    if (!items.length) {
        const why = search ? 'Ningún resultado para esa búsqueda.' : hasFilters ? 'Ningún resultado con estos filtros.' : 'No hay datos para mostrar en esta vista.';
        return `<div class="lp-emps"><div class="lp-emp is-empty">${why}</div></div>`;
    }
    const byId = new Map(employees.map(emp => [String(emp.id), emp]));
    return `<div class="lp-emps">
        ${renderListHeader(displayMode)}
        ${items.map(item => {
            const loans = loansOf(item, byId, filterView);
            const d = listDates(loans);
            const loan = item.loan;
            const totalCap = loan ? loanTotalsForDay(loan, item).principal : round2(loans.reduce((t, l) => t + loanTotalsForDay(l, null).principal, 0));
            const totalInt = loan ? loanTotalsForDay(loan, item).interest : round2(loans.reduce((t, l) => t + loanTotalsForDay(l, null).interest, 0));
            const { sub, meta } = buildListCardSubAndMeta({
                loans,
                loan,
                concept: item.concept,
                status: item.status,
                loanCount: item.loanCount,
                isRefi: d.hasRefi,
                refiDate: d.refi,
                createdFromList: d.created,
                modified: d.modified,
                now
            });
            const tip = buildLoanCardTooltip({
                loans,
                loan,
                concept: item.concept,
                principal: totalCap,
                interest: totalInt,
                totalDue: item.totalDue,
                paid: item.totalPaid,
                balance: item.totalBalance,
                isRefi: d.hasRefi,
                refiDate: d.refi,
                modified: d.modified,
                now
            });
            return `<div class="lp-emp${d.hasRefi ? ' is-refinanced' : ''}" role="button" tabindex="0" data-app-fn="selectLoansEmployee" data-arg="${escapeAttr(item.employeeId)}" title="${escapeAttr(tip)}">
                <span class="lp-av">${escapeHTML(item.number || '?')}</span>
                <span class="lp-who2"><b>${escapeHTML(item.name || '')}${item.active === false ? '<span class="lp-tag">inactivo</span>' : ''}</b><small>${sub}</small></span>
                <span class="lp-bal"><b>${formatCurrency(item.totalBalance)}</b><small>${escapeHTML(meta)}</small></span>
            </div>`;
        }).join('')}
    </div>`;
}

/** Vista agrupada «Por día» con barra sticky de Mes/Año y tarjetas plegables. */
export function PortfolioDayList(items, { months: precomputedMonths = null, search = '', hasFilters = false, openDays = {}, excludeRefinanced = false, now = Date.now() } = {}) {
    if (!items.length) {
        const why = search ? 'Ningún resultado para esa búsqueda.' : hasFilters ? 'Ningún resultado con estos filtros.' : 'No hay préstamos para mostrar en esta vista.';
        return `<div class="lp-emps"><div class="lp-emp is-empty">${why}</div></div>`;
    }
    const months = precomputedMonths || groupLoansByDay(items, { excludeRefinanced });
    return `<div class="lp-days">
        ${months.map(month => `
        <section class="lp-month-group" aria-label="${escapeAttr(month.label)}">
            <div class="lp-month-stick">
                <h3 class="lp-month-stick__title">${escapeHTML(month.label)}</h3>
                <span class="lp-month-stick__tot" aria-label="Total del mes"><b>${formatCurrency(month.totalPrincipal)}</b>${month.totalInterest > 0 ? `<small>+ ${formatCurrency(month.totalInterest)} int.</small>` : ''}</span>
            </div>
            ${renderListHeader('day')}
            ${month.days.map(day => {
                const isOpen = Boolean(openDays[day.dayKey]);
                const bodyId = `lp-day-body-${day.dayKey}`;
                const hasRefi = day.refiCount > 0;
                const refiMark = hasRefi
                    ? (excludeRefinanced
                        ? `<small class="lp-day-refi is-off">${pl(day.refiCount, 'refinanciado')} excluido${day.refiCount === 1 ? '' : 's'}</small>`
                        : day.refiInterest > 0
                            ? `<small class="lp-day-refi">↻ +${formatCurrency(day.refiInterest)} refi (${day.refiCount})</small>`
                            : `<small class="lp-day-refi">↻ ${pl(day.refiCount, 'refinanciado')}</small>`)
                    : '';
                const dayTip = buildDayCardTooltip(day, { excludeRefinanced, now });
                return `<div class="lp-day${isOpen ? ' is-open' : ''}${hasRefi && !excludeRefinanced ? ' is-refinanced' : ''}">
                    <button type="button" class="lp-day__head" data-app-fn="lpToggleDay" data-arg="${escapeAttr(day.dayKey)}" aria-expanded="${isOpen}"${isOpen ? ` aria-controls="${escapeAttr(bodyId)}"` : ''} title="${escapeAttr(dayTip)}">
                        <span class="lp-day__date"><b>${escapeHTML(day.dayNum)}</b>${day.weekday ? `<small>${escapeHTML(day.weekday)}</small>` : ''}</span>
                        <span class="lp-day__cell lp-day__cell--emps" data-label="Empleados">${pl(day.employeeCount, 'empleado')}</span>
                        <span class="lp-day__cell" data-label="Préstamos">${pl(day.loanCount, 'préstamo')}</span>
                        <span class="lp-day__cell is-r" data-label="Monto">${formatCurrency(day.totalPrincipal)}</span>
                        <span class="lp-day__cell is-r lp-day__int" data-label="Interés"><b>${formatCurrency(day.totalInterest)}</b>${refiMark}</span>
                        <span class="lp-day__chev" aria-hidden="true">${isOpen ? '▴' : '▾'}</span>
                    </button>
                    ${isOpen ? `<div class="lp-day__body" id="${escapeAttr(bodyId)}">
                        ${day.items.map(({ item, isRefi, excluded, principal, interest }) => {
                            const loan = item.loan;
                            const d = listDates(loan ? [loan] : []);
                            const cls = `lp-emp${isRefi ? ' is-refinanced' : ''}${excluded ? ' is-excluded' : ''}`;
                            const sub = buildLoanCardSub({ loan, concept: item.concept, status: item.status, isRefi, refiDate: d.refi, excluded });
                            const tip = buildLoanCardTooltip({
                                loans: loan ? [loan] : [],
                                loan,
                                concept: item.concept,
                                principal,
                                interest,
                                isRefi,
                                refiDate: d.refi,
                                modified: d.modified,
                                now,
                                excluded
                            });
                            const intLine = interest > 0 ? `+ ${formatCurrency(interest)} int.` : 'Sin interés';
                            return `<button type="button" class="${cls}" data-app-fn="selectLoansEmployee" data-arg="${escapeAttr(item.employeeId)}" title="${escapeAttr(tip)}">
                                <span class="lp-av">${escapeHTML(item.number || '?')}</span>
                                <span class="lp-who2"><b>${escapeHTML(item.name || '')}${item.active === false ? '<span class="lp-tag">inactivo</span>' : ''}</b>
                                    <small>${sub}</small></span>
                                <span class="lp-bal"><b>${formatCurrency(principal)}</b><small>${intLine}</small></span>
                            </button>`;
                        }).join('')}
                    </div>` : ''}
                </div>`;
            }).join('')}
        </section>`).join('')}
    </div>`;
}

/** «Cuentas saldadas (n) · Mostrar». */
export function PortfolioSettled(list, { open = false, employees = [], now = Date.now() } = {}) {
    if (!list.total) return '';
    const byId = new Map(employees.map(emp => [String(emp.id), emp]));
    return `<div class="lp-settled">
        <button type="button" data-app-fn="toggleInactiveHistory" aria-expanded="${open}"><span>Cuentas saldadas (${list.total})</span><span>${open ? 'Ocultar' : 'Mostrar'}</span></button>
        ${open ? (list.items.length ? `<div class="lp-emps">${list.items.map(emp => {
            const loans = (byId.get(String(emp.employeeId))?.loans || []).filter(loan => loan.status !== LOAN_STATUS.WRITTEN_OFF);
            const d = listDates(loans);
            const { sub, meta } = buildListCardSubAndMeta({
                loans,
                loanCount: emp.loanCount,
                isRefi: d.hasRefi,
                refiDate: d.refi,
                createdFromList: d.created,
                modified: d.modified,
                now,
                settled: true
            });
            const settledCap = loans.length ? round2(loans.reduce((t, l) => t + loanTotalsForDay(l, null).principal, 0)) : round2(safeNum(emp.totalPaid));
            const settledInt = loans.length ? round2(loans.reduce((t, l) => t + loanTotalsForDay(l, null).interest, 0)) : 0;
            const tip = buildLoanCardTooltip({
                loans,
                principal: settledCap,
                interest: settledInt,
                totalDue: emp.totalPaid,
                paid: emp.totalPaid,
                balance: 0,
                isRefi: d.hasRefi,
                refiDate: d.refi,
                modified: d.modified,
                now
            });
            return `<div class="lp-emp${d.hasRefi ? ' is-refinanced' : ''}" role="button" tabindex="0" data-app-fn="selectLoansEmployee" data-arg="${escapeAttr(emp.employeeId)}" title="${escapeAttr(tip)}">
                <span class="lp-av">${escapeHTML(emp.number || '?')}</span>
                <span class="lp-who2"><b>${escapeHTML(emp.name || '')}</b><small>${sub}</small></span>
                <span class="lp-bal"><b class="is-paid">${formatCurrency(emp.totalPaid)}</b><small>${escapeHTML(meta)}</small></span>
            </div>`;
        }).join('')}</div>` : '<div class="lp-emps"><div class="lp-emp is-empty">Ninguna cuenta saldada coincide.</div></div>') : ''}
    </div>`;
}
