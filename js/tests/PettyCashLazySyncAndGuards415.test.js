import fs from 'fs';
import path from 'path';

const mockGetAll = jest.fn(async () => []);
const mockGet = jest.fn(async () => null);
const mockUpdate = jest.fn(async () => true);
const mockDelete = jest.fn(async () => true);
const mockClear = jest.fn(async () => true);
const mockReconcile = jest.fn(async () => []);

jest.mock('../modules/services/IndexedDBService.js', () => ({
    indexedDBService: {
        getAll: (...args) => mockGetAll(...args),
        get: (...args) => mockGet(...args),
        update: (...args) => mockUpdate(...args),
        delete: (...args) => mockDelete(...args),
        clear: (...args) => mockClear(...args),
        reconcilePettyCashSnapshot: (...args) => mockReconcile(...args),
        acquireLease: jest.fn(async () => true),
        renewLease: jest.fn(async () => true),
        releaseLease: jest.fn(async () => true),
        listReceiptJobs: jest.fn(async () => [])
    }
}));

const mockSaveOne = jest.fn(async () => ({ ok: true }));
const mockDeleteOne = jest.fn(async () => ({ ok: true }));
const mockOnSnapshot = jest.fn();
const mockGetDocs = jest.fn(async () => ({ docs: [] }));

jest.mock('../modules/data/firebase.js', () => ({
    auth: { currentUser: { uid: 'uid-A', getIdToken: jest.fn(async () => 'tok-A') } },
    db: {},
    collection: jest.fn((...parts) => ({ path: parts.join('/') })),
    doc: jest.fn((...parts) => ({ path: parts.join('/') })),
    setDoc: jest.fn(async () => {}),
    deleteDoc: jest.fn(async () => {}),
    getDocs: (...args) => mockGetDocs(...args),
    getDoc: jest.fn(async () => ({ exists: () => false })),
    query: jest.fn((ref, ...rest) => ({ ref, rest })),
    where: jest.fn((...args) => ({ where: args })),
    runTransaction: jest.fn(async (_db, fn) => fn({ get: async () => ({ exists: () => false }), set: () => {} })),
    onSnapshot: (...args) => mockOnSnapshot(...args)
}));

jest.mock('../modules/services/PettyCashRepository.js', () => {
    const actual = jest.requireActual('../modules/services/PettyCashRepository.js');
    return {
        ...actual,
        PettyCashRepository: {
            projects: { saveOne: (...a) => mockSaveOne('projects', ...a), deleteOne: (...a) => mockDeleteOne('projects', ...a) },
            periods: { saveOne: (...a) => mockSaveOne('periods', ...a), deleteOne: (...a) => mockDeleteOne('periods', ...a) },
            movements: { saveOne: (...a) => mockSaveOne('movements', ...a), deleteOne: (...a) => mockDeleteOne('movements', ...a) }
        }
    };
});

const mockSendMirror = jest.fn(async () => ({ ok: true }));
jest.mock('../modules/features/pettycash/PettyCashMovementMirror.js', () => ({
    sendMovementMirror: (...args) => mockSendMirror(...args)
}));

jest.mock('../modules/config/Config.js', () => ({
    APP_CONFIG: { PETTY_CASH_MIRROR_URL: 'https://mirror.example/sync' }
}));

jest.mock('../modules/services/DetachedRestoreGuard.js', () => ({
    isDetachedRestoreSyncBlocked: jest.fn(() => false)
}));

jest.mock('../modules/services/SaveOutcomeNotifier.js', () => ({
    saveOutcomeNotifier: {
        recordLocalResult: jest.fn(),
        recordCloudResult: jest.fn()
    }
}));

import { auth } from '../modules/data/firebase.js';
import { PettyCashStore } from '../modules/features/pettycash/PettyCashStore.js';
import { PettyCashLiveSync, createPettyCashLiveSync } from '../modules/services/PettyCashLiveSync.js';
import { createPettyCashLiveSyncCoordinator } from '../modules/services/PettyCashLiveSyncCoordinator.js';

