import { SaPublicationModal } from '../modules/ui/modals/SaPublicationModal.js';
import { connectionFor, compareEmployees } from '../modules/services/SaLinkReview.js';

const base = () => ({
    saProjectId: 'source', projectName: 'Torre local', settings: { regularHoursPerDay: 8 },
    employees: [{ id: 'A', name: 'Ana', number: '1', positions: ['p'], customSalary: 300,
        loans: [{ id: 'loan', principal: 1000, interestRate: 8, startDate: '2026-01-01', status: 'active' }] }],
    positions: [{ id: 'p', name: 'Pintor' }], leaders: [], payrollClosures: []
});
const match = { employee_id: 'B', name: 'Ana', number: '1', position: 'Pintor' };
const pair = { origenEmployeeId: 'A', saEmployeeId: 'B' };
let modal;
const click = selector => document.querySelector(selector).click();
const command = action => click('[data-con="' + action + '"]');
const choose = value => {
    const select = document.querySelector('[data-pair]');
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
};

async function setup({ linked = false, role = 'admin', people = [match], pairs = linked ? [pair] : [], local = base(),
    pending = false, observe, empty = false } = {}) {
    const project = { sa_project_id: 'target', nombre: 'Destino', empresa: 'Constructora', rol: role,
        origenes: linked ? ['source'] : [], vinculaciones_pendientes: +pending };
    const account = { owner: { estado: 'aprobado' }, proyectos: empty ? [] : [project] };
    const remote = { saProjectId: 'target', origenSaId: 'source', rol: role, nombre: 'Destino',
        vinculada: linked, version: 'a'.repeat(64), empleados: people, pares: pairs };
    const api = {
        me: jest.fn(async () => account),
        inspectConnection: jest.fn(async () => remote),
        listLinkRequests: jest.fn(async () => [{ estado: 'pendiente', origenSaId: 'source', saProjectId: 'target' }]),
        registerProject: jest.fn(async ({saProjectId,nombre}) => {
            account.proyectos.push({ ...project, sa_project_id: saProjectId, nombre });
            return { creado: true };
        }),
        saveConnection: jest.fn(async ({ operacion }) => {
            const modo = { vincular: 'vinculada', solicitar: 'pendiente_revision', actualizar: 'actualizada' }[operacion];
            if (operacion === 'vincular') { project.origenes = ['source']; remote.vinculada = true; }
            return { modo, saProjectId: 'target', origenSaId: 'source' };
        })
    };
    const accessClient = { requestAccess: jest.fn(async () => ({ estado: 'pendiente', obra: 'Mi obra' })) };
    modal = new SaPublicationModal({ ...local, api, accessClient, readCurrent: async () => local, observe }).open();
    await modal.loadingAccount;
    if (!linked && !empty && !pending) click('[data-project="target"]');
    return { api, accessClient, remote, local, project };
}

afterEach(() => { modal?.close(); document.body.innerHTML = ''; });

test('elige el destino y requiere confirmación para un par sugerido. Vincular no publica', async () => {
    const { api } = await setup();
    expect(document.body.textContent).toContain('Constructora');
    await modal.handlePublish();
    expect(api.saveConnection).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Posible coincidencia');
    expect(document.querySelector('[data-con="continue"]').disabled).toBe(true);
    choose('B');
    expect(document.body.textContent).toContain('Vincular sin publicar');
    await Promise.all([modal.handlePublish(), modal.handlePublish()]);
    expect(api.saveConnection).toHaveBeenCalledTimes(1);
    const [request] = api.saveConnection.mock.calls[0];
    expect(request.operacion).toBe('vincular');
    expect(request.cambios.pares).toEqual([pair]);
    expect(request.cambios.personal.generatedAt).toEqual(request.exportado_en);
    expect(JSON.stringify(request.cambios)).not.toMatch(/sueldo|salary|calendario|cierres|loan|300|prestamos/);
    expect(document.body.textContent).toContain('Obra vinculada');
    expect(document.querySelector('[data-con="update"]')).toBeTruthy();
});

