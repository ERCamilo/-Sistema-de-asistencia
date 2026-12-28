import { RevisionesImportModal } from '../modules/ui/modals/RevisionesImportModal.js';

let modal;
afterEach(() => { modal?.close(); document.body.innerHTML = ''; });

function makeModal() {
    const project = { sa_project_id: 'target', nombre: 'Edificio', origenes: ['origen'], rol: 'admin' };
    const local = {
        employees: [{ id: 'a', name: 'Ana', number: '03', positions: ['p'] }],
        positions: [{ id: 'p', name: 'Pintura' }], localClosures: [], attendance: {}
    };
    const response = { saProjectId: 'target', desde: '2026-09-01', hasta: '2026-09-07', huella: 'ok', cierres: [],
        dias: [{ saEmployeeId: 'remota', origenEmployeeId: 'a', estado: 'verificado',
            fecha: '2026-09-02', horasNormales: 8, horasExtraAutorizadas: 0 }] };
    const api = {
        me: jest.fn(async () => ({ proyectos: [project] })),
        pullConfirmedDays: jest.fn(async () => JSON.parse(JSON.stringify(response)))
    };
    const apply = jest.fn(async () => ({appliedCount:1}));
    const ensureRange = jest.fn(async () => {});
    modal = new RevisionesImportModal({ saProjectId: 'origen', destination: {...project}, client: api,
        selectedDate: '2026-09-07', assertCurrent: jest.fn(), readCurrent: async () => local, apply, ensureRange }).open();
    return { project, local, response, api, apply, ensureRange };
}

test.each([
    ['un cierre local', ({ local }) => { local.localClosures.push({ status:'closed', periodStart:'2026-09-01', periodEnd:'2026-09-07' }); }],
    ['un cierre en Supabase', ({ response }) => { response.cierres.push({ status:'closed', periodStart:'2026-09-01', periodEnd:'2026-09-07' }); }],
    ['una modificación en SA', ({ local }) => { local.attendance['a-2026-09-02'] = {present:true,hoursWorked:3}; }],
    ['una jornada corregida', ({ response }) => { response.dias[0].horasNormales = 6; }],
    ['un cambio de destino', ({ project }) => { project.sa_project_id = 'nuevo'; }],
    ['un cambio de puesto', ({ local }) => { local.positions[0].name = 'Cambio'; }],
    ['la pérdida del permiso', ({ project }) => { project.rol = 'lector'; }]
])('invalida la importación ante %s entre la consulta y el guardado', async (_, change) => {
    const fixture = makeModal();
    await modal._handleFetch();
    expect(modal.plan.toApply).toHaveLength(1);
    change(fixture);
    await modal._handleApply();
    expect(fixture.apply).not.toHaveBeenCalled();
    expect(modal.plan).toBeNull();
    expect(document.querySelector('.sa-connect [role="alert"]')).toBeTruthy();
});

test('consulta el intervalo completo de SA antes de comparar y antes de guardar, sin repetir un envío', async () => {
    const { ensureRange, apply, api } = makeModal();
    await modal._handleFetch();
    await Promise.all([modal._handleApply(),modal._handleApply()]);
    expect(ensureRange).toHaveBeenCalledWith('2026-09-01','2026-09-07');
    expect(ensureRange).toHaveBeenCalledTimes(2);
    expect(api.pullConfirmedDays).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledTimes(1);
});

test('no permite clasificar un día como nuevo cuando falla la lectura histórica', async () => {
    const { ensureRange, apply } = makeModal();
    ensureRange.mockRejectedValueOnce(new Error('Sin acceso'));
    await modal._handleFetch();
    expect(modal.error).toContain('historial de SA');
    expect(modal.plan).toBeNull();
    expect(apply).not.toHaveBeenCalled();
});

test('cambiar las fechas descarta las decisiones y descarta el resumen de la consulta anterior', async () => {
    const { apply } = makeModal();
    await modal._handleFetch();
    const input = document.querySelector('[data-rev-hasta]');
    input.value = '2026-09-08';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(modal.plan).toBeNull();
    expect(document.querySelector('[data-rev-apply]')).toBeNull();
    await modal._handleApply();
    expect(apply).not.toHaveBeenCalled();
});

