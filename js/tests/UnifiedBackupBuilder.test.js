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
    test('la descarga rápida lee la caja local sin depender de otro destino de exportación', async () => {
        const source = APP_SRC.match(/window\.downloadBackupNow\s*=\s*async\s*function[\s\S]*?\n\};/)[0];
        const read = jest.fn(async () => ({ movements: [], projects: [], periods: [] }));
        const resolve = jest.fn(async () => ({ ok: false }));
        const deps = {
            window: {}, state: {}, PettyCashStore: { loadLocal: read },
            buildUnifiedBackupSnapshot: async options => options.readPettyCash(),
            resolvePettyCashBeforeBackup: resolve, auth: {}, APP_VERSION: 'test',
            sanitizePettyCashForSnapshot: jest.fn(), attachPettyCashBackupCoverage: jest.fn(),
            maybeAttachProjectBackup: jest.fn(), getPersistentDeviceId: () => 'local',
            buildOriginInfo: jest.fn(), debug: { error: jest.fn() }, Notification: { error: jest.fn() },
            BackupIncompleteError: Error
        };
        const download = new Function(...Object.keys(deps), source + '\nreturn window.downloadBackupNow;')(...Object.values(deps));
        await download();
        expect(deps.debug.error).not.toHaveBeenCalled();
        expect(read).toHaveBeenCalledWith({ strict: true });
        expect(resolve.mock.calls[0][0]).toEqual({ movements: [], projects: [], periods: [] });
    });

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

