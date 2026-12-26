import test from 'node:test';
import assert from 'node:assert/strict';
import {
    EMPLOYEE_FINGERPRINT_POOL, EMPLOYEE_PACKING_REVISION, MAX_EMPLOYEE_PACKED_BYTES,
    packEmployeeFingerprints, unpackEmployeeFingerprints,
    isEmployeeFingerprintPackingEnabled, setEmployeeFingerprintPackingEnabled
} from '../js/modules/services/EmployeeFingerprintCodec.js';
import { estimatePayrollClosureBytes } from '../js/modules/features/payroll/PayrollClosureSize.js';

function sample({ payments = 20, padding = 60000 } = {}) {
    const previews = ['A', 'B', 'C'].map((id) => JSON.stringify({
        id, projectId: 'fictional-project', rows: [{ note: ('ñ' + id).repeat(padding / 3) }]
    }));
    return { id: 'synthetic-emp', updatedAt: 100,
        loans: [{ id: 'loan', payments: Array.from({ length: payments }, (_, i) => ({
            id: 'payment-' + i, amount: i * 101, voided: i % 4 === 0,
            payrollBatchId: 'batch-' + i % previews.length,
            payrollPreviewFingerprint: previews[i % previews.length],
            payrollBatchSnapshot: i === 0 ? { previewFingerprint: previews[0], paymentRefs: [{ paymentId: 'payment-0' }] } : null
        })) }]
    };
}

test('three oversized synthetic documents become smaller than safe Firestore limit; exact round trip', () => {
    for (const n of [19, 21, 23]) {
        const employee = sample({ payments: n });
        const before = estimatePayrollClosureBytes(employee);
        assert.ok(before > 1_048_576, before);
        const original = structuredClone(employee);
        const compacted = packEmployeeFingerprints(employee, { enabled: true });
        const after = estimatePayrollClosureBytes(compacted);
        assert.ok(after < MAX_EMPLOYEE_PACKED_BYTES);
        assert.equal(compacted[EMPLOYEE_FINGERPRINT_POOL].length, 3);
        assert.deepEqual(unpackEmployeeFingerprints(compacted), original);
        assert.deepEqual(employee, original);
        assert.deepEqual(packEmployeeFingerprints(compacted, { enabled: true }), compacted);
        console.log('synthetic', n, before, '->', after, 'bytes');
    }
});

test('legacy format unchanged by default and small documents remain unchanged even when enabled', () => {
    const data = sample();
    assert.deepEqual(packEmployeeFingerprints(data), data);
    const small = sample({ payments: 3, padding: 100 });
    assert.deepEqual(packEmployeeFingerprints(small, { enabled: true }), small);
});

test('invalid pool and dangling references fail closed, not partial employee', () => {
    const compacted = packEmployeeFingerprints(sample(), { enabled: true });
    const broken = structuredClone(compacted);
    delete broken[EMPLOYEE_FINGERPRINT_POOL];
    assert.throws(() => unpackEmployeeFingerprints(broken), { code: 'employee-fingerprint-invalid' });
    const wrong = structuredClone(compacted);
    wrong.loans[0].payments[0].payrollPreviewFingerprintRefV1 = 'some-other-document';
    assert.throws(() => unpackEmployeeFingerprints(wrong), { code: 'employee-fingerprint-invalid' });
    const conflicting = structuredClone(compacted);
    conflicting.loans[0].payments[0].payrollPreviewFingerprint = 'contradiction';
    assert.throws(() => unpackEmployeeFingerprints(conflicting), { code: 'employee-fingerprint-invalid' });
});

test('stale reference cannot silently index a new preview; unchanged values keep the original ID', () => {
    const first = packEmployeeFingerprints(sample(), { enabled: true });
    const revised = unpackEmployeeFingerprints(first);
    for (const payment of revised.loans[0].payments) {
        if (payment.payrollBatchId === 'batch-1') payment.payrollPreviewFingerprint += ' changed';
    }
    const next = packEmployeeFingerprints(revised, { enabled: true, previous: first });
    assert.deepEqual(unpackEmployeeFingerprints(next), revised);
    assert.equal(next[EMPLOYEE_FINGERPRINT_POOL][0].id, first[EMPLOYEE_FINGERPRINT_POOL][0].id);
    assert.notEqual(next[EMPLOYEE_FINGERPRINT_POOL][1].id, first[EMPLOYEE_FINGERPRINT_POOL][1].id);
    next.loans[0].payments[1] = first.loans[0].payments[1];
    assert.throws(() => unpackEmployeeFingerprints(next), { code: 'employee-fingerprint-invalid' });
});

