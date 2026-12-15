import { createAttendanceVirtualList } from './AttendanceVirtualList.js';
import { eventBus } from '../core/Events.js';
import { attendanceSyncTracker } from '../services/AttendanceSyncTracker.js';
import { DOMDiff } from '../utils/DOMDiff.js';
import { effectivePositionLeaderId, resolveEmployeePositionTerms } from '../features/employees/EmployeePositionAssignments.js';
/**
 * 🎨 AttendanceUI.js - Componentes de la Interfaz de Asistencia
 * Parte de la Fase 4: Modularización y Componentización
 */

import { getActivePayrollSettings, getActiveDayHours } from '../features/payroll/ActivePayrollSettings.js';
import { state, stateManager, calculateStats, toFiniteNumber } from '../core/AppState.js';
import { shellIcon } from './IconSystem.js';
import { entityInScope, peekEntityScope } from '../features/projects/ProjectContext.js';
import { formatDateShort, getDateKey, wasEmployeeActiveInRange, wasEmployeeActiveOnDate, isEmployeeVisibleOnDate, parseDate, isDayHoliday, getWeekRangeText, getPeriodRangeText, DateUtils } from '../utils/DateUtils.js';
import { ScrollService } from '../services/ScrollService.js';
import { componentMemo } from '../utils/MemoCache.js';
import { EmptyState } from '../components/EmptyState.js';
import { escapeHTML, escapeAttr } from '../utils/Sanitize.js'; // REQ-R1B-02
import { normalizeRegularHoursPerDay, resolveDailyTargetHours } from '../utils/AttendanceHours.js';
import {
    renderPositionIconSvg,
    resolveLeaderIcon,
    resolvePositionIcon,
    safePositionColor
} from '../features/employees/PositionVisuals.js';
import {
    createAttendanceCardMetricsCache,
    prepareCardMetricsContext,
    formatAttendanceDecimal,
    formatAttendanceDayNumber,
    formatAttendanceDeficit
} from '../features/attendance/AttendanceCardMetrics.js';
import { resolvePayrollCycle } from '../features/payroll/PayrollPeriod.js';
import { resolveWorkRestDayFactor } from '../features/payroll/PayrollFactors.js';
import { EmployeeAvatar } from './components/EmployeeAvatar.js';

/**
 * Factor de día libre que muestra la tarjeta: el mismo cálculo que la nómina,
 * con el equipo registrado para ese día (no el líder actual del empleado).
 */
function workRestDayFactor(employee, position, record) {
    const captured = position && record?.positionAssignments?.[position.id];
    const terms = position && (captured || employee?.positionAssignments?.[position.id])
        ? resolveEmployeePositionTerms(employee, position, { ...record, date: record?.date || getDateKey(state.selectedDate) },
            { settings: state.settings, leaders: state.leaders || [] })
        : null;
    return resolveWorkRestDayFactor(position, terms, state.leaders || [], state.settings);
}

// Componentes y utilerías locales
// NOTA: Este archivo ahora importa explícitamente 'state', 'icons', y utilidades de fecha.

// ============================================
// 🎯 EVENT DELEGATION (data-action)
// ============================================
const _ACTION_MAP = {
    'toggle-attendance-virtual': () => virtualAttendance.toggle(),
    'change-date': (delta) => window.changeDate?.(parseFloat(delta)),
    'change-period-page': (delta) => window.changePeriodPage?.(parseInt(delta, 10)),
    'change-view-mode': (mode) => window.changeViewMode?.(mode),
    'go-to-today': () => window.goToToday?.(),
    'toggle-date-picker': (mode, _el, e) => { e?.stopPropagation(); window.toggleDatePicker?.(mode); },
    'toggle-holiday': () => window.toggleHoliday?.(),
    'change-base-hours': (delta) => window.changeBaseHours?.(parseFloat(delta)),
    'set-employee-filter': (val) => window.setEmployeeFilter?.(val === 'null' ? null : val),
    'set-position-filter': (id) => window.setPositionFilter?.(id),
    'set-search-filter': (_, el) => window.setSearchFilter?.(el.value),
    'set-leader-filter': (id, el) => window.setLeaderFilter?.(id ?? el?.value),
    'toggle-filters': () => window.toggleFilters?.(),
    'open-filter-catalog': (mode) => window.openAttendanceFilterCatalog?.(mode),
    'close-filter-catalog': () => window.closeAttendanceFilterCatalog?.(),
    'clear-search-filter': () => window.setSearchFilter?.(''),
    'view-employee-details': (id) => window.viewAttendanceEmployee?.(id),
    'open-advanced-attendance': (id, _el, e) => { e?.stopPropagation(); window.openAdvancedAttendance?.(id); },
    'handle-week-check': (_, el, e) => { e?.stopPropagation(); window.handleWeekCheck?.(el.dataset.empId, el.dataset.dateKey, e, el); },
    'toggle-week-position': (_, el, e) => { e?.stopPropagation(); window.toggleWeekPosition?.(el.dataset.empId, el.dataset.posId, el.dataset.dateKey); },
    'change-week-span': (val) => window.changeAttendanceWeekSpan?.(val),
    'toggle-legend': () => window.toggleLegend?.(),
    'toggle-weather': () => window.toggleWeatherExpanded?.(),
    'toggle-position': (_, el) => window.togglePosition?.(el.dataset.empId, el.dataset.posId),
    'select-temp-position': (_, el, e) => { e?.stopPropagation(); window.selectTempPosition?.(el.dataset.empId, el.dataset.posId); },
    'handle-checkbox-click': (_, el, e) => window.handleCheckboxClick?.(e, el.dataset.empId),
    'mark-visible-present': () => window.markVisibleEmployeesPresent?.(),
    'clear-visible-attendance': () => window.clearVisibleAttendance?.(),
    'open-mini-attendance-import': () => window.openMiniAttendanceImport?.(),
    'open-revisiones-attendance-import': () => window.openRevisionesAttendanceImport?.()
};

function _handleAttendanceClick(e) {
    if (e.target.closest('.calendar-picker')) return;
    const target = e.target.closest('[data-att-action]');
    if (!target) return;
    const action = target.dataset.attAction;
    if (action === 'set-search-filter') return;
    if ((action === 'set-leader-filter' || action === 'set-position-filter') && target.tagName === 'SELECT') return;
    const handler = Object.hasOwn(_ACTION_MAP, action) ? _ACTION_MAP[action] : null;
    if (!handler) return;
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    handler(arg, target, e);
}

function _handleAttendanceInput(e) {
    const target = e.target.closest('[data-att-action]');
    if (!target || target.dataset.attAction !== 'set-search-filter') return;
    _ACTION_MAP['set-search-filter']?.(null, target, e);
}

function _handleAttendanceChange(e) {
    const target = e.target.closest('[data-att-action]');
    if (!target) return;
    const action = target.dataset.attAction;
    if (action !== 'set-leader-filter' && action !== 'set-position-filter') return;
    _ACTION_MAP[action]?.(target.value, target, e);
}

function _handleAttendanceKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.calendar-picker')) return;
    const target = e.target.closest('[data-att-action]');
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'A') return;
    if (target.getAttribute('role') !== 'button') return;
    e.preventDefault();
    _handleAttendanceClick(e);
}

let _attendanceDelegationAttached = false;
export function attachAttendanceDelegation() {
    if (_attendanceDelegationAttached) return;
    document.addEventListener('click', _handleAttendanceClick);
    document.addEventListener('input', _handleAttendanceInput);
    document.addEventListener('change', _handleAttendanceChange);
    document.addEventListener('keydown', _handleAttendanceKeydown);
    _attendanceDelegationAttached = true;
}
attachAttendanceDelegation();

// --------------------------------------------------------------------------
// 📅 COMPONENTE: DateControlsCompact
// --------------------------------------------------------------------------
export function shouldShowCompactDayControls({ stepperBottom, headerBottom }) {
    return Number.isFinite(stepperBottom) && stepperBottom <= headerBottom;
}

// Laboratorio 4.7.6. Los dígitos conservan su texto y el separador decimal real.
function controlText(value) {
    return String(value).split(/(\s+)/).map(word => {
        if (!word.trim()) return word;
        if (!/^\d/.test(word)) return '<span class="att-word">' + escapeHTML(word) + '</span>';
        const digits = Array.from(word, char => /\d/.test(char)
            ? '<span class="att-digit">' + char + '</span>' : escapeHTML(char));
        return '<span class="att-number">' + digits.join('') + '</span>';
    }).join('');
}

function previousHourDigits(previous, next) {
    const [whole, fraction = '0'] = String(previous).split('.');
    const [target, decimals] = String(next).split('.');
    const aligned = whole.padStart(target.length).slice(-target.length);
    return decimals ? aligned + fraction : aligned;
}

