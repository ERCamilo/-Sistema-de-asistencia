import { applyMiniAttendancePlan } from '../modules/features/attendance/MiniAttendanceImportService.js';
import { Attendance } from '../modules/features/attendance/Attendance.js';
import { MiniAttendanceAliasStore } from '../modules/services/MiniAttendanceAliasStore.js';
import { MiniAttendanceImportModal } from '../modules/ui/modals/MiniAttendanceImportModal.js';
import { readRevisionesAttendanceWorkbook, assertRevisionesWriteScope, createRevisionesForceApproval, assertRevisionesForcePayrollOpen } from '../modules/features/attendance/RevisionesExcelImport.js';
import {
    buildMiniAttendanceApplyPlan, createMiniAttendanceConflictPlan, createMiniAttendanceDraftFromConsolidatedDay,
    reviewMiniAttendanceConflict, reviewMiniAttendanceDraftRow
} from '../modules/features/attendance/MiniAttendanceDraft.js';
import { buildMiniAttendanceReviewViewModel } from '../modules/ui/MiniAttendanceReviewViewModel.js';
import { state, stateManager } from '../modules/core/AppState.js';
import { textRowLocalId } from '../modules/features/attendance/MiniAttendanceEmployeeProposal.js';

const first = '2026-12-19', second = '2026-12-20';
const columns = ['SA-REVISADO/v1', 'obra', first, second];
function fixture({ badGrid, badDetails, firstHours = [8,8.5], secondOnFirst = false } = {}) {
    const grid = [
        columns, ['N.º empleado', 'Empleado', first, second, 'ID empleado'],
        ['002', 'Alicia Demo', firstHours[0] + firstHours[1], null, 'a'], ['040', 'Benito Demo', secondOnFirst ? 14 : null, secondOnFirst ? null : 14, 'b']
    ];
    const details = [
        columns, ['ID empleado', 'N.º empleado', 'Fecha', 'Horas normales', 'Extras autorizadas'],
        ['a', '002', first, ...firstHours], ['b', '040', secondOnFirst ? first : second, 8, 6]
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


test('carga un registro histórico aunque SA reemplace el mapa y bloquea cambios posteriores', async () => {
    const old = globalThis.ExcelJS;
    globalThis.ExcelJS = {
        Workbook: class {
            constructor() {
                Object.assign(this, fixture(), { xlsx: { load: async () => {} } });
            }
        }
    };
    const host = document.createElement('div');
    const applyPlan = jest.fn();
    const dateKey = `a-${first}`;
    let attendance = {};
    const current = hoursWorked => ({
        employeeId: 'a', date: first, hoursWorked, overtimeHours: 6.5, present: true,
        selectedPosition: 'operador', positionHours: [{positionId:'operador',hours:hoursWorked,overtimeHours:6.5}]
    });
    try {
        const modal = new MiniAttendanceImportModal({
            saProjectId: 'obra', employees, positions, attendance, proposedDate: first,
            getRevisionesAttendance: () => attendance,
            guardRevisionesExcel: async ({ load }) => {
                if (load) attendance = { [dateKey]: current(10) };
                return { employees, positions };
            },
            confirmImportDates: () => true,
            applyPlan
        }).mount(host);
        await modal.setImportMode('document');
        const overtime = host.querySelector('[data-mini-revisiones-merge-overtime]');
        overtime.checked = false;
        overtime.dispatchEvent(new Event('change'));
        await modal.openRevisionesExcel({ name: 'revisiones.xlsx', size: 128, arrayBuffer: async () => new ArrayBuffer(128) });
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.attendance).toBe(attendance);
        expect(modal.connectedReview.attendanceBefore.get(dateKey)).toContain('"hoursWorked":10');
        expect(modal.conflictPlan.rows[0].autoNormalizedEqualTotal).toBe(true);
        expect(host.querySelector('[data-mini-final-summary]')).not.toBeNull();
        expect(host.querySelector('[data-mini-action="apply"]').disabled).toBe(false);

        attendance = { [dateKey]: current(9) };
        await modal.applyCurrentPlan();
        expect(applyPlan).not.toHaveBeenCalled();
        expect(modal.applyError.message).toMatch(/asistencia cambió/);
    } finally {
        if (old === undefined) delete globalThis.ExcelJS;
        else globalThis.ExcelJS = old;
    }
});

test('el interruptor solo permite ignorar la diferencia de código, nunca un formato manipulado ni un destino vacío', () => {
    expect(readRevisionesAttendanceWorkbook(fixture(), 'copia', { allowCrossProject: true }))
        .toMatchObject({ sourceProjectId: 'obra', saProjectId: 'copia' });
    expect(() => readRevisionesAttendanceWorkbook(fixture(), '', { allowCrossProject: true })).toThrow(/obra abierta/);
    expect(() => readRevisionesAttendanceWorkbook(fixture({ badGrid: 8 }), 'copia', { allowCrossProject: true }))
        .toThrow(/formato/);
});

test('el importador normal avisa de otra obra y exige el permiso también al aplicar', async () => {
    const old = globalThis.ExcelJS;
    globalThis.ExcelJS = { Workbook: class {
        constructor() { Object.assign(this, fixture(), { xlsx: { load: async () => {} } }); }
    } };
    const file = { name: 'revisiones.xlsx', size: 128, arrayBuffer: async () => new ArrayBuffer(128) };
    const host = document.createElement('div');
    const attendance = {
        [`a-${first}`]: {
            employeeId: 'a', date: first, hoursWorked: 10, overtimeHours: 6.5, present: true,
            selectedPosition: 'operador', positionHours: [{ positionId: 'operador', hours: 10, overtimeHours: 6.5 }]
        }
    };
    const applyPlan = jest.fn(async plan => ({ appliedCount: plan.writes.length, keptCount: plan.keptKeys.length }));
    const guard = jest.fn(async () => ({ employees, positions }));
    let allowed = false;
    try {
        const modal = new MiniAttendanceImportModal({
            saProjectId: 'copia', attendance, proposedDate: first, guardRevisionesExcel: guard,
            allowsRevisionesCrossProject: () => allowed, confirmImportDates: () => true, applyPlan
        }).mount(host);
        await modal.setImportMode('document');
        const overtime = host.querySelector('[data-mini-revisiones-merge-overtime]');
        overtime.checked = false;
        overtime.dispatchEvent(new Event('change'));
        await modal.openRevisionesExcel(file);
        expect(host.textContent).toMatch(/no corresponde a la obra abierta/);
        expect(guard).not.toHaveBeenCalled();
        allowed = true;

        await modal.openRevisionesExcel(file);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.textContent).toMatch(/otra obra \(obra\).*obra abierta \(copia\)/);
        expect(modal.draft.rows[0].allocation).toEqual({ normalHours: 8, overtimeHours: 8.5 });
        expect(applyPlan).not.toHaveBeenCalled();
        expect(modal.conflictPlan.rows[0].autoNormalizedEqualTotal).toBe(true);
        expect(host.querySelector('[data-mini-final-summary]')).not.toBeNull();
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Aplicar y continuar');

        allowed = false;
        await modal.applyCurrentPlan();
        expect(host.textContent).toMatch(/permiso de prueba.*apagado/);
        expect(applyPlan).not.toHaveBeenCalled();

        allowed = true;
        await expect(modal.applyCurrentPlan()).resolves.toMatchObject({ appliedCount: 1 });
        expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ dates: [first], plan: expect.any(Object) }));
        expect(applyPlan).toHaveBeenCalledTimes(1);
        const [plan] = applyPlan.mock.calls[0];
        expect(plan.writes[0]).toMatchObject({ key: `a-${first}`, record: { hoursWorked: 8, overtimeHours: 8.5 } });
    } finally {
        if (old === undefined) delete globalThis.ExcelJS;
        else globalThis.ExcelJS = old;
    }
});

const excelFile = { name: 'revisiones.xlsx', size: 128, arrayBuffer: async () => new ArrayBuffer(128) };

function setupExcelModal(attendance, overrides = {}, workbookFixture = fixture()) {
    const original = globalThis.ExcelJS;
    globalThis.ExcelJS = { Workbook: class {
        constructor() { Object.assign(this, workbookFixture, { xlsx: { load: async () => {} } }); }
    } };
    const host = document.createElement('div');
    const applyPlan = jest.fn(async plan => ({ appliedCount: plan.writes.length, keptCount: plan.keptKeys.length }));
    const modal = new MiniAttendanceImportModal({
        saProjectId: 'obra', importMode: 'document', attendance, proposedDate: first,
        guardRevisionesExcel: async () => ({ employees, positions }),
        confirmImportDates: () => true, applyPlan, ...overrides
    }).mount(host);
    const cleanup = () => {
        if (original === undefined) delete globalThis.ExcelJS;
        else globalThis.ExcelJS = original;
    };
    return { host, applyPlan, modal, cleanup };
}

test('Documento configura la suma antes de abrir y aplica el total como normal guardando el desglose original en auditoría', async () => {
    const { host, applyPlan, modal, cleanup } = setupExcelModal({});
    try {
        expect(host.querySelector('[data-mini-revisiones-merge-overtime]').checked).toBe(true);
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.querySelector('[data-mini-revisiones-merge-overtime]')).toBeNull();
        expect(modal.draft.rows[0].allocation).toEqual({ normalHours: 16.5, overtimeHours: 0 });
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        await modal.applyCurrentPlan();
        const [plan] = applyPlan.mock.calls[0];
        expect(plan.writes[0].record).toMatchObject({
            hoursWorked: 16.5, overtimeHours: 0,
            positionHours: [{ positionId: 'operador', hours: 16.5, overtimeHours: 0 }],
            miniImportAudit: {
                original: { normalHours: 8, overtimeHours: 8.5, totalHours: 16.5 },
                applied: { normalHours: 16.5, overtimeHours: 0, totalHours: 16.5 }
            }
        });
    } finally { cleanup(); }
});

test('una coincidencia con puesto histórico no pide elegir y no reescribe el registro', async () => {
    const key = `a-${first}`;
    const attendance = { [key]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:16.5, overtimeHours:0, present:true,
        selectedPosition:'puesto-historico', positionHours:[{positionId:'puesto-historico',hours:16.5,overtimeHours:0}],
        notes:'Se conserva la nota'
    } };
    const { host, applyPlan, modal, cleanup } = setupExcelModal(attendance, {
        entityScope:{ enabled:true, projectId:'obra', defaultProjectId:'otra' }
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Continuar sin cambios');
        expect(host.querySelector('[data-mini-attendance-source]')).toBeNull();
        expect(host.textContent).toMatch(/Coincide · Sin cambios/);
        await modal.applyCurrentPlan();
        expect(applyPlan).toHaveBeenCalledWith(expect.objectContaining({ writes: [], keptKeys: [key] }), expect.any(Object));
        expect(attendance[key].notes).toBe('Se conserva la nota');
    } finally { cleanup(); }
});

test.each([
    ['otra obra', { projectId:'otra' }],
    ['mismo total pero otro reparto', { hoursWorked:8, overtimeHours:8.5 }],
    ['totales por puesto inconsistentes', { positionHours:[{ positionId:'operador', hours:8, overtimeHours:8.5 }] }],
    ['registro eliminado', { deletedAt:1 }],
    ['registro no presente', { present:false }]
])('no conserva automáticamente %s', async (_kind, overrides) => {
    const attendance = { [`a-${first}`]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:16.5, overtimeHours:0, present:true,
        selectedPosition:'operador', ...overrides
    } };
    const { host, modal, cleanup } = setupExcelModal(attendance, {
        entityScope:{ enabled:true, projectId:'obra', defaultProjectId:'otra' }
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.conflictPlan.rows[0].keptIdentical).toBeUndefined();
    } finally { cleanup(); }
});