const pettyCashUiSource = fs.readFileSync(
    path.resolve(__dirname, '../modules/features/pettycash/PettyCashUI.js'),
    'utf8'
);
const appSource = fs.readFileSync(
    path.resolve(__dirname, '../app.js'),
    'utf8'
);
const voicePettyCashSource = fs.readFileSync(
    path.resolve(__dirname, '../modules/features/voice/VoicePettyCashUI.js'),
    'utf8'
);

describe('Issue #415 — Caja Chica lazy startup, active-period scope, and sync/write guards', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        auth.currentUser = { uid: 'uid-A', getIdToken: jest.fn(async () => 'tok-A') };
        PettyCashStore.setFlushDebounceMs?.(0);
        PettyCashStore.cancelScheduledFlush?.();
        PettyCashLiveSync.stop();
    });

    describe('Wiring: deferred remote startup, active-only per-period scope, UID switch & lifecycle', () => {
        test('startPettyCashSync defers Coordinator.start when not on pettycash tab and enforces DetachedRestoreGuard', () => {
            const startIdx = pettyCashUiSource.indexOf('export async function startPettyCashSync(');
            const endIdx = pettyCashUiSource.indexOf('\n// ══', startIdx + 1);
            const block = pettyCashUiSource.slice(startIdx, endIdx);
            expect(block).toContain("state.activeTab !== 'pettycash'");
            expect(block).toContain('forceLive');
            expect(block).toContain('isDetachedRestoreSyncBlocked()');
            expect(block).not.toContain('loadHistoricalPeriodMovements(pc().selectedPeriodId, { force: true })');
        });

        test('PettyCashUI scopes live movement listener per active period (SUS2 Option B1) and avoids open-period caching (CS6)', () => {
            expect(pettyCashUiSource).toContain('activeMovementPeriodIds(');
            expect(pettyCashUiSource).toContain('createPettyCashLiveSync(');
            expect(pettyCashUiSource).toContain('createPettyCashLiveSyncCoordinator(');

            const movCfgIdx = pettyCashUiSource.indexOf('function movementSyncConfig(');
            const movCfgEnd = pettyCashUiSource.indexOf('\nfunction refreshLiveMovementScope', movCfgIdx);
            const movCfgBlock = pettyCashUiSource.slice(movCfgIdx, movCfgEnd);
            expect(movCfgBlock).not.toContain('_remoteLoadedMovementPeriods.add');

            const selectIdx = pettyCashUiSource.indexOf('window.pcSelectPeriod =');
            const selectEnd = pettyCashUiSource.indexOf('\n    window.pcEditPeriod', selectIdx);
            const selectBlock = pettyCashUiSource.slice(selectIdx, selectEnd);
            expect(selectBlock).not.toContain('{ force: true }');
            expect(selectBlock).toContain('refreshLiveMovementScope()');
        });

        test('app.js stops PettyCash sync on UID switch and activates/schedules idle stop on tab change', () => {
            const switchIdx = appSource.indexOf('const _isSwitch=!!(_prevUid&&_nextUid&&_prevUid!==_nextUid)');
            const switchLine = appSource.slice(switchIdx, appSource.indexOf('\n', switchIdx));
            expect(switchLine).toContain('stopPettyCashSync');

            const tabIdx = appSource.indexOf('function _doChangeTab(tab)');
            const tabEnd = appSource.indexOf('\n// ⚡ NUEVO', tabIdx);
            const tabBlock = appSource.slice(tabIdx, tabEnd);
            expect(tabBlock).toContain('activatePettyCashSync');
            expect(tabBlock).toContain('schedulePettyCashIdleStop');
        });

        test('stopPettyCashSync resets _pcLocalLoadPromise and cancels scheduled store flushes (R1-TIMER-LEAK)', () => {
            const stopIdx = pettyCashUiSource.indexOf('window.stopPettyCashSync =');
            const stopEnd = pettyCashUiSource.indexOf('window.getPettyCashSyncRole', stopIdx);
            const stopBlock = pettyCashUiSource.slice(stopIdx, stopEnd);
            expect(stopBlock).toContain('_pcLocalLoadPromise = null');
            expect(stopBlock).toContain('PettyCashStore.cancelScheduledFlush()');
        });

        test('lifecycle hooks clear _liveSyncRequested unconditionally, flush mirror on hide, and restore on pageshow', () => {
            const idleIdx = pettyCashUiSource.indexOf('export function schedulePettyCashIdleStop(');
            const idleEnd = pettyCashUiSource.indexOf('export async function activatePettyCashSync', idleIdx);
            const idleBlock = pettyCashUiSource.slice(idleIdx, idleEnd);
            expect(idleBlock.indexOf('_liveSyncRequested = false'))
                .toBeLessThan(idleBlock.indexOf("role() === 'inactive'"));

            const globalsIdx = pettyCashUiSource.indexOf('export function registerPettyCashGlobals()');
            expect(pettyCashUiSource.slice(globalsIdx)).toContain('registerCashLifecycle();');
            const lifecycleIdx = pettyCashUiSource.indexOf('function registerCashLifecycle()');
            const lifecycleEnd = pettyCashUiSource.indexOf('function registerCashSearchGlobals()', lifecycleIdx);
            const lifecycleBlock = pettyCashUiSource.slice(lifecycleIdx, lifecycleEnd);
            expect(lifecycleBlock).toContain('pageshow');
            expect(lifecycleBlock).toContain('PettyCashStore.flushMirror()');
        });

        test('drainPendingReceiptDeletes checks local queue before calling getIdToken', () => {
            const fnIdx = pettyCashUiSource.indexOf('export async function drainPendingReceiptDeletes()');
            const fnEnd = pettyCashUiSource.indexOf('\n// ══', fnIdx + 1);
            const block = pettyCashUiSource.slice(fnIdx, fnEnd);
            expect(block).toContain('listReceiptRemoteDeletes');
            expect(block.indexOf('listReceiptRemoteDeletes')).toBeLessThan(block.indexOf('user.getIdToken()'));
        });

        test('uploadPendingReceipts enforces isDetachedRestoreSyncBlocked() before uploading (R1-DETACHED-GATE)', () => {
            const fnIdx = pettyCashUiSource.indexOf('async function uploadConfirmedReceipts(');
            expect(fnIdx).toBeGreaterThan(-1);
            const fnEnd = pettyCashUiSource.indexOf('// M3: borra el comprobante local', fnIdx + 1);
            const block = pettyCashUiSource.slice(fnIdx, fnEnd);
            expect(block).toContain('isDetachedRestoreSyncBlocked()');
            expect(block.indexOf('isDetachedRestoreSyncBlocked()')).toBeLessThan(block.indexOf('user.getIdToken()'));
        });

        test('VoicePettyCashUI.open calls close({ silent: true }) and close only notifies onClose when wasOpen (W1+CS4)', () => {
            const openIdx = voicePettyCashSource.indexOf('async open(record, bridge)');
            const closeIdx = voicePettyCashSource.indexOf('\n    close(', openIdx + 1);
            const openBlock = voicePettyCashSource.slice(openIdx, closeIdx);
            expect(openBlock).toContain('this.close({ silent: true })');

            const closeEnd = voicePettyCashSource.indexOf('async cancel()', closeIdx);
            const closeBlock = voicePettyCashSource.slice(closeIdx, closeEnd);
            expect(closeBlock).toContain('wasOpen');
            expect(closeBlock).toContain('onClose');
        });
    });

    describe('PettyCashRepository onSnapshot error callback & loadForPeriod throwOnError (SUS3)', () => {
        test('passes includeMetadataChanges and an onError callback to onSnapshot', () => {
            const actualRepo = jest.requireActual('../modules/services/PettyCashRepository.js').PettyCashRepository;
            mockOnSnapshot.mockReturnValue(() => {});
            actualRepo.projects.subscribe(() => {});
            expect(mockOnSnapshot).toHaveBeenCalledTimes(1);
            expect(mockOnSnapshot.mock.calls[0][1]).toEqual({ includeMetadataChanges: true });
            expect(typeof mockOnSnapshot.mock.calls[0][3]).toBe('function');
        });

        test('movements.loadForPeriod rejects on Firestore error instead of returning [] (SUS3)', async () => {
            const actualRepo = jest.requireActual('../modules/services/PettyCashRepository.js').PettyCashRepository;
            mockGetDocs.mockRejectedValueOnce(new Error('offline'));
            await expect(actualRepo.movements.loadForPeriod('per-closed-1')).rejects.toThrow('offline');
        });
    });

    describe('PettyCashLiveSync factory & Coordinator generation/UID isolation (SUS1, SUS2)', () => {
        test('createPettyCashLiveSync creates independent instances and shares global echo guard safely (SUS2 B1, N1)', async () => {
            expect(typeof createPettyCashLiveSync).toBe('function');
            const ls1 = createPettyCashLiveSync();
            const ls2 = createPettyCashLiveSync();
            const unsub1 = jest.fn();
            const unsub2 = jest.fn();
            let resolveApply;
            let cb1;
            ls1.start({
                projects: {
                    subscribe: (cb) => { cb1 = cb; return unsub1; },
                    onApply: () => new Promise((r) => { resolveApply = r; })
                }
            });
            ls2.start({ movements: { subscribe: () => unsub2, onApply: async () => {} } });

            const p1 = cb1([{ id: 'p1' }]);
            expect(window._isApplyingRemoteData).toBe(true);
            ls2.stop();
            expect(unsub2).toHaveBeenCalledTimes(1);
            expect(unsub1).not.toHaveBeenCalled();
            expect(ls1.isActive()).toBe(true);
            expect(window._isApplyingRemoteData).toBe(true);
            resolveApply();
            await p1;
            ls1.stop();
        });

        test('R2-N1-STUCK-FLAG: overlapping out-of-order guardedApply calls release window._isApplyingRemoteData', async () => {
            jest.useFakeTimers();
            try {
                const ls1 = createPettyCashLiveSync();
                const ls2 = createPettyCashLiveSync();
                let resolveA;
                let resolveB;
                const pA = ls1.applyGuarded(() => new Promise((r) => { resolveA = r; }), []);
                const pB = ls2.applyGuarded(() => new Promise((r) => { resolveB = r; }), []);
                expect(window._isApplyingRemoteData).toBe(true);

                // B finishes first; advancing past ECHO_GUARD_MS must keep flag true while A is active
                resolveB();
                await pB;
                jest.advanceTimersByTime(600);
                expect(window._isApplyingRemoteData).toBe(true);

                // A finishes later; advancing past ECHO_GUARD_MS must clear the flag
                resolveA();
                await pA;
                jest.advanceTimersByTime(600);
                expect(window._isApplyingRemoteData).toBe(false);
            } finally {
                jest.useRealTimers();
            }
        });

        test('PettyCashLiveSync ignores stale snapshot callbacks after stop() or replace()', async () => {
            let capturedCb = null;
            const onApplyOld = jest.fn();
            const onApplyNew = jest.fn();
            PettyCashLiveSync.start({
                projects: {
                    subscribe: (cb) => { capturedCb = cb; return () => {}; },
                    onApply: onApplyOld
                }
            });
            PettyCashLiveSync.replace('projects', {
                subscribe: () => () => {},
                onApply: onApplyNew
            });
            await capturedCb([{ id: 'stale-1' }]);
            expect(onApplyOld).not.toHaveBeenCalled();

            PettyCashLiveSync.stop();
            await capturedCb([{ id: 'stale-2' }]);
            expect(onApplyOld).not.toHaveBeenCalled();
        });

        test('Coordinator switches UID cleanly (SUS1) and exposes uid() (R1-CS3)', async () => {
            const leaseStore = {
                acquireLease: jest.fn(async () => true),
                renewLease: jest.fn(async () => true),
                releaseLease: jest.fn(async () => true)
            };
            const liveSync = createPettyCashLiveSync();
            const coord = createPettyCashLiveSyncCoordinator({
                leaseStore,
                liveSync,
                channelFactory: () => ({ onmessage: null, postMessage: jest.fn(), close: jest.fn() }),
                setIntervalFn: () => 1,
                clearIntervalFn: () => {}
            });
            const cfg = {
                projects: { subscribe: () => () => {}, onApply: async () => {} },
                periods: { subscribe: () => () => {}, onApply: async () => {} },
                movements: { subscribe: () => () => {}, onApply: async () => {} }
            };
            expect(await coord.start({ uid: 'uid-A', config: cfg })).toBe('leader');
            expect(coord.uid()).toBe('uid-A');
            expect(await coord.start({ uid: 'uid-B', config: cfg })).toBe('leader');
            expect(coord.uid()).toBe('uid-B');
            await coord.stop();
            expect(coord.uid()).toBeNull();
        });

        test('Coordinator aborts start() if stop() runs while releasing previous lease (SUS1 race)', async () => {
            let resolveRelease;
            const leaseStore = {
                acquireLease: jest.fn(async () => true),
                renewLease: jest.fn(async () => true),
                releaseLease: jest.fn(() => new Promise((r) => { resolveRelease = r; }))
            };
            const liveSync = { start: jest.fn(() => true), stop: jest.fn(), replace: jest.fn(() => true) };
            const coord = createPettyCashLiveSyncCoordinator({
                leaseStore,
                liveSync,
                channelFactory: () => ({ onmessage: null, postMessage: jest.fn(), close: jest.fn() }),
                setIntervalFn: () => 1,
                clearIntervalFn: () => {}
            });
            const cfg = {
                projects: { subscribe: () => () => {}, onApply: async () => {} },
                periods: { subscribe: () => () => {}, onApply: async () => {} },
                movements: { subscribe: () => () => {}, onApply: async () => {} }
            };
            await coord.start({ uid: 'uid-A', config: cfg });
            liveSync.start.mockClear();

            const switchPromise = coord.start({ uid: 'uid-B', config: cfg });
            const stopPromise = coord.stop();
            resolveRelease(true);
            const [role] = await Promise.all([switchPromise, stopPromise]);
            expect(role).toBe('inactive');
            expect(liveSync.start).not.toHaveBeenCalled();
            expect(coord.uid()).toBeNull();
        });

        test('Coordinator drops stale acquireLease if stop() happened while awaiting', async () => {
            let resolveLease;
            const leaseStore = {
                acquireLease: jest.fn(() => new Promise((r) => { resolveLease = r; })),
                renewLease: jest.fn(async () => true),
                releaseLease: jest.fn(async () => true)
            };
            const liveSync = { start: jest.fn(() => true), stop: jest.fn(), replace: jest.fn(() => true) };
            const coord = createPettyCashLiveSyncCoordinator({
                leaseStore,
                liveSync,
                channelFactory: () => ({ onmessage: null, postMessage: jest.fn(), close: jest.fn() }),
                setIntervalFn: () => 1,
                clearIntervalFn: () => {}
            });
            const cfg = {
                projects: { subscribe: () => () => {}, onApply: async () => {} },
                periods: { subscribe: () => () => {}, onApply: async () => {} },
                movements: { subscribe: () => () => {}, onApply: async () => {} }
            };
            const startPromise = coord.start({ uid: 'uid-A', config: cfg });
            await coord.stop();
            resolveLease(true);
            await startPromise;
            expect(liveSync.start).not.toHaveBeenCalled();
            expect(leaseStore.releaseLease).toHaveBeenCalled();
        });

        test('Coordinator follower applies snapshots with echo guard', async () => {
            let followerChannel;
            const leaseStore = {
                acquireLease: jest.fn(async () => false),
                renewLease: jest.fn(async () => false),
                releaseLease: jest.fn(async () => true)
            };
            const applyGuarded = jest.fn(async (fn, items) => fn(items));
            const liveSync = { start: jest.fn(), stop: jest.fn(), applyGuarded };
            const coord = createPettyCashLiveSyncCoordinator({
                leaseStore,
                liveSync,
                channelFactory: () => {
                    followerChannel = { onmessage: null, postMessage: jest.fn(), close: jest.fn() };
                    return followerChannel;
                },
                setIntervalFn: () => 1,
                clearIntervalFn: () => {}
            });
            const onApply = jest.fn(async () => {});
            await coord.start({
                uid: 'uid-A',
                config: {
                    projects: { subscribe: () => () => {}, onApply },
                    periods: { subscribe: () => () => {}, onApply: async () => {} },
                    movements: { subscribe: () => () => {}, onApply: async () => {} }
                }
            });
            await followerChannel.onmessage({ data: { type: 'snapshot', collection: 'projects', scopeKey: '', items: [{ id: 'p1' }] } });
            expect(applyGuarded).toHaveBeenCalledTimes(1);
            expect(onApply).toHaveBeenCalledWith([{ id: 'p1' }]);
            await coord.stop();
        });
    });

    describe('PettyCashStore ownerUid, mid-flush UID abort (CS1), mirror safety (W3/W5) & timer cancel', () => {
        test('flushMirror does not call user.getIdToken() when mirror outbox has 0 pending items', async () => {
            mockGetAll.mockResolvedValueOnce([]);
            await PettyCashStore.flushMirror();
            expect(auth.currentUser.getIdToken).not.toHaveBeenCalled();
        });

        test('flush skips pettyCashOutbox entries owned by a different UID', async () => {
            mockGetAll.mockResolvedValueOnce([
                { key: 1, op: 'save', col: 'movements', id: 'm-other', ownerUid: 'uid-B', data: { id: 'm-other' }, status: 'pending' },
                { key: 2, op: 'save', col: 'movements', id: 'm-mine', ownerUid: 'uid-A', data: { id: 'm-mine' }, status: 'pending' }
            ]);
            await PettyCashStore.flush();
            expect(mockSaveOne).toHaveBeenCalledTimes(1);
            expect(mockSaveOne).toHaveBeenCalledWith('movements', { id: 'm-mine' }, expect.any(Object));
        });

        test('CS1: mid-flush UID switch aborts before item 2 and does not delete item 2 from outbox', async () => {
            mockGetAll.mockResolvedValueOnce([
                { key: 1, op: 'save', col: 'movements', id: 'm1', ownerUid: 'uid-A', data: { id: 'm1' }, status: 'pending' },
                { key: 2, op: 'save', col: 'movements', id: 'm2', ownerUid: 'uid-A', data: { id: 'm2' }, status: 'pending' }
            ]);
            mockSaveOne.mockImplementationOnce(async () => {
                auth.currentUser = { uid: 'uid-B', getIdToken: jest.fn(async () => 'tok-B') };
                return { ok: true };
            });

            await PettyCashStore.flush();
            expect(mockSaveOne).toHaveBeenCalledTimes(1);
            expect(mockDelete).not.toHaveBeenCalledWith('pettyCashOutbox', 2);
        });

        test('R1-CS1-GAP: mid-flushMirror UID switch aborts before entry 2', async () => {
            mockGetAll.mockResolvedValueOnce([
                { id: 'm1', op: 'save', ts: 10, status: 'pending', ownerUid: 'uid-A', data: { id: 'm1' } },
                { id: 'm2', op: 'save', ts: 20, status: 'pending', ownerUid: 'uid-A', data: { id: 'm2' } }
            ]);
            mockSendMirror.mockImplementationOnce(async () => {
                auth.currentUser = { uid: 'uid-B', getIdToken: jest.fn(async () => 'tok-B') };
                return { ok: true };
            });
            await PettyCashStore.flushMirror();
            expect(mockSendMirror).toHaveBeenCalledTimes(1);
        });

        test('flushMirror error handler does not overwrite newer edit OR resurrect deleted/null entry (W3)', async () => {
            const oldEntry = { id: 'm1', op: 'save', ts: 100, status: 'pending', ownerUid: 'uid-A', data: { id: 'm1', amount: 10 } };
            const newerEntry = { id: 'm1', op: 'save', ts: 200, status: 'pending', ownerUid: 'uid-A', data: { id: 'm1', amount: 99 } };
            mockGetAll.mockResolvedValueOnce([oldEntry]);
            mockSendMirror.mockRejectedValueOnce(new Error('network fail'));
            mockGet.mockResolvedValueOnce(newerEntry);

            await PettyCashStore.flushMirror();
            expect(mockUpdate.mock.calls.filter(([store]) => store === 'pettyCashMirrorOutbox')).toHaveLength(0);

            // Deleted/wiped entry (current === null) must not be resurrected
            mockGetAll.mockResolvedValueOnce([oldEntry]);
            mockSendMirror.mockRejectedValueOnce(new Error('network fail'));
            mockGet.mockResolvedValueOnce(null);

            await PettyCashStore.flushMirror();
            expect(mockUpdate.mock.calls.filter(([store]) => store === 'pettyCashMirrorOutbox')).toHaveLength(0);
        });

        test('coalesces rapid consecutive saves for both Firestore outbox AND mirror (W5) and cancelScheduledFlush cancels timers (R1-TIMER-LEAK)', async () => {
            const outbox = [];
            const mirror = new Map();
            let nextKey = 1;
            mockUpdate.mockImplementation(async (store, val) => {
                if (store === 'pettyCashOutbox') {
                    const entry = { ...val, key: val.key || nextKey++ };
                    const idx = outbox.findIndex((e) => e.key === entry.key);
                    if (idx >= 0) outbox[idx] = entry;
                    else outbox.push(entry);
                } else if (store === 'pettyCashMirrorOutbox') {
                    mirror.set(val.id, { ...val });
                }
                return true;
            });
            mockGetAll.mockImplementation(async (store) => {
                if (store === 'pettyCashOutbox') return [...outbox];
                if (store === 'pettyCashMirrorOutbox') return [...mirror.values()];
                return [];
            });
            mockGet.mockImplementation(async (store, id) => {
                if (store === 'pettyCashMirrorOutbox') return mirror.get(id) || null;
                return null;
            });
            mockDelete.mockImplementation(async (store, key) => {
                if (store === 'pettyCashOutbox') {
                    const idx = outbox.findIndex((e) => e.key === key);
                    if (idx >= 0) outbox.splice(idx, 1);
                } else if (store === 'pettyCashMirrorOutbox') {
                    mirror.delete(key);
                }
                return true;
            });

            PettyCashStore.setFlushDebounceMs(40);
            await PettyCashStore.save('movements', { id: 'm-fast', amount: 10, updatedAt: 1 });
            await PettyCashStore.save('movements', { id: 'm-fast', amount: 20, updatedAt: 2 });
            await PettyCashStore.save('movements', { id: 'm-fast', amount: 30, updatedAt: 3 });

            expect(mockSaveOne).toHaveBeenCalledTimes(0);
            expect(mockSendMirror).toHaveBeenCalledTimes(0);
            await new Promise((r) => setTimeout(r, 90));
            expect(mockSaveOne).toHaveBeenCalledTimes(1);
            expect(mockSendMirror).toHaveBeenCalledTimes(1);

            // Now test cancelScheduledFlush prevents post-logout flush
            mockSaveOne.mockClear();
            mockSendMirror.mockClear();
            await PettyCashStore.save('movements', { id: 'm-cancel', amount: 50, updatedAt: 4 });
            PettyCashStore.cancelScheduledFlush();
            await new Promise((r) => setTimeout(r, 90));
            expect(mockSaveOne).toHaveBeenCalledTimes(0);
            expect(mockSendMirror).toHaveBeenCalledTimes(0);
        });

        test('hasPendingOutbox / hasPendingMirror detect pending work locally without remote calls', async () => {
            mockGetAll.mockResolvedValueOnce([
                { key: 1, status: 'pending', ownerUid: 'uid-A' }
            ]);
            expect(await PettyCashStore.hasPendingOutbox('uid-A')).toBe(true);
            mockGetAll.mockResolvedValueOnce([
                { key: 1, status: 'pending', ownerUid: 'uid-B' }
            ]);
            expect(await PettyCashStore.hasPendingOutbox('uid-A')).toBe(false);
            expect(auth.currentUser.getIdToken).not.toHaveBeenCalled();
        });
    });
});
