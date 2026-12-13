/**
 * 📅 CalendarView.js - Componente Reutilizable de Calendario
 * Genera la cuadrícula mensual con resaltado de periodos, días de pago y asistencia.
 */

import { getActivePayrollSettings, getActiveDayHours } from '../../features/payroll/ActivePayrollSettings.js';
import { state, toFiniteNumber } from '../../core/AppState.js';
import { getDateKey, getDaysInMonth, formatMonthYear, isDateInPayPeriod, isPayday, wasEmployeeActiveOnDate } from '../../utils/DateUtils.js';
import { entityInScope } from '../../features/projects/ProjectContext.js';
import { getCheckColor } from '../AttendanceUI.js';
import icons from '../IconSystem.js';
import { escapeAttr } from '../../utils/Sanitize.js'; // REQ-R1B-05

const _CV_NAV_ACTIONS = {
    changeFloatingMonth: (delta) => window.changeFloatingMonth?.(delta),
    'window.changeFloatingMonth': (delta) => window.changeFloatingMonth?.(delta),
    changeProfileAsistenciaMonth: (delta) => window.changeProfileAsistenciaMonth?.(delta),
    'window.changeProfileAsistenciaMonth': (delta) => window.changeProfileAsistenciaMonth?.(delta),
    changeAttendanceDetailMonth: (delta) => window.changeAttendanceDetailMonth?.(delta),
    'window.changeAttendanceDetailMonth': (delta) => window.changeAttendanceDetailMonth?.(delta)
};

const _CV_SELECT_ACTIONS = {
    selectAttendanceDetailDate: (date) => window.selectAttendanceDetailDate?.(date),
    'window.selectAttendanceDetailDate': (date) => window.selectAttendanceDetailDate?.(date)
};

function _dispatchCvNav(action, delta) {
    if (Object.hasOwn(_CV_NAV_ACTIONS, action)) _CV_NAV_ACTIONS[action](delta);
}

function _dispatchCvSelect(action, date) {
    if (Object.hasOwn(_CV_SELECT_ACTIONS, action)) _CV_SELECT_ACTIONS[action](date);
}

function safeColor(value) {
    const color = String(value || '').trim();
    return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : '#94a3b8';
}

function _positionWorkSegments(att, employee) {
    if (!att || !att.present) return [];

    const segments = Array.isArray(att.positionHours)
        ? att.positionHours
            .filter(ph => (toFiniteNumber(ph.hours) + toFiniteNumber(ph.overtimeHours)) > 0)
            .map(ph => ({
                positionId: ph.positionId,
                hours: toFiniteNumber(ph.hours),
                overtimeHours: toFiniteNumber(ph.overtimeHours)
            }))
        : [];

    if (segments.length > 0) return segments;

    const fallbackPositionId = att.selectedPosition || employee?.positions?.[0] || employee?.positionId;
    return fallbackPositionId
        ? [{ positionId: fallbackPositionId, hours: toFiniteNumber(att.hoursWorked), overtimeHours: toFiniteNumber(att.overtimeHours) }]
        : [];
}

function _positionMarkerData(att, employee) {
    const byPosition = new Map();

    _positionWorkSegments(att, employee).forEach(segment => {
        const pos = state.positions.find(p => p.id === segment.positionId);
        const total = segment.hours + segment.overtimeHours;
        const existing = byPosition.get(segment.positionId);

        byPosition.set(segment.positionId, {
            id: segment.positionId,
            name: pos?.name || 'Puesto sin nombre',
            color: safeColor(pos?.color),
            hours: (existing?.hours || 0) + total
        });
    });

    return Array.from(byPosition.values());
}

export function getPayPeriodCalendarDays(payPeriod) {
    const startKey = String(payPeriod?.periodStart || '').trim();
    const length = Number(payPeriod?.periodLength);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)
        || !Number.isInteger(length)
        || length < 1
        || length > 366) {
        return [];
    }

    const start = new Date(`${startKey}T00:00:00`);
    if (Number.isNaN(start.getTime()) || getDateKey(start) !== startKey) return [];

    return Array.from({ length }, (_, index) => {
        const date = new Date(start);
        date.setDate(start.getDate() + index);
        return date;
    });
}