test('un botón fijo aplica y avanza solo después del guardado; un fallo se queda visible y el último día finaliza', async () => {
    const roster = [...employees, { id:'b', number:'040', name:'Benito', positions:['operador'] }];
    const { host, applyPlan, modal, cleanup } = setupExcelModal({}, {
        employees: roster,
        guardRevisionesExcel: async () => ({ employees: roster, positions })
    });
    const advance = jest.spyOn(modal, 'applyAndAdvanceRevisiones');
    const applyFromFooter = () => {
        host.querySelector('.mini-import-excel-footer [data-mini-action="apply"]').click();
        return advance.mock.results.at(-1).value;
    };
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Aplicar y continuar');

        applyPlan.mockRejectedValueOnce(new Error('No se pudo confirmar el guardado'));
        await applyFromFooter();
        expect(modal.connectedReviewDate()).toBe(first);
        expect(host.querySelector('.mini-import-excel-footer [role="alert"]').textContent).toContain('No se pudo confirmar el guardado');
        expect(host.querySelector('[data-mini-action="next-connected-day"]')).toBeNull();

        let finish;
        applyPlan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = applyFromFooter();
        await Promise.resolve();
        expect(modal.connectedReviewDate()).toBe(first);
        expect(host.querySelector('.mini-import-excel-footer [data-mini-action="apply"]').disabled).toBe(true);
        finish({ appliedCount:1, keptCount:0 });
        await pending;
        expect(applyPlan).toHaveBeenLastCalledWith(expect.objectContaining({ date:first }), expect.objectContaining({ confirmLocalSave:true }));
        expect(modal.connectedReviewDate()).toBe(second);
        expect(host.textContent).toMatch(/19\/12\/2026: 1 jornada/);
        expect(host.querySelector('[data-mini-action="next-connected-day"]')).toBeNull();

        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Aplicar y finalizar');
        await applyFromFooter();
        expect(host.textContent).toMatch(/Días revisados en SA: 2/);
        expect(host.querySelector('[data-mini-action="complete-connected-import"]')).toBeNull();
    } finally { cleanup(); }
});


test('diagnostica las jornadas de otra obra sin modificar la copia ni relajar su protección', () => {
    const scope = { enabled: true, projectId: 'copia', defaultProjectId: 'original' };
    const roster = [{ id: 'a', number: '002', projectId: 'copia' }, { id: 'b', number: '040', projectId: 'copia' }];
    const plan = { date: first, writes: roster.map(e => ({ key: e.id + '-' + first, record: { employeeId: e.id } })) };
    const attendance = {
        ['a-' + first]: { projectId: 'original', hoursWorked: 8 },
        ['b-' + first]: { hoursWorked: 10 }
    };
    const before = JSON.stringify(attendance);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
        expect(() => assertRevisionesWriteScope(plan, { employees: roster, attendance, scope }))
            .toThrow(/002: jornada registrada en otra obra.*040: jornada sin obra explícita/);
        expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ date: first, activeProject: 'copia' }));
        expect(JSON.stringify(attendance)).toBe(before);
        expect(() => assertRevisionesWriteScope(plan, {
            employees: roster, attendance: { ['a-' + first]: { projectId: 'copia' } }, scope
        })).not.toThrow();
        expect(() => assertRevisionesWriteScope(plan, {
            employees: [{ ...roster[0], deletedAt: 123 }, roster[1]], attendance: {}, scope
        })).toThrow(/002: empleado no disponible/);
        expect(() => assertRevisionesWriteScope({ ...plan, writes: [] }, { employees: roster, attendance, scope })).not.toThrow();
    } finally { warn.mockRestore(); }
});


test('sumar extras convierte automáticamente una jornada de igual total sin elegir fuente', async () => {
    const key = `a-${first}`;
    const attendance = { [key]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:8, overtimeHours:8.5, present:true,
        selectedPosition:'operador', positionHours:[{positionId:'operador',hours:8,overtimeHours:8.5}],
        notes:'Nota original'
    }};
    const { host, applyPlan, modal, cleanup } = setupExcelModal(attendance, {
        entityScope:{ enabled:true, projectId:'obra', defaultProjectId:'otra' }
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.textContent).toMatch(/Mismo total · Extras a normales/);
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Aplicar y continuar');
        expect(host.querySelector('[data-mini-attendance-source]')).toBeNull();
        expect(attendance[key].overtimeHours).toBe(8.5);
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan).toHaveBeenCalledWith(expect.objectContaining({
            writes:[expect.objectContaining({ key, record:expect.objectContaining({
                hoursWorked:16.5, overtimeHours:0, notes:'Nota original',
                miniImportAudit:expect.objectContaining({ normalization:'equal-total-to-normal',
                    previousSA:{normalHours:8,overtimeHours:8.5} })
            }) })], keptKeys:[]
        }), expect.any(Object));
    } finally { cleanup(); }
});

test('igual total en varios puestos se normaliza preservando horas de cada puesto', async () => {
    const roster = [{ ...employees[0], positions:['operador','ayudante'] }];
    const catalog = [...positions, { id:'ayudante', name:'Ayudante' }];
    const key = `a-${first}`;
    const attendance = { [key]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:8, overtimeHours:8.5, present:true,
        selectedPosition:'operador', multiPosition:true, positionHours:[
            {positionId:'operador',hours:5,overtimeHours:3, history:'conservar'},
            {positionId:'ayudante',hours:3,overtimeHours:5.5}
        ]
    }};
    const { host, applyPlan, modal, cleanup } = setupExcelModal(attendance, {
        entityScope:{ enabled:true, projectId:'obra', defaultProjectId:'otra' },
        guardRevisionesExcel:async()=>({employees:roster,positions:catalog})
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.textContent).toMatch(/Mismo total · Extras a normales/);
        await modal.applyCurrentPlan();
        const record=applyPlan.mock.calls[0][0].writes[0].record;
        expect(record.positionHours).toEqual([
            {positionId:'operador',hours:8,overtimeHours:0,history:'conservar'},
            {positionId:'ayudante',hours:8.5,overtimeHours:0}
        ]);
        expect(record.multiPosition).toBe(true);
    } finally { cleanup(); }
});

test.each([
    ['total diferente', {hoursWorked:9}, true],
    ['otra obra', {projectId:'otra'}, true],
    ['puesto inválido', {selectedPosition:'historico'}, true],
    ['registro eliminado', {deletedAt:1}, true],
    ['desglose inconsistente', {positionHours:[{positionId:'operador',hours:9,overtimeHours:8.5}]}, true]
])('no normaliza automáticamente: %s', async (_label, changes, merge) => {
    const key = `a-${first}`;
    const attendance = { [key]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:5, overtimeHours:11.5, present:true,
        selectedPosition:'operador', ...changes
    }};
    const { host, modal, applyPlan, cleanup } = setupExcelModal(attendance, {
        entityScope:{enabled:true,projectId:'obra',defaultProjectId:'otra'}
    });
    try {
        if (!merge) {
            const control = host.querySelector('[data-mini-revisiones-merge-overtime]');
            control.checked = false;
            control.dispatchEvent(new Event('change'));
        }
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.conflictPlan.rows[0].autoNormalizedEqualTotal).toBeFalsy();
        expect(modal.conflictPlan.hasBlockingIssues).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
    } finally { cleanup(); }
});


test.each([
    ['totales internos desactualizados', { hoursWorked: 11, overtimeHours: 3 }],
    ['sin identificadores duplicados en el registro', { employeeId: undefined, date: undefined }],
    ['sin selección de cargo duplicada', { selectedPosition: undefined }],
    ['selección histórica desactualizada', { selectedPosition: 'cargo-antiguo' }],
    ['cache de horas incompleto', { hoursWorked: undefined, overtimeHours: undefined }],
    ['cache y reparto difieren', { hoursWorked: 8, overtimeHours: 2 }]
])('11 h mostradas en SA (8+3) se normalizan sin seleccionar: %s', async (_label, changes) => {
    const key = `a-${first}`;
    const attendance = { [key]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:8, overtimeHours:3, present:true,
        selectedPosition:'operador', positionHours:[{positionId:'operador',hours:8,overtimeHours:3}], ...changes
    }};
    const { host, modal, applyPlan, cleanup } = setupExcelModal(attendance, {
        entityScope:{enabled:true,projectId:'obra',defaultProjectId:'otra'}
    }, fixture({firstHours:[8,3]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.querySelector('[data-mini-attendance-source]')).toBeNull();
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Aplicar y continuar');
        expect(host.textContent).toMatch(/Mismo total · Extras a normales/);
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        const result = applyPlan.mock.calls[0][0].writes[0].record;
        expect(result).toMatchObject({employeeId:'a',date:first,hoursWorked:11,overtimeHours:0,
            selectedPosition:'operador',positionHours:[{positionId:'operador',hours:11,overtimeHours:0}],
            miniImportAudit:{previousSAByPosition:{normalHours:8,overtimeHours:3}}});
    } finally { cleanup(); }
});

test('un cargo histórico conocido se conserva aunque ya no sea el asignado al empleado', async () => {
    const key = `a-${first}`;
    const attendance = { [key]: {
        employeeId:'a', date:first, projectId:'obra', hoursWorked:8, overtimeHours:3, present:true,
        selectedPosition:'antiguo', positionHours:[{positionId:'antiguo',hours:8,overtimeHours:3}]
    }};
    const { host, modal, applyPlan, cleanup } = setupExcelModal(attendance, {
        entityScope:{enabled:true,projectId:'obra',defaultProjectId:'otra'},
        guardRevisionesExcel:async()=>({employees,positions:[...positions,{id:'antiguo',name:'Ayudante histórico'}]})
    }, fixture({firstHours:[8,3]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.textContent).toMatch(/Mismo total · Extras a normales/);
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record.positionHours)
            .toEqual([{positionId:'antiguo',hours:11,overtimeHours:0}]);
    } finally { cleanup(); }
});

test.each([
    ['otra obra', {projectId:'otra'}, /otra obra/],
    ['identidad contradictoria', {employeeId:'otro'}, /identidad/],
    ['fecha contradictoria', {date:second}, /fecha/],
    ['cargo no encontrado', {positionHours:[{positionId:'sin-catalogo',hours:8,overtimeHours:3}]}, /cargo histórico/]
])('igual total pero %s no se aplica y explica el motivo', async (_label, changes, reason) => {
    const attendance = { [`a-${first}`]: {
        employeeId:'a',date:first,projectId:'obra',hoursWorked:8,overtimeHours:3,present:true,
        selectedPosition:'operador',positionHours:[{positionId:'operador',hours:8,overtimeHours:3}],...changes
    }};
    const { host, modal, applyPlan, cleanup } = setupExcelModal(attendance, {
        entityScope:{enabled:true,projectId:'obra',defaultProjectId:'otra'}
    }, fixture({firstHours:[8,3]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.conflictPlan.rows[0].normalizationReviewReason).toMatch(reason);
        expect(modal.conflictPlan.hasBlockingIssues).toBe(true);
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.textContent).toMatch(reason);
        expect(applyPlan).not.toHaveBeenCalled();
    } finally { cleanup(); }
});


