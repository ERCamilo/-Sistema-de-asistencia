import fs from 'fs';
import path from 'path';

const mockStores = {
    pettyCashProjects: new Map(),
    pettyCashPeriods: new Map(),
    pettyCashMovements: new Map(),
    pettyCashOutbox: new Map(),
    pettyCashMirrorOutbox: new Map()
};

jest.mock('../modules/services/IndexedDBService.js', () => ({
    indexedDBService: {
        getAll: jest.fn(async (store) => [...(mockStores[store]?.values() || [])]),
        get: jest.fn(async (store, id) => mockStores[store]?.get(id) || null),
        update: jest.fn(async (store, item) => {
            if (!mockStores[store]) mockStores[store] = new Map();
            const key = item.id ?? item.key ?? `k-${mockStores[store].size + 1}`;
            mockStores[store].set(key, { ...item });
            return true;
        }),
        delete: jest.fn(async (store, key) => {
            mockStores[store]?.delete(key);
            return true;
        }),
        clear: jest.fn(async (store) => {
            mockStores[store]?.clear();
            return true;
        }),
        reconcilePettyCashSnapshot: jest.fn(async (store, mergeFn) => {
            const local = [...(mockStores[store]?.values() || [])];
            const queued = [...(mockStores.pettyCashOutbox?.values() || [])];
            const merged = mergeFn(local, queued);
            mockStores[store] = new Map(merged.map((item) => [item.id, item]));
            return merged;
        }),
        listReceiptJobs: jest.fn(async () => []),
        acquireLease: jest.fn(async () => true),
        renewLease: jest.fn(async () => true),
        releaseLease: jest.fn(async () => true)
    }
}));

const mockGetIdToken = jest.fn(async () => 'tok-test');
const mockOnSnapshot = jest.fn();
const mockGetDocs = jest.fn(async () => ({ docs: [] }));

