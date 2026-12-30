import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { auth } from '../modules/data/firebase.js';
import { bindAuthOwner, resumeForOwner, pauseOwner } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';
import { buildPayrollClosure, voidPayrollClosure } from '../modules/features/payroll/PayrollClosure.js';
import { getPayrollClosureGate } from '../modules/features/payroll/PayrollClosureWorkflow.js';
import { buildPayrollPreviewFingerprint } from '../modules/features/payroll/PayrollLoanSettlement.js';
import payrollClosureStore, { PayrollClosureStore } from '../modules/features/payroll/PayrollClosureStore.js';
import payrollClosureSync, { PayrollClosureSync } from '../modules/features/payroll/PayrollClosureSync.js';
import * as PayrollUI from '../modules/features/payroll/PayrollUI.js';

if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));

function closure(seed, closedAt, overrides = {}) {
    const rows = [{ id: 1, _employeeId: 'E-' + seed, _employeeName: 'Ficticio ' + seed,
        _number: '1', _brutoOriginal: 1000, monto: 1000 }];
    const base = { periodStart: '2026-12-04', periodEnd: '2026-12-21', rows, closedAt, ...overrides };
    return buildPayrollClosure({ ...base, fingerprint: base.projectId
        ? buildPayrollPreviewFingerprint(base) : 'fp-' + seed });
}

function remotePager(records) {
    const sorted = [...records].sort((a, b) => b.closedAt - a.closedAt || (a.id < b.id ? 1 : -1));
    return jest.fn(async ({ limit, status, cursor }) => {
        const matching = sorted.filter(item => (!status || item.status === status) &&
            (!cursor || item.closedAt < cursor.closedAt ||
            (item.closedAt === cursor.closedAt && item.id < cursor.id)));
        const items = matching.slice(0, limit);
        const last = items.at(-1);
        return { items, nextCursor: last && matching.length > limit
            ? { id: last.id, closedAt: last.closedAt } : null };
    });
}

let db, savedStoreDB, uid;
beforeEach(async () => {
    localStorage.clear();
    setProjectsEnabled(false);
    resetEntityScope();
    uid = 'owner-p0';
    globalThis.currentUser = auth.currentUser = { uid };
    claimLocalOwnership(uid);
    bindAuthOwner(() => uid);
    expect(resumeForOwner(uid)).toBe(true);
    db = new IndexedDBService('pending-history-' + Math.random());
    await db.init();
    savedStoreDB = payrollClosureStore.db;
    payrollClosureStore.db = db;
});
afterEach(() => {
    payrollClosureStore.db = savedStoreDB;
    db.db.close();
    bindAuthOwner(undefined);
    localStorage.clear();
    delete globalThis.currentUser;
    delete auth.currentUser;
    resetEntityScope();
    setProjectsEnabled(false);
    jest.restoreAllMocks();
    document.body.innerHTML = '';
});

function initUI() {
    const appState = {
        employees: [], positions: [], leaders: [], attendance: {},
        settings: {
            companyName: 'Ficticia', schemaVersion: 4,
            payPeriod: { periodStart: '2026-12-04', periodLength: 18 }
        },
        exportConfig: { periodStart: '2026-12-04', periodEnd: '2026-12-21', deductions: [], bonuses: [] },
        payrollViewMode: 'history'
    };
    PayrollUI.init({
        state: appState,
        services: { payroll: { calculateEmployeePayroll: jest.fn() } },
        render: jest.fn(), saveToLocalStorage: jest.fn()
    });
    return appState;
}

async function queue(record, dead = false, employees = []) {
    await payrollClosureStore.saveWithEmployees(record, employees, { enqueueCloud: true, schemaVersion: 4 });
    if (dead) {
        const [entry] = (await db.query('mainSyncOutbox', 'kind', 'payrollClosureBundle'))
            .filter(item => item.closureId === record.id);
        await db.update('mainSyncOutbox', { ...entry, status: 'dead' });
    }
}