test('avisa de otra obra antes de la revisión y permite omitir únicamente esa jornada', async () => {
    const scope = {enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster = [...employees, {id:'b',number:'040',name:'Benito',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const key = `a-${first}`;
    const foreign = {employeeId:'a',date:first,present:true,projectId:'otra',hoursWorked:8,overtimeHours:3,selectedPosition:'operador'};
    const attendance = { [key]:foreign };
    const guard = async ({plan}) => { assertRevisionesWriteScope(plan,{employees:roster,attendance,scope}); return {employees:roster,positions}; };
    const {host, modal, applyPlan, cleanup} = setupExcelModal(attendance, {
        entityScope:scope, guardRevisionesExcel:guard
    },fixture({firstHours:[8,3],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.textContent).toMatch(/Jornadas de otra obra en este día: N.º 002/);
        host.querySelector('[data-mini-action="omit-revisiones-scope"]').click();
        expect(modal.draft.rows[0].excluded).toBe(true);
        expect(modal.draft.rows[1].excluded).toBe(false);
        expect(applyPlan).not.toHaveBeenCalled();
        expect(attendance[key]).toBe(foreign);
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.querySelector('[data-mini-action="apply"]').disabled).toBe(false);
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes.map(w=>w.key)).toEqual([`b-${first}`]);
        expect(attendance[key]).toBe(foreign);
        await modal.completeConnectedDayReview();
        expect(host.textContent).toMatch(/Jornadas omitidas por obra: 1.*N.º 002/);
    } finally { cleanup(); }
});

test('tras un bloqueo final omite solo las claves rechazadas y conserva las otras confirmaciones', async () => {
    const scope = {enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster = [...employees, {id:'b',number:'040',name:'Benito',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const key = `a-${first}`;
    const attendance = { [key]:{employeeId:'a',date:first,present:true,projectId:'obra',hoursWorked:8,overtimeHours:3,selectedPosition:'operador'} };
    const guard = async ({plan}) => { assertRevisionesWriteScope(plan,{employees:roster,attendance,scope}); return {employees:roster,positions}; };
    const {host, modal, applyPlan, cleanup} = setupExcelModal(attendance, {
        entityScope:scope, guardRevisionesExcel:guard
    },fixture({firstHours:[8,3],secondOnFirst:true}));
    const warn=jest.spyOn(console,'warn').mockImplementation(()=>{});
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.querySelector('[data-mini-action="omit-revisiones-scope"]')).toBeNull();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.querySelector('[data-mini-action="apply"]').disabled).toBe(false);
        attendance[key] = {...attendance[key],projectId:'otra'};
        await modal.applyCurrentPlan();
        expect(applyPlan).not.toHaveBeenCalled();
        expect(modal.applyError.code).toBe('REVIS_NONSCOPED_WRITES');
        expect(host.querySelector('[data-mini-action="omit-revisiones-scope"]').textContent).toBe('Omitir 1 jornada bloqueada');
        host.querySelector('[data-mini-action="omit-revisiones-scope"]').click();
        expect(host.querySelector('[data-mini-action="apply"]').disabled).toBe(false);
        expect(host.querySelector('[data-mini-action="accept-automatic"]')).toBeNull();
        expect(modal.draft.rows[0].excluded).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes.map(w=>w.key)).toEqual([`b-${first}`]);
        expect(attendance[key].projectId).toBe('otra');
    } finally { warn.mockRestore(); cleanup(); }
});

test('el selector deja días iguales sin seleccionar y respeta cambios manuales sin escribir', async () => {
    const roster = [...employees, { id:'b', number:'040', name:'Benito', positions:['operador'] }];
    const attendance = { ['a-' + first]: { employeeId:'a', date:first, projectId:'obra',
        present:true, hoursWorked:16.5, overtimeHours:0, selectedPosition:'operador' } };
    const { host, modal, applyPlan, cleanup } = setupExcelModal(attendance, {
        entityScope:{ enabled:true, projectId:'obra', defaultProjectId:'otra' },
        guardRevisionesExcel:async()=>({employees:roster,positions})
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(modal.stage).toBe('excel-dates');
        expect(host.querySelector('[data-mini-excel-date-row="' + first + '"]').textContent).toMatch(/Coincide/);
        expect(host.querySelector('[data-mini-excel-date="' + first + '"]').checked).toBe(false);
        expect(host.querySelector('[data-mini-excel-date="' + second + '"]').checked).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        expect(host.querySelector('[data-mini-excel-date="' + first + '"]').checked).toBe(true);
        host.querySelector('[data-mini-action="excel-select-changes"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.connectedReviewDate()).toBe(second);
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        await modal.applyAndAdvanceRevisiones();
        expect(applyPlan).toHaveBeenCalledTimes(1);
        expect(applyPlan.mock.calls[0][0].writes.map(w=>w.key)).toEqual(['b-' + second]);
        expect(host.textContent).toMatch(/Días iguales sin cambios: 1/);
    } finally { cleanup(); }
});

test('una nómina cerrada queda deshabilitada y no puede activarse con seleccionar todos', async () => {
    const { host, modal, applyPlan, cleanup } = setupExcelModal({}, {
        guardRevisionesExcel:async()=>({employees,positions,closedDates:[first]})
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(host.querySelector('[data-mini-excel-date-row="' + first + '"]').textContent).toMatch(/Nómina cerrada/);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        expect(host.querySelector('[data-mini-excel-date="' + first + '"]').disabled).toBe(true);
        expect(host.querySelector('[data-mini-excel-date="' + first + '"]').checked).toBe(false);
        host.querySelector('[data-mini-action="excel-select-none"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.textContent).toMatch(/Días pendientes\/no seleccionados: 19\/12\/2026, 20\/12\/2026/);
        expect(applyPlan).not.toHaveBeenCalled();
    } finally { cleanup(); }
});

test('dejar una fila en conflicto pendiente conserva el registro y aplica el resto del día', async () => {
    const roster = [...employees, { id:'b', number:'040', name:'Benito', positions:['operador'] }].map(e=>({...e,projectId:'obra'}));
    const scope = {enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const key = 'a-' + first;
    const attendance = {[key]:{employeeId:'a',date:first,present:true,projectId:'otra',hoursWorked:9,overtimeHours:0,selectedPosition:'operador'}};
    const {host, modal, applyPlan, cleanup} = setupExcelModal(attendance, {
        entityScope:scope, guardRevisionesExcel:async({plan})=>{
            assertRevisionesWriteScope(plan,{employees:roster,attendance,scope}); return {employees:roster,positions};
        }
    }, fixture({firstHours:[8,3],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(host.textContent).toMatch(/1 de otra obra/);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const defer = host.querySelector('[data-mini-action="excel-defer-row"]');
        expect(defer).not.toBeNull();
        defer.click();
        expect(modal.draft.rows[0].excluded).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        await modal.applyAndAdvanceRevisiones();
        expect(applyPlan.mock.calls[0][0].writes.map(w=>w.key)).toEqual(['b-' + first]);
        expect(attendance[key].projectId).toBe('otra');
        expect(host.textContent).toMatch(/Jornadas dejadas pendientes: 1.*N.º 002/);
    } finally { cleanup(); }
});

test('dejar un día pendiente avanza al siguiente sin escribir ni cuenta como aplicado', async () => {
    const roster = [...employees, {id:'b',number:'040',name:'Benito',positions:['operador']}];
    const {host, modal, applyPlan, cleanup} = setupExcelModal({}, {
        guardRevisionesExcel:async()=>({employees:roster,positions})
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="excel-defer-day"]').click();
        expect(modal.connectedReviewDate()).toBe(second);
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        await modal.applyAndAdvanceRevisiones();
        expect(applyPlan.mock.calls[0][0].date).toBe(second);
        expect(host.textContent).toMatch(/Días pendientes\/no seleccionados: 19\/12\/2026/);
    } finally { cleanup(); }
});

test('ignorar se registra aparte de pendiente y no modifica el empleado ignorado', async () => {
    const roster = [...employees, {id:'b',number:'040',name:'Benito',positions:['operador']}];
    const key='a-'+first;
    const attendance = {[key]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:9,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:{enabled:true,projectId:'obra',defaultProjectId:'otra'},
        guardRevisionesExcel:async()=>({employees:roster,positions}),confirmIgnore:()=>true
    },fixture({firstHours:[8,3],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const item=modal.attentionReviewItems()[0];
        modal.requestIgnoreReviewUnit(item);
        await Promise.resolve();
        expect(modal.draft.rows[0].excluded).toBe(true);
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        await modal.applyAndAdvanceRevisiones();
        expect(applyPlan.mock.calls[0][0].writes.map(w=>w.key)).toEqual(['b-'+first]);
        expect(host.textContent).toMatch(/Jornadas ignoradas: 1.*N.º 002/);
        expect(host.textContent).not.toMatch(/Jornadas dejadas pendientes/);
    } finally {cleanup();}
});

test('el diagnóstico previo muestra ficha, obra, fecha y horas; no mueve la jornada', async () => {
    const scope = {enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster = [...employees, {id:'b',number:'040',name:'Benito',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const key='a-'+first, record={employeeId:'a',date:first,projectId:'otra',present:true,hoursWorked:8,overtimeHours:3,selectedPosition:'operador'};
    const attendance={[key]:record};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:scope,guardRevisionesExcel:async({plan})=>{
            assertRevisionesWriteScope(plan,{employees:roster,attendance,scope});return {employees:roster,positions};
        }
    },fixture({firstHours:[8,3],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        const diagnostic=host.querySelector('.mini-import-excel-diagnostics');
        expect(diagnostic.querySelector('summary').textContent).toContain('N.º 002');
        diagnostic.open=true;
        const detail=diagnostic.querySelector('[data-mini-foreign-record]');
        expect(detail.textContent).toMatch(/N.º 002 · Alicia.*19\/12\/2026.*8 h normales \+ 3 h extra.*Excel: 11 h.*Obra registrada: otra.*Obra abierta: obra/);
        expect(detail.textContent).toContain(key);
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.querySelector('[data-mini-action="review-foreign-record"]')).not.toBeNull();
        expect(modal.conflictPlan.rows[0].existing).toBeNull();
        expect(modal.conflictPlan.rows[0].foreignExisting.record.projectId).toBe('otra');
        expect(modal.conflictPlan.rows[0].blockers).toContain('attendance_other_worksite');
        host.querySelector('[data-mini-action="review-foreign-record"]').click();
        expect(modal.reviewStep).toBe('individual');
        expect(host.querySelector('[data-mini-attendance-source]')).toBeNull();
        expect(host.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(true);
        expect(attendance[key]).toBe(record);
        expect(applyPlan).not.toHaveBeenCalled();
    } finally {cleanup();}
});

test('crear o vincular una ficha del Excel solo incorpora personal de la obra y recuerda el ID en los demás días', async () => {
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const raw=[columns,['N.º empleado','Empleado',first,second,'ID empleado'],['120','Demo Nuevo',8,9,'source-120']];
    const details=[columns,['ID empleado','N.º empleado','Fecha','Horas normales','Extras autorizadas'],['source-120','120',first,8,0],['source-120','120',second,8,1]];
    const workbook={getWorksheet(name){const rows=name==='Datos SA'?details:raw;return {rowCount:rows.length,columnCount:5,getCell:(row,col)=>({value:rows[row-1]?.[col-1]??null})};}};
    const oldEmployees=state.employees, oldPositions=state.positions;
    const scopedPosition={id:'operador',name:'Operador',projectId:'obra'};
    const newEmployee={id:'new-120',number:'120',name:'Demo Nuevo',positions:['operador'],projectId:'obra',active:true};
    const {host,modal,applyPlan,cleanup}=setupExcelModal({},{
        entityScope:scope,guardRevisionesExcel:async()=>({employees:[],positions:[scopedPosition]})
    },workbook);
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.draft.rows[0].match.status).toBe('unmatched');
        stateManager.setState({employees:[newEmployee,{id:'foreign',number:'120',name:'Otro',positions:['foreign-pos'],projectId:'otra'}],
            positions:[scopedPosition,{id:'foreign-pos',name:'Otro',projectId:'otra'}]});
        modal.linkDraftRowsToAcceptedEmployees([{miniLocalId:textRowLocalId('120','Demo Nuevo'),saEmployeeId:'foreign'}]);
        expect(modal.draft.rows[0].match.status).toBe('unmatched');
        modal.linkDraftRowsToAcceptedEmployees([{miniLocalId:textRowLocalId('120','Demo Nuevo'),saEmployeeId:'new-120'}]);
        expect(modal.draft.rows[0].match.employeeId).toBe('new-120');
        expect(modal.draft.rows[0].approved).toBe(false);
        expect(modal.employees.map(e=>e.id)).toEqual(['new-120']);
        expect(modal.positions.map(p=>p.id)).toEqual(['operador']);
        modal.deferRevisionesDay();
        expect(modal.connectedReviewDate()).toBe(second);
        expect(modal.draft.rows[0].match.employeeId).toBe('new-120');
        expect(modal.connectedReview.consolidation.items.every(item=>item.saEmployeeId==='source-120')).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
    } finally {stateManager.setState({employees:oldEmployees,positions:oldPositions});cleanup();}
});

test('un cambio manual de vínculo compara la jornada de la nueva ficha, nunca la de otra obra',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito',positions:['operador']},
        {id:'c',number:'005',name:'Ficha de la copia',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const oldKey='a-'+first,targetKey='c-'+first;
    const attendance={
        [oldKey]:{employeeId:'a',date:first,projectId:'otra',present:true,hoursWorked:8,overtimeHours:3,selectedPosition:'operador'},
        [targetKey]:{employeeId:'c',date:first,projectId:'obra',present:true,hoursWorked:7,overtimeHours:0,selectedPosition:'operador'}
    };
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:scope,guardRevisionesExcel:async({plan})=>{
            assertRevisionesWriteScope(plan,{employees:roster,attendance,scope});return {employees:roster,positions};
        }
    },fixture({firstHours:[8,3],secondOnFirst:true}));
    try{
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="review-foreign-record"]').click();
        expect(host.textContent).toMatch(/Registro de otra obra \(no comparable\)/);
        const select=host.querySelector('[data-mini-employee]');
        select.value='c';select.dispatchEvent(new Event('change'));
        const row=modal.conflictPlan.rows.find(item=>item.employeeId==='c');
        expect(row.existing.record.hoursWorked).toBe(7);
        expect(row.foreignExisting).toBeUndefined();
        expect(row.decision.acknowledged).toBe(false);
        expect(modal.draft.rows[0].approved).toBe(false);
        expect(host.querySelector('[data-mini-existing-breakdown]').textContent).toMatch(/Registro actual en SA7.00 h/);
        expect(applyPlan).not.toHaveBeenCalled();
        expect(attendance[oldKey].projectId).toBe('otra');
    }finally{cleanup();}
});

function repeatedEmployeeWorkbook(sourceProject = 'obra') {
    const meta = ['SA-REVISADO/v1', sourceProject, first, second];
    const grid = [meta, ['N.º empleado','Empleado',first,second,'ID empleado'],
        ['120','Persona Demo',8,9,'source-120']];
    const details = [meta, ['ID empleado','N.º empleado','Fecha','Horas normales','Extras autorizadas'],
        ['source-120','120',first,8,0], ['source-120','120',second,8,1]];
    return {getWorksheet(name) {
        const data = name === 'Datos SA' ? details : grid;
        return {rowCount:data.length,columnCount:5,getCell:(r,c)=>({value:data[r-1]?.[c-1]??null})};
    }};
}

test('guardar selección de ficha manual conserva el vínculo estable durante todo el Excel de prueba', async () => {
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=[{id:'local-120',number:'120',name:'Persona SA',positions:['operador'],projectId:'obra'}];
    const catalog=[{id:'operador',name:'Operador',projectId:'obra'}];
    const {host,modal,applyPlan,cleanup}=setupExcelModal({},{
        entityScope:scope,allowsRevisionesCrossProject:()=>true,
        guardRevisionesExcel:async()=>({employees:roster,positions:catalog})
    },repeatedEmployeeWorkbook('origen'));
    try{
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        expect(modal.draft.rows[0].match.status).toBe('unmatched');
        const select=host.querySelector('[data-mini-employee]');
        select.value='local-120';select.dispatchEvent(new Event('change'));
        expect(modal.draft.rows[0].approved).toBe(false);
        expect(modal.connectedReview.identityOverrides.size).toBe(0);
        const confirm=host.querySelector('[data-mini-action="confirm-unit"]');
        expect(confirm.disabled).toBe(false);
        confirm.click();
        expect(modal.connectedReview.identityOverrides.get('source-120')).toBe('local-120');
        modal.deferRevisionesDay();
        expect(modal.connectedReviewDate()).toBe(second);
        expect(modal.draft.rows[0].match.employeeId).toBe('local-120');
        expect(modal.draft.rows[0].allocation.normalHours).toBe(9);
        expect(modal.connectedReview.consolidation.items.every(row=>row.saEmployeeId==='source-120')).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
    }finally{cleanup();}
});

test('el vínculo recordado de una obra se reutiliza al reabrir Excel, pero no con otra cuenta, otra obra o ficha inactiva', async () => {
    const rows=new Map();
    const db={get:async(store,id)=>rows.get(id),atomicUpdate:async entries=>entries.forEach(({data})=>rows.set(data.auditId||data.aliasId,data))};
    const aliasStore=new MiniAttendanceAliasStore({db});
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[{id:'local-120',number:'120',name:'Persona SA',positions:['operador'],projectId:'obra'}];
    const catalog=[{id:'operador',name:'Operador',projectId:'obra'}];
    const config={entityScope:scope,aliasStore,aliasScope:{ownerUid:'owner-a',siteId:'sa-current-site',sourceId:'mini-whatsapp'},
        guardRevisionesExcel:async()=>({employees:roster,positions:catalog})};
    const {host,modal,applyPlan,cleanup}=setupExcelModal({},config,repeatedEmployeeWorkbook());
    try{
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        const select=host.querySelector('[data-mini-employee]');
        select.value='local-120';select.dispatchEvent(new Event('change'));
        expect(host.querySelector('[data-mini-remember-match]').closest('label').hidden).toBe(false);
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        await modal.revisionesAliasSave;
        expect([...rows.values()].filter(row=>row.targetEmployeeId==='local-120' && !row.auditId)).toHaveLength(1);
        expect(applyPlan).not.toHaveBeenCalled();
        // Reopen from the normal entry point, with a different alias store instance.
        modal.closeRevisionesExcel();
        modal.aliasStore=new MiniAttendanceAliasStore({db});
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.identityOverrides.get('source-120')).toBe('local-120');
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.draft.rows[0].match.employeeId).toBe('local-120');
        expect(modal.draft.rows[0].match.status).toBe('remembered_match');

        modal.closeRevisionesExcel();
        modal.aliasScope={...config.aliasScope,ownerUid:'owner-b'};
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.identityOverrides.size).toBe(0);
        modal.closeRevisionesExcel();
        modal.aliasScope=config.aliasScope;
        const different=readRevisionesAttendanceWorkbook(repeatedEmployeeWorkbook('origen'),'obra',{allowCrossProject:true});
        expect((await modal.loadRevisionesIdentityOverrides(different)).size).toBe(0);

        roster[0].active=false;
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.identityOverrides.size).toBe(0);
    }finally{cleanup();}
});

test('dos fichas distintas del Excel no reutilizan automáticamente la misma ficha SA', async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const consolidation=readRevisionesAttendanceWorkbook(repeatedEmployeeWorkbook(),'obra');
    consolidation.items.push({...consolidation.items[0],id:'otro-id',saEmployeeId:'local-120',displayNumber:'121'});
    const modal=new MiniAttendanceImportModal({
        saProjectId:'obra',entityScope:scope,
        employees:[{id:'local-120',number:'120',name:'Persona SA',projectId:'obra',positions:['operador']}],
        aliasScope:{ownerUid:'owner-a'},
        aliasStore:{lookup:async()=>({status:'remembered',employee:{id:'local-120'}})}
    });
    expect((await modal.loadRevisionesIdentityOverrides(consolidation)).size).toBe(0);
});

test('aplica dos días consecutivos con la ficha vinculada una vez y mantiene independientes las horas',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[{id:'local-120',number:'120',name:'Persona SA',positions:['operador'],projectId:'obra'}];
    const catalog=[{id:'operador',name:'Operador',projectId:'obra'}];
    const {host,modal,applyPlan,cleanup}=setupExcelModal({},{
        entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions:catalog})
    },repeatedEmployeeWorkbook());
    try{
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        const select=host.querySelector('[data-mini-employee]');
        select.value='local-120';select.dispatchEvent(new Event('change'));
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        if(modal.reviewStep==='individual') host.querySelector('[data-mini-action="show-summary"]')?.click();
        if(modal.reviewStep==='automatic') host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        expect(modal.conflictPlan.hasBlockingIssues).toBe(false);
        await modal.applyAndAdvanceRevisiones();
        expect(modal.connectedReviewDate()).toBe(second);
        expect(modal.draft.rows[0].match.employeeId).toBe('local-120');
        expect(modal.draft.rows[0].allocation.normalHours).toBe(9);
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        if(modal.reviewStep==='individual') host.querySelector('[data-mini-action="show-summary"]')?.click();
        expect(modal.conflictPlan.hasBlockingIssues).toBe(false);
        await modal.applyAndAdvanceRevisiones();
        expect(applyPlan.mock.calls.map(([plan])=>plan.writes.map(w=>[w.key,w.record.hoursWorked])))
            .toEqual([[['local-120-'+first,8]],[['local-120-'+second,9]]]);
    }finally{cleanup();}
});