const rollingParts = new WeakMap();
function rollControl(element, direction, previous = '') {
    if (!direction || !element?.animate) return;
    const parts = element.querySelectorAll('.att-digit, .att-word');
    parts.forEach((part, index) => {
        const vertical = part.classList.contains('att-digit');
        const axis = vertical ? 'translateY' : 'translateX';
        const shift = distance => axis + '(' + direction * distance + '%)';
        // Consultar getAnimations tras cada cambio de estilo fuerza el layout.
        rollingParts.get(part)?.cancel();
        const oldDigit = previous[index]?.trim();
        if (oldDigit) part.dataset.previous = oldDigit;
        else delete part.dataset.previous;
        part.toggleAttribute('data-down', !!oldDigit && direction < 0);
        const motion = part.animate([
            { transform: shift(vertical ? 100 : 28), opacity: oldDigit ? 1 : 0 },
            { transform: shift(vertical ? -9 : -4), opacity: 1, offset: 0.72 },
            { transform: shift(0), opacity: 1 }
        ], { duration: previous ? 320 : 160, delay: previous ? index * 15 : 0, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' });
        rollingParts.set(part, motion);
        motion.addEventListener('finish', () => {
            if (rollingParts.get(part) !== motion) return;
            rollingParts.delete(part);
            delete part.dataset.previous;
            part.removeAttribute('data-down');
        }, { once: true });
    });
}

let previousControls;
function animateAttendanceControls() {
    const prior = previousControls;
    previousControls = undefined;
    if (state.activeTab !== 'attendance' || !state.selectedDate) return;
    const root = document.querySelector('.date-controls-compact.visible') || document.querySelector('.attendance-toolbar');
    if (!root) return;
    const hours = root.querySelector('.att-stepper-value');
    const day = getDateKey(state.selectedDate);
    const value = parseFloat(hours?.textContent);
    previousControls = { day, value, mode: state.viewMode };
    if (!prior || prior.mode !== state.viewMode || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    rollControl(root.querySelector('.att-date-value'), day.localeCompare(prior.day));
    if (Number.isFinite(value) && Number.isFinite(prior.value) && value !== prior.value) {
        rollControl(hours, Math.sign(value - prior.value), previousHourDigits(prior.value, value));
    }
}

export function DateControlsCompact() {
    const isWeek = state.viewMode === 'week';
    const periodInfo = isWeek ? getPeriodViewDates(state.selectedDate) : null;
    const dateText = isWeek
        ? (periodInfo?.isPeriodSubdivision
            ? `${getPeriodRangeText(periodInfo.periodStart, periodInfo.periodEnd)} (Sem ${periodInfo.subdivisionIndex + 1}/${periodInfo.totalSubdivisions})`
            : (periodInfo && periodInfo.dates.length > 7 ? getPeriodRangeText(periodInfo.periodStart, periodInfo.periodEnd) : getWeekRangeText(state.selectedDate)))
        : formatDateShort(state.selectedDate);

    const showPicker = state.showDatePicker && (state.datePickerTarget || 'full') === 'compact';
    const isVisible = state.isScrolled && state.activeTab === 'attendance';

    // Extraer lógica de DatePicker (Antes era ternario anidado)
    const datePickerHTML = (showPicker && typeof window.DatePicker === 'function')
        ? window.DatePicker()
        : '';

    const classes = [
        'date-controls-compact',
        isVisible ? 'visible' : '',
        showPicker ? 'date-picker-open' : '',
        isWeek ? 'at-bottom' : ''
    ].filter(Boolean).join(' ');

    const isToday = getDateKey(new Date()) === getDateKey(state.selectedDate);
    const dayHours = getDayHours(state.selectedDate);
    const regularHoursPerDay = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
    const hourTone = dayHours > regularHoursPerDay ? 'is-above' : dayHours < regularHoursPerDay ? 'is-below' : 'is-base';

    return `
            <div class="${classes}">
                <div class="attendance-floating-date">
                    <div class="pill-nav">
                        <button class="pill-btn" type="button" data-att-action="change-date" data-value="-1" aria-label="Fecha anterior">
                            ${shellIcon('chevron-left', { size: 18 })}
                        </button>

                        <div class="att-date-picker-anchor"><button type="button" class="att-pill-display ${isToday ? 'is-today' : ''} pill-display" data-att-action="toggle-date-picker" data-value="compact">
                            ${shellIcon('calendar', { size: 14 })}
                            <span class="att-date-value ${isToday ? 'is-today' : ''}">${controlText(dateText)}</span>
                        </button>
                            ${datePickerHTML}</div>

                        <button class="pill-btn" type="button" data-att-action="change-date" data-value="1" aria-label="Fecha siguiente">
                            ${shellIcon('chevron-right', { size: 18 })}
                        </button>
                    </div>
                </div>
                ${isWeek ? '' : `
                    <div class="attendance-floating-hours" aria-label="Horas a asignar para este día">
                        <div class="stepper-container" title="Horas a asignar para este día">
                            <button class="stepper-btn" type="button" data-att-action="change-base-hours" data-value="-0.5" aria-label="Reducir horas">−</button>
                            <div class="att-stepper-value ${hourTone} stepper-value">${controlText(dayHours + 'h')}</div>
                            <button class="stepper-btn" type="button" data-att-action="change-base-hours" data-value="0.5" aria-label="Aumentar horas">+</button>
                        </div>
                    </div>
                `}
            </div>
        `;
}

/**
 * 👤 Divide el nombre completo del empleado en primer nombre y primer apellido
 * para visualización vertical compacta en móviles.
 */
export function formatSplitName(fullName) {
    if (!fullName) return '';
    const parts = fullName.trim().split(/\s+/);
    if (parts.length <= 1) return escapeHTML(fullName);

    const first = escapeHTML(parts[0]);
    const commonMiddleNames = ['jose', 'josé', 'maria', 'maría', 'carlos', 'luis', 'antonio', 'manuel', 'francisco', 'juan', 'altagracia', 'alexander', 'miguel', 'angel', 'ángel', 'david', 'eduardo', 'rafael', 'ramon', 'ramón', 'alberto', 'jesus', 'jesús'];

    if (parts.length >= 3 && commonMiddleNames.includes(parts[1].toLowerCase())) {
        return `<div class="name-line-1">${first}</div><div class="name-line-2">${escapeHTML(parts[2])}</div>`;
    }

    return `<div class="name-line-1">${first}</div><div class="name-line-2">${escapeHTML(parts[1])}</div>`;
}

/**
 * 🕒 Obtener horas configuradas para un día específico
 */
export function getDayHours(date) {
    const key = getDateKey(date);
    return resolveDailyTargetHours(key, getActiveDayHours(state), getActivePayrollSettings(state).regularHoursPerDay);
}

/**
 * 🎨 Determinar el color del checkbox basado en el estado
 */
export function getCheckColor(att, date) {
    if (!att || !att.present) return 'check-empty';
    // Multi-posición (MORADO)
    if (att.positionHours && att.positionHours.length > 1) {
        return 'check-multiposition';
    }
    // Día festivo (DORADO)
    if (isDayHoliday(date, getActivePayrollSettings(state).holidays)) return 'check-holiday';

    // Horas trabajadas vs Configuración Global General
    const hours = toFiniteNumber(att.hoursWorked);
    const regular = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
    const tolerance = 0.1;

    if (hours > regular + tolerance) return 'check-overtime';
    if (hours < regular - tolerance) return 'check-undertime';
    return 'check-regular';
}

function ViewModeSelector() {
    //   <!-- 1. NIVEL SUPERIOR: Selector de Vista -->
    return `

            <div class="att-mode-center view-mode-container">
                <div class="att-mode-segment segmented-control">
                    <button class="segmented-item ${state.viewMode === 'day' ? 'active' : ''}" type="button" data-att-action="change-view-mode" data-value="day">${dayLabel}</button>
                    <button class="segmented-item ${state.viewMode === 'week' ? 'active' : ''}" type="button" data-att-action="change-view-mode" data-value="week">${weekLabel}</button>
                </div>
            </div>
        `;
}
function navPillSelectorDeFecha(isToday, displayText, datePickerHTML) {
    //<!-- 2. NIVEL MEDIO: Nav Pill (Fecha) -->
    const iconoCalendario = shellIcon('calendar', { size: 18 });
    const flechaDerecha = shellIcon('chevron-right');
    const flechaIzquierda = shellIcon('chevron-left');

    return `<div class="att-date-nav pill-nav">
                <button class="pill-btn" type="button" data-att-action="change-date" data-value="-1" aria-label="Fecha anterior">${flechaIzquierda}</button>
                <div class="att-date-picker-anchor"><button type="button" class="att-pill-display ${isToday ? 'is-today' : ''} pill-display" data-att-action="toggle-date-picker" data-value="full">
                    ${iconoCalendario}
                    <span class="att-date-value ${isToday ? 'is-today' : ''}">${controlText(displayText)}</span>
                </button>
                    ${datePickerHTML}</div>
                <button class="pill-btn" type="button" data-att-action="change-date" data-value="1" aria-label="Fecha siguiente">${flechaDerecha}</button>
            </div>`
}
//            <!-- 3. NIVEL INFERIOR: Controles Equilibrados -->

function ControlesAsistenciaFeriado(isHoliday) {
    //    <!-- Seccion Feriado (Izquierda - 1fr) -->
    let title, icono, clase = "";

    if (isHoliday) {
        title = "Día Feriado";
        icono = "palmtree";
        clase = "active";

    } else {
        title = "Día Laboral";
        icono = "briefcase";
    }
    return `
             <div class="view-controls-row">
                <div class="control-section side-control">
                    <div class="control-section-label">Feriado</div>
                    <button type="button" class="holiday-control ${clase}" data-att-action="toggle-holiday" aria-pressed="${String(isHoliday)}" title="${title}">
                        <span class="holiday-icon-box">
                            ${shellIcon(icono, { size: 20 })}
                        </span>
                        <span class="switch-toggle">
                            <span class="switch-handle"></span>
                        </span>
                    </button>
                </div>`
}
function ControlesAsistenciaHorasBase(hourTone, dayHours, dates) {
    const weekly = state.viewMode === 'week';
    const range = weekly ? getPeriodRangeText(dates[0], dates[dates.length - 1]) : '';
    const title = weekly ? `Horas a asignar: ${range}` : 'Horas a asignar para este día';
    const mixed = weekly && dates.some(date => getDayHours(date) !== dayHours);
    return `
                <div class="control-section center-control">
                    <div class="control-section-label">Horas a Asignar</div>
                    <div class="stepper-container" title="${escapeHTML(title)}">
                        <button class="stepper-btn" type="button" data-att-action="change-base-hours" data-value="-0.5" aria-label="Reducir horas">-</button>
                        <div class="att-stepper-value ${hourTone} stepper-value">${mixed ? 'Varían' : controlText(dayHours + 'h')}</div>
                        <button class="stepper-btn" type="button" data-att-action="change-base-hours" data-value="0.5" aria-label="Aumentar horas">+</button>
                    </div>
                    ${weekly ? `<span class="attendance-base-hours-range">${escapeHTML(range)}</span>` : ''}
                </div>`
}
function ControlesAsistenciaHoy(isToday) {
    //    <!-- Seccion Hoy (Derecha - 1fr) -->

    return ` <div class="control-section side-control">
                 <div class="control-section-label">Navegación</div>
                <button class="att-today-button ${isToday ? 'is-today' : ''} btn-today-nav" type="button" data-att-action="go-to-today" title="Ir a hoy" aria-label="Ir a hoy">
                     ${shellIcon('target', { size: 18 })}
                      <span class="att-today-label ${isToday ? 'is-today' : ''}">Hoy</span>
                </button>
             </div>`
}


/**
 * 📅 COMPONENTE: DateControls (Estándar)
 */
function renderAttendanceModeSelector() {
    return `
            <!-- 1. NIVEL SUPERIOR: Selector de Vista y Alcance -->
            <div class="att-mode-stack view-mode-container">
                <div class="att-mode-segment segmented-control">
                    <button class="segmented-item ${state.viewMode === 'day' ? 'active' : ''}" type="button" data-att-action="change-view-mode" data-value="day">Día</button>
                    <button class="segmented-item ${state.viewMode === 'week' ? 'active' : ''}" type="button" data-att-action="change-view-mode" data-value="week">Semana</button>
                </div>
                ${state.viewMode === 'week' ? `
                    <!-- Desktop selector (≥1024px) -->
                    <div class="att-span-selector week-span-selector week-span-desktop segmented-control" title="Alcance de semanas a mostrar">
                        <button class="segmented-item ${(state.attendanceWeekSpan === '1' || state.attendanceWeekSpan === 1) ? 'active' : ''}" type="button" data-att-action="change-week-span" data-value="1">1 sem</button>
                        <button class="segmented-item ${(state.attendanceWeekSpan === '2' || state.attendanceWeekSpan === 2) ? 'active' : ''}" type="button" data-att-action="change-week-span" data-value="2">2 sem</button>
                        <button class="segmented-item ${(state.attendanceWeekSpan === '3' || state.attendanceWeekSpan === 3) ? 'active' : ''}" type="button" data-att-action="change-week-span" data-value="3">3 sem</button>
                        <button class="segmented-item ${(!state.attendanceWeekSpan || state.attendanceWeekSpan === 'period') ? 'active' : ''}" type="button" data-att-action="change-week-span" data-value="period">Período</button>
                    </div>

                    <!-- Mobile selector (<1024px) -->
                    <div class="att-span-selector week-span-selector week-span-mobile segmented-control" title="Alcance de semanas a mostrar">
                        <button class="segmented-item ${(state.attendanceWeekSpan === '1' || state.attendanceWeekSpan === 1) ? 'active' : ''}" type="button" data-att-action="change-week-span" data-value="1">1 sem</button>
                        <button class="segmented-item ${(!state.attendanceWeekSpan || state.attendanceWeekSpan === 'period' || state.attendanceWeekSpan === '2' || state.attendanceWeekSpan === 2 || state.attendanceWeekSpan === '3' || state.attendanceWeekSpan === 3) ? 'active' : ''}" type="button" data-att-action="change-week-span" data-value="period">1 sem de período</button>
                    </div>
                ` : ''}
            </div>

    `;
}

export function DateControls() {
    const isHoliday = isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays);
    const dayHours = getDayHours(state.selectedDate);
    const periodInfo = state.viewMode === 'week' ? getPeriodViewDates(state.selectedDate) : null;
    const displayText = state.viewMode === 'week'
        ? (periodInfo?.isPeriodSubdivision
            ? `${getPeriodRangeText(periodInfo.periodStart, periodInfo.periodEnd)} (Sem ${periodInfo.subdivisionIndex + 1}/${periodInfo.totalSubdivisions})`
            : (periodInfo && periodInfo.dates.length > 7 ? getPeriodRangeText(periodInfo.periodStart, periodInfo.periodEnd) : getWeekRangeText(state.selectedDate)))
        : formatDateShort(state.selectedDate);

    // Semántica de colores en horas (Refactorizado de operador ternario anidado)
    const regularHoursPerDay = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
    const hourTone = dayHours > regularHoursPerDay ? 'is-above' : dayHours < regularHoursPerDay ? 'is-below' : 'is-base';

    // Seccion Hoy (Derecha - 1fr)
    const isToday = getDateKey(new Date()) === getDateKey(state.selectedDate);

    // Extraer lógica de DatePicker (Antes era ternario anidado)
    const showPicker = state.showDatePicker && (state.datePickerTarget || 'full') === 'full';
    const datePickerHTML = (showPicker && typeof window.DatePicker === 'function')
        ? window.DatePicker('full')
        : '';

    return `
        <div class="att-attendance-toolbar attendance-toolbar glass-effect ${showPicker ? 'date-picker-open' : ''}">

            ${renderAttendanceModeSelector()}

            <!-- 2. NIVEL MEDIO: Nav Pill (Fecha) -->
                ${navPillSelectorDeFecha(isToday, displayText, datePickerHTML)}

            <!-- 3. NIVEL INFERIOR: Controles Equilibrados -->
                ${ControlesAsistenciaFeriado(isHoliday)}

                <!-- Seccion Horas Base (Centro - Auto) -->
                ${ControlesAsistenciaHorasBase(hourTone, dayHours, getAttendanceBaseHourDates(state.selectedDate, periodInfo))}

                <!-- Seccion Hoy (Derecha - 1fr) -->
                ${ControlesAsistenciaHoy(isToday)}
            </div>
        </div>`;
}

// El componente ahora usa getWeekRangeText importado de DateUtils

/**
 * 🦴 Renderiza esqueletos de carga para una mejor percepción de velocidad.
 */
export function renderSkeleton(count = 5) {
    return Array(count).fill(0).map(() => `
        <div class="skeleton skeleton-item"></div>
    `).join('');
}

/**
 * 📊 Grid de Estadísticas (Presentes, Ausentes, Horas, Extras)
 */

function statCard(f, nombreID, nombre, icon, stats, filtro) {
    const filterVal = filtro || 'null';
    return `<button type="button" class="stat-item ${f === nombreID ? 'active' : ''}" data-att-action="set-employee-filter" data-value="${escapeAttr(filterVal)}" aria-pressed="${String(f === nombreID)}">
        <span class="stat-icon">${icon}</span>
        <span class="stat-value" data-att-counter>${escapeHTML(String(stats === '' || stats === null || stats === undefined ? 0 : stats))}</span>
        <span class="stat-label">${nombre}</span>
    </button>`
}
function statCard_clock(f, nombreID, nombre, icon, stats, filtro) {
    const filterVal = filtro || 'null';
    return `<button type="button" class="stat-item ${f === nombreID ? 'active' : ''}" data-att-action="set-employee-filter" data-value="${escapeAttr(filterVal)}" aria-pressed="${String(f === nombreID)}">
        <span class="stat-icon">${icon}</span>
        <span class="stat-value-clock" data-att-counter>${escapeHTML(String(stats === '' || stats === null || stats === undefined ? 0 : stats))}</span>
        <span class="stat-label">${nombre}</span>
    </button>`
}

export function StatsGrid(employees = getFilteredEmployeesForDay({ includeStatus: false })) {
    const stats = calculateStats(employees);
    const f = state.employeeFilter;
    const filterNames = {
        present: 'Mostrando solo PRESENTES',
        absent: 'Mostrando solo AUSENTES',
        overtime: 'Mostrando solo con EXTRAS'
    };
    const activeFilterText = Object.hasOwn(filterNames, f) ? filterNames[f] : '';
    return `<div id="day-stats" class="stats-combined"><div class="stats-row">

             ${statCard(f, 'present', 'Presente', shellIcon('check'), stats.present, 'present')}
             ${statCard(f, 'absent', 'Ausentes', shellIcon('close'), stats.absent, 'absent')}
             ${statCard_clock(f, 'time', 'Horas', shellIcon('clock'), stats.totalHours, '')}
             ${statCard(f, 'overtime', 'Extras', shellIcon('bolt'), stats.overtimeHours, 'overtime')}


            </div>${activeFilterText ? `<div class="filter-status-notification">
                <span class="att-filter-status-text filter-status-text">${shellIcon('filter', { size: 14 })} ${activeFilterText}</span>
                <button type="button" data-att-action="set-employee-filter" data-value="null" class="att-reset-filter view-btn" aria-label="Limpiar filtro">${shellIcon('close', { size: 12 })} Limpiar</button>
            </div>` : ''}</div>`;
}

/**
 * 🌤️ Weather bar — replaces the legacy "Leyenda de Colores" surface.
 *
 * Delegates to window.WeatherBar so this UI file stays decoupled from the
 * weather feature module (the legacy bridge pattern used across the app).
 * Returns an empty string if the weather module is not wired up — safe.
 *
 * The exported name is kept as Legend() because callers (e.g. app.js render
 * pipeline) still import this symbol. Inside, what it produces is now a
 * weather strip, not a color legend.
 */
export function Legend() {
    if (typeof window !== 'undefined' && typeof window.WeatherBar === 'function') {
        return window.WeatherBar();
    }
    return '';
}

/**
 * 🎯 Catálogo visual compartido de filtros por profesión o líder
 */
function getAttendanceFilterCatalog() {
    const allActivePositions = state.positions.filter(p => p.active);
    const seenNames = new Set();
    const activePositions = allActivePositions.filter(position => {
        const normalizedName = String(position.name || '').trim().toLocaleLowerCase('es');
        if (seenNames.has(normalizedName)) return false;
        seenNames.add(normalizedName);
        return true;
    }).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    // F1.5: los contadores del catálogo respetan el alcance de proyecto activo.
    const scopeForCatalog = peekEntityScope();
    const activeLeaders = state.leaders
        .filter(leader => leader.active && entityInScope(leader, scopeForCatalog))
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const activeEmployees = state.employees.filter(employee =>
        wasEmployeeActiveOnDate(employee, state.selectedDate)
        && entityInScope(employee, scopeForCatalog)
    );
    const mode = state.attendanceFilterCatalog === 'leaders' ? 'leaders' : 'positions';

    const positionCounts = new Map();
    activePositions.forEach(position => {
        const matchingIds = new Set(allActivePositions
            .filter(candidate => candidate.name === position.name)
            .map(candidate => candidate.id));
        positionCounts.set(position.id, activeEmployees.filter(employee =>
            employee.positions?.some(positionId => matchingIds.has(positionId))
        ).length);
    });

    const leaderCounts = new Map();
    activeLeaders.forEach(leader => {
        leaderCounts.set(leader.id, activeEmployees.filter(employee =>
            employee.positions?.some(positionId => String(effectivePositionLeaderId(employee, state.positions.find(position => String(position.id) === String(positionId)))) === String(leader.id))
        ).length);
    });

    return { activePositions, activeLeaders, mode, positionCounts, leaderCounts, employeeCount: activeEmployees.length };
}

function renderAttendanceFilterCards({ mode, activeLeaders, activePositions, leaderCounts, positionCounts, currentFilter }) {
    const cards = mode === 'leaders'
        ? activeLeaders.map(leader => {
            const selected = currentFilter === leader.id;
            return `
                <button class="att-filter-accent attendance-filter-card ${selected ? 'is-selected' : ''}"
                        type="button"
                        data-att-action="set-leader-filter"
                        data-id="${escapeHTML(leader.id)}"

                        aria-pressed="${selected}">
                    <span class="attendance-filter-card-icon">
                        ${renderPositionIconSvg(resolveLeaderIcon(leader), { size: 23 })}
                    </span>
                    <span class="attendance-filter-card-copy">
                        <strong>${escapeHTML(leader.name)}</strong>
                        <small>${escapeHTML(leader.number || 'Líder')}</small>
                    </span>
                    <span class="attendance-filter-card-count">${leaderCounts.get(leader.id) || 0}</span>
                </button>
            `;
        }).join('')
        : activePositions.map(position => {
            const selected = currentFilter === position.id;
            const color = safePositionColor(position.color);
            return `
                <button class="att-filter-accent attendance-filter-card ${selected ? 'is-selected' : ''}"
                        type="button"
                        data-att-action="set-position-filter"
                        data-id="${escapeHTML(position.id)}"
                        data-position-color="${color}"
                        aria-pressed="${selected}">
                    <span class="attendance-filter-card-icon">
                        ${renderPositionIconSvg(resolvePositionIcon(position), { size: 23 })}
                    </span>
                    <span class="attendance-filter-card-copy">
                        <strong>${escapeHTML(position.name)}</strong>
                        <small>Profesión</small>
                    </span>
                    <span class="attendance-filter-card-count">${positionCounts.get(position.id) || 0}</span>
                </button>
            `;
        }).join('');

    return cards;
}

export function PositionFilters() {
    if (!state.showFilters) return '';

    const { activePositions, activeLeaders, mode, positionCounts, leaderCounts, employeeCount } = getAttendanceFilterCatalog();
    const currentFilter = mode === 'leaders'
        ? (state.filters.leaderId || 'all')
        : (state.filters.position || 'all');
    const cards = renderAttendanceFilterCards({ mode, activeLeaders, activePositions, leaderCounts, positionCounts, currentFilter });

    const allSelected = currentFilter === 'all';
    const action = mode === 'leaders' ? 'set-leader-filter' : 'set-position-filter';
    const emptyMessage = mode === 'leaders'
        ? 'No hay líderes activos para mostrar.'
        : 'No hay profesiones activas para mostrar.';

    return `
        <section class="attendance-filter-panel" aria-label="Filtros visuales de asistencia">
            <header class="attendance-filter-panel-header">
                <div>
                    <span class="attendance-filter-panel-eyebrow">Explorar filtros</span>
                    <h3>Filtrar por ${mode === 'leaders' ? 'líderes' : 'profesiones'}</h3>
                </div>
                <button type="button"
                        class="attendance-filter-panel-close"
                        data-att-action="close-filter-catalog"
                        aria-label="Cerrar filtros">
                    ${shellIcon('close', { size: 17 })}
                </button>
            </header>
            <div class="position-filters-grid">
                <button class="att-filter-accent attendance-filter-card attendance-filter-card-all ${allSelected ? 'is-selected' : ''}"
                        type="button"
                        data-att-action="${action}"
                        data-id="all"

                        aria-pressed="${allSelected}">
                    <span class="attendance-filter-card-icon">
                        ${shellIcon(mode === 'leaders' ? 'personnel' : 'briefcase', { size: 22 })}
                    </span>
                    <span class="attendance-filter-card-copy">
                        <strong>${mode === 'leaders' ? 'Todos los líderes' : 'Todas las profesiones'}</strong>
                        <small>Sin filtrar</small>
                    </span>
                    <span class="attendance-filter-card-count">${employeeCount}</span>
                </button>
                ${cards || `<p class="attendance-filter-empty">${emptyMessage}</p>`}
            </div>
        </section>
    `;
}

export function usesAttendanceDetailPanel(viewportWidth) {
    return Number(viewportWidth) >= 1024;
}

export function AttendanceDetailAvatar(employee) {
    return `<div class="attendance-detail-avatar" data-attendance-detail-avatar>
        ${EmployeeAvatar(employee, { variant: 'default' })}
    </div>`;
}

export function getEffectiveAttendanceDetailEmployeeId() {
    const selectedId = state.selectedDetailEmployeeId;
    if (selectedId && state.employees.some(employee => employee.id === selectedId)) {
        return selectedId;
    }

    return state.employees.find(employee => employee.active !== false)?.id
        || state.employees[0]?.id
        || null;
}

export function getAttendanceWatermarkPositions(
    emp,
    attendance,
    positions = state.positions,
    { allowAbsent = false } = {}
) {
    if (!attendance?.present && !allowAbsent) return [];

    const positionHours = Array.isArray(attendance?.positionHours)
        ? attendance.positionHours
        : [];
    const usesMultiplePositions = attendance?.present
        && (attendance.multiPosition || positionHours.length > 1);
    const positionIds = usesMultiplePositions
        ? positionHours.map(item => item?.positionId)
        : [attendance?.selectedPosition || emp.positions?.[0] || emp.positionId];

    return [...new Set(positionIds.filter(Boolean))]
        .map(positionId => positions.find(position => position.id === positionId))
        .filter(Boolean);
}

export function getAttendanceWatermarkModel(emp, attendance, positions = state.positions) {
    const enabled = state.settings?.attendancePositionWatermarks !== false;
    const visibility = state.settings?.attendanceWatermarkVisibility === 'always'
        ? 'always'
        : 'present';
    const content = state.settings?.attendanceWatermarkContent === 'number'
        ? 'number'
        : 'position';
    const visible = enabled && (visibility === 'always' || attendance?.present === true);

    if (!visible) {
        return { visible: false, visibility, content, positions: [], fingerprint: 'hidden' };
    }

    if (content === 'number') {
        const number = String(emp.number ?? '').trim();
        return {
            visible: !!number,
            visibility,
            content,
            number,
            positions: [],
            fingerprint: number ? `${visibility}:number:${number}` : 'hidden'
        };
    }

    const resolvedPositions = getAttendanceWatermarkPositions(
        emp,
        attendance,
        positions,
        { allowAbsent: visibility === 'always' }
    );
    const positionFingerprint = resolvedPositions
        .map(position => `${position.id}:${position.updatedAt || 0}:${position.icon || ''}:${position.color || ''}`)
        .join('|');
    return {
        visible: resolvedPositions.length > 0,
        visibility,
        content,
        positions: resolvedPositions,
        fingerprint: positionFingerprint
            ? `${visibility}:position:${positionFingerprint}`
            : 'hidden'
    };
}

function renderAttendanceWatermark(model) {
    if (!model?.visible) return '';

    if (model.content === 'number') {
        return `
            <div class="attendance-watermarks is-number" aria-hidden="true">
                <span>${escapeHTML(model.number)}</span>
            </div>
        `;
    }

    const visiblePositions = model.positions.slice(0, 3);
    const hiddenCount = Math.max(0, model.positions.length - visiblePositions.length);

    return `
        <div class="attendance-watermarks is-position has-${visiblePositions.length}" aria-hidden="true">
            ${visiblePositions.map(position => `
                <span class="att-watermark" data-position-color="${safePositionColor(position.color)}">
                    ${renderPositionIconSvg(resolvePositionIcon(position), { size: 112 })}
                </span>
            `).join('')}
            ${hiddenCount ? `<small>+${hiddenCount}</small>` : ''}
        </div>
    `;
}

/**
 * 🔍 Barra de Búsqueda con Filtro de Líder
 */
function renderAttendanceWeekDateNav() {
    const periodInfo = getPeriodViewDates(state.selectedDate);
    const dateText = periodInfo?.isPeriodSubdivision
        ? `${getPeriodRangeText(periodInfo.periodStart, periodInfo.periodEnd)} (Sem ${periodInfo.subdivisionIndex + 1}/${periodInfo.totalSubdivisions})`
        : ((periodInfo && periodInfo.dates.length > 7)
            ? getPeriodRangeText(periodInfo.periodStart, periodInfo.periodEnd)
            : getWeekRangeText(state.selectedDate));
    const isToday = getDateKey(new Date()) === getDateKey(state.selectedDate);
    const showPicker = state.showDatePicker && (state.datePickerTarget || 'full') === 'compact';
    const datePickerHTML = (showPicker && typeof window.DatePicker === 'function')
        ? window.DatePicker('compact')
        : '';

    return `
        <div class="attendance-toolbar-date-nav" aria-label="Navegación de fechas">
            <button class="pill-btn toolbar-pill-arrow" type="button" data-att-action="change-date" data-value="-1" aria-label="Período anterior" title="Período anterior">
                ${shellIcon('chevron-left', { size: 16 })}
            </button>
            <div class="att-date-picker-anchor"><button type="button" class="att-pill-display ${isToday ? 'is-today' : ''} pill-display toolbar-pill-display" data-att-action="toggle-date-picker" data-value="compact" title="Cambiar fecha o período">
                ${shellIcon('calendar', { size: 14 })}
                <span class="att-date-value ${isToday ? 'is-today' : ''}">${dateText}</span>
            </button>
                ${datePickerHTML}</div>
            <button class="pill-btn toolbar-pill-arrow" type="button" data-att-action="change-date" data-value="1" aria-label="Período siguiente" title="Período siguiente">
                ${shellIcon('chevron-right', { size: 16 })}
            </button>
        </div>
    `;
}

export function SearchBar() {
    const searchValue = state.filters.search || '';
    const leaderFilter = state.filters.leaderId || 'all';
    const positionFilter = state.filters.position || 'all';
    const openMode = state.showFilters
        ? (state.attendanceFilterCatalog === 'leaders' ? 'leaders' : 'positions')
        : '';

    const isWeek = state.viewMode === 'week';
    const dateNavPillHTML = isWeek ? renderAttendanceWeekDateNav() : '';

    return `
        <div class="search-wrapper" ${isWeek ? 'data-has-date-nav="true"' : ''}>
            <div class="search-input-group attendance-search-group">
                <input type="text"
                       id="search-input"
                       name="searchFilter"
                       autocomplete="off"
                       aria-label="Buscar por nombre, número o posición"
                       value="${escapeHTML(searchValue)}"
                       data-att-action="set-search-filter"
                       placeholder="Buscar por nombre, número o posición..."
                       class="search-input-field employee-search-input">
                <span class="search-icon-fixed">${shellIcon('search')}</span>
                ${searchValue ? `<button type="button" data-att-action="clear-search-filter" aria-label="Limpiar búsqueda" class="att-clear-search">${shellIcon('close', { size: 12 })}</button>` : ''}
            </div>
            ${dateNavPillHTML}
            <button type="button"
                    class="attendance-filter-catalog-btn ${openMode === 'positions' ? 'is-open' : ''} ${positionFilter !== 'all' ? 'has-selection' : ''}"
                    data-att-action="open-filter-catalog"
                    data-value="positions"
                    aria-expanded="${openMode === 'positions'}">
                ${shellIcon('briefcase', { size: 17 })}
                <span>Profesiones</span>
                ${positionFilter !== 'all' ? '<span class="attendance-filter-selection">1</span>' : ''}
            </button>
            <button type="button"
                    class="attendance-filter-catalog-btn ${openMode === 'leaders' ? 'is-open' : ''} ${leaderFilter !== 'all' ? 'has-selection' : ''}"
                    data-att-action="open-filter-catalog"
                    data-value="leaders"
                    aria-expanded="${openMode === 'leaders'}">
                ${shellIcon('personnel', { size: 17 })}
                <span>Líderes</span>
                ${leaderFilter !== 'all' ? '<span class="attendance-filter-selection">1</span>' : ''}
            </button>
            <button type="button"
                    class="attendance-layout-btn"
                    data-app-fn="openAttendanceLayoutModal"
                    aria-label="Opciones de distribución de la lista"
                    title="Opciones de distribución">
                ${shellIcon('settings', { size: 18 })}
            </button>
        </div>
    `;
}

export function AttendanceBulkActions(employees) {
    const dateKey = getDateKey(state.selectedDate);
    const presentCount = employees.filter(employee => state.attendance[`${employee.id}-${dateKey}`]?.present).length;
    const absentCount = employees.length - presentCount;

    return `
        <div id="day-bulk-controls" class="attendance-bulk-bar" aria-label="Acciones masivas del día">
            <div class="attendance-bulk-context">
                <span class="attendance-bulk-title">Acciones del día</span>
                <span class="attendance-bulk-scope">${employees.length} empleado${employees.length === 1 ? '' : 's'} visible${employees.length === 1 ? '' : 's'}</span>
            </div>
            <div class="attendance-bulk-actions">
                <button type="button"
                        class="attendance-bulk-btn attendance-bulk-btn-present"
                        data-att-action="mark-visible-present"
                        ${absentCount === 0 ? 'disabled' : ''}
                       >
                    ${shellIcon('check', { size: 17 })}
                    <span class="attendance-bulk-label">
                        <span class="bulk-label-desktop">Poner todos presentes</span>
                        <span class="bulk-label-mobile">Presentes</span>
                    </span>
                    <span class="attendance-bulk-count">${absentCount}</span>
                </button>
                <button type="button"
                        class="attendance-bulk-btn attendance-bulk-btn-clear"
                        data-att-action="clear-visible-attendance"
                        ${presentCount === 0 ? 'disabled' : ''}
                       >
                    ${shellIcon('delete', { size: 17 })}
                    <span class="attendance-bulk-label">
                        <span class="bulk-label-desktop">Limpiar asistencias</span>
                        <span class="bulk-label-mobile">Limpiar</span>
                    </span>
                    <span class="attendance-bulk-count">${presentCount}</span>
                </button>
                <button type="button"
                        class="attendance-bulk-btn attendance-bulk-btn-mini"
                        data-att-action="open-mini-attendance-import"
                       >
                    ${shellIcon('import', { size: 17 })}
                    <span class="attendance-bulk-label">
                        <span class="bulk-label-desktop">Importar desde Mini</span>
                        <span class="bulk-label-mobile">Importar Mini</span>
                    </span>
                </button>
                <button type="button"
                        class="attendance-bulk-btn attendance-bulk-btn-mini"
                        data-att-action="open-revisiones-attendance-import"
                       >
                    ${shellIcon('import', { size: 17 })}
                    <span class="attendance-bulk-label">
                        <span class="bulk-label-desktop">Importar Revisiones</span>
                        <span class="bulk-label-mobile">Revisiones</span>
                    </span>
                </button>
            </div>
        </div>
    `;
}


/**
 * 👤 Fila de Empleado (Vista Diaria / Relajada)
 */
export function getAttendanceCardStatus(employee, selectedDate, attendance = {}) {
    const activeOnSelectedDate = wasEmployeeActiveOnDate(employee, selectedDate, attendance);
    if (!activeOnSelectedDate) {
        return { kind: 'not-active-on-date', activeOnSelectedDate };
    }
    if (employee?.active === false) {
        return { kind: 'inactive-currently', activeOnSelectedDate };
    }
    return { kind: 'active', activeOnSelectedDate };
}

function renderAttendanceCardStatus(status) {
    if (status.kind === 'not-active-on-date') {
        return `<span class="attendance-status-pill is-date-inactive" role="status">${shellIcon('alert', { size: 12 })}<span>No activo en esta fecha</span></span>`;
    }
    if (status.kind === 'inactive-currently') {
        return `<span class="attendance-status-pill is-currently-inactive" role="status"><span>Inactivo actualmente</span></span>`;
    }
    return '';
}

const cardMetricsCache = createAttendanceCardMetricsCache();

function prepareDailyCardMetrics() {
    const raw = stateManager.getState();
    return prepareCardMetricsContext({
        selectedDate: state.selectedDate,
        attendance: raw.attendance,
        positions: raw.positions,
        settings: getActivePayrollSettings(state),
        dayHoursConfig: getActiveDayHours(state),
        scopeKey: [window.currentUser?.uid, peekEntityScope()]
    });
}

export function EmployeeRow(emp, metricsContext = prepareDailyCardMetrics(), selectedId = getEffectiveAttendanceDetailEmployeeId()) {
    const dateKey = getDateKey(state.selectedDate);
    const attKey = `${emp.id}-${dateKey}`;
    const att = state.attendance[attKey];
    const isDetailSelected = selectedId === emp.id;
    const watermarkModel = getAttendanceWatermarkModel(emp, att);
    const cardStatus = getAttendanceCardStatus(emp, dateKey, state.attendance);
    const periodMetrics = cardMetricsCache.get(metricsContext, emp._isProxy ? emp._rawTarget : emp);

    // ⚡ P4-OPT: Solo regenerar si algo relevante cambió
    // - att.updatedAt: cambia cuando se registra/modifica asistencia de este empleado
    // - emp.updatedAt: cambia cuando se editan datos del empleado
    // - dateKey: cambia cuando el usuario navega a otra fecha
    return componentMemo.get(
        `emp-row-${emp.id}`,
        () => _buildEmployeeRow(emp, dateKey, attKey, att, watermarkModel, periodMetrics, cardStatus, isDetailSelected),
        [
            dateKey,
            att?.updatedAt ?? 0,
            emp.updatedAt ?? 0,
            att?.present ?? false,
            state.listDisplayMode,
            normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay),
            getDayHours(state.selectedDate),
            (getActivePayrollSettings(state).holidays || []).join(','),
            state.settings?.restDayFactor ?? 1.5,
            state.tempPositionSelection?.[attKey] || '',
            att?.selectedPosition || '',
            isDetailSelected,
            cardStatus.kind,
            watermarkModel.fingerprint,
            periodMetrics.fingerprint,
            state.settings?.showAttendanceCardDeficit === true,
            state.settings?.attendanceDeficitUnit || 'days'
        ]
    );
}

function renderRestDayPill({ emp, att, isChecked, isHoliday, isMultiPosition, isRestDay, activePos, selectedDayOfWeek }) {
    let restDayPill = '';
    if (isChecked && !isHoliday) {
        if (isMultiPosition && Array.isArray(att.positionHours) && att.positionHours.length > 0) {
            const restDayFactors = [];
            for (const ph of att.positionHours) {
                const pos = state.positions.find(p => p.id === ph.positionId);
                const posWorkingDays = emp.customWorkingDays?.[ph.positionId] || pos?.workingDays || [1, 2, 3, 4, 5];
                if (!posWorkingDays.includes(selectedDayOfWeek)) {
                    restDayFactors.push(workRestDayFactor(emp, pos, att));
                }
            }
            if (restDayFactors.length > 0) {
                const uniqueFactors = [...new Set(restDayFactors)];
                const factorLabel = uniqueFactors.length === 1 ? `${uniqueFactors[0]}x` : uniqueFactors.map(f => `${f}x`).join(', ');
                restDayPill = `<span class="attendance-status-pill is-rest-day" role="status" title="Asistencia en día de descanso">${shellIcon('calendar', { size: 12 })}<span>Día libre (${factorLabel})</span></span>`;
            }
        } else if (isRestDay) {
            const restDayFactor = workRestDayFactor(emp, activePos, att);
            restDayPill = `<span class="attendance-status-pill is-rest-day" role="status" title="Asistencia en día de descanso (${restDayFactor}x)">${shellIcon('calendar', { size: 12 })}<span>Día libre (${restDayFactor}x)</span></span>`;
        }
    }

    return restDayPill;
}

function renderAttendanceEmployeeInfo({ emp, safeEmpId, cardStatus, restDayPill, isChecked, selPos,
    selectedPosId, workedPositionIds, att, isMultiPosition, isHoliday, selectedDayOfWeek, periodMetrics }) {
    return `
                <div class="employee-info">
                    <div class="employee-header">
                        <div class="employee-identity">
                            <span class="employee-number-badge" aria-label="Empleado número ${escapeHTML(String(emp.number ?? ''))}">${escapeHTML(String(emp.number ?? ''))}</span>
                            <button type="button" class="employee-name" data-att-action="view-employee-details" data-id="${safeEmpId}">${escapeHTML(emp.name)}</button>
                        </div>
                        <div class="employee-status-slot">${renderAttendanceCardStatus(cardStatus)}${restDayPill}</div>
                    </div>
                    ${renderAttendancePositionButtons({ emp, safeEmpId, isChecked, selPos, selectedPosId, workedPositionIds })}
                    ${isMultiPosition ? renderAttendancePositionBreakdown({ emp, att, isHoliday, selectedDayOfWeek }) : ''}
                    <div class="attendance-period-summary" aria-label="Resumen rápido de asistencia">
                        <span class="attendance-period-credit">${formatAttendanceDayNumber(periodMetrics.workedDays)}/${formatAttendanceDayNumber(periodMetrics.scheduledDays)} días</span>
                        ${state.settings?.showAttendanceCardDeficit === true
                            ? `<span class="attendance-period-deficit check-undertime">${formatAttendanceDeficit(periodMetrics, state.settings?.attendanceDeficitUnit || 'days')}</span>`
                            : ''}
                        <span class="attendance-period-overtime">+${formatAttendanceDecimal(periodMetrics.overtimeHours)}h extra${periodMetrics.overtimeHours === 1 ? '' : 's'}</span>
                    </div>
                    ${periodMetrics.selectedDayNote ? `
                        <button type="button" class="attendance-card-note" title="${escapeHTML(periodMetrics.selectedDayNote)}"
                             data-att-action="open-advanced-attendance" data-id="${safeEmpId}">
                            ${shellIcon('file', { size: 12 })}<span>${escapeHTML(periodMetrics.selectedDayNote)}</span>
                        </button>
                    ` : ''}
                </div>
    `;
}

function renderAttendancePositionButtons({ emp, safeEmpId, isChecked, selPos, selectedPosId, workedPositionIds }) {
    return `
                    <div class="att-position-toggles position-toggles">
                        ${emp.positions.map(pid => {
        const pos = state.positions.find(p => p.id === pid); if (!pos) return '';
        const isActive = isChecked ? (selPos === pid) : (selectedPosId === pid);
        const isWorked = workedPositionIds.includes(pid);

        // Estilos Neón dinámicos
        const posColor = safePositionColor(pos.color, '#64748b');

        const posAction = isChecked ? 'toggle-position' : 'select-temp-position';
        return `<button class="${isWorked ? 'att-position-active' : ''} position-toggle ${isActive ? 'active' : ''} ${isWorked ? 'worked-today' : ''}"
                                                   type="button"

                                                   data-att-action="${posAction}" data-emp-id="${safeEmpId}" data-pos-id="${escapeAttr(pid)}">
                                         <span class="att-pos-dot pos-dot" data-position-color="${posColor}"></span>${escapeHTML(pos.name || 'Posición')}
                                       </button>`;
    }).join('')}
                    </div>
    `;
}

function renderAttendancePositionBreakdown({ emp, att, isHoliday, selectedDayOfWeek }) {
    return `
                        <div class="att-multi-breakdown multi-position-breakdown">
                            <div class="att-breakdown-title">${shellIcon('repeat', { size: 12 })} Múltiples posiciones:</div>
                            ${att.positionHours.map(ph => {
        const pos = state.positions.find(p => p.id === ph.positionId);
        const posWorkingDays = emp.customWorkingDays?.[ph.positionId] || pos?.workingDays || [1, 2, 3, 4, 5];
        const isPhRestDay = !isHoliday && !posWorkingDays.includes(selectedDayOfWeek);
        let phFactorBadge = '';
        if (isPhRestDay) {
            const posFactor = workRestDayFactor(emp, pos, att);
            phFactorBadge = `<span class="att-rest-badge attendance-status-pill is-rest-day" title="Día no laborable (${posFactor}x)">${shellIcon('calendar', { size: 10 })}<span>Día libre (${posFactor}x)</span></span>`;
        }
        const phHours = toFiniteNumber(ph.hours);
        const phOvertime = toFiniteNumber(ph.overtimeHours);
        return `<div class="att-breakdown-row">
                                              <span class="att-breakdown-dot" data-position-color="${safePositionColor(pos?.color, '#64748b')}"></span>
                                              <span class="att-breakdown-name">${escapeHTML(pos?.name || '?')}</span>
                                              <div class="att-breakdown-metrics">
                                                  <span class="att-breakdown-hours">${phHours}h${phOvertime > 0 ? ` +${phOvertime}h` : ''}</span>
                                                  ${phFactorBadge}
                                              </div>
                                          </div>`;
    }).join('')}
                        </div>
    `;
}

function renderAttendanceEmployeeCheck({ emp, safeEmpId, checkColor, isChecked, hasMultiplePositions, hoursBadgeHTML }) {
    return `
                <div class="att-check-stack">
                    <label class="att-check-label check-container">
                        <input type="checkbox" class="check-input" aria-label="Asistencia de ${escapeAttr(emp.name || '')}" ${isChecked ? 'checked' : ''} data-controlled-checked data-att-action="handle-checkbox-click" data-emp-id="${safeEmpId}">
                        <div class="check-box ${checkColor}">${isChecked ? shellIcon('check', { size: 14 }) : ''}</div>
                        ${hoursBadgeHTML}
                    </label>
                    ${isChecked && hasMultiplePositions ? `
                        <button type="button" aria-label="Editar horas por posición" data-att-action="open-advanced-attendance" data-id="${safeEmpId}"
                                class="att-position-picker">
                            +
                        </button>
                    ` : '<div class="att-position-placeholder"></div>'}
                </div>
    `;
}

function _buildEmployeeRow(emp, dateKey, key, att, watermarkModel, periodMetrics, cardStatus, isDetailSelected) {
    // Defensa: empleados con formato viejo (positionId sin positions[])
    if (!emp.positions) {
        emp = { ...emp, positions: emp.positionId ? [emp.positionId] : [] };
    }
    const checkColor = getCheckColor(att, state.selectedDate);
    const isChecked = att && att.present;
    const selPos = att?.selectedPosition || emp.positions?.[0] || null;
    const isMultiPosition = att?.multiPosition || false;
    const hasMultiplePositions = (emp.positions?.length || 0) > 1;

    // 👆 Tocar registro para caché LRU
    if (att && typeof attendanceService !== 'undefined') attendanceService.touchRecord(emp.id, getDateKey(state.selectedDate));

    const selectedPosId = state.tempPositionSelection?.[key] || emp.positions?.[0];

    // Extraer badge de horas (Antes era ternario anidado)
    const multiPosIcon = isMultiPosition ? shellIcon('repeat', { size: 12 }) : '';
    const hoursBadgeHTML = isChecked
        ? `<div class="hours-badge">${toFiniteNumber(att.hoursWorked)}h${multiPosIcon}</div>`
        : '';

    const workedPositionIds = isChecked
        ? (isMultiPosition ? (att.positionHours || []).map(ph => ph.positionId) : [selPos])
        : [];
    const isHoliday = isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays) || att?.isHoliday;
    const activePos = selPos ? state.positions.find(p => p.id === selPos) : null;
    const workingDays = emp.customWorkingDays?.[selPos] || activePos?.workingDays || [1, 2, 3, 4, 5];
    const selectedDayOfWeek = parseDate(state.selectedDate).getDay();
    const isRestDay = !workingDays.includes(selectedDayOfWeek);

    const restDayPill = renderRestDayPill({ emp, att, isChecked, isHoliday, isMultiPosition,
        isRestDay, activePos, selectedDayOfWeek });

    const safeEmpId = escapeAttr(emp.id);
    const fingerprint = `${dateKey}-${att?.updatedAt || 0}-${emp.updatedAt || 0}-${isChecked ? 'present' : 'absent'}-${state.listDisplayMode}-${cardStatus.kind}-${isDetailSelected ? 'selected' : 'idle'}-${watermarkModel?.fingerprint || 'hidden'}-${isRestDay ? 'rest' : 'work'}`;
    return `<div id="emp-row-${safeEmpId}" class="employee-row ${isDetailSelected ? 'is-detail-selected' : ''}${cardStatus.kind === 'not-active-on-date' ? ' inactive-on-date' : ''}" data-memo-f="${escapeAttr(fingerprint)}">
                ${renderAttendanceWatermark(watermarkModel)}
                ${renderAttendanceEmployeeInfo({ emp, safeEmpId, cardStatus, restDayPill, isChecked, selPos,
                    selectedPosId, workedPositionIds, att, isMultiPosition, isHoliday, selectedDayOfWeek, periodMetrics })}
                ${renderAttendanceEmployeeCheck({ emp, safeEmpId, checkColor, isChecked, hasMultiplePositions, hoursBadgeHTML })}
            </div>`;
}

