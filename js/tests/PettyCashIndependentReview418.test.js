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

import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';

import { auth } from '../modules/data/firebase.js';
import { state } from '../modules/core/AppState.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { preparePettyCashBackupForRestore } from '../modules/services/SnapshotSanitizer.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import {
    activatePettyCashSync,
    registerPettyCashGlobals,
    getPettyCashBackupCoverage
} from '../modules/features/pettycash/PettyCashUI.js';

const appSource = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');

describe('PR #418 — independent review regression acceptance', () => {
    beforeEach(async () => {
        jest.clearAllMocks();
        mockDetachedBlocked.mockReturnValue(false);
        auth.currentUser = { uid: 'uid-A', getIdToken: (...a) => mockGetIdToken(...a) };
        claimLocalOwnership('uid-A');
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
        clearLocalOwnership();
    });

    // Independent acceptance cases, intentionally red on 5647ea72.
    describe('Second review — independent regression acceptance', () => {
        async function until(predicate) {
            for (let n = 0; n < 100; n++) {
                if (await predicate()) return;
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            throw new Error('Expected setup/callback did not settle');
        }

        function collectListeners() {
            const callbacks = new Map();
            mockOnSnapshot.mockImplementation((ref, opts, next) => {
                callbacks.set(ref?.path || ref?.ref?.path, typeof opts === 'function' ? opts : next);
                return () => {};
            });
            return callbacks;
        }

        function snapshot(docs, metadata, changes = docs.map(() => ({ type: 'added' }))) {
            return {
                forEach: fn => docs.forEach(doc => fn({ id: doc.id, data: () => doc })),
                docChanges: () => changes,
                metadata
            };
        }

        test('P0 metadata-only confirmation reconciles confirmed absence before marking coverage', async () => {
            const stale = { id: 'local-only', name: 'Local anterior', updatedAt: 100 };
            await indexedDBService.update('pettyCashProjects', stale);
            const callbacks = collectListeners();
            state.activeTab = 'pettycash';
            await activatePettyCashSync();
            const projects = [...callbacks.entries()].find(([key]) => key.includes('/projects'))[1];
            const periods = [...callbacks.entries()].find(([key]) => key.includes('/cashPeriods'))[1];
            projects(snapshot([], { fromCache: true, hasPendingWrites: false }));
            periods(snapshot([], { fromCache: true, hasPendingWrites: false }));
            await until(async () => state.pettyCash.projects.some(x => x.id === stale.id));
            expect(getPettyCashBackupCoverage().catalogSynced).toBe(false);
            expect((await indexedDBService.getAll('pettyCashProjects')).map(x => x.id)).toContain(stale.id);
            // SDK cache and server have identical empty documents; only metadata changed.
            projects(snapshot([], { fromCache: false, hasPendingWrites: false }, []));
            periods(snapshot([], { fromCache: false, hasPendingWrites: false }, []));
            await until(() => getPettyCashBackupCoverage().catalogSynced);
            expect(await indexedDBService.getAll('pettyCashProjects')).toEqual([]);
        });

        test('P0 partial backup restore preserves unrelated durable movements and newer versions', async () => {
            const retained = { id: 'keep-B', periodId: 'pB', projectId: 'B', amount: 70, updatedAt: 300 };
            const newer = { id: 'same-A', periodId: 'pA', projectId: 'A', amount: 90, updatedAt: 300 };
            await indexedDBService.update('pettyCashMovements', retained);
            await indexedDBService.update('pettyCashMovements', newer);
            const data = {
                pettyCashCoverage: { mode: 'partial-remote', coveredPeriodIds: ['pA'], missingPeriodIds: ['pB'] },
                pettyCash: {
                    projects: [{ id: 'A', name: 'A' }],
                    periods: [{ id: 'pA', projectId: 'A' }],
                    movements: [{ ...newer, amount: 10, updatedAt: 100 }]
                }
            };
            const prepared = preparePettyCashBackupForRestore(data.pettyCash);
            const pettyCashRestore = PettyCashStore.prepareLocalRestore(prepared.pettyCash, {
                retainLocal: data.pettyCashCoverage.mode !== 'verified-complete'
            });
            await indexedDBService.saveState({ employees: [], positions: [], leaders: [], attendance: {}, settings: {} },
                { clearFirst: true, pettyCashRestore, entityScope: { enabled: false } });
            const persisted = await indexedDBService.getAll('pettyCashMovements');
            expect(persisted).toEqual(expect.arrayContaining([
                expect.objectContaining(retained), expect.objectContaining(newer)
            ]));
        });

        test('local file restore atomically aborts main and cash stores on cash write failure', async () => {
            const old = { id: 'old-employ', number: '1' };
            const retained = { id: 'keep-cash', amount: 17 };
            await indexedDBService.update('employees', old);
            await indexedDBService.update('pettyCashMovements', retained);
            const restore = PettyCashStore.prepareLocalRestore({
                projects: [{ id: 'new-project' }], periods: [{ id: 'new-period' }], movements: [{ id: 'new-cash' }]
            });
            const merge = restore.merge;
            restore.merge = (col, ...args) => {
                if (col === 'movements') throw new Error('injected cash write failure');
                return merge(col, ...args);
            };
            await expect(indexedDBService.saveState({
                employees: [{ id: 'new-employ', number: '2' }], positions: [], leaders: [], attendance: {}, settings: {}
            }, { clearFirst: true, pettyCashRestore: restore, entityScope: { enabled: false } })).rejects.toThrow('injected cash write failure');
            expect(await indexedDBService.get('employees', old.id)).toEqual(old);
            expect(await indexedDBService.get('employees', 'new-employ')).toBeUndefined();
            expect(await indexedDBService.getAll('pettyCashMovements')).toEqual([retained]);
            expect(await indexedDBService.getAll('pettyCashProjects')).toEqual([]);
        });

        test('file without cash surface preserves durable cash even with a stale UI cache', async () => {
            const retained = { id: 'keep-cash', amount: 17 };
            await indexedDBService.update('pettyCashMovements', retained);
            await indexedDBService.saveState({
                employees: [], positions: [], leaders: [], attendance: {}, settings: {}, pettyCash: { projects: [], periods: [], movements: [] }
            }, { clearFirst: true, pettyCash: null, entityScope: { enabled: false } });
            expect(await indexedDBService.getAll('pettyCashMovements')).toEqual([retained]);
        });

        test('P0 invalidation after put success but before transaction complete aborts stale reconciliation', async () => {
            const retained = { id: 'local-B', periodId: 'pB', amount: 999, updatedAt: 500 };
            await indexedDBService.update('pettyCashMovements', retained);
            let current = true;
            let reached = false;
            const put = IDBObjectStore.prototype.put;
            const spy = jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (record, ...args) {
                const request = put.call(this, record, ...args);
                if (this.name === 'pettyCashMovements' && record.id === 'stale-A') {
                    request.addEventListener('success', () => {
                        reached = true;
                        current = false;
                    }, { once: true });
                }
                return request;
            });
            try {
                const result = await PettyCashStore.applyRemote('movements',
                    [{ id: 'stale-A', periodId: 'pA', amount: 1 }],
                    { expectedUid: 'uid-A', isCurrent: () => current });
                expect(reached).toBe(true);
                expect(await indexedDBService.getAll('pettyCashMovements')).toEqual([retained]);
                expect(result).toBeNull();
            } finally {
                spy.mockRestore();
            }
        });

        test('P1 idle stop no longer advertises a live verified-complete backup', async () => {
            const callbacks = collectListeners();
            state.activeTab = 'pettycash';
            await activatePettyCashSync();
            const projects = [...callbacks.entries()].find(([key]) => key.includes('/projects'))[1];
            const periods = [...callbacks.entries()].find(([key]) => key.includes('/cashPeriods'))[1];
            projects(snapshot([], { fromCache: false, hasPendingWrites: false }));
            periods(snapshot([], { fromCache: false, hasPendingWrites: false }));
            await until(() => getPettyCashBackupCoverage().mode === 'verified-complete');
            state.activeTab = 'attendance';
            window.schedulePettyCashIdleStop(0);
            await until(() => window.getPettyCashSyncRole() === 'inactive');
            expect(getPettyCashBackupCoverage().mode).not.toBe('verified-complete');
        });

        test('P1 historical response lacking explicit authority does not erase local cash', async () => {
            const project = { id: 'A', name: 'Caja A', updatedAt: 100 };
            const period = { id: 'closed-A', projectId: 'A', status: 'cerrada', updatedAt: 100 };
            const movement = { id: 'keep-A', periodId: period.id, projectId: project.id, amount: 70, updatedAt: 100, recordNumber: 1 };
            await indexedDBService.update('pettyCashProjects', project);
            await indexedDBService.update('pettyCashPeriods', period);
            await indexedDBService.update('pettyCashMovements', movement);
            state.pettyCash.projects = [project];
            state.pettyCash.periods = [period];
            state.pettyCash.movements = [movement];
            mockGetDocs.mockResolvedValueOnce({ forEach: () => {} });
            const spy = jest.spyOn(PettyCashStore, 'applyRemote');
            try {
                window.pcSelectPeriod(period.id);
                await until(() => spy.mock.calls.length > 0 || mockGetDocs.mock.calls.length > 0);
                // Let the already-dispatched promise and IDB requests complete.
                await new Promise(resolve => setTimeout(resolve, 40));
                expect((await indexedDBService.getAll('pettyCashMovements')).map(x => x.id)).toContain(movement.id);
                expect(getPettyCashBackupCoverage().coveredPeriodIds).not.toContain(period.id);
            } finally {
                spy.mockRestore();
            }
        });
    });
});