describe('Backup GZIP binary codec (#527 Part A)', () => {
    beforeAll(() => {
        const web = require('node:stream/web');
        const util = require('node:util');
        if (typeof globalThis.CompressionStream === 'undefined') globalThis.CompressionStream = web.CompressionStream;
        if (typeof globalThis.DecompressionStream === 'undefined') globalThis.DecompressionStream = web.DecompressionStream;
        if (typeof globalThis.ReadableStream === 'undefined') globalThis.ReadableStream = web.ReadableStream;
        if (typeof globalThis.TextEncoder === 'undefined') globalThis.TextEncoder = util.TextEncoder;
        if (typeof globalThis.TextDecoder === 'undefined') globalThis.TextDecoder = util.TextDecoder;
    });

    test('round-trips repetitive JSON via gzipBytes/decodeBackupFileBytes and reduces size significantly', async () => {
        const { isGzipBytes, gzipBytes, decodeBackupFileBytes } = require('actual/services/SnapshotCodec.js');
        const payload = JSON.stringify({
            version: '1.0.0',
            data: {
                rows: Array.from({ length: 120 }, (_, i) => ({
                    id: `EMP-${i}`,
                    projectId: 'PRJ-A',
                    payrollPreviewFingerprint: '{"periodStart":"2026-12-01","periodEnd":"2026-12-15","rows":["ok"]}'
                }))
            }
        });

        const gz = await gzipBytes(payload);
        expect(isGzipBytes(gz)).toBe(true);
        expect(gz.length).toBeLessThan(payload.length * 0.25);

        const decodedGz = await decodeBackupFileBytes(gz);
        expect(decodedGz.compressed).toBe(true);
        expect(decodedGz.text).toBe(payload);

        const plainBytes = new TextEncoder().encode(payload);
        expect(isGzipBytes(plainBytes)).toBe(false);
        const decodedPlain = await decodeBackupFileBytes(plainBytes);
        expect(decodedPlain.compressed).toBe(false);
        expect(decodedPlain.text).toBe(payload);
    });

    test('rejects truncated or corrupted gzip bytes cleanly', async () => {
        const { gzipBytes, gunzipBytes } = require('actual/services/SnapshotCodec.js');
        const gz = await gzipBytes(JSON.stringify({ ok: true, items: ['a', 'b', 'c'] }));
        const truncated = gz.subarray(0, Math.max(4, Math.floor(gz.length / 2)));
        await expect(gunzipBytes(truncated)).rejects.toThrow(/dañado o truncado/i);
    });

    test('enforces maxBytes limit against excessive decompression', async () => {
        const { gzipBytes, gunzipBytes } = require('actual/services/SnapshotCodec.js');
        const payload = JSON.stringify({ pad: 'A'.repeat(20_000) });
        const gz = await gzipBytes(payload);
        await expect(gunzipBytes(gz, { maxBytes: 1024 })).rejects.toThrow(/límite seguro/i);
    });

    test('createBackupBlob compresses when requested and falls back to json when unsupported', async () => {
        const { createBackupBlob } = require('actual/services/UnifiedBackupBuilder.js');
        const data = { version: '1.0.0', data: { rows: Array(50).fill({ x: 'abc' }) } };

        const gzOut = await createBackupBlob(data, { compress: true });
        expect(gzOut.compressed).toBe(true);
        expect(gzOut.blob.type).toBe('application/gzip');
        expect(gzOut.outputBytes).toBeLessThan(gzOut.rawBytes);

        const fallbackOut = await createBackupBlob(data, {
            compress: true,
            codecSupportsGzip: () => false
        });
        expect(fallbackOut.compressed).toBe(false);
        expect(fallbackOut.blob.type).toBe('application/json');
    });

    test('formatUnifiedBackupFilename appends .gz when compressed is true', () => {
        expect(formatUnifiedBackupFilename({
            companyName: 'Mi Obra',
            exportedAt: '2026-12-23T00:00:00.000Z',
            mode: 'complete',
            compressed: true
        })).toBe('backup-Mi-Obra-2026-12-23.json.gz');
    });

    test('app.js loadBackupFromFile decodes bytes with magic-byte detection', () => {
        const start = APP_SRC.indexOf('window.loadBackupFromFile = function');
        const block = APP_SRC.slice(start, APP_SRC.indexOf('window.deleteAllData', start));
        expect(block).toMatch(/decodeBackupFileBytes\(/);
        expect(block).toMatch(/reader\.readAsArrayBuffer\(file\)/);
    });
});

describe('Petty Cash pre-export coverage warning (#514)', () => {
    const { evaluatePettyCashExportWarning } = require('actual/services/UnifiedBackupBuilder.js');

    test('returns null when signed out or when coverage is verified-complete with data', () => {
        expect(evaluatePettyCashExportWarning(
            { projects: [], periods: [], movements: [] },
            { mode: 'local-only' },
            { hasSession: false }
        )).toBeNull();

        expect(evaluatePettyCashExportWarning(
            { projects: [{ id: 'p1' }], periods: [{ id: 'per1' }], movements: [{ id: 'm1' }] },
            { mode: 'verified-complete' },
            { hasSession: true }
        )).toBeNull();
    });

    test('warns clearly on empty local-only petty cash with active session', () => {
        const warning = evaluatePettyCashExportWarning(
            { projects: [], periods: [], movements: [] },
            { mode: 'local-only' },
            { hasSession: true }
        );
        expect(warning?.code).toBe('local-only');
        expect(warning?.message).toMatch(/vacía localmente/i);
    });

    test('warns with missing period count on partial-remote coverage', () => {
        const warning = evaluatePettyCashExportWarning(
            { projects: [{ id: 'p1' }], periods: [{ id: 'per1' }], movements: [{ id: 'm1' }] },
            { mode: 'partial-remote', missingPeriodCount: 3 },
            { hasSession: true }
        );
        expect(warning?.code).toBe('partial-remote');
        expect(warning?.message).toContain('3 periodo(s)');
    });
});

describe('Uncompressed legacy backup switch (#527 Part A)', () => {
    const {
        UNCOMPRESSED_BACKUP_PREF_KEY,
        prefersUncompressedBackup,
        setUncompressedBackupPreference
    } = require('actual/services/UnifiedBackupBuilder.js');

    beforeEach(() => {
        localStorage.removeItem(UNCOMPRESSED_BACKUP_PREF_KEY);
    });

    test('defaults to compressed (.json.gz) and toggles cleanly via localStorage', () => {
        expect(prefersUncompressedBackup()).toBe(false);
        expect(setUncompressedBackupPreference(true)).toBe(true);
        expect(prefersUncompressedBackup()).toBe(true);
        expect(localStorage.getItem(UNCOMPRESSED_BACKUP_PREF_KEY)).toBe('true');

        expect(setUncompressedBackupPreference(false)).toBe(false);
        expect(prefersUncompressedBackup()).toBe(false);
        expect(localStorage.getItem(UNCOMPRESSED_BACKUP_PREF_KEY)).toBeNull();
    });

    test('SettingsDataTab renders the compatibility switch and SettingsUI wires its action', () => {
        const tabSrc = fs.readFileSync(path.resolve(__dirname, '../modules/ui/settings/SettingsDataTab.js'), 'utf8');
        const uiSrc = fs.readFileSync(path.resolve(__dirname, '../modules/ui/SettingsUI.js'), 'utf8');
        expect(tabSrc).toMatch(/data-settings-action="toggle-uncompressed-backup"/);
        expect(tabSrc).toMatch(/Sin comprimir \(\.json\)/);
        expect(tabSrc).toMatch(/Compatible con versiones antiguas de SA/);
        expect(uiSrc).toMatch(/'toggle-uncompressed-backup':/);
        expect(uiSrc).toMatch(/setUncompressedBackupPreference/);
    });

    test('app.js exportData and downloadBackupNow default to !prefersUncompressedBackup()', () => {
        const downloadBlock = APP_SRC.match(/window\.downloadBackupNow\s*=\s*async\s*function[\s\S]*?\n\};/);
        const exportBlock = APP_SRC.match(/window\.exportData\s*=\s*async\s*function[\s\S]*?\n\};/);
        expect(downloadBlock[0]).toMatch(/!prefersUncompressedBackup\(\)/);
        expect(exportBlock[0]).toMatch(/!prefersUncompressedBackup\(\)/);
    });
});

