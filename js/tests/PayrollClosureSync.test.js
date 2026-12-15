import {
    auth,
    documentId,
    getDocs,
    getDoc,
    limit as firestoreLimit,
    onSnapshot,
    orderBy,
    query,
    runTransaction,
    startAfter,
    where
} from '../modules/data/firebase.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';
import { buildPayrollClosure, buildPayrollClosureId, promoteLegacyPayrollClosure, voidPayrollClosure } from '../modules/features/payroll/PayrollClosure.js';
import { buildPayrollPreviewFingerprint } from '../modules/features/payroll/PayrollLoanSettlement.js';
import { PayrollClosureConflictError } from '../modules/features/payroll/PayrollClosureStore.js';
import { PayrollClosureRepository } from '../modules/features/payroll/PayrollClosureRepository.js';
import { _payrollClosureRepositoryInternals } from '../modules/features/payroll/PayrollClosureRepository.js';
import { PayrollClosureSync } from '../modules/features/payroll/PayrollClosureSync.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';
import fs from 'fs';
import path from 'path';

const APP_SOURCE = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
const FIRESTORE_INDEXES = JSON.parse(fs.readFileSync(
    path.resolve(__dirname, '../../firestore.indexes.json'),
    'utf8'
));

function closure(fingerprint, overrides = {}) {
    return buildPayrollClosure({
        periodStart: '2026-08-01',
        periodEnd: '2026-08-15',
        rows: [{
            id: 1,
            _employeeId: 'employee-1',
            _employeeName: 'Ada',
            _number: '1',
            _brutoOriginal: 1000,
            monto: 1000
        }],
        fingerprint,
        closedAt: 100,
        ...overrides
    });
}

function scopedClosure(projectId, marker = 'scoped', overrides = {}) {
    const rows = [{
        id: 1,
        _employeeId: `employee-${marker}`,
        _employeeName: 'Ada',
        _number: '1',
        _brutoOriginal: 1000,
        monto: 1000
    }];
    const input = {
        projectId,
        periodStart: '2026-08-01',
        periodEnd: '2026-08-15',
        rows
    };
    return buildPayrollClosure({
        ...input,
        fingerprint: buildPayrollPreviewFingerprint(input),
        closedAt: 100,
        ...overrides
    });
}

function docSnapshot(value) {
    return {
        id: value?.id,
        exists: () => Boolean(value),
        data: () => value
    };
}

