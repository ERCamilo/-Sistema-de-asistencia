import { entityInScope, effectiveProjectId } from '../projects/EntityProjectScope.js';

const SCHEMA = 'SA-REVISADO/v1';
const DAY = 86_400_000;
const INVALID = 'El Excel de Revisiones no tiene un formato válido. Descárgalo de nuevo sin modificarlo.';
const invalid = () => { throw new Error(INVALID); };
const key = (id, date) => JSON.stringify([id, date]);
const amount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 24
    && Math.abs(Math.round(value * 100) - value * 100) < 0.000001;
const fromISO = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const millis = Date.parse(value);
    return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === value ? millis : NaN;
};
const idValid = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const maxEmployees = 3000;
const maxDates = 62;

/** Read only the versioned SA export, without evaluating formulas or importing blanks. */
export function readRevisionesAttendanceWorkbook(workbook, expectedProject, { allowCrossProject = false } = {}) {
    const grid = workbook.getWorksheet('Importar en SA');
    const detail = workbook.getWorksheet('Datos SA');
    if (!grid || !detail) invalid();
    const cell = (sheet, row, col) => sheet.getCell(row, col).value;
    const project = cell(grid, 1, 2);
    if (cell(grid, 1, 1) !== SCHEMA || !idValid(project)) invalid();
    if (!idValid(expectedProject) || (project !== expectedProject && !allowCrossProject)) {
        throw new Error('Este Excel no corresponde a la obra abierta en SA.');
    }
    const start = cell(grid, 1, 3), end = cell(grid, 1, 4);
    const startAt = fromISO(start), endAt = fromISO(end);
    const dayCount = (endAt - startAt) / DAY + 1;
    if (!Number.isInteger(dayCount) || dayCount < 1 || dayCount > maxDates) invalid();
    const cols = dayCount + 3;
    if (grid.rowCount > maxEmployees + 2 || grid.columnCount !== cols ||
        detail.rowCount > maxEmployees * dayCount + 2 || detail.columnCount !== 5) invalid();
    if ([SCHEMA, project, start, end].some((v, i) => cell(detail, 1, i + 1) !== v)) invalid();
    if (['ID empleado', 'N.º empleado', 'Fecha', 'Horas normales', 'Extras autorizadas']
        .some((v, i) => cell(detail, 2, i + 1) !== v)) invalid();
    const dates = Array.from({ length: dayCount }, (_, i) => new Date(startAt + i * DAY).toISOString().slice(0, 10));
    if (['N.º empleado', 'Empleado', ...dates, 'ID empleado'].some((v, i) => cell(grid, 2, i + 1) !== v)) invalid();
    const days = new Set(dates);
    const details = new Map();
    for (let ri = 3; ri <= detail.rowCount; ri++) {
        const [id, number, date, normalHours, overtimeHours] = Array.from({ length: 5 }, (_, i) => cell(detail, ri, i + 1));
        if (!idValid(id) || (number !== null && (typeof number !== 'string' || number.length > 80))
            || !days.has(date) || !amount(normalHours) || !amount(overtimeHours)
            || normalHours + overtimeHours > 24) invalid();
        const itemKey = key(id, date);
        if (details.has(itemKey)) invalid();
        details.set(itemKey, { normalHours, overtimeHours, displayNumber: number ?? '' });
    }
    const items = [];
    const roster = [];
    const seen = new Set();
    for (let ri = 3; ri <= grid.rowCount; ri++) {
        const number = cell(grid, ri, 1) ?? '';
        const name = cell(grid, ri, 2);
        const id = cell(grid, ri, cols);
        if (!idValid(id) || seen.has(id) || typeof number !== 'string' || number.length > 80 ||
            typeof name !== 'string' || name.length > 256) invalid();
        seen.add(id);
        roster.push({saEmployeeId:id, displayNumber:number, displayName:name});
        for (let i = 0; i < dates.length; i++) {
            const date = dates[i];
            const itemKey = key(id, date);
            const hours = cell(grid, ri, i + 3);
            const part = details.get(itemKey);
            const blank = hours == null || (typeof hours === 'string' &&
                (hours.trim() === '' || hours.trim().toLowerCase() === 'null'));
            if (blank && !part) continue;
            if (!part || !amount(hours) || number !== part.displayNumber ||
                Math.round(hours * 100) !== Math.round((part.normalHours + part.overtimeHours) * 100)) invalid();
            details.delete(itemKey);
            items.push({
                id: itemKey, saEmployeeId: id, workDate: date,
                displayNumber: number, displayName: name, ...part,
                sources: [],
            });
        }
    }
    if (details.size) invalid();
    if (!roster.length) throw new Error('El Excel no contiene fichas para importar.');
    return { saProjectId: expectedProject, sourceProjectId: project, items, roster, dates, fromRevisionesExcel: true };
}