describe('Quick action: load missing Petty Cash before backup (#514)', () => {
    const { resolvePettyCashBackupChoice } = require('actual/services/UnifiedBackupBuilder.js');

    function makeSnapshot(coverageMode, movements = []) {
        return {
            mode: 'complete',
            exportData: {
                data: {
                    pettyCash: { projects: movements.length ? [{ id: 'p1' }] : [], periods: movements.length ? [{ id: 'per1' }] : [], movements },
                    pettyCashCoverage: { mode: coverageMode, missingPeriodCount: coverageMode === 'partial-remote' ? 2 : 0 }
                }
            }
        };
    }

    test('exports immediately without prompting when coverage is verified-complete', async () => {
        const promptChoice = jest.fn();
        const result = await resolvePettyCashBackupChoice({
            snapshot: makeSnapshot('verified-complete', [{ id: 'm1' }]),
            hasSession: true,
            canSync: true,
            promptChoice
        });
        expect(promptChoice).not.toHaveBeenCalled();
        expect(result.action).toBe('export');
        expect(result.isPartial).toBe(false);
    });

    test('syncs missing periods and rebuilds snapshot as complete when user chooses sync', async () => {
        const syncMissing = jest.fn(async () => ({ ok: true, loadedPeriods: 2 }));
        const rebuildSnapshot = jest.fn(async () => makeSnapshot('verified-complete', [{ id: 'm1' }]));
        const result = await resolvePettyCashBackupChoice({
            snapshot: makeSnapshot('partial-remote', [{ id: 'm1' }]),
            hasSession: true,
            canSync: true,
            promptChoice: async () => 'sync',
            syncMissing,
            rebuildSnapshot
        });
        expect(syncMissing).toHaveBeenCalledTimes(1);
        expect(rebuildSnapshot).toHaveBeenCalledTimes(1);
        expect(result.action).toBe('export');
        expect(result.mode).toBe('complete');
        expect(result.isPartial).toBe(false);
    });

    test('returns sync-failed instead of silently exporting partial when sync fails', async () => {
        const result = await resolvePettyCashBackupChoice({
            snapshot: makeSnapshot('local-only', []),
            hasSession: true,
            canSync: true,
            promptChoice: async () => 'sync',
            syncMissing: async () => ({ ok: false, reason: 'offline' })
        });
        expect(result.action).toBe('sync-failed');
        expect(result.syncResult.reason).toBe('offline');
    });

    test('supports explicit partial download and cancel choices', async () => {
        const partial = await resolvePettyCashBackupChoice({
            snapshot: makeSnapshot('local-only', []),
            hasSession: true,
            canSync: true,
            promptChoice: async () => 'partial'
        });
        expect(partial.action).toBe('export');
        expect(partial.mode).toBe('partial');
        expect(partial.isPartial).toBe(true);

        const cancelled = await resolvePettyCashBackupChoice({
            snapshot: makeSnapshot('local-only', []),
            hasSession: true,
            canSync: true,
            promptChoice: async () => 'cancel'
        });
        expect(cancelled.action).toBe('cancel');
    });
});

describe('Provenance metadata (deviceId, appVersion, exportedBy/createdBy)', () => {
    const { getPersistentDeviceId, buildOriginInfo } = require('actual/config/Config.js');

    test('getPersistentDeviceId returns a stable dev-* id persisted in localStorage', () => {
        const id1 = getPersistentDeviceId();
        const id2 = getPersistentDeviceId();
        expect(id1).toMatch(/^dev-/);
        expect(id2).toBe(id1);
    });

    test('buildOriginInfo formats both signed-in and offline local users', () => {
        const signedIn = buildOriginInfo({
            user: { uid: 'uid-123', displayName: 'Erlin Camilo', email: 'erlin@example.com' },
            deviceId: 'dev-abc'
        });
        expect(signedIn).toEqual({
            uid: 'uid-123',
            name: 'Erlin Camilo',
            email: 'erlin@example.com',
            deviceId: 'dev-abc'
        });

        const localOnly = buildOriginInfo({ user: null, deviceId: 'dev-local' });
        expect(localOnly).toEqual({
            uid: null,
            name: 'Sin sesión (local)',
            email: null,
            deviceId: 'dev-local'
        });
    });

    test('buildUnifiedBackupSnapshot embeds appVersion, deviceId, and exportedBy in backupManifest', async () => {
        const res = await buildUnifiedBackupSnapshot({
            state: makeState(),
            exportedAt: '2026-12-23T10:00:00.000Z',
            readPayrollClosures: async () => [],
            deviceId: 'dev-xyz',
            appVersion: '1.7.234',
            exportedBy: { uid: 'u1', name: 'Erlin', email: 'erlin@example.com', deviceId: 'dev-xyz' }
        });
        expect(res.manifest.appVersion).toBe('1.7.234');
        expect(res.manifest.deviceId).toBe('dev-xyz');
        expect(res.manifest.exportedBy).toEqual({
            uid: 'u1',
            name: 'Erlin',
            email: 'erlin@example.com',
            deviceId: 'dev-xyz'
        });
    });
});