test('el servidor reconoce el vínculo y sus pares, no usa un destino anterior del navegador', async () => {
    localStorage.setItem('sa_supabase_binding_v1:source', JSON.stringify({ targetProjectId: 'otra' }));
    const { api } = await setup({ linked: true });
    expect(document.body.textContent).toContain('Destino');
    expect(document.querySelector('[data-con="create"]')).toBeNull();
    await modal.handlePublish();
    expect(api.inspectConnection).toHaveBeenCalledWith(expect.objectContaining({ saProjectId: 'target', origenSaId: 'source' }));
    expect(document.querySelector('[data-block="salary"]').checked).toBe(false);
    expect(document.querySelector('[data-block="loans"]').checked).toBe(false);
    click('[data-block="salary"]');
    click('[data-block="loans"]');
    await modal.handlePublish();
    expect(modal.review.rows).toEqual([expect.objectContaining({ title: 'Coincide' })]);
    expect(api.saveConnection).not.toHaveBeenCalled();
    await modal.handlePublish();
    const [request] = api.saveConnection.mock.calls[0];
    expect(request.operacion).toBe('actualizar');
    expect(request.cambios.sueldos[0]).toMatchObject({ tarifaHora: 300, tarifaDiaria: 2400 });
    expect(request.cambios.prestamos[0]).toMatchObject({ saldoCapital: 1000, saldoInteres: 80 });
    expect(request.cambios.calendario).toBeUndefined();
    expect(request.cambios.personal.employees[0].sueldo).toBeUndefined();
    expect(document.body.textContent).toContain('Obra actualizada');
    localStorage.clear();
});

test('el revisor puede solicitar revisión de personal sin enviar finanzas', async () => {
    const { api } = await setup({ role: 'revisor' });
    await modal.handlePublish();
    await modal.handlePublish();
    expect(api.saveConnection).toHaveBeenCalledWith(expect.objectContaining({ operacion: 'solicitar' }), expect.anything());
    expect(document.body.textContent).toContain('Pendiente de aprobación');
    await modal.handlePublish();
    expect(api.saveConnection).toHaveBeenCalledTimes(1);
});