/**
 * 👤 Fila de Empleado (Vista Diaria / Compacta)
 */
export function EmployeeRowCompact(emp, selectedId = getEffectiveAttendanceDetailEmployeeId()) {
    // Defensa: empleados con formato viejo (positionId sin positions[])
    if (!emp.positions) {
        emp = { ...emp, positions: emp.positionId ? [emp.positionId] : [] };
    }
    const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
    const att = state.attendance[key];
    const checkColor = getCheckColor(att, state.selectedDate);
    const isChecked = att && att.present;
    const isDetailSelected = selectedId === emp.id;
    const watermarkModel = getAttendanceWatermarkModel(emp, att);
    const cardStatus = getAttendanceCardStatus(emp, state.selectedDate, state.attendance);

    // 👆 Tocar registro para caché LRU
    if (att && typeof attendanceService !== 'undefined') attendanceService.touchRecord(emp.id, getDateKey(state.selectedDate));

    const isHoliday = isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays) || att?.isHoliday;
    const activePosId = att?.selectedPosition || emp.positions?.[0] || null;
    const activePos = activePosId ? state.positions.find(p => p.id === activePosId) : null;
    const workingDays = emp.customWorkingDays?.[activePosId] || activePos?.workingDays || [1, 2, 3, 4, 5];
    const selectedDayOfWeek = parseDate(state.selectedDate).getDay();
    const isRestDay = !workingDays.includes(selectedDayOfWeek);

    let restDayPill = '';
    if (isChecked && !isHoliday && isRestDay) {
        const restDayFactor = workRestDayFactor(emp, activePos, att);
        restDayPill = `<span class="attendance-status-pill is-rest-day" role="status" title="Asistencia en día de descanso (${restDayFactor}x)">${shellIcon('calendar', { size: 12 })}<span>Día libre (${restDayFactor}x)</span></span>`;
    }

    const safeEmpId = escapeAttr(emp.id);
    return `<div id="emp-row-${safeEmpId}" class="employee-row compact-mode employee-row-compact ${isDetailSelected ? 'is-detail-selected' : ''}${cardStatus.kind === 'not-active-on-date' ? ' inactive-on-date' : ''}">
                ${renderAttendanceWatermark(watermarkModel)}
                <div class="att-compact-meta">
                    <div class="employee-header">
                        <div class="employee-compact-heading">
                            <span class="employee-number-badge" aria-label="Empleado número ${escapeHTML(String(emp.number ?? ''))}">${escapeHTML(String(emp.number ?? ''))}</span>
                            <button type="button" class="employee-compact-name" data-att-action="view-employee-details" data-id="${safeEmpId}">${escapeHTML(emp.name)}</button>
                        </div>
                        <div class="employee-status-slot">${renderAttendanceCardStatus(cardStatus)}${restDayPill}</div>
                    </div>
                    <div class="att-compact-positions">
                        ${escapeHTML(emp.positions.map(pid => state.positions.find(p => p.id === pid)?.name).join(', '))}
                    </div>
                </div>
                <div class="att-compact-actions">
                    ${isChecked ? `<div class="att-compact-hours">${toFiniteNumber(att.hoursWorked)}h</div>` : ''}
                    <label class="att-compact-check check-container">
                        <input type="checkbox" class="check-input" aria-label="Asistencia de ${escapeAttr(emp.name || '')}" ${isChecked ? 'checked' : ''} data-controlled-checked data-att-action="handle-checkbox-click" data-emp-id="${safeEmpId}">
                        <div class="att-compact-box check-box ${checkColor}">${isChecked ? shellIcon('check', { size: 14 }) : ''}</div>
                    </label>
                </div>
            </div>`;
}

