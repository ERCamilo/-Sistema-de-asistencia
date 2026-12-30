import { state } from '../core/AppState.js';
import { getCheckColor, getEffectiveAttendanceDetailEmployeeId, AttendanceDetailAvatar } from './AttendanceUI.js';
import { AttendanceDetailCalendar } from './components/AttendanceDetailCalendar.js';
import { getActivePayrollSettings, getActiveDayHours } from '../features/payroll/ActivePayrollSettings.js';
import { computeAttendanceDetailEarnings, resolveAttendanceDetailRange } from '../features/attendance/AttendanceDetailEarnings.js';
import { entityInScope } from '../features/projects/ProjectContext.js';
import { getBalance, getPayrollDeductionOptions } from '../features/loans/LoansService.js';
import { normalizeRegularHoursPerDay, resolveDailyTargetHours } from '../utils/AttendanceHours.js';
import { parseDate, getDateKey, formatDateShort } from '../utils/DateUtils.js';
import { escapeHTML, escapeAttr } from '../utils/Sanitize.js';
import { shellIcon } from './IconSystem.js';

export function AttendanceDetailPanel(payrollService) {
    try { return renderDetail(payrollService); }
    catch (err) {
        // Defensive: if the detail panel throws, return an empty aside instead of
        // taking down the entire Asistencia render. The error is still logged so
        // the team can see it.
        console.error('AttendanceDetailPanel falló', err);
        return `<aside id="attendance-detail-panel" class="attendance-detail" data-error="1"></aside>`;
    }
}

function renderDetail(payrollService) {
    if (!state.employees || state.employees.length === 0) {
        return `<aside id="attendance-detail-panel" class="attendance-detail empty">
            <div class="detail-empty-state">
                <div class="detail-empty-icon">${shellIcon('personnel')}</div>
                <div class="detail-empty-title">Aún no hay empleados</div>
                <div class="detail-empty-sub">Crea uno desde la pestaña Personal para ver su detalle aquí.</div>
            </div>
        </aside>`;
    }

    // F1 R02: selects/fallbacks only in active scope, without destructive
    // global filtering (state.employees stays untouched for other views).
    // Flag OFF ⇒ entityInScope identidad (paridad legacy exacta).
    const scopedDetailEmployees = state.employees.filter(emp => entityInScope(emp));
    if (scopedDetailEmployees.length === 0) {
        return `<aside id="attendance-detail-panel" class="attendance-detail empty">
            <div class="detail-empty-state">
                <div class="detail-empty-icon">${shellIcon('personnel')}</div>
                <div class="detail-empty-title">Sin empleados en esta obra</div>
                <div class="detail-empty-sub">Crea uno desde la pestaña Personal para ver su detalle aquí.</div>
            </div>
        </aside>`;
    }

    // Resolve the selected employee — fall back to first active, then first (scoped only).
    const selId = getEffectiveAttendanceDetailEmployeeId();
    let emp = selId ? scopedDetailEmployees.find(e => e.id === selId) : null;
    if (!emp) emp = scopedDetailEmployees.find(e => e.active !== false) || scopedDetailEmployees[0];

    // Normalise positions array (older records may only have positionId)
    if (!emp.positions) emp = { ...emp, positions: emp.positionId ? [emp.positionId] : [] };

    // F1 R02: posiciones del detalle limitadas a la obra activa
    // (OFF ⇒ entityInScope identidad ⇒ paridad legacy exacta).
    const scopedDetailPositions = (state.positions || []).filter(p => entityInScope(p));

    // ----- Build position chips -----
    const positionChips = (emp.positions || []).map(pid => {
        const pos = scopedDetailPositions.find(p => p.id === pid);
        if (!pos) return '';
        return `<span class="detail-pos-chip">
            <span class="detail-pos-dot"></span>${escapeHTML(pos.name || 'Posición')}
        </span>`;
    }).join('');

    const range = readDetailPeriod(emp);
    const week = readDetailWeek(emp, range.today, scopedDetailPositions);
    const targetHours = getPeriodTarget(range, week);
    const financial = readDetailFinance(emp, range);
    const rangeNote = formatRangeNote(range);
    const detailInteractivePanel = renderAttendanceDetailWorkPanel(emp, range.today, payrollService);
    return renderDetailCard({ emp, positionChips, range, week, targetHours, financial, rangeNote, detailInteractivePanel });
}

