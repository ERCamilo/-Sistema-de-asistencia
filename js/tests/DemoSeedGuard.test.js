import fs from 'fs';
import path from 'path';
import {
    DEMO_EMPLOYEE_IDS,
    isDemoEmployeeId,
    assertSafeToLoadDemoData
} from 'actual/data/DemoSeed.js';

const PERSISTENCE_SRC = fs.readFileSync(
    path.resolve(__dirname, '../modules/services/PersistenceService.js'),
    'utf8'
);

describe('DemoSeed anti-mix guard', () => {
    test('identifies canonical demo and conflict employee IDs', () => {
        for (const id of DEMO_EMPLOYEE_IDS) {
            expect(isDemoEmployeeId(id)).toBe(true);
        }
        expect(isDemoEmployeeId('emp-conflict-001')).toBe(true);
        expect(isDemoEmployeeId('EMP1769317074330')).toBe(false);
        expect(isDemoEmployeeId('1e3028c2-16aa-4ff3-bbd4-4fef0a60541b')).toBe(false);
    });

    test('allows loading demo on a clean device or when only demo employees exist', () => {
        expect(assertSafeToLoadDemoData({
            hasSession: false,
            existingEmployees: [],
            existingProjects: []
        })).toBe(true);

        expect(assertSafeToLoadDemoData({
            hasSession: false,
            existingEmployees: [{ id: 'emp-001' }, { id: 'emp-002' }],
            existingProjects: []
        })).toBe(true);
    });

    test('blocks loading demo when there is an active Google/Firebase session', () => {
        expect(() => assertSafeToLoadDemoData({
            hasSession: true,
            existingEmployees: [],
            existingProjects: []
        })).toThrow(/sesión iniciada/i);
    });

    test('blocks loading demo when real projects already exist', () => {
        expect(() => assertSafeToLoadDemoData({
            hasSession: false,
            existingEmployees: [],
            existingProjects: [{ id: 'PRJ-mu1p73r3-iu8a', name: 'NAVE M' }]
        })).toThrow(/existen obras/i);
    });

    test('blocks loading demo when real non-demo employees already exist', () => {
        expect(() => assertSafeToLoadDemoData({
            hasSession: false,
            existingEmployees: [{ id: 'emp-001' }, { id: 'EMP1769317074330' }],
            existingProjects: []
        })).toThrow(/empleados reales/i);
    });

    test('PersistenceService.loadDemoDataIntoDB enforces assertSafeToLoadDemoData before saveState', () => {
        const start = PERSISTENCE_SRC.indexOf('export async function loadDemoDataIntoDB(');
        const end = PERSISTENCE_SRC.indexOf('export const TOMBSTONE_RETENTION_MS', start);
        const block = PERSISTENCE_SRC.slice(start, end);
        expect(block).toMatch(/assertSafeToLoadDemoData\(/);
        expect(block.indexOf('assertSafeToLoadDemoData(')).toBeLessThan(block.indexOf('indexedDBService.saveState('));
    });
});