function formatPayPeriodRange(days) {
    if (!days.length) return '';
    const start = days[0];
    const end = days[days.length - 1];
    const startOptions = start.getFullYear() === end.getFullYear()
        ? { day: 'numeric', month: 'short' }
        : { day: 'numeric', month: 'short', year: 'numeric' };
    return `${start.toLocaleDateString('es', startOptions)} – ${end.toLocaleDateString('es', {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
    })}`;
}

// Delegación: los botones de CalendarView usan allowlists seguras para nav/select
let _cvDelegationAttached = false;
if (!_cvDelegationAttached) {
    document.addEventListener('click', (e) => {
        const nav = e.target.closest('[data-cv-nav-action]');
        if (nav) {
            _dispatchCvNav(nav.dataset.cvNavAction, parseInt(nav.dataset.cvDelta || '0', 10));
            return;
        }

        const day = e.target.closest('[data-cv-select-action]');
        if (!day) return;
        _dispatchCvSelect(day.dataset.cvSelectAction, day.dataset.cvDate);
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const day = e.target.closest('[data-cv-select-action]');
        if (!day) return;
        e.preventDefault();
        _dispatchCvSelect(day.dataset.cvSelectAction, day.dataset.cvDate);
    });
    _cvDelegationAttached = true;
}

/**
 * Renderiza un calendario mensual para un empleado específico.
 * @param {Object} options - Configuración del calendario
 * @param {Object} options.employee - El objeto empleado
 * @param {Date} options.month - El mes a mostrar
 * @param {String} options.navAction - El handler global para cambiar mes (ej: 'window.changeFloatingMonth')
 * @param {Boolean} [options.showLegend=false] - Si mostrar la leyenda al pie
 * @param {'month'|'period'} [options.displayMode='month'] - Mes completo o fechas exactas del período
 * @param {Object} [options.payPeriod] - Período usado por displayMode='period'
 * @param {Boolean} [options.hideRegularHours=false] - Oculta la jornada esperada para reducir ruido visual
 */
