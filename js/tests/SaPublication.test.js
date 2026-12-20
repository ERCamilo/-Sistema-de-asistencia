import fs from 'fs';
import path from 'path';
import {
    buildSaPublicationPayload,
    buildSaFinancesPayload,
    SaPublicationClient
} from '../modules/services/SaPublicationService.js';
import { SaPublicationModal } from '../modules/ui/modals/SaPublicationModal.js';

describe('SaPublicationService', () => {
    const employees = [
        { id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true, customSalary: 2500 },
        { id: 'emp-2', number: '002', name: 'Luis', positions: ['pos-1'], active: false }
    ];
    const positions = [{ id: 'pos-1', name: 'Albañil', salary: 2000 }];
    const settings = {
        regularHoursPerDay: 8,
        holidays: ['2026-12-25', '2026-01-01', '2026-01-01'],
        payPeriod: { periodStart: '2026-12-01', periodLength: 15, payDay: '2026-12-15' }
    };
    const dayHoursConfig = { '2026-12-12': 4, 'invalida': 8 };
    const payrollClosures = [
        {
            periodKey: '2026-11-16:2026-11-30',
            periodStart: '2026-11-16',
            periodEnd: '2026-11-30',
            status: 'closed',
            closedAt: 1796126400000,
            projectId: 'PRJ-mu1p73r3-iu8a'
        },
        {
            periodKey: '2026-11-01:2026-11-15',
            periodStart: '2026-11-01',
            periodEnd: '2026-11-15',
            status: 'closed',
            closedAt: 1794830400000,
            projectId: 'PRJ-OTRA-OBRA'
        }
    ];

    test('arma el sobre sa-publicacion/v1 sin sueldos y respetando origen_sa_id', () => {
        const exportedAt = '2026-12-15T04:00:00.000Z';
        const { payload, summary } = buildSaPublicationPayload({
            saProjectId: 'PRJ-mtrwcg20-24o3',
            origenSaId: 'PRJ-mu1p73r3-iu8a',
            employees,
            positions,
            settings,
            dayHoursConfig,
            payrollClosures,
            exportedAt
        });

        expect(payload.schema).toBe('sa-publicacion/v1');
        expect(payload.sa_project_id).toBe('PRJ-mtrwcg20-24o3');
        expect(payload.origen_sa_id).toBe('PRJ-mu1p73r3-iu8a');
        expect(payload.exportado_en).toBe(exportedAt);
        expect(payload.personal).toEqual({
            schema: 'sa-roster/v1',
            version: '1',
            saProjectId: 'PRJ-mu1p73r3-iu8a',
            generatedAt: exportedAt,
            employees: [
                { saEmployeeId: 'emp-1', number: '001', name: 'Ana', position: 'Albañil', paused: false },
                { saEmployeeId: 'emp-2', number: '002', name: 'Luis', position: 'Albañil', paused: true }
            ]
        });
        expect(JSON.stringify(payload)).not.toContain('2500');
        expect(JSON.stringify(payload)).not.toContain('customSalary');
        expect(payload.calendario).toEqual({
            jornada_horas: 8,
            feriados: ['2026-01-01', '2026-12-25'],
            periodo: { periodStart: '2026-12-01', periodLength: 15, payDay: '2026-12-15' },
            jornadas_sa: { '2026-12-12': 4 }
        });
        expect(payload.cierres).toHaveLength(1);
        expect(payload.cierres[0].periodKey).toBe('2026-11-16:2026-11-30');
        expect(summary).toEqual({
            employeeCount: 2,
            holidayCount: 2,
            dayHoursCount: 1,
            hasPeriod: true,
            closureCount: 1
        });
    });

    test('envía cierres: null cuando no hay cierres válidos', () => {
        const { payload } = buildSaPublicationPayload({
            saProjectId: 'PRJ-PRUEBAS-01',
            employees,
            positions,
            settings,
            payrollClosures: []
        });
        expect(payload.cierres).toBeNull();
    });

    test('SaPublicationClient envía action publish con Authorization Bearer', async () => {
        const fetchImpl = jest.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ ok: true, data: { personal: { insertados: 2, actualizados: 0 } } })
        }));
        const client = new SaPublicationClient({
            endpoint: 'https://example.supabase.co/functions/v1/sa-publicacion-api',
            getIdToken: async () => 'tok-firebase',
            fetchImpl
        });

        const { payload } = buildSaPublicationPayload({
            saProjectId: 'PRJ-PRUEBAS-01',
            employees,
            positions,
            settings
        });
        const res = await client.publish(payload);

        expect(res.personal.insertados).toBe(2);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('https://example.supabase.co/functions/v1/sa-publicacion-api');
        expect(init.headers.Authorization).toBe('Bearer tok-firebase');
        expect(JSON.parse(init.body).action).toBe('publish');
    });
    test('buildSaFinancesPayload calcula tarifa por hora/día y desglose capital + interés de préstamos', () => {
        const empsWithLoans = [
            {
                id: 'emp-1',
                number: '001',
                name: 'Ana',
                positions: ['pos-1'],
                active: true,
                customSalary: 250,
                loans: [
                    {
                        id: 'LOAN-1',
                        startDate: '2026-12-01',
                        principal: 5000,
                        interestRate: 10,
                        status: 'active',
                        payments: [
                            { id: 'pay-1', date: '2026-12-08', amount: 1500 }
                        ]
                    }
                ]
            }
        ];

        const { payload, summary } = buildSaFinancesPayload({
            saProjectId: 'PRJ-PRUEBAS-01',
            employees: empsWithLoans,
            positions: [{ id: 'pos-1', name: 'Albañil', hourlyRate: 200 }],
            settings: { regularHoursPerDay: 8 },
            exportedAt: '2026-12-15T04:00:00.000Z'
        });

        expect(summary).toEqual({ salaryCount: 1, loanCount: 1 });
        expect(payload.sueldos[0]).toMatchObject({
            saEmployeeId: 'emp-1',
            horasJornada: 8,
            tarifaHora: 250,
            tarifaDiaria: 2000
        });
        expect(payload.prestamos[0]).toMatchObject({
            saEmployeeId: 'emp-1',
            loanId: 'LOAN-1',
            fechaOtorgado: '2026-12-01',
            capitalOriginal: 5000,
            saldoCapital: 4000,
            saldoInteres: 0,
            capitalPagado: 1000,
            interesPagado: 500,
            tasaInteres: 10,
            estado: 'abierto'
        });
    });
});

