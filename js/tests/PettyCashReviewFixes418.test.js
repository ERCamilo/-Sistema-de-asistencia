if (typeof global.structuredClone !== 'function') {
    global.structuredClone = (value) => JSON.parse(JSON.stringify(value));
}
import 'fake-indexeddb/auto';
import fs from 'fs';
import path from 'path';

jest.mock('../modules/services/IndexedDBService.js', () => jest.requireActual('actual/services/IndexedDBService.js'));

const mockGetIdToken = jest.fn(async () => 'tok-A');
const mockOnSnapshot = jest.fn();
const mockGetDocs = jest.fn(async () => ({ docs: [] }));

jest.mock('../modules/data/firebase.js', () => ({
    auth: { currentUser: { uid: 'uid-A', getIdToken: (...a) => mockGetIdToken(...a) } },
    db: {},
    collection: jest.fn((...parts) => ({ path: parts.join('/') })),
    doc: jest.fn((...parts) => ({ path: parts.join('/') })),
    setDoc: jest.fn(async () => {}),
    deleteDoc: jest.fn(async () => {}),
    getDocs: (...a) => mockGetDocs(...a),
    getDoc: jest.fn(async () => ({ exists: () => false })),
    query: jest.fn((ref, ...rest) => ({ ref, rest })),
    where: jest.fn((...args) => ({ where: args })),
    runTransaction: jest.fn(async (_db, fn) => fn({ get: async () => ({ exists: () => false }), set: () => {} })),
    onSnapshot: (...a) => mockOnSnapshot(...a)
}));

jest.mock('../modules/config/Config.js', () => ({
    APP_CONFIG: { PETTY_CASH_MIRROR_URL: 'https://mirror.example/sync', RECEIPT_UPLOAD_URL: 'https://upload.example/r' }
}));

const mockDetachedBlocked = jest.fn(() => false);
jest.mock('../modules/services/DetachedRestoreGuard.js', () => ({
    isDetachedRestoreSyncBlocked: () => mockDetachedBlocked()
}));

jest.mock('../modules/services/SaveOutcomeNotifier.js', () => ({
    saveOutcomeNotifier: {
        recordLocalResult: jest.fn(),
        recordCloudResult: jest.fn(),
        setCloudRetryHandler: jest.fn()
    }
}));

jest.mock('../modules/services/LocalDataOwner.js', () => ({
    getLocalOwnerUid: jest.fn(() => 'uid-A')
}));

import { auth } from '../modules/data/firebase.js';
import { state } from '../modules/core/AppState.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { PettyCashRepository } from '../modules/services/PettyCashRepository.js';
import { PettyCashPersistenceMetrics } from '../modules/features/pettycash/PettyCashPersistenceMetrics.js';
import {
    activatePettyCashSync,
    registerPettyCashGlobals,
    getPettyCashBackupCoverage
} from '../modules/features/pettycash/PettyCashUI.js';

const appSource = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');