test('actual IndexedDB closure+outbox appears in online history, opens local detail and never modifies the loan or queue', async () => {
    const local = closure('never-uploaded', 1000);
    const employee = { id: 'e1', loans: [{ id: 'l1', payments: [{ id: 'p1', amount: 50, payrollClosureId: local.id }] }] };
    await queue(local, true, [employee]);
    const before = await db.getAll('mainSyncOutbox');
    const remote = closure('cloud', 900);
    jest.spyOn(payrollClosureSync.remoteRepository, 'loadPage').mockImplementation(remotePager([remote]));
    const readRemoteDetail = jest.spyOn(payrollClosureSync.remoteRepository, 'loadById');
    initUI();
    await PayrollUI.loadPayrollHistory({ force: true });
    document.body.innerHTML = PayrollUI.PayrollTab();
    const card = document.querySelector(`[data-id="${local.id}"].payroll-history-card`);
    expect(card.textContent).toContain('Error de sincronización');
    expect(document.body.textContent).toContain('No vuelvas a cerrar ni a cobrar');
    expect(document.querySelector(`[data-id="${remote.id}"]`)).not.toBeNull();
    await PayrollUI.openPayrollHistoryDetail(local.id);
    document.body.innerHTML = PayrollUI.PayrollTab();
    expect(document.body.textContent).toContain('Ficticio never-uploaded');
    expect(document.body.textContent).toContain('Error de sincronización');
    expect(document.querySelector('[data-payroll-action="undo-payroll-closure"]')).toBeNull();
    expect(readRemoteDetail).not.toHaveBeenCalled();
    expect(await db.get('employees', employee.id)).toEqual(employee);
    expect(await db.getAll('mainSyncOutbox')).toEqual(before);
    expect((await db.get('payrollClosures', local.id)).status).toBe('closed');
    // La generación conserva su gate local incluso si Firebase aún no reconoce el cierre.
    const activeClosures = await payrollClosureStore.getActiveByPeriod(local.periodStart, local.periodEnd);
    expect(getPayrollClosureGate({ rows: [{ monto: 1000 }], fingerprint: local.fingerprint,
        paidConfirmation: { fingerprint: local.fingerprint }, activeClosures }))
        .toMatchObject({ enabled: false, reason: 'already-closed' });
});

test('interleaves more than a page, refills duplicates and does not skip older remote items or equal timestamps', async () => {
    const remote = Array.from({ length: 27 }, (_, i) => closure('r' + i, 1000 - Math.floor(i / 2)));
    const local = Array.from({ length: 13 }, (_, i) => closure('l' + i, 1004 - i));
    for (const record of local) await queue(record);
    for (const record of remote.slice(0, 11)) await queue(record, true);
    const sync = new PayrollClosureSync({ localStore: new PayrollClosureStore({ db }),
        remoteRepository: { loadPage: remotePager(remote) } });
    const expected = [...remote, ...local].sort((a, b) => b.closedAt - a.closedAt || (a.id < b.id ? 1 : -1));
    let cursor = null;
    const all = [];
    do {
        const page = await sync.pullHistoryPage({ limit: 10, cursor, excludeIds: all.map(item => item.id) });
        all.push(...page.items);
        cursor = page.nextCursor;
        expect(all.length).toBeLessThanOrEqual(expected.length);
        if (cursor) expect(cursor.id).toBe(page.items.at(-1).id);
    } while (cursor);
    expect(all.map(item => item.id)).toEqual(expected.map(item => item.id));
    expect(all.filter(item => item.syncStatus === 'dead')).toHaveLength(11);
    expect(all.filter(item => item.syncStatus === 'pending')).toHaveLength(13);
});