/** Explicit, one-record exception. Never accept an approval from the workbook. */
export function createRevisionesForceApproval({ key, record, employee, scope, date, actorUid, sourceIndex, now = Date.now() }) {
    const from = effectiveProjectId(record, scope);
    if (!scope?.enabled || !scope.projectId || !from || from === scope.projectId ||
        !employee || employee.active === false || employee.deletedAt != null || !entityInScope(employee, scope) ||
        record?.employeeId !== employee.id || record.date !== date || key !== `${employee.id}-${date}` ||
        !Number.isFinite(now) || !actorUid || !Number.isInteger(sourceIndex) || sourceIndex < 0) {
        throw new Error('No se puede forzar esta jornada: identidad, fecha u obra no verificable.');
    }
    return { key, employeeId: employee.id, date, fromProjectId: from, toProjectId: scope.projectId,
        actorUid, sourceIndex, confirmedAt: now, snapshot: JSON.stringify({...record}) };
}
export function revisionesForceMatches(approval, record, scope, key) {
    return !!approval && !!record && scope?.enabled && approval.key === key &&
        key === `${record.employeeId}-${record.date}` &&
        approval.employeeId === record.employeeId && approval.date === record.date &&
        approval.fromProjectId === effectiveProjectId(record, scope) &&
        approval.fromProjectId !== scope.projectId && approval.toProjectId === scope.projectId &&
        !!approval.fromProjectId && !!approval.actorUid && Number.isInteger(approval.sourceIndex) && approval.sourceIndex >= 0 && Number.isFinite(approval.confirmedAt) &&
        approval.snapshot === JSON.stringify({...record});
}
export function revisionesForceNote(approval, previous) {
    const parts = previous.positionHours;
    const normal = Array.isArray(parts) && parts.length ? parts.reduce((sum, part) => sum + (Number(part.hours) || 0), 0) : Number(previous.hoursWorked) || 0;
    const extra = Array.isArray(parts) && parts.length ? parts.reduce((sum, part) => sum + (Number(part.overtimeHours) || 0), 0) : Number(previous.overtimeHours) || 0;
    return `[Importación forzada Revisiones] Jornada ${approval.date}: obra anterior ${approval.fromProjectId} → ${approval.toProjectId}; antes ${normal} h normales + ${extra} h extra. Reasignación confirmada por el usuario.`;
}
/** Protect BOTH projects, including a closure added after the warning. */
export function assertRevisionesForcePayrollOpen(approval, closures, scope) {
    if (!approval || !Array.isArray(closures)) throw new Error('No se pudieron comprobar los cierres de ambas obras.');
    for (const closure of closures) {
        if (closure.status !== 'closed' || closure.deletedAt ||
            ![approval.fromProjectId, approval.toProjectId].includes(effectiveProjectId(closure, scope))) continue;
        const from = closure.periodStart || closure.period_start, to = closure.periodEnd || closure.period_end;
        if (!Number.isFinite(fromISO(from)) || !Number.isFinite(fromISO(to)) || from > to) {
            throw new Error('Hay un cierre de nómina que no se pudo comprobar.');
        }
        if (approval.date >= from && approval.date <= to) {
            throw new Error(`No se puede forzar ${approval.date}: nómina cerrada en la obra ${effectiveProjectId(closure, scope)}.`);
        }
    }
}

/** Block foreign records unless an explicit, still-current one-row approval is present.
 * Report the exact blocked rows before any write so they can be reconciled. */
export function assertRevisionesWriteScope(plan, { employees, attendance, scope }) {
    if (!plan?.writes?.length) return;
    const roster = new Map(employees.map(employee => [employee.id, employee]));
    const blocked = [];
    for (const { key, record, revisionesForce } of plan.writes) {
        const employee = roster.get(record.employeeId);
        const current = attendance[key];
        const label = employee?.number ? `N.º ${employee.number}` : `ID ${record.employeeId}`;
        if (!employee || employee.deletedAt || employee.active === false || !entityInScope(employee, scope)) {
            blocked.push({ key, label, reason: 'empleado no disponible en la obra activa' });
        } else if (revisionesForce) {
            const approved = revisionesForceMatches(revisionesForce, current, scope, key) &&
                record.projectId === scope.projectId && record.date === revisionesForce.date && plan.date === revisionesForce.date &&
                record.employeeId === revisionesForce.employeeId &&
                record.miniImportAudit?.source === 'revisiones-excel' &&
                record.miniImportAudit?.worksiteOverride?.fromProjectId === revisionesForce.fromProjectId &&
                typeof record.notes === 'string' && record.notes.includes(revisionesForceNote(revisionesForce, current));
            if (!approved) blocked.push({ key, label, reason: 'la autorización de obra ya no coincide con la jornada o falta la nota' });
        } else if (current && !entityInScope(current, scope)) {
            const owner = effectiveProjectId(current, scope);
            blocked.push({ key, label, reason: current.projectId
                ? `jornada registrada en otra obra (${owner})`
                : owner ? `jornada sin obra explícita (obra predeterminada: ${owner})`
                    : 'jornada sin obra válida' });
        }
    }
    if (!blocked.length) return;
    // Limit the displayed summary; the console contains all blocked numbers.
    console.warn('[Excel Revisiones] Escrituras bloqueadas por obra', {
        date: plan.date, activeProject: scope.projectId, blocked
    });
    const details = blocked.slice(0, 3).map(({ label, reason }) => `${label}: ${reason}`).join('; ');
    const extra = blocked.length > 3 ? ` y ${blocked.length - 3} más (ver consola)` : '';
    const error = new Error(`${plan.date}: ${details}${extra}. No se guardó este día. Puedes omitir las filas afectadas, revisar su vínculo o volver a abrir el Excel para confirmar una excepción.`);
    error.code = 'REVIS_NONSCOPED_WRITES';
    error.date = plan.date;
    error.blockedRows = blocked.map(({ key, label, reason }) => ({ key, label, reason }));
    throw error;
}
