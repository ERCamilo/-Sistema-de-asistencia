import fs from 'fs';
import path from 'path';
import {
    findDemoCleanupCandidates,
    findUnusedCatalogCandidates,
    applyCleanupSelection
} from 'actual/features/projects/ProjectCleanupCandidates.js';

const UI_SRC = fs.readFileSync(
    path.resolve(__dirname, '../modules/features/projects/ProjectReconciliationUI.js'),
    'utf8'
);

describe('ProjectCleanupCandidates', () => {
    test('identifies demo employees, demo positions, demo leader, and demo attendance while keeping real data', () => {
        const res = findDemoCleanupCandidates({
            employees: [
                { id: 'emp-002', name: 'Carlos López', positions: ['pos-albanil'] },
                { id: 'EMP-REAL', name: 'Ana Real', positions: ['pos-real'] }
            ],
            positions: [
                { id: 'pos-albanil', name: 'Albañil' },
                { id: 'pos-carpintero', name: 'Carpintero' },
                { id: 'pos-real', name: 'Maestro' }
            ],
            leaders: [
                { id: 'lead-001', name: 'Ing. Roberto García' },
                { id: 'lead-real', name: 'Líder Real' }
            ],
            attendance: {
                'emp-002-2026-12-01': { employeeId: 'emp-002', date: '2026-12-01' },
                'EMP-REAL-2026-12-01': { employeeId: 'EMP-REAL', date: '2026-12-01', positionId: 'pos-real' }
            },
            payrollClosures: []
        });

        expect(res.employees.map((e) => e.id)).toEqual(['emp-002']);
        expect(res.positions.map((p) => p.id)).toEqual(['pos-albanil', 'pos-carpintero']);
        expect(res.leaders.map((l) => l.id)).toEqual(['lead-001']);
        expect(res.attendanceKeys).toEqual(['emp-002-2026-12-01']);
        expect(res.protectedCount).toBe(0);
    });

    test('protects demo items referenced by payrollClosures or real employees', () => {
        const res = findDemoCleanupCandidates({
            employees: [
                { id: 'emp-001', name: 'Juan Pérez' },
                { id: 'EMP-REAL', name: 'Ana Real', positions: ['pos-albanil'], leaderId: 'lead-001' }
            ],
            positions: [{ id: 'pos-albanil', name: 'Albañil' }],
            leaders: [{ id: 'lead-001', name: 'Ing. Roberto García' }],
            attendance: {},
            payrollClosures: [{ id: 'CL-1', rows: [{ employeeId: 'emp-001' }] }]
        });

        expect(res.employees).toEqual([]);
        expect(res.positions).toEqual([]);
        expect(res.leaders).toEqual([]);
        expect(res.protectedCount).toBe(3);
    });

    test('findUnusedCatalogCandidates finds only positions and leaders with zero references anywhere', () => {
        const res = findUnusedCatalogCandidates({
            employees: [
                { id: 'E1', positions: ['p-emp'], leaderId: 'l-emp' }
            ],
            positions: [
                { id: 'p-emp', name: 'En empleado' },
                { id: 'p-att', name: 'En asistencia' },
                { id: 'p-cls', name: 'En cierre' },
                { id: 'p-free', name: 'Libre' },
                { id: 'p-ldr', name: 'En líder' }
            ],
            leaders: [
                { id: 'l-emp', name: 'En empleado' },
                { id: 'l-free', name: 'Libre' },
                { id: 'l-link', name: 'Con puesto', positions: ['p-ldr'] }
            ],
            attendance: {
                'E1-2026-12-01': { employeeId: 'E1', positionHours: [{ positionId: 'p-att', hours: 8 }] }
            },
            payrollClosures: [
                { id: 'CL-1', rows: [{ employeeId: 'E1', positionId: 'p-cls' }] }
            ]
        });

        expect(res.unusedPositions.map((p) => p.id)).toEqual(['p-free']);
        expect(res.unusedLeaders.map((l) => l.id)).toEqual(['l-free']);
    });

    test('applyCleanupSelection deletes only requested store keys', async () => {
        const calls = [];
        const fakeDb = {
            init: async () => {},
            delete: async (store, key) => { calls.push([store, key]); }
        };
        const deleted = await applyCleanupSelection({
            db: fakeDb,
            employeeIds: ['emp-002'],
            attendanceKeys: ['emp-002-2026-12-01'],
            positionIds: ['aad'],
            leaderIds: ['lead-001']
        });

        expect(deleted).toEqual({ employees: 1, attendance: 1, positions: 1, leaders: 1 });
        expect(calls).toEqual([
            ['employees', 'emp-002'],
            ['attendance', 'emp-002-2026-12-01'],
            ['positions', 'aad'],
            ['leaders', 'lead-001']
        ]);
    });

    test('ProjectReconciliationUI wires both cleanup buttons and handlers', () => {
        expect(UI_SRC).toMatch(/data-r07-action="cleanup-demo-data"/);
        expect(UI_SRC).toMatch(/data-r07-action="cleanup-unused-catalog"/);
        expect(UI_SRC).toMatch(/action === 'cleanup-demo-data'/);
        expect(UI_SRC).toMatch(/action === 'cleanup-unused-catalog'/);
    });
});