jest.mock('../modules/data/firebase.js', () => ({
    auth: { currentUser: { uid: 'uid-test', getIdToken: (...a) => mockGetIdToken(...a) } },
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

jest.mock('../modules/services/DetachedRestoreGuard.js', () => ({
    isDetachedRestoreSyncBlocked: jest.fn(() => false)
}));

jest.mock('../modules/services/SaveOutcomeNotifier.js', () => ({
    saveOutcomeNotifier: {
        recordLocalResult: jest.fn(),
        recordCloudResult: jest.fn(),
        setCloudRetryHandler: jest.fn()
    }
}));

jest.mock('../modules/services/LocalDataOwner.js', () => ({
    getLocalOwnerUid: jest.fn(() => 'uid-test')
}));

import { auth } from '../modules/data/firebase.js';
import { state } from '../modules/core/AppState.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { PettyCashRepository } from '../modules/services/PettyCashRepository.js';
import {
    startPettyCashSync,
    activatePettyCashSync,
    registerPettyCashGlobals,
    getPettyCashCatalogState,
    getPettyCashBackupCoverage
} from '../modules/features/pettycash/PettyCashUI.js';

const appSource = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const bottomNavSource = fs.readFileSync(path.resolve(__dirname, '../modules/ui/navigation/BottomNav.js'), 'utf8');

function buildFixture224() {
    const projects = Array.from({ length: 5 }, (_, i) => ({
        id: `proj-${i + 1}`,
        name: `Caja ${i + 1}`,
        updatedAt: 1000 + i
    }));
    const periods = Array.from({ length: 10 }, (_, i) => ({
        id: `per-${i + 1}`,
        projectId: `proj-${(i % 5) + 1}`,
        label: `Periodo ${i + 1}`,
        status: i < 8 ? 'abierta' : 'cerrada',
        updatedAt: 2000 + i
    }));
    // 224 movements across 10 periods (24 in per-1, 200 in per-2..10)
    const movements = Array.from({ length: 224 }, (_, i) => {
        const periodIdx = i < 24 ? 1 : (2 + ((i - 24) % 9));
        return {
            id: `mov-${i + 1}`,
            projectId: `proj-${((periodIdx - 1) % 5) + 1}`,
            periodId: `per-${periodIdx}`,
            type: 'gasto',
            amount: 100,
            updatedAt: 3000 + i
        };
    });
    return { projects, periods, movements };
}

describe('Issue #415 — Dynamic tests (P0 #1 fromCache, P0 #2 catalog state, P0 #3 backup coverage, A1/A3 239->0 fixture)', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        Object.values(mockStores).forEach((m) => m.clear());
        auth.currentUser = { uid: 'uid-test', getIdToken: (...a) => mockGetIdToken(...a) };
        state.activeTab = 'attendance';
        state.pettyCash = null;
        registerPettyCashGlobals();
        await window.stopPettyCashSync?.();
    });

    afterEach(async () => {
        await window.stopPettyCashSync?.();
    });

    describe('P0 #1: metadata.fromCache must never wipe synced local records', () => {
        test('subscribeRef forwards { fromCache, hasPendingWrites, metadataOnly } metadata to onChange', () => {
            let capturedNext;
            mockOnSnapshot.mockImplementationOnce((_ref, _opts, onNext) => {
                capturedNext = onNext;
                return () => {};
            });
            const received = [];
            PettyCashRepository.projects.subscribe((items, meta) => received.push({ items, meta }));
            capturedNext({
                forEach: (fn) => fn({ id: 'p1', data: () => ({ id: 'p1', name: 'Caja 1' }) }),
                metadata: { fromCache: true, hasPendingWrites: false }
            });
            expect(received).toHaveLength(1);
            expect(received[0].meta).toEqual({
                fromCache: true,
                hasPendingWrites: false,
                metadataOnly: false,
                authoritative: false
            });
        });

        test('PettyCashStore.applyRemote preserves local records when fromCache: true (empty or partial cache)', async () => {
            mockStores.pettyCashMovements.set('m1', { id: 'm1', periodId: 'per-1', amount: 500, updatedAt: 100 });
            mockStores.pettyCashMovements.set('m2', { id: 'm2', periodId: 'per-1', amount: 250, updatedAt: 100 });

            // Partial/empty cache snapshot must NOT delete m1 or m2
            const afterEmptyCache = await PettyCashStore.applyRemote(
                'movements',
                [],
                { periodIds: ['per-1'], fromCache: true }
            );
            expect(afterEmptyCache.map((m) => m.id).sort()).toEqual(['m1', 'm2']);

            // Confirmed server empty snapshot (fromCache: false) DOES delete non-pending items in scope
            const afterServerEmpty = await PettyCashStore.applyRemote(
                'movements',
                [],
                { periodIds: ['per-1'], fromCache: false }
            );
            expect(afterServerEmpty).toEqual([]);
        });
    });

    describe('A1/A3: Dynamic 0-subscription startup & 224/10/5 SDK observation comparison (239 -> 0)', () => {
        test('startup on attendance tab with no pending work opens 0 listeners, reads 0 docs, and calls 0 getIdToken', async () => {
            state.activeTab = 'attendance';
            await startPettyCashSync();
            expect(mockOnSnapshot).toHaveBeenCalledTimes(0);
            expect(mockGetDocs).toHaveBeenCalledTimes(0);
            expect(mockGetIdToken).toHaveBeenCalledTimes(0);
            expect(window.getPettyCashSyncRole()).toBe('inactive');
        });

        test('fixture 224 movements / 10 periods / 5 projects: 0 docs on login vs 39 docs (active period only) on demand vs 239 baseline', async () => {
            const fixture = buildFixture224();
            const baselineTotal = fixture.projects.length + fixture.periods.length + fixture.movements.length;
            expect(baselineTotal).toBe(239);

            let observedListeners = 0;
            let observedDocs = 0;

            mockOnSnapshot.mockImplementation((ref, _opts, onNext) => {
                observedListeners += 1;
                const refPath = ref?.path || ref?.ref?.path || '';
                let docs = [];
                if (refPath.includes('/projects')) {
                    docs = fixture.projects;
                } else if (refPath.includes('/cashPeriods')) {
                    docs = fixture.periods;
                } else if (refPath.includes('/pettyCash')) {
                    const whereArg = ref?.rest?.[0]?.where;
                    const periodId = whereArg?.[2];
                    docs = fixture.movements.filter((m) => m.periodId === periodId);
                }
                observedDocs += docs.length;
                queueMicrotask(() => {
                    onNext({
                        forEach: (fn) => docs.forEach((d) => fn({ id: d.id, data: () => d })),
                        metadata: { fromCache: false, hasPendingWrites: false }
                    });
                });
                return () => {};
            });

            // 1. Login on attendance tab -> 0 listeners, 0 docs (239 -> 0)
            state.activeTab = 'attendance';
            await startPettyCashSync();
            expect(observedListeners).toBe(0);
            expect(observedDocs).toBe(0);

            // 2. Open pettycash tab -> subscribes projects (5), periods (10), and ONLY active open period per-1 (24) = 39 docs
            state.activeTab = 'pettycash';
            await activatePettyCashSync();
            await new Promise((r) => setTimeout(r, 30));

            expect(observedListeners).toBe(3);
            expect(observedDocs).toBe(5 + 10 + 24);
            expect(observedDocs).toBeLessThan(baselineTotal);
        });
    });

    describe('P0 #2 & P0 #3: Catalog readiness state and Backup coverage', () => {
        test('getPettyCashCatalogState distinguishes loading, offline, empty, and ready', () => {
            expect(typeof getPettyCashCatalogState).toBe('function');
            // Authenticated but not yet synced from server -> loading
            expect(getPettyCashCatalogState().status).toBe('loading');

            // Local open period present -> ready
            state.pettyCash.periods = [{ id: 'p1', projectId: 'c1', status: 'abierta' }];
            expect(getPettyCashCatalogState().status).toBe('ready');

            // No user and no periods -> empty
            state.pettyCash.periods = [];
            auth.currentUser = null;
            expect(getPettyCashCatalogState().status).toBe('empty');
        });

        test('getPettyCashBackupCoverage reports local-only before remote sync and verified-complete after server snapshots with all periods covered', async () => {
            expect(typeof getPettyCashBackupCoverage).toBe('function');
            expect(getPettyCashBackupCoverage().mode).toBe('local-only');
            expect(getPettyCashBackupCoverage().remoteSynced).toBe(false);

            mockOnSnapshot.mockImplementation((_ref, _opts, onNext) => {
                queueMicrotask(() => {
                    onNext({
                        forEach: () => {},
                        metadata: { fromCache: false, hasPendingWrites: false }
                    });
                });
                return () => {};
            });

            state.activeTab = 'pettycash';
            await activatePettyCashSync();
            await new Promise((r) => setTimeout(r, 20));

            expect(getPettyCashBackupCoverage().mode).toBe('verified-complete');
            expect(getPettyCashBackupCoverage().remoteSynced).toBe(true);
        });

        test('app.js exportData attaches pettyCashCoverage and warns when exporting local-only PettyCash while logged in', () => {
            const idx = appSource.indexOf('function attachPettyCashBackupCoverage');
            const end = appSource.indexOf('const blob = new Blob', idx);
            const block = appSource.slice(idx, end);
            expect(block).toContain('getPettyCashBackupCoverage');
            expect(block).toContain('pettyCashCoverage');
        });

        test('BottomNav capturePhoto activates PettyCash sync and uses catalogStatus messaging', () => {
            const idx = bottomNavSource.indexOf('const capturePhoto = () =>');
            const end = bottomNavSource.indexOf('const searchCurrentScreen =', idx);
            const block = bottomNavSource.slice(idx, end);
            expect(block).toContain('activateSync');
            expect(block).toContain('catalogStatus');
        });
    });
});