test('pending void suppresses its old remote Closed row, and both date and status filters use local state', async () => {
    const original = closure('void', 1000);
    await queue(original);
    const voided = voidPayrollClosure(original, { voidedAt: 2000 });
    await queue(voided);
    const pendingOther = closure('outside-range', 900, { periodStart: '2026-11-01', periodEnd: '2026-11-15' });
    await queue(pendingOther);
    const sync = new PayrollClosureSync({ localStore: new PayrollClosureStore({ db }),
        remoteRepository: { loadPage: remotePager([original]) } });
    const options = { periodStart: '2026-12-04', periodEnd: '2026-12-21' };
    expect((await sync.pullHistoryPage({ ...options, status: 'closed' })).items).toEqual([]);
    expect((await sync.pullHistoryPage({ ...options, status: 'voided' })).items)
        .toEqual([expect.objectContaining({ id: original.id, status: 'voided', syncStatus: 'pending' })]);
});

test('after a generic remote error, pending local and unverified local closures remain distinguishable', async () => {
    const pending = closure('pending', 1000);
    const localOnly = closure('local-only', 900);
    await queue(pending);
    await payrollClosureStore.save(localOnly);
    jest.spyOn(payrollClosureSync.remoteRepository, 'loadPage').mockRejectedValue(new Error('unavailable'));
    initUI();
    await PayrollUI.loadPayrollHistory({ force: true });
    document.body.innerHTML = PayrollUI.PayrollTab();
    expect(document.body.textContent).toContain('No se pudo consultar Firebase');
    expect(document.querySelector(`[data-id="${pending.id}"]`).textContent).toContain('Pendiente de sincronizar');
    expect(document.querySelector(`[data-id="${localOnly.id}"]`).textContent).toContain('nube sin verificar');
    await PayrollUI.openPayrollHistoryDetail(localOnly.id);
    document.body.innerHTML = PayrollUI.PayrollTab();
    expect(document.body.textContent).toContain('nube sin verificar');
    expect(document.querySelector('[data-payroll-action="undo-payroll-closure"]')).toBeNull();
});

test('scope and queue owner exclude records of other projects and other accounts; dead dominates pending', async () => {
    setProjectsEnabled(true);
    replaceEntityScope({ enabled: true, projectId: 'A', defaultProjectId: 'A' });
    const a = closure('pa', 1000, { projectId: 'A' });
    await queue(a);
    await db.update('mainSyncOutbox', { ownerUid: uid, kind: 'payrollClosure', closureId: a.id, status: 'dead', projectId: 'A' });
    const foreignOwner = closure('fa', 1100, { projectId: 'A' });
    await db.update('payrollClosures', { ...foreignOwner, periodKey: foreignOwner.periodStart + ':' + foreignOwner.periodEnd });
    await db.update('mainSyncOutbox', { ownerUid: 'another', kind: 'payrollClosure', closureId: foreignOwner.id, status: 'pending' });
    replaceEntityScope({ enabled: true, projectId: 'B', defaultProjectId: 'A' });
    const b = closure('pb', 1200, { projectId: 'B' });
    await queue(b);
    replaceEntityScope({ enabled: true, projectId: 'A', defaultProjectId: 'A' });
    expect(await payrollClosureStore.listUnconfirmedClosures())
        .toEqual([expect.objectContaining({ id: a.id, projectId: 'A', syncStatus: 'dead' })]);
    replaceEntityScope({ enabled: true, projectId: 'B', defaultProjectId: 'A' });
    expect(await payrollClosureStore.listUnconfirmedClosures())
        .toEqual([expect.objectContaining({ id: b.id, projectId: 'B', syncStatus: 'pending' })]);
});

test('a late query cannot return pending data after a change of account (including A → B → A)', async () => {
    const local = closure('late', 1000);
    await queue(local);
    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const waiting = new Promise(resolve => { release = resolve; });
    const sync = new PayrollClosureSync({ localStore: new PayrollClosureStore({ db }),
        remoteRepository: { loadPage: async () => { entered(); await waiting; return { items: [], nextCursor: null }; } } });
    const task = sync.pullHistoryPage();
    await started;
    const firstUid = uid;
    uid = 'another';
    auth.currentUser = { uid };
    pauseOwner();
    claimLocalOwnership(uid);
    resumeForOwner(uid);
    uid = firstUid;
    auth.currentUser = { uid };
    pauseOwner();
    claimLocalOwnership(uid);
    resumeForOwner(uid);
    release();
    await expect(task).rejects.toMatchObject({ code: 'PAYROLL_CLOSURE_STALE_READ' });
});

