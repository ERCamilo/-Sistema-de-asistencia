import { buildEmployeeAssignmentReport } from './EmployeeAssignmentReport.js';
import { buildLeaderExcelLoanPresentation, normalizeLoanPositionLayout } from './EmployeeReportExcelLoans.js';
import { getEmployeePositionAssignment } from '../employees/EmployeePositionAssignments.js';
import { renderPayrollLeaderAdjustments } from '../payroll/PayrollLeaderAdjustments.js';
import { getActivePayrollSettings, getActiveDayHours } from '../payroll/ActivePayrollSettings.js';
import icons from '../../ui/IconSystem.js';
import { EmptyState } from '../../components/EmptyState.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js'; // REQ-R1B-04
import { safePositionColor } from '../employees/PositionVisuals.js';

const _DATE_PICKER_FN_MAP = {
    'AnalyticsUI.selectStartDate': (arg) => window.AnalyticsUI?.selectStartDate?.(arg),
    'AnalyticsUI.changeStartDatePickerMonth': (arg) => window.AnalyticsUI?.changeStartDatePickerMonth?.(arg),
    'AnalyticsUI.selectEndDate': (arg) => window.AnalyticsUI?.selectEndDate?.(arg),
    'AnalyticsUI.changeEndDatePickerMonth': (arg) => window.AnalyticsUI?.changeEndDatePickerMonth?.(arg),
    'AnalyticsUI.selectEmployeeReportStartDate': (arg) => window.AnalyticsUI?.selectEmployeeReportStartDate?.(arg),
    'AnalyticsUI.changeEmployeeReportStartPickerMonth': (arg) => window.AnalyticsUI?.changeEmployeeReportStartPickerMonth?.(arg),
    'AnalyticsUI.selectEmployeeReportEndDate': (arg) => window.AnalyticsUI?.selectEmployeeReportEndDate?.(arg),
    'AnalyticsUI.changeEmployeeReportEndPickerMonth': (arg) => window.AnalyticsUI?.changeEmployeeReportEndPickerMonth?.(arg)
};

function _dispatchDatePickerFn(fnName, arg) {
    if (Object.hasOwn(_DATE_PICKER_FN_MAP, fnName)) _DATE_PICKER_FN_MAP[fnName](arg);
}

// ============================================
// 🎯 EVENT DELEGATION (data-analytics-action)
// ============================================
const _ANALYTICS_ACTION_MAP = {
    'set-dashboard-chart': (chart) => window.AnalyticsUI?.setDashboardChart?.(chart),
    'toggle-start-date-picker': () => window.AnalyticsUI?.toggleStartDatePicker?.(),
    'toggle-end-date-picker': () => window.AnalyticsUI?.toggleEndDatePicker?.(),
    'set-dashboard-this-week': () => window.AnalyticsUI?.setDashboardThisWeek?.(),
    'set-dashboard-this-month': () => window.AnalyticsUI?.setDashboardThisMonth?.(),
    'set-dashboard-last-30-days': () => window.AnalyticsUI?.setDashboardLast30Days?.(),
    'set-dashboard-pay-period': () => window.AnalyticsUI?.setDashboardPayPeriod?.(),
    'change-report-view-mode': (mode) => window.AnalyticsUI?.changeReportViewMode?.(mode),
    'open-export-excel-modal': () => window.AnalyticsUI?.openExportExcelModal?.(),
    'close-export-excel-modal': () => window.AnalyticsUI?.closeExportExcelModal?.(),
    'toggle-export-option': (option) => window.AnalyticsUI?.toggleExportOption?.(option),
    'set-loan-position-layout': (mode) => window.AnalyticsUI?.setLoanPositionLayout?.(mode),
    'confirm-export-excel': () => window.AnalyticsUI?.confirmExportExcel?.(),
    'export-employee-report-excel': () => window.AnalyticsUI?.openExportExcelModal?.(),
    'toggle-employee-report-start-picker': () => window.AnalyticsUI?.toggleEmployeeReportStartPicker?.(),
    'toggle-employee-report-end-picker': () => window.AnalyticsUI?.toggleEmployeeReportEndPicker?.(),
    'set-employee-report-this-week': () => window.AnalyticsUI?.setEmployeeReportThisWeek?.(),
    'set-employee-report-this-month': () => window.AnalyticsUI?.setEmployeeReportThisMonth?.(),
    'set-employee-report-pay-period': () => window.AnalyticsUI?.setEmployeeReportPayPeriod?.(),
    'open-past-periods-modal': (val, el) => window.AnalyticsUI?.openPastPeriodsModal?.(val || el?.dataset?.target),
    'close-past-periods-modal': () => window.AnalyticsUI?.closePastPeriodsModal?.(),
    'select-past-period': (_, el) => {
        const start = el?.dataset?.start;
        const end = el?.dataset?.end;
        window.AnalyticsUI?.selectPastPeriodRange?.(start, end);
    },
    'toggle-position-collapse': (id) => window.AnalyticsUI?.togglePositionCollapse?.(id),
    'date-picker-prev': (_, el, e) => { e?.stopPropagation(); _dispatchDatePickerFn(el.dataset.fn, -1); },
    'date-picker-next': (_, el, e) => { e?.stopPropagation(); _dispatchDatePickerFn(el.dataset.fn, 1); },
    'date-picker-select': (_, el, e) => { e?.stopPropagation(); _dispatchDatePickerFn(el.dataset.fn, el.dataset.date); },
    'stop-propagation': (_, _el, e) => { e?.stopPropagation(); }
};

function _handleAnalyticsClick(e) {
    const target = e.target.closest('[data-analytics-action]');
    if (!target) return;
    const action = target.dataset.analyticsAction;
    if (!Object.hasOwn(_ANALYTICS_ACTION_MAP, action)) return;
    const handler = _ANALYTICS_ACTION_MAP[action];
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    handler(arg, target, e);
}

function _handleAnalyticsKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target.closest('[data-analytics-action]');
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'A') return;
    if (target.getAttribute('role') !== 'button') return;
    e.preventDefault();
    _handleAnalyticsClick(e);
}

const _ANALYTICS_CHANGE_MAP = {
    'employee-report-start-date': (val) => window.AnalyticsUI?.selectEmployeeReportStartDate?.(val),
    'employee-report-end-date': (val) => window.AnalyticsUI?.selectEmployeeReportEndDate?.(val),
    'dashboard-start-date': (val) => window.AnalyticsUI?.selectStartDate?.(val),
    'dashboard-end-date': (val) => window.AnalyticsUI?.selectEndDate?.(val)
};

function _handleAnalyticsChange(e) {
    const target = e.target.closest('[data-analytics-change]');
    if (!target) return;
    const action = target.dataset.analyticsChange;
    if (!Object.hasOwn(_ANALYTICS_CHANGE_MAP, action)) return;
    const handler = _ANALYTICS_CHANGE_MAP[action];
    handler(target.value, target, e);
}

let _analyticsDelegationAttached = false;
function _attachAnalyticsDelegation() {
    if (_analyticsDelegationAttached) return;
    document.addEventListener('click', _handleAnalyticsClick);
    document.addEventListener('keydown', _handleAnalyticsKeydown);
    document.addEventListener('change', _handleAnalyticsChange);
    _analyticsDelegationAttached = true;
}
_attachAnalyticsDelegation();

import { memoCache } from '../../utils/MemoCache.js';
import { stateManager, toFiniteNumber } from '../../core/AppState.js';
import { entityInScope, peekEntityScope } from '../projects/ProjectContext.js';
import { getDateKey, parseDate, formatDate, formatDateShort, isDayHoliday, formatMonthYear, formatDateRangeWithMonth, wasEmployeeActiveInRange, isDateInPayPeriod, isPayday } from '../../utils/DateUtils.js';
import { buildEmployeeReportData } from './EmployeeReportData.js';
import { DashboardDateManagerV2, EmployeeReportDateManagerV2 } from '../../utils/DateManagers.js';
import { ensureExcelJSLoaded } from '../../utils/LazyExcelJS.js';
import { ensureChartJsLoaded } from '../../utils/LazyCDN.js';
import payrollClosureStore from '../payroll/PayrollClosureStore.js';

let context = null;
let dashboardDateManagerV2 = null;
let employeeReportDateManagerV2 = null;
let activeCharts = {};

export function init(ctx) {
    context = ctx;
    // Instantiate managers with context
    dashboardDateManagerV2 = new DashboardDateManagerV2(ctx.state, ctx.saveToLocalStorage);
    employeeReportDateManagerV2 = new EmployeeReportDateManagerV2(ctx.state, ctx.saveToLocalStorage);
}

// Reportes muestran solo la obra activa: los empleados se filtran por obra
// (la asistencia se busca por empleado). Todo lo demás, incluidas las
// escrituras (rangos de fechas, modales), va directo al estado real.
let scopedEmployeesMemo = { source: null, projectId: null, list: null };
let scopedStateMemo = { target: null, proxy: null };
function scopedEmployees(target) {
    const source = target.employees || [];
    const scope = peekEntityScope();
    const projectId = scope?.enabled ? String(scope.projectId || '') : '';
    if (!projectId) return source;
    if (scopedEmployeesMemo.source !== source || scopedEmployeesMemo.projectId !== projectId) {
        scopedEmployeesMemo = { source, projectId, list: source.filter(employee => entityInScope(employee, scope)) };
    }
    return scopedEmployeesMemo.list;
}
function getState() {
    const target = context.state;
    if (scopedStateMemo.target !== target) {
        scopedStateMemo = {
            target,
            proxy: new Proxy(target, {
                get(obj, key) {
                    return key === 'employees' ? scopedEmployees(obj) : obj[key];
                },
                set(obj, key, value) {
                    obj[key] = value;
                    return true;
                }
            })
        };
    }
    return scopedStateMemo.proxy;
}
export { getState as getReportsState };

/**
 * Inicializa un gráfico de forma segura, destruyendo cualquier instancia previa
 * vinculada a la misma 'key' lógica para evitar errores de canvas en uso.
 */
async function initChartSafely(canvasId, chartKey, config) {
    const ctx = document.getElementById(canvasId);
    if (!ctx) return;

    // ⚡ Lazy-load Chart.js on first chart render (Sprint 5).
    // After the first chart, the global is cached and subsequent calls are
    // instant. If the user never opens the Analytics tab, Chart.js is never
    // downloaded — saving ~200 KB of script parse on every page load.
    if (!window.Chart) {
        try {
            await ensureChartJsLoaded();
        } catch (err) {
            console.error('Failed to load Chart.js:', err);
            return;
        }
    }
    if (!window.Chart) return; // Still not loaded somehow

    // 1. Limpieza: Si ya existe un gráfico para esta función, destruirlo
    if (activeCharts[chartKey]) {
        try {
            activeCharts[chartKey].destroy();
        } catch (e) {
            console.warn(`Error al destruir gráfico previo (${chartKey}):`, e);
        }
        delete activeCharts[chartKey];
    }

    // 2. Doble verificación: Chart.js a veces deja rastro en el contexto
    // Buscamos si hay un gráfico huérfano en este canvas específico
    const existingChart = Chart.getChart(ctx);
    if (existingChart) {
        existingChart.destroy();
    }

    // 3. Creación de la nueva instancia
    try {
        activeCharts[chartKey] = new Chart(ctx, config);
    } catch (error) {
        console.error(`Error crítico al inicializar gráfico ${chartKey}:`, error);
    }
}

// ============================================
// DASHBOARD TAB
// ============================================

export function DashboardTab() {
    if (dashboardDateManagerV2) dashboardDateManagerV2.initializeDates();
    const state = getState();
    return `
        <div class="dashboard-container">
            ${DashboardControls()}
            ${DashboardContent()}
            ${state?.showPastPeriodsModal ? PastPeriodsModal() : ''}
        </div>
    `;
}