test('Excel ofrece los más parecidos de la obra en primer lugar y nunca aprueba una sugerencia por sí sola', async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=[
        {id:'unrelated',number:'001',name:'Otra Persona',positions:['operador'],projectId:'obra'},
        {id:'number',number:'120',name:'Distinto',positions:['operador'],projectId:'obra'},
        {id:'name',number:'121',name:'Persona Démo',positions:['operador'],projectId:'obra'}
    ];
    const {host,modal,applyPlan,cleanup}=setupExcelModal({},{
        entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions:[{id:'operador',name:'Operador',projectId:'obra'}]})
    },repeatedEmployeeWorkbook());
    try{
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        host.querySelector('[data-mini-review-unit] [data-mini-employee-trigger]').click();
        const suggested=[...host.querySelectorAll('[data-mini-recommended-section] [data-mini-employee-option]')];
        expect(suggested.map(el=>el.dataset.miniEmployeeOption)).toEqual(['number','name']);
        expect(suggested[0].textContent).toMatch(/Número exacto.*Nombre diferente/);
        expect(suggested[1].textContent).toMatch(/Nombre exacto/);
        expect(host.querySelector('[data-mini-employee]').value).toBe('');
        suggested[1].click();
        expect(modal.draft.rows[0].match.employeeId).toBe('name');
        expect(modal.draft.rows[0].approved).toBe(false);
        expect(modal.connectedReview.identityOverrides.size).toBe(0);
        expect(applyPlan).not.toHaveBeenCalled();
    }finally{cleanup();}
});