describe('PR #418 Review Fixes — P0-1, P0-2, P0-3, P1-4', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        mockDetachedBlocked.mockReturnValue(false);
        auth.currentUser = { uid: 'uid-A', getIdToken: (...a) => mockGetIdToken(...a) };
        await indexedDBService.init();
        await Promise.all([
            indexedDBService.clear('pettyCashProjects'),
            indexedDBService.clear('pettyCashPeriods'),
            indexedDBService.clear('pettyCashMovements'),
            indexedDBService.clear('pettyCashOutbox'),
            indexedDBService.clear('pettyCashMirrorOutbox')
        ]);
        state.activeTab = 'attendance';
        state.pettyCash = null;
        registerPettyCashGlobals();
        await window.stopPettyCashSync?.();
    });

    afterEach(async () => {
        await window.stopPettyCashSync?.();
    });

    async function until(predicate, timeoutMs = 1500) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (await predicate()) return;
            await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('Timed out waiting for async condition');
    }

    describe('P0-1: Historical getDocs authority (fromCache / hasPendingWrites)', () => {
        test('loadForPeriod preserves snapshot metadata (_snapshotMeta) and empty cache does not wipe local closed-period movements', async () => {
            await indexedDBService.update('pettyCashProjects', { id: 'proj-1', name: 'Caja 1', nextRecordNumber: 2, updatedAt: 100 });
            await indexedDBService.update('pettyCashPeriods', { id: 'per-closed', projectId: 'proj-1', label: 'Cerrado', status: 'cerrada', updatedAt: 100 });
            await indexedDBService.update('pettyCashMovements', { id: 'mov-local-1', projectId: 'proj-1', periodId: 'per-closed', recordNumber: 1, createdAt: 100, amount: 500, updatedAt: 100 });

            // 1. getDocs returns empty snapshot from cache (fromCache: true)
            mockGetDocs.mockResolvedValueOnce({
                forEach: () => {},
                metadata: { fromCache: true, hasPendingWrites: false }
            });
            const res = await PettyCashRepository.movements.loadForPeriod('per-closed');
            expect(res._snapshotMeta).toEqual(expect.objectContaining({ fromCache: true, hasPendingWrites: false, authoritative: false }));

            // 2. Selecting closed period with cached empty response must preserve local movement and NOT mark verified
            const applySpy = jest.spyOn(PettyCashStore, 'applyRemote');
            try {
                mockGetDocs.mockResolvedValueOnce({
                    forEach: () => {},
                    metadata: { fromCache: true, hasPendingWrites: false }
                });
                state.activeTab = 'pettycash';
                state.pettyCash.projects = [{ id: 'proj-1', name: 'Caja 1', nextRecordNumber: 2, updatedAt: 100 }];
                state.pettyCash.periods = [{ id: 'per-closed', projectId: 'proj-1', label: 'Cerrado', status: 'cerrada', updatedAt: 100 }];
                state.pettyCash.movements = [{ id: 'mov-local-1', projectId: 'proj-1', periodId: 'per-closed', recordNumber: 1, createdAt: 100, amount: 500, updatedAt: 100 }];
                window.pcSelectPeriod('per-closed');
                await until(() => applySpy.mock.calls.length >= 1);
                await applySpy.mock.results[0].value;

                const stored = await indexedDBService.getAll('pettyCashMovements');
                expect(stored.map((m) => m.id)).toEqual(['mov-local-1']);
                expect(getPettyCashBackupCoverage().coveredPeriodIds).not.toContain('per-closed');

                // 3. Re-selecting when server returns confirmed empty snapshot (fromCache: false) DOES reconcile and mark covered
                mockGetDocs.mockResolvedValueOnce({
                    forEach: () => {},
                    metadata: { fromCache: false, hasPendingWrites: false }
                });
                window.pcSelectPeriod('per-closed');
                await until(() => getPettyCashBackupCoverage().coveredPeriodIds.includes('per-closed'));
                const afterServerEmpty = await indexedDBService.getAll('pettyCashMovements');
                expect(afterServerEmpty).toEqual([]);
                expect(getPettyCashBackupCoverage().coveredPeriodIds).toContain('per-closed');
            } finally {
                applySpy.mockRestore();
            }
        });
    });

    describe('P0-2: Backup coverage distinguishes catalog vs per-period movement completeness', () => {
        test('device with 2 open + 1 closed periods visiting only 1 reports partial-remote with 2 missing periods, never verified-complete', async () => {
            const projects = [{ id: 'proj-1', name: 'Caja 1', updatedAt: 100 }];
            const periods = [
                { id: 'per-open-1', projectId: 'proj-1', label: 'Open 1', status: 'abierta', updatedAt: 100 },
                { id: 'per-open-2', projectId: 'proj-1', label: 'Open 2', status: 'abierta', updatedAt: 101 },
                { id: 'per-closed-1', projectId: 'proj-1', label: 'Closed 1', status: 'cerrada', updatedAt: 102 }
            ];
            const movsP1 = [{ id: 'm1', projectId: 'proj-1', periodId: 'per-open-1', amount: 100, updatedAt: 100 }];

            mockOnSnapshot.mockImplementation((ref, optsOrNext, maybeNext) => {
                const onNext = typeof optsOrNext === 'function' ? optsOrNext : maybeNext;
                const refPath = ref?.path || ref?.ref?.path || '';
                const docs = refPath.includes('/projects') ? projects
                    : refPath.includes('/cashPeriods') ? periods
                    : movsP1;
                queueMicrotask(() => {
                    onNext({
                        forEach: (fn) => docs.forEach((d) => fn({ id: d.id, data: () => d })),
                        docChanges: () => docs.map((d) => ({ type: 'added', doc: { id: d.id, data: () => d } })),
                        metadata: { fromCache: false, hasPendingWrites: false }
                    });
                });
                return () => {};
            });

            state.activeTab = 'pettycash';
            await activatePettyCashSync();
            await until(() => {
                const c = getPettyCashBackupCoverage();
                return c.catalogSynced && c.coveredPeriodIds.includes('per-open-1');
            });

            const cov = getPettyCashBackupCoverage();
            expect(cov.catalogSynced).toBe(true);
            expect(cov.mode).toBe('partial-remote');
            expect(cov.remoteSynced).toBe(false);
            expect(cov.coveredPeriodIds).toEqual(['per-open-1']);
            expect(cov.missingPeriodIds.sort()).toEqual(['per-closed-1', 'per-open-2']);
            expect(cov.missingPeriodCount).toBe(2);
        });

        test('applyBackupData prevents destructive cloud replace when backup pettyCashCoverage is partial/local-only', () => {
            const idx = appSource.indexOf('async function applyBackupData(');
            const end = appSource.indexOf("console.log('💵 Caja chica restaurada desde el backup')", idx);
            const block = appSource.slice(idx, end);
            expect(block).toContain('pettyCashCoverage');
            expect(block).toContain('verified-complete');
        });
    });

    describe('P0-3: Durable IDB transaction isolation across UID switch / stale generation / ownerUid outbox merge', () => {
        test('reconcilePettyCashSnapshot aborts transaction before clear/put if isCurrent() flips false mid-flight (real fake-indexeddb)', async () => {
            await indexedDBService.update('pettyCashMovements', { id: 'uidB-mov', periodId: 'pB', amount: 999, updatedAt: 500 });

            let current = true;
            const origInit = indexedDBService.init.bind(indexedDBService);
            let releaseBarrier;
            const barrier = new Promise((r) => { releaseBarrier = r; });
            const initSpy = jest.spyOn(indexedDBService, 'init').mockImplementationOnce(async () => {
                await origInit();
                await barrier;
            });

            try {
                const applyPromise = PettyCashStore.applyRemote(
                    'movements',
                    [{ id: 'uidA-mov', periodId: 'pA', amount: 10, updatedAt: 100 }],
                    { periodIds: ['pA'], expectedUid: 'uid-A', isCurrent: () => current }
                );

                // Switch account / invalidate epoch BEFORE IDB transaction commits
                await new Promise((r) => setTimeout(r, 10));
                current = false;
                releaseBarrier();
                const res = await applyPromise;

                expect(res).toBeNull();
                const persisted = await indexedDBService.getAll('pettyCashMovements');
                expect(persisted.map((m) => m.id)).toEqual(['uidB-mov']);
            } finally {
                releaseBarrier();
                initSpy.mockRestore();
            }
        });

        test('PettyCashStore.applyRemote filters pettyCashOutbox by expectedUid during merge while preserving legacy null ownerUid', async () => {
            await indexedDBService.update('pettyCashOutbox', {
                key: 1, op: 'save', col: 'movements', id: 'other-user-mov',
                ownerUid: 'uid-OTHER', data: { id: 'other-user-mov', periodId: 'p1', amount: 50 }, status: 'pending'
            });
            await indexedDBService.update('pettyCashOutbox', {
                key: 2, op: 'save', col: 'movements', id: 'legacy-mov',
                ownerUid: null, data: { id: 'legacy-mov', periodId: 'p1', amount: 25 }, status: 'pending'
            });

            const merged = await PettyCashStore.applyRemote(
                'movements',
                [{ id: 'server-mov', periodId: 'p1', amount: 100 }],
                { periodIds: ['p1'], expectedUid: 'uid-A', isCurrent: () => true }
            );
            const ids = merged.map((m) => m.id).sort();
            expect(ids).toEqual(['legacy-mov', 'server-mov']);
            expect(ids).not.toContain('other-user-mov');
        });
    });

    describe('P1-4: includeMetadataChanges, cache->server identical docs confirmation, and zero metadata-only read inflation', () => {
        test('subscribeRef passes { includeMetadataChanges: true } and metadata-only cache->server transition confirms coverage without inflating read metrics', async () => {
            const callbacks = new Map();
            mockOnSnapshot.mockImplementation((ref, opts, onNext) => {
                expect(opts).toEqual({ includeMetadataChanges: true });
                const refPath = ref?.path || ref?.ref?.path || '';
                callbacks.set(refPath, onNext);
                return () => {};
            });

            const recordSpy = jest.spyOn(PettyCashPersistenceMetrics, 'record');
            state.activeTab = 'pettycash';
            await activatePettyCashSync();

            const projCb = [...callbacks.entries()].find(([k]) => k.includes('/projects'))[1];
            const perCb = [...callbacks.entries()].find(([k]) => k.includes('/cashPeriods'))[1];
            const projDoc = { id: 'proj-1', name: 'Caja 1', updatedAt: 100 };

            // 1. Initial delivery from cache (fromCache: true) -> NOT verified
            projCb({
                forEach: (fn) => fn({ id: 'proj-1', data: () => projDoc }),
                docChanges: () => [{ type: 'added' }],
                metadata: { fromCache: true, hasPendingWrites: false }
            });
            perCb({
                forEach: () => {},
                docChanges: () => [],
                metadata: { fromCache: true, hasPendingWrites: false }
            });
            await until(() => state.pettyCash.projects.some((p) => p.id === 'proj-1'));
            expect(getPettyCashBackupCoverage().catalogSynced).toBe(false);

            const readsAfterCache = recordSpy.mock.calls.filter(([e]) => e?.operation === 'read' && e?.stage === 'snapshot').length;

            // 2. Metadata-only transition (cache -> server, docChanges: [], identical docs) -> confirms catalogSynced without adding read metrics
            projCb({
                forEach: (fn) => fn({ id: 'proj-1', data: () => projDoc }),
                docChanges: () => [],
                metadata: { fromCache: false, hasPendingWrites: false }
            });
            perCb({
                forEach: () => {},
                docChanges: () => [],
                metadata: { fromCache: false, hasPendingWrites: false }
            });
            await until(() => getPettyCashBackupCoverage().catalogSynced);

            expect(getPettyCashBackupCoverage().catalogSynced).toBe(true);
            expect(getPettyCashBackupCoverage().mode).toBe('verified-complete');

            const readsAfterMeta = recordSpy.mock.calls.filter(([e]) => e?.operation === 'read' && e?.stage === 'snapshot').length;
            expect(readsAfterMeta).toBe(readsAfterCache);
            recordSpy.mockRestore();
        });
    });
});