function DashboardControls() {
    const state = getState();
    const startDate = state.dashboardStartDate;
    const endDate = state.dashboardEndDate;
    const startDateKey = getDateKey(startDate || new Date());
    const endDateKey = getDateKey(endDate || new Date());

    return `
        <div style="background: #1e293b; border-radius: 12px; padding: 20px; margin-bottom: 20px; border: 1px solid #334155;">
            <!-- Selector de Gráfico -->
            <div style="margin-bottom: 20px;">
                <div style="font-size: 0.875rem; font-weight: 600; color: #94a3b8; margin-bottom: 12px;">
                    TIPO DE VISUALIZACIÓN
                </div>
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px;">
                    <button type="button" data-analytics-action="set-dashboard-chart" data-value="attendance" class="dashboard-chart-btn ${state.dashboardChart === 'attendance' ? 'active' : ''}">${icons.get('reports')} Asistencia</button>
                    <button type="button" data-analytics-action="set-dashboard-chart" data-value="hours" class="dashboard-chart-btn ${state.dashboardChart === 'hours' ? 'active' : ''}">${icons.get('info')} Horas</button>
                    <button type="button" data-analytics-action="set-dashboard-chart" data-value="positions" class="dashboard-chart-btn ${state.dashboardChart === 'positions' ? 'active' : ''}">${icons.get('palette')} Posiciones</button>
                    <button type="button" data-analytics-action="set-dashboard-chart" data-value="top10" class="dashboard-chart-btn ${state.dashboardChart === 'top10' ? 'active' : ''}">${icons.get('rocket')} Top 10</button>
                    <button type="button" data-analytics-action="set-dashboard-chart" data-value="heatmap" class="dashboard-chart-btn ${state.dashboardChart === 'heatmap' ? 'active' : ''}">${icons.get('zap')} Mapa Calor</button>
                </div>
            </div>
            
            <!--Selector de Rango de Fechas-->
            <div style="margin-bottom: 20px;">
                <div style="font-size: 0.875rem; font-weight: 600; color: #94a3b8; margin-bottom: 12px;">
                    PERÍODO DE ANÁLISIS
                </div>
                <div style="display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end;">
                    <div style="flex: 1; min-width: 140px;">
                        <label for="dashboardStartDate" style="font-size: 0.75rem; color: #94a3b8; display: block; margin-bottom: 6px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.025em;">Desde:</label>
                        <input type="date" id="dashboardStartDate" class="form-input report-date-input"
                            data-analytics-change="dashboard-start-date"
                            value="${startDateKey}"
                            max="${endDateKey}"
                            aria-label="Fecha de inicio del dashboard"
                            style="background: #0f172a; border: 1px solid #334155; color: #f1f5f9; padding: 10px 12px; border-radius: 6px; font-size: 0.875rem; width: 100%; color-scheme: dark; cursor: pointer; box-sizing: border-box; height: 42px;">
                    </div>
                    <div style="flex: 1; min-width: 140px;">
                        <label for="dashboardEndDate" style="font-size: 0.75rem; color: #94a3b8; display: block; margin-bottom: 6px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.025em;">Hasta:</label>
                        <input type="date" id="dashboardEndDate" class="form-input report-date-input"
                            data-analytics-change="dashboard-end-date"
                            value="${endDateKey}"
                            min="${startDateKey}"
                            aria-label="Fecha final del dashboard"
                            style="background: #0f172a; border: 1px solid #334155; color: #f1f5f9; padding: 10px 12px; border-radius: 6px; font-size: 0.875rem; width: 100%; color-scheme: dark; cursor: pointer; box-sizing: border-box; height: 42px;">
                    </div>
                    <div style="display: flex; flex-wrap: wrap; gap: 6px; flex: 1; min-width: 200px;">
                        <button type="button" data-analytics-action="set-dashboard-this-week" style="flex: 1; background: #1e293b; border: 1px solid #334155; color: #06b6d4; padding: 10px 12px; border-radius: 6px; font-size: 0.75rem; font-weight: 600; white-space: nowrap; height: 42px;">Esta Semana</button>
                        <button type="button" data-analytics-action="set-dashboard-this-month" style="flex: 1; background: #1e293b; border: 1px solid #334155; color: #06b6d4; padding: 10px 12px; border-radius: 6px; font-size: 0.75rem; font-weight: 600; white-space: nowrap; height: 42px;">Este Mes</button>
                        <button type="button" data-analytics-action="set-dashboard-last-30-days" style="flex: 1; background: #1e293b; border: 1px solid #334155; color: #06b6d4; padding: 10px 12px; border-radius: 6px; font-size: 0.75rem; font-weight: 600; white-space: nowrap; height: 42px;">Últimos 30</button>
                        <button type="button" data-analytics-action="set-dashboard-pay-period" style="flex: 1; min-width: 120px; background: rgba(139, 92, 246, 0.1); border: 1px solid rgba(139, 92, 246, 0.4); color: #c4b5fd; padding: 10px 12px; border-radius: 6px; font-size: 0.75rem; font-weight: 700; white-space: nowrap; height: 42px;">${icons.get('calendar', { size: 14 })} Período Actual</button>
                        <button type="button" data-analytics-action="open-past-periods-modal" data-target="dashboard" style="flex: 1; min-width: 130px; background: #1e293b; border: 1px solid #475569; color: #06b6d4; padding: 10px 12px; border-radius: 6px; font-size: 0.75rem; font-weight: 600; cursor: pointer; white-space: nowrap; height: 42px; display: inline-flex; align-items: center; justify-content: center; gap: 6px;">${icons.get('clock', { size: 14 }) || icons.get('calendar', { size: 14 })} Períodos Anteriores</button>
                    </div>
                </div>
            </div>
        </div>
    `;
}

function DashboardContent() {
    const state = getState();
    const chart = state.dashboardChart;

    if (chart === 'attendance') return AttendanceChart();
    if (chart === 'hours') return HoursChart();
    if (chart === 'positions') return PositionsChart();
    if (chart === 'top10') return Top10Chart();
    if (chart === 'heatmap') return HeatmapChart();

    return GeneratedReport();
}

// ... DatePickers for Dashboard ...
function DashboardStartDatePicker() {
    const state = getState();
    const month = state.startDatePickerMonth;
    return generateDatePicker(month, state.dashboardStartDate, 'AnalyticsUI.selectStartDate', 'AnalyticsUI.changeStartDatePickerMonth');
}

function DashboardEndDatePicker() {
    const state = getState();
    const month = state.endDatePickerMonth;
    return generateDatePicker(month, state.dashboardEndDate, 'AnalyticsUI.selectEndDate', 'AnalyticsUI.changeEndDatePickerMonth');
}

// ... Charts implementation ...
function AttendanceChart() {
    const chartId = 'attendanceChart-' + Date.now();
    setTimeout(() => {
        const data = getAttendanceChartData();
        initChartSafely(chartId, 'dashboardAttendance', {
            type: 'line',
            data: {
                labels: data.labels,
                datasets: [
                    { label: 'Presentes', data: data.present, borderColor: '#10b981', backgroundColor: 'rgba(16, 185, 129, 0.1)', borderWidth: 3, tension: 0.4, fill: true, pointRadius: 5 },
                    { label: 'Ausentes', data: data.absent, borderColor: '#ef4444', backgroundColor: 'rgba(239, 68, 68, 0.1)', borderWidth: 3, tension: 0.4, fill: true, pointRadius: 5 }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { color: '#f1f5f9' } } }, scales: { y: { ticks: { color: '#94a3b8' }, grid: { color: '#334155' } }, x: { ticks: { color: '#94a3b8' }, grid: { color: '#334155' } } } }
        });
    }, 100);

    return `
        <div style="background: #1e293b; border-radius: 12px; padding: 24px; border: 1px solid #334155;">
            <h3 style="margin: 0 0 20px 0; color: #f1f5f9; font-size: 1.25rem;">${icons.get('reports')} Tendencia de Asistencia</h3>
            <div style="height: 400px;"><canvas id="${chartId}"></canvas></div>
            ${ GeneratedReport() }
        </div>`;
}

function getAttendanceChartData() {
    const state = getState();
    const cacheKey = 'chart-attendance';
    const deps = [state.dashboardStartDate, state.dashboardEndDate, state.employees.length];

    return memoCache.get(cacheKey, () => {
        const startDate = parseDate(state.dashboardStartDate);
        const endDate = parseDate(state.dashboardEndDate);
        const activeEmployees = state.employees.filter(e => e.active);
        const totalEmployees = activeEmployees.length;
        const labels = [], present = [], absent = [];

        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            const dateKey = getDateKey(new Date(d));
            labels.push(formatDateShort(new Date(d)));
            let presentCount = 0;
            activeEmployees.forEach(emp => {
                const key = `${ emp.id }-${ dateKey }`;
                const att = state.attendance[key];
                if (att && att.present) presentCount++;
            });
            present.push(presentCount);
            absent.push(totalEmployees - presentCount);
        }
        return { labels, present, absent };
    }, deps);
}

function HoursChart() {
    const chartId = 'hoursChart-' + Date.now();
    setTimeout(() => {
        const data = getHoursChartData();
        initChartSafely(chartId, 'dashboardHours', {
            type: 'bar',
            data: {
                labels: data.labels,
                datasets: [
                    { label: 'Horas Regulares', data: data.regular, backgroundColor: '#10b981', borderRadius: 6 },
                    { label: 'Horas Extras', data: data.overtime, backgroundColor: '#3b82f6', borderRadius: 6 },
                    { label: 'Horas Festivas', data: data.holiday, backgroundColor: '#f59e0b', borderRadius: 6 }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { color: '#94a3b8' } }, y: { stacked: true, beginAtZero: true, ticks: { color: '#94a3b8' } } }, plugins: { legend: { labels: { color: '#f1f5f9' } } } }
        });
    }, 100);

    return `
    <div style="background: #1e293b; border-radius: 12px; padding: 24px; border: 1px solid #334155;">
             <h3 style="margin: 0 0 20px 0; color: #f1f5f9; font-size: 1.25rem;">${icons.get('info')} Horas Trabajadas por Período</h3>
             <div style="height: 400px;"><canvas id="${chartId}"></canvas></div>
             ${ GeneratedReport() }
        </div>`;
}

function getHoursChartData() {
    const state = getState();
    const cacheKey = 'chart-hours';
    const deps = [state.dashboardStartDate, state.dashboardEndDate, state.employees.length];

    return memoCache.get(cacheKey, () => {
        const startDate = parseDate(state.dashboardStartDate);
        const endDate = parseDate(state.dashboardEndDate);
        const weeks = {};

        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            const date = new Date(d);
            const weekStart = new Date(date);
            const day = weekStart.getDay();
            const diff = (day === 0 ? -6 : 1) - day;
            weekStart.setDate(weekStart.getDate() + diff);
            const weekKey = getDateKey(weekStart);

            if (!weeks[weekKey]) weeks[weekKey] = { label: 'Semana ' + formatDateShort(weekStart), regular: 0, overtime: 0, holiday: 0 };

            const dateKey = getDateKey(date);
            const isHoliday = isDayHoliday(date, getActivePayrollSettings(state).holidays);

            state.employees.filter(e => e.active).forEach(emp => {
                const key = `${ emp.id }-${ dateKey }`;
                const att = state.attendance[key];
                if (att && att.present) {
                    const hrs = toFiniteNumber(att.hoursWorked);
                    const regDay = toFiniteNumber(getActivePayrollSettings(state).regularHoursPerDay, 8, true);
                    const regularHours = Math.min(hrs, regDay);
                    if (isHoliday || att.isHoliday) weeks[weekKey].holiday += hrs;
                    else {
                        weeks[weekKey].regular += regularHours;
                        if (hrs > regDay) weeks[weekKey].overtime += hrs - regDay;
                    }
                }
            });
        }
        const sortedWeeks = Object.keys(weeks).sort();
        return {
            labels: sortedWeeks.map(k => weeks[k].label),
            regular: sortedWeeks.map(k => weeks[k].regular),
            overtime: sortedWeeks.map(k => weeks[k].overtime),
            holiday: sortedWeeks.map(k => weeks[k].holiday)
        };
    }, deps);
}

function PositionsChart() {
    const chartId = 'positionsChart-' + Date.now();
    setTimeout(() => {
        const data = getPositionsChartData();
        initChartSafely(chartId, 'dashboardPositions', {
            type: 'doughnut',
            data: {
                labels: data.labels,
                datasets: [{ data: data.values, backgroundColor: data.colors, borderColor: '#1e293b', borderWidth: 3 }]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'right', labels: { color: '#f1f5f9' } } } }
        });
    }, 100);
    return `
    <div style="background: #1e293b; border-radius: 12px; padding: 24px; border: 1px solid #334155;">
            <h3 style="margin: 0 0 20px 0; color: #f1f5f9; font-size: 1.25rem;">${icons.get('palette')} Distribución por Posición</h3>
            <div style="height: 400px;"><canvas id="${chartId}"></canvas></div>
            ${ GeneratedReport() }
        </div>`;
}

function getPositionsChartData() {
    const state = getState();
    const activeEmployees = state.employees.filter(e => e.active);
    const positionCounts = {};
    const positionColors = {};

    activeEmployees.forEach(emp => {
        const posId = emp.positions?.[0];
        if (posId) {
            positionCounts[posId] = (positionCounts[posId] || 0) + 1;
            const pos = state.positions.find(p => p.id === posId);
            if (pos) positionColors[posId] = pos.color;
        }
    });

    return {
        labels: Object.keys(positionCounts).map(id => {
            const pos = state.positions.find(p => p.id === id);
            return pos ? pos.name : id;
        }),
        values: Object.values(positionCounts),
        colors: Object.keys(positionCounts).map(id => positionColors[id] || '#64748b')
    };
}

function Top10Chart() {
    const chartId = 'top10Chart-' + Date.now();
    setTimeout(() => {
        const data = getTop10ChartData();
        initChartSafely(chartId, 'dashboardTop10', {
            type: 'bar',
            data: {
                labels: data.labels,
                datasets: [
                    { label: 'Horas Regulares', data: data.regular, backgroundColor: '#10b981', borderRadius: 6 },
                    { label: 'Horas Extras', data: data.overtime, backgroundColor: '#3b82f6', borderRadius: 6 }
                ]
            },
            options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { color: '#94a3b8' } }, y: { stacked: true, ticks: { color: '#94a3b8' } } }, plugins: { legend: { labels: { color: '#f1f5f9' } } } }
        });
    }, 100);
    return `
        <div style="background: #1e293b; border-radius: 12px; padding: 24px; border: 1px solid #334155;">
            <h3 style="margin: 0 0 20px 0; color: #f1f5f9; font-size: 1.25rem;">${icons.get('rocket')} Top 10 Empleados</h3>
            <div style="height: 500px;"><canvas id="${chartId}"></canvas></div>
            ${ GeneratedReport() }
        </div>`;
}

function getTop10ChartData() {
    const state = getState();
    const startDate = parseDate(state.dashboardStartDate);
    const endDate = parseDate(state.dashboardEndDate);
    const activeEmployees = state.employees.filter(e => e.active);

    const employeeHours = activeEmployees.map(emp => {
        let regular = 0, overtime = 0;
        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            const key = `${ emp.id }-${ getDateKey(new Date(d))}`;
    const att = state.attendance[key];
    if (att && att.present) {
        const hrs = toFiniteNumber(att.hoursWorked);
        const regDay = toFiniteNumber(getActivePayrollSettings(state).regularHoursPerDay, 8, true);
        const regHours = Math.min(hrs, regDay);
        regular += regHours;
        if (hrs > regDay) overtime += hrs - regDay;
    }
}
return { name: `[${emp.number}] ${emp.name}`, regular, overtime, total: regular + overtime };
    });

employeeHours.sort((a, b) => b.total - a.total);
const top10 = employeeHours.slice(0, 10);

return {
    labels: top10.map(e => e.name),
    regular: top10.map(e => e.regular),
    overtime: top10.map(e => e.overtime)
};
}

