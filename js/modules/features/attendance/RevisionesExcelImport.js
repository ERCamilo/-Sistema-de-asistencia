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
            || normalHours + overtimeHours <= 0 || normalHours + overtimeHours > 24) invalid();
        const itemKey = key(id, date);
        if (details.has(itemKey)) invalid();
        details.set(itemKey, { normalHours, overtimeHours, displayNumber: number ?? '' });
    }
    const items = [];
    const seen = new Set();
    for (let ri = 3; ri <= grid.rowCount; ri++) {
        const number = cell(grid, ri, 1) ?? '';
        const name = cell(grid, ri, 2);
        const id = cell(grid, ri, cols);
        if (!idValid(id) || seen.has(id) || typeof number !== 'string' || number.length > 80 ||
            typeof name !== 'string' || name.length > 256) invalid();
        seen.add(id);
        for (let i = 0; i < dates.length; i++) {
            const date = dates[i];
            const itemKey = key(id, date);
            const hours = cell(grid, ri, i + 3);
            const part = details.get(itemKey);
            if (hours == null && !part) continue;
            if (!part || !amount(hours) || hours <= 0 || number !== part.displayNumber ||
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
    if (!items.length) throw new Error('El Excel no contiene jornadas revisadas con horas para importar.');
    return { saProjectId: expectedProject, sourceProjectId: project, items, fromRevisionesExcel: true };
}


/** No reassign or overwrite a historical record from a different worksite.
 * Report the exact blocked rows before any write so they can be reconciled. */
export function assertRevisionesWriteScope(plan, { employees, attendance, scope }) {
    if (!plan?.writes?.length) return;
    const roster = new Map(employees.map(employee => [employee.id, employee]));
    const blocked = [];
    for (const { key, record } of plan.writes) {
        const employee = roster.get(record.employeeId);
        const current = attendance[key];
        const label = employee?.number ? `N.º ${employee.number}` : `ID ${record.employeeId}`;
        if (!employee || employee.deletedAt || !entityInScope(employee, scope)) {
            blocked.push({ key, label, reason: 'empleado no disponible en la obra activa' });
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
    const error = new Error(`${plan.date}: ${details}${extra}. No se guardó este día. Puedes omitir las filas afectadas o corregir su relación de obra en Multiobra.`);
    error.code = 'REVIS_NONSCOPED_WRITES';
    error.date = plan.date;
    error.blockedRows = blocked.map(({ key, label, reason }) => ({ key, label, reason }));
    throw error;
}
