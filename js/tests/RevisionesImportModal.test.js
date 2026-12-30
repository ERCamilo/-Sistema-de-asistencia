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