function HeatmapChart() {
    const data = getHeatmapData();
    return `
        <div style="background: #1e293b; border-radius: 12px; padding: 24px; border: 1px solid #334155;">
            <h3 style="margin: 0 0 20px 0; color: #f1f5f9; font-size: 1.25rem;">${icons.get('zap')} Mapa de Calor</h3>
            <div style="overflow-x: auto;">
                <table style="width: 100%; border-collapse: separate; border-spacing: 4px;">
                    <thead><tr><th style="color:#94a3b8">Semana</th>${['D', 'L', 'M', 'M', 'J', 'V', 'S'].map(d => `<th style="color:#94a3b8">${d}</th>`).join('')}</tr></thead>
                    <tbody>
                        ${data.weeks.map((week, idx) => `<tr><td style="color:#f1f5f9">Sem ${idx + 1}</td>${week.days.map(d => {
        const bg = d.percentage >= 90 ? '#10b981' : d.percentage >= 75 ? '#f59e0b' : d.percentage >= 50 ? '#f97316' : '#ef4444';
        const opacity = Math.round((d.percentage / 100) * 255).toString(16).padStart(2, '0');
        return `<td style="padding:16px;text-align:center;background:${bg}${opacity};border-radius:8px;color:white" title="${d.date}: ${d.percentage}%">
                                <div style="font-weight:700">${d.percentage}%</div>
                            </td>`;
    }).join('')}</tr>`).join('')}
                    </tbody>
                </table>
            </div>
            ${GeneratedReport()}
        </div>`;
}

function getHeatmapData() {
    const state = getState();
    const startDate = parseDate(state.dashboardStartDate);
    const endDate = parseDate(state.dashboardEndDate);
    const activeEmployees = state.employees.filter(e => e.active);
    const totalEmployees = activeEmployees.length;

    const weeks = [];
    let currentWeek = [];
    const weekStart = new Date(startDate);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());

    for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
        const date = new Date(d);
        const dateKey = getDateKey(date);
        let presentCount = 0;
        activeEmployees.forEach(emp => {
            const att = state.attendance[`${emp.id}-${dateKey}`];
            if (att && att.present) presentCount++;
        });
        const percentage = totalEmployees > 0 ? Math.round((presentCount / totalEmployees) * 100) : 0;

        currentWeek.push({ date: formatDateShort(date), present: presentCount, total: totalEmployees, percentage });

        if (date.getDay() === 6 || date.getTime() === parseDate(state.dashboardEndDate).getTime()) {
            while (currentWeek.length < 7 && currentWeek[0]) currentWeek.unshift({ date: '', percentage: 0 }); // Pad start
            while (currentWeek.length < 7) currentWeek.push({ date: '', percentage: 0 }); // Pad end
            weeks.push({ days: currentWeek });
            currentWeek = [];
        }
    }
    return { weeks };
}

function GeneratedReport() {
    const state = getState();
    const startDate = state.dashboardStartDate;
    const endDate = state.dashboardEndDate;
    const reportData = calculateReportData(startDate, endDate);
    return `
        <div class="report-section-card" style="margin-top: 20px;">
            <div class="report-section-title-wrap">
                <div class="report-section-icon-box">
                    ${icons.get('reports') || icons.get('info')}
                </div>
                <div class="report-section-title-col">
                    <h3 class="report-section-title">Resumen General</h3>
                    <div class="report-section-subtitle">${formatDateShort(startDate)} – ${formatDateShort(endDate)}</div>
                </div>
            </div>
            <div class="report-dashboard-kpi-grid">
                <div class="report-dashboard-kpi-card">
                    <span class="report-dashboard-kpi-label">Total Empleados Activos</span>
                    <span class="report-dashboard-kpi-num">${reportData.totalEmployees}</span>
                </div>
                <div class="report-dashboard-kpi-card">
                    <span class="report-dashboard-kpi-label">Días en el Período</span>
                    <span class="report-dashboard-kpi-num" style="color: var(--accent);">${reportData.workDays}</span>
                </div>
            </div>
        </div>`;
}

function calculateReportData(startDate, endDate) {
    const state = getState();
    const start = parseDate(startDate);
    const end = parseDate(endDate);
    const activeEmployees = state.employees.filter(e => e.active);
    let workDays = 0;
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) workDays++;
    return { totalEmployees: activeEmployees.length, workDays };
}

// ----------------------------------------------------
// REPORTS TAB & EMPLOYEE REPORTS
// ----------------------------------------------------

export function ReportsTab() {
    const state = getState();
    const reportType = state.reportViewMode || 'employee-report';
    const isDashboard = reportType === 'dashboard';

    return `
        <div>
            <div class="date-controls">
                <div class="view-controls">
                    <button type="button" class="view-btn ${!isDashboard ? 'active' : ''}" data-analytics-action="change-report-view-mode" data-value="employee-report">${icons.get('info')} Reporte Personal</button>
                    <button type="button" class="view-btn ${isDashboard ? 'active' : ''}" data-analytics-action="change-report-view-mode" data-value="dashboard">${icons.get('chevron-right')} Gráficas</button>
                </div>
            </div>
            ${isDashboard ? DashboardTab() : EmployeeReportTab()}
        </div>
    `;
}

function EmployeeReportTab() {
    if (employeeReportDateManagerV2) employeeReportDateManagerV2.initializeDates();
    const state = getState();
    return `
        <div style="max-width: 100%; margin: 0 auto;">
            ${ EmployeeReportControls() }
            ${ EmployeeReportContent() }
            ${ state?.showExcelExportModal ? ExcelExportOptionsModal() : '' }
            ${ state?.showPastPeriodsModal ? PastPeriodsModal() : '' }
        </div>
    `;
}

