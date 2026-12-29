import { entityInScope } from '../projects/EntityProjectScope.js';
import { resolveMiniPositionId } from './MiniPositionMatch.js';
import { calculateEmployeePayrollWithContext } from '../payroll/PayrollService.js';
import { captureAttendancePositionAssignments } from '../employees/EmployeePositionAssignments.js';

const cents = n => Math.round(n * 100);
const sameHours = (a, b) => cents(a.hoursWorked) === cents(b.hoursWorked) &&
    cents(a.overtimeHours ?? 0) === cents(b.overtimeHours ?? 0);

function assignedIds(record) {
    if (!record?.present || record.deletedAt != null) return [];
    const parts = record.positionHours;
    const ids = parts?.length ? parts.filter(p => p.hours > 0 || p.overtimeHours > 0)
        .map(p => p.positionId ?? p.position_id) : [record.selectedPosition];
    return [...new Set(ids.filter(id => id != null).map(String))].sort();
}

// Cambiar de puesto nunca debe aceptar en lote una diferencia de horas ni de asistencia.
export function needsComparison({ existing, source, needsPosition }) {
    if (!needsPosition) return true;
    if (!existing || existing.deletedAt != null) return false;
    if (existing.hoursWorked === 0 && !(existing.overtimeHours ?? 0)) return false;
    return !existing.present || !sameHours(existing, source);
}

function positionIssue(item) {
    if (item.needsPosition) return true;
    const { existing, source } = item;
    if (!source?.present || !existing?.present || existing.deletedAt != null) return false;
    const before = assignedIds(existing), after = assignedIds(source);
    return before.length > 1 || after.length > 1 || before.join('|') !== after.join('|');
}

// Los indicios se muestran únicamente. Una discrepancia entre operadores de Mini
// impide que una coincidencia histórica se presente como la elección obvia.
export function suggestPosition(item, attendance = {}, scope = null) {
    const { jobs, day, employeeId, date } = item;
    if (needsComparison(item) || !jobs.length || day.positionHours?.length) return null;
    const options = jobs.map(job => ({ id: String(job.id), name: job.name }));
    const ids = options.map(job => job.id);
    if (day.puestosMini?.length) {
        const matches = day.puestosMini.map(hint => {
            if (!hint || (hint.id && !ids.includes(String(hint.id)))) return null;
            return resolveMiniPositionId({ positions: options, positionIds: ids,
                id: hint.id ? String(hint.id) : null, name: hint.name });
        });
        return matches[0] && matches.every(id => id === matches[0])
            ? { positionId: matches[0], reason: 'Mini' } : null;
    }
    const previous = [];
    const dateMs = Date.parse(date);
    for (let back = 1; back <= 35; back++) {
        const iso = new Date(dateMs - back * 86400000).toISOString().slice(0, 10);
        const prior = attendance[employeeId + '-' + iso];
        if (!prior?.present || prior.deletedAt != null || !entityInScope(prior, scope) ||
            (prior.employeeId != null && String(prior.employeeId) !== employeeId) || (prior.date && prior.date !== iso)) continue;
        const used = assignedIds(prior);
        previous.push({ sameWeekday: back % 7 === 0, id: used.length === 1 && ids.includes(used[0]) ? used[0] : null });
    }
    for (const [rows, reason] of [[previous, 'Últimas 3 jornadas'], [previous.filter(p => p.sameWeekday), 'Mismo día de la semana']]) {
        if (rows.length >= 3 && rows[0].id && rows.slice(0, 3).every(r => r.id === rows[0].id)) {
            return { positionId: rows[0].id, reason };
        }
    }
    return null;
}

// Buscar hasta 35 días de historial únicamente para la ficha visible.
export function prepareSuggestions(group, local) {
    for (const row of group.rows) {
        const { item, eligible } = row;
        if (eligible && !Object.hasOwn(item, 'hint')) item.hint = suggestPosition(item, local.attendance, local.scope);
        row.suggestion = eligible ? item.hint : null;
    }
}