test('reabre una asistencia conservada de SA y guarda el ajuste manual superior sin volver a usar las horas de la fuente', async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=employees.map(e=>({...e,projectId:'obra'}));
    const attendance={['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})
    },fixture({firstHours:[8,1]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-excel-date="'+second+'"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="open-detailed-table"]').click();
        const keep=host.querySelector('[data-mini-attention-source="keep_existing"]');
        keep.checked=true;keep.dispatchEvent(new Event('change',{bubbles:true}));
        expect(modal.conflictPlan.rows[0].decision.action).toBe('keep_existing');
        host.querySelector('[data-mini-action="edit-resolved-attention"]').click();
        expect(host.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(false);
        expect(host.querySelector('[data-mini-position-normal]').value).toBe('8');
        const extra=host.querySelector('[data-mini-position-overtime]');
        extra.value='2';extra.dispatchEvent(new Event('input',{bubbles:true}));
        expect(host.querySelector('[data-mini-manual-hours-notice]').textContent).toMatch(/10 h.*supera las horas seleccionadas en 2 h/);
        expect(host.querySelector('[data-mini-action="confirm-unit"]').textContent).toBe('Guardar ajuste manual');
        extra.value='17';extra.dispatchEvent(new Event('input',{bubbles:true}));
        expect(host.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(true);
        extra.value='2';extra.dispatchEvent(new Event('input',{bubbles:true}));
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(modal.conflictPlan.rows[0].decision).toMatchObject({action:'use_imported',manualBase:'keep_existing',acknowledged:true});
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.querySelector('[data-mini-final-summary]').textContent).toMatch(/Ajuste manual · Base SA/);
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0]).toMatchObject({
            key:'a-'+first, record:{hoursWorked:8,overtimeHours:2,miniImportAudit:{manualAdjustment:true,manualBase:'sa',applied:{totalHours:10}}}
        });
        expect(attendance['a-'+first].hoursWorked).toBe(8);
    } finally {cleanup();}
});

test('resumen del Excel abre edición rápida de una coincidencia, cancela sin cambios y aplica solo la ficha editada',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito Demo',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const attendance={
        ['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'},
        ['b-'+first]:{employeeId:'b',date:first,projectId:'obra',present:true,hoursWorked:14,overtimeHours:0,selectedPosition:'operador'}
    };
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})
    },fixture({firstHours:[8,0],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.reviewStep).toBe('summary');
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toMatch(/sin cambios/);
        const originalPlan=modal.conflictPlan;
        const firstEdit=()=>host.querySelector('[data-mini-summary-key="0"]');
        firstEdit().click();
        expect(modal.reviewStep).toBe('summary');
        expect(host.querySelectorAll('[data-mini-summary-quick-edit="true"]')).toHaveLength(1);
        expect(host.querySelector('[data-mini-position-normal]').value).toBe('8');
        expect(host.querySelector('[data-mini-action="apply"]').disabled).toBe(true);
        expect(await modal.applyCurrentPlan()).toBeNull();
        const editHours=extra=>{
            const input=host.querySelector('[data-mini-position-overtime]');
            input.value=String(extra);input.dispatchEvent(new Event('input',{bubbles:true}));
        };
        editHours(2);
        host.querySelector('[data-mini-action="cancel-summary-hours"]').click();
        expect(modal.conflictPlan).toBe(originalPlan);
        expect(host.querySelector('[data-mini-summary-quick-edit]')).toBeNull();
        firstEdit().click();
        editHours(2);
        expect(host.querySelector('[data-mini-manual-hours-notice]').textContent).toMatch(/supera las horas seleccionadas en 2 h/);
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(modal.reviewStep).toBe('summary');
        expect(host.querySelector('[data-mini-summary-quick-edit]')).toBeNull();
        expect(host.querySelector('[data-mini-final-totals]').textContent).toContain('SA aplicará 24 h');
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Aplicar y finalizar');
        expect(applyPlan).not.toHaveBeenCalled();
        expect(modal.conflictPlan.rows.find(r=>r.employeeId==='b').decision.action).toBe('keep_existing');
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes).toEqual([expect.objectContaining({key:'a-'+first,
            record:expect.objectContaining({hoursWorked:8,overtimeHours:2})})]);
        expect(applyPlan.mock.calls[0][0].keptKeys).toEqual(['b-'+first]);
    } finally {cleanup();}
});

test('vuelve del resumen a conciliación y edita una coincidencia por el lápiz sin alterar las demás',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito Demo',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const attendance={
        ['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'},
        ['b-'+first]:{employeeId:'b',date:first,projectId:'obra',present:true,hoursWorked:14,overtimeHours:0,selectedPosition:'operador'}
    };
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})
    },fixture({firstHours:[8,0],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="back-review"]').click();
        host.querySelector('[data-mini-action="open-detailed-table"]').click();
        const edit=host.querySelector('[data-mini-attention-row="0"] [data-mini-action="edit-resolved-attention"]');
        expect(edit).not.toBeNull();
        expect(edit.querySelector('svg')).not.toBeNull();
        edit.click();
        const unit=host.querySelector('[data-mini-review-unit]');
        for (const value of ['use_imported','keep_existing']) {
            const radio=unit.querySelector('[data-mini-attendance-source][value="'+value+'"]');
            radio.checked=true;radio.dispatchEvent(new Event('change',{bubbles:true}));
        }
        unit.querySelector('[data-mini-hour-stepper="overtime"] [data-mini-hour-adjust="0.25"]').click();
        expect(unit.querySelector('[data-mini-position-overtime]').value).toBe('0.25');
        unit.querySelector('[data-mini-action="confirm-unit"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(modal.reviewStep).toBe('summary');
        expect(modal.conflictPlan.rows.find(r=>r.employeeId==='a').decision.manualBase).toBe('keep_existing');
        expect(modal.conflictPlan.rows.find(r=>r.employeeId==='b').decision.action).toBe('keep_existing');
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes).toEqual([expect.objectContaining({key:'a-'+first,
            record:expect.objectContaining({hoursWorked:8,overtimeHours:0.25})})]);
    } finally {cleanup();}
});