export function ExcelExportOptionsModal() {
    const state = getState();
    const opts = {
        loanPositionLayout: 'separate',
        useFormulas: true,
        includeHiddenInactive: true,
        padNumericalGaps: true,
        dualTotalColumns: true,
        leadersFirst: true,
        mergeHeaders: true,
        enableAutoFilter: true,
        ...(state.excelExportOptions || {})
    };

    const optionsList = [
        {
            key: 'useFormulas',
            title: 'Fórmulas dinámicas de Excel (=SUM)',
            desc: 'Calcula los totales usando fórmulas nativas en lugar de valores fijos quemados.'
        },
        {
            key: 'includeHiddenInactive',
            title: 'Filas ocultas para inactivos (Líderes)',
            desc: 'Incluye a empleados inactivos con 0 días en su orden numérico pero con fila oculta en Excel.'
        },
        {
            key: 'padNumericalGaps',
            title: 'Rellenar huecos numéricos en fichas (Líderes)',
            desc: 'Inserta filas vacías ocultas para números de ficha sin registrar entre el primer y último empleado.'
        },
        {
            key: 'dualTotalColumns',
            title: 'Columnas duales de total (Exportado / Calculado)',
            desc: 'Muestra dos columnas de totales para auditoría en vez de una sola columna.'
        },
        {
            key: 'leadersFirst',
            title: 'Hojas de Líderes antes que Posiciones',
            desc: 'Coloca las pestañas de líderes primero en la jerarquía del libro de cálculo.'
        },
        {
            key: 'mergeHeaders',
            title: 'Combinar encabezados multinivel',
            desc: 'Combina verticalmente los títulos de columnas entre la fila 1 y la fila 2 de fechas.'
        },
        {
            key: 'enableAutoFilter',
            title: 'Filtro automático de tablas (AutoFilter)',
            desc: 'Activa las flechas de filtro de Excel en la fila de encabezados para filtrar y ordenar columnas.'
        }
    ];

    return `
        <div class="modal-backdrop" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; z-index: 9999; padding: 16px;">
            <div style="background: #1e293b; border: 1px solid #334155; border-radius: 16px; max-width: 540px; width: 100%; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.6); overflow: hidden;">
                
                <!-- Modal Header -->
                <div style="padding: 20px 24px; border-bottom: 1px solid #334155; display: flex; justify-content: space-between; align-items: center; background: #0f172a;">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <div style="background: rgba(16, 185, 129, 0.15); color: #10b981; padding: 8px; border-radius: 10px;">
                            ${icons.get('export', { size: 22 })}
                        </div>
                        <div>
                            <h3 style="margin: 0; color: #f8fafc; font-size: 1.125rem; font-weight: 700;">Configurar Exportación Excel</h3>
                            <p style="margin: 2px 0 0 0; color: #94a3b8; font-size: 0.75rem;">Diagnóstico y personalización del reporte .xlsx</p>
                        </div>
                    </div>
                    <button type="button" data-analytics-action="close-export-excel-modal" style="background: transparent; border: none; color: #94a3b8; cursor: pointer; padding: 6px; border-radius: 6px; display: flex; align-items: center; justify-content: center;">
                        ${icons.get('x', { size: 20 })}
                    </button>
                </div>

                <!-- Modal Body: Switches -->
                <div style="padding: 20px 24px; max-height: 60vh; overflow-y: auto;">
                    <fieldset style="border:0;padding:0;margin:0 0 18px;min-width:0;">
                        <legend style="color:var(--text,#f4f6fa);font-weight:600;margin-bottom:10px;">Posiciones de préstamo</legend>
                        <div role="group" aria-label="Presentación de posiciones de préstamo" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">
                            ${[['separate', 'Filas separadas', 'Una fila por puesto'], ['inline', 'En la fila principal', 'Días amarillos con notas']].map(([mode, title, detail]) => {
                                const selected = normalizeLoanPositionLayout(opts.loanPositionLayout) === mode;
                                return `<button type="button" data-analytics-action="set-loan-position-layout" data-excel-loan-layout="${mode}" data-value="${mode}" aria-pressed="${selected}"
                                    style="min-height:76px;min-width:0;padding:12px;text-align:left;border-radius:12px;border:1px solid ${selected ? 'var(--accent,#06b6d4)' : 'var(--border,#334155)'};background:${selected ? 'var(--panel-2,#1b273d)' : 'transparent'};color:var(--text,#f4f6fa);cursor:pointer;">
                                    <strong style="display:block;font-size:13px;">${title}</strong><span style="display:block;margin-top:5px;font-size:12px;color:var(--text-dim,#a4b1c7);">${detail}</span>
                                </button>`;
                            }).join('')}
                        </div>
                    </fieldset>
                    <p style="margin: 0 0 16px 0; color: #cbd5e1; font-size: 0.8125rem; line-height: 1.4;">
                        Activa o desactiva opciones de forma individual para probar compatibilidad con tu versión de Microsoft Excel:
                    </p>

                    <div style="display: flex; flex-direction: column; gap: 10px;">
                        ${optionsList.map(opt => {
                            const isChecked = opts[opt.key] !== false;
                            return `
                                <div style="background: #0f172a; border: 1px solid ${isChecked ? '#059669' : '#334155'}; border-radius: 10px; padding: 12px 16px; display: flex; justify-content: space-between; align-items: center; gap: 12px; transition: border-color 0.2s;">
                                    <div style="flex: 1;">
                                        <div style="font-size: 0.875rem; font-weight: 600; color: #f1f5f9; margin-bottom: 2px;">
                                            ${opt.title}
                                        </div>
                                        <div style="font-size: 0.75rem; color: #94a3b8; line-height: 1.3;">
                                            ${opt.desc}
                                        </div>
                                    </div>
                                    <button type="button" data-analytics-action="toggle-export-option" data-value="${opt.key}"
                                        style="background: ${isChecked ? '#10b981' : '#334155'}; border: none; width: 48px; height: 26px; border-radius: 13px; position: relative; cursor: pointer; flex-shrink: 0; transition: background 0.2s;">
                                        <span style="position: absolute; top: 3px; ${isChecked ? 'right: 3px;' : 'left: 3px;'} width: 20px; height: 20px; border-radius: 10px; background: white; transition: all 0.2s; box-shadow: 0 2px 4px rgba(0,0,0,0.2);"></span>
                                    </button>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>

                <!-- Modal Footer -->
                <div style="padding: 16px 24px; border-top: 1px solid #334155; display: flex; justify-content: flex-end; gap: 12px; background: #0f172a;">
                    <button type="button" data-analytics-action="close-export-excel-modal"
                        style="background: #334155; border: none; color: #cbd5e1; padding: 10px 18px; border-radius: 8px; font-weight: 600; font-size: 0.875rem; cursor: pointer;">
                        Cancelar
                    </button>
                    <button type="button" data-analytics-action="confirm-export-excel"
                        style="background: linear-gradient(135deg, #10b981, #059669); border: none; color: white; padding: 10px 22px; border-radius: 8px; font-weight: 600; font-size: 0.875rem; cursor: pointer; display: flex; align-items: center; gap: 8px; box-shadow: 0 4px 12px rgba(16, 185, 129, 0.3);">
                        ${icons.get('download', { size: 16 })} Descargar Excel
                    </button>
                </div>
            </div>
        </div>
    `;
}

export function EmployeeReportControls() {
    const state = getState();
    const startDate = state.employeeReportStartDate;
    const endDate = state.employeeReportEndDate;
    const startDateKey = getDateKey(startDate || new Date());
    const endDateKey = getDateKey(endDate || new Date());
    return `
        <div class="report-controls-card">
             <div class="report-controls-header">
                <div class="report-controls-title-group">
                    <div class="report-kicker-chip">
                        <span class="report-kicker-dot"></span>
                        Reporte de Personal
                    </div>
                    <div class="report-title-row">
                        <div class="report-icon-box">
                            ${icons.get('reports', { size: 20 })}
                        </div>
                        <h2 class="report-title">Reporte de Empleados</h2>
                    </div>
                </div>
                <button type="button" data-analytics-action="export-employee-report-excel" class="report-excel-btn">
                    ${icons.get('export', { size: 18 })}
                    <span>Exportar Excel</span>
                </button>
             </div>

             <div class="report-controls-body">
                 <div class="report-dates-grid">
                     <div class="report-date-field">
                        <label for="employeeReportStartDate" class="report-date-label">Desde:</label>
                        <input type="date" id="employeeReportStartDate" class="report-date-input"
                            data-analytics-change="employee-report-start-date"
                            value="${startDateKey}"
                            max="${endDateKey}"
                            aria-label="Fecha de inicio del reporte">
                     </div>

                     <div class="report-date-field">
                        <label for="employeeReportEndDate" class="report-date-label">Hasta:</label>
                        <input type="date" id="employeeReportEndDate" class="report-date-input"
                            data-analytics-change="employee-report-end-date"
                            value="${endDateKey}"
                            min="${startDateKey}"
                            aria-label="Fecha final del reporte">
                     </div>
                 </div>

                 <div class="report-presets-grid">
                    <button type="button" data-analytics-action="set-employee-report-this-week" class="report-preset-btn hv-bg hv-bdim">
                        Esta Semana
                    </button>
                    <button type="button" data-analytics-action="set-employee-report-this-month" class="report-preset-btn hv-bg hv-bdim">
                        Este Mes
                    </button>
                    <button type="button" data-analytics-action="set-employee-report-pay-period" class="report-preset-btn report-preset-btn--highlight">
                        ${icons.get('calendar', { size: 14 })}
                        <span>Período Actual</span>
                    </button>
                    <button type="button" data-analytics-action="open-past-periods-modal" data-target="employee-report" class="report-preset-btn hv-bg hv-bdim">
                        ${icons.get('clock', { size: 14 }) || icons.get('calendar', { size: 14 })}
                        <span>Períodos Anteriores</span>
                    </button>
                 </div>
             </div>
        </div>`;
}

function EmployeeReportContent() {
    const reportData = calculateEmployeeReportData();
    if (reportData.positions.length === 0) {
        return EmptyState.render({
            icon: 'analytics',
            title: 'No hay datos para mostrar',
            description: 'Ajusta el período o registra asistencia para ver el reporte.',
            size: 'large'
        });
    }
    return `<div>
        ${ EmployeeReportGeneralSection(reportData) }
        ${renderPayrollLeaderAdjustments(reportData.assignmentPayroll?.groups || [], { readOnly: true })}
                ${ reportData.positions.map(posData => EmployeeReportPositionSection(posData, reportData.days)).join('') }
            </div>`;
}

function EmployeeReportGeneralSection(reportData) {
    const state = getState();
    const collapses = state.collapsedPositions || {};
    const isCollapsed = collapses['general'] !== false; // Colapsado por defecto si es undefined o true
    const allEmployeesMap = new Map();

    reportData.positions.forEach(posData => {
        posData.employees.forEach(empData => {
            if (!allEmployeesMap.has(empData.id)) {
                allEmployeesMap.set(empData.id, { ...empData, daysWorked: 0, totalHours: 0, totalDays: 0, dayValues: {} });
            }
            const employee = allEmployeesMap.get(empData.id);
            Object.keys(empData.dayValues).forEach(dateKey => {
                if (!employee.dayValues[dateKey]) { employee.dayValues[dateKey] = 0; employee.daysWorked++; }
                employee.dayValues[dateKey] += empData.dayValues[dateKey];
            });
        });
    });

    const allEmployees = Array.from(allEmployeesMap.values()).map(emp => {
        emp.totalDays = Object.values(emp.dayValues).reduce((sum, val) => sum + val, 0);
        reportData.days.forEach(day => {
            const att = state.attendance[`${emp.id}-${getDateKey(day.date)}`];
            if (att && att.present) emp.totalHours += toFiniteNumber(att.hoursWorked);
        });
        return emp;
    });
    allEmployees.sort((a, b) => String(a.number ?? '').localeCompare(String(b.number ?? ''), undefined, { numeric: true }));

    const totalDaysWorked = allEmployees.reduce((sum, e) => sum + (e.totalDays || 0), 0);
    const totalHoursWorked = allEmployees.reduce((sum, e) => sum + (e.totalHours || 0), 0);

    return `<div class="report-section-card">
                <div role="button" tabindex="0" data-analytics-action="toggle-position-collapse" data-value="general" class="report-section-header ${isCollapsed ? '' : 'is-open'}">
                    <div class="report-section-title-wrap">
                        <div class="report-section-icon-box">
                            ${icons.get('reports') || icons.get('info')}
                        </div>
                        <div class="report-section-title-col">
                            <h3 class="report-section-title">Resumen General</h3>
                            <div class="report-section-subtitle">Consolidado general de todo el personal</div>
                        </div>
                    </div>
                    <div class="report-section-meta">
                        <span class="report-count-badge">${allEmployees.length} empleados</span>
                        <span class="report-section-chevron ${isCollapsed ? '' : 'expanded'}" aria-hidden="true">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
                        </span>
                    </div>
                </div>

                <div class="report-summary-kpis">
                    <div class="report-kpi-chip">
                        <span class="report-kpi-label">Empleados</span>
                        <span class="report-kpi-value">${allEmployees.length}</span>
                    </div>
                    <div class="report-kpi-chip">
                        <span class="report-kpi-label">Jornadas Totales</span>
                        <span class="report-kpi-value" style="color: var(--success);">${Number(totalDaysWorked.toFixed(2))}</span>
                    </div>
                    <div class="report-kpi-chip">
                        <span class="report-kpi-label">Horas Totales</span>
                        <span class="report-kpi-value" style="color: var(--accent);">${totalHoursWorked.toFixed(1)}h</span>
                    </div>
                    <div class="report-kpi-chip">
                        <span class="report-kpi-label">Días en Rango</span>
                        <span class="report-kpi-value">${reportData.days.length}</span>
                    </div>
                </div>

                ${ isCollapsed ? '' : `<div class="report-table-collapse-body sticky-table-container modern-scroll" data-preserve-scroll="analytics-general-table">${EmployeeReportGeneralTable(allEmployees, reportData.days)}</div>` }
            </div>`;
}

export function EmployeeReportGeneralTable(employees, days) {
    const state = getState();
    return `<div class="responsive-table-wrapper" role="region" aria-label="Reporte general de empleados" tabindex="0"><table style="width: 100%; border-collapse: separate; border-spacing: 0; font-size: 0.875rem;">
                <thead>
                    <tr>
                        <th class="sticky-column" style="padding: 12px 8px; color: #94a3b8; text-align: left; width: 32px; min-width: 32px; background: #1e293b; border-bottom: 1px solid #334155;">#</th>
                        <th class="sticky-column-2" style="padding: 12px 8px; color: #94a3b8; text-align: left; width: 130px; min-width: 130px; max-width: 130px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: #1e293b; border-bottom: 1px solid #334155;">Empleado</th>
                        ${days.map(d => `<th style="background: #1e293b; border-bottom: 1px solid #334155; padding: 8px 4px; text-align: center; color: ${d.isHoliday ? '#f59e0b' : '#94a3b8'}; font-size: 0.7rem; min-width: 32px;">
                            <div style="font-size: 0.65rem; color: ${d.isHoliday ? '#f59e0b' : '#64748b'};">${['D', 'L', 'M', 'X', 'J', 'V', 'S'][d.date.getDay()]}</div><div>${d.date.getDate()}</div>
                        </th>`).join('')}
                        <th style="background: #1e293b; border-bottom: 1px solid #334155; padding: 12px 8px; color: #10b981; min-width: 50px;">Días</th>
                        <th style="background: #1e293b; border-bottom: 1px solid #334155; padding: 12px 8px; color: #3b82f6; min-width: 50px;">Horas</th>
                    </tr>
                </thead>
                <tbody>
                    ${employees.map((emp, idx) => `
                        <tr style="background: ${idx % 2 === 0 ? '#0f172a' : '#1e293b'};">
                            <td class="sticky-column" style="padding: 10px 8px; color: #94a3b8; border-bottom: 1px solid #334155; background: inherit; width: 32px; min-width: 32px;">${escapeHTML(String(emp.number ?? ''))}</td>
                            <td class="sticky-column-2" style="padding: 10px 8px; color: #f1f5f9; border-bottom: 1px solid #334155; background: inherit; width: 130px; min-width: 130px; max-width: 130px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(emp.name)}">${escapeHTML(emp.name)}</td>
                            ${days.map(d => {
                                const dateKey = getDateKey(d.date);
                                const val = emp.dayValues[dateKey];
                                const att = state?.attendance?.[`${emp.id}-${dateKey}`];
                                const isHoliday = Boolean(d.isHoliday || att?.isHoliday);

                                const empPositions = (state?.positions || []).filter(p => 
                                    (emp.positions && emp.positions.includes(p.id)) || emp.position === p.id
                                );
                                const workingDays = (empPositions.length > 0 && empPositions[0].workingDays)
                                    ? (emp.customWorkingDays?.[empPositions[0].id] || empPositions[0].workingDays)
                                    : [1, 2, 3, 4, 5];
                                const isRestDay = Boolean(att?.isRestDay || !workingDays.includes(d.date.getDay()));

                                let color = '#334155';
                                let text = '-';
                                let cellTitle = '';
                                if (val > 0) {
                                    text = Number(val.toFixed(3));
                                    if (isHoliday || isRestDay) {
                                        color = '#f59e0b'; // Amarillo SOLO para día libre o festivo
                                        cellTitle = isHoliday ? `Día festivo (${val}d)` : `Día libre trabajado (${val}d)`;
                                    } else if (val < 1) {
                                        color = '#ef4444'; // Rojo cuando se trabajó menos de 1 día completo (0.9)
                                        cellTitle = `Jornada parcial (${val}d)`;
                                    } else if (val > 1) {
                                        color = '#3b82f6'; // Azul cuando se trabajó más de 1 día completo (1.3)
                                        cellTitle = `Horas extras / jornada extendida (${val}d)`;
                                    } else {
                                        color = '#10b981'; // Verde cuando se trabajó 1 día regular completo (1.0)
                                        text = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="display: inline-block; vertical-align: middle;" aria-label="Jornada regular"><path d="M20 6L9 17l-5-5"/></svg>`;
                                        cellTitle = `Jornada regular (${val}d)`;
                                    }
                                }
                                return `<td style="padding: 10px 4px; text-align: center; color: ${color}; border-bottom: 1px solid #1e293b; font-weight: 700;" ${cellTitle ? `title="${cellTitle}"` : ''}>${text}</td>`;
                            }).join('')}
                            <td style="padding: 10px 8px; text-align: center; color: #10b981; border-bottom: 1px solid #1e293b;">${Number(emp.totalDays.toFixed(3))}</td>
                            <td style="padding: 10px 8px; text-align: center; color: #3b82f6; border-bottom: 1px solid #1e293b;">${emp.totalHours.toFixed(2)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table></div>`;
}

function EmployeeReportPositionSection(posData, days) {
    const state = getState();
    const collapses = state.collapsedPositions || {};
    const isCollapsed = collapses[posData.position.id] !== false; // Colapsado por defecto si es undefined o true
    const totalPositionDays = posData.employees.reduce((acc, emp) => acc + (emp.total || 0), 0);
    const safePosId = escapeAttr(posData.position.id);
    const safeColor = safePositionColor(posData.position.color, '#64748b');

    return `<div class="report-section-card">
                <div role="button" tabindex="0" data-analytics-action="toggle-position-collapse" data-value="${safePosId}" class="report-section-header ${isCollapsed ? '' : 'is-open'}">
                    <div class="report-section-title-wrap">
                        <div class="report-position-dot" style="background: ${safeColor}; color: ${safeColor};"></div>
                        <div class="report-section-title-col">
                            <h3 class="report-section-title">${escapeHTML(posData.position.name)}</h3>
                            <div class="report-section-subtitle">${posData.employees.length} ${posData.employees.length === 1 ? 'empleado' : 'empleados'} &bull; ${Number(totalPositionDays.toFixed(2))} jornadas</div>
                        </div>
                    </div>
                    <div class="report-section-meta">
                        <span class="report-count-badge">${posData.employees.length}</span>
                        <span class="report-section-chevron ${isCollapsed ? '' : 'expanded'}" aria-hidden="true">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
                        </span>
                    </div>
                </div>
                ${ isCollapsed ? '' : `<div class="report-table-collapse-body sticky-table-container modern-scroll" data-preserve-scroll="analytics-pos-${safePosId}">${EmployeeReportTable(posData, days)}</div>` }
            </div>`;
}

function EmployeeReportTable(posData, days) {
    const state = getState();
    return `<table style="width: 100%; border-collapse: separate; border-spacing: 0; font-size: 0.875rem;">
                <thead>
                    <tr>
                        <th class="sticky-column" style="padding: 12px 8px; color: #94a3b8; text-align: left; width: 32px; min-width: 32px; background: #1e293b; border-bottom: 1px solid #334155;">#</th>
                        <th class="sticky-column-2" style="padding: 12px 8px; color: #94a3b8; text-align: left; width: 130px; min-width: 130px; max-width: 130px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: #1e293b; border-bottom: 1px solid #334155;">Nombre</th>
                        ${days.map(d => `<th style="padding: 8px 4px; text-align: center; color: ${d.isHoliday ? '#f59e0b' : '#94a3b8'}; background: #1e293b; border-bottom: 1px solid #334155; min-width: 32px; font-size: 0.75rem;">
                            <div style="font-size: 0.65rem; color: ${d.isHoliday ? '#f59e0b' : '#64748b'};">${['D', 'L', 'M', 'X', 'J', 'V', 'S'][d.date.getDay()]}</div>
                            <div>${d.date.getDate()}</div>
                        </th>`).join('')}
                        <th style="padding: 12px 8px; color: #10b981; background: #1e293b; border-bottom: 1px solid #334155; min-width: 60px;">TOTAL</th>
                    </tr>
                </thead>
                <tbody>
                    ${posData.employees.map(emp => `
                        <tr style="border-bottom: 1px solid #334155;">
                            <td class="sticky-column" style="padding: 12px 8px; color: #f1f5f9; background: inherit; width: 32px; min-width: 32px;">${escapeHTML(String(emp.number ?? ''))}</td>
                            <td class="sticky-column-2" style="padding: 12px 8px; color: #f1f5f9; background: inherit; width: 130px; min-width: 130px; max-width: 130px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(emp.name)}">${escapeHTML(emp.name)}</td>
                            ${days.map(d => {
                                const dateKey = getDateKey(d.date);
                                const val = emp.dayValues[dateKey] || 0;
                                const workingDays = emp.customWorkingDays?.[posData.position.id] 
                                    || posData.position.workingDays 
                                    || [1, 2, 3, 4, 5];
                                const att = state?.attendance?.[`${emp.id}-${dateKey}`];
                                const isHoliday = Boolean(d.isHoliday || att?.isHoliday);
                                const isRestDay = Boolean(att?.isRestDay || !workingDays.includes(d.date.getDay()));

                                let color = '#334155';
                                let cellTitle = '';
                                if (val > 0) {
                                    if (isHoliday || isRestDay) {
                                        color = '#f59e0b'; // Amarillo SOLO para día libre o festivo
                                        cellTitle = isHoliday ? `Día festivo (${val}d)` : `Día libre trabajado (${val}d)`;
                                    } else if (val < 1) {
                                        color = '#ef4444'; // Rojo cuando se trabajó menos de 1 día completo (0.9)
                                        cellTitle = `Jornada parcial (${val}d)`;
                                    } else if (val > 1) {
                                        color = '#3b82f6'; // Azul cuando se trabajó más de 1 día completo (1.3)
                                        cellTitle = `Horas extras / jornada extendida (${val}d)`;
                                    } else {
                                        color = '#10b981'; // Verde cuando se trabajó 1 día regular completo (1.0)
                                        cellTitle = `Jornada regular (${val}d)`;
                                    }
                                }
                                return `<td style="padding: 8px 4px; text-align: center; background: ${color}; color: white; font-weight: 600;" ${cellTitle ? `title="${cellTitle}"` : ''}>${val > 0 ? Number(val.toFixed(3)) : '0'}</td>`;
                            }).join('')}
                            <td style="padding: 12px 8px; text-align: center; color: #10b981; background: #0f172a;">${Number(emp.total.toFixed(3))}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>`;
}

function calculateEmployeeReportData() {
    const state = getState();
    const startDate = state.employeeReportStartDate;
    const endDate = state.employeeReportEndDate;
    const startDateObj = parseDate(startDate);
    const endDateObj = parseDate(endDate);

    const days = [];
    for (let d = new Date(startDateObj); d <= endDateObj; d.setDate(d.getDate() + 1)) {
        const date = new Date(d);
        days.push({ date: date, isHoliday: isDayHoliday(date, getActivePayrollSettings(state).holidays) });
    }

    // El armado vive en EmployeeReportData (puro, testeado). Regla que arregla
    // el bug de campo 2026-07-10: EL HISTORIAL MANDA — los días registrados con
    // una posición desasignada o desactivada siguen apareciendo bajo ella.
    const report = buildEmployeeReportData({
        employees: state.employees,
        positions: state.positions,
        attendance: state.attendance,
        days,
        startDate,
        endDate,
        regularHours: getActivePayrollSettings(state).regularHoursPerDay,
        holidayFactor: getActivePayrollSettings(state).holidayFactor,
        leaders: state.leaders,
        settings: state.settings,
        restDayFactor: state.settings.restDayFactor
    });
    if (report.leaderPositions) report.assignmentPayroll = buildEmployeeAssignmentReport({
        state, settings: getActivePayrollSettings(state), report,
        periodStart: getDateKey(parseDate(startDate)), periodEnd: getDateKey(parseDate(endDate)),
        projectId: peekEntityScope().projectId || 'legacy', ownerId: globalThis.currentUser?.uid || 'local'
    });
    return report;
}

// ✅ wasEmployeeActiveInRange migrado a js/modules/utils/DateUtils.js

function EmployeeReportStartDatePicker() {
    const state = getState();
    return generateDatePicker(state.employeeReportStartPickerMonth, state.employeeReportStartDate, 'AnalyticsUI.selectEmployeeReportStartDate', 'AnalyticsUI.changeEmployeeReportStartPickerMonth');
}

function EmployeeReportEndDatePicker() {
    const state = getState();
    return generateDatePicker(state.employeeReportEndPickerMonth, state.employeeReportEndDate, 'AnalyticsUI.selectEmployeeReportEndDate', 'AnalyticsUI.changeEmployeeReportEndPickerMonth');
}

function generateDatePicker(month, selectedDate, selectFunc, changeMonthFunc) {
    const state = getState();
    const y = month.getFullYear(), m = month.getMonth();
    const first = new Date(y, m, 1);
    const last = new Date(y, m + 1, 0);
    const days = [];
    const start = first.getDay();
    for (let i = 0; i < start; i++) days.push({ date: new Date(y, m, -start + i + 1), currentMonth: false });
    for (let i = 1; i <= last.getDate(); i++) days.push({ date: new Date(y, m, i), currentMonth: true });
    const remaining = 42 - days.length;
    for (let i = 1; i <= remaining; i++) days.push({ date: new Date(y, m + 1, i), currentMonth: false });

    const selectedDateKey = selectedDate ? getDateKey(selectedDate) : null;
    const todayKey = getDateKey(new Date());
    const payPeriod = getActivePayrollSettings(state).payPeriod;

    return `<div class="date-picker" data-analytics-action="stop-propagation">
        <div class="date-picker-header">
            <button type="button" class="date-btn" style="width:32px;height:32px;font-size:1rem;" data-analytics-action="date-picker-prev" data-fn="${escapeAttr(changeMonthFunc)}" aria-label="Mes anterior">${icons.get('chevron-left')}</button>
            <div class="date-picker-month">${formatMonthYear(month)}</div>
            <button type="button" class="date-btn" style="width:32px;height:32px;font-size:1rem;" data-analytics-action="date-picker-next" data-fn="${escapeAttr(changeMonthFunc)}" aria-label="Mes siguiente">${icons.get('chevron-right')}</button>
        </div>
        <div class="date-picker-grid">
            ${['D', 'L', 'M', 'X', 'J', 'V', 'S'].map(d => `<div class="date-picker-day-label">${d}</div>`).join('')}
            ${days.map(d => {
        const dateKey = getDateKey(d.date);
        const isSelected = selectedDateKey === dateKey;
        const isToday = todayKey === dateKey;
        const isCurrentMonth = d.currentMonth;
        const isInPayPeriod = isCurrentMonth && isDateInPayPeriod(dateKey, payPeriod);
        const isWorkPayday = isCurrentMonth && isPayday(dateKey, payPeriod);

        let cls = ['date-picker-day'];
        if (isSelected) cls.push('selected');
        if (isToday) cls.push('today');
        if (!isCurrentMonth) cls.push('other-month');
        if (isInPayPeriod) cls.push('date-picker-day-pay-period');
        if (isWorkPayday) cls.push('date-picker-day-payday');

        const paydayIconHTML = isWorkPayday ? `<span class="payday-icon" style="top:2px; right:2px;" aria-label="Día de pago">${icons.get('dollar', { size: 10 }) || '·'}</span>` : '';

        return `<div role="button" tabindex="0" class="${cls.join(' ')}" data-analytics-action="date-picker-select" data-fn="${escapeAttr(selectFunc)}" data-date="${dateKey}" aria-label="${dateKey}">
                    ${d.date.getDate()}
                    ${paydayIconHTML}
                </div>`;
    }).join('')}
        </div>
    </div>`;
}

// ============================================
// EXPORT FUNCTIONS & WINDOW HANDLERS
// ============================================

export function setDashboardChart(chartType) {
    getState().dashboardChart = chartType;
    context.render();
}
export function toggleStartDatePicker() { dashboardDateManagerV2.toggleStartPicker(); context.render(); }
export function toggleEndDatePicker() { dashboardDateManagerV2.toggleEndPicker(); context.render(); }
export function changeStartDatePickerMonth(delta) { dashboardDateManagerV2.changeStartMonth(delta); context.render(); }
export function changeEndDatePickerMonth(delta) { dashboardDateManagerV2.changeEndMonth(delta); context.render(); }
export function selectStartDate(dateStr) { 
    if (dashboardDateManagerV2) dashboardDateManagerV2.selectStartDate(dateStr); 
    memoCache.clear('chart-'); 
    context.render(); 
}
export function selectEndDate(dateStr) { 
    if (dashboardDateManagerV2) dashboardDateManagerV2.selectEndDate(dateStr); 
    memoCache.clear('chart-'); 
    context.render(); 
}
export function setDashboardThisWeek() { dashboardDateManagerV2.setThisWeek(); memoCache.clear('chart-'); context.render(); }
export function setDashboardThisMonth() { dashboardDateManagerV2.setThisMonth(); memoCache.clear('chart-'); context.render(); }
export function setDashboardLast30Days() { dashboardDateManagerV2.setLast30Days(); memoCache.clear('chart-'); context.render(); }
export function setDashboardPayPeriod() { dashboardDateManagerV2.setPayPeriod(); memoCache.clear('chart-'); context.render(); }

export function changeReportViewMode(mode) { getState().reportViewMode = mode; context.render(); }
export function toggleEmployeeReportStartPicker() { employeeReportDateManagerV2?.toggleStartPicker?.(); context.render(); }
export function toggleEmployeeReportEndPicker() { employeeReportDateManagerV2?.toggleEndPicker?.(); context.render(); }
export function changeEmployeeReportStartPickerMonth(delta) { employeeReportDateManagerV2?.changeStartMonth?.(delta); context.render(); }
export function changeEmployeeReportEndPickerMonth(delta) { employeeReportDateManagerV2?.changeEndMonth?.(delta); context.render(); }
export function selectEmployeeReportStartDate(dateStr) { 
    if (employeeReportDateManagerV2) employeeReportDateManagerV2.selectStartDate(dateStr); 
    memoCache.clear('report-'); 
    context.render(); 
    if (context?.services?.ensureAttendanceRange) {
        const state = getState();
        context.services.ensureAttendanceRange(
            getDateKey(state.employeeReportStartDate),
            getDateKey(state.employeeReportEndDate)
        ).then(() => {
            memoCache.clear('report-');
            context.render();
        }).catch(() => {});
    }
}
export function selectEmployeeReportEndDate(dateStr) { 
    if (employeeReportDateManagerV2) employeeReportDateManagerV2.selectEndDate(dateStr); 
    memoCache.clear('report-'); 
    context.render(); 
    if (context?.services?.ensureAttendanceRange) {
        const state = getState();
        context.services.ensureAttendanceRange(
            getDateKey(state.employeeReportStartDate),
            getDateKey(state.employeeReportEndDate)
        ).then(() => {
            memoCache.clear('report-');
            context.render();
        }).catch(() => {});
    }
}
export function setEmployeeReportThisWeek() { 
    employeeReportDateManagerV2.setThisWeek(); 
    memoCache.clear('report-'); 
    context.render(); 
    if (context?.services?.ensureAttendanceRange) {
        const state = getState();
        context.services.ensureAttendanceRange(
            getDateKey(state.employeeReportStartDate),
            getDateKey(state.employeeReportEndDate)
        ).then(() => {
            memoCache.clear('report-');
            context.render();
        }).catch(() => {});
    }
}
export function setEmployeeReportThisMonth() { 
    employeeReportDateManagerV2.setThisMonth(); 
    memoCache.clear('report-'); 
    context.render(); 
    if (context?.services?.ensureAttendanceRange) {
        const state = getState();
        context.services.ensureAttendanceRange(
            getDateKey(state.employeeReportStartDate),
            getDateKey(state.employeeReportEndDate)
        ).then(() => {
            memoCache.clear('report-');
            context.render();
        }).catch(() => {});
    }
}
export function setEmployeeReportLast30Days() { 
    employeeReportDateManagerV2.setLast30Days(); 
    memoCache.clear('report-'); 
    context.render(); 
    if (context?.services?.ensureAttendanceRange) {
        const state = getState();
        context.services.ensureAttendanceRange(
            getDateKey(state.employeeReportStartDate),
            getDateKey(state.employeeReportEndDate)
        ).then(() => {
            memoCache.clear('report-');
            context.render();
        }).catch(() => {});
    }
}
export function setEmployeeReportPayPeriod() { 
    employeeReportDateManagerV2.setPayPeriod(); 
    memoCache.clear('report-'); 
    context.render(); 
    if (context?.services?.ensureAttendanceRange) {
        const state = getState();
        context.services.ensureAttendanceRange(
            getDateKey(state.employeeReportStartDate),
            getDateKey(state.employeeReportEndDate)
        ).then(() => {
            memoCache.clear('report-');
            context.render();
        }).catch(() => {});
    }
}
export function togglePositionCollapse(id) {
    const state = getState();
    if (!state.collapsedPositions) state.collapsedPositions = {};
    
    // Si no está definido (undefined), se asume que está colapsado (true)
    const current = state.collapsedPositions[id] !== false;
    state.collapsedPositions[id] = !current;
    
    context.render();
}

export async function exportEmployeeReportExcel() {
    const state = getState();
    try {
        await context.services.ensureAttendanceRange(
            getDateKey(parseDate(state.employeeReportStartDate)),
            getDateKey(parseDate(state.employeeReportEndDate))
        );
    } catch (err) {
        console.error('Failed to load attendance range:', err);
        window.showNotification?.('No se pudo cargar el período completo. Verifica tu conexión.', 'error');
        return;
    }
    const reportData = calculateEmployeeReportData();
    if (reportData.positions.length === 0) {
        if (window.showNotification) window.showNotification('No hay datos para exportar', 'error');
        return;
    }
    if (window.showNotification) window.showNotification('Generando Excel...', 'info');

    // ⚡ Lazy-load ExcelJS on demand (Sprint 5 — saves ~5s from initial page load).
    // First call downloads & parses the ~2 MB UMD bundle; subsequent calls are instant.
    try {
        await ensureExcelJSLoaded();
    } catch (err) {
        console.error('Failed to load ExcelJS:', err);
        if (window.showNotification) {
            window.showNotification('Error: no se pudo cargar la librería de Excel. Verifica tu conexión.', 'error');
        }
        return;
    }

    if (window.ExcelJS) {
        const workbook = new window.ExcelJS.Workbook();
        workbook.creator = state.settings.companyName;
        workbook.created = new Date();
        const startLabel = formatDateShort(state.employeeReportStartDate);
        const endLabel = formatDateShort(state.employeeReportEndDate);
        const opts = {
            loanPositionLayout: 'separate',
            useFormulas: true,
            includeHiddenInactive: true,
            dualTotalColumns: true,
            leadersFirst: true,
            mergeHeaders: true,
            ...(state.excelExportOptions || {})
        };

        // -------- CONFIGURACIÓN DE ESTILOS --------
        const headerStyle = {
            font: { bold: true, color: { argb: 'FFFFFFFF' } },
            fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } },
            alignment: { vertical: 'middle', horizontal: 'center' },
            border: {
                top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' }
            }
        };

        const sundayStyle = {
            fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E1' } } // MistyRose (un rojo muy suave)
        };

        const dimmedFont = { color: { argb: 'FF94A3B8' }, italic: true };
        const loanCells = new WeakMap();
        const annotateLoanDays = (sheet, row, item, dateStartIndex) => {
            const cells = loanCells.get(sheet) || [];
            reportData.days.forEach((day, index) => {
                const date = getDateKey(day.date);
                if (!item.highlightedDates?.has(date)) return;
                const cell = row.getCell(dateStartIndex + index);
                cell.note = item.notes?.[date] || '';
                cells.push(cell);
            });
            loanCells.set(sheet, cells);
        };

        const getColumnLetter = (colIndex) => {
            let temp, letter = '';
            while (colIndex > 0) {
                temp = (colIndex - 1) % 26;
                letter = String.fromCharCode(temp + 65) + letter;
                colIndex = Math.floor((colIndex - temp - 1) / 26);
            }
            return letter;
        };

        const spanishDays = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

        const applyTableStyles = (sheet, dateStartIndex, dateEndIndex) => {
            // Estilo a las dos primeras filas (encabezado doble)
            [1, 2].forEach(rowNum => {
                const row = sheet.getRow(rowNum);
                row.height = 25;
                row.eachCell((cell) => {
                    cell.style = headerStyle;
                });
            });

            // Resaltar Domingos en todo el rango de datos
            sheet.eachRow((row, rowNumber) => {
                for (let colIdx = dateStartIndex; colIdx <= dateEndIndex; colIdx++) {
                    const date = reportData.days[colIdx - dateStartIndex]?.date;
                    if (date && date.getDay() === 0) {
                        const cell = row.getCell(colIdx);
                        // Mezclamos el estilo (si es header mantenemos el color oscuro, si es data aplicamos el suave)
                        if (rowNumber > 2) {
                            cell.fill = sundayStyle.fill;
                        } else {
                            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF991B1B' } }; // Rojo oscuro para el header de domingo
                        }
                    }
                }
            });

            // Congelar Paneles (fijando fila 1 y 2 de encabezados y columnas de identificación)
            sheet.views = [
                {
                    state: 'frozen',
                    xSplit: dateStartIndex - 1,
                    ySplit: 2,
                    topLeftCell: getColumnLetter(dateStartIndex) + '3',
                    activePane: 'bottomRight'
                }
            ];

            // Formato de celdas de datos
            sheet.eachRow((row, rowNumber) => {
                if (rowNumber > 2) {
                    row.eachCell((cell, colNumber) => {
                        cell.alignment = { vertical: 'middle', horizontal: colNumber <= (dateStartIndex - 1) ? 'left' : 'center' };
                        if (typeof cell.value === 'number' || (cell.value && typeof cell.value === 'object' && cell.value.formula)) {
                            cell.numFmt = '0.00####';
                        }
                    });
                }
            });

            // Auto-filtro en la fila 2 de encabezados (si está habilitado)
            if (opts.enableAutoFilter !== false) {
                sheet.autoFilter = {
                    from: { row: 2, column: 1 },
                    to: { row: 2, column: sheet.columnCount }
                };
            }
            // Borrowed work stays yellow even on a Sunday; notes never replace numeric values.
            for (const cell of loanCells.get(sheet) || []) {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE69A' } };
                cell.font = { ...cell.font, color: { argb: 'FF171717' } };
            }
        };

        const dayColumns = reportData.days.map(d => ({
            header: spanishDays[d.date.getDay()], // Fila 1: Nombre del día
            key: getDateKey(d.date),
            width: 8
        }));

        const setupSheetHeaders = (sheet, extraColsBefore = 2, extraColsAfter = 2) => {
            const totalCols = extraColsBefore + reportData.days.length + extraColsAfter;

            // Fila 2: Sub-encabezado de números de fecha (ej. 1/8, 2/8...)
            const subHeaderRow = [];
            for (let i = 0; i < extraColsBefore; i++) subHeaderRow.push('');
            reportData.days.forEach(d => subHeaderRow.push(`${d.date.getDate()}/${d.date.getMonth() + 1}`));
            for (let i = 0; i < extraColsAfter; i++) subHeaderRow.push('');
            
            sheet.addRow(subHeaderRow);
            
            if (opts.mergeHeaders) {
                // Combinar celdas del encabezado izquierdo (filas 1 y 2)
                for (let i = 1; i <= extraColsBefore; i++) {
                    sheet.mergeCells(1, i, 2, i);
                }
                
                // Combinar celdas del encabezado derecho de Totales (filas 1 y 2)
                for (let i = 0; i < extraColsAfter; i++) {
                    const col = totalCols - i;
                    sheet.mergeCells(1, col, 2, col);
                }
            }
        };

        // -------- CÁLCULO DE MÉTRICAS GLOBALES PARA DASHBOARD --------
        const globalMetrics = {
            totalHours: 0,
            totalOvertime: 0,
            totalDays: 0,
            uniqueEmployees: new Set(),
            leaderStats: {},
            positionStats: {},
            holidays: []
        };

        // Identificar feriados en el rango
        reportData.days.forEach(d => {
            if (isDayHoliday(d.date, getActivePayrollSettings(state).holidays)) {
                globalMetrics.holidays.push(formatDate(d.date));
            }
        });

        // Procesar todos los datos para métricas
        reportData.positions.forEach(posData => {
            const pos = posData.position;
            const leader = state.leaders.find(l => l.id === pos.leaderId);
            const leaderName = leader ? leader.name : 'Sin Líder';

            if (!globalMetrics.positionStats[pos.name]) globalMetrics.positionStats[pos.name] = 0;
            if (!globalMetrics.leaderStats[leaderName]) globalMetrics.leaderStats[leaderName] = 0;

            posData.employees.forEach(emp => {
                globalMetrics.uniqueEmployees.add(emp.id);
                globalMetrics.totalDays += emp.total;
                
                Object.keys(emp.dayValues).forEach(dateKey => {
                    const att = state.attendance[`${emp.id}-${dateKey}`];
                    if (att && att.present) {
                        const hours = toFiniteNumber(att.hoursWorked);
                        const dayLimit = toFiniteNumber(getActiveDayHours(state)?.[dateKey], 0, true)
                            || toFiniteNumber(getActivePayrollSettings(state).regularHoursPerDay, 8, true);
                        const extra = Math.max(0, hours - dayLimit);
                        
                        globalMetrics.totalHours += hours;
                        globalMetrics.totalOvertime += extra;
                        globalMetrics.leaderStats[leaderName] += hours;
                        globalMetrics.positionStats[pos.name] += hours;
                    }
                });
            });
        });

        // -------- HOJA: DASHBOARD DE CONTROL --------
        const dashSheet = workbook.addWorksheet('Dashboard de Control');
        
        // Estilos para el Dashboard
        const titleStyle = { font: { size: 18, bold: true, color: { argb: 'FF1E293B' } } };
        const labelStyle = { font: { bold: true, color: { argb: 'FF64748B' } } };
        const kpiValueStyle = { font: { size: 14, bold: true, color: { argb: 'FF0F172A' } }, alignment: { horizontal: 'center' } };
        const kpiLabelStyle = { font: { size: 10, color: { argb: 'FF475569' } }, alignment: { horizontal: 'center' }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } } };

        // 1. Encabezado de la Compañía
        dashSheet.mergeCells('A1:E2');
        const titleCell = dashSheet.getCell('A1');
        titleCell.value = state.settings.companyName || 'Sistema de Asistencia';
        titleCell.style = titleStyle;
        titleCell.alignment = { vertical: 'middle', horizontal: 'left' };

        dashSheet.getCell('A3').value = 'REPORTE DE ASISTENCIA Y PRODUCTIVIDAD';
        dashSheet.getCell('A3').font = { bold: true, color: { argb: 'FF334155' } };

        // 2. Información General
        dashSheet.getCell('A5').value = 'Desde:'; dashSheet.getCell('A5').style = labelStyle;
        dashSheet.getCell('B5').value = formatDate(state.employeeReportStartDate);
        dashSheet.getCell('A6').value = 'Hasta:'; dashSheet.getCell('A6').style = labelStyle;
        dashSheet.getCell('B6').value = formatDate(state.employeeReportEndDate);
        dashSheet.getCell('D5').value = 'Fecha Reporte:'; dashSheet.getCell('D5').style = labelStyle;
        dashSheet.getCell('E5').value = new Date().toLocaleDateString();

        // 3. Tarjetas KPI
        const kpis = [
            { label: 'EMPLEADOS', value: globalMetrics.uniqueEmployees.size },
            { label: 'HORAS TOTALES', value: globalMetrics.totalHours },
            { label: 'HORAS EXTRAS', value: globalMetrics.totalOvertime },
            { label: 'DÍAS TRABAJADOS', value: globalMetrics.totalDays }
        ];

        kpis.forEach((kpi, i) => {
            const col = String.fromCharCode(65 + i); // A, B, C, D
            dashSheet.getCell(`${col}8`).value = kpi.label;
            dashSheet.getCell(`${col}8`).style = kpiLabelStyle;
            dashSheet.getCell(`${col}9`).value = Number(kpi.value);
            dashSheet.getCell(`${col}9`).style = kpiValueStyle;
            dashSheet.getCell(`${col}9`).numFmt = '0.00####';
            dashSheet.getColumn(col).width = 18;
        });

        // 4. Tablas de Resumen
        let currentRow = 12;

        // Resumen por Líder
        dashSheet.getCell(`A${currentRow}`).value = 'RESUMEN POR LÍDER';
        dashSheet.getCell(`A${currentRow}`).font = { bold: true };
        currentRow++;
        dashSheet.getCell(`A${currentRow}`).value = 'Líder';
        dashSheet.getCell(`B${currentRow}`).value = 'Suma de Horas';
        dashSheet.getCell(`A${currentRow}`).style = headerStyle;
        dashSheet.getCell(`B${currentRow}`).style = headerStyle;
        
        Object.entries(globalMetrics.leaderStats)
            .sort((a, b) => b[1] - a[1])
            .forEach(([name, hours]) => {
                currentRow++;
                dashSheet.getCell(`A${currentRow}`).value = name;
                dashSheet.getCell(`B${currentRow}`).value = hours;
                dashSheet.getCell(`B${currentRow}`).numFmt = '0.00####';
            });

        // Resumen por Posición (Top 5)
        currentRow += 3;
        dashSheet.getCell(`A${currentRow}`).value = 'TOP 5 POSICIONES (POR HORAS)';
        dashSheet.getCell(`A${currentRow}`).font = { bold: true };
        currentRow++;
        dashSheet.getCell(`A${currentRow}`).value = 'Posición';
        dashSheet.getCell(`B${currentRow}`).value = 'Total Horas';
        dashSheet.getCell(`A${currentRow}`).style = headerStyle;
        dashSheet.getCell(`B${currentRow}`).style = headerStyle;

        Object.entries(globalMetrics.positionStats)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .forEach(([name, hours]) => {
                currentRow++;
                dashSheet.getCell(`A${currentRow}`).value = name;
                dashSheet.getCell(`B${currentRow}`).value = hours;
                dashSheet.getCell(`B${currentRow}`).numFmt = '0.00####';
            });

        // Listado de Feriados
        if (globalMetrics.holidays.length > 0) {
            currentRow += 3;
            dashSheet.getCell(`A${currentRow}`).value = 'DÍAS FERIADOS DETECTADOS';
            dashSheet.getCell(`A${currentRow}`).font = { bold: true };
            currentRow++;
            globalMetrics.holidays.forEach(h => {
                dashSheet.getCell(`A${currentRow}`).value = h;
                dashSheet.getCell(`A${currentRow}`).font = { color: { argb: 'FFEF4444' } };
                currentRow++;
            });
        }

        // -------- HOJA: RESUMEN GENERAL --------
        const summarySheet = workbook.addWorksheet('Resumen General');
        const summaryTotalCols = opts.dualTotalColumns
            ? [
                { header: 'Días Exportado', key: 'totalDaysExported', width: 16 },
                { header: 'Días Calculado', key: 'totalDaysCalculated', width: 16 },
                { header: 'Horas Total', key: 'totalHours', width: 12 }
            ]
            : [
                { header: 'Días Total', key: 'totalDays', width: 14 },
                { header: 'Horas Total', key: 'totalHours', width: 12 }
            ];

        summarySheet.columns = [
            { header: '#', key: 'number', width: 8 },
            { header: 'Empleado', key: 'name', width: 32 },
            ...dayColumns,
            ...summaryTotalCols
        ];

        const extraColsAfterSummary = opts.dualTotalColumns ? 3 : 2;
        setupSheetHeaders(summarySheet, 2, extraColsAfterSummary);

        const allEmployeesMap = new Map();
        reportData.positions.forEach(posData => {
            posData.employees.forEach(empData => {
                if (!allEmployeesMap.has(empData.id)) {
                    allEmployeesMap.set(empData.id, { ...empData, dayValues: {}, totalDays: 0, totalHours: 0 });
                }
                const entry = allEmployeesMap.get(empData.id);
                Object.keys(empData.dayValues).forEach(dateKey => {
                    entry.dayValues[dateKey] = (entry.dayValues[dateKey] || 0) + empData.dayValues[dateKey];
                });
            });
        });

        const allEmployees = Array.from(allEmployeesMap.values());
        allEmployees.forEach(emp => {
            emp.totalDays = Object.values(emp.dayValues).reduce((sum, v) => sum + v, 0);
            reportData.days.forEach(day => {
                const att = state.attendance[`${emp.id}-${getDateKey(day.date)}`];
                if (att && att.present) emp.totalHours += toFiniteNumber(att.hoursWorked);
            });
        });
        allEmployees.sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }));

        const summaryDaysStartLetter = getColumnLetter(3);
        const summaryDaysEndLetter = getColumnLetter(2 + reportData.days.length);

        allEmployees.forEach((emp, index) => {
            const rowNum = 3 + index;
            const row = {
                number: emp.number,
                name: emp.name,
                totalHours: emp.totalHours
            };
            if (opts.dualTotalColumns) {
                row.totalDaysExported = emp.totalDays;
                row.totalDaysCalculated = opts.useFormulas
                    ? {
                        formula: `SUM(${summaryDaysStartLetter}${rowNum}:${summaryDaysEndLetter}${rowNum})`,
                        result: emp.totalDays
                    }
                    : emp.totalDays;
            } else {
                row.totalDays = opts.useFormulas
                    ? {
                        formula: `SUM(${summaryDaysStartLetter}${rowNum}:${summaryDaysEndLetter}${rowNum})`,
                        result: emp.totalDays
                    }
                    : emp.totalDays;
            }
            reportData.days.forEach(day => {
                const key = getDateKey(day.date);
                row[key] = emp.dayValues[key] !== undefined ? emp.dayValues[key] : null;
            });
            summarySheet.addRow(row);
        });

        applyTableStyles(summarySheet, 3, reportData.days.length + 2);

        // -------- GENERADORES DE HOJAS POR LÍDER Y POR POSICIÓN --------
        const generateLeaderSheets = () => {
            state.leaders.forEach(leader => {
                const leaderPositions = (reportData.leaderPositions || reportData.positions).filter(p => String(p.position.leaderId) === String(leader.id));
                const payrollRows = reportData.assignmentPayroll?.rowsForLeader(String(leader.id)) || [];
                const leaderAdjustment = reportData.assignmentPayroll?.groups.find(group => group.leaderId === String(leader.id));
                const allLeaderPositionsCatalog = (state.positions || []).filter(p => p.leaderId === leader.id);
                if (leaderPositions.length === 0 && allLeaderPositionsCatalog.length === 0 && !leaderAdjustment) return;

                const sheetName = (`Líder - ${leader.name}`).replace(/[*?:\\/\[\]]/g, '').slice(0, 31);
                const sheet = workbook.addWorksheet(sheetName);
                
                const leaderTotalCols = opts.dualTotalColumns
                    ? [
                        { header: 'Total Días (Exportado)', key: 'totalExported', width: 20 },
                        { header: 'Total Días (Calculado)', key: 'totalCalculated', width: 20 }
                    ]
                    : [
                        { header: 'Total Días', key: 'days', width: 14 }
                    ];

                sheet.columns = [
                    { header: 'No.', key: 'idx', width: 8 },
                    { header: 'Descripción/Nombre', key: 'name', width: 32 },
                    { header: 'Ocupación/Posición', key: 'position', width: 25 },
                    ...dayColumns,
                    ...leaderTotalCols,
                    ...(reportData.assignmentPayroll ? [
                        { header: 'Salario bruto', key: 'gross', width: 18 },
                        { header: 'Neto empleados', key: 'net', width: 18 },
                        { header: 'Ajuste líder', key: 'leaderAdjustment', width: 18 },
                        { header: 'Saldo líder', key: 'leaderBalance', width: 18 }
                    ] : [])
                ];

                const extraColsAfterLeader = opts.dualTotalColumns ? 2 : 1;
                setupSheetHeaders(sheet, 3, extraColsAfterLeader);

                const employeeMap = new Map();
                leaderPositions.forEach(posData => {
                    posData.employees.forEach(emp => {
                        if (!employeeMap.has(emp.id)) {
                            employeeMap.set(emp.id, {
                                id: emp.id,
                                number: emp.number,
                                name: emp.name,
                                active: true,
                                items: []
                            });
                        }
                        employeeMap.get(emp.id).items.push({
                            positionId: posData.position.id,
                            positionName: posData.position.name,
                            total: emp.total,
                            dayValues: emp.dayValues,
                            inactive: false
                        });
                    });
                });

                if (opts.includeHiddenInactive) {
                    const leaderPosIdSet = new Set([
                        ...leaderPositions.map(p => p.position.id),
                        ...allLeaderPositionsCatalog.map(p => p.id)
                    ]);

                    (state.employees || []).forEach(emp => {
                        const assignedPosList = allLeaderPositionsCatalog.filter(pos => 
                            leaderPosIdSet.has(pos.id) && (
                                (Array.isArray(emp.positions) && emp.positions.includes(pos.id)) ||
                                emp.position === pos.id
                            ) && (!reportData.assignmentPayroll || String((() => { const a = getEmployeePositionAssignment(emp, pos); return a.isLoanPosition ? a.payerLeaderId : a.workLeaderId; })()) === String(leader.id))
                        );

                        if (assignedPosList.length === 0) return;

                        if (!employeeMap.has(emp.id)) {
                            const items = assignedPosList.map(pos => ({
                                positionId: pos.id,
                                positionName: pos.name,
                                total: 0,
                                dayValues: {},
                                inactive: emp.active === false || emp.active === 0 || !emp.active
                            }));
                            employeeMap.set(emp.id, {
                                id: emp.id,
                                number: emp.number,
                                name: emp.name,
                                active: emp.active !== false && emp.active !== 0 && !!emp.active,
                                items
                            });
                        }
                    });
                }

                if (employeeMap.size === 0 && !leaderAdjustment) return;

                const loanPresentation = buildLeaderExcelLoanPresentation({
                    employees: Array.from(employeeMap.values()), report: reportData, state,
                    settings: getActivePayrollSettings(state), leaderId: leader.id,
                    payrollRows, leaderAdjustment, mode: opts.loanPositionLayout
                });
                const sortedEmployees = loanPresentation.employees
                    .sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }));

                const leaderDaysStartLetter = getColumnLetter(4);
                const leaderDaysEndLetter = getColumnLetter(3 + reportData.days.length);

                let currentRowNumber = 3;
                let lastLeaderNumber = null;

                sortedEmployees.forEach(emp => {
                    const rawNum = String(emp.number || '').trim();
                    const parsedNum = parseInt(rawNum, 10);

                    // Relleno de huecos numéricos: insertar filas vacías para números no registrados
                    if (opts.padNumericalGaps !== false && Number.isFinite(parsedNum)) {
                        if (lastLeaderNumber !== null && parsedNum > lastLeaderNumber + 1) {
                            for (let gap = lastLeaderNumber + 1; gap < parsedNum; gap++) {
                                const padLen = rawNum.length;
                                const formattedGapIdx = (padLen > 1 && String(gap).length < padLen)
                                    ? String(gap).padStart(padLen, '0')
                                    : String(gap);

                                const gapRow = {
                                    idx: formattedGapIdx,
                                    name: '',
                                    position: ''
                                };
                                if (opts.dualTotalColumns) {
                                    gapRow.totalExported = 0;
                                    gapRow.totalCalculated = 0;
                                } else {
                                    gapRow.days = 0;
                                }
                                reportData.days.forEach(day => {
                                    const key = getDateKey(day.date);
                                    gapRow[key] = null;
                                });

                                const addedGapRow = sheet.addRow(gapRow);
                                addedGapRow.hidden = true;
                                addedGapRow.eachCell(cell => {
                                    cell.font = dimmedFont;
                                });

                                currentRowNumber++;
                            }
                        }
                        lastLeaderNumber = parsedNum;
                    }

                    emp.items.forEach((item, j) => {
                        const suffix = j === 0 ? '' : String.fromCharCode(96 + (j + 1));
                        const row = {
                            idx: `${emp.number || ''}${suffix}`,
                            name: emp.name,
                            position: item.positionName,
                            ...(reportData.assignmentPayroll ? {
                                gross: item.gross,
                                net: j === 0 ? Number(payrollRows.find(row => String(row._employeeId) === String(emp.id))?.monto || 0) : null
                            } : {})
                        };
                        if (opts.dualTotalColumns) {
                            row.totalExported = item.total || 0;
                            row.totalCalculated = opts.useFormulas
                                ? {
                                    formula: `SUM(${leaderDaysStartLetter}${currentRowNumber}:${leaderDaysEndLetter}${currentRowNumber})`,
                                    result: item.total || 0
                                }
                                : item.total || 0;
                        } else {
                            row.days = opts.useFormulas
                                ? {
                                    formula: `SUM(${leaderDaysStartLetter}${currentRowNumber}:${leaderDaysEndLetter}${currentRowNumber})`,
                                    result: item.total || 0
                                }
                                : item.total || 0;
                        }

                        reportData.days.forEach(day => {
                            const key = getDateKey(day.date);
                            row[key] = item.dayValues[key] !== undefined ? item.dayValues[key] : null;
                        });
                        
                        const addedRow = sheet.addRow(row);
                        annotateLoanDays(sheet, addedRow, item, 4);

                        const isInactive = emp.active === false || item.inactive === true;
                        const isZeroDays = !item.total || item.total === 0;

                        if (opts.includeHiddenInactive && isInactive && isZeroDays) {
                            addedRow.hidden = true;
                            addedRow.eachCell(cell => {
                                cell.font = dimmedFont;
                            });
                        }

                        currentRowNumber++;
                    });
                });
                
                if (reportData.assignmentPayroll) {
                    const net = payrollRows.reduce((sum, row) => sum + Number(row.monto || 0), 0);
                    sheet.addRow({ name: 'Subtotal de empleados', gross: payrollRows.reduce((sum, row) => sum + Number(row._brutoOriginal || 0), 0), net });
                    if (leaderAdjustment) {
                        sheet.addRow({ name: 'Personal pagado por otros líderes', position: leaderAdjustment.enabled ? 'Aplicado' : 'Desactivado',
                            leaderAdjustment: leaderAdjustment.enabled ? -leaderAdjustment.amount : 0, leaderBalance: leaderAdjustment.balance });
                        sheet.addRow({ name: 'Días negativos: detalle del ajuste de líder, sin otro cobro.' });
                        for (const entry of loanPresentation.debitRows) {
                            const detail = { idx: entry.number, name: entry.name, position: entry.positionName };
                            reportData.days.forEach(day => {
                                const date = getDateKey(day.date);
                                detail[date] = entry.dayValues[date] ?? null;
                            });
                            const rowNumber = sheet.rowCount + 1;
                            const total = opts.useFormulas
                                ? { formula: `SUM(${leaderDaysStartLetter}${rowNumber}:${leaderDaysEndLetter}${rowNumber})`, result: entry.total }
                                : entry.total;
                            if (opts.dualTotalColumns) {
                                detail.totalExported = entry.total;
                                detail.totalCalculated = total;
                            } else detail.days = total;
                            const detailRow = sheet.addRow(detail);
                            annotateLoanDays(sheet, detailRow, entry, 4);
                        }
                    } else sheet.addRow({ name: 'Saldo del líder', leaderBalance: net });
                }
                applyTableStyles(sheet, 4, reportData.days.length + 3);
            });
        };

        const generatePositionSheets = () => {
            reportData.positions.forEach(posData => {
                const sheetName = (posData.position?.name || 'Posición').replace(/[*?:\\/\[\]]/g, '').slice(0, 31);
                const sheet = workbook.addWorksheet(sheetName);
                
                const posTotalCols = opts.dualTotalColumns
                    ? [
                        { header: 'Total Días (Exportado)', key: 'totalExported', width: 20 },
                        { header: 'Total Días (Calculado)', key: 'totalCalculated', width: 20 }
                    ]
                    : [
                        { header: 'Total Días', key: 'total', width: 14 }
                    ];

                sheet.columns = [
                    { header: '#', key: 'number', width: 8 },
                    { header: 'Nombre', key: 'name', width: 32 },
                    ...dayColumns,
                    ...posTotalCols
                ];

                const extraColsAfterPos = opts.dualTotalColumns ? 2 : 1;
                setupSheetHeaders(sheet, 2, extraColsAfterPos);

                const posDaysStartLetter = getColumnLetter(3);
                const posDaysEndLetter = getColumnLetter(2 + reportData.days.length);

                const sortedPosEmployees = [...posData.employees]
                    .sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }));

                sortedPosEmployees.forEach((emp, index) => {
                    const rowNum = 3 + index;
                    const row = {
                        number: emp.number,
                        name: emp.name
                    };
                    if (opts.dualTotalColumns) {
                        row.totalExported = emp.total;
                        row.totalCalculated = opts.useFormulas
                            ? {
                                formula: `SUM(${posDaysStartLetter}${rowNum}:${posDaysEndLetter}${rowNum})`,
                                result: emp.total
                            }
                            : emp.total;
                    } else {
                        row.total = opts.useFormulas
                            ? {
                                formula: `SUM(${posDaysStartLetter}${rowNum}:${posDaysEndLetter}${rowNum})`,
                                result: emp.total
                            }
                            : emp.total;
                    }

                    reportData.days.forEach(day => {
                        const key = getDateKey(day.date);
                        row[key] = emp.dayValues[key] !== undefined ? emp.dayValues[key] : null;
                    });
                    sheet.addRow(row);
                });
                
                applyTableStyles(sheet, 3, reportData.days.length + 2);
            });
        };

        if (opts.leadersFirst) {
            generateLeaderSheets();
            generatePositionSheets();
        } else {
            generatePositionSheets();
            generateLeaderSheets();
        }

        // -------- GUARDAR Y DESCARGAR --------
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        const fileName = `Reporte_Personal_${state.employeeReportStartDate}_${state.employeeReportEndDate}.xlsx`.replace(/:/g, '-');
        link.download = fileName;
        link.click();
        
        if (window.showNotification) window.showNotification('Excel exportado correctamente', 'success');
    } else {
        if (window.showNotification) window.showNotification('Error: ExcelJS no está cargado', 'error');
    }
}