const compareNumbers = new Intl.Collator('es', { numeric: true });
export function groupPositions(plan, choices) {
    const pending = new Set(plan.conflicts);
    const map = new Map();
    for (const item of plan.review) {
        if (!positionIssue(item)) continue;
        const { employeeId, employee, jobs, key } = item;
        if (!map.has(employeeId)) map.set(employeeId, { employeeId, employee, jobs, rows: [], pending: 0 });
        const group = map.get(employeeId);
        const choice = choices.get(key);
        const unresolved = pending.has(item);
        const review = needsComparison(item);
        const eligible = unresolved && !review && choice?.action !== 'pending';
        group.rows.push({ item, choice, unresolved, review, eligible, suggestion: null });
        if (unresolved) group.pending++;
    }
    for (const group of map.values()) group.rows.sort((a, b) => a.item.date.localeCompare(b.item.date));
    return [...map.values()].sort((a, b) => b.rows.length - a.rows.length ||
        compareNumbers.compare(a.employee.number, b.employee.number));
}

export function batchRows(group, marked, mode) {
    return group.rows.filter(row => {
        if (row.review || !row.item.jobs.length) return false;
        if (marked.size) return marked.has(row.item.key);
        return mode === 'all' || row.eligible;
    });
}

export function daysOf(rows) {
    const days = new Map();
    for (const { item, group } of rows) {
        const date = item.date;
        if (!days.has(date)) days.set(date, { date, total: 0, conflicts: 0, ready: 0, blocked: 0, kept: 0, unchanged: 0 });
        const d = days.get(date);
        d.total++;
        if (group === 'toApply') d.ready++;
        else if (['conflicts', 'kept', 'unchanged'].includes(group)) d[group]++;
        else d.blocked++;
    }
    return [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
}

export const canConfirm = d => !!d && d.ready > 0 && !d.conflicts && !d.blocked;

export function selectedPlan(plan, confirmed) {
    if (!confirmed.size) return plan;
    const rows = plan.toApply.filter(item => confirmed.has(item.date));
    return { ...plan, toApply: rows, touchedDates: [...new Set(rows.map(item => item.date))].sort() };
}

export function evenParts(total, n) {
    const units = cents(total);
    return Array.from({ length: n }, (_, i) => (Math.floor(units / n) + (i < units % n ? 1 : 0)) / 100);
}

// Mismo cálculo de la obra que Nómina. El importe excluye préstamos, bonos y descuentos.
export function estimatePay(local, group, role) {
    if (role !== 'admin' || !local.settings) return null;
    const selected = group.rows.filter(row => !row.unresolved && row.choice?.action !== 'local');
    if (!selected.length) return null;
    const before = new Map(), after = new Map();
    for (const { item } of selected) {
        before.set(item.date, item.existing);
        after.set(item.date, captureAttendancePositionAssignments(item.record, local));
    }
    const calculate = records => {
        const ctx = { ...local, employees: [group.employee], projectId: local.saProjectId,
            getAttendance: (_, date) => records.get(date) };
        const result = calculateEmployeePayrollWithContext(ctx, local.settings, group.employeeId,
            selected[0].item.date, selected.at(-1).item.date);
        const worked = [...records.values()].filter(r => r?.present && r.deletedAt == null);
        const expected = worked.reduce((n, r) => n + cents(r.hoursWorked) + cents(r.overtimeHours || 0), 0);
        const actual = result.breakdown.reduce((n, r) => n + cents(r.regularHours + r.holidayHours + r.restDayHours + r.overtimeHours), 0);
        if (actual !== expected || result.breakdown.some(p => !(p.hourlyRate > 0) || !Number.isFinite(p.subtotal))) return null;
        return result;
    };
    const previous = calculate(before), proposed = calculate(after);
    if (!previous || !proposed) return { missing: true };
    return { count: selected.length, previous: previous.brutoOriginal, proposed: proposed.brutoOriginal,
        breakdown: proposed.breakdown, delta: proposed.brutoOriginal - previous.brutoOriginal };
}
