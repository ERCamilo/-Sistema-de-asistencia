import fs from 'fs';
import path from 'path';
import {
    buildUnifiedBackupSnapshot,
    formatUnifiedBackupFilename,
    BackupIncompleteError,
    UNIFIED_BACKUP_VERSION
} from 'actual/services/UnifiedBackupBuilder.js';

const APP_SRC = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');

function makeState() {
    return {
        settings: { companyName: 'Constructora Norte' },
        positions: [{ id: 'POS-1', name: 'Albañil', projectId: 'PRJ-A' }],
        employees: [
            { id: 'E-1', name: 'Ana', projectId: 'PRJ-A' },
            { id: 'E-2', name: 'Luis', projectId: 'PRJ-B' }
        ],
        leaders: [{ id: 'L-1', name: 'Carlos', projectId: 'PRJ-A' }],
        attendance: {
            'E-1-2026-12-01': { employeeId: 'E-1', date: '2026-12-01', projectId: 'PRJ-A' },
            'E-2-2026-12-01': { employeeId: 'E-2', date: '2026-12-01', projectId: 'PRJ-B' }
        },
        tempAssignments: [{ id: 'TA-1', employeeId: 'E-1' }],
        dayHoursConfig: { '2026-12-01': { regularHours: 8 } }
    };
}

function makePettyCash() {
    return {
        projects: [{ id: 'PC-1', officialProjectId: 'PRJ-A' }],
        periods: [{ id: 'PER-1', status: 'open' }],
        movements: [{ id: 'MOV-1', amount: 150 }],
        uiDraft: { secret: 'must-be-stripped' }
    };
}

function sanitizePetty(raw) {
    return {
        projects: raw.projects,
        periods: raw.periods,
        movements: raw.movements
    };
}