test('refresh after a successful retry shows the same closure exactly once, now confirmed', async () => {
    const local = closure('resume', 1000);
    await queue(local);
    const load = jest.spyOn(payrollClosureSync.remoteRepository, 'loadPage').mockImplementation(remotePager([]));
    initUI();
    await PayrollUI.loadPayrollHistory({ force: true });
    document.body.innerHTML = PayrollUI.PayrollTab();
    expect(document.querySelector(`[data-id="${local.id}"]`).textContent).toContain('Pendiente de sincronizar');
    const [entry] = await db.query('mainSyncOutbox', 'kind', 'payrollClosureBundle');
    await db.delete('mainSyncOutbox', entry.key);
    load.mockImplementation(remotePager([local]));
    await PayrollUI.loadPayrollHistory({ force: true });
    document.body.innerHTML = PayrollUI.PayrollTab();
    expect(document.querySelectorAll(`[data-id="${local.id}"].payroll-history-card`)).toHaveLength(1);
    expect(document.querySelector(`[data-id="${local.id}"]`).textContent).not.toContain('Pendiente de sincronizar');
});

test('a remote detail failure falls back to its durable local copy without presenting a verified cloud status', async () => {
    const local = closure('detail-failure', 1000);
    await payrollClosureStore.save(local);
    jest.spyOn(payrollClosureSync.remoteRepository, 'loadPage').mockImplementation(remotePager([local]));
    jest.spyOn(payrollClosureSync.remoteRepository, 'loadById').mockRejectedValue(new Error('remote timeout'));
    initUI();
    await PayrollUI.loadPayrollHistory({ force: true });
    await PayrollUI.openPayrollHistoryDetail(local.id);
    document.body.innerHTML = PayrollUI.PayrollTab();
    expect(document.body.textContent).toContain('Ficticio detail-failure');
    expect(document.body.textContent).toContain('nube sin verificar');
    expect(document.querySelector('[data-payroll-action="undo-payroll-closure"]')).toBeNull();
});

test('switching projects while local pending lookup is awaiting rejects stale data', async () => {
    setProjectsEnabled(true);
    replaceEntityScope({ enabled: true, projectId: 'A', defaultProjectId: 'A' });
    const a = closure('scope-late', 1000, { projectId: 'A' });
    await queue(a);
    const promise = payrollClosureStore.listUnconfirmedClosures();
    replaceEntityScope({ enabled: true, projectId: 'B', defaultProjectId: 'A' });
    await expect(promise).rejects.toMatchObject({ code: 'PAYROLL_CLOSURE_STALE_READ' });
});

test('a late remote page from the previous account is never rendered after switching accounts', async () => {
    const local = closure('first-account', 1000);
    await queue(local);
    let entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const waiting = new Promise(resolve => { release = resolve; });
    jest.spyOn(payrollClosureSync.remoteRepository, 'loadPage').mockImplementationOnce(async () => {
        entered();
        await waiting;
        return { items: [local], nextCursor: null };
    }).mockImplementation(remotePager([]));
    initUI();
    const task = PayrollUI.loadPayrollHistory({ force: true });
    await started;
    uid = 'second';
    globalThis.currentUser = auth.currentUser = { uid };
    pauseOwner();
    claimLocalOwnership(uid);
    resumeForOwner(uid);
    // The application normally replaces the persisted dataset on account switch.
    await db.clear('payrollClosures');
    release();
    await task;
    await PayrollUI.loadPayrollHistory({ force: true });
    expect(PayrollUI.PayrollTab()).not.toContain(local.id);
});