test('excepción de obra explícita: cancelar no modifica; confirmar deja nota, conserva la previa y aplica solo al aceptar resumen', async () => {
    const scope = {enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster = [...employees, {id:'b',number:'040',name:'Benito',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const key = `a-${first}`;
    const foreign = {employeeId:'a',date:first,present:true,projectId:'otra',hoursWorked:9,overtimeHours:0,selectedPosition:'cargo-viejo',notes:'Nota anterior',updatedAt:1};
    const attendance = { [key]:foreign };
    const guard = jest.fn(async ({plan,forceCandidate}) => {
        if(forceCandidate) assertRevisionesForcePayrollOpen(forceCandidate,[],scope);
        assertRevisionesWriteScope(plan,{employees:roster,attendance,scope});
        return {employees:roster,positions};
    });
    const beforeConfirm=window.showConfirm;
    let popup;
    window.showConfirm=jest.fn(options=>{popup=options;});
    const {host, modal, applyPlan, cleanup} = setupExcelModal(attendance,{
        entityScope:scope,guardRevisionesExcel:guard,actorUid:'test-user'
    },fixture({firstHours:[8,3],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const force=()=>host.querySelector('[data-mini-action="force-revisiones-row"]');
        force().click();
        expect(popup.message).toMatch(/dejará de pertenecer a la otra obra/);
        expect(modal.conflictPlan.rows[0].foreignExisting).toBeTruthy();
        expect(applyPlan).not.toHaveBeenCalled();
        force().click();
        await popup.onConfirm();
        expect(modal.reviewStep).toBe('individual');
        expect(modal.conflictPlan.rows[0].forcedWorksite.fromProjectId).toBe('otra');
        expect(host.querySelector('[data-mini-position-normal]').value).toBe('11');
        expect(host.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(false);
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(host.textContent).toContain('Excepción confirmada');
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.textContent).toContain('Forzada · Cambio de obra y nota');
        const forcedTransition=host.querySelector('[data-mini-summary-row="0"] [data-mini-summary-transition]');
        expect(forcedTransition.getAttribute('aria-label')).toMatch(/Otra obra: 9 h.*SA después: 11 h/);
        expect(attendance[key]).toBe(foreign);
        await modal.applyCurrentPlan();
        const write=applyPlan.mock.calls[0][0].writes.find(w=>w.key===key);
        expect(write.record).toMatchObject({employeeId:'a',projectId:'obra',hoursWorked:11,overtimeHours:0,selectedPosition:'operador',
            miniImportAudit:{worksiteOverride:{fromProjectId:'otra',toProjectId:'obra',actorUid:'test-user',previous:{hoursWorked:9}}}});
        expect(write.record.notes).toMatch(/Nota anterior\n\[Importación forzada Revisiones\].*obra anterior otra → obra/);
        expect(applyPlan.mock.calls[0][0].writes.find(w=>w.key===`b-${first}`).revisionesForce).toBeUndefined();
        expect(attendance[key]).toBe(foreign);
    } finally {window.showConfirm=beforeConfirm;cleanup();}
});

test('excepción de obra no autoriza cambios posteriores, fichas de otra obra ni nómina cerrada de origen o destino', () => {
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=employees.map(e=>({...e,projectId:'obra'}));
    const key=`a-${first}`,record={employeeId:'a',date:first,projectId:'otra',hoursWorked:9,present:true};
    const approval=createRevisionesForceApproval({key,record,employee:roster[0],scope,date:first,actorUid:'user',sourceIndex:0});
    const closure={status:'closed',periodStart:first,periodEnd:second};
    for(const projectId of ['obra','otra']) expect(()=>assertRevisionesForcePayrollOpen(approval,[{...closure,projectId}],scope)).toThrow(/nómina cerrada/);
    expect(()=>assertRevisionesForcePayrollOpen(approval,[{...closure,projectId:'tercera'}],scope)).not.toThrow();
    expect(()=>createRevisionesForceApproval({key,record,employee:{...roster[0],projectId:'otra'},scope,date:first,actorUid:'user',sourceIndex:0})).toThrow(/no verificable/);
    expect(()=>createRevisionesForceApproval({key,record:{...record,employeeId:'otro'},employee:roster[0],scope,date:first,actorUid:'user',sourceIndex:0})).toThrow(/no verificable/);
    let draft=createMiniAttendanceDraftFromConsolidatedDay({date:first,items:readRevisionesAttendanceWorkbook(fixture(),'obra').items,employees:roster,attendance:{[key]:record},preserveHourSplit:true});
    draft=reviewMiniAttendanceDraftRow(draft,0,{approved:true,employeeId:'a'});
    const options={positions,canKeepIdenticalRevisiones:r=>r.projectId==='obra',revisionesScope:scope,revisionesForceApprovals:new Map([[key,approval]])};
    let plan=createMiniAttendanceConflictPlan(draft,{[key]:record},options);
    expect(plan.hasBlockingIssues).toBe(true);
    plan=reviewMiniAttendanceConflict(plan,0,{action:'use_imported',acknowledged:true,targetPositionId:'operador'});
    const apply=buildMiniAttendanceApplyPlan(plan,{expectedDraftRevision:draft.revision,source:'revisiones-excel'});
    expect(()=>assertRevisionesWriteScope(apply,{employees:roster,attendance:{[key]:record},scope})).not.toThrow();
    expect(()=>assertRevisionesWriteScope(apply,{employees:roster,attendance:{[key]:{...record,hoursWorked:10}},scope})).toThrow(/autorización de obra/);
    expect(()=>assertRevisionesWriteScope({...apply,writes:[{...apply.writes[0],revisionesForce:undefined}]},{employees:roster,attendance:{[key]:record},scope})).toThrow(/otra obra/);
    expect(createMiniAttendanceConflictPlan(draft,{[key]:{...record,hoursWorked:10}},options).rows[0].foreignExisting).toBeTruthy();
});

test('el popup no levanta cierre de origen, la excepción puede revocarse y un cierre tardío impide guardar',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const key='a-'+first,record={employeeId:'a',date:first,projectId:'otra',present:true,hoursWorked:9,selectedPosition:'operador'};
    const attendance={[key]:record};
    let closures=[{status:'closed',projectId:'otra',periodStart:first,periodEnd:second}];
    const guard=async ({plan,forceCandidate})=>{
        if(forceCandidate) assertRevisionesForcePayrollOpen(forceCandidate,closures,scope);
        for(const write of plan?.writes || []) if(write.revisionesForce) assertRevisionesForcePayrollOpen(write.revisionesForce,closures,scope);
        assertRevisionesWriteScope(plan,{employees:roster,attendance,scope});
        return {employees:roster,positions};
    };
    const before=window.showConfirm;let popup;window.showConfirm=options=>{popup=options;};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,guardRevisionesExcel:guard},fixture({firstHours:[8,0],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const force=async()=>{host.querySelector('[data-mini-action="force-revisiones-row"]').click();await popup.onConfirm();};
        await force();
        expect(modal.conflictPlan.rows[0].foreignExisting).toBeTruthy();
        expect(host.textContent).toMatch(/nómina cerrada/);
        closures=[];
        await force();
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        host.querySelector('[data-mini-action="revoke-revisiones-force"]').click();
        expect(modal.conflictPlan.rows[0].foreignExisting).toBeTruthy();
        await force();
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        closures=[{status:'closed',projectId:'otra',periodStart:first,periodEnd:second}];
        expect(await modal.applyCurrentPlan()).toBeNull();
        expect(host.textContent).toMatch(/nómina cerrada/);
        expect(applyPlan).not.toHaveBeenCalled();
        expect(attendance[key]).toBe(record);
    }finally{window.showConfirm=before;cleanup();}
});

test('la escritura confirmada conserva proyecto y nota en el registro, y reimportar no vuelve a reasignar',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=employees.map(e=>({...e,projectId:'obra'}));
    const key='a-'+first,old={employeeId:'a',date:first,projectId:'otra',hoursWorked:9,present:true,notes:'Nota anterior',updatedAt:1};
    const attendance={[key]:old};
    const items=readRevisionesAttendanceWorkbook(fixture({firstHours:[8,0]}),'obra').items;
    const approval=createRevisionesForceApproval({key,record:old,employee:roster[0],scope,date:first,actorUid:'user',sourceIndex:0});
    let draft=createMiniAttendanceDraftFromConsolidatedDay({date:first,items,employees:roster,attendance,preserveHourSplit:true});
    draft=reviewMiniAttendanceDraftRow(draft,0,{approved:true,employeeId:'a'});
    const options={positions,canKeepIdenticalRevisiones:r=>r.projectId==='obra',revisionesScope:scope,revisionesForceApprovals:new Map([[key,approval]])};
    let plan=createMiniAttendanceConflictPlan(draft,attendance,options);
    plan=reviewMiniAttendanceConflict(plan,0,{action:'use_imported',acknowledged:true,targetPositionId:'operador'});
    const apply=buildMiniAttendanceApplyPlan(plan,{expectedDraftRevision:draft.revision,source:'revisiones-excel'});
    assertRevisionesWriteScope(apply,{employees:roster,attendance,scope});
    const fakeState={attendance,employees:roster,positions};
    const save=jest.fn(async()=>({localOk:true}));
    await applyMiniAttendancePlan(apply,{confirmLocalSave:true,now:2,deps:{state:fakeState,
        batchSetState:fn=>fn(fakeState),invalidateEmployeeStats:()=>{},buildAttendanceIndex:()=>{},saveApplicationData:save}});
    expect(save).toHaveBeenCalledWith(expect.objectContaining({requireLocalSuccess:true}));
    const stored=Attendance.fromJSON(JSON.parse(JSON.stringify(attendance[key]))).toJSON();
    expect(stored.projectId).toBe('obra');
    expect(stored.notes).toMatch(/Nota anterior\n\[Importación forzada Revisiones\]/);
    expect(stored.miniImportAudit.worksiteOverride.fromProjectId).toBe('otra');
    const next=createMiniAttendanceDraftFromConsolidatedDay({date:first,items,employees:roster,attendance:{[key]:stored},preserveHourSplit:true});
    const nextPlan=createMiniAttendanceConflictPlan(next,{[key]:stored},{positions,canKeepIdenticalRevisiones:r=>r.projectId==='obra'});
    expect(nextPlan.rows[0].keptIdentical).toBe(true);
    expect(buildMiniAttendanceApplyPlan(nextPlan,{expectedDraftRevision:next.revision,source:'revisiones-excel'}).writes).toEqual([]);
});

test('Excel de otra obra recuerda la ficha entre archivos, cambia el vínculo sin tocar WhatsApp y mantiene aislamiento por par de obras', async ()=>{
    const rows=new Map();
    const db={get:async(store,id)=>rows.get(id),atomicUpdate:async entries=>entries.forEach(({data})=>rows.set(data.auditId||data.aliasId,data)),
        query:async(store,index,value)=>[...rows.values()].filter(r=>!r.auditId&&r[index]===value)};
    const aliasStore=new MiniAttendanceAliasStore({db});
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=[{id:'local-120',number:'120',name:'Persona SA',positions:['operador'],projectId:'obra'},
        {id:'local-121',number:'121',name:'Otra Persona SA',positions:['operador'],projectId:'obra'}];
    const catalog=[{id:'operador',name:'Operador',projectId:'obra'}];
    const textScope={ownerUid:'owner-a',siteId:'sa-current-site',sourceId:'mini-whatsapp'};
    await aliasStore.record({scope:textScope,rawNumber:'120',rawName:'Persona Demo',targetEmployeeId:'local-121'});
    let release;const blocked=new Promise(resolve=>{release=resolve;});
    let delay=true;
    const config={entityScope:scope,allowsRevisionesCrossProject:()=>true,aliasStore,aliasScope:textScope,
        guardRevisionesExcel:async ({dates})=>{if(delay&&dates?.length===0)await blocked;return {employees:roster,positions:catalog};}};
    const workbook=repeatedEmployeeWorkbook('origen');
    const {host,modal,applyPlan,cleanup}=setupExcelModal({},config,workbook);
    let next;
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.identityOverrides.size).toBe(0); // Excel does not use WhatsApp
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        const pick=(host,id)=>{
            const select=host.querySelector('[data-mini-employee]');select.value=id;select.dispatchEvent(new Event('change'));
            expect(host.querySelector('[data-mini-remember-match]').closest('label').hidden).toBe(false);
            host.querySelector('[data-mini-action="confirm-unit"]').click();
        };
        pick(host,'local-120');
        expect(modal.connectedReview.identityOverrides.get('source-120')).toBe('local-120');
        // Reopen a distinct modal immediately while the first guarded write is pending.
        next=setupExcelModal({},config,workbook);
        const opening=next.modal.openRevisionesExcel(excelFile);
        delay=false;release();await opening;
        expect(next.modal.connectedReview.identityOverrides.get('source-120')).toBe('local-120');
        next.host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(next.modal.draft.rows[0].match.employeeId).toBe('local-120');
        expect(next.modal.draft.rows[0].match.status).toBe('remembered_match');
        next.host.querySelector('[data-mini-action="open-detailed-table"]')?.click();
        next.host.querySelector('[data-mini-action="edit-ready-hours"]').click();
        pick(next.host,'local-121');
        await next.modal.revisionesAliasSave;
        expect((await aliasStore.lookup({scope:textScope,rawNumber:'120',rawName:'Persona Demo',employees:roster})).alias.revision).toBe(1);
        const normalized=readRevisionesAttendanceWorkbook(workbook,'obra',{allowCrossProject:true});
        normalized.items.forEach(item=>{item.displayName='Nombre corregido';item.displayNumber='122';});
        expect((await next.modal.loadRevisionesIdentityOverrides(normalized)).get('source-120')).toBe('local-121');
        expect((await next.modal.loadRevisionesIdentityOverrides({...normalized,sourceProjectId:'otro-origen'})).size).toBe(0);
        next.modal.aliasScope={...textScope,ownerUid:'otra-cuenta'};
        expect((await next.modal.loadRevisionesIdentityOverrides(normalized)).size).toBe(0);
        next.modal.aliasScope=textScope;
        next.modal.saProjectId='otro-destino';next.modal.entityScope={...scope,projectId:'otro-destino'};
        expect((await next.modal.loadRevisionesIdentityOverrides({...normalized,saProjectId:'otro-destino'})).size).toBe(0);
        expect(applyPlan).not.toHaveBeenCalled();
        expect(next.applyPlan).not.toHaveBeenCalled();
    } finally {if(next)next.cleanup();cleanup();}
});

test('último pendiente del día abre automáticamente el resumen con confirmación breve, sin aplicar',async()=>{
    const roster=[...employees,{id:'b',number:'040',name:'Benito Demo',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const attendance=Object.fromEntries(roster.map(e=>[e.id+'-'+first,{employeeId:e.id,date:first,projectId:'obra',present:true,hoursWorked:6,overtimeHours:0,selectedPosition:'operador'}]));
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,
        guardRevisionesExcel:async()=>({employees:roster,positions})},fixture({firstHours:[8,0],secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(modal.reviewStep).toBe('individual');
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(modal.reviewStep).toBe('individual');
        expect(host.querySelector('[data-mini-day-review-completion]')).toBeNull();
        jest.useFakeTimers();
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(modal.reviewStep).toBe('summary');
        expect(host.querySelector('[data-mini-review-unit]')).toBeNull();
        expect(host.querySelector('[data-mini-final-summary]')).not.toBeNull();
        const popup=host.querySelector('[data-mini-day-review-completion]');
        expect(popup.textContent).toMatch(/¡Revisión completa!.*2 jornadas confirmadas.*Todavía no se han aplicado cambios/);
        expect(popup.getAttribute('role')).toBe('status');
        expect(applyPlan).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1400);
        expect(host.querySelector('[data-mini-day-review-completion]')).toBeNull();
        expect(host.querySelector('[data-mini-action="apply"]').disabled).toBe(false);
        expect(modal.reviewStep).toBe('summary');
        expect(applyPlan).not.toHaveBeenCalled();
    }finally{modal.clearDayReviewCompletion();jest.useRealTimers();cleanup();}
});

test('si queda una jornada excluida al resolver pendientes, el resumen no anuncia todas confirmadas',async()=>{
    const roster=employees.map(e=>({...e,projectId:'obra'}));
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const attendance={['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:6,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,
        guardRevisionesExcel:async()=>({employees:roster,positions})},fixture({firstHours:[8,0]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-excel-date="'+second+'"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        host.querySelector('[data-mini-action="excel-defer-row"]').click();
        expect(modal.reviewStep).toBe('summary');
        expect(host.querySelector('[data-mini-day-review-completion]').textContent).toMatch(/Revisión del día lista.*0 jornadas confirmadas.*1 jornada quedó fuera/);
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="back-review"]').click();
        expect(host.querySelector('[data-mini-day-review-completion]')).toBeNull();
    }finally{modal.clearDayReviewCompletion();cleanup();}
});

test.each([true,false])('mismo total en modo %s se ajusta automáticamente incluso con otros conflictos y acciones colectivas',async merge=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito Demo',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const attendance={
        ['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:merge?8:9,overtimeHours:merge?1:0,selectedPosition:'operador'},
        ['b-'+first]:{employeeId:'b',date:first,projectId:'obra',present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'},
        ['b-'+second]:{employeeId:'b',date:second,projectId:'obra',present:true,hoursWorked:4,overtimeHours:0,selectedPosition:'operador'}
    };
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,
        guardRevisionesExcel:async()=>({employees:roster,positions})},fixture({firstHours:[8,1],secondOnFirst:true}));
    try {
        if(!merge){const option=host.querySelector('[data-mini-revisiones-merge-overtime]');option.checked=false;option.dispatchEvent(new Event('change'));}
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.conflictPlan.rows[0].autoNormalizedEqualTotal).toBe(true);
        expect(modal.conflictPlan.rows[0].positionAllocations[0]).toMatchObject({normalHours:merge?9:8,overtimeHours:merge?0:1});
        host.querySelector('[data-mini-action="open-detailed-table"]').click();
        const auto=host.querySelector('[data-mini-attention-row="0"]');
        expect(auto.querySelector('[data-mini-auto-normalized]')).not.toBeNull();
        expect(auto.querySelector('[data-mini-attention-source]')).toBeNull();
        // Bulk SA is only for the other unresolved record; it must not undo the
        // selected global mode for the equal-total employee.
        host.querySelector('[data-mini-action="use-sa-all"]').click();
        expect(modal.conflictPlan.rows[0].autoNormalizedEqualTotal).toBe(true);
        expect(modal.conflictPlan.rows[1].decision.action).toBe('keep_existing');
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(modal.reviewStep).toBe('summary');
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes).toEqual([expect.objectContaining({key:'a-'+first,
            record:expect.objectContaining({hoursWorked:merge?9:8,overtimeHours:merge?0:1,
                miniImportAudit:expect.objectContaining({normalization:merge?'equal-total-to-normal':'equal-total-to-split'})})})]);
        expect(applyPlan.mock.calls[0][0].keptKeys).toEqual(['b-'+first]);
    }finally{cleanup();}
});