test('un pendiente recuperado evita enviar otra solicitud', async () => {
    const { api } = await setup({ pending: true });
    await modal.handlePublish();
    expect(document.body.textContent).toContain('Pendiente de aprobación');
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('registrar otra obra usa el ID activo y no envía datos sin otra confirmación', async () => {
    const { api } = await setup({ empty: true });
    command('create');
    await modal.handlePublish();
    expect(api.registerProject).toHaveBeenCalledWith(expect.objectContaining({ saProjectId: 'source', nombre: 'Torre local' }));
    expect(api.saveConnection).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Actualizar obra');
});

test('solicita acceso por invitación de Revisiones y conserva la opción QR', async () => {
    const { accessClient } = await setup({ empty: true });
    expect(document.querySelector('[data-pub-qr-scan]')).toBeTruthy();
    modal.inviteCodeDraft = 'https://revisiones.erlin.do/#acceso=11111111-1111-4111-8111-111111111111';
    await modal.handleRequestInviteAccess();
    expect(accessClient.requestAccess).toHaveBeenCalledWith(expect.objectContaining({
        codigo: '11111111-1111-4111-8111-111111111111', destino: 'revision', enviar: true
    }));
    expect(document.body.textContent).toContain('Solicitud enviada para Mi obra');
});

test('cambios locales invalidan la vista previa y los nombres se escapan', async () => {
    const { api, local } = await setup({ people: [{ ...match, name: '<img src=x>' }] });
    await modal.handlePublish();
    expect(document.body.textContent).toContain('<img src=x>');
    expect(document.querySelector('img[src=x]')).toBeNull();
    choose('B');
    local.employees[0].number = '2';
    await modal.handlePublish();
    expect(modal.errorMessage).toContain('cambiaron');
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('el cambio de cuenta cierra el diálogo y cancela el envío', async () => {
    let close;
    const { api } = await setup({ observe: fn => { close = fn; }, people: [] });
    await modal.handlePublish();
    close();
    await modal.handlePublish();
    expect(modal.signal.aborted).toBe(true);
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('se bloquea la vista previa si el personal tiene números repetidos', async () => {
    const local = base();
    local.employees.push({ id: 'C', name: 'Duplicado', number: '01' });
    const { api } = await setup({ local });
    await modal.handlePublish();
    expect(document.querySelector('[role="alert"]').textContent).toContain('colisiona');
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('un origen ocupado o un cambio de cuenta no puede sobrescribir el destino', async () => {
    const { api, remote } = await setup();
    remote.ocupada = true;
    await modal.handlePublish();
    expect(modal.errorMessage).toContain('vinculación');
    expect(api.saveConnection).not.toHaveBeenCalled();
    expect(() => connectionFor([{ sa_project_id: 'target', origenes: ['source', 'otro'] }], 'source')).toThrow();
});

test('reconoce diferencias de puestos y evita reasignar el ID de una ficha ya vinculada', () => {
    const row = { saEmployeeId: 'A', number: '1', name: 'Ana', position: 'Otro' };
    expect(compareEmployees([row], [match], [pair])[0].title).toBe('Datos distintos');
    expect(compareEmployees([{ ...row, saEmployeeId: 'B' }], [match], [pair])[0].blocked).toBe(true);
});

test('con la API anterior permite consultar el personal y bloquea todos los envíos', async () => {
    const { api } = await setup();
    modal.revisionClient = { request: jest.fn(async () => [match]) };
    api.inspectConnection.mockRejectedValueOnce(Object.assign(new Error('acción'), { code: 'ACCION_DESCONOCIDA' }));
    await modal.handlePublish();
    expect(document.body.textContent).toContain('Solo lectura');
    expect(document.body.textContent).toContain('Posible coincidencia');
    expect(document.querySelector('[data-pair], [data-con="continue"]')).toBeNull();
    await modal.handlePublish();
    expect(api.saveConnection).not.toHaveBeenCalled();
    command('back');
    expect(document.querySelector('[data-project="target"]')).not.toBeNull();
});

test('un rechazo de acceso nunca activa la lectura de compatibilidad', async () => {
    const { api } = await setup();
    modal.revisionClient = { request: jest.fn() };
    api.inspectConnection.mockRejectedValueOnce(Object.assign(new Error('Sin permisos'), { code: 'NO_AUTORIZADO' }));
    await modal.handlePublish();
    expect(document.body.textContent).toContain('Sin permisos');
    expect(modal.revisionClient.request).not.toHaveBeenCalled();
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('si Revisiones no responde, el propietario puede comparar números y nombres sin inferir puestos', async () => {
    const { api } = await setup({ linked: true });
    api.inspectConnection.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ACCION_DESCONOCIDA' }));
    api.listLinkRequests.mockResolvedValueOnce([{ estado: 'aprobada', origenSaId: 'source', saProjectId: 'target', mapeoEmpleados: [pair] }]);
    modal.revisionClient = { request: jest.fn().mockRejectedValue(Object.assign(new Error(), { code: 'NETWORK_ERROR' })) };
    api.request = jest.fn().mockResolvedValue({
        empleados: [{ employee_id: 'B', nombre: 'Ana', numero: '1', visibilidad: { ver_horas: true } }]
    });
    await modal.handlePublish();
    expect(api.request).toHaveBeenCalledWith('employee_access', { sa_project_id: 'target' }, { signal: modal.signal });
    expect(document.body.textContent).toContain('solo nombres y números');
    expect(document.body.textContent).toContain('Los nombres y números coinciden');
    command('filter');
    expect(document.body.textContent).toContain('#1 · Ana');
    expect(document.body.textContent).not.toMatch(/Datos distintos|Sin puesto|Pintor/);
    expect(JSON.stringify(modal.review)).not.toMatch(/visibilidad|ver_horas/);
    expect(document.querySelector('[data-pair], [data-con="continue"]')).toBeNull();
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test.each([
    ['admin', 'NO_AUTORIZADO'], ['admin', 'AUTH_CHANGED'], ['revisor', 'NETWORK_ERROR']
])('no consulta la lista de propietario para %s con %s', async (role, code) => {
    const { api } = await setup({ role });
    api.inspectConnection.mockRejectedValueOnce(Object.assign(new Error(), { code: 'ACCION_DESCONOCIDA' }));
    modal.revisionClient = { request: jest.fn().mockRejectedValue(Object.assign(new Error('No se pudo consultar'), { code })) };
    api.request = jest.fn();
    await modal.handlePublish();
    expect(document.querySelector('[role="alert"]').textContent).toContain('No se pudo consultar');
    expect(api.request).not.toHaveBeenCalled();
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('una conexión con permisos insuficientes no habilita acciones', () => {
    expect(() => connectionFor([{ sa_project_id: 'target', origenes: ['source'], rol: 'lector' }], 'source')).toThrow('cuenta');
});

test('al enviar solo sueldos exige una ficha de destino o equivalencia confirmada', async () => {
    const { api } = await setup({ linked: true, pairs: [] });
    await modal.handlePublish();
    click('[data-block="people"]');
    click('[data-block="salary"]');
    await modal.handlePublish();
    expect(modal.errorMessage).toContain('sin vincular');
    expect(api.saveConnection).not.toHaveBeenCalled();
});

test('solo sueldos utiliza el par confirmado y no incluye el resto de datos', async () => {
    const { api } = await setup({ linked: true });
    await modal.handlePublish();
    click('[data-block="people"]');
    click('[data-block="salary"]');
    await modal.handlePublish();
    expect(modal.review.payload.cambios.sueldos).toHaveLength(1);
    await modal.handlePublish();
    expect(Object.keys(api.saveConnection.mock.calls[0][0].cambios).sort()).toEqual(['moneda','sueldos']);
});

test('cuenta una posible coincidencia una sola vez y libera la sugerencia al declarar una ficha nueva', () => {
    const a = [{ saEmployeeId: 'A', number: '2', name: match.name }];
    expect(compareEmployees(a, [match]).map(r => r.title)).toEqual(['Posible coincidencia']);
    expect(compareEmployees(a, [match], [], new Map([['A','']])).map(r => r.title))
        .toEqual(['Solo en SA','Solo en Supabase']);
});