test('still oversized after deduplication is rejected instead of dropping data', () => {
    const employee = sample();
    employee.unrelated = 'x'.repeat(1_048_576);
    assert.throws(() => packEmployeeFingerprints(employee, { enabled: true }), { code: 'employee-document-too-large' });
    assert.equal(employee.unrelated.length, 1_048_576);
});

test('activation is explicit and bound to account + developer mode', () => {
    const values = new Map();
    const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
    assert.equal(setEmployeeFingerprintPackingEnabled('account-a', true, storage), false);
    storage.setItem('sa.devMode.v1', '1');
    assert.equal(setEmployeeFingerprintPackingEnabled('account-a', true, storage), true);
    assert.equal(isEmployeeFingerprintPackingEnabled('account-b', storage), false);
    storage.removeItem('sa.devMode.v1');
    assert.equal(isEmployeeFingerprintPackingEnabled('account-a', storage), false);
});

// Exercise the production EmployeeRepository and EmployeeMerge with an isolated
// in-memory Firestore boundary (not Firebase itself). The only replaced import
// is data/firebase.js; no production credentials or network are used.
import { registerHooks } from 'node:module';
const fakeFirestore = {
    records: new Map(), auth: { currentUser: { uid: 'synthetic-account' } },
    callback: null, beforeRead: null, writes: 0, packingRules: true,
    write(ref, value, options = {}) {
        const next = options.merge ? { ...this.records.get(ref), ...value } : value;
        if (estimatePayrollClosureBytes(next) > 1_048_576) throw Object.assign(new Error('synthetic Firestore size rejection'), {code: 'invalid-argument'});
        this.records.set(ref, structuredClone(next));
        this.writes++;
    },
    snapshot(ref) {
        return { exists: () => this.records.has(ref), data: () => structuredClone(this.records.get(ref)) };
    },
    collectionSnapshot(ref) {
        return { forEach: fn => [...this.records.keys()].filter(key => key.startsWith(ref + '/')).forEach(key => fn(this.snapshot(key))) };
    }
};
globalThis.__employeePackingTestFirestore = fakeFirestore;
const mock = `
const f = globalThis.__employeePackingTestFirestore;
export const auth = f.auth, db = {};
export const doc = (_db, ...parts) => parts.join('/');
export const collection = doc;
export const setDoc = async (...args) => f.write(...args);
export const deleteDoc = async ref => f.records.delete(ref);
export const getDocs = async ref => f.collectionSnapshot(ref);
export const getDoc = async ref => f.snapshot(ref);
export const serverTimestamp = () => Date.now();
export const onSnapshot = (_ref, callback) => { f.callback = callback; return () => { f.callback = null; }; };
export const runTransaction = async (_db, callback) => {
    const pending = [];
    await callback({
        get: async ref => { if (ref.includes('/employeePackingGuards/') && !f.packingRules) throw Object.assign(new Error('old rules'),{code:'permission-denied'}); const snap = f.snapshot(ref); if (f.beforeRead) f.beforeRead(); return snap; },
        set: (...args) => pending.push(args)
    });
    pending.forEach(args => f.write(...args));
};
`;
const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === '../data/firebase.js' && context.parentURL?.endsWith('/EmployeeRepository.js')) {
            return { url: 'data:text/javascript,' + encodeURIComponent(mock), shortCircuit: true };
        }
        return nextResolve(specifier, context);
    }
});
const { EmployeeRepository } = await import('../js/modules/services/EmployeeRepository.js');
hook.deregister();
const savedStorage = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: key => savedStorage.get(key), setItem: (key, value) => savedStorage.set(key, value), removeItem: key => savedStorage.delete(key)
}, configurable: true });
const uid = 'synthetic-account';
const ref = 'users/' + uid + '/employees/synthetic-emp';

test('production repository rejects the old large document, then saves, reads and subscribes after opt-in', async () => {
    fakeFirestore.records.clear();
    fakeFirestore.auth.currentUser = { uid };
    const original = sample({ payments: 23 });
    await assert.rejects(EmployeeRepository.saveOne(original, { mergeRemote: true }), { code: 'invalid-argument' });
    assert.equal(fakeFirestore.records.size, 0);
    localStorage.setItem('sa.devMode.v1', '1');
    assert.equal(setEmployeeFingerprintPackingEnabled(uid, true), true);
    await EmployeeRepository.saveOne(original, { mergeRemote: true });
    const cloud = fakeFirestore.records.get(ref);
    assert.ok(cloud[EMPLOYEE_FINGERPRINT_POOL]);
    assert.equal(cloud[EMPLOYEE_PACKING_REVISION], 1);
    assert.deepEqual(await EmployeeRepository.loadAll(), [original]);
    const notify = [];
    const cleanup = EmployeeRepository.subscribe(value => notify.push(value));
    fakeFirestore.callback(fakeFirestore.collectionSnapshot('users/' + uid + '/employees'));
    assert.deepEqual(notify, [[original]]);
    cleanup();

    // A second device with a decoded copy may edit independently. The real
    // transactional merge must preserve the older payments and their identity.
    const update = structuredClone(original);
    update.updatedAt = 200;
    update.loans[0].payments[0].updatedAt = 200;
    update.loans[0].payments[0].amount = 777;
    await EmployeeRepository.saveOne(update, { mergeRemote: true });
    assert.equal(fakeFirestore.records.get(ref)[EMPLOYEE_PACKING_REVISION], 2);
    const [merged] = await EmployeeRepository.loadAll();
    assert.equal(merged.loans[0].payments.length, original.loans[0].payments.length);
    assert.equal(merged.loans[0].payments[0].amount, 777);
    assert.equal(merged.loans[0].payments[0].payrollPreviewFingerprint, original.loans[0].payments[0].payrollPreviewFingerprint);
});

