import fs from 'fs';
import path from 'path';
import { buildSaPublicationPayload, SaPublicationClient } from '../modules/services/SaPublicationService.js';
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
});

describe('SaPublicationModal y cableado en Ajustes', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    test('publica el respaldo y muestra confirmación', async () => {
        const client = {
            publish: jest.fn(async () => ({ personal: { insertados: 1, actualizados: 2 } }))
        };
        const notify = jest.fn();

        const modal = new SaPublicationModal({
            saProjectId: 'PRJ-PRUEBAS-01',
            employees: [{ id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-1'], active: true }],
            positions: [{ id: 'pos-1', name: 'Albañil' }],
            settings: { regularHoursPerDay: 8, holidays: [] },
            client,
            notify
        }).open();

        await modal.handlePublish();

        expect(client.publish).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalled();
        expect(document.querySelector('[role="status"]').textContent).toContain('Respaldo publicado correctamente');
        modal.close();
    });

    test('SettingsDataTab, SettingsUI y app.js conectan Publicar respaldo en Supabase', () => {
        const dataTab = fs.readFileSync(path.resolve('js/modules/ui/settings/SettingsDataTab.js'), 'utf8');
        const settings = fs.readFileSync(path.resolve('js/modules/ui/SettingsUI.js'), 'utf8');
        const app = fs.readFileSync(path.resolve('js/app.js'), 'utf8');

        expect(dataTab).toContain('data-settings-action="open-supabase-publication"');
        expect(settings).toContain("'open-supabase-publication': () => window.openSupabasePublicationModal?.()");
        expect(app).toContain('window.openSupabasePublicationModal = async () =>');
    });
});
