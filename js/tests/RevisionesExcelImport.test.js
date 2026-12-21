import { readRevisionesAttendanceWorkbook } from '../modules/features/attendance/RevisionesExcelImport.js';
import {
    buildMiniAttendanceApplyPlan, createMiniAttendanceConflictPlan, createMiniAttendanceDraftFromConsolidatedDay,
    reviewMiniAttendanceConflict, reviewMiniAttendanceDraftRow
} from '../modules/features/attendance/MiniAttendanceDraft.js';
import { buildMiniAttendanceReviewViewModel } from '../modules/ui/MiniAttendanceReviewViewModel.js';

const first = '2026-12-19', second = '2026-12-20';
const columns = ['SA-REVISADO/v1', 'obra', first, second];
function fixture({ badGrid, badDetails } = {}) {
    const grid = [
        columns, ['N.º empleado', 'Empleado', first, second, 'ID empleado'],
        ['002', 'Alicia Demo', 16.5, null, 'a'], ['040', 'Benito Demo', null, 14, 'b']
    ];
    const details = [
        columns, ['ID empleado', 'N.º empleado', 'Fecha', 'Horas normales', 'Extras autorizadas'],
        ['a', '002', first, 8, 8.5], ['b', '040', second, 8, 6]
    ];
    if (badGrid !== undefined) grid[2][2] = badGrid;
    if (badDetails) details.push(badDetails);
    return {
        getWorksheet(name) {
            const data = name === 'Importar en SA' ? grid : name === 'Datos SA' ? details : null;
            return data && { rowCount: data.length, columnCount: 5,
                getCell: (row, col) => ({ value: data[row - 1]?.[col - 1] ?? null }) };
        }
    };
}
const employees = [{ id: 'a', number: '002', name: 'Alicia', positions: ['operador'] }];
const positions = [{ id: 'operador', name: 'Operador' }];

test('normaliza el período sin convertir blancos en ausencias', () => {
    const { items } = readRevisionesAttendanceWorkbook(fixture(), 'obra');
    expect(items.map(i => [i.displayNumber, i.workDate, i.normalHours, i.overtimeHours]))
        .toEqual([['002', first, 8, 8.5], ['040', second, 8, 6]]);
});

test('bloquea otra obra, valores editados, fórmulas y duplicados', () => {
    expect(() => readRevisionesAttendanceWorkbook(fixture(), 'obra-distinta')).toThrow(/obra abierta/);
    for (const badGrid of [12, 0, { formula: '1+15.5', result: 16.5 }]) {
        expect(() => readRevisionesAttendanceWorkbook(fixture({ badGrid }), 'obra')).toThrow(/formato/);
    }
    expect(() => readRevisionesAttendanceWorkbook(fixture({ badDetails: ['a', '002', first, 8, 8.5] }), 'obra')).toThrow(/formato/);
});

test('mismo total con reparto distinto se revisa; conservar o aceptar no duplica ni mezcla extras', () => {
    const { items } = readRevisionesAttendanceWorkbook(fixture(), 'obra');
    const id = 'a-' + first;
    const attendance = { [id]: { employeeId:'a', date:first, hoursWorked:10, overtimeHours:6.5,
        present:true, selectedPosition:'operador', positionHours:[{positionId:'operador',hours:10,overtimeHours:6.5}] } };
    let draft = createMiniAttendanceDraftFromConsolidatedDay({ date:first, items, employees, attendance, preserveHourSplit:true });
    let plan = createMiniAttendanceConflictPlan(draft, attendance, { positions });
    let view = buildMiniAttendanceReviewViewModel({ draft, conflictPlan:plan, employees, positions });
    expect(view.safeBulkSourceIndexes).toEqual([]);
    expect(() => buildMiniAttendanceApplyPlan(plan, { expectedDraftRevision:draft.revision })).toThrow(/unresolved/);
    plan = reviewMiniAttendanceConflict(plan, 0, { action:'keep_existing', acknowledged:true });
    expect(buildMiniAttendanceApplyPlan(plan, { expectedDraftRevision:draft.revision }).writes).toEqual([]);
    draft = reviewMiniAttendanceDraftRow(draft, 0, { approved:true });
    plan = createMiniAttendanceConflictPlan(draft, attendance, { positions });
    plan = reviewMiniAttendanceConflict(plan, 0, { action:'use_imported', acknowledged:true, targetPositionId:'operador' });
    const writes = buildMiniAttendanceApplyPlan(plan, { expectedDraftRevision:draft.revision, source:'revisiones-excel' }).writes;
    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBe(id);
    expect(writes[0].record).toMatchObject({ hoursWorked:8, overtimeHours:8.5, miniImportAudit:{source:'revisiones-excel'} });
});