describe('PayrollClosureRepository', () => {
    beforeEach(() => {
        auth.currentUser = { uid: 'user-1' };
        runTransaction.mockReset();
        getDocs.mockReset();
        getDoc.mockReset();
        firestoreLimit.mockClear();
        onSnapshot.mockReset();
        orderBy.mockClear();
        query.mockClear();
        documentId.mockClear();
        startAfter.mockClear();
        where.mockClear();
    });

    afterEach(() => {
        delete auth.currentUser;
    });

    test('creates a dedicated immutable document and makes an exact retry a no-op', async () => {
        let remote = null;
        const set = jest.fn((_ref, value) => { remote = JSON.parse(JSON.stringify(value)); });
        runTransaction.mockImplementation(async (_db, operation) => operation({
            get: jest.fn(async () => docSnapshot(remote)),
            set
        }));
        const original = closure('cloud-idempotent');

        await expect(PayrollClosureRepository.saveOne(original)).resolves.toMatchObject({
            written: true,
            closure: { id: original.id }
        });
        await expect(PayrollClosureRepository.saveOne(original)).resolves.toMatchObject({
            written: false,
            closure: { id: original.id }
        });
        expect(set).toHaveBeenCalledTimes(1);
    });

    test('preserves the first void audit and rejects different canonical content', async () => {
        const original = closure('cloud-conflict');
        let remote = voidPayrollClosure(original, { voidedAt: 200, voidedBy: 'first' });
        const set = jest.fn((_ref, value) => { remote = value; });
        runTransaction.mockImplementation(async (_db, operation) => operation({
            get: jest.fn(async () => docSnapshot(remote)),
            set
        }));

        await expect(PayrollClosureRepository.saveOne(
            voidPayrollClosure(original, { voidedAt: 300, voidedBy: 'second' })
        )).resolves.toMatchObject({
            written: false,
            closure: { voidedBy: 'first' }
        });
        await expect(PayrollClosureRepository.saveOne({
            ...original,
            totals: { ...original.totals, net: 999 }
        })).rejects.toBeInstanceOf(PayrollClosureConflictError);
        expect(set).not.toHaveBeenCalled();
    });

    test('does not conflict when Firestore-shaped detail keys arrive in a different order', async () => {
        const original = closure('cloud-canonical-details', {
            adjustments: {
                bonuses: [{ employeeId: 'employee-1', detail: { concept: 'Attendance', amount: 50 } }],
                deductions: []
            }
        });
        let remote = JSON.parse(JSON.stringify(original));
        remote.adjustments = {
            deductions: [],
            bonuses: [{ detail: { amount: 50, concept: 'Attendance' }, employeeId: 'employee-1' }]
        };
        const set = jest.fn((_ref, value) => { remote = value; });
        runTransaction.mockImplementation(async (_db, operation) => operation({
            get: jest.fn(async () => docSnapshot(remote)),
            set
        }));

        await expect(PayrollClosureRepository.saveOne(original)).resolves.toMatchObject({
            written: false,
            closure: { id: original.id }
        });
        expect(set).not.toHaveBeenCalled();
    });

    test('fails instead of silently dropping a write when the session disappears', async () => {
        delete auth.currentUser;
        await expect(PayrollClosureRepository.saveOne(closure('no-session')))
            .rejects.toThrow('sesión');
        expect(runTransaction).not.toHaveBeenCalled();
    });

    test('paginates at ten summaries without eagerly returning closure detail', async () => {
        const first = closure('remote-page-1', { closedAt: 300 });
        const second = closure('remote-page-2', { closedAt: 200 });
        getDocs.mockResolvedValue({
            docs: [first, second].map(value => docSnapshot(value))
        });

        await expect(PayrollClosureRepository.loadPage({ limit: 2 })).resolves.toEqual({
            items: [
                expect.not.objectContaining({ rows: expect.anything() }),
                expect.not.objectContaining({ rows: expect.anything() })
            ],
            nextCursor: { closedAt: 200, id: second.id }
        });
        expect(firestoreLimit).toHaveBeenCalledWith(2);
    });

    test('fetches detail and exact-period records only on targeted requests', async () => {
        const original = closure('targeted-detail');
        getDoc.mockResolvedValue(docSnapshot(original));
        getDocs.mockResolvedValue({ docs: [docSnapshot(original)] });

        await expect(PayrollClosureRepository.loadById(original.id)).resolves.toEqual(original);
        await expect(PayrollClosureRepository.loadByPeriod(
            original.periodStart,
            original.periodEnd
        )).resolves.toEqual([original]);
        expect(where).toHaveBeenCalledWith('periodStart', '==', original.periodStart);
        expect(where).toHaveBeenCalledWith('periodEnd', '==', original.periodEnd);
    });

    test('declares the composite index used by filtered cursor pages', () => {
        expect(FIRESTORE_INDEXES.indexes).toContainEqual(expect.objectContaining({
            collectionGroup: 'payrollClosures',
            fields: expect.arrayContaining([
                { fieldPath: 'status', order: 'ASCENDING' },
                { fieldPath: 'closedAt', order: 'DESCENDING' },
                { fieldPath: '__name__', order: 'DESCENDING' }
            ])
        }));
    });
});

