import { state, stateManager } from '../modules/core/AppState.js';
import { daysOf, canConfirm } from '../modules/features/attendance/RevisionesWorkspace.js';
import { SaApiClient, SaApiError } from '../modules/services/SaApiClient.js';
import { planRevisionesImport, applyRevisionesImportPlan } from '../modules/features/attendance/RevisionesImportService.js';
import { Attendance } from '../modules/features/attendance/Attendance.js';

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

        // Solo la jornada elegida puede usar un puesto explícito.
        const planOverwrite = planRevisionesImport({
            days,
            cierres,
            employees,
            positions,
            attendance,
            decisions: new Map([['emp-1-2026-12-11', { action: 'remote', positionId: 'pos-a' }]])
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
        const saveApplicationData = jest.fn(async () => ({ localOk: true }));
        const stampAttendanceWrite = jest.fn((rec, now) => ({ ...rec, updatedAt: now }));

        const plan = planRevisionesImport({
            days: [
                {
                    saEmployeeId: 'emp-1',
                    fecha: '2026-12-12',
                    estado: 'verificado',
                    ausencia: false,
                    horasNormales: 8,
                    horasExtraAutorizadas: 1,
                    positionHours: [{ positionId: 'pos-a', hours: 8, overtimeHours: 1 }]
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

describe('Conciliación de la obra activa', () => {
    const scope = { enabled: true, defaultProjectId: 'local', projectId: 'local' };
    const date = '2026-12-10';
    const key = 'a-' + date;
    const split = positionId => ({ positionId, hours: 8, overtimeHours: 0 });
    const day = { saEmployeeId: 'servidor', origenEmployeeId: 'a', fecha: date,
        estado: 'verificado', horasNormales: 8, horasExtra: 1, horasExtraAutorizadas: 0,
        positionHours: [split('p2')] };
    const data = () => ({
        employees: [{ id: 'a', name: 'Ana', positions: ['p1','p2'] }, { id: 'b', name: 'Beto', positions: ['p1'] },
            { id: 'c', name: 'Carmen', positions: ['p2'], projectId: 'otra' }],
        positions: [{ id: 'p1', name: 'Pintura' }, { id: 'p2', name: 'Electricidad' }],
        attendance: { [key]: { employeeId: 'a', date, projectId: 'local', present: true, selectedPosition: 'p1',
            hoursWorked: 8, overtimeHours: 0, positionHours: [split('p1')], notes: 'Revisar', noteCard: { title: 'Informe' } } },
        scope, localClosures: [], days: [day]
    });
    const useRemote = new Map([[key,{action:'remote'}]]);

    test('una nota aislada conserva el historial de puestos y queda guardada una sola vez', async () => {
        const args = data();
        const original = args.attendance[key];
        original.positionAssignments = [{ positionId: 'p1', rate: 75 }];
        args.days = [{ ...day, positionHours: [split('p1')], nota: 'Revisar | Validada' }];
        const plan = planRevisionesImport(args);
        await applyRevisionesImportPlan(plan, { now: 1234, deps: {
            state: args, batchSetState: fn => fn(), invalidateEmployeeStats: jest.fn(),
            buildAttendanceIndex: jest.fn(), saveApplicationData: async () => ({ localOk:true })
        } });
        expect(args.attendance[key]).toEqual({ ...original, notes: 'Revisar\n* Nota-1: Validada',
            updatedAt: 1234, noteUpdatedAt: 1234, deletedAt: null });
        expect(planRevisionesImport(args).unchanged).toHaveLength(1);
    });

    test.each([
        ['remote', 'p1', 7, 0], ['remote', 'p1', 9, 0], ['manual', 'p1', 8, 1],
        ['manual', 'otro', 5, 0], ['manual', 'p1', 25, 0], ['manual', 'p1', -1, 0]
    ])('rechaza un reparto inválido de %s en %s con %s normales y %s extra', (action, positionId, hours, overtimeHours) => {
        const args = data();
        args.days = [{ ...day, positionHours: null }];
        args.decisions = new Map([[key, { action, parts: [{ positionId, hours, overtimeHours }] }]]);
        expect(planRevisionesImport(args)).toMatchObject({ toApply: [], conflicts: [{ key }] });
    });

    test('el puesto elegido se recuerda al recargar solo para la misma revisión sin reparto', () => {
        const input = data();
        const reviewed = { ...day, positionHours: null, decididoEn: '2026-12-10T21:04:00Z',
            puestosMini: [{ id: 'p2', name: 'Electricidad' }] };
        const args = { ...input, reviewProjectId: 'destino', days: [reviewed] };
        const decisions = new Map([[key, { action: 'remote', positionId: 'p2' }]]);
        const chosen = planRevisionesImport({ ...args, decisions }).toApply[0].record;
        const saved = Attendance.fromJSON(chosen).toJSON();
        expect(saved.positionReviewKey).toBeTruthy();
        args.attendance[key] = saved;
        expect(planRevisionesImport(args)).toMatchObject({ unchanged: [{ key }], conflicts: [], toApply: [] });
        for (const change of [
            { decididoEn: '2026-12-10T21:06:00Z' }, { decididoEn: undefined }, { horasNormales: 6 },
            { saEmployeeId: 'otra' }, { puestosMini: [{ id: 'p1', name: 'Pintura' }] },
            { positionHours: [split('p1')] }, { positionHours: [split('puesto-ajeno')] }
        ]) {
            expect(planRevisionesImport({ ...args, days: [{ ...reviewed, ...change }] }))
                .toMatchObject({ conflicts: [{ key }], unchanged: [], toApply: [] });
        }
        expect(planRevisionesImport({ ...args, reviewProjectId: 'otro' }).conflicts).toHaveLength(1);
        for (const edit of [{ selectedPosition: 'p1' }, { hoursWorked: 5 }, { positionHours: [split('p1')] }, { deletedAt: 1 }]) {
            expect(planRevisionesImport({ ...args, attendance: { [key]: { ...saved, ...edit } } }).conflicts).toHaveLength(1);
        }
        args.employees[0].positions = ['p1'];
        expect(planRevisionesImport(args).conflicts).toHaveLength(1);
    });

    test('mismas horas en otro puesto, alias recordado y decisión por jornada', () => {
        const args = data();
        expect(planRevisionesImport(args)).toMatchObject({ conflicts: [{ key }], toApply: [] });
        expect(planRevisionesImport({ ...args, decisions: new Map([[key,{ action: 'local' }]]) }))
            .toMatchObject({ kept: [{ key }], toApply: [], conflicts: [] });
        args.days = [{ ...day, nota: 'Nota revisada' }];
        const plan = planRevisionesImport({ ...args, decisions: useRemote });
        expect(plan.toApply[0].record).toMatchObject({ employeeId: 'a', projectId: 'local', selectedPosition: 'p2',
            hoursWorked: 8, overtimeHours: 0, notes: 'Revisar\n* Nota-1: Nota revisada', noteCard: { title: 'Informe' } });
        args.attendance[key] = plan.toApply[0].record;
        expect(planRevisionesImport(args).unchanged).toHaveLength(1);
    });

    test.each([null, [split('inexistente')], [{ ...split('p2'), hours: 7 }], [split('p1'),split('p1')]])(
        'un reparto ambiguo o incorrecto requiere elegir un puesto asignado (%j)', positionHours => {
            const args = { ...data(), days: [{ ...day, positionHours }], attendance: {} };
            for (const positionId of [undefined, 'ajeno']) {
                const plan = planRevisionesImport({ ...args, decisions: new Map([[key,{action:'remote',positionId}]]) });
                expect(plan.conflicts[0].needsPosition).toBe(true);
                expect(plan.toApply).toHaveLength(0);
            }
            const plan = planRevisionesImport({ ...args, decisions: new Map([[key,{action:'remote',positionId:'p1'}]]) });
            expect(plan.toApply[0].record.positionHours).toEqual([split('p1')]);
        });

    test('Mini en un puesto diferente al único asignado en SA necesita una decisión aunque coincidan las horas', () => {
        const args = { ...data(), days: [{ ...day, origenEmployeeId: 'b', positionHours: null, puestosMini: [{ id: 'p2' }] }] };
        expect(planRevisionesImport(args)).toMatchObject({ toApply: [], conflicts: [{ needsPosition: true }] });
    });

    test('excluye pendientes, rechazadas sin ausencia y horas no aprobadas o inválidas', () => {
        for (const change of [{estado:'pendiente'}, {estado:'rechazado'}, {horasNormales:-1},
            {horasExtraAutorizadas:1, extraAutorizada:false}, {horasNormales:24, horasExtraAutorizadas:1},
            {fecha:'2026-02-30'}, {ausencia:true}]) {
            const result = planRevisionesImport({ ...data(), days: [{ ...day, ...change }], decisions: useRemote });
            expect(result.toApply).toHaveLength(0);
            expect(result.skippedRejected).toHaveLength(1);
        }
    });

    test('una ficha de otra obra, una clave ocupada, un duplicado y un cierre no pueden reemplazar una jornada', () => {
        const args = data();
        expect(planRevisionesImport({ ...args, days: [{ ...day, origenEmployeeId: 'c' }] }).unmatched).toHaveLength(1);
        expect(() => planRevisionesImport({ ...args, days: [day, day] })).toThrow('dos registros');
        args.attendance[key].projectId = 'otra';
        expect(planRevisionesImport({ ...args, decisions: useRemote }).unmatched).toHaveLength(1);
        args.localClosures.push({ periodStart: date, periodEnd: date, status: 'closed' });
        expect(planRevisionesImport({ ...args, decisions: useRemote }).blockedClosed).toHaveLength(1);
    });

    test('si falla el guardado, restaura el registro anterior y elimina las altas de varias fechas', async () => {
        const args = data();
        const original = args.attendance[key];
        args.days.push({ ...day, fecha: '2026-12-11' });
        const plan = planRevisionesImport({ ...args, decisions: useRemote });
        const saveApplicationData = jest.fn(async () => ({ localOk: false }));
        const deps = { state: args, batchSetState: cb => cb(), invalidateEmployeeStats: jest.fn(),
            buildAttendanceIndex: jest.fn(), saveApplicationData };
        await expect(applyRevisionesImportPlan(plan, { deps })).rejects.toThrow('guardar');
        expect(saveApplicationData).toHaveBeenCalledWith(expect.objectContaining({
            dateKeys: [date,'2026-12-11'], attendanceScope: scope, immediate: true, requireLocalSuccess: true
        }));
        expect(args.attendance).toEqual({ [key]: original });
        args.attendance[key].hoursWorked = 5;
        await expect(applyRevisionesImportPlan(plan, { deps })).rejects.toThrow('cambió');
        expect(saveApplicationData).toHaveBeenCalledTimes(1);
    });
});

test('un fallo de guardado con AppState no deja horas en memoria como si ya se hubieran importado', async () => {
    const original = stateManager.getState().attendance;
    const fecha = '2026-12-04';
    const key = 'a-' + fecha;
    const before = { present:true, hoursWorked:0, overtimeHours:0 };
    const day = { fecha, saEmployeeId:'a', horasNormales:8, horasExtraAutorizadas:0, horasExtraSinAutorizar:3, estado:'verificado' };
    stateManager.batchSetState(raw => { raw.attendance = { [key]:before }; });
    try {
        const args = { employees:[{id:'a',positions:['p']}], positions:[{id:'p',name:'P'}],
            attendance:state.attendance, combineExtras:true, days:[day, { ...day, saEmployeeId:'b' },
                { ...day, fecha:'2026-12-05' }, { ...day, fecha:'2026-12-06' }] };
        const plan = planRevisionesImport(args);
        expect(plan.unmatched).toHaveLength(1);
        expect(plan.toApply).toHaveLength(3);
        expect(plan.toApply[0].record).toMatchObject({hoursWorked:8, overtimeHours:0});
        expect(canConfirm(daysOf([{item:plan.toApply[0],group:'toApply'}, {item:plan.unmatched[0],group:'unmatched'}])[0])).toBe(false);
        const deps = { invalidateEmployeeStats:jest.fn(), buildAttendanceIndex:jest.fn(),
            saveApplicationData:jest.fn(async () => {
                state.attendance['a-2026-12-06'].notes = 'Edición posterior';
                return { localOk:false };
            }) };
        await expect(applyRevisionesImportPlan(plan, {deps})).rejects.toThrow('guardar');
        expect(deps.saveApplicationData).toHaveBeenCalledTimes(1);
        expect(state.attendance[key]).toEqual(before);
        expect(state.attendance['a-2026-12-05']).toBeUndefined();
        expect(state.attendance['a-2026-12-06'].notes).toBe('Edición posterior');
        expect(planRevisionesImport(args).toApply.map(r => r.key)).toEqual([key,'a-2026-12-05']);
    } finally {
        stateManager.batchSetState(raw => { raw.attendance = original; });
    }
});