test('pagina 483 jornadas y confirma el intervalo completo aunque la búsqueda oculte filas', async () => {
    const { local, response, apply } = makeModal();
    local.employees = Array.from({ length: 483 }, (_, i) => ({
        id: 'e' + i, name: i === 482 ? 'Ángela' : 'Persona ' + i, number: String(i + 1), positions: ['p']
    }));
    response.dias = local.employees.map((e, i) => ({ ...response.dias[0], origenEmployeeId: e.id,
        saEmployeeId: 'r' + i, horasExtraSinAutorizar: i === 482 ? 1.25 : 0 }));
    await modal._handleFetch();
    const find = selector => document.querySelector(selector);
    expect(document.querySelectorAll('[data-queue] article')).toHaveLength(12);
    find('[data-page="1"]').click();
    expect(find('[data-queue]').textContent).toContain('13–24 de 483');
    const search = find('[data-rev-search]');
    search.value = 'angela';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelectorAll('[data-queue] article')).toHaveLength(1);
    expect(find('[data-queue]').textContent).toContain('Ángela');
    find('[data-extra]').click();
    expect(document.querySelectorAll('[data-queue] article')).toHaveLength(1);
    find('[data-preview-import]').click();
    expect(find('[data-rev-apply]').textContent).toContain('483 jornadas');
    expect(find('[data-rev-results]').textContent).toContain('1 h 15 min');
    find('[data-back]').click();
    expect(find('[data-filter]').value).toBe('extra');
    expect(apply).not.toHaveBeenCalled();
});

test('permite comparar y deshacer la elección de horas sin modificar SA', async () => {
    const { local, apply } = makeModal();
    local.attendance['a-2026-09-02'] = { present: true, hoursWorked: 4, selectedPosition: 'p' };
    await modal._handleFetch();
    expect(document.querySelector('[data-queue]').textContent).toContain('Horas normales');
    document.querySelector('[data-rev-choice][data-value="remote"]').click();
    expect(modal.plan.toApply).toHaveLength(1);
    document.querySelector('[data-rev-choice][data-value="pending"]').click();
    expect(modal.plan.conflicts).toHaveLength(1);
    document.querySelector('[data-rev-choice][data-value="local"]').click();
    expect(modal.plan.kept).toHaveLength(1);
    expect(document.querySelector('[data-preview-import]').disabled).toBe(true);
    expect(apply).not.toHaveBeenCalled();
});

test('solo las notas diferentes se agregan sin reemplazar los datos originales ni sumar horas', async () => {
    const { local, response } = makeModal();
    const key = 'a-2026-09-02';
    local.attendance[key] = { present: true, hoursWorked: 8, selectedPosition: 'p', notes: 'Olvidó ponchar', extraField: 8 };
    response.dias[0].nota = 'Revisado desde Planilla';
    await modal._handleFetch();
    const item = modal.plan.toApply[0];
    expect(item.notesOnly).toBe(true);
    expect(item.record).toEqual({ ...local.attendance[key], notes: 'Olvidó ponchar\n* Nota-1: Revisado desde Planilla' });
    document.querySelector('[data-preview-import]').click();
    expect(document.querySelector('[data-rev-results]').textContent).toContain('Horas normales 0 h');
    local.attendance[key] = item.record;
    response.dias[0].nota = ' revisado desde  planilla ';
    await modal._handleFetch();
    expect(modal.plan.unchanged).toHaveLength(1);
    response.dias[0].nota = 'Otra nota';
    await modal._handleFetch();
    expect(modal.plan.toApply[0].record.notes).toContain('* Nota-2: Otra nota');
});

test.each([[0,8,0,1],[0,0,0,0],[8,0,0,0],[8,7,0,0],[0,8,1,0]])(
    'SA %s, revisiones %s, extras locales %s, aplicación automática %s', async (sa,remote,extra,auto) => {
        const { local, response } = makeModal();
        local.attendance['a-2026-09-02'] = { present: true, hoursWorked: sa, overtimeHours: extra, selectedPosition:'p' };
        response.dias[0].horasNormales = remote;
        await modal._handleFetch();
        expect(modal.plan.toApply).toHaveLength(auto);
        expect(modal.plan.conflicts).toHaveLength(sa || remote || extra ? 1-auto : 0);
    });

