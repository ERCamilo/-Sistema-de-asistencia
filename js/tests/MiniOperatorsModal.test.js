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

    test('SettingsGeneralTab y SettingsUI conectan el botón Encargados de Mini', () => {
        const general = fs.readFileSync(path.resolve('js/modules/ui/settings/SettingsGeneralTab.js'), 'utf8');
        const settings = fs.readFileSync(path.resolve('js/modules/ui/SettingsUI.js'), 'utf8');
        const app = fs.readFileSync(path.resolve('js/app.js'), 'utf8');

        expect(general).toContain('data-settings-action="open-mini-operators"');
        expect(settings).toContain("'open-mini-operators': () => window.openMiniOperatorsModal?.()");
        expect(app).toContain('window.openMiniOperatorsModal = async () =>');
    });
});