export function CalendarView({
    employee,
    month,
    navAction,
    showLegend = false,
    selectedDate = null,
    selectAction = '',
    displayMode = 'month',
    payPeriod = getActivePayrollSettings(state).payPeriod,
    hideRegularHours = false
}) {
    const isPeriodView = displayMode === 'period';
    if (!employee || (!isPeriodView && !month)) return '<div class="empty-state">No hay datos</div>';

    const periodDates = isPeriodView ? getPayPeriodCalendarDays(payPeriod) : [];
    if (isPeriodView && periodDates.length === 0) {
        return '<div class="empty-state">No hay un período configurado</div>';
    }
    const days = isPeriodView
        ? periodDates.map(date => ({ date, currentMonth: true }))
        : getDaysInMonth(month);
    const dayNames = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
    const todayKey = getDateKey(new Date());
    const selectedKey = selectedDate ? getDateKey(selectedDate) : '';
    const leadingPeriodCells = isPeriodView
        ? Array.from({ length: periodDates[0].getDay() }, () => (
            '<div class="calendar-day calendar-day-empty period-placeholder" aria-hidden="true"></div>'
        )).join('')
        : '';

    // Generar las celdas de los días
    const daysHTML = days.map(d => {
        const dKey = getDateKey(d.date);
        const isCurrentMonth = d.currentMonth;
        const isToday = dKey === todayKey;
        const isSelected = selectedKey && dKey === selectedKey;
        const isInactiveByStatus = isCurrentMonth && !wasEmployeeActiveOnDate(employee, dKey, {});
        
        // Datos de asistencia
        // F1.5: un registro de otro proyecto efectivo no se muestra acá — el
        // día se ve vacío para este panel. Flag OFF ⇒ entityInScope true ⇒
        // paridad legacy exacta.
        const attKey = `${employee.id}-${dKey}`;
        const storedAtt = state.attendance[attKey];
        const att = (storedAtt && entityInScope(storedAtt)) ? storedAtt : null;
        const isPresent = att && att.present;
        const checkColor = getCheckColor(att, d.date);
        const positionMarkers = _positionMarkerData(att, employee);
        const expectedHours = toFiniteNumber(getActiveDayHours(state)?.[dKey], 0, true)
            || toFiniteNumber(getActivePayrollSettings(state).regularHoursPerDay, 8, true);
        const workedHours = toFiniteNumber(att?.hoursWorked);
        const showWorkedHours = isPresent && (
            !hideRegularHours
            || workedHours !== expectedHours
            || checkColor === 'check-holiday'
        );
        
        // Estados de Pago
        const isInPeriod = isDateInPayPeriod(dKey, payPeriod);
        const isPaid = isPayday(dKey, payPeriod);
        
        // Clases CSS
        const classes = [
            'calendar-day',
            !isCurrentMonth ? 'other-month' : '',
            isToday ? 'today' : '',
            isSelected ? 'selected' : '',
            isPresent ? 'has-attendance' : '',
            isInactiveByStatus ? 'calendar-day-inactive' : '',
            checkColor,
            isInPeriod ? 'calendar-day-pay-period' : '',
            isPaid ? 'calendar-payday' : ''
        ].filter(Boolean).join(' ');

        // Tooltip y Marcadores
        const tooltip = isToday ? 'Hoy (Día Actual)' : (isPresent ? `${workedHours}h trabajadas` : (isPaid ? 'Día de Pago' : ''));
        const todayIcon = isToday ? '<span class="today-marker">🎯</span>' : '';
        const paydayIcon = isPaid ? `<div class="payday-indicator" title="Día de Pago">${icons.get('zap', { size: 10 })}</div>` : '';
        const moneyIcon = isPaid ? `<span class="money-badge">💰</span>` : '';
        const positionTooltip = positionMarkers.map(pos => `${pos.name}: ${pos.hours}h`).join('\n');
        const inactiveTooltip = isInactiveByStatus ? 'Empleado inactivo segun historial en esta fecha' : '';
        const enrichedTooltip = [tooltip, positionTooltip, inactiveTooltip].filter(Boolean).join('\n');
        const positionDots = positionMarkers.length ? `
            <span class="calendar-position-dots" aria-hidden="true">
                ${positionMarkers.slice(0, 3).map(pos => `
                    <span class="calendar-position-dot" style="--pos-color: ${safeColor(pos.color)};" title="${escapeAttr(`${pos.name}: ${pos.hours}h`)}"></span>
                `).join('')}
                ${positionMarkers.length > 3 ? `<span class="calendar-position-more">+${positionMarkers.length - 3}</span>` : ''}
            </span>
        ` : '';

        return `
            <div class="${classes}" title="${escapeAttr(enrichedTooltip)}"
                 ${selectAction && isCurrentMonth ? `role="button" tabindex="0" data-cv-select-action="${escapeAttr(selectAction)}" data-cv-date="${dKey}"` : ''}>
                <span class="day-number">${d.date.getDate()}</span>
                ${showWorkedHours ? `<span class="hours-dot">${workedHours}h</span>` : ''}
                ${positionDots}
                ${todayIcon}
                ${paydayIcon}
                ${moneyIcon}
            </div>
        `;
    }).join('');

    return `
        <div class="calendar-container premium-calendar" data-calendar-display="${isPeriodView ? 'period' : 'month'}">
            ${isPeriodView ? `
                <div class="calendar-header calendar-period-header">
                    <div class="calendar-month-title">${formatPayPeriodRange(periodDates)}</div>
                </div>
            ` : `
                <div class="calendar-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                    <button class="nav-btn" type="button" data-cv-nav-action="${escapeAttr(navAction)}" data-cv-delta="-1" aria-label="Mes anterior"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>
                    <div class="calendar-month-title" style="font-weight: 700; color: #f1f5f9; font-size: 0.9rem;">
                        ${formatMonthYear(month)}
                    </div>
                    <button class="nav-btn" type="button" data-cv-nav-action="${escapeAttr(navAction)}" data-cv-delta="1" aria-label="Mes siguiente"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
                </div>
            `}
            
            <div class="calendar-grid">
                ${dayNames.map(name => `<div class="calendar-day-name">${name}</div>`).join('')}
                ${leadingPeriodCells}
                ${daysHTML}
            </div>

            ${showLegend ? `
                <div class="calendar-mini-legend" style="margin-top: 16px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.05); display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px;">
                    <div style="display: flex; align-items: center; gap: 8px; font-size: 0.7rem; color: #94a3b8;">
                        <div style="width: 12px; height: 12px; border: 2px solid #06b6d4; border-radius: 3px;"></div>
                        <span>Periodo Pago</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px; font-size: 0.7rem; color: #94a3b8;">
                        <div style="width: 12px; height: 12px; border: 2px solid #fbbf24; background: rgba(251,191,36,0.1); border-radius: 3px;"></div>
                        <span>Día de Pago 💰</span>
                    </div>
                </div>
            ` : ''}
        </div>
    `;
}
