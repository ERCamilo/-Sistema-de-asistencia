import { SaApiClient, SaApiError } from '../modules/services/SaApiClient.js';
import { planRevisionesImport, applyRevisionesImportPlan } from '../modules/features/attendance/RevisionesImportService.js';

describe('SaApiClient', () => {
    test('envía Authorization Bearer y acción pull_confirmed_days', async () => {
        const fetchImpl = jest.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                ok: true,
                data: { saProjectId: 'PRJ-PRUEBAS-01', filas: 1, dias: [], cierres: [] }
            })
        }));
        const client = new SaApiClient({
            endpoint: 'https://example.supabase.co/functions/v1/sa-api',
            getIdToken: async () => 'firebase-token-123',
            fetchImpl
        });

        const data = await client.pullConfirmedDays({
            saProjectId: 'PRJ-PRUEBAS-01',
            desde: '2026-12-01',
            hasta: '2026-12-14',
            since: '2026-12-10T00:00:00Z'
        });

        expect(data.saProjectId).toBe('PRJ-PRUEBAS-01');
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('https://example.supabase.co/functions/v1/sa-api');
        expect(init.method).toBe('POST');
        expect(init.headers.Authorization).toBe('Bearer firebase-token-123');
        expect(JSON.parse(init.body)).toEqual({
            action: 'pull_confirmed_days',
            sa_project_id: 'PRJ-PRUEBAS-01',
            desde: '2026-12-01',
            hasta: '2026-12-14',
            since: '2026-12-10T00:00:00Z'
        });
    });

    test('traduce errores de negocio de sa-api a SaApiError', async () => {
        const fetchImpl = jest.fn(async () => ({
            ok: false,
            status: 403,
            json: async () => ({ ok: false, error: 'NO_AUTORIZADO' })
        }));
        const client = new SaApiClient({
            endpoint: 'https://example.supabase.co/functions/v1/sa-api',
            getIdToken: async () => 'tok',
            fetchImpl
        });

        await expect(client.pullConfirmedDays({
            saProjectId: 'PRJ-1',
            desde: '2026-12-01',
            hasta: '2026-12-07'
        })).rejects.toMatchObject({
            name: 'SaApiError',
            status: 403,
            code: 'NO_AUTORIZADO'
        });
    });

    test('marca NETWORK_ERROR como retryable cuando falla fetch', async () => {
        const client = new SaApiClient({
            endpoint: 'https://example.supabase.co/functions/v1/sa-api',
            getIdToken: async () => 'tok',
            fetchImpl: async () => { throw new Error('offline'); }
        });

        await expect(client.request('me')).rejects.toMatchObject({
            name: 'SaApiError',
            code: 'NETWORK_ERROR',
            retryable: true
        });
    });
});