/**
 * 📅 Vista Diaria Principal (DayView)
 * Se eliminó el uso de setTimeout + renderInChunks para prevenir parpadeos en renderizado reactivo.
 */
const virtualAttendance = createAttendanceVirtualList({
    onMount: () => attendanceSyncTracker.reapplyPending(),
    onModeChange: () => window.render?.()
});
eventBus.on('render:complete', () => virtualAttendance.mount());
eventBus.on('render:complete', animateAttendanceControls);

export function revealVirtualAttendanceEmployee(employeeId) {
    if (!document.getElementById('emp-row-' + employeeId)) virtualAttendance.showAll();
}

function renderDailyRows(employees, compact) {
    const metricsContext = compact ? null : prepareDailyCardMetrics();
    const selectedId = getEffectiveAttendanceDetailEmployeeId();
    return employees.map(emp => compact ? EmployeeRowCompact(emp, selectedId) : EmployeeRow(emp, metricsContext, selectedId)).join('');
}

export function DayView() {
    const isHoliday = isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays);
    const employees = getFilteredEmployeesForDay({ includeStatus: false });
    const filtered = filterDayStatus(employees);
    const columns = Number(state.attendanceListColumns) === 2 ? 2 : 1;
    const compact = state.listDisplayMode === 'compact';
    const virtual = virtualAttendance.prepare({
        employees: filtered, columns, compact, scope: peekEntityScope(),
        date: getDateKey(state.selectedDate), renderRows: employees => renderDailyRows(employees, compact)
    });
    const listHTML = virtual.active ? virtual.html : filtered.length > 0
        ? renderDailyRows(filtered, compact)
        : EmptyState.render({
            icon: 'personnel',
            title: 'No hay resultados',
            description: 'No hay empleados que coincidan con los filtros actuales.',
            size: 'medium'
        });

    return `
        <div class="day-view-page-mode ${isHoliday ? 'holiday-theme' : ''}">
            ${StatsGrid(employees)}
            ${Legend()}

            <div class="att-flow-spacing attendance-flow-controls">
                ${SearchBar()}
                ${AttendanceBulkActions(filtered)}
            </div>
            ${PositionFilters()}

            ${virtual.available ? `<button type="button" class="att-virtual-toggle btn" data-att-action="toggle-attendance-virtual" aria-controls="day-view-list">${virtual.active ? 'Mostrar lista completa' : 'Activar lista optimizada'}</button>` : ''}
            <div id="day-view-list-parent" class="att-list-parent">
                <div id="day-view-list" data-preserve-scroll="attendance-day-list" tabindex="0" role="region" aria-label="Lista de empleados de asistencia" class="employee-list ${virtual.active ? 'att-virtual-list' : ''} employee-list-cols-${columns} ${state.listDisplayMode === 'compact' ? 'compact-list' : ''} sticky-table-container modern-scroll">
                    ${listHTML}
                </div>
                ${ScrollService.renderIndicators(filtered, true)}
            </div>
        </div>
    `;
}