test('loan-ledger recovery updates loans only and preserves compact references', async () => {
    const original = (await EmployeeRepository.loadAll())[0];
    const ledger = structuredClone(original);
    ledger.updatedAt = 300;
    ledger.loans[0].payments[1].updatedAt = 300;
    ledger.loans[0].payments[1].voided = true;
    await EmployeeRepository.saveLoanLedger(ledger, uid);
    assert.equal(fakeFirestore.records.get(ref)[EMPLOYEE_PACKING_REVISION], 3);
    const [updated] = await EmployeeRepository.loadAll();
    assert.equal(updated.loans[0].payments[1].voided, true);
    assert.equal(updated.loans[0].payments[1].payrollPreviewFingerprint, original.loans[0].payments[1].payrollPreviewFingerprint);
});

test('invalid packed employee does not produce a partial collection or overwrite cloud', async () => {
    const previous = structuredClone(fakeFirestore.records.get(ref));
    const broken = structuredClone(previous);
    delete broken[EMPLOYEE_FINGERPRINT_POOL];
    fakeFirestore.records.set(ref, broken);
    assert.equal(await EmployeeRepository.loadAll(), null);
    const output = [];
    const cleanup = EmployeeRepository.subscribe(value => output.push(value));
    fakeFirestore.callback(fakeFirestore.collectionSnapshot('users/' + uid + '/employees'));
    assert.deepEqual(output, []);
    cleanup();
    const writes = fakeFirestore.writes;
    await assert.rejects(EmployeeRepository.saveOne(sample(), { mergeRemote: true }), { code: 'employee-fingerprint-invalid' });
    assert.equal(fakeFirestore.writes, writes);
    fakeFirestore.records.set(ref, previous);
});

test('account switch during transaction never publishes the pending payload', async () => {
    const writes = fakeFirestore.writes;
    fakeFirestore.beforeRead = () => { fakeFirestore.auth.currentUser = { uid: 'other-account' }; };
    await assert.rejects(EmployeeRepository.saveOne(sample(), { mergeRemote: true }), /Cambió la cuenta/);
    fakeFirestore.beforeRead = null;
    fakeFirestore.auth.currentUser = { uid };
    assert.equal(fakeFirestore.writes, writes);
});

test('old rules deny the capability read: new client cannot publish compacted data', async () => {
    fakeFirestore.records.clear();
    fakeFirestore.auth.currentUser = { uid };
    fakeFirestore.packingRules = false;
    const writes = fakeFirestore.writes;
    await assert.rejects(EmployeeRepository.saveOne(sample(), { mergeRemote: true }), { code: 'permission-denied' });
    assert.equal(fakeFirestore.writes, writes);
    fakeFirestore.packingRules = true;
});

test('non-merge full employee write also checks server fence and revision, even with opt-in off', async () => {
    fakeFirestore.records.clear();
    fakeFirestore.auth.currentUser = { uid };
    fakeFirestore.packingRules = true;
    setEmployeeFingerprintPackingEnabled(uid, true);
    const original = sample();
    await EmployeeRepository.saveOne(original, { mergeRemote: false });
    assert.equal(fakeFirestore.records.get(ref)[EMPLOYEE_PACKING_REVISION], 1);
    setEmployeeFingerprintPackingEnabled(uid, false);
    const updated = structuredClone(original);
    updated.updatedAt = 500;
    updated.loans[0].payments[0].amount = 1234;
    await EmployeeRepository.saveOne(updated, { mergeRemote: false });
    assert.equal(fakeFirestore.records.get(ref)[EMPLOYEE_PACKING_REVISION], 2);
    assert.deepEqual(await EmployeeRepository.loadAll(), [updated]);
    await assert.rejects(EmployeeRepository.saveOne({...updated,loans:null}),{code:'failed-precondition'});
    assert.deepEqual(await EmployeeRepository.loadAll(), [updated]);
});