describe('RevisionesImportService', () => {
    const employees = [
        { id: 'emp-1', number: '001', name: 'Ana', positions: ['pos-a', 'pos-b'] },
        { id: 'emp-2', number: '002', name: 'Luis', positions: ['pos-a'] }
    ];
    const positions = [
        { id: 'pos-a', name: 'Albañil' },
        { id: 'pos-b', name: 'Carpintero' }
    ];

    test('clasifica días listos, ausencias, multipuesto, conflictos, sin cambios y cerrados', () => {
        const days = [
            // Listo con multipuesto
            {
                saEmployeeId: 'emp-1',
                fecha: '2026-12-10',
                estado: 'verificado',
                ausencia: false,
                horasNormales: 8,
                horasExtraAutorizadas: 2,
                positionHours: [
                    { positionId: 'pos-a', hours: 5, overtimeHours: 1 },
                    { positionId: 'pos-b', hours: 3, overtimeHours: 1 }
                ],
                nota: 'Turno completo'
            },
            // Ausencia explícita
            {
                saEmployeeId: 'emp-2',
                fecha: '2026-12-10',
                estado: 'rechazado',
                ausencia: true,
                horasNormales: 0,
                horasExtraAutorizadas: 0
            },
            // Conflicto con registro existente en SA
            {
                saEmployeeId: 'emp-1',
                fecha: '2026-12-11',
                estado: 'editado',
                ausencia: false,
                horasNormales: 9,
                horasExtraAutorizadas: 0
            },
            // Idéntico al registro existente -> unchanged
            {
                saEmployeeId: 'emp-2',
                fecha: '2026-12-11',
                estado: 'verificado',
                ausencia: false,
                horasNormales: 8,
                horasExtraAutorizadas: 0
            },
            // Periodo cerrado en Supabase
            {
                saEmployeeId: 'emp-1',
                fecha: '2026-12-01',
                estado: 'verificado',
                ausencia: false,
                horasNormales: 8,
                horasExtraAutorizadas: 0
            },
            // Empleado no encontrado en SA
            {
                saEmployeeId: 'emp-desconocido',
                fecha: '2026-12-10',
                estado: 'verificado',
                ausencia: false,
                horasNormales: 8,
                horasExtraAutorizadas: 0
            }
        ];

        const attendance = {
            'emp-1-2026-12-11': {
                employeeId: 'emp-1',
                date: '2026-12-11',
                present: true,
                hoursWorked: 8,
                overtimeHours: 0,
                deletedAt: null
            },
            'emp-2-2026-12-11': {
                employeeId: 'emp-2',
                date: '2026-12-11',
                present: true,
                hoursWorked: 8,
                overtimeHours: 0,
                deletedAt: null
            }
        };

        const cierres = [
            { periodKey: '2026-12-01:2026-12-07', periodStart: '2026-12-01', periodEnd: '2026-12-07', status: 'closed' }
        ];

        const plan = planRevisionesImport({
            days,
            cierres,
            employees,
            positions,
            attendance,
            overwriteExisting: false
        });

        expect(plan.toApply).toHaveLength(2);
        expect(plan.toApply[0].record).toMatchObject({
            employeeId: 'emp-1',
            date: '2026-12-10',
            present: true,
            hoursWorked: 8,
            overtimeHours: 2,
            selectedPosition: 'pos-a',
            multiPosition: true,
            notes: 'Turno completo'
        });
        expect(plan.toApply[1].record).toMatchObject({
            employeeId: 'emp-2',
            date: '2026-12-10',
            present: false,
            hoursWorked: 0,
            overtimeHours: 0,
            selectedPosition: null,
            positionHours: []
        });
        expect(plan.conflicts).toHaveLength(1);
        expect(plan.conflicts[0].key).toBe('emp-1-2026-12-11');
        expect(plan.unchanged).toHaveLength(1);
        expect(plan.blockedClosed).toHaveLength(1);
        expect(plan.unmatched).toHaveLength(1);

        // Con overwriteExisting=true, el conflicto pasa a toApply (pero el periodo cerrado sigue bloqueado)
        const planOverwrite = planRevisionesImport({
            days,
            cierres,
            employees,
            positions,
            attendance,
            overwriteExisting: true
        });
        expect(planOverwrite.toApply).toHaveLength(3);
        expect(planOverwrite.conflicts).toHaveLength(0);
        expect(planOverwrite.blockedClosed).toHaveLength(1);
    });

    test('applyRevisionesImportPlan estampa, indexa y guarda canónicamente', async () => {
        const mockState = {
            employees,
            positions,
            attendance: {}
        };
        const invalidateEmployeeStats = jest.fn();
        const buildAttendanceIndex = jest.fn();
        const saveApplicationData = jest.fn(async () => {});
        const stampAttendanceWrite = jest.fn((rec, now) => ({ ...rec, updatedAt: now }));

        const plan = planRevisionesImport({
            days: [
                {
                    saEmployeeId: 'emp-1',
                    fecha: '2026-12-12',
                    estado: 'verificado',
                    ausencia: false,
                    horasNormales: 8,
                    horasExtraAutorizadas: 1
                }
            ],
            employees,
            positions,
            attendance: mockState.attendance
        });

        const result = await applyRevisionesImportPlan(plan, {
            now: 1734000000000,
            deps: {
                state: mockState,
                stampAttendanceWrite,
                batchSetState: fn => fn(mockState),
                invalidateEmployeeStats,
                buildAttendanceIndex,
                saveApplicationData
            }
        });

        expect(result).toEqual({
            appliedCount: 1,
            writtenKeys: ['emp-1-2026-12-12'],
            touchedDates: ['2026-12-12']
        });
        expect(mockState.attendance['emp-1-2026-12-12']).toMatchObject({
            employeeId: 'emp-1',
            date: '2026-12-12',
            present: true,
            hoursWorked: 8,
            overtimeHours: 1,
            selectedPosition: 'pos-a',
            updatedAt: 1734000000000
        });
        expect(invalidateEmployeeStats).toHaveBeenCalledWith('emp-1');
        expect(buildAttendanceIndex).toHaveBeenCalledWith('2026-12-12');
        expect(saveApplicationData).toHaveBeenCalledTimes(1);
    });
});