/**
 * 🔍 Lógica de filtrado para DayView
 */
function filterByAttendancePosition(employees) {
    const filter = state.filters.position;
    if (!filter || filter === 'all') return employees;
    const position = state.positions.find(item => String(item.id) === String(filter));
    if (!position) return employees;

    const ids = new Set(state.positions.filter(item => item.name === position.name).map(item => item.id));
    return employees.filter(employee => employee.positions?.some(id => ids.has(id)));
}

const employeeNumberOrder = new Intl.Collator('es', { numeric: true });
export function getFilteredEmployeesForDay({ includeStatus = true } = {}) {
    const date = parseDate(state.selectedDate);
    // 🔎 Un empleado activo HOY siempre aparece (desde su ingreso), aunque el
    // historial diga inactivo ese día — en ese caso se marca visualmente en la
    // tarjeta (ver _buildEmployeeRow). Pasamos state.attendance para que un día
    // con asistencia registrada cuente como activo.
    // F1.5: con el scope activo, la lista diaria sólo muestra empleados del
    // proyecto efectivo (misma regla que la vista de empleados); flag OFF ⇒
    // entityInScope es true ⇒ paridad legacy exacta.
    let employees = state.employees.filter(emp =>
        isEmployeeVisibleOnDate(emp, date, state.attendance).visible && entityInScope(emp)
    );

    // Ordenar por número
    employees.sort((a, b) => employeeNumberOrder.compare(a.number ?? '', b.number ?? ''));

    // Filtrar por Líder
    if (state.filters.leaderId && state.filters.leaderId !== 'all') {
        employees = employees.filter(emp => emp.positions?.some(pid => String(effectivePositionLeaderId(emp, state.positions.find(p => p.id === pid))) === String(state.filters.leaderId)));
    }

    employees = filterByAttendancePosition(employees);

    // La búsqueda también se aplica a las estadísticas, antes del filtro de estado.
    if (state.filters.search) {
        const term = state.filters.search.toLowerCase();
        employees = employees.filter(emp => {
            const matchesName = emp.name.toLowerCase().includes(term);
            const matchesNumber = String(emp.number ?? '').toLowerCase().includes(term);
            const matchesPosition = emp.positions?.some(pid => state.positions.find(p => p.id === pid)?.name.toLowerCase().includes(term));
            return matchesName || matchesNumber || matchesPosition;
        });
    }
    return includeStatus ? filterDayStatus(employees) : employees;
}

