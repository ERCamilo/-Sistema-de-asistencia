import { SaPublicationModal } from '../modules/ui/modals/SaPublicationModal.js';

const employee = { id: 'A', number: '1', name: 'Ana', customSalary: 300 };
const remote = { employee_id: 'B', name: 'Ana', number: '1' };

async function setup({ sources = [], requests = [], readCurrent } = {}) {
    const financesClient = {
        me: jest.fn(async () => ({ proyectos: [
            { sa_project_id: 'target', nombre: 'Destino', rol: 'admin', origenes: sources }
        ] })),
        listLinkRequests: jest.fn(async () => requests),
        requestLink: jest.fn(async () => ({ modo: 'pendiente_revision' })),
        publishFinances: jest.fn()
    };
    const revisionClient = { request: jest.fn(async () => [remote]) };
    const modal = new SaPublicationModal({
        saProjectId: 'source', employees: [employee], financesClient, revisionClient, readCurrent
    }).open();
    await modal.loadAccountContext();
    return { modal, financesClient, revisionClient };
}

afterEach(() => { document.body.innerHTML = ''; });

test('uses approved pairs only within the linked source and never publishes on comparison', async () => {
    const pair = { origenEmployeeId: 'A', saEmployeeId: 'B' };
    const { modal, financesClient } = await setup({ sources: ['source'], requests: [
        { estado: 'aprobada', origenSaId: 'source', saProjectId: 'target', mapeoEmpleados: [pair] }
    ] });
    document.querySelector('[data-compare-linked]').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(modal.review.rows).toEqual([expect.objectContaining({ title: 'Coincide' })]);
    expect(financesClient.requestLink).not.toHaveBeenCalled();
    expect(financesClient.publishFinances).not.toHaveBeenCalled();
    modal.close();
});

test.each([
    [{ sources: ['other'] }, 'vinculación'],
    [{ requests: [{ estado: 'pendiente' }] }, 'pendiente'],
    [{ readCurrent: async () => { throw new Error('Cambió la sesión'); } }, 'sesión'],
    [{ readCurrent: async () => ({ employees: [{ ...employee, number: '2' }] }) }, 'personal local']
])('blocks unsafe comparison %p', async (options, message) => {
    const { modal, financesClient } = await setup(options);
    await modal.handlePublish();
    expect(modal.errorMessage).toContain(message);
    expect(financesClient.requestLink).not.toHaveBeenCalled();
    modal.close();
});

test('refreshes a changed preview, escapes names and prevents duplicate sends', async () => {
    const { modal, financesClient, revisionClient } = await setup();
    await modal.handlePublish();
    revisionClient.request.mockResolvedValue([{ ...remote, name: '<img src=x>' }]);
    await modal.handlePublish();
    expect(modal.errorMessage).toContain('cambiaron');
    expect(document.body.textContent).toContain('<img src=x>');
    expect(document.querySelector('img[src=x]')).toBeNull();
    expect(financesClient.requestLink).not.toHaveBeenCalled();
    await Promise.all([modal.handlePublish(), modal.handlePublish()]);
    await modal.handlePublish();
    expect(financesClient.requestLink).toHaveBeenCalledTimes(1);
    expect(financesClient.publishFinances).not.toHaveBeenCalled();
    modal.close();
});
