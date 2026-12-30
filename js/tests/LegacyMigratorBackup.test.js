import { LegacyMigrator } from '../modules/utils/LegacyMigrator.js';
import { preparePettyCashBackupForRestore } from '../modules/services/SnapshotSanitizer.js';

function backup() {
    return { data: {
        employees: [{ id: 'A', number: '1' }], positions: [],
        pettyCash: {
            projects: [{ id: 'caja', officialProjectId: 'obra' }],
            periods: [{ id: 'mes', projectId: 'caja' }],
            movements: [{ id: 'm', periodId: 'mes', amount: 75, receiptStorage: 'supabase', receiptUrl: 'receipts/m.pdf' }]
        }
    } };
}

test.each(['verified-complete', 'partial-remote'])('una ficha sin fecha conserva la caja y su cobertura %s', mode => {
    const file = backup();
    file.data.pettyCashCoverage = { mode, coveredPeriodIds: ['mes'], missingPeriodIds: mode === 'partial-remote' ? ['otro'] : [] };
    expect(LegacyMigrator.needsMigration(file)).toBe(true);
    const { data } = LegacyMigrator.migrate(file);
    expect(data.employees[0].updatedAt).toBeGreaterThan(0);
    expect(data.pettyCashCoverage).toEqual(file.data.pettyCashCoverage);
    expect(preparePettyCashBackupForRestore(data.pettyCash).pettyCash).toEqual(file.data.pettyCash);
});

test('la caja sin cobertura o incompleta no sustituye períodos de otras copias', () => {
    const file = backup();
    expect(LegacyMigrator.migrate(file).data.pettyCashCoverage.mode).toBe('local-only');
    delete file.data.pettyCash.periods;
    file.data.pettyCashCoverage = { mode: 'verified-complete' };
    const { data } = LegacyMigrator.migrate(file);
    expect(data.pettyCashCoverage.mode).toBe('local-only');
    expect(data.pettyCash.movements[0].amount).toBe(75);
});

test('un archivo antiguo sin caja no crea una caja vacía al importarlo', () => {
    const { data } = LegacyMigrator.migrate({ personal: [{ id: 'A' }] });
    expect(data).not.toHaveProperty('pettyCash');
    expect(data).not.toHaveProperty('pettyCashCoverage');
});