function filterDayStatus(employees) {
    if (state.employeeFilter) {
        const dateKey = getDateKey(state.selectedDate);
        const dayHours = resolveDailyTargetHours(dateKey, getActiveDayHours(state), getActivePayrollSettings(state).regularHoursPerDay);
        employees = employees.filter(emp => {
            const att = state.attendance[`${emp.id}-${dateKey}`];
            const isChecked = att && att.present;
            if (state.employeeFilter === 'present') return isChecked;
            if (state.employeeFilter === 'absent') return !isChecked;
            if (state.employeeFilter === 'overtime') return isChecked && toFiniteNumber(att.hoursWorked) > dayHours;
            return true;
        });
    }

    return employees;
}


/**
 * 📅 Obtiene las fechas del período visible para la matriz de asistencia en Desktop
 * mostrando el alcance seleccionado (1, 2, 3 semanas o período de nómina activo).
 */
export function getPeriodViewDates(selectedDateInput = state.selectedDate) {
    const isMobile = typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 1024;
    const selectedKey = getDateKey(selectedDateInput);
    let span = state.attendanceWeekSpan || 'period';

    // En móvil nunca se permiten 2 o 3 semanas simultáneas (límite estricto: 1 semana a la vez)
    if (isMobile && (span === '2' || span === 2 || span === '3' || span === 3)) {
        span = 'period';
    }

    // 1. Si el usuario seleccionó un número fijo de semanas (1 semana = 7 días):
    if (span === '1' || span === 1) {
        const weekDates = DateUtils.getWeekDates(selectedKey);
        return {
            dates: weekDates,
            page: 0,
            totalPages: 1,
            periodStart: weekDates[0],
            periodEnd: weekDates[weekDates.length - 1],
            hasPagination: false,
            totalPeriodDays: 7
        };
    }

    // 2. Si el usuario seleccionó 2 semanas (14 días):
    if (span === '2' || span === 2) {
        const startStr = DateUtils.getWeekStart(selectedKey);
        const dates = [];
        for (let i = 0; i < 14; i++) {
            dates.push(DateUtils.addDays(startStr, i));
        }
        return {
            dates,
            page: 0,
            totalPages: 1,
            periodStart: dates[0],
            periodEnd: dates[dates.length - 1],
            hasPagination: false,
            totalPeriodDays: 14
        };
    }

    // 3. Si el usuario seleccionó 3 semanas (21 días):
    if (span === '3' || span === 3) {
        const startStr = DateUtils.getWeekStart(selectedKey);
        const dates = [];
        for (let i = 0; i < 21; i++) {
            dates.push(DateUtils.addDays(startStr, i));
        }
        return {
            dates,
            page: 0,
            totalPages: 1,
            periodStart: dates[0],
            periodEnd: dates[dates.length - 1],
            hasPagination: false,
            totalPeriodDays: 21
        };
    }

    // 4. Modo 'period': Período de nómina configurado
    const settingsPp = getActivePayrollSettings(state).payPeriod;
    const exportPp = state.exportConfig?.payPeriod;
    const payPeriod = (settingsPp?.periodStart && Number(settingsPp?.periodLength) > 0)
        ? settingsPp
        : ((exportPp?.periodStart && Number(exportPp?.periodLength) > 0) ? exportPp : (settingsPp || exportPp));
    const cycle = resolvePayrollCycle(payPeriod, selectedKey);
    if (cycle) {
        const allPeriodDates = Array.from({ length: cycle.length }, (_, i) => DateUtils.addDays(cycle.periodStart, i));

        // --- EN MÓVIL: SUBDIVISIONES DE 7 DÍAS DEL PERÍODO ---
        if (isMobile) {
            const totalSubdivisions = Math.max(1, Math.ceil(allPeriodDates.length / 7));
            const selectedIndex = allPeriodDates.indexOf(selectedKey);
            const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
            const subdivisionIndex = Math.floor(activeIndex / 7);
            const subDates = allPeriodDates.slice(subdivisionIndex * 7, (subdivisionIndex + 1) * 7);

            return {
                dates: subDates,
                page: subdivisionIndex,
                totalPages: totalSubdivisions,
                subdivisionIndex,
                totalSubdivisions,
                isPeriodSubdivision: true,
                periodStart: subDates[0],
                periodEnd: subDates[subDates.length - 1],
                cycleStart: allPeriodDates[0],
                cycleEnd: allPeriodDates[allPeriodDates.length - 1],
                hasPagination: totalSubdivisions > 1,
                totalPeriodDays: allPeriodDates.length
            };
        }

        // Si el período entra en 21 días (ej. 7, 14, 15 o 21 días), se muestra únicamente este período:
        if (allPeriodDates.length <= 21) {
            return {
                dates: allPeriodDates,
                page: 0,
                totalPages: 1,
                periodStart: allPeriodDates[0],
                periodEnd: allPeriodDates[allPeriodDates.length - 1],
                hasPagination: false,
                totalPeriodDays: allPeriodDates.length
            };
        }

        // Si supera los 21 días (ej. período mensual de 30 o 31 días), se pagina en bloques de hasta 21 días:
        const selectedIndex = allPeriodDates.indexOf(selectedKey);
        const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
        const page = Math.floor(activeIndex / 21);
        const totalPages = Math.ceil(allPeriodDates.length / 21);
        const pageDates = allPeriodDates.slice(page * 21, (page + 1) * 21);

        return {
            dates: pageDates,
            page,
            totalPages,
            periodStart: pageDates[0],
            periodEnd: pageDates[pageDates.length - 1],
            hasPagination: true,
            totalPeriodDays: allPeriodDates.length
        };
    }

    // Fallback si no hay período configurado: la semana de 7 días de la fecha seleccionada
    const weekDates = DateUtils.getWeekDates(selectedKey);
    return {
        dates: weekDates,
        page: 0,
        totalPages: 1,
        periodStart: weekDates[0],
        periodEnd: weekDates[weekDates.length - 1],
        hasPagination: false,
        totalPeriodDays: 7
    };
}