test('modo separado distribuye extras autorizadas preservando la jornada individual de cada cargo',async()=>{
    const roster=[{...employees[0],positions:['operador','ayudante'],projectId:'obra'}];
    const catalog=[...positions,{id:'ayudante',name:'Ayudante'}];
    const attendance={['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:9,overtimeHours:0,
        selectedPosition:'operador',multiPosition:true,positionHours:[{positionId:'operador',hours:5,overtimeHours:0},{positionId:'ayudante',hours:4,overtimeHours:0}]}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:{enabled:true,projectId:'obra',defaultProjectId:'obra'},
        guardRevisionesExcel:async()=>({employees:roster,positions:catalog})},fixture({firstHours:[8,1]}));
    try {
        const option=host.querySelector('[data-mini-revisiones-merge-overtime]');option.checked=false;option.dispatchEvent(new Event('change'));
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-excel-date="'+second+'"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.reviewStep).toBe('summary');
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record).toMatchObject({hoursWorked:8,overtimeHours:1,positionHours:[
            {positionId:'operador',hours:4,overtimeHours:1},{positionId:'ayudante',hours:4,overtimeHours:0}]});
    } finally {cleanup();}
});

test('fecha y progreso del día son visibles; SA actual no se confunde con las horas que se aplicarán',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito Demo',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const attendance={['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,cleanup}=setupExcelModal(attendance,{entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})},fixture({firstHours:[9,0]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        expect(host.querySelector('[data-mini-topbar-date]').textContent).toBe('19/12/2026');
        expect(host.querySelector('[data-mini-topbar-day]').textContent).toBe('Día 1/2 · 1 día restante');
        const choice=host.querySelector('[data-mini-attendance-source][value="use_imported"]');choice.click();
        expect(host.querySelector('[data-mini-hours-comparison]').textContent).toMatch(/Revisiones: 9 h · SA actual: 8 h · Diferencia: -1 h · SA aplicará: 9 h/);
    }finally{cleanup();}
});

test('al asociar una ficha con igual total se prepara el modo configurado sin aprobar la identidad antes de guardar',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'otra'};
    const roster=[{id:'local-120',number:'120',name:'Persona SA',positions:['operador'],projectId:'obra'}];
    const attendance={['local-120-'+first]:{employeeId:'local-120',date:first,projectId:'obra',present:true,hoursWorked:7,overtimeHours:1,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,allowsRevisionesCrossProject:()=>true,
        guardRevisionesExcel:async()=>({employees:roster,positions})},repeatedEmployeeWorkbook('origen'));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]')?.click();
        const select=host.querySelector('[data-mini-employee]');
        select.value='local-120';select.dispatchEvent(new Event('change'));
        expect(modal.draft.rows[0].approved).toBe(false);
        expect(host.querySelector('[data-mini-attendance-source][value="use_imported"]').checked).toBe(true);
        expect(host.querySelector('[data-mini-position-normal]').value).toBe('8');
        expect(host.querySelector('[data-mini-position-overtime]').value).toBe('0');
        expect(applyPlan).not.toHaveBeenCalled();
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(modal.connectedReview.identityOverrides.get('source-120')).toBe('local-120');
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record).toMatchObject({hoursWorked:8,overtimeHours:0});
    }finally{cleanup();}
});

test.each([true,false])('el resumen presenta el desglose que realmente se guardará en modo combinado=%s',async merge=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=employees.map(e=>({...e,projectId:'obra'}));
    const attendance={['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:merge?8:11,overtimeHours:merge?3:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})},fixture({firstHours:[8,3]}));
    try{
        if(!merge){const input=host.querySelector('[data-mini-revisiones-merge-overtime]');input.checked=false;input.dispatchEvent(new Event('change'));}
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-excel-date="'+second+'"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const row=host.querySelector('[data-mini-summary-row="0"]');
        expect(row.children[3].textContent).toBe(merge?'11 h':'8+3 h');
        expect(row.children[4].textContent).toBe(merge?'8+3 h→11 h':'11 h→8+3 h');
        expect(row.children[5].textContent).toBe('0 h');
        if(!merge)expect(row.children[4].querySelector('[data-mini-summary-after] [data-mini-summary-hours]').getAttribute('aria-label')).toMatch(/8 h normales \+ 3 h extra/);
        expect(host.querySelector('[data-mini-final-totals]').textContent).toContain(merge?'SA aplicará 11 h':'SA aplicará 11 h (8+3 h)');
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record).toMatchObject({hoursWorked:merge?11:8,overtimeHours:merge?0:3});
    }finally{cleanup();}
});

test('el resumen se actualiza al cambiar manualmente el reparto sin alterar el total ni guardar por adelantado',async()=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=employees.map(e=>({...e,projectId:'obra'}));
    const attendance={['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:11,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})},fixture({firstHours:[8,3]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-excel-date="'+second+'"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="edit-summary-hours"]').click();
        const editor=host.querySelector('[data-mini-summary-quick-edit]');
        for(const [field,value] of [['[data-mini-position-normal]',8],['[data-mini-position-overtime]',3]]){
            const input=editor.querySelector(field);input.value=String(value);input.dispatchEvent(new Event('input',{bubbles:true}));
        }
        editor.querySelector('[data-mini-action="confirm-unit"]').click();
        const row=host.querySelector('[data-mini-summary-row="0"]');
        expect(row.children[3].textContent).toBe('11 h');
        expect(row.children[4].textContent).toBe('11 h→8+3 h');
        expect(row.children[5].textContent).toBe('0 h');
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record).toMatchObject({hoursWorked:8,overtimeHours:3});
    }finally{cleanup();}
});

test.each(['use_imported','keep_existing'])('resumen muestra antes→después solo para jornadas que cambian (%s)',async action=>{
    const scope={enabled:true,projectId:'obra',defaultProjectId:'obra'};
    const roster=[...employees,{id:'b',number:'040',name:'Benito Demo',positions:['operador']},
        {id:'c',number:'041',name:'Carmen Demo',positions:['operador']}].map(e=>({...e,projectId:'obra'}));
    const attendance={
        ['a-'+first]:{employeeId:'a',date:first,projectId:'obra',present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'},
        ['b-'+first]:{employeeId:'b',date:first,projectId:'obra',present:true,hoursWorked:14,overtimeHours:0,selectedPosition:'operador'}
    };
    const base=fixture({firstHours:[10,0],secondOnFirst:true});
    const workbook={getWorksheet(name){
        const sheet=base.getWorksheet(name);
        const extra=name==='Importar en SA'?['041','Carmen Demo',6,null,'c']:['c','041',first,6,0];
        return {...sheet,rowCount:sheet.rowCount+1,getCell:(r,c)=>r===sheet.rowCount+1?{value:extra[c-1]??null}:sheet.getCell(r,c)};
    }};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{entityScope:scope,guardRevisionesExcel:async()=>({employees:roster,positions})},workbook);
    try{
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        host.querySelector('[data-mini-attendance-source][value="'+action+'"]').click();
        host.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(modal.reviewStep).toBe('summary');
        const a=host.querySelector('[data-mini-summary-row="0"]').children[4];
        const b=host.querySelector('[data-mini-summary-row="1"]').children[4];
        const c=host.querySelector('[data-mini-summary-row="2"]').children[4];
        if(action==='use_imported'){
            expect(a.textContent).toBe('8 h→10 h');
            expect(a.querySelector('[data-mini-summary-transition]').getAttribute('aria-label')).toBe('SA antes: 8 h. SA después: 10 h.');
        }else{
            expect(a.textContent).toBe('8 h');
            expect(a.querySelector('[data-mini-summary-transition]')).toBeNull();
        }
        expect(b.textContent).toBe('14 h');
        expect(b.querySelector('[data-mini-summary-transition]')).toBeNull();
        expect(c.textContent).toBe('—→6 h');
        expect(c.querySelector('[data-mini-summary-transition]').getAttribute('aria-label')).toMatch(/Sin marca previa.*6 h/);
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes.map(w=>w.key).sort())
            .toEqual(action==='use_imported'?['a-'+first,'c-'+first]:['c-'+first]);
    }finally{cleanup();}
});