export function openExportExcelModal() {
    const state = getState();
    stateManager.batchSetState(() => {
        state.showExcelExportModal = true;
        if (!state.excelExportOptions) {
            state.excelExportOptions = {
                useFormulas: true,
                includeHiddenInactive: true,
                padNumericalGaps: true,
                dualTotalColumns: true,
                leadersFirst: true,
                mergeHeaders: true,
                enableAutoFilter: true
            };
        }
    });
    context.render();
}

export function closeExportExcelModal() {
    const state = getState();
    stateManager.batchSetState(() => {
        state.showExcelExportModal = false;
    });
    context.render();
}

export function setLoanPositionLayout(mode) {
    if (!['separate', 'inline'].includes(mode)) return;
    const state = getState();
    stateManager.batchSetState(() => {
        state.excelExportOptions = { ...(state.excelExportOptions || {}), loanPositionLayout: mode };
    });
    // Patch just the choice: keep the modal's scroll and keyboard focus in place.
    for (const button of document.querySelectorAll('[data-excel-loan-layout]')) {
        const selected = button.dataset.excelLoanLayout === mode;
        button.setAttribute('aria-pressed', String(selected));
        button.style.borderColor = selected ? 'var(--accent,#06b6d4)' : 'var(--border,#334155)';
        button.style.background = selected ? 'var(--panel-2,#1b273d)' : 'transparent';
    }
}