/** The base-hours control follows the dates displayed on the current page. */
export function getAttendanceBaseHourDates(selectedDate = state.selectedDate, periodInfo = null) {
    const selectedKey = getDateKey(selectedDate);
    if (state.viewMode !== 'week') return [selectedKey];
    return (periodInfo || getPeriodViewDates(selectedKey)).dates;
}

/**
 * 📅 Vista Semanal / Período Principal (WeekView)
 */
function renderAttendancePagination(periodInfo) {
    return periodInfo.hasPagination ? (
        periodInfo.isPeriodSubdivision ? `
        <div class="att-pagination period-pagination-bar">
            <span class="att-pagination-label">
                Semana <strong class="att-pagination-accent">${periodInfo.subdivisionIndex + 1} de ${periodInfo.totalSubdivisions}</strong> (${periodInfo.dates.length} días)
            </span>
            <div class="att-pagination-buttons">
                <button type="button" class="att-pagination-button pill-btn" ${periodInfo.subdivisionIndex === 0 ? 'disabled' : 'data-att-action="change-date" data-value="-1"'} aria-label="Semana anterior del período">
                    ${shellIcon('chevron-left', { size: 16 })}
                </button>
                <span class="att-pagination-count">${periodInfo.subdivisionIndex + 1}/${periodInfo.totalSubdivisions}</span>
                <button type="button" class="att-pagination-button pill-btn" ${periodInfo.subdivisionIndex >= periodInfo.totalSubdivisions - 1 ? 'disabled' : 'data-att-action="change-date" data-value="1"'} aria-label="Semana siguiente del período">
                    ${shellIcon('chevron-right', { size: 16 })}
                </button>
            </div>
        </div>
        ` : `
        <div class="att-pagination-wide period-pagination-bar">
            <span class="att-pagination-label-wide">
                Mostrando días <strong class="att-pagination-accent">${periodInfo.page * 21 + 1} - ${Math.min((periodInfo.page + 1) * 21, periodInfo.totalPeriodDays)}</strong> de ${periodInfo.totalPeriodDays} del período
            </span>
            <div class="att-pagination-buttons-wide">
                <button type="button" class="att-pagination-button-wide pill-btn" ${periodInfo.page === 0 ? 'disabled' : 'data-att-action="change-period-page" data-value="-1"'} aria-label="Página anterior del período">
                    ${shellIcon('chevron-left', { size: 16 })}
                </button>
                <span class="att-pagination-count-wide">Pág. ${periodInfo.page + 1} de ${periodInfo.totalPages}</span>
                <button type="button" class="att-pagination-button-wide pill-btn" ${periodInfo.page >= periodInfo.totalPages - 1 ? 'disabled' : 'data-att-action="change-period-page" data-value="1"'} aria-label="Página siguiente del período">
                    ${shellIcon('chevron-right', { size: 16 })}
                </button>
            </div>
        </div>
        `
    ) : '';

}

export function WeekView() {
    const periodInfo = getPeriodViewDates();
    const dates = periodInfo.dates;
    const dayCount = dates.length;
    const spanClass = dayCount <= 7 ? 'view-span-1w' : (dayCount <= 14 ? 'view-span-2w' : 'view-span-3w');

    // ⚡ P4-OPT: Mapa de posiciones para búsquedas O(1)
    const positionMap = new Map(state.positions.map(p => [p.id, p]));
    const filtered = getFilteredEmployeesForWeek(dates, positionMap);

    const tbodyHTML = filtered.length > 0
        ? filtered.map(emp => WeekRow(emp, dates, positionMap)).join('')
        : `<tr><td colspan="${dates.length + 1}">${EmptyState.render({ icon: 'personnel', title: 'No hay empleados', description: 'Sin registros para este periodo.', size: 'medium' })}</td></tr>`;

    const paginationHTML = renderAttendancePagination(periodInfo);

    return `
        <div class="att-sticky-controls sticky-controls-wrapper">
            ${SearchBar()}
        </div>
        ${PositionFilters()}
        ${paginationHTML}
        <div id="week-view-list" data-preserve-scroll="attendance-week-list" class="sticky-table-container modern-scroll ${spanClass}">
            <table class="att-week-table week-view-table ${spanClass}" data-day-count="${dayCount}">
                <thead class="sticky-header">
                    <tr>
                        <th class="sticky-column">EMPLEADO</th>
                         ${dates.map(date => {
        const dObj = parseDate(date);
        const isH = isDayHoliday(date, getActivePayrollSettings(state).holidays);
        const isS = dObj.getDay() === 0;
        const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
        const dayLabel = `${dayNames[dObj.getDay()]} ${dObj.getDate()}`;
        return `<th class="${isH ? 'holiday-header' : ''} ${isS ? 'sunday-header' : ''}">${dayLabel}</th>`;
    }).join('')}
                    </tr>
                </thead>
                <tbody id="week-view-tbody">
                    ${tbodyHTML}
                </tbody>
                <tfoot>
                    ${WeekViewTotalsRow(dates, filtered)}
                </tfoot>
            </table>
        </div>
    `;
}

