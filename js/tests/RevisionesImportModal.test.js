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
