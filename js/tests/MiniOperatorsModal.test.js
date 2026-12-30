import fs from 'fs';
import path from 'path';
import { MiniOperatorsModal } from '../modules/ui/modals/MiniOperatorsModal.js';
import { SaApiError } from '../modules/services/SaApiClient.js';

const flushPromises = () => new Promise(resolve => setTimeout(resolve, 0));

describe('MiniOperatorsModal', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    test('carga operadores al abrir y permite dar de alta y revocar', async () => {
        const operators = [
            { firebaseUid: 'uid-op-1', nombre: 'Capataz 1', activo: true }
        ];
        const client = {
            listMiniOperators: jest.fn(async () => [...operators]),
            manageMiniOperator: jest.fn(async ({ operatorUid, nombre, activo }) => {
                const idx = operators.findIndex(o => o.firebaseUid === operatorUid);
                if (idx >= 0) {
                    operators[idx] = { ...operators[idx], activo };
                } else {
                    operators.push({ firebaseUid: operatorUid, nombre, activo });
                }
                return { firebaseUid: operatorUid, activo };
            })
        };
        const notify = jest.fn();

        const modal = new MiniOperatorsModal({
            saProjectId: 'PRJ-PRUEBAS-01',
            currentUserUid: 'uid-owner',
            currentUserName: 'Ingeniero',
            client,
            notify
        }).open();

        await flushPromises();
        expect(client.listMiniOperators).toHaveBeenCalledWith({ saProjectId: 'PRJ-PRUEBAS-01' });
        expect(document.body.textContent).toContain('Capataz 1');
        expect(document.body.textContent).toContain('uid-op-1');

        // Dar de alta un nuevo operador
        modal.draftUid = 'uid-op-2';
        modal.draftNombre = 'Capataz 2';
        await modal.handleAdd();
        expect(client.manageMiniOperator).toHaveBeenCalledWith({
            saProjectId: 'PRJ-PRUEBAS-01',
            operatorUid: 'uid-op-2',
            nombre: 'Capataz 2',
            activo: true
        });
        expect(document.body.textContent).toContain('Capataz 2');

        // Revocar el primero
        await modal.handleToggle('uid-op-1', false);
        expect(client.manageMiniOperator).toHaveBeenLastCalledWith({
            saProjectId: 'PRJ-PRUEBAS-01',
            operatorUid: 'uid-op-1',
            activo: false
        });
        expect(document.body.textContent).toContain('Revocado');
        expect(notify).toHaveBeenCalled();

        modal.close();
    });

    test('muestra error claro cuando un usuario sin rol admin intenta dar de alta', async () => {
        const client = {
            listMiniOperators: jest.fn(async () => []),
            manageMiniOperator: jest.fn(async () => {
                throw new SaApiError('Tu cuenta no tiene permiso de revisión en esta obra.', {
                    status: 403,
                    code: 'NO_AUTORIZADO'
                });
            })
        };

        const modal = new MiniOperatorsModal({
            saProjectId: 'PRJ-PRUEBAS-01',
            client
        }).open();
        await flushPromises();

        modal.draftUid = 'uid-nuevo';
        await modal.handleAdd();

        const alert = document.querySelector('[role="alert"]');
        expect(alert).not.toBeNull();
        expect(alert.textContent).toContain('no tiene permiso');
        modal.close();
    });

    test('genera enlace de invitación de Mini y aprueba solicitudes pendientes', async () => {
        const client = {
            listMiniOperators: jest.fn(async () => [])
        };
        const accessClient = {
            getInbox: jest.fn(async () => ({
                enlaces: { mini: { id: '11111111-1111-4111-8111-111111111111', expira_en: '2026-12-22T00:00:00Z' } },
                solicitudes: [
                    { id: '22222222-2222-4222-8222-222222222222', destino: 'mini', estado: 'pendiente', correo: 'capataz@obra.test', nombre: 'Pedro Capataz' },
                    { id: '33333333-3333-4333-8333-333333333333', destino: 'revision', estado: 'pendiente', correo: 'rev@obra.test', nombre: 'Otro' }
                ]
            })),
            manageLink: jest.fn(async () => ({ id: '44444444-4444-4444-8444-444444444444', expira_en: '2026-12-25T00:00:00Z' })),
            resolveRequest: jest.fn(async () => ({ estado: 'aprobada' }))
        };
        const notify = jest.fn();

        const modal = new MiniOperatorsModal({
            saProjectId: 'PRJ-PRUEBAS-01',
            client,
            accessClient,
            notify
        }).open();

        await flushPromises();
        expect(document.body.textContent).toContain('Pedro Capataz');
        expect(document.body.textContent).not.toContain('rev@obra.test');
        expect(document.querySelector('[data-mini-invite-url]').value).toContain('?miniInvite=11111111-1111-4111-8111-111111111111');

        await modal.handleManageInvite('generar');
        expect(accessClient.manageLink).toHaveBeenCalledWith({
            saProjectId: 'PRJ-PRUEBAS-01',
            destino: 'mini',
            operacion: 'generar'
        });

        await modal.handleResolveRequest('22222222-2222-4222-8222-222222222222', 'aprobada');
        expect(accessClient.resolveRequest).toHaveBeenCalledWith({
            saProjectId: 'PRJ-PRUEBAS-01',
            id: '22222222-2222-4222-8222-222222222222',
            decision: 'aprobada'
        });
        expect(notify).toHaveBeenCalled();
        modal.close();
    });

    test('SettingsGeneralTab y SettingsUI conectan el botón Encargados de Mini', () => {
        const general = fs.readFileSync(path.resolve('js/modules/ui/settings/SettingsGeneralTab.js'), 'utf8');
        const settings = fs.readFileSync(path.resolve('js/modules/ui/SettingsUI.js'), 'utf8');
        const app = fs.readFileSync(path.resolve('js/app.js'), 'utf8');

        expect(general).toContain('data-settings-action="open-mini-operators"');
        expect(settings).toContain("'open-mini-operators': () => window.openMiniOperatorsModal?.()");
        expect(app).toContain('window.openMiniOperatorsModal = async () =>');
    });
});
