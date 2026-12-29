/** Reconciliación por jornada. Solo las decisiones confirmadas aportan horas. */
import { captureAttendancePositionAssignments } from '../employees/EmployeePositionAssignments.js';
import { state, stateManager, invalidateEmployeeStats, buildAttendanceIndex } from '../../core/AppState.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { stampAttendanceWrite, attendanceNoteFields } from './AttendanceRecordWriter.js';
import { wasEmployeeActiveOnDate } from '../../utils/DateUtils.js';
import { entityInScope } from '../projects/EntityProjectScope.js';

const stamp = row => JSON.stringify(row ?? null);
const equal = (a, b) => Math.round(a * 100) === Math.round(b * 100);
const idOf = row => String(row?.id ?? row ?? '').trim();
const splitId = item => String(item?.positionId || item?.position_id || '').trim();
const jobName = name => String(name || '').trim().toLocaleLowerCase('es');
const statuses = new Set(['verificado', 'editado', 'rechazado']);

export function validDate(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function hours(value) {
    return Number.isFinite(value) && value >= 0 && value <= 24 ? Math.round(value * 100) / 100 : NaN;
}

function closuresFor(closures) {
    return closures.filter(c => c?.status === 'closed').map(c => {
        const start = c.periodStart || c.period_start, end = c.periodEnd || c.period_end;
        if (!validDate(start) || !validDate(end) || start > end) throw new Error('No se pudo comprobar un cierre de nómina.');
        return { start, end };
    });
}

function assignment(day, jobs, regular, extra) {
    const split = day.positionHours;
    if (split != null && !Array.isArray(split)) return null;
    if (split?.length) {
        const mapped = split.map(item => ({
            positionId: splitId(item), hours: hours(item?.hours ?? item?.horasNormales ?? item?.normalHours),
            overtimeHours: hours(item?.overtimeHours ?? item?.horasExtra ?? 0)
        }));
        const sum = field => mapped.reduce((total, part) => total + part[field], 0);
        if (new Set(mapped.map(item => item.positionId)).size !== mapped.length ||
            mapped.some(item => !jobs.some(p => idOf(p) === item.positionId)) ||
            !equal(sum('hours'), regular) || !equal(sum('overtimeHours'), extra)) return null;
        return mapped;
    }
    // Mini aporta una referencia de puesto, nunca la distribución aprobada.
    if (jobs.length !== 1) return null;
    if (day.puestosMini?.some(pos => pos?.id ? idOf(pos) !== idOf(jobs[0]) :
        jobName(pos?.name) !== jobName(jobs[0].name))) return null;
    return [{ positionId: idOf(jobs[0]), hours: regular, overtimeHours: extra }];
}

function splitKey(record, jobs) {
    const position = record.selectedPosition || (jobs.length === 1 ? idOf(jobs[0]) : '');
    const parts = record.positionHours?.length ? record.positionHours : [{
        positionId: position, hours: record.hoursWorked, overtimeHours: record.overtimeHours || 0
    }];
    return JSON.stringify(parts.map(item => [splitId(item), hours(item.hours), hours(item.overtimeHours ?? 0)])
        .sort((a, b) => a[0].localeCompare(b[0])));
}

function sameDay(a, b, jobs) {
    if (!a || a.deletedAt != null || a.present !== b.present) return false;
    if (!b.present) return !a.hoursWorked && !a.overtimeHours;
    return equal(a.hoursWorked, b.hoursWorked) && equal(a.overtimeHours || 0, b.overtimeHours)
        && splitKey(a, jobs) === splitKey(b, jobs);
}

// Si Revisiones no desglosa las horas, la elección de puesto solo vale para
// esta obra, ficha, fecha y decisión. Nunca autoriza otra escritura.
function positionReviewKey(item, projectId, positionId) {
    const { day, jobs, employeeId, date } = item;
    if (!projectId || !day.saEmployeeId || !day.decididoEn || !Number.isFinite(Date.parse(day.decididoEn))
        || !positionId || !jobs.some(job => idOf(job) === positionId)
        || (day.positionHours != null && (!Array.isArray(day.positionHours) || day.positionHours.length))) return null;
    const hints = day.puestosMini?.map(pos => [idOf(pos?.id), jobName(pos?.name)]) || [];
    return JSON.stringify([projectId, day.saEmployeeId, employeeId, date, day.decididoEn,
        day.estado, day.horasNormales, day.horasExtraAutorizadas ?? 0, hints, positionId]);
}

function confirmationKey(item, projectId, parts) {
    const first = parts[0]?.positionId;
    const base = positionReviewKey(item, projectId, first);
    return !base || parts.length === 1 ? base : JSON.stringify([base, splitKey({ positionHours: parts }, item.jobs)]);
}

function matchingAttendance(item, projectId) {
    const { existing, record, jobs } = item;
    if (!existing || existing.deletedAt != null) return false;
    if (!item.needsPosition) return sameDay(existing, record, jobs);
    const parts = assignment({ positionHours: existing.positionHours }, jobs, record.hoursWorked, record.overtimeHours);
    if (!existing.positionReviewKey || !parts || parts[0]?.positionId !== existing.selectedPosition ||
        existing.positionReviewKey !== confirmationKey(item, projectId, parts)) return false;
    return sameDay(existing, { ...record, positionHours: parts }, jobs);
}

function appendNotes(current, incoming) {
    const normalize = text => text.replace(/^\s*\*\s*Nota-\d+:\s*/i, '').trim().replace(/\s+/g, ' ').normalize().toLowerCase();
    const split = text => text.split(/\s*\|\s*|\r?\n/);
    const seen = new Set(split(current).map(normalize));
    let index = Math.max(0, ...Array.from(current.matchAll(/\*\s*Nota-(\d+):/gi), m => Number(m[1])));
    for (const line of split(incoming)) {
        const key = normalize(line);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        current += (current ? '\n' : '') + '* Nota-' + (++index) + ': ' + line.replace(/^\s*\*\s*Nota-\d+:\s*/i, '').trim();
    }
    return current;
}

// Las cantidades se validan de nuevo al guardar, incluso si cambió la interfaz.
export function reviewAllocation(parts, jobs, source, manual) {
    if (!Array.isArray(parts) || parts.some(p => !p || !Number.isFinite(hours(p.hours)) ||
        !Number.isFinite(hours(p.overtimeHours)) || p.hours !== hours(p.hours) || p.overtimeHours !== hours(p.overtimeHours))) return null;
    const total = field => parts.reduce((sum, p) => sum + Math.round(p[field] * 100), 0) / 100;
    const regular = total('hours'), extra = total('overtimeHours');
    if (regular + extra > 24 || extra > source.overtimeHours ||
        (!manual && (!equal(regular, source.hoursWorked) || !equal(extra, source.overtimeHours)))) return null;
    const used = parts.filter(p => p.hours || p.overtimeHours);
    const mapped = used.length ? assignment({ positionHours: used }, jobs, regular, extra) : [];
    return mapped && { present: !!used.length, hoursWorked: regular, overtimeHours: extra,
        positionHours: mapped, selectedPosition: mapped[0]?.positionId || null, multiPosition: mapped.length > 1 };
}

const combinedHours = (normal, extra) => (Math.round(normal * 100) + Math.round((extra ?? 0) * 100)) / 100;

// Validar primero el desglose aprobado. Solo sumar extras autorizadas.
function normalizeHours(item) {
    const { existing, record, jobs, day } = item;
    if (!record?.present) return;
    const total = combinedHours(record.hoursWorked, record.overtimeHours);
    const combine = p => ({ ...p, hours: combinedHours(p.hours, p.overtimeHours), overtimeHours: 0 });
    const original = { normalHours: record.hoursWorked, overtimeHours: record.overtimeHours };
    if (record.overtimeHours) {
        item.normalized = true;
        Object.assign(record, { hoursWorked: total, overtimeHours: 0,
            positionHours: record.positionHours.map(combine), revisionesOriginalHours: original });
    }
    if (!existing?.present || existing.deletedAt != null ||
        combinedHours(existing.hoursWorked, existing.overtimeHours) !== total) return;
    // Un reparto explícito de Revisiones que difiere del de SA se compara.
    const parts = existing.positionHours?.length ? existing.positionHours :
        [{ positionId: existing.selectedPosition || (jobs.length === 1 ? idOf(jobs[0]) : null),
            hours: existing.hoursWorked, overtimeHours: existing.overtimeHours || 0 }];
    if (!assignment({ positionHours: parts }, jobs, existing.hoursWorked, existing.overtimeHours || 0)) return;
    const normalized = parts.map(combine);
    if (item.needsPosition && (day.positionHours?.length || day.puestosMini?.some(hint =>
        !parts.some(part => hint.id ? splitId(part) === idOf(hint.id) :
            jobs.some(j => idOf(j) === splitId(part) && jobName(j.name) === jobName(hint.name)))))) return;
    const local = { ...existing, hoursWorked: total, overtimeHours: 0, positionHours: normalized };
    if (!item.needsPosition && !sameDay(local, record, jobs)) return;
    if (!record.overtimeHours && (existing.overtimeHours || item.normalized)) {
        item.sameTotal = true;
        item.needsPosition = false;
        item.record = { ...local, notes: record.notes, revisionesOriginalHours: original };
    }
}

function classify(plan, item, decision, projectId) {
    const { existing, record, jobs } = item;
    if (!record) return plan.skippedRejected.push(item);
    if (item.sameTotal && existing.overtimeHours) return plan.toApply.push(item);
    if (item.sameTotal || matchingAttendance(item, projectId)) {
        if ((existing.notes || '') === record.notes) return plan.unchanged.push(item);
        item.notesOnly = true;
        item.record = { ...existing, notes: record.notes };
        return plan.toApply.push(item);
    }
    // Una jornada eliminada puede conservar horas históricas, pero ya no aporta horas a SA.
    const active = existing && existing.deletedAt == null;
    const zero = active && existing.hoursWorked === 0 && (existing.overtimeHours ?? 0) === 0;
    if (!item.missingMark && (!active || zero) && !item.needsPosition) return plan.toApply.push(item);
    plan.review.push(item);
    item.source = record;
    if (decision?.action === 'local') return plan.kept.push(item);
    const manual = decision?.action === 'manual';
    if (manual || decision?.action === 'remote') {
        if (!manual && !item.needsPosition) return plan.toApply.push(item);
        const parts = decision.parts ?? (decision.positionId ? [{ positionId: decision.positionId,
            hours: record.hoursWorked, overtimeHours: record.overtimeHours }] : null);
        const allocation = reviewAllocation(parts, jobs, record, manual);
        if (allocation) {
            item.record = { ...record, ...allocation };
            if (manual) {
                item.manual = true;
                item.record.notes = appendNotes(record.notes, 'Asistencia modificada manualmente en SA');
            } else {
                const key = confirmationKey(item, projectId, allocation.positionHours);
                if (key) item.record.positionReviewKey = key;
            }
            return plan.toApply.push(item);
        }
    }
    plan.conflicts.push(item);
}

function candidate(item, scope) {
    const { day, employee, existing, jobs, date } = item;
    const zero = day.horasNormales === 0 && (day.horasExtraAutorizadas ?? 0) === 0;
    // Los ceros sin horas previas se clasifican sin escritura después de validar.
    const absence = day.ausencia === true || (zero && !(day.horasExtraSinAutorizar > 0));
    const regular = absence ? 0 : hours(day.horasNormales);
    const extra = absence ? 0 : hours(day.horasExtraAutorizadas ?? 0);
    if (!Number.isFinite(regular + extra) || regular + extra > 24 || (!absence && regular + extra === 0)
        || (day.extraAutorizada === false && extra > 0)
        || (absence && (day.horasNormales > 0 || day.horasExtraAutorizadas > 0))) return null;
    const noteFields = attendanceNoteFields(existing);
    const remoteNote = typeof day.nota === 'string' ? day.nota.trim() : '';
    const notes = existing?.deletedAt == null ? existing?.notes || '' : noteFields.notes || '';
    const parts = absence ? [] : assignment(day, jobs, regular, extra);
    item.needsPosition = !parts;
    const positionHours = parts || [];
    return {
        ...noteFields,
        ...(scope?.enabled ? { projectId: scope.projectId } : {}),
        employeeId: employee.id, date, present: !absence, hoursWorked: regular, overtimeHours: extra,
        selectedPosition: positionHours[0]?.positionId || null, positionHours,
        multiPosition: positionHours.length > 1, deletedAt: null,
        notes: existing ? appendNotes(notes, remoteNote) : remoteNote
    };
}

// El conjunto revisable es estable durante una consulta. Las demás jornadas
// y los cierres se vuelven a leer y validar al importar.
export function updateReviewDecisions(plan, changes, projectId) {
    if (!changes.length) return [];
    const selected = new Map(changes);
    const changed = new Set();
    const groups = ['conflicts','kept','toApply'];
    for (const item of plan.review) {
        if (!selected.has(item.key)) continue;
        changed.add(item);
        item.record = item.source;
        delete item.manual;
    }
    for (const name of groups) plan[name] = plan[name].filter(item => !changed.has(item));
    const partial = { conflicts: [], kept: [], toApply: [], review: [] };
    for (const item of changed) classify(partial, item, selected.get(item.key), projectId);
    const updates = [];
    for (const name of groups) {
        if (!partial[name].length) continue;
        plan[name].push(...partial[name]);
        plan[name].sort((a, b) => a.order - b.order);
        for (const item of partial[name]) updates.push({ item, group: name });
    }
    plan.touchedDates = [...new Set(plan.toApply.map(item => item.date))].sort();
    return updates;
}

// Una consulta completa devuelve decisiones, no una cuadrícula de todas las fichas.
// Una fila local sin contraparte es una propuesta para comparar, nunca una decisión remota.
const missingMark = Symbol('sin marca recibida');
export function comparisonDays(local, response) {
    const { dias, desde, hasta } = response;
    if (response.since != null || (response.filas != null && response.filas !== dias.length)) {
        throw new Error('La consulta de Revisiones está incompleta. Vuelve a consultar el intervalo completo.');
    }
    const covered = new Set(dias.map(d => idOf(d.origenEmployeeId || d.saEmployeeId) + '-' + d.fecha));
    const employees = new Map(local.employees.filter(e => e.deletedAt == null && entityInScope(e, local.scope))
        .map(e => [idOf(e), e]));
    const missing = [];
    for (const key of Object.keys(local.attendance)) {
        const fecha = key.slice(-10);
        if (fecha < desde || fecha > hasta || key.at(-11) !== '-' || covered.has(key) || !validDate(fecha)) continue;
        const id = key.slice(0, -11);
        const employee = employees.get(id);
        const row = local.attendance[key];
        if (!employee || !row?.present || row.deletedAt != null || !entityInScope(row, local.scope) ||
            (row.employeeId && idOf(row.employeeId) !== id) || (row.date && row.date !== fecha)) continue;
        // No pasar la asistencia al helper: la marca de SA no prueba que la ficha estaba activa.
        if (!wasEmployeeActiveOnDate(employee, fecha)) continue;
        missing.push({ [missingMark]: true, estado:'sin_marca', origenEmployeeId:id, fecha,
            ausencia:true, horasNormales:0, horasExtraAutorizadas:0 });
    }
    return dias.concat(missing.sort((a,b) => a.fecha.localeCompare(b.fecha) || a.origenEmployeeId.localeCompare(b.origenEmployeeId)));
}

export function planRevisionesImport({
    days = [], cierres = [], localClosures = [], employees = [], positions = [], attendance = {},
    scope = null, reviewProjectId = null, decisions = new Map(), combineExtras = false
} = {}) {
    const inScope = item => item && item.deletedAt == null && entityInScope(item, scope);
    const employeeById = new Map(employees.filter(inScope).map(emp => [idOf(emp), emp]));
    const positionById = new Map(positions.filter(inScope).map(pos => [idOf(pos), pos]));
    const closed = closuresFor([...cierres, ...localClosures]);
    const plan = { toApply: [], conflicts: [], review: [], kept: [], unchanged: [], blockedClosed: [], unmatched: [], skippedRejected: [], scope };
    const seen = new Set();
    for (const [order, day] of days.entries()) {
        const date = day?.fecha;
        const employeeId = String(day?.origenEmployeeId || day?.saEmployeeId || '').trim();
        const key = employeeId + '-' + date;
        const employee = employeeById.get(employeeId);
        const item = { day, employee, employeeId, key, date, order, missingMark: day?.[missingMark] === true };
        if (!validDate(date) || !employeeId || (!item.missingMark && !statuses.has(day?.estado)) || (day.estado === 'rechazado' && day.ausencia !== true)) {
            plan.skippedRejected.push(item);
            continue;
        }
        if (seen.has(key)) throw new Error('Revisiones devolvió dos registros de la misma jornada. Actualiza la consulta.');
        seen.add(key);
        if (closed.some(c => date >= c.start && date <= c.end)) {
            plan.blockedClosed.push(item);
            continue;
        }
        const existing = attendance[key] || null;
        if (!employee || (existing && (!entityInScope(existing, scope) || (existing.employeeId && idOf(existing.employeeId) !== employeeId)
            || (existing.date && existing.date !== date)))) {
            plan.unmatched.push(item);
            continue;
        }
        item.existing = existing;
        item.before = stamp(existing);
        item.jobs = (employee.positions || []).map(id => positionById.get(idOf(id))).filter(Boolean);
        const decision = decisions.get(key);
        item.record = candidate(item, scope);
        const active = existing && existing.deletedAt == null;
        const ignoreZero = active ? existing.hoursWorked === 0 && !existing.overtimeHours : !day.ausencia;
        if (!item.missingMark && item.record && !item.record.present && ignoreZero) {
            plan.unchanged.push(item);
            continue;
        }
        if (combineExtras) normalizeHours(item);
        classify(plan, item, decision, reviewProjectId);
    }
    plan.touchedDates = [...new Set(plan.toApply.map(item => item.date))].sort();
    return plan;
}

// Firma de la información que el usuario comparó. No se guarda fuera de memoria.
export function comparisonState(data, days) {
    const ids = new Set(days.map(d => idOf(d.origenEmployeeId || d.saEmployeeId)));
    const employees = data.employees.filter(e => ids.has(idOf(e))).map(e => ({
        id: e.id, name: e.name, number: e.number, positions: e.positions, positionAssignments: e.positionAssignments,
        positionSalaries: e.positionSalaries, updatedAt: e.updatedAt
    }));
    return JSON.stringify([data.scope, data.localClosures, employees, data.positions,
        days.map(d => {
            const row = data.attendance[idOf(d.origenEmployeeId || d.saEmployeeId) + '-' + d.fecha];
            if (!row) return null;
            // La recarga del historial actualiza la marca de lectura y añade la clave de IndexedDB.
            const { lastAccessed, key, ...content } = row;
            return content;
        })]);
}

// Una corrección en otra fecha no invalida los días confirmados. Los cierres
// se vuelven a evaluar siempre en planRevisionesImport antes de escribir.
export function dailyComparison(data, days) {
    const grouped = new Map();
    for (const day of days) {
        if (!grouped.has(day.fecha)) grouped.set(day.fecha, []);
        grouped.get(day.fecha).push(day);
    }
    const byDate = new Map();
    for (const [date, rows] of grouped) {
        const ids = new Set(rows.map(d => idOf(d.origenEmployeeId || d.saEmployeeId)));
        const employees = data.employees.filter(e => ids.has(idOf(e)));
        const jobs = new Set(employees.flatMap(e => (e.positions || []).map(idOf)));
        const positions = data.positions.filter(p => jobs.has(idOf(p)));
        const state = comparisonState({ ...data, employees, positions, localClosures: [] }, rows);
        byDate.set(date, JSON.stringify(rows) + state);
    }
    return byDate;
}

export async function applyRevisionesImportPlan(plan, { now = Date.now(), deps = {} } = {}) {
    if (!Array.isArray(plan?.toApply)) throw new TypeError('Plan de importación inválido.');
    if (!plan.toApply.length) return { appliedCount: 0, writtenKeys: [], touchedDates: [] };
    const io = {
        state, stampAttendanceWrite, invalidateEmployeeStats, buildAttendanceIndex, saveApplicationData,
        batchSetState: callback => stateManager.batchSetState(callback), ...deps
    };
    const attendance = io.state.attendance;
    const writes = plan.toApply.map(item => {
        if (stamp(attendance?.[item.key]) !== item.before) throw new Error('La jornada cambió en SA. Vuelve a consultar.');
        const noteChanged = item.record.notes !== (item.existing?.notes || '');
        const record = item.notesOnly ? { ...item.record } : captureAttendancePositionAssignments({
            ...item.record, positionHours: item.record.positionHours.map(part => ({ ...part }))
        }, io.state, now);
        if (noteChanged) record.noteUpdatedAt = now;
        return { ...item, record: io.stampAttendanceWrite(record, now) };
    });
    const touchedDates = [...new Set(writes.map(item => item.date))].sort();
    const employees = [...new Set(writes.map(item => item.employeeId))];
    function commit(rollback) {
        io.batchSetState(() => {
            for (const write of writes) {
                if (!rollback) {
                    attendance[write.key] = write.record;
                    // AppState copia el valor asignado y devuelve un proxy. Comparar
                    // la instancia realmente instalada, sin revertir ediciones posteriores.
                    write.installed = attendance[write.key];
                    write.installedStamp = stamp(write.installed);
                } else if (attendance[write.key] === write.installed && stamp(write.installed) === write.installedStamp) {
                    if (write.existing) attendance[write.key] = write.existing;
                    else delete attendance[write.key];
                }
            }
            employees.forEach(id => io.invalidateEmployeeStats(id));
            touchedDates.forEach(day => io.buildAttendanceIndex(day));
        });
    }
    commit(false);
    try {
        const saved = await io.saveApplicationData({
            dateKeys: touchedDates, attendanceScope: plan.scope, immediate: true, requireLocalSuccess: true,
            announce: 'Asistencia importada desde Revisiones'
        });
        if (!saved?.localOk) throw new Error('No se pudieron guardar las jornadas en SA. Vuelve a consultar.');
    } catch (error) {
        if (io.state.attendance === attendance) commit(true);
        throw error;
    }
    return { appliedCount: writes.length, writtenKeys: writes.map(item => item.key), touchedDates };
}

export default { planRevisionesImport, applyRevisionesImportPlan };