describe('SaPublicationModal y cableado en Ajustes', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    test('publica bloque operativo y bloque financiero privado y muestra confirmación', async () => {
        const client = {
            publish: jest.fn(async () => ({ personal: { insertados: 1, actualizados: 2 } }))
        };
        const financesClient = {
            publishFinances: jest.fn(async () => ({ sueldos: 1, prestamos: 0 }))
        };
        const notify = jest.fn();

        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-PRUEBAS-01',
            employees: [{ id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true, customSalary: 250 }],
            positions: [{ id: 'pos-1', name: 'Albañil', hourlyRate: 200 }],
            settings: { regularHoursPerDay: 8, holidays: [] },
            client,
            financesClient,
            notify
        }).open();

        await modal.handlePublish();

        expect(client.publish).toHaveBeenCalledTimes(1);
        expect(financesClient.publishFinances).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalled();
        const statusText = document.querySelector('[role="status"]').textContent;
        expect(statusText).toContain('Respaldo publicado correctamente');
        expect(statusText).toContain('Finanzas privadas: 1 sueldos');
        modal.close();
    });

    test('flujo vincular a obra existente muestra staging pendiente si hay posibles duplicados sin tocar producción', async () => {
        const client = { publish: jest.fn() };
        const financesClient = {
            me: jest.fn(async () => ({
                owner: { estado: 'aprobado', empresa: 'Constructora Demo' },
                proyectos: [{
                    sa_project_id: 'PRJ-REMOTO-1',
                    nombre: 'Torre Norte',
                    empresa: 'Constructora Demo',
                    rol: 'admin',
                    origenes: [],
                    conteos: { empleados: 12, tarjetas: 10 }
                }]
            })),
            listLinkRequests: jest.fn(async () => []),
            requestLink: jest.fn(async () => ({
                modo: 'pendiente_revision',
                requestId: 'req-1',
                diff: {
                    coincidenPorId: 0,
                    nuevosEnSa: [],
                    posiblesDuplicados: [{ origenEmployeeId: 'emp-1', saEmployeeId: 'EMP-99' }],
                    soloEnSupabase: [{ saEmployeeId: 'EMP-98' }],
                    cambiosEnCoincidentes: []
                }
            })),
            publishFinances: jest.fn()
        };
        const notify = jest.fn();

        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-LOCAL-1',
            projectName: 'Torre Norte Local',
            revisionClient: { request: jest.fn(async () => [{ employee_id: 'EMP-99', name: 'Ana', number: '005' }]) },
            employees: [{ id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true }],
            positions: [{ id: 'pos-1', name: 'Albañil', hourlyRate: 200 }],
            settings: { regularHoursPerDay: 8, holidays: [] },
            client,
            financesClient,
            notify
        }).open();

        await modal.loadAccountContext();
        expect(document.body.textContent).toContain('Torre Norte');
        expect(document.body.textContent).toContain('Constructora Demo');

        await modal.handlePublish();

        expect(financesClient.requestLink).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Posible coincidencia');
        await modal.handlePublish();
        expect(financesClient.requestLink).toHaveBeenCalledTimes(1);
        const [request] = financesClient.requestLink.mock.calls[0];
        expect(request.forzar_staging).toBe(true);
        expect(request.exportado_en).toEqual(request.personal.generatedAt);
        expect(request).not.toHaveProperty('cierres');
        expect(request).not.toHaveProperty('calendario');
        expect(request.personal.employees[0]).not.toHaveProperty('sueldo');
        expect(client.publish).not.toHaveBeenCalled();
        expect(financesClient.publishFinances).not.toHaveBeenCalled();
        expect(document.querySelector('[role="status"]').textContent).toContain('Respaldo guardado para revisión en Revisiones');
        modal.close();
    });

    test('flujo crear obra nueva registra el proyecto con nombre amigable y publica respaldo', async () => {
        const client = { publish: jest.fn(async () => ({ personal: { insertados: 1, actualizados: 0 } })) };
        const financesClient = {
            me: jest.fn(async () => ({
                owner: { estado: 'aprobado', empresa: 'Constructora Demo' },
                proyectos: []
            })),
            registerProject: jest.fn(async () => ({ creado: true })),
            publishFinances: jest.fn(async () => ({ sueldos: 1, prestamos: 0 }))
        };

        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-NUEVA-1',
            projectName: 'Residencial Palma',
            employees: [{ id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true, customSalary: 250 }],
            positions: [{ id: 'pos-1', name: 'Albañil', hourlyRate: 200 }],
            settings: { regularHoursPerDay: 8, holidays: [] },
            client,
            financesClient
        }).open();

        await modal.loadAccountContext();
        await modal.handlePublish();

        expect(financesClient.registerProject).toHaveBeenCalledWith({
            saProjectId: 'PRJ-NUEVA-1',
            nombre: 'Residencial Palma'
        });
        expect(client.publish).toHaveBeenCalledTimes(1);
        expect(financesClient.publishFinances).toHaveBeenCalledTimes(1);
        modal.close();
    });

    test('permite solicitar acceso con código/QR de Revisiones desde SaPublicationModal', async () => {
        const financesClient = {
            me: jest.fn(async () => ({ owner: null, proyectos: [] }))
        };
        const accessClient = {
            requestAccess: jest.fn(async () => ({ obra: 'Mi obra', estado: 'pendiente' }))
        };

        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-LOCAL-1',
            employees: [{ id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true }],
            positions: [{ id: 'pos-1', name: 'Albañil', hourlyRate: 200 }],
            settings: { regularHoursPerDay: 8, holidays: [] },
            financesClient,
            accessClient
        }).open();

        await modal.loadAccountContext();
        modal.mode = 'link';
        modal._renderBody();
        expect(document.querySelector('[data-pub-qr-scan]')).not.toBeNull();

        modal.inviteCodeDraft = 'https://revisiones.erlin.do/#acceso=11111111-1111-4111-8111-111111111111';
        await modal.handleRequestInviteAccess();

        expect(accessClient.requestAccess).toHaveBeenCalledWith({
            codigo: '11111111-1111-4111-8111-111111111111',
            destino: 'revision',
            enviar: true
        });
        expect(document.body.textContent).toContain('Solicitud enviada para Mi obra');
        modal.close();
    });

    test('buildSaPublicationPayload con scope habilitado filtra empleados del proyecto activo sin fallar por saProjectId', () => {
        const scope = { enabled: true, projectId: 'PRJ-LOCAL-A', defaultProjectId: 'PRJ-LOCAL-A' };
        const scopedEmps = [
            { id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true, projectId: 'PRJ-LOCAL-A' },
            { id: 'emp-2', number: '001', name: 'Otro Proyecto', positions: ['pos-2'], active: true, projectId: 'PRJ-OTRO' },
            { id: 'emp-3', number: '002', name: 'Eliminado', positions: ['pos-1'], active: true, projectId: 'PRJ-LOCAL-A', deletedAt: 1700000000000 }
        ];
        const scopedPositions = [
            { id: 'pos-1', name: 'Albañil', projectId: 'PRJ-LOCAL-A' },
            { id: 'pos-2', name: 'Carpintero', projectId: 'PRJ-OTRO' }
        ];

        const { payload, summary } = buildSaPublicationPayload({
            saProjectId: 'PRJ-PRUEBAS-01',
            origenSaId: 'PRJ-LOCAL-A',
            employees: scopedEmps,
            positions: scopedPositions,
            settings: { regularHoursPerDay: 8, holidays: [] },
            scope
        });

        expect(summary.employeeCount).toBe(1);
        expect(payload.personal.employees).toEqual([
            { saEmployeeId: 'emp-1', number: '001', name: 'Ana', position: 'Albañil', paused: false }
        ]);
    });

    test('al cambiar obra desde una ya vinculada, crear obra nueva genera un ID nuevo y publica sin chocar con la existente', async () => {
        const client = { publish: jest.fn(async () => ({ personal: { insertados: 1, actualizados: 0 } })) };
        const financesClient = {
            me: jest.fn(async () => ({
                owner: { estado: 'aprobado', empresa: 'Contrutek' },
                proyectos: [{
                    sa_project_id: 'PRJ-PROD-1',
                    nombre: 'Mi obra',
                    empresa: 'Contrutek',
                    rol: 'admin',
                    origenes: ['PRJ-LOCAL-1'],
                    conteos: { empleados: 10, tarjetas: 5 }
                }]
            })),
            registerProject: jest.fn(async () => ({ creado: true })),
            publishFinances: jest.fn(async () => ({ sueldos: 1, prestamos: 0 }))
        };

        const scope = { enabled: true, projectId: 'PRJ-LOCAL-1', defaultProjectId: 'PRJ-LOCAL-1' };
        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-LOCAL-1',
            projectName: 'Contrutek',
            employees: [{ id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true, customSalary: 250, projectId: 'PRJ-LOCAL-1' }],
            positions: [{ id: 'pos-1', name: 'Albañil', hourlyRate: 200, projectId: 'PRJ-LOCAL-1' }],
            settings: { regularHoursPerDay: 8, holidays: [] },
            scope,
            client,
            financesClient
        }).open();

        await modal.loadAccountContext();
        expect(modal.linkedProject?.sa_project_id).toBe('PRJ-PROD-1');

        document.querySelector('[data-pub-change-binding]').click();
        document.querySelector('[data-pub-mode="create"]').click();

        const submitBtn = document.querySelector('[data-pub-submit]');
        expect(submitBtn.disabled).toBe(false);
        expect(document.body.textContent).toContain('1 emp.');

        await modal.handlePublish();

        expect(financesClient.registerProject).toHaveBeenCalledTimes(1);
        const registeredId = financesClient.registerProject.mock.calls[0][0].saProjectId;
        expect(registeredId).toMatch(/^PRJ-/);
        expect(registeredId).not.toBe('PRJ-PROD-1');
        expect(registeredId).not.toBe('PRJ-LOCAL-1');
        expect(client.publish).toHaveBeenCalledTimes(1);
        expect(client.publish.mock.calls[0][0].sa_project_id).toBe(registeredId);
        expect(client.publish.mock.calls[0][0].origen_sa_id).toBe(registeredId);
        modal.close();
    });

    test('muestra advertencia visible si el roster tiene error de validación en vez de fallar en silencio', () => {
        const scope = { enabled: true, projectId: 'PRJ-LOCAL-1', defaultProjectId: 'PRJ-LOCAL-1' };
        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-LOCAL-1',
            employees: [
                { id: 'emp-1', number: '001', name: 'Ana', positions: [], active: true, projectId: 'PRJ-LOCAL-1' },
                { id: 'emp-2', number: '001', name: 'Luis', positions: [], active: true, projectId: 'PRJ-LOCAL-1' }
            ],
            positions: [],
            settings: { regularHoursPerDay: 8, holidays: [] },
            scope
        }).open();

        const alert = document.querySelector('[role="alert"]');
        expect(alert).not.toBeNull();
        expect(alert.textContent).toContain('colisiona');
        modal.close();
    });

    test('SettingsDataTab, SettingsUI y app.js conectan Publicar respaldo en Supabase', () => {
        const dataTab = fs.readFileSync(path.resolve('js/modules/ui/settings/SettingsDataTab.js'), 'utf8');
        const settings = fs.readFileSync(path.resolve('js/modules/ui/SettingsUI.js'), 'utf8');
        const app = fs.readFileSync(path.resolve('js/app.js'), 'utf8');

        expect(dataTab).toContain('data-settings-action="open-supabase-publication"');
        expect(settings).toContain("'open-supabase-publication': () => window.openSupabasePublicationModal?.()");
        expect(app).toContain('window.openSupabasePublicationModal = async () =>');
        expect(app).not.toContain('projectContext.getEntityScope');
    });
});