describe('Payroll closure outbox and pull sync', () => {
    let outbox;

    beforeEach(() => {
        outbox = [];
        indexedDBService.getAll.mockImplementation(async store =>
            store === 'mainSyncOutbox' ? JSON.parse(JSON.stringify(outbox)) : []
        );
        indexedDBService.update.mockImplementation(async (store, value) => {
            if (store !== 'mainSyncOutbox') return value.id;
            const saved = { ...JSON.parse(JSON.stringify(value)), key: value.key || outbox.length + 1 };
            const index = outbox.findIndex(item => item.key === saved.key);
            if (index >= 0) outbox[index] = saved;
            else outbox.push(saved);
            return saved.key;
        });
        indexedDBService.delete.mockImplementation(async (_store, key) => {
            outbox = outbox.filter(item => item.key !== key);
        });
        indexedDBService.acquireLease.mockResolvedValue(true);
        indexedDBService.renewLease.mockResolvedValue(true);
        indexedDBService.releaseLease.mockResolvedValue(true);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('coalesces pending writes by closure id and flushes the newest status', async () => {
        const original = closure('outbox');
        const voided = voidPayrollClosure(original, { voidedAt: 200, voidedBy: 'operator' });
        await MainSyncStore.enqueuePayrollClosure(original);
        await MainSyncStore.enqueuePayrollClosure(voided);
        expect(outbox).toHaveLength(1);
        expect(outbox[0]).toMatchObject({
            kind: 'payrollClosure',
            closureId: original.id,
            closure: { status: 'voided' }
        });

        const savePayrollClosure = jest.fn().mockResolvedValue(undefined);
        await MainSyncStore.flush({
            hasSession: () => true,
            isApplyingRemote: () => false,
            isPaused: () => false,
            cloudWatermark: () => 0,
            savePayrollClosure,
            onCloudResult: jest.fn()
        });
        expect(savePayrollClosure).toHaveBeenCalledWith(expect.objectContaining({
            id: original.id,
            status: 'voided'
        }));
        expect(outbox).toHaveLength(0);
    });

    test('uploads bundle employee payment state before publishing its closure', async () => {
        const original = closure('bundle-order');
        outbox.push({
            key: `payroll:${original.id}`,
            kind: 'payrollClosureBundle',
            closureId: original.id,
            closure: original,
            employees: [{ id: 'employee-1', loans: [{ payments: [{ id: 'payment-1' }] }] }],
            schemaVersion: 3,
            status: 'pending'
        });
        const calls = [];
        await MainSyncStore.flush({
            hasSession: () => true,
            isApplyingRemote: () => false,
            isPaused: () => false,
            cloudWatermark: () => 0,
            savePayrollEmployees: jest.fn(async () => { calls.push('employees'); }),
            savePayrollClosure: jest.fn(async () => { calls.push('closure'); }),
            onCloudResult: jest.fn()
        });

        expect(calls).toEqual(['employees', 'closure']);
        expect(outbox).toHaveLength(0);
    });

    test('retains a payroll bundle and never publishes the closure when employee upload fails', async () => {
        const original = closure('bundle-retry');
        outbox.push({
            key: `payroll:${original.id}`,
            kind: 'payrollClosureBundle',
            closureId: original.id,
            closure: original,
            employees: [{ id: 'employee-1' }],
            schemaVersion: 3,
            status: 'pending'
        });
        const savePayrollClosure = jest.fn();
        await MainSyncStore.flush({
            hasSession: () => true,
            isApplyingRemote: () => false,
            isPaused: () => false,
            cloudWatermark: () => 0,
            savePayrollEmployees: jest.fn().mockRejectedValue(new Error('offline')),
            savePayrollClosure,
            onCloudResult: jest.fn()
        });

        expect(savePayrollClosure).not.toHaveBeenCalled();
        expect(outbox).toHaveLength(1);
        expect(outbox[0]).toMatchObject({ status: 'pending', attempts: 1 });
    });

    test('records atomically, pages summaries, and imports only targeted detail or periods', async () => {
        const first = closure('sync-first');
        const second = closure('sync-second', { closedAt: 200 });
        const localStore = {
            importRemote: jest.fn(async value => value),
            saveWithEmployees: jest.fn(async value => value)
        };
        const remoteRepository = {
            loadPage: jest.fn().mockResolvedValue({ items: [{ id: second.id }], nextCursor: null }),
            loadById: jest.fn().mockResolvedValue(second),
            loadByPeriod: jest.fn().mockResolvedValue([second])
        };
        const sync = new PayrollClosureSync({ localStore, remoteRepository, outbox: MainSyncStore });

        await sync.record(first, {
            employees: [{ id: 'employee-1' }],
            schemaVersion: 3,
            queuedAt: 123
        });
        expect(localStore.saveWithEmployees).toHaveBeenCalledWith(
            first,
            [{ id: 'employee-1' }],
            { enqueueCloud: true, schemaVersion: 3, queuedAt: 123 }
        );
        await expect(sync.pullPage({ limit: 10 })).resolves.toEqual({
            items: [{ id: second.id }],
            nextCursor: null
        });
        expect(localStore.importRemote).not.toHaveBeenCalled();
        await expect(sync.pullDetail(second.id)).resolves.toEqual(second);
        expect(localStore.importRemote).toHaveBeenLastCalledWith(second, { scope: null,isCurrent:expect.any(Function) });
        await expect(sync.pullPeriod(second.periodStart, second.periodEnd)).resolves.toMatchObject({
            imported: 1,
            conflicts: []
        });
    });

    test('scans remote cursor pages until a date-filtered history page is filled', async () => {
        const outside = closure('outside-period', {
            periodStart: '2026-06-01',
            periodEnd: '2026-06-15',
            closedAt: 300
        });
        const matching = closure('matching-period', {
            periodStart: '2026-08-01',
            periodEnd: '2026-08-15',
            closedAt: 200
        });
        const remoteRepository = {
            loadPage: jest.fn()
                .mockResolvedValueOnce({
                    items: [outside],
                    nextCursor: { closedAt: outside.closedAt, id: outside.id }
                })
                .mockResolvedValueOnce({ items: [matching], nextCursor: null })
        };
        const sync = new PayrollClosureSync({
            localStore: { importRemote: jest.fn(async value => value) },
            remoteRepository,
            outbox: MainSyncStore
        });

        await expect(sync.pullPage({
            limit: 10,
            periodStart: '2026-08-10',
            periodEnd: '2026-08-31'
        })).resolves.toEqual({ items: [matching], nextCursor: null });
        expect(remoteRepository.loadPage).toHaveBeenNthCalledWith(2, expect.objectContaining({
            cursor: { closedAt: outside.closedAt, id: outside.id }
        }));
    });

    test('does not hydrate closure history or start a broad listener at login', () => {
        expect(APP_SOURCE).toContain('PayrollClosureLiveSync.start(');
        expect(APP_SOURCE).toContain('PayrollClosureLiveSync.stop(');
        expect(APP_SOURCE).toContain('isProjectsEnabled');
        expect(APP_SOURCE).toContain('captureScopedScope');
        expect(APP_SOURCE).toContain('projectContext.subscribe');
    });
});

describe('Payroll closure B3.3/B3.5 scoped seams', () => {
    const A = 'PRJ-B33-A';
    const B = 'PRJ-B33-B';
    const scopeA = { projectId: A, defaultProjectId: A };

    beforeEach(() => {
        auth.currentUser = { uid: 'user-1' };
        localStorage.setItem('asistencia_default_project_id', A);
        setProjectsEnabled(true); replaceEntityScope({ enabled: true, projectId: A, defaultProjectId: A });
        getDocs.mockReset(); getDoc.mockReset(); runTransaction.mockReset(); where.mockClear();
        onSnapshot.mockReset(); orderBy.mockClear(); query.mockClear(); documentId.mockClear();
    });

    afterEach(() => {
        setProjectsEnabled(false); resetEntityScope(); localStorage.clear(); delete auth.currentUser;
    });

    test('scopes page queries and promotes default legacy rows before returning summaries', async () => {
        const native = scopedClosure(A, 'native-b33');
        const legacy = closure('legacy-b33', { supersedesId: 'previous-b33' });
        const set = jest.fn();
        getDocs.mockResolvedValueOnce({ docs: [docSnapshot(native)] })
            .mockResolvedValueOnce({ docs: [docSnapshot(legacy)] });
        // M1: la segunda lectura de la transacción es el cerrojo (aún no existe).
        runTransaction.mockImplementation(async (_db, operation) => operation({ get: jest.fn().mockResolvedValueOnce(docSnapshot(legacy)).mockResolvedValue(docSnapshot(null)), set }));

        const page = await _payrollClosureRepositoryInternals.loadPageScoped({ limit: 10 }, scopeA);
        expect(page.items).toHaveLength(2);
        expect(page.items.every(item => !item.rows)).toBe(true);
        expect(page.items.every(item => item.projectId === A)).toBe(true);
        expect(page.items.every(item => Object.prototype.hasOwnProperty.call(item, 'identityKind'))).toBe(true);
        expect(where).toHaveBeenCalledWith('projectId', '==', A);
        expect(set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ schemaVersion: 3, projectId: A, identityKind: 'promoted-legacy', id: legacy.id, fingerprint: legacy.fingerprint, rows: legacy.rows, totals: legacy.totals, supersedesId: legacy.supersedesId }));
        expect(set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sourceId: legacy.id, kind: 'promotion', targetId: legacy.id, projectId: A }));
    });

    test('strips scoped metadata from schema2 summaries', () => {
        const legacy = closure('legacy-summary-shape-b33');
        const summary = _payrollClosureRepositoryInternals.closureSummary({
            ...legacy,
            projectId: A,
            identityKind: 'promoted-legacy',
            ownershipToken: 'forged-token'
        });

        expect(summary).toMatchObject({
            schemaVersion: 2,
            projectId: null,
            identityKind: null,
            ownershipToken: null
        });
    });

    test('subscribes with the captured project query and drops stale callbacks', () => {
        const native = scopedClosure(A, 'recent-b33');
        const onChange = jest.fn();
        const onError = jest.fn();
        let notify;
        onSnapshot.mockImplementation((_ref, callback) => {
            notify = callback;
            return 'unsubscribe';
        });

        expect(_payrollClosureRepositoryInternals.subscribeRecentScoped(
            onChange, { limit: 3, onError }, scopeA
        )).toBe('unsubscribe');
        expect(where).toHaveBeenCalledWith('projectId', '==', A);
        expect(orderBy).toHaveBeenCalledWith('closedAt', 'desc');
        expect(firestoreLimit).toHaveBeenCalledWith(3);

        notify({ docs: [docSnapshot(native)], metadata: { hasPendingWrites: false } });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith([
            expect.objectContaining({
                projectId: A,
                identityKind: null,
                ownershipToken: null
            })
        ]);

        replaceEntityScope({ enabled: true, projectId: B, defaultProjectId: A });
        notify({ docs: [docSnapshot(native)], metadata: { hasPendingWrites: false } });
        setProjectsEnabled(false);
        notify({ docs: [docSnapshot(native)], metadata: { hasPendingWrites: false } });

        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledTimes(2);
        expect(onError.mock.calls[0][0]).toMatchObject({ code: 'PAYROLL_CLOSURE_STALE_READ' });
        expect(onError.mock.calls[1][0]).toMatchObject({ code: 'PAYROLL_CLOSURE_STALE_READ' });
    });

    test('rejects forged scoped summaries and never presents schema2 as scoped', () => {
        const native = scopedClosure(A, 'forged-b33');
        const legacy = closure('legacy-summary-b33');
        const onChange = jest.fn();
        const onError = jest.fn();
        let notify;
        onSnapshot.mockImplementation((_ref, callback) => {
            notify = callback;
            return () => {};
        });
        _payrollClosureRepositoryInternals.subscribeRecentScoped(onChange, { onError }, scopeA);

        notify({
            docs: [
                docSnapshot(legacy),
                docSnapshot({ ...native, ownershipToken: 'forged-token' })
            ],
            metadata: { hasPendingWrites: false }
        });

        expect(onChange).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
    });

    test('period queries reject schema2 as scoped for a non-default project', async () => {
        const scopeB = { projectId: B, defaultProjectId: A };
        replaceEntityScope({ enabled: true, projectId: B, defaultProjectId: A });
        getDocs.mockResolvedValue({ docs: [docSnapshot(closure('hidden-b33'))] });
        await expect(_payrollClosureRepositoryInternals.loadByPeriodScoped(
            '2026-08-01', '2026-08-15', scopeB
        )).rejects.toBeInstanceOf(Error);
        expect(getDocs).toHaveBeenCalledTimes(1);
        expect(where).toHaveBeenCalledWith('projectId', '==', B);
        expect(where).not.toHaveBeenCalledWith('schemaVersion', '==', 2);
    });

    test('repository detail rejects stale completion', async () => {
        const nativeA = { ...closure('detail-a-b33'), schemaVersion: 3, projectId: A };
        getDoc.mockResolvedValue(docSnapshot({ ...nativeA, projectId: B })); await expect(_payrollClosureRepositoryInternals.loadByIdScoped('cross-owner-b33', scopeA)).resolves.toBeNull();
        let resolveDetail;
        getDoc.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve; }));
        const pending = _payrollClosureRepositoryInternals.loadByIdScoped('stale-b33', scopeA);
        replaceEntityScope({ enabled: true, projectId: B, defaultProjectId: A });
        resolveDetail(docSnapshot(nativeA));
        await expect(pending).rejects.toMatchObject({ code: 'PAYROLL_CLOSURE_STALE_READ' });
    });

    test('rejects a mixed valid and hostile scoped batch before any local import', async () => {
        const valid = scopedClosure(A, 'valid-b35');
        const promoted = promoteLegacyPayrollClosure(closure('promoted-b35'), A);
        const hostile = [
            scopedClosure(B, 'owner-b35'),
            { ...scopedClosure(A, 'native-id-b35'), id: 'PAYROLL-CLOSURE-forged' },
            closure('schema2-b35'),
            { ...promoted, ownershipToken: 'forged-token' }
        ];
        for (const forged of hostile) {
            const localStore = { importRemote: jest.fn() };
            const sync = new PayrollClosureSync({ localStore, remoteRepository: {} });
            await expect(sync.importClosures([valid, forged])).rejects.toBeInstanceOf(Error);
            expect(localStore.importRemote).not.toHaveBeenCalled();
        }
        const pageSync = new PayrollClosureSync({
            localStore: { importRemote: jest.fn() },
            remoteRepository: {
                loadPage: jest.fn().mockResolvedValue({
                    items: [valid, hostile[0]].map(_payrollClosureRepositoryInternals.closureSummary),
                    nextCursor: null
                })
            }
        });
        await expect(pageSync.pullPage()).rejects.toBeInstanceOf(Error);
    });
    test('rejects cross-owner and stale detail completion before persistence', async () => {
        const nativeA = scopedClosure(A, 'detail-a-b35');
        const nativeB = scopedClosure(B, 'detail-b-b35', {
            periodStart: nativeA.periodStart,
            periodEnd: nativeA.periodEnd
        });
        const localStore = { importRemote: jest.fn(async value => value) };
        const remoteRepository = { loadById: jest.fn().mockResolvedValue(nativeB) };
        const sync = new PayrollClosureSync({ localStore, remoteRepository });
        await expect(sync.pullDetail(nativeA.id)).rejects.toBeInstanceOf(Error);
        expect(localStore.importRemote).not.toHaveBeenCalled();
        let resolveDetail;
        remoteRepository.loadById.mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve; }));
        const pending = sync.pullDetail(nativeA.id);
        replaceEntityScope({ enabled: true, projectId: B, defaultProjectId: A });
        resolveDetail(nativeA);
        await expect(pending).rejects.toMatchObject({ code: 'PAYROLL_CLOSURE_STALE_READ' });
        expect(localStore.importRemote).not.toHaveBeenCalled();
    });

    test('manual subscription hydrates matching detail and permits a newer voided status', async () => {
        const native = scopedClosure(A, 'subscription-b35');
        const summary = _payrollClosureRepositoryInternals.closureSummary(native);
        const detail = voidPayrollClosure(native, { voidedAt: 200, voidedBy: 'remote' });
        let notify;
        const localStore = { importRemote: jest.fn(async value => value) };
        const remoteRepository = {
            subscribeRecent: jest.fn(callback => { notify = callback; return 'unsubscribe'; }),
            loadById: jest.fn().mockResolvedValue(detail)
        };
        const sync = new PayrollClosureSync({ localStore, remoteRepository });
        const applied = new Promise((resolve, reject) =>
            expect(sync.subscribeRecent(resolve, { onError: reject })).toBe('unsubscribe'));
        notify([summary]);
        await expect(applied).resolves.toMatchObject({ imported: 1, conflicts: [] });
        expect(remoteRepository.loadById).toHaveBeenCalledWith(native.id, { scope: scopeA });
        expect(localStore.importRemote).toHaveBeenCalledWith(detail, { scope: scopeA,isCurrent:expect.any(Function) });
    });

    test('manual subscription rejects summary A resolving to detail B', async () => {
        const nativeA = scopedClosure(A, 'subscription-a-b35');
        const nativeB = scopedClosure(B, 'subscription-b-b35');
        let notify;
        const localStore = { importRemote: jest.fn() };
        const remoteRepository = {
            subscribeRecent: jest.fn(callback => { notify = callback; return () => {}; }),
            loadById: jest.fn().mockResolvedValue(nativeB)
        };
        const sync = new PayrollClosureSync({ localStore, remoteRepository });
        const failed = new Promise(resolve => sync.subscribeRecent(null, { onError: resolve }));
        notify([_payrollClosureRepositoryInternals.closureSummary(nativeA)]);
        await expect(failed).resolves.toBeInstanceOf(Error);
        expect(localStore.importRemote).not.toHaveBeenCalled();
    });
});
