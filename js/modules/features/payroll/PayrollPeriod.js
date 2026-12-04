import { getEmployeePositionAssignment, resolveEmployeePositionTerms } from '../employees/EmployeePositionAssignments.js';
import { getDateKey, parseDate } from '../../utils/DateUtils.js';
import { resolveAdjustmentScope, resolveAdjustmentTargetIds } from './PayrollAdjustments.js';
import { capturePayrollProjectContext } from './PayrollProjectContext.js';
import * as ProjectPayrollConfigStore from './ProjectPayrollConfigStore.js';

/**
 * F1.6-A3 — scoped helpers: capture BEFORE first await, use ONLY capturedProjectId for config
 */
export async function resolveScopedPayrollPeriodContext(state, opts = {}) {
    const captured = capturePayrollProjectContext(state);
    const capturedProjectId = captured.projectId;
    if (!captured.isScoped) return { mode: 'legacy', ctx: captured, config: null, capturedProjectId: null };
    let config = null;
    let fetchError = null;
    try {
        const idb = opts.idb;
        config = await ProjectPayrollConfigStore.getConfig(capturedProjectId, idb ? { idb } : undefined);
    } catch (e) { fetchError = e; }
    if (!config) {
        const cause = fetchError ? `: ${fetchError.message}` : '';
        throw new Error(`Payroll config unavailable for project "${capturedProjectId}"${cause}`);
    }
    return { mode: 'scoped', ctx: captured, config, capturedProjectId };
}

export function resolvePayrollPeriodWithContext(ctx, config, today = new Date()) {
    const payPeriod = config ? config.payPeriod : ctx?.settings?.payPeriod;
    return resolvePayrollPeriod(payPeriod, today);
}

export function getPresentAttendanceInPeriodWithContext(ctx, employee, periodStart, periodEnd) {
    if (!employee || !isValidDateKey(periodStart) || !isValidDateKey(periodEnd) || periodStart > periodEnd) return [];
    const records = [];
    const start = parseDate(periodStart);
    const end = parseDate(periodEnd);
    for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
        const dateKey = getDateKey(date);
        const rec = ctx.getAttendance(employee.id, dateKey);
        if (rec?.present === true && rec.deletedAt == null) records.push(rec);
    }
    return records;
}

/** Missing historical positions with payable hours must not silently disappear
 * from a scoped payroll. A recorded rate is evidence; a name match is not. */
export function getUnresolvedPayrollPositions(ctx, periodStart, periodEnd) {
    if (!ctx?.isScoped || typeof ctx.getAttendance !== 'function') return [];
    const known = new Set((ctx.positions || []).map(position => String(position.id)));
    const unresolved = [];
    for (const employee of ctx.employees || []) {
        for (const record of getPresentAttendanceInPeriodWithContext(ctx, employee, periodStart, periodEnd)) {
            const fallback = record.selectedPosition || employee.positions?.[0];
            const worked = record.positionHours?.length ? record.positionHours
                : [{ positionId: fallback, hours: record.hoursWorked, overtimeHours: record.overtimeHours }];
            for (const part of worked) {
                if (!(Number(part.hours) > 0 || Number(part.overtimeHours) > 0)) continue;
                const positionId = part.positionId || fallback;
                if (positionId && known.has(String(positionId))) continue;
                const terms = record.positionAssignments?.[positionId];
                if (terms?.schemaVersion === 1 && typeof terms.hourlyRate === 'number'
                    && Number.isFinite(terms.hourlyRate) && terms.hourlyRate >= 0) continue;
                unresolved.push({ employeeId: employee.id, employeeName: employee.name, date: record.date,
                    positionId: positionId || null });
            }
        }
    }
    return unresolved;
}

function matchesConfiguredPayer(employee, records, positions, leaderId) {
    if (!Object.keys(employee.positionAssignments || {}).length && !records.some(record => record.positionAssignments)) return null;
    const requested = String(leaderId);
    if (records.length) return records.some(record => {
        const worked = record.positionHours?.length ? record.positionHours.map(part => part.positionId)
            : [record.selectedPosition || employee.positions?.[0]];
        return worked.some(positionId => {
            const position = positions.find(item => String(item.id) === String(positionId)) || { id: positionId };
            return String(resolveEmployeePositionTerms(employee, position, record).payerLeaderId) === requested;
        });
    });
    return (employee.positions || []).some(positionId => {
        const position = positions.find(item => String(item.id) === String(positionId));
        const assignment = getEmployeePositionAssignment(employee, position);
        return String(assignment.isLoanPosition ? assignment.payerLeaderId : assignment.workLeaderId) === requested;
    });
}

export function getPayrollEmployeesForPeriodWithContext(ctx, periodStart, periodEnd) {
    const exportConfig = ctx.exportConfig || {};
    const leaderFilter = exportConfig.leaderFilter || 'all';
    const adjustedInactiveIds = adjustedEmployeeIds(exportConfig);
    const leaderPositions = normalizeIds(
        (ctx.positions || [])
            .filter(position => String(position.leaderId) === String(leaderFilter))
            .map(position => position.id)
    );
    return (ctx.employees || []).filter(employee => {
        const presentRecords = getPresentAttendanceInPeriodWithContext(ctx, employee, periodStart, periodEnd);
        if (employee.active === false && !presentRecords.length && !adjustedInactiveIds.has(String(employee.id))) return false;
        if (leaderFilter === 'all') return true;
        const configured = matchesConfiguredPayer(employee, presentRecords, ctx.positions || [], leaderFilter);
        if (configured !== null) return configured;
        const currentPositions = normalizeIds([...(employee.positions || []), employee.position]);
        const historicalPositions = attendancePositionIds(presentRecords);
        return [...leaderPositions].some(id => currentPositions.has(id) || historicalPositions.has(id));
    }).sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }));
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateKey(value) {
    if (!DATE_KEY_RE.test(String(value || ''))) return false;
    const parsed = new Date(`${value}T00:00:00`);
    return !Number.isNaN(parsed.getTime()) && getDateKey(parsed) === value;
}