function readDetailPeriod(emp) {
    const today = parseDate(getDateKey(state.selectedDate));
    const { periodStart, periodEnd, cutoff, mode: rangeMode } = resolveAttendanceDetailRange(
        getActivePayrollSettings(state).payPeriod, today
    );
    const rangeStart = parseDate(periodStart);
    const rangeEnd = parseDate(periodEnd);
    const iterEnd = parseDate(cutoff);

    let periodHours = 0;
    let periodDays = 0;
    let overtimeHours = 0;
    const regularHours = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
    try {
        for (let d = new Date(rangeStart); d <= iterEnd; d.setDate(d.getDate() + 1)) {
            const dk = getDateKey(new Date(d));
            // F1 R02: registro de asistencia fuera de la obra activa ⇒ vacío
            // (Flag OFF ⇒ entityInScope identidad ⇒ paridad legacy exacta).
            const attRaw = state.attendance[`${emp.id}-${dk}`];
            const att = (attRaw && entityInScope(attRaw)) ? attRaw : null;
            if (att?.present && att.deletedAt == null) {
                const workedHours = Number(att.hoursWorked) || 0;
                const dailyTargetHours = resolveDailyTargetHours(dk, getActiveDayHours(state), regularHours);
                periodDays++;
                periodHours += workedHours;
                if (workedHours > dailyTargetHours) overtimeHours += (workedHours - dailyTargetHours);
            }
        }
    } catch (e) { /* defensive */ }

    return { today, periodStart, cutoff, rangeStart, rangeEnd, rangeMode, regularHours,
        periodHours, periodDays, overtimeHours };
}

function readDetailWeek(emp, today, scopedDetailPositions) {
    // ----- Visual summary cards: current week + period hours progress -----
    const holidays = getActivePayrollSettings(state).holidays || [];
    const firstWorkPosId = emp.positions?.[0];
    const firstWorkPos = scopedDetailPositions.find(p => p.id === firstWorkPosId);
    const employeeWorkingDays = (
        emp.customWorkingDays?.[firstWorkPosId]
        || firstWorkPos?.workingDays
        || [1, 2, 3, 4, 5, 6]
    );
    const worksOnDay = (date) => {
        if (!Array.isArray(employeeWorkingDays) || employeeWorkingDays.length === 0) return true;
        return employeeWorkingDays.includes(date.getDay());
    };
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7)); // Monday
    let weekPresentDays = 0;
    let weekWorkDays = 0;
    const weekLabels = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
    const weekDots = [];
    for (let i = 0; i < 7; i++) {
        const day = new Date(weekStart);
        day.setDate(weekStart.getDate() + i);
        const dk = getDateKey(day);
        const isWorkDay = worksOnDay(day) && !holidays.includes(dk);
        // F1 R02: registro fuera de la obra activa ⇒ día sin asistencia.
        const attRaw = state.attendance[`${emp.id}-${dk}`];
        const att = (attRaw && entityInScope(attRaw)) ? attRaw : null;
        const checkColor = getCheckColor(att, day);
        if (isWorkDay) weekWorkDays++;
        if (isWorkDay && att?.present) weekPresentDays++;
        weekDots.push(`
            <div class="detail-week-day ${att?.present ? `present ${checkColor}` : ''} ${!isWorkDay ? 'rest' : ''}">
                <span>${weekLabels[i]}</span>
                <i aria-hidden="true"></i>
            </div>
        `);
    }
    const weekAttendancePct = weekWorkDays > 0 ? Math.round((weekPresentDays / weekWorkDays) * 100) : 0;

    return { holidays, worksOnDay, weekDots, weekPresentDays, weekWorkDays, weekAttendancePct };
}

function getPeriodTarget({ rangeStart, rangeEnd, periodHours, regularHours }, { holidays, worksOnDay }) {
    let periodTargetHours = 0;
    for (let d = new Date(rangeStart); d <= rangeEnd; d.setDate(d.getDate() + 1)) {
        const dk = getDateKey(new Date(d));
        if (worksOnDay(d) && !holidays.includes(dk)) {
            periodTargetHours += resolveDailyTargetHours(dk, getActiveDayHours(state), regularHours);
        }
    }
    const periodHoursPct = periodTargetHours > 0
        ? Math.min(100, Math.round((periodHours / periodTargetHours) * 100))
        : 0;

    return { periodTargetHours, periodHoursPct };
}