test('reparte 3 + 5, valida extras y recuerda el reparto de la misma revisión', async () => {
    const { local, response } = makeModal();
    local.employees[0].positions.push('q');
    local.positions.push({ id:'q', name:'Plomero', color:'#ff5522' });
    Object.assign(response.dias[0], { decididoEn:'2026-09-03T10:00:00Z', horasExtraAutorizadas: 1 });
    await modal._handleFetch();
    const find = sel => document.querySelector(sel);
    expect(find('[data-position="q"] svg')).toBeTruthy();
    await modal._changeMode(false);
    find('[data-mode="remote"]').click();
    const [a,b] = document.querySelectorAll('[data-regular]');
    a.value = '3';
    b.value = '5';
    b.dispatchEvent(new Event('input', { bubbles:true }));
    expect(find('[data-save-edit]').disabled).toBe(true);
    find('[data-overtime]').value = '1';
    b.dispatchEvent(new Event('input', { bubbles:true }));
    find('[data-save-edit]').click();
    const saved = modal.plan.toApply[0].record;
    expect(saved.positionHours.map(p=>p.hours)).toEqual([3,5]);
    expect(saved.overtimeHours).toBe(1);
    local.attendance['a-2026-09-02'] = saved;
    await modal._handleFetch();
    expect(modal.plan.unchanged).toHaveLength(1);
});

test('deja pendiente sin escritura, edita manualmente y permite deshacer', async () => {
    const { local, apply } = makeModal();
    local.attendance['a-2026-09-02'] = { present:true, hoursWorked:5, selectedPosition:'p' };
    await modal._handleFetch();
    const find = sel => document.querySelector(sel);
    find('[data-value="pending"]').click();
    expect(find('[data-queue]').textContent).toContain('Pendiente de revisión');
    expect(modal.plan.toApply).toHaveLength(0);
    find('[data-mode="manual"]').click();
    find('[data-regular]').value = '6.5';
    find('[data-regular]').dispatchEvent(new Event('input',{ bubbles:true }));
    find('[data-save-edit]').click();
    expect(modal.plan.toApply[0].record).toMatchObject({hoursWorked:6.5,notes:expect.stringContaining('manualmente')});
    find('[data-value="undo"]').click();
    expect(modal.plan.conflicts).toHaveLength(1);
    expect(apply).not.toHaveBeenCalled();
});

test.each([0,8])('marca los puestos trabajados en SA y muestra ? si Revisiones trae %s h sin puesto', async total => {
    const { local, response } = makeModal();
    local.positions.push({ id: 'q', name: 'Plomero' }, { id: 'r', name: 'Ayudante' });
    local.employees[0].positions.push('q', 'r');
    local.attendance['a-2026-09-02'] = { present:true, hoursWorked:8, multiPosition:true,
        positionHours:[{ positionId:'p', hours:3 }, { positionId:'q', hours:5 }, { positionId:'r', hours:0 }] };
    response.dias[0].horasNormales = total;
    await modal._handleFetch();
    const marks = value => document.querySelector('[data-value="' + value + '"] [data-watermark]');
    expect(marks('local').querySelectorAll('svg')).toHaveLength(2);
    expect(marks('remote').textContent.trim()).toBe('?');
    expect(marks('remote').getAttribute('aria-hidden')).toBe('true');
    if (total) {
        document.querySelector('[data-position="q"]').click();
        expect(marks('remote').querySelectorAll('svg')).toHaveLength(1);
        document.querySelector('[data-value="undo"]').click();
        expect(marks('remote').textContent.trim()).toBe('?');
    }
});

test('una jornada eliminada con puesto confirmado se recupera al importar sin pedir elección', async () => {
    const { local, response, apply } = makeModal();
    const key = 'a-2026-09-02';
    local.attendance[key] = { deletedAt: 123, present:false, hoursWorked:5, overtimeHours:1 };
    local.positions[0].name = 'Ayudante';
    Object.assign(response.dias[0], { horasExtraAutorizadas:3, nota:'Revisado día a día' });
    await modal._handleFetch();
    expect(modal.plan.conflicts).toHaveLength(0);
    expect(document.querySelector('[data-rev-choice]')).toBeNull();
    expect(modal.plan.toApply[0].record).toMatchObject({ present:true, deletedAt:null,
        hoursWorked:11, overtimeHours:0, selectedPosition:'p', notes:'* Nota-1: Revisado día a día' });
    document.querySelector('[data-preview-import]').click();
    expect(document.querySelector('[data-rev-results]').textContent).toContain('Jornadas que se restaurarán 1');
    expect(apply).not.toHaveBeenCalled();
    expect(local.attendance[key].deletedAt).toBe(123);
    await modal._handleApply();
    expect(apply).toHaveBeenCalledTimes(1);
});