export function toggleExportOption(optKey) {
    const state = getState();
    stateManager.batchSetState(() => {
        if (!state.excelExportOptions) {
            state.excelExportOptions = {
                useFormulas: true,
                includeHiddenInactive: true,
                padNumericalGaps: true,
                dualTotalColumns: true,
                leadersFirst: true,
                mergeHeaders: true,
                enableAutoFilter: true
            };
        }
        if (optKey && state.excelExportOptions[optKey] !== undefined) {
            state.excelExportOptions[optKey] = !state.excelExportOptions[optKey];
        }
    });
    context.render();
}

export async function confirmExportExcel() {
    const state = getState();
    stateManager.batchSetState(() => {
        state.showExcelExportModal = false;
    });
    context.render();
    await exportEmployeeReportExcel();
}

// ============================================
// 🕒 MODAL DE PERÍODOS ANTERIORES
// ============================================

export function formatPeriodRange(startKey, endKey) {
    if (!startKey || !endKey) return '';
    const s = parseDate(startKey);
    const e = parseDate(endKey);
    const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    if (s.getFullYear() === e.getFullYear()) {
        if (s.getMonth() === e.getMonth()) {
            return `${s.getDate()} – ${e.getDate()} ${months[s.getMonth()]} ${s.getFullYear()}`;
        }
        return `${s.getDate()} ${months[s.getMonth()]} – ${e.getDate()} ${months[e.getMonth()]} ${s.getFullYear()}`;
    }
    return `${s.getDate()} ${months[s.getMonth()]} ${s.getFullYear()} – ${e.getDate()} ${months[e.getMonth()]} ${s.getFullYear()}`;
}