function readDetailFinance(emp, { periodStart, cutoff }) {
    // Sueldo del período con el mismo cálculo de Nómina (sueldo propio por
    // posición, por hora o por día, extra, feriados y días libres), hasta el
    // día seleccionado.
    const earnings = computeAttendanceDetailEarnings(state, emp.id, periodStart, cutoff);
    const salaryPositions = earnings.breakdown.filter(item => Number(item.subtotal) > 0);
    const salaryNote = !earnings.available
        ? 'No disponible'
        : salaryPositions.length > 1
            ? salaryPositions.map(item => `${item.positionName || 'Posición'} ${(Number(item.subtotal) || 0).toLocaleString('es-DO', { maximumFractionDigits: 0 })}`).join(' · ')
            : 'Bruto según Nómina';

    // Pending loan balance — use the canonical active refinance contract.
    let pendingLoanBalance = 0;
    let activeLoanCount = 0;
    let nextLoanDueDate = null;
    try {
        (emp.loans || []).forEach(loan => {
            if (loan.status !== 'active') return;
            activeLoanCount++;
            pendingLoanBalance += getBalance(loan);
            const nextCharge = getPayrollDeductionOptions(loan)[0];
            if (nextCharge?.dueDate && (!nextLoanDueDate || nextCharge.dueDate < nextLoanDueDate)) {
                nextLoanDueDate = nextCharge.dueDate;
            }
        });
        pendingLoanBalance = Math.round(pendingLoanBalance * 100) / 100;
    } catch (_) { pendingLoanBalance = 0; }
    const nextLoanDueLabel = nextLoanDueDate
        ? parseDate(nextLoanDueDate).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })
        : 'Sin cuota programada';

    return { earnings, salaryNote, pendingLoanBalance, activeLoanCount, nextLoanDueLabel };
}

function formatRangeNote({ rangeStart, rangeEnd, rangeMode, today }) {
    // Format the range for display (e.g. "1 may – 21 may 2026")
    const rangeLabel = (() => {
        const optsShort = { day: 'numeric', month: 'short' };
        const optsFull = { day: 'numeric', month: 'short', year: 'numeric' };
        const sameYear = rangeStart.getFullYear() === rangeEnd.getFullYear();
        return `${rangeStart.toLocaleDateString('es', sameYear ? optsShort : optsFull)} – ${rangeEnd.toLocaleDateString('es', optsFull)}`;
    })();
    return rangeMode === 'period'
        ? `Período · ${escapeHTML(rangeLabel)} · acumulado al ${escapeHTML(formatDateShort(today))}`
        : `Mes consultado · ${escapeHTML(rangeLabel)} · acumulado al ${escapeHTML(formatDateShort(today))} <span class="detail-range-warning">(configura el período en Ajustes → Calendario)</span>`;

}