export function WeekRow(emp, week, positionMapArg = null) {
    const dates = (Array.isArray(week) && week.length > 0) ? week : getPeriodViewDates().dates;
    const positionMap = positionMapArg || new Map(state.positions.map(p => [p.id, p]));
    // ⚡ P4-OPT: Fingerprint = updatedAt + selectedPosition de cada día de la semana para este empleado
    const deps = [
        emp.updatedAt ?? 0,
        state.settings?.updatedAt ?? 0, // ⚡ P4-OPT: Sincronismo vía timestamp global de settings
        normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay),
        ...dates.map(date => {
            const att = state.attendance[`${emp.id}-${getDateKey(date)}`];
            return `${att?.updatedAt ?? 0}_${att?.selectedPosition ?? ''}_${att?.present ? 1 : 0}_${att?.hoursWorked ?? 0}`;
        })
    ];
    return componentMemo.get(
        `week-row-${emp.id}-${getDateKey(dates[0])}-${dates.length}`,
        () => _buildWeekRow(emp, dates, positionMap, deps.join('-')),
        deps
    );
}

function _buildWeekRow(emp, week, positionMap, depsFingerprint) {
    const safeEmpId = escapeAttr(emp.id);
    const fingerprint = `${emp.id}-${getDateKey(week[0])}-${depsFingerprint}`;
    return `
        <tr id="week-row-${safeEmpId}" data-memo-f="${escapeAttr(fingerprint)}">
            <td class="sticky-column">
                <div class="week-employee-cell">
                        <div class="week-employee-name-container">
                            <button type="button" class="att-employee-name week-employee-name" data-att-action="view-employee-details" data-id="${safeEmpId}">${formatSplitName(emp.name)}</button>
                        <div class="att-weekly-positions week-employee-positions">
                            ${escapeHTML(emp.positions?.map(pid => positionMap.get(pid)?.name).filter(Boolean).join(' • ') || 'Sin posición')}
                        </div>
                    </div>
                    <div class="employee-number">${escapeHTML(String(emp.number ?? ''))}</div>
                </div>
            </td>
            ${week.map(date => renderWeekAttendanceCell(emp, date, positionMap)).join('')}
        </tr>
    `;
}


/**
 * 📏 Fila de Totales (Vista Semanal / Período)
 */
function renderWeekAttendanceCell(emp, date, positionMap) {
        const safeEmpId = escapeAttr(emp.id);
        const dObj = parseDate(date);
        const isS = dObj.getDay() === 0;
        const isH = isDayHoliday(date, getActivePayrollSettings(state).holidays);
        const dKey = getDateKey(date);
        const aKey = `${emp.id}-${dKey}`;
        const att = state.attendance[aKey];

        // 👆 Tocar registro para caché LRU
        if (att && typeof attendanceService !== 'undefined') {
            attendanceService.touchRecord(emp.id, dKey);
        }
        const isCh = att && att.present;
        const cColor = getCheckColor(att, parseDate(date));
        const selP = att?.selectedPosition || emp.positions?.[0] || null;

        return `
                    <td class="${isS ? 'sunday-cell' : ''} ${isH ? 'holiday-cell' : ''}">
                        <div class="day-cell">
                            <button type="button" class="week-check-wrapper" data-att-action="handle-week-check" data-emp-id="${safeEmpId}" data-date-key="${dKey}" aria-label="${isCh ? 'Opciones de asistencia' : 'Marcar asistencia'} de ${escapeAttr(emp.name)} el ${dKey}${isCh ? ', ' + toFiniteNumber(att.hoursWorked) + 'h' : ''}">
                                <span class="check-box week-check-box ${cColor}">${isCh ? shellIcon('check', { size: 14 }) : ''}</span>
                                ${isCh ? `<span class="hours-badge">${toFiniteNumber(att.hoursWorked)}h</span>` : ''}
                            </button>
                            ${isCh && emp.positions?.length > 1 ? `
                                <div class="week-position-toggles">
                                    ${emp.positions.map(pid => {
            const pos = positionMap.get(pid);
            if (!pos) return '';
            const isSel = selP === pid;
            return `<button type="button" class="week-position-toggle ${isSel ? 'active' : ''}"
                                                        data-att-action="toggle-week-position" data-emp-id="${safeEmpId}" data-pos-id="${escapeAttr(pid)}" data-date-key="${dKey}">
                                                    ${escapeHTML(String(pos.name || '').substring(0, 3))}
                                                </button>`;
        }).filter(Boolean).join('')}
                                </div>
                            ` : ''}
                        </div>
                    </td>
                `;
}

export function WeekViewTotalsRow(datesArg = null, employees = null) {
    const dates = (Array.isArray(datesArg) && datesArg.length > 0) ? datesArg : getPeriodViewDates().dates;
    const visibleIds = new Set((employees ?? getFilteredEmployeesForWeek(dates)).map(employee => employee.id));
    return `
        <tr id="week-totals-row" class="att-week-totals">
            <td class="att-totals-label sticky-column">
                <div class="att-totals-title">TOTALES</div>
            </td>
            ${dates.map(date => {
        const dObj = parseDate(date);
        const isS = dObj.getDay() === 0;
        const isH = isDayHoliday(date, getActivePayrollSettings(state).holidays);
        const dKey = getDateKey(date);
        // ⚡ P3-OPT: Lookup O(1) en lugar de filter O(N) sobre todo el historial
        // F1.5: los totales del día cuentan sólo registros del proyecto efectivo.
        const dayAttendance = (state.attendanceByDate[dKey] || []).filter(a => a.present && entityInScope(a) && a.deletedAt == null && visibleIds.has(a.employeeId));
        const totalHours = dayAttendance.reduce((sum, a) => sum + toFiniteNumber(a.hoursWorked), 0);
        const presentCount = dayAttendance.length;
        return `
                    <td class="att-totals-cell ${isS ? 'sunday-cell' : ''} ${isH ? 'holiday-cell' : ''}">
                        <div class="att-totals-number" data-att-counter>${presentCount}</div>
                        <div class="att-totals-hours" data-att-counter>${totalHours.toFixed(1)}h</div>
                    </td>
                `;
    }).join('')}
        </tr>
    `;
}

/**
 * 🔍 Lógica de filtrado para WeekView
 */
export function getFilteredEmployeesForWeek(week, positionMapArg = null) {
    const dates = (Array.isArray(week) && week.length > 0) ? week : getPeriodViewDates().dates;
    const startDate = dates[0];
    const endDate = dates[dates.length - 1];

    // Crear mapa si no se provee
    const positionMap = positionMapArg || new Map(state.positions.map(p => [p.id, p]));

    let employees = state.employees.filter(emp => {
        if (!entityInScope(emp)) return false; // F1.5: alcance de proyecto activo
        if (wasEmployeeActiveInRange(emp, startDate, endDate, state.attendance)) return true;
        // Activo HOY → aparece desde su ingreso, consistente con la vista diaria.
        if (emp.active === true) {
            const hire = emp.hireDate ? String(emp.hireDate).slice(0, 10) : null;
            const end = typeof endDate === 'string' ? endDate : getDateKey(endDate);
            if (!hire || end >= hire) return true;
        }
        return false;
    });
    employees.sort((a, b) => String(a.number ?? '').localeCompare(String(b.number ?? ''), 'es', { numeric: true }));

    if (state.filters.leaderId && state.filters.leaderId !== 'all') {
        employees = employees.filter(emp => emp.positions?.some(pid => String(effectivePositionLeaderId(emp, positionMap.get(pid))) === String(state.filters.leaderId)));
    }

    if (state.filters.search) {
        const term = state.filters.search.toLowerCase();
        employees = employees.filter(emp => {
            const matchesName = emp.name.toLowerCase().includes(term);
            const matchesNumber = String(emp.number ?? '').toLowerCase().includes(term);
            const matchesPosition = emp.positions?.some(pid => positionMap.get(pid)?.name.toLowerCase().includes(term));
            return matchesName || matchesNumber || matchesPosition;
        });
    }

    return filterByAttendancePosition(employees);
}

/**
 * 🔄 Funciones de actualización zonal (DOM Patching)
 * Se exportan y se asignan a window para compatibilidad con el sistema de eventos actual.
 */
// REQ-5C: DOMDiff conserva el control enfocado y los nodos de las otras filas.
export function updateDayCheckControl(empId, dateKey) {
    const row = document.getElementById('emp-row-' + empId);
    const input = row?.querySelector('.check-input');
    const indicator = input?.nextElementSibling;
    if (!indicator?.classList.contains('check-box')) return false;

    const record = state.attendance[empId + '-' + dateKey];
    const present = Boolean(record?.present);
    input.defaultChecked = present;
    input.checked = present;
    indicator.className = (row.classList.contains('employee-row-compact') ? 'att-compact-box ' : '')
        + 'check-box ' + getCheckColor(record, state.selectedDate);
    DOMDiff.apply(indicator, present ? shellIcon('check', { size: 14 }) : '');
    return true;
}

export function updateEmployeeRow(empId) {
    const row = document.getElementById(`emp-row-${empId}`);
    const emp = state.employees.find(item => item.id === empId);
    if (!row || !emp) return false;
    const markup = state.listDisplayMode === 'compact' ? EmployeeRowCompact(emp) : EmployeeRow(emp);
    DOMDiff.patchSelf(row, markup);
    return true;
}

export function updateWeekRow(empId) {
    const row = document.getElementById(`week-row-${empId}`);
    const emp = state.employees.find(item => item.id === empId);
    if (!row || !emp) return false;
    DOMDiff.patchSelf(row, WeekRow(emp, getPeriodViewDates().dates));
    return true;
}

export function updateWeekCell(empId, dateKey) {
    const row = document.getElementById(`week-row-${empId}`);
    const emp = state.employees.find(item => item.id === empId);
    const control = Array.from(row?.querySelectorAll('.week-check-wrapper') ?? [])
        .find(button => button.dataset.dateKey === dateKey);
    const cell = control?.closest('td');
    if (!cell || !emp) return false;
    const positions = new Map(state.positions.map(position => [position.id, position]));
    DOMDiff.patchSelf(cell, renderWeekAttendanceCell(emp, dateKey, positions));
    return true;
}

export function updateWeekTotals() {
    const row = document.getElementById('week-totals-row');
    if (!row) return false;
    DOMDiff.patchSelf(row, WeekViewTotalsRow());
    return true;
}

// Asignar a window para que las llamadas desde FirebaseService y handlers de UI sigan funcionando
window.updateEmployeeRow = updateEmployeeRow;
window.updateWeekRow = updateWeekRow;
window.updateWeekTotals = updateWeekTotals;
window.getFilteredEmployeesForDay = getFilteredEmployeesForDay;
window.getFilteredEmployeesForWeek = getFilteredEmployeesForWeek;
window.getPeriodViewDates = getPeriodViewDates;
window.getWeekDates = DateUtils.getWeekDates;