export function getPastPeriodsList(state, closures = []) {
    const list = [];
    const seen = new Set();
    const today = new Date();

    // 1. Cierres formales de nómina (reales)
    if (Array.isArray(closures) && closures.length > 0) {
        const sortedClosures = [...closures].sort((a, b) => {
            const timeA = new Date(a.closedAt || a.periodEnd).getTime();
            const timeB = new Date(b.closedAt || b.periodEnd).getTime();
            return timeB - timeA;
        });

        sortedClosures.forEach(c => {
            if (!c.periodStart || !c.periodEnd) return;
            const key = `${c.periodStart}:${c.periodEnd}`;
            seen.add(key);
            const empCount = toFiniteNumber(c.employeeCount, 0);
            list.push({
                type: 'closure',
                id: c.id,
                start: c.periodStart,
                end: c.periodEnd,
                status: c.status || 'closed',
                closedAt: c.closedAt,
                employeeCount: empCount,
                label: formatPeriodRange(c.periodStart, c.periodEnd),
                badgeText: 'CERRADO',
                badgeColor: 'emerald',
                subtext: (() => {
                    let text = 'Cierre formal de nómina';
                    if (c.closedAt) {
                        try {
                            text = `Cerrado el ${formatDateShort(c.closedAt)}`;
                        } catch {
                            text = 'Cierre formal de nómina';
                        }
                    }
                    if (empCount > 0) {
                        text += ` • ${empCount} empleados`;
                    }
                    return text;
                })()
            });
        });
    }

    // 2. Ciclos calculados a partir de settings.payPeriod
    const pp = getActivePayrollSettings(state).payPeriod;
    const len = Number(pp?.periodLength) || 15;
    let anchorStart;
    if (typeof pp?.periodStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(pp.periodStart)) {
        anchorStart = parseDate(pp.periodStart);
    } else {
        anchorStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() >= 16 ? 16 : 1);
    }

    // Generar hacia atrás hasta 8 ciclos
    let curAnchor = new Date(anchorStart);
    for (let i = 0; i < 8; i++) {
        const prevEnd = new Date(curAnchor);
        prevEnd.setDate(prevEnd.getDate() - 1);
        
        const prevStart = new Date(prevEnd);
        prevStart.setDate(prevStart.getDate() - len + 1);

        const startKey = getDateKey(prevStart);
        const endKey = getDateKey(prevEnd);
        const key = `${startKey}:${endKey}`;

        if (!seen.has(key)) {
            seen.add(key);
            list.push({
                type: 'cycle',
                start: startKey,
                end: endKey,
                days: len,
                label: formatPeriodRange(startKey, endKey),
                badgeText: `${len} DÍAS`,
                badgeColor: 'sky',
                subtext: `Ciclo regular (${len} días)`
            });
        }

        curAnchor = prevStart;
    }

    // 3. Atajos de Meses Calendario Anteriores (Mes pasado y Antepasado)
    for (let m = 1; m <= 2; m++) {
        const firstDay = new Date(today.getFullYear(), today.getMonth() - m, 1);
        const lastDay = new Date(today.getFullYear(), today.getMonth() - m + 1, 0);
        const startKey = getDateKey(firstDay);
        const endKey = getDateKey(lastDay);
        const key = `${startKey}:${endKey}`;

        if (!seen.has(key)) {
            seen.add(key);
            const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
            const monthName = months[firstDay.getMonth()];
            list.push({
                type: 'month',
                start: startKey,
                end: endKey,
                label: `${monthName} ${firstDay.getFullYear()}`,
                badgeText: 'MES COMPLETO',
                badgeColor: 'purple',
                subtext: formatPeriodRange(startKey, endKey)
            });
        }
    }

    return list;
}

