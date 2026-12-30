import fs from 'fs';
import path from 'path';
import {
    buildSaPublicationPayload,
    buildSaFinancesPayload,
    buildSaStructure,
    SaPublicationClient
} from '../modules/services/SaPublicationService.js';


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
                { saEmployeeId: 'emp-1', number: '001', name: 'Ana', position: 'Albañil', positions: [{ id: 'pos-1', name: 'Albañil' }], paused: false },
                { saEmployeeId: 'emp-2', number: '002', name: 'Luis', position: 'Albañil', positions: [{ id: 'pos-1', name: 'Albañil' }], paused: true }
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
            { saEmployeeId: 'emp-1', number: '001', name: 'Ana', position: 'Albañil', positions: [{ id: 'pos-1', name: 'Albañil' }], paused: false }
        ]);
    });

    test('Conexiones está en General y las copias JSON siguen disponibles desde Datos', () => {
        const general = fs.readFileSync(path.resolve('js/modules/ui/settings/SettingsGeneralTab.js'), 'utf8');
        const dataTab = fs.readFileSync(path.resolve('js/modules/ui/settings/SettingsDataTab.js'), 'utf8');
        const settings = fs.readFileSync(path.resolve('js/modules/ui/SettingsUI.js'), 'utf8');
        const app = fs.readFileSync(path.resolve('js/app.js'), 'utf8');

        expect(general).toContain('data-settings-action="open-supabase-publication"');
        expect(general).toContain('data-settings-action="receive-confirmed-days"');
        expect(dataTab).toContain('data-settings-action="private-backups"');
        expect(dataTab).not.toContain('data-settings-action="open-supabase-publication"');
        expect(settings).toContain("'open-supabase-publication': () => window.openSupabasePublicationModal?.()");
        expect(app).toContain('window.openSupabasePublicationModal = async () =>');
        expect(app).not.toContain('projectContext.getEntityScope');
    });
});

describe('Datos de la obra activa', () => {
    const scope = { enabled: true, projectId: 'local', defaultProjectId: 'otro' };
    const data = {
        scope, saProjectId: 'destino', origenSaId: 'local', settings: { regularHoursPerDay: 7.5 },
        employees: [{ id: 'a', name: 'Ada', number: '01', projectId: 'local', positions: ['p', 'q'],
            positionSalaries: { p: 225 }, customWorkingDays: { p: [2, 3] },
            positionAssignments: { q: { workLeaderId: 'a1', payerLeaderId: 'a2', isLoanPosition: true } },
            loans: [{ id: 'l', status: 'active', principal: 200, interestRate: 5, concept: 'Anticipo privado', startDate: '2026-04-02' }]
        }, { id: 'b', name: 'Fuera', projectId: 'otro', positions: ['r'], customSalary: 9000 }],
        leaders: [{ id: 'a1', name: 'Líder A', projectId: 'local' }, { id: 'a2', name: 'Líder B', projectId: 'local' },
            { id: 'b', name: 'Fuera', projectId: 'otro' }],
        positions: [{ id: 'p', name: 'Uno', projectId: 'local', leaderId: 'a1', hourlyRate: 100 },
            { id: 'q', name: 'Dos', projectId: 'local', workingDays: [1,2,3], hourlyRate: 150 },
            { id: 'r', name: 'Fuera', projectId: 'otro', hourlyRate: 4000 }]
    };
    test('publica varios puestos, líder responsable y pagador sin mezclar finanzas ni obras', () => {
        const { payload: { personal } } = buildSaPublicationPayload(data);
        expect(personal.employees[0].positions).toEqual([{ id: 'p', name: 'Uno' }, { id: 'q', name: 'Dos' }]);
        const catalog = buildSaStructure(data);
        expect(catalog.lideres).toHaveLength(2);
        expect(catalog.asignaciones).toMatchObject([
            { workLeaderId: 'a1', payerLeaderId: 'a1', workingDays: [2,3] },
            { workLeaderId: 'a1', payerLeaderId: 'a2', workingDays: [1,2,3], isLoanPosition: true }
        ]);
        expect(JSON.stringify({ personal, catalog })).not.toMatch(/Fuera|salary|Salari|225|Anticipo|prestamos|loans/);
        const { payload } = buildSaFinancesPayload(data);
        expect(payload.sueldos).toHaveLength(1);
        expect(payload.sueldos[0].tarifasPuestos).toMatchObject([
            { puestoId: 'p', tarifaHora: 225, tarifaDiaria: 1687.5 }, { puestoId: 'q', tarifaHora: 150, tarifaDiaria: 1125 }
        ]);
        expect(payload.prestamos[0]).toMatchObject({ nota: 'Anticipo privado', saldoCapital: 200, saldoInteres: 10 });
    });
    test('limita el catálogo y falla si se cruza un puesto de otra obra', () => {
        const bad = { ...data, employees: [{ ...data.employees[0], positions: ['p', 'r'] }] };
        expect(() => buildSaPublicationPayload(bad)).toThrow(/obra activa/);
        expect(() => buildSaFinancesPayload(bad)).toThrow(/obra activa/);
        expect(() => buildSaStructure({ ...data, leaders: [] })).toThrow(/líder/);
        expect(() => buildSaFinancesPayload({ ...data, origenSaId: 'otro' })).toThrow(/obra/);
    });
});

test('si se reabre y cierra otra vez un período se publica su versión vigente en cualquier orden', () => {
    const first = { projectId: 'obra', periodStart: '2026-08-01', periodEnd: '2026-08-14',
        status: 'voided', closedAt: '2026-08-14T16:00:00.000Z' };
    const next = { ...first, status: 'closed', closedAt: '2026-08-15T16:00:00.000Z' };
    for (const payrollClosures of [[first,next], [next,first]]) {
        const { payload } = buildSaPublicationPayload({ saProjectId: 'obra', payrollClosures,
            includePersonal: false, includeCalendar: false, includeClosures: true });
        expect(payload.cierres).toEqual([{ periodKey: '2026-08-01:2026-08-14', periodStart: first.periodStart,
            periodEnd: first.periodEnd, status: 'closed', closedAt: next.closedAt }]);
    }
});