test('un cierre impide restaurar una jornada eliminada', async () => {
    const { local } = makeModal();
    local.attendance['a-2026-09-02'] = { deletedAt:123, present:false, hoursWorked:0 };
    local.localClosures.push({ status:'closed', periodStart:'2026-09-01', periodEnd:'2026-09-07' });
    await modal._handleFetch();
    expect(modal.plan.blockedClosed).toHaveLength(1);
    expect(modal.plan.toApply).toHaveLength(0);
});

test('sin filas de Revisiones, carga el historial y solo compara asistencias de fichas activas en la fecha', async () => {
    const { local, response, ensureRange, apply } = makeModal();
    response.dias = [];
    local.scope = { enabled:true, projectId:'obra', defaultProjectId:'obra' };
    local.employees[0].active = false;
    local.employees[0].hireDate = '2026-09-02';
    local.employees[0].statusHistory = [{date:'2026-09-04',active:false}];
    local.employees.push({id:'b',active:false}, {id:'c',active:true,projectId:'otra'});
    const present = { present:true, hoursWorked:8, overtimeHours:0 };
    ensureRange.mockImplementation(async () => {
        local.attendance = {
            'a-2026-09-01':present, 'a-2026-09-02':present, 'a-2026-09-03':{...present,deletedAt:1},
            'a-2026-09-04':present, 'b-2026-09-02':present, 'c-2026-09-02':present, 'a-2026-08-31':present
        };
    });
    await modal._handleFetch();
    expect(ensureRange).toHaveBeenCalledTimes(1);
    expect(modal.plan.conflicts.map(i => i.key)).toEqual(['a-2026-09-02']);
    expect(modal.plan.toApply).toHaveLength(0);
    expect(document.querySelector('[data-filter] option[value="missing"]').textContent).toContain('(1)');
    expect(document.querySelector('[data-rev-choice][data-value="remote"]').textContent).toContain('Marcar ausencia');
    document.querySelector('[data-rev-choice][data-value="pending"]').click();
    expect(modal.plan.conflicts).toHaveLength(1);
    document.querySelector('[data-rev-choice][data-value="local"]').click();
    expect(modal.plan.kept).toHaveLength(1);
    document.querySelector('[data-rev-choice][data-value="remote"]').click();
    expect(local.attendance['a-2026-09-02'].hoursWorked).toBe(8);
    expect(apply).not.toHaveBeenCalled();
    document.querySelector('[data-preview-import]').click();
    expect(document.body.textContent).toContain('pasarán a ausencia');
    await modal._handleApply();
    expect(apply.mock.calls[0][0].toApply[0].record).toMatchObject({present:false, hoursWorked:0, overtimeHours:0, positionHours:[]});
});

test('una marca que aparece en la segunda lectura invalida la ausencia elegida', async () => {
    const { local, response, apply } = makeModal();
    local.attendance['a-2026-09-03'] = {present:true, hoursWorked:8};
    await modal._handleFetch();
    expect(modal.plan.conflicts).toHaveLength(1);
    modal._choose('a-2026-09-03', {action:'remote'});
    response.dias.push({...response.dias[0], fecha:'2026-09-03'});
    await modal._handleApply();
    expect(apply).not.toHaveBeenCalled();
    expect(modal.error).toContain('cambiaron');
});

test('una fecha cerrada no se puede convertir en ausencia y una respuesta parcial no acredita días sin marca', async () => {
    const { local, response } = makeModal();
    local.attendance['a-2026-09-03'] = {present:true, hoursWorked:8};
    response.cierres.push({status:'closed', periodStart:'2026-09-03',periodEnd:'2026-09-03'});
    await modal._handleFetch();
    expect(modal.plan.blockedClosed.map(i=>i.key)).toEqual(['a-2026-09-03']);
    expect(modal.plan.conflicts).toHaveLength(0);
    response.filas = 3;
    await modal._handleFetch();
    expect(modal.error).toContain('incompleta');
    expect(modal.plan).toBeNull();
});