function renderDetailCard({ emp, positionChips, range, week, targetHours, financial, rangeNote, detailInteractivePanel }) {
    const { overtimeHours } = range;
    // ----- Status pill -----
    const isActive = emp.active !== false;
    const statusPill = isActive
        ? `<span class="detail-status-pill ok"><span class="detail-status-dot"></span>Activo</span>`
        : `<span class="detail-status-pill off"><span class="detail-status-dot"></span>Inactivo</span>`;

    return `<aside id="attendance-detail-panel" class="attendance-detail" data-emp-id="${escapeAttr(emp.id)}">
        <div class="detail-card">
            <div class="detail-head">
                ${AttendanceDetailAvatar(emp)}
                <div class="detail-head-meta">
                    <div class="detail-name">${escapeHTML(emp.name || 'Sin nombre')}</div>
                    <div class="detail-sub">#${escapeHTML(String(emp.number || '—'))}${positionChips ? ' · ' + positionChips : ''}</div>
                </div>
                ${statusPill}
            </div>

            ${renderDetailStats(range, week, targetHours, financial)}
            <div class="detail-range-note">${rangeNote}${overtimeHours > 0 ? ` · <span class="detail-range-warning"> ${overtimeHours}h extras</span>` : ''}</div>

            ${detailInteractivePanel}

            <div class="detail-actions">
                <button class="detail-btn loan-shortcut" type="button" data-app-fn="openAttendanceEmployeeLoans" data-arg="${escapeAttr(emp.id)}">Préstamos</button>
                <button class="detail-btn ghost" type="button" data-app-fn="openEmployeeProfile" data-arg="${escapeAttr(emp.id)}">
                    ${shellIcon('attendance')} Ver perfil completo
                </button>
            </div>
        </div>
    </aside>`;
}
function renderDetailStats({ periodHours }, { weekDots, weekPresentDays, weekWorkDays, weekAttendancePct },
    { periodTargetHours, periodHoursPct }, { earnings, salaryNote, pendingLoanBalance, activeLoanCount, nextLoanDueLabel }) {
    const money = (amount) => '$' + (Number(amount) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `
            <div class="detail-stat-grid">
                <div class="detail-stat detail-week-stat">
                    <div class="detail-progress-title">Asistencia esta semana</div>
                    <div class="detail-week-days">
                        ${weekDots.join('')}
                    </div>
                    <div class="detail-progress-footer">
                        <span><strong>${weekPresentDays}</strong> / ${weekWorkDays} días asistidos</span>
                        <strong>${weekAttendancePct}%</strong>
                    </div>
                </div>
                <div class="detail-stat detail-hours-progress-stat">
                    <div class="detail-progress-head">
                        <div class="detail-progress-title">Horas del período</div>
                        <strong>${periodHoursPct}%</strong>
                    </div>
                    <div class="detail-hours-value">
                        <strong>${periodHours}h</strong>
                        <span>/ ${periodTargetHours}h</span>
                    </div>
                    <div class="detail-progress-track" aria-hidden="true">
                        <progress value="${periodHoursPct}" max="100"></progress>
                    </div>
                    <div class="detail-progress-note">Meta del período: ${periodTargetHours}h</div>
                </div>
                <div class="detail-stat detail-finance-stat salary">
                    <div class="detail-finance-icon salary" aria-hidden="true">$</div>
                    <div class="detail-finance-copy">
                    <div class="detail-stat-label">Salario (período)</div>
                    <div class="detail-stat-value ${earnings.available ? 'ok' : 'muted'}">${earnings.available ? money(earnings.gross) : '—'}</div>
                    <div class="detail-stat-sub">${escapeHTML(salaryNote)}</div>
                    </div>
                </div>
                <div class="detail-stat detail-finance-stat loan">
                    <div class="detail-finance-icon loan" aria-hidden="true"><span></span></div>
                    <div class="detail-finance-copy">
                    <div class="detail-stat-label">Préstamo pendiente${activeLoanCount > 1 ? ` (${activeLoanCount})` : ''}</div>
                    <div class="detail-stat-value ${pendingLoanBalance > 0 ? 'warn' : 'muted'}">${money(pendingLoanBalance)}</div>
                    <div class="detail-stat-sub">Próx. cuota: ${escapeHTML(nextLoanDueLabel)}</div>
                    </div>
                </div>
            </div>
    `;
}

function getAttendanceDetailPositionHours(emp, att, positionIdsOverride) {
    // F1 R02: positionIdsOverride permite al detalle limitar las posiciones a
    // la obra activa (OFF ⇒ identidad ⇒ paridad legacy exacta).
    const positionIds = positionIdsOverride || ((emp.positions && emp.positions.length > 0)
        ? emp.positions
        : (emp.positionId ? [emp.positionId] : []));

    if (att?.positionHours?.length) {
        return positionIds.map(pid => {
            const ph = att.positionHours.find(item => item.positionId === pid);
            return {
                positionId: pid,
                hours: Number(ph?.hours || 0),
                overtimeHours: Number(ph?.overtimeHours || 0)
            };
        });
    }

    return positionIds.map((pid, idx) => ({
        positionId: pid,
        hours: idx === 0 ? Number(att?.hoursWorked || 0) : 0,
        overtimeHours: idx === 0 ? Number(att?.overtimeHours || 0) : 0
    }));
}

function renderAttendanceDetailWorkPanel(emp, selectedDate, payrollService) {
    const activeTab = state.attendanceDetailPanelTab || 'calendar';
    const selectedDateKey = getDateKey(selectedDate);
    const calendarMonth = state.attendanceDetailCalendarMonth instanceof Date
        ? state.attendanceDetailCalendarMonth
        : new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
    // F1 R02: registro fuera de la obra activa ⇒ panel del día se ve vacío
    // (Flag OFF ⇒ entityInScope identidad ⇒ paridad legacy exacta).
    const attRaw = state.attendance[`${emp.id}-${selectedDateKey}`];
    const att = (attRaw && entityInScope(attRaw)) ? attRaw : {};
    // F1 R02: posiciones del panel del día limitadas a la obra activa
    // (mismo fallback legacy positions→positionId, luego filtro scoped).
    const scopedDetailPosIds = new Set((state.positions || []).filter(p => entityInScope(p)).map(p => p.id));
    const baseDetailPositionIds = (emp.positions && emp.positions.length > 0)
        ? emp.positions
        : (emp.positionId ? [emp.positionId] : []);
    const scopedDetailPositionIds = baseDetailPositionIds.filter(pid => scopedDetailPosIds.has(pid));
    const positionHours = getAttendanceDetailPositionHours(emp, att, scopedDetailPositionIds);
    const totalHours = positionHours.reduce((sum, ph) => sum + Number(ph.hours || 0), 0);
    const totalOvertime = positionHours.reduce((sum, ph) => sum + Number(ph.overtimeHours || 0), 0);
    const selectedLabel = selectedDate.toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' });

    const tabButton = (tab, label) => `
        <button type="button"
                class="detail-panel-tab ${activeTab === tab ? 'active' : ''}"
                aria-pressed="${String(activeTab === tab)}"
                data-app-fn="setAttendanceDetailPanelTab"
                data-arg="${tab}">
            ${label}
        </button>
    `;

    const calendarContent = AttendanceDetailCalendar({
        employee: emp,
        selectedDate,
        calendarMonth,
        activeView: state.attendanceDetailCalendarView,
        payPeriod: getActivePayrollSettings(state).payPeriod
    });

    const hoursContent = (renderAttendanceHoursInputs(emp, selectedLabel, att, positionHours, payrollService) +
        renderAttendanceHoursSummary(emp, totalHours, totalOvertime));

    return `
        <div class="detail-tabbed-panel">
            <div class="detail-panel-tabs" role="group" aria-label="Detalle de asistencia">
                ${tabButton('calendar', 'Calendario')}
                ${tabButton('hours', 'Horas del día')}
            </div>
            <div class="detail-panel-body ${activeTab === 'calendar' ? 'is-calendar' : 'is-hours'}">
                ${activeTab === 'calendar' ? calendarContent : hoursContent}
            </div>
        </div>
    `;
}

function renderAttendanceHoursInputs(emp, selectedLabel, att, positionHours, payrollService) {
    return `
        <div class="detail-hours-editor" data-emp-id="${escapeAttr(emp.id)}">
            <div class="detail-hours-editor-head">
                <div>
                    <span>Fecha activa</span>
                    <strong>${escapeHTML(selectedLabel)}</strong>
                </div>
                <span class="detail-hours-state ${att.present ? 'present' : 'absent'}">
                    ${att.present ? 'Con asistencia' : 'Sin asistencia'}
                </span>
            </div>

            <div class="detail-position-hours-list">
                ${positionHours.length ? positionHours.map(ph => {
                    // F1 R02: posiciones del editor limitadas a la obra activa.
                    const pos = (state.positions || []).find(p => p.id === ph.positionId && entityInScope(p));
                    const positionSalary = pos?.salaryConfig?.amount ?? pos?.baseSalary ?? 0;
                    const config = pos?.salaryConfig || { amount: positionSalary, period: 'month', workDays: [] };
                    const display = payrollService.formatSalaryDisplay(config);
                    return `
                        <div class="detail-position-hours-card">
                            <div class="detail-position-hours-title">
                                <span class="detail-position-hours-dot"></span>
                                <strong>${escapeHTML(pos?.name || 'Posición')}</strong>
                                <small>${escapeHTML(display.full || '')}</small>
                            </div>
                            <div class="detail-position-hours-fields">
                                <label>
                                    <span>Horas</span>
                                    <input type="number" inputmode="decimal" min="0" max="24" step="0.5"
                                           data-detail-hours-input="hours"
                                           data-position-id="${escapeAttr(ph.positionId)}"
                                           value="${Number(ph.hours || 0)}"
                                           data-ui-input="updateAttendanceDetailHoursTotal" data-ui-arg="${escapeAttr(emp.id)}">
                                </label>
                                <label>
                                    <span>Extras</span>
                                    <input type="number" inputmode="decimal" min="0" max="12" step="0.5"
                                           data-detail-hours-input="overtime"
                                           data-position-id="${escapeAttr(ph.positionId)}"
                                           value="${Number(ph.overtimeHours || 0)}"
                                           data-ui-input="updateAttendanceDetailHoursTotal" data-ui-arg="${escapeAttr(emp.id)}">
                                </label>
                            </div>
                        </div>
                    `;
                }).join('') : `
                    <div class="detail-hours-empty">
                        Este empleado no tiene posiciones asignadas.
                    </div>
                `}
`;
}

function renderAttendanceHoursSummary(emp, totalHours, totalOvertime) {
    return `            </div>

            <div class="detail-hours-total-card">
                <div>
                    <span>Total de horas</span>
                    <strong id="detail-hours-total-${escapeAttr(emp.id)}">${totalHours.toFixed(1)}h</strong>
                </div>
                <div>
                    <span>Extras</span>
                    <strong id="detail-hours-overtime-${escapeAttr(emp.id)}">${totalOvertime.toFixed(1)}h</strong>
                </div>
            </div>

            <button class="detail-btn primary detail-hours-save" type="button"
                    data-app-fn="saveAttendanceDetailHours"
                    data-arg="${escapeAttr(emp.id)}">
                Guardar horas del día
            </button>
        </div>
    `;
}