test('un cero explícito respaldado por Datos SA no es una celda vacía', () => {
    const {items} = readRevisionesAttendanceWorkbook(fixture({firstHours:[0,0]}), 'obra');
    expect(items).toEqual(expect.arrayContaining([expect.objectContaining({
        saEmployeeId:'a',workDate:first,normalHours:0,overtimeHours:0
    })]));
    expect(items.some(item => item.saEmployeeId === 'a' && item.workDate === second)).toBe(false);
    expect(() => readRevisionesAttendanceWorkbook(fixture({badGrid:0}), 'obra')).toThrow(/formato/);
});

test.each([true,false])('Excel 0 frente a SA con horas requiere decisión y acepta ausencia sin cargo (combinar=%s)', async merge => {
    const key = `a-${first}`;
    const attendance = {[key]:{employeeId:'a',date:first,present:true,hoursWorked:0,overtimeHours:0,
        selectedPosition:'operador',positionHours:[{positionId:'operador',hours:8,overtimeHours:3}],notes:'Nota previa'}};
    const {host,modal,applyPlan,cleanup} = setupExcelModal(attendance,{},fixture({firstHours:[0,0]}));
    try {
        const toggle = host.querySelector('[data-mini-revisiones-merge-overtime]');
        toggle.checked = merge; toggle.dispatchEvent(new Event('change'));
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.overview.find(d=>d.date===first)).toMatchObject({count:1,conflicts:1,identical:false});
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.conflictPlan.rows[0].blockers).toContain('decision_unacknowledged');
        expect(modal.conflictPlan.rows[0].keptIdentical).toBeFalsy();
        expect(modal.conflictPlan.rows[0].autoNormalizedEqualTotal).toBeFalsy();
        expect(applyPlan).not.toHaveBeenCalled();
        const view = modal.buildReviewView().items.find(row=>row.employee.id==='a');
        expect(view.needsAttention).toBe(true);
        modal.chooseAttentionSource(view,'use_imported');
        modal.showFinalSummary();
        expect(host.querySelector('[data-mini-summary-transition]').textContent.replace(/\s/g,'')).toBe('8+3h→0h');
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record).toMatchObject({
            present:false,hoursWorked:0,overtimeHours:0,selectedPosition:null,positionHours:[],notes:'Nota previa'
        });
    } finally {cleanup();}
});

test('cero y cero no escribe; cero frente a horas agregadas permite conservar SA', async () => {
    const key = `a-${first}`;
    const source = readRevisionesAttendanceWorkbook(fixture({firstHours:[0,0]}),'obra');
    const create = attendance => createMiniAttendanceDraftFromConsolidatedDay({date:first,items:source.items,employees,
        attendance,preserveHourSplit:true});
    expect(create({}).rows).toHaveLength(0);
    const attendance = {[key]:{employeeId:'a',date:first,present:true,hoursWorked:9,overtimeHours:0}};
    const draft = create(attendance);
    const plan = createMiniAttendanceConflictPlan(draft,attendance,{positions,canKeepIdenticalRevisiones:()=>true,normalizeEqualRevisiones:true});
    expect(plan.hasBlockingIssues).toBe(true);
    const view = buildMiniAttendanceReviewViewModel({draft,conflictPlan:plan,employees,positions});
    expect(view.items[0].existingBreakdown[0]).toMatchObject({hours:9});
    const retained = reviewMiniAttendanceConflict(plan,0,{action:'keep_existing',acknowledged:true});
    expect(buildMiniAttendanceApplyPlan(retained,{expectedDraftRevision:draft.revision}).writes).toEqual([]);
});

test('resumen de un día incluye el cero igual y el espacio vacío sin escribir ni sumar horas de otras filas', async () => {
    const {host,modal,applyPlan,cleanup} = setupExcelModal({}, {}, fixture({firstHours:[0,0]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-select-all"]').click();
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(host.querySelector('[data-mini-final-summary]')).not.toBeNull();
        expect(host.querySelector('[data-mini-summary-non-write="zero"]').textContent).toContain('Ausencia · Sin cambios');
        expect(host.querySelector('[data-mini-summary-non-write="blank"]').textContent).toContain('Sin dato en Excel');
        expect(modal.conflictPlan.rows).toHaveLength(0);
        expect(host.querySelector('[data-mini-action="apply"]').textContent).toBe('Continuar sin cambios');
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes).toEqual([]);
    } finally {cleanup();}
});

test('en paso a paso ninguna fuente se preselecciona para 0 frente a 8; elegir 0 habilita guardar sin asignar cargo', async () => {
    const key = `a-${first}`;
    const attendance = {[key]:{employeeId:'a',date:first,present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{},fixture({firstHours:[0,0]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const model = modal.buildReviewView().items[0];
        modal.openIndividualReview([modal.reviewItemKey(model)]);
        const unit=host.querySelector('[data-mini-review-unit]');
        expect(unit.querySelector('[data-mini-attendance-source]:checked')).toBeNull();
        expect(unit.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(true);
        const zero=unit.querySelector('[data-mini-attendance-source][value="use_imported"]');
        zero.click();
        expect(unit.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(false);
        unit.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(host.querySelector('[data-mini-summary-transition]').textContent.replace(/\s/g,'')).toBe('8h→0h');
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record).toMatchObject({present:false,hoursWorked:0,overtimeHours:0,positionHours:[]});
    } finally {cleanup();}
});

test.each(['keep_existing','use_imported'])('un vacío con horas en SA requiere elegir (%s)', async action => {
    const other={id:'b',number:'040',name:'Benito',positions:['operador']};
    const attendance={[`b-${first}`]:{employeeId:'b',date:first,present:true,hoursWorked:7,overtimeHours:2,selectedPosition:'operador'}};
    const roster=[...employees,other];
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        guardRevisionesExcel:async()=>({employees:roster,positions})
    });
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.overview.find(day=>day.date===first)).toMatchObject({blankConflicts:1,conflicts:1});
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const blank = modal.buildReviewView().items.find(item=>item.employee?.id==='b');
        expect(blank).toMatchObject({sourceBlank:true,needsAttention:true,allocation:{normalHours:0,overtimeHours:0}});
        expect(modal.conflictPlan.rows.find(row=>row.employeeId==='b').blockers).toContain('decision_unacknowledged');
        expect(host.querySelector('[data-mini-action="use-mini-all"]').disabled).toBe(true);
        modal.chooseAttentionSource(blank,action);
        host.querySelector('[data-mini-action="accept-automatic"]').click();
        const summary=host.querySelector('[data-mini-final-summary]');
        expect(summary.textContent).toContain('— (sin marca)');
        expect(summary.textContent).toContain(action==='use_imported'?'7+2 h→0 h':'Sin marca · Conservar SA');
        expect(summary.querySelector('[data-mini-summary-non-write="blank"]')).toBeNull();
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        const writes=applyPlan.mock.calls[0][0].writes;
        expect(writes.map(write=>write.key).sort()).toEqual(action==='use_imported'?[ `a-${first}`,`b-${first}`]:[`a-${first}`]);
        if(action==='use_imported')expect(writes.find(write=>write.key===`b-${first}`).record).toMatchObject({
            present:false,hoursWorked:0,overtimeHours:0,positionHours:[],miniImportAudit:{originalBlank:true}
        });
    } finally {cleanup();}
});

test.each([null,'','  ','null'])('celdas vacías sin desglose (%p) siguen siendo sin marca, no cero explícito', blank => {
    const book=fixture();
    const getWorksheet=book.getWorksheet.bind(book);
    book.getWorksheet=name=>{
        const sheet=getWorksheet(name);
        if(name!=='Importar en SA')return sheet;
        const get=sheet.getCell.bind(sheet);
        return {...sheet,getCell:(r,c)=>r===3&&c===4?{value:blank}:get(r,c)};
    };
    const result=readRevisionesAttendanceWorkbook(book,'obra');
    expect(result.dates).toEqual([first,second]);
    expect(result.items.some(item=>item.saEmployeeId==='a'&&item.workDate===second)).toBe(false);
});

test('un día sin ninguna marca de Excel se propone si SA tiene horas, pero sigue bloqueado con nómina cerrada', async () => {
    const attendance={[`a-${second}`]:{employeeId:'a',date:second,present:true,hoursWorked:6,overtimeHours:1,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        guardRevisionesExcel:async()=>({employees,positions,closedDates:[second]})
    },fixture({secondOnFirst:true}));
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.overview.find(day=>day.date===second)).toMatchObject({blankConflicts:1,conflicts:1,closed:true,identical:false});
        expect(host.querySelector(`[data-mini-excel-date="${second}"]`).disabled).toBe(true);
        expect(applyPlan).not.toHaveBeenCalled();
    } finally {cleanup();}
});

test('en paso a paso un vacío positivo presenta advertencia y se puede confirmar 0 sin cargo', async () => {
    const other={id:'b',number:'040',name:'Benito',positions:['operador']};
    const attendance={[`b-${first}`]:{employeeId:'b',date:first,present:true,hoursWorked:8,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        guardRevisionesExcel:async()=>({employees:[...employees,other],positions})
    },fixture({firstHours:[0,0]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        const item=modal.buildReviewView().items[0];
        modal.openIndividualReview([modal.reviewItemKey(item)]);
        const unit=host.querySelector('[data-mini-review-unit]');
        expect(unit.textContent).toContain('Puede ser un día sin marca o una revisión pendiente');
        expect(unit.querySelector('[data-mini-attendance-source]:checked')).toBeNull();
        expect(unit.querySelector('[data-mini-action="confirm-unit"]').disabled).toBe(true);
        unit.querySelector('[data-mini-attendance-source][value="use_imported"]').click();
        unit.querySelector('[data-mini-action="confirm-unit"]').click();
        expect(host.querySelector('[data-mini-final-summary]').textContent).toContain('Ausencia confirmada desde vacío');
        expect(applyPlan).not.toHaveBeenCalled();
        await modal.applyCurrentPlan();
        expect(applyPlan.mock.calls[0][0].writes[0].record.miniImportAudit.originalBlank).toBe(true);
    } finally {cleanup();}
});

test('un vacío frente a jornada de otra obra se diagnostica y no permite guardar sin resolver', async () => {
    const other={id:'b',number:'040',name:'Benito',positions:['operador'],projectId:'obra'};
    const roster=[{...employees[0],projectId:'obra'},other];
    const key=`b-${first}`;
    const attendance={[key]:{employeeId:'b',date:first,projectId:'ajena',present:true,hoursWorked:9,overtimeHours:0,selectedPosition:'operador'}};
    const {host,modal,applyPlan,cleanup}=setupExcelModal(attendance,{
        entityScope:{enabled:true,projectId:'obra',defaultProjectId:'obra'},
        guardRevisionesExcel:async()=>({employees:roster,positions})
    },fixture({firstHours:[0,0]}));
    try {
        await modal.openRevisionesExcel(excelFile);
        expect(modal.connectedReview.overview.find(day=>day.date===first)).toMatchObject({blankConflicts:1,blocked:1});
        host.querySelector('[data-mini-action="excel-dates-continue"]').click();
        expect(modal.conflictPlan.rows.find(row=>row.key===key).blockers).toContain('attendance_other_worksite');
        await modal.applyCurrentPlan();
        expect(applyPlan).not.toHaveBeenCalled();
    } finally {cleanup();}
});
