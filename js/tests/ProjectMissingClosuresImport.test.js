import fs from 'fs';
import path from 'path';
import {
    findMissingClosuresFromBackup,
    importMissingClosuresOnly
} from 'actual/features/projects/ProjectMissingClosuresImport.js';

const UI_SRC = fs.readFileSync(
    path.resolve(__dirname, '../modules/features/projects/ProjectReconciliationUI.js'),
    'utf8'
);

function makeClosure(id, overrides = {}) {
    return {
        id,
        fingerprint: `fp-${id}`,
        schemaVersion: 2,
        projectId: 'PRJ-mu1p73r3-iu8a',
        status: 'closed',
        periodStart: '2026-10-02',
        periodEnd: '2026-10-22',
        closedAt: 1000,
        updatedAt: 1000,
        rows: [{ employeeId: 'E1' }],
        totals: { gross: 1000, bonuses: 0, deductions: 0, loans: 0, net: 1000 },
        ...overrides
    };
}

describe('ProjectMissingClosuresImport', () => {
    test('returns only closures absent from local storage without mutating existing ones', () => {
        const existing = [makeClosure('CL-1')];
        const backupData = {
            version: '1.0.0',
            data: {
                payrollClosures: [makeClosure('CL-1'), makeClosure('CL-2'), makeClosure('CL-3')]
            }
        };
        const res = findMissingClosuresFromBackup({ backupData, existingClosures: existing });
        expect(res.totalInBackup).toBe(3);
        expect(res.skippedCount).toBe(1);
        expect(res.missingClosures.map((c) => c.id)).toEqual(['CL-2', 'CL-3']);
    });

    test('returns empty result cleanly when backup has no payrollClosures field', () => {
        const res = findMissingClosuresFromBackup({ backupData: { data: {} }, existingClosures: [] });
        expect(res).toEqual({ missingClosures: [], skippedCount: 0, totalInBackup: 0 });
    });

    test('rejects invalid/incomplete closure records via payrollClosureRestoreOptions', () => {
        const backupData = { data: { payrollClosures: [{ id: 'BAD' }] } };
        expect(() => findMissingClosuresFromBackup({ backupData, existingClosures: [] })).toThrow(/incompleto/i);
    });

    test('importMissingClosuresOnly inserts only absent IDs and skips concurrent duplicates', async () => {
        const store = new Map([['CL-1', makeClosure('CL-1', { totals: { net: 500 } })]]);
        const updated = [];
        const fakeDb = {
            init: async () => {},
            getAll: async (name) => {
                expect(name).toBe('payrollClosures');
                return [...store.values()];
            },
            update: async (name, value) => {
                expect(name).toBe('payrollClosures');
                updated.push(value.id);
                store.set(value.id, value);
            }
        };

        const result = await importMissingClosuresOnly({
            db: fakeDb,
            closuresToImport: [makeClosure('CL-1'), makeClosure('CL-2')]
        });

        expect(result.importedCount).toBe(1);
        expect(result.skippedCount).toBe(1);
        expect(result.importedIds).toEqual(['CL-2']);
        expect(updated).toEqual(['CL-2']);
        expect(store.get('CL-1').totals.net).toBe(500);
    });

    test('ProjectReconciliationUI wires the import-missing-closures button and action', () => {
        expect(UI_SRC).toMatch(/data-r07-action="import-missing-closures"/);
        expect(UI_SRC).toMatch(/action === 'import-missing-closures'/);
        expect(UI_SRC).toMatch(/decodeBackupFileBytes\(/);
        expect(UI_SRC).toMatch(/importMissingClosuresOnly\(/);
        expect(UI_SRC).toMatch(/refreshProjectReconciliationSnapshot\(/);
    });
});