describe('UnifiedBackupBuilder (Issue #348)', () => {
    const fixedDate = '2026-12-23T04:45:00.000Z';

    test('builds a complete snapshot with closures, pettyCash, tempAssignments, dayHoursConfig and project surface', async () => {
        const result = await buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            source: 'exportData',
            readPayrollClosures: async () => [{ id: 'CL-1', projectId: 'PRJ-A' }],
            readPettyCash: async () => makePettyCash(),
            sanitizePettyCash: sanitizePetty,
            attachPettyCashCoverage: (exp, pc) => {
                if (pc) exp.data.pettyCashCoverage = { mode: 'verified-complete' };
            },
            attachProjectBackup: async (exp) => {
                exp.data.projects = [
                    { id: 'PRJ-A', name: 'Obra A' },
                    { id: 'PRJ-B', name: 'Obra B' }
                ];
                exp.data.projectPayrollConfigs = [{ projectId: 'PRJ-A', regularHoursPerDay: 8 }];
                exp.data.projectBackup = { version: 1, projectsEnabled: true, projectIds: ['PRJ-A', 'PRJ-B'] };
            }
        });

        expect(result.mode).toBe('complete');
        expect(result.failures).toEqual([]);
        expect(result.exportData.version).toBe(UNIFIED_BACKUP_VERSION);
        expect(result.exportData.exportDate).toBe(fixedDate);
        expect(result.exportData.companyName).toBe('Constructora Norte');
        expect(result.exportData.data.payrollClosures).toHaveLength(1);
        expect(result.exportData.data.pettyCash.uiDraft).toBeUndefined();
        expect(result.exportData.data.tempAssignments).toHaveLength(1);
        expect(result.exportData.data.dayHoursConfig['2026-12-01']).toEqual({ regularHours: 8 });
        expect(result.exportData.data.projects).toHaveLength(2);
        expect(result.exportData.data.projectPayrollConfigs).toHaveLength(1);
        expect(result.exportData.data.projectBackup.projectsEnabled).toBe(true);
        expect(result.manifest.mode).toBe('complete');
        expect(result.manifest.counts).toMatchObject({
            employees: 2,
            positions: 1,
            leaders: 1,
            attendance: 2,
            payrollClosures: 1,
            tempAssignments: 1,
            dayHoursConfig: 1,
            pettyCashProjects: 1,
            pettyCashPeriods: 1,
            pettyCashMovements: 1,
            projects: 2,
            projectPayrollConfigs: 1
        });
    });

    test('produces identical data payload for exportData and downloadBackupNow sources', async () => {
        const baseOpts = {
            state: makeState(),
            exportedAt: fixedDate,
            readPayrollClosures: async () => [{ id: 'CL-1' }],
            readPettyCash: async () => makePettyCash(),
            sanitizePettyCash: sanitizePetty
        };

        const fromExport = await buildUnifiedBackupSnapshot({ ...baseOpts, source: 'exportData' });
        const fromDownload = await buildUnifiedBackupSnapshot({ ...baseOpts, source: 'downloadBackupNow' });

        expect(fromExport.exportData.data).toEqual(fromDownload.exportData.data);
        expect(fromExport.manifest.counts).toEqual(fromDownload.manifest.counts);
    });

    test('keeps project surface keys absent when attachProjectBackup is a no-op (Multiobra OFF)', async () => {
        const result = await buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            readPayrollClosures: async () => [],
            readPettyCash: async () => makePettyCash(),
            sanitizePettyCash: sanitizePetty,
            attachProjectBackup: async () => { /* OFF */ }
        });

        expect(result.exportData.data.projects).toBeUndefined();
        expect(result.exportData.data.projectPayrollConfigs).toBeUndefined();
        expect(result.exportData.data.projectBackup).toBeUndefined();
        expect(result.manifest.mode).toBe('complete');
    });

    test('throws BackupIncompleteError by default when pettyCash read fails', async () => {
        await expect(buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            readPayrollClosures: async () => [],
            readPettyCash: async () => { throw new Error('IDB pettyCash locked'); }
        })).rejects.toMatchObject({
            name: 'BackupIncompleteError',
            code: 'BACKUP_INCOMPLETE',
            failures: [{ store: 'pettyCash', message: 'IDB pettyCash locked' }]
        });
    });

    test('throws BackupIncompleteError by default when projectBackup read fails', async () => {
        await expect(buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            readPayrollClosures: async () => [],
            attachProjectBackup: async () => { throw new Error('projects store unreadable'); }
        })).rejects.toThrow(BackupIncompleteError);
    });

    test('rejects when payrollClosures read fails even with allowPartial: true', async () => {
        await expect(buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            allowPartial: true,
            readPayrollClosures: async () => { throw new Error('closures offline'); }
        })).rejects.toThrow('closures offline');
    });

    test('rejects invalid non-array payrollClosures response', async () => {
        await expect(buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            allowPartial: true,
            readPayrollClosures: async () => null
        })).rejects.toThrow(BackupIncompleteError);
    });

    test('explicit allowPartial: true marks manifest as partial and records failures', async () => {
        const result = await buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            allowPartial: true,
            readPayrollClosures: async () => [{ id: 'CL-1' }],
            readPettyCash: async () => { throw new Error('pettyCash offline'); },
            attachProjectBackup: async () => { throw new Error('projects offline'); }
        });

        expect(result.mode).toBe('partial');
        expect(result.manifest.mode).toBe('partial');
        expect(result.failures).toHaveLength(2);
        expect(result.warnings).toContain('petty-cash-read-failed');
        expect(result.warnings).toContain('project-backup-read-failed');
    });

    test('records pettyCashCoverage warning when coverage is not verified-complete', async () => {
        const result = await buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: fixedDate,
            readPayrollClosures: async () => [],
            readPettyCash: async () => makePettyCash(),
            sanitizePettyCash: sanitizePetty,
            attachPettyCashCoverage: (exp) => {
                exp.data.pettyCashCoverage = { mode: 'local-only', missingPeriodCount: 2 };
            }
        });

        expect(result.mode).toBe('complete');
        expect(result.warnings).toContain('petty-cash-coverage:local-only');
    });

    test('formatUnifiedBackupFilename appends -PARCIAL only for partial mode', () => {
        expect(formatUnifiedBackupFilename({
            companyName: 'Constructora Norte',
            exportedAt: fixedDate,
            mode: 'complete',
            prefix: 'backup'
        })).toBe('backup-Constructora-Norte-2026-12-23.json');

        expect(formatUnifiedBackupFilename({
            companyName: 'Constructora Norte',
            exportedAt: fixedDate,
            mode: 'partial',
            prefix: 'asistencia-backup'
        })).toBe('asistencia-backup-Constructora-Norte-2026-12-23-PARCIAL.json');
    });
});

describe('app.js wiring for unified backup (Issue #348)', () => {
    test('removes legacy exportDataToJSON and routes both entry points to buildUnifiedBackupSnapshot', () => {
        expect(APP_SRC).not.toMatch(/function\s+exportDataToJSON\s*\(/);
        const downloadBlock = APP_SRC.match(/window\.downloadBackupNow\s*=\s*async\s*function[\s\S]*?\n\};/);
        const exportBlock = APP_SRC.match(/window\.exportData\s*=\s*async\s*function[\s\S]*?\n\};/);
        expect(downloadBlock).toBeTruthy();
        expect(exportBlock).toBeTruthy();
        expect(downloadBlock[0]).toMatch(/buildUnifiedBackupSnapshot\(/);
        expect(exportBlock[0]).toMatch(/buildUnifiedBackupSnapshot\(/);
    });

    test('maybeAttachProjectBackup no longer swallows IndexedDB errors as empty arrays', () => {
        const start = APP_SRC.indexOf('async function maybeAttachProjectBackup');
        const end = APP_SRC.indexOf('function attachPettyCashBackupCoverage', start);
        const helper = APP_SRC.slice(start, end);
        expect(helper).not.toMatch(/\.catch\(\s*\(\)\s*=>\s*\[\s*\]\s*\)/);
    });
});