function _renderPastPeriodCard(item, currentStart, currentEnd) {
    const isCurrent = item.start === currentStart && item.end === currentEnd;
    const isClosed = item.type === 'closure';
    
    return `
        <div role="button" tabindex="0" 
             class="past-period-card ${isCurrent ? 'is-active' : ''} ${isClosed ? 'is-closed' : ''}"
             data-analytics-action="select-past-period"
             data-start="${escapeAttr(item.start)}"
             data-end="${escapeAttr(item.end)}">
            <div style="display: flex; align-items: center; gap: 12px; min-width: 0;">
                <div style="font-size: 1.1rem; flex-shrink: 0;">
                    ${isClosed ? '🔒' : (item.type === 'month' ? '🗓️' : '⏱️')}
                </div>
                <div style="min-width: 0;">
                    <div style="color: #f1f5f9; font-size: 0.875rem; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <span>${escapeHTML(item.label)}</span>
                        ${isCurrent ? '<span style="background: #8b5cf6; color: white; font-size: 0.65rem; padding: 1px 6px; border-radius: 4px; font-weight: 700;">ACTIVO</span>' : ''}
                    </div>
                    <div style="color: #94a3b8; font-size: 0.75rem; margin-top: 2px;">
                        ${escapeHTML(item.subtext)}
                    </div>
                </div>
            </div>
            <div class="past-period-meta" style="flex-shrink: 0;">
                <span class="past-period-badge badge-${escapeAttr(item.badgeColor)}">${escapeHTML(item.badgeText)}</span>
            </div>
        </div>
    `;
}

export function PastPeriodsModal() {
    const state = getState();
    const target = state.pastPeriodsTarget || 'employee-report';
    const currentStart = target === 'dashboard' 
        ? getDateKey(state.dashboardStartDate) 
        : getDateKey(state.employeeReportStartDate);
    const currentEnd = target === 'dashboard' 
        ? getDateKey(state.dashboardEndDate) 
        : getDateKey(state.employeeReportEndDate);

    const closures = state.cachedPayrollClosures || [];
    const periods = getPastPeriodsList(state, closures);

    const closedItems = periods.filter(p => p.type === 'closure');
    const cycleItems = periods.filter(p => p.type === 'cycle');
    const monthItems = periods.filter(p => p.type === 'month');

    return `
        <div class="modal-backdrop" data-analytics-action="close-past-periods-modal" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; z-index: 9999; padding: 16px;">
            <div data-analytics-action="stop-propagation" role="dialog" aria-modal="true" aria-labelledby="past-periods-title" style="background: #1e293b; border: 1px solid #334155; border-radius: 16px; max-width: 560px; width: 100%; max-height: 85vh; display: flex; flex-direction: column; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.6); overflow: hidden;">
                
                <!-- Modal Header -->
                <div style="padding: 16px 20px; border-bottom: 1px solid #334155; display: flex; justify-content: space-between; align-items: center; background: #0f172a; flex-shrink: 0;">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <div style="background: rgba(56, 189, 248, 0.15); color: #38bdf8; padding: 8px; border-radius: 10px; display: flex; align-items: center; justify-content: center;">
                            ${icons.get('clock', { size: 20 }) || icons.get('calendar', { size: 20 })}
                        </div>
                        <div>
                            <h3 id="past-periods-title" style="margin: 0; color: #f8fafc; font-size: 1.05rem; font-weight: 700;">Períodos Anteriores</h3>
                            <p style="margin: 2px 0 0 0; color: #94a3b8; font-size: 0.75rem;">Selecciona un período cerrado o histórico para cargar el reporte</p>
                        </div>
                    </div>
                    <button type="button" data-analytics-action="close-past-periods-modal" aria-label="Cerrar modal" style="background: transparent; border: none; color: #94a3b8; cursor: pointer; padding: 6px; border-radius: 6px; display: flex; align-items: center; justify-content: center;">
                        ${icons.get('close', { size: 20 }) || '✕'}
                    </button>
                </div>

                <!-- Modal Body (Scrollable) -->
                <div class="modern-scroll" style="padding: 16px 20px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 16px;">
                    ${closedItems.length > 0 ? `
                        <div>
                            <div style="font-size: 0.72rem; font-weight: 700; color: #34d399; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; display: flex; align-items: center; gap: 6px;">
                                🔒 Períodos Cerrados en Nómina (${closedItems.length})
                            </div>
                            <div style="display: flex; flex-direction: column; gap: 8px;">
                                ${closedItems.map(item => _renderPastPeriodCard(item, currentStart, currentEnd)).join('')}
                            </div>
                        </div>
                    ` : ''}

                    <div>
                        <div style="font-size: 0.72rem; font-weight: 700; color: #38bdf8; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; display: flex; align-items: center; gap: 6px;">
                            📅 Ciclos Históricos de Nómina (${cycleItems.length})
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 8px;">
                            ${cycleItems.map(item => _renderPastPeriodCard(item, currentStart, currentEnd)).join('')}
                        </div>
                    </div>

                    <div>
                        <div style="font-size: 0.72rem; font-weight: 700; color: #c084fc; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; display: flex; align-items: center; gap: 6px;">
                            🗓️ Meses Calendario Anteriores (${monthItems.length})
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 8px;">
                            ${monthItems.map(item => _renderPastPeriodCard(item, currentStart, currentEnd)).join('')}
                        </div>
                    </div>
                </div>

                <!-- Modal Footer -->
                <div style="padding: 12px 20px; border-top: 1px solid #334155; background: #0f172a; display: flex; justify-content: flex-end; align-items: center; flex-shrink: 0;">
                    <button type="button" data-analytics-action="close-past-periods-modal" style="background: #334155; border: none; color: #f1f5f9; padding: 8px 16px; border-radius: 6px; font-size: 0.8125rem; font-weight: 600; cursor: pointer;">
                        Cerrar
                    </button>
                </div>

            </div>
        </div>
    `;
}

export async function openPastPeriodsModal(target = 'employee-report') {
    const state = getState();
    stateManager.batchSetState(() => {
        state.showPastPeriodsModal = true;
        state.pastPeriodsTarget = target;
    });
    try {
        const page = await payrollClosureStore.listPage({ limit: 50 });
        stateManager.batchSetState(() => {
            state.cachedPayrollClosures = (page?.items || []).filter(item => item.status !== 'voided');
        });
    } catch (err) {
        console.warn('No se pudieron cargar los cierres de nómina:', err);
        stateManager.batchSetState(() => {
            state.cachedPayrollClosures = state.cachedPayrollClosures || [];
        });
    }
}

export function closePastPeriodsModal() {
    const state = getState();
    stateManager.batchSetState(() => {
        state.showPastPeriodsModal = false;
    });
}

export function selectPastPeriodRange(start, end) {
    if (!start || !end) return;
    const state = getState();
    const target = state.pastPeriodsTarget || 'employee-report';
    stateManager.batchSetState(() => {
        state.showPastPeriodsModal = false;

        if (target === 'dashboard') {
            if (dashboardDateManagerV2) {
                dashboardDateManagerV2.setRange(start, end);
            } else {
                state.dashboardStartDate = start;
                state.dashboardEndDate = end;
            }
        } else {
            if (employeeReportDateManagerV2) {
                employeeReportDateManagerV2.setRange(start, end);
            } else {
                state.employeeReportStartDate = start;
                state.employeeReportEndDate = end;
            }
        }
    });

    if (target === 'dashboard') {
        memoCache.clear('dash-');
        context?.render?.();
        if (context?.services?.ensureAttendanceRange) {
            context.services.ensureAttendanceRange(start, end).then(() => {
                memoCache.clear('dash-');
                context?.render?.();
            }).catch(() => {});
        }
    } else {
        memoCache.clear('report-');
        context?.render?.();
        if (context?.services?.ensureAttendanceRange) {
            context.services.ensureAttendanceRange(start, end).then(() => {
                memoCache.clear('report-');
                context?.render?.();
            }).catch(() => {});
        }
    }
}