export function resolvePayrollPeriod(payPeriod, today = new Date()) {
    const length = Number(payPeriod?.periodLength);
    if (isValidDateKey(payPeriod?.periodStart) && Number.isInteger(length) && length >= 1 && length <= 366) {
        const startDate = new Date(`${payPeriod.periodStart}T00:00:00`);
        const endDate = new Date(startDate);
        endDate.setDate(endDate.getDate() + length - 1);
        return {
            periodStart: payPeriod.periodStart,
            periodEnd: getDateKey(endDate),
            source: 'configured'
        };
    }

    const safeToday = today instanceof Date && !Number.isNaN(today.getTime()) ? today : new Date();
    const startDate = new Date(safeToday.getFullYear(), safeToday.getMonth(), 1);
    return {
        periodStart: getDateKey(startDate),
        periodEnd: getDateKey(safeToday),
        source: 'month-fallback'
    };
}

/** Resolve the repeating payroll cycle that contains a calendar day. */
export function resolvePayrollCycle(payPeriod, date) {
    const selectedDay = parseDate(date);
    const selectedKey = getDateKey(selectedDay);
    const configured = resolvePayrollPeriod(payPeriod, selectedDay);
    if (configured.source !== 'configured') return null;

    const length = Number(payPeriod.periodLength);
    // UTC here represents calendar days, independent of local DST transitions.
    const dayMs = 86_400_000;
    const utcDay = key => Date.parse(`${key}T00:00:00Z`);
    const anchor = utcDay(configured.periodStart);
    const offset = Math.floor((utcDay(selectedKey) - anchor) / (dayMs * length));
    const start = anchor + offset * length * dayMs;
    const dateKey = time => new Date(time).toISOString().slice(0, 10);
    return {
        periodStart: dateKey(start),
        periodEnd: dateKey(start + (length - 1) * dayMs),
        length
    };
}

export function getPresentAttendanceInPeriod(employee, periodStart, periodEnd, attendance = {}) {
    if (!employee || !isValidDateKey(periodStart) || !isValidDateKey(periodEnd) || periodStart > periodEnd) return [];
    const records = [];
    const start = parseDate(periodStart);
    const end = parseDate(periodEnd);

    for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
        const dateKey = getDateKey(date);
        const record = attendance[`${employee.id}-${dateKey}`];
        if (record?.present === true && record.deletedAt == null) records.push(record);
    }
    return records;
}

function normalizeIds(values) {
    return new Set((values || []).filter(value => value != null).map(value => String(value)));
}

function attendancePositionIds(records) {
    const ids = [];
    for (const record of records) {
        if (record.selectedPosition != null) ids.push(record.selectedPosition);
        for (const position of (record.positionHours || [])) {
            if (position?.positionId != null) ids.push(position.positionId);
        }
    }
    return normalizeIds(ids);
}

function adjustedEmployeeIds(exportConfig = {}) {
    const ids = new Set();
    for (const adjustment of [
        ...(exportConfig.bonuses || []),
        ...(exportConfig.deductions || [])
    ]) {
        if (resolveAdjustmentScope(adjustment).scope !== 'employee') continue;
        resolveAdjustmentTargetIds(adjustment).forEach(id => ids.add(id));
    }
    return ids;
}

export function getPayrollEmployeesForPeriod(state, periodStart, periodEnd) {
    // F1.6-A3: capture BEFORE any await / branching; when flag ON use ctx only
    const captured = capturePayrollProjectContext(state);
    if (captured.isScoped) {
        return getPayrollEmployeesForPeriodWithContext(captured, periodStart, periodEnd);
    }
    const leaderFilter = state?.exportConfig?.leaderFilter || 'all';
    const adjustedInactiveIds = adjustedEmployeeIds(state?.exportConfig);
    const leaderPositions = normalizeIds(
        (state?.positions || [])
            .filter(position => String(position.leaderId) === String(leaderFilter))
            .map(position => position.id)
    );

    return (state?.employees || []).filter(employee => {
        const presentRecords = getPresentAttendanceInPeriod(
            employee,
            periodStart,
            periodEnd,
            state?.attendance || {}
        );
        if (employee.active === false && !presentRecords.length && !adjustedInactiveIds.has(String(employee.id))) return false;
        if (leaderFilter === 'all') return true;
        const configured = matchesConfiguredPayer(employee, presentRecords, state.positions || [], leaderFilter);
        if (configured !== null) return configured;

        const currentPositions = normalizeIds([
            ...(employee.positions || []),
            employee.position
        ]);
        const historicalPositions = attendancePositionIds(presentRecords);
        return [...leaderPositions].some(id => currentPositions.has(id) || historicalPositions.has(id));
    }).sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }));
}
