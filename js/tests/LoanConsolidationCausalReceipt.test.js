import { createHash } from 'node:crypto';
import { createLoan, consolidateLoans, recordPayment } from '../modules/features/loans/LoansService.js';
import { undoConsolidation, restoreConsolidation, previewUndoConsolidation } from '../modules/features/loans/LoanConsolidationUndo.js';
import { sha256, splitStateDigest } from '../modules/features/loans/LoanConsolidationProof.js';
import { getAccountSummary } from '../modules/features/loans/LoanAccount.js';
import { prepareLoanEmployees } from '../modules/features/loans/LoanPortfolio.js';
import { mergeEmployees } from '../modules/services/EmployeeMerge.js';

const clone = value => JSON.parse(JSON.stringify(value));
const at = (time, operation) => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(time);
    try { return operation(); } finally { spy.mockRestore(); }
};
const balance = emp => getAccountSummary(emp).balance;
const root = (emp, loanId) => emp.loans.find(loan => loan.id === loanId);
const digest = (emp, loanId) => splitStateDigest(root(emp, loanId),
    new Map(emp.loans.map(loan => [String(loan.id), loan])), emp);
function fixture() {
    const emp = { id: 'receipt-employee', loans: [], updatedAt: 1 };
    const a = at(1000, () => createLoan(emp, { principal: 1000, interestRate: 0, startDate: '2026-08-01' }));
    const b = at(2000, () => createLoan(emp, { principal: 500, interestRate: 0, startDate: '2026-08-02' }));
    const c = at(3000, () => consolidateLoans(emp, {
        loanIds: [a.id, b.id], installmentCount: 3, interestRate: 0, startDate: '2026-08-03'
    }).consolidatedLoan);
    return { emp, a, b, c };
}
function split(emp,c,time) { return at(time, () => undoConsolidation(emp,c.id,{at:time})); }
function restore(emp,c,time,by=null) { return at(time, () => restoreConsolidation(emp,c.id,{at:time,by})); }
function pay(emp,c,amount,time) {
    return at(time, () => recordPayment(emp,c.id,{amount,date:'2026-08-07',recordedAt:time}));
}
function expectConflict(a,b) {
    const before = JSON.stringify([a,b]);
    for (const pair of [[a,b],[b,a]]) {
        expect(() => mergeEmployees(...pair)).toThrow(expect.objectContaining({ reason: 'payroll-consolidation-conflict' }));
    }
    expect(JSON.stringify([a,b])).toBe(before);
}

test.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1']
])('SHA-256 standard vector %s', (value,expected) => expect(sha256(value)).toBe(expected));

test('synchronous digest agrees with node crypto for boundary lengths and Unicode', () => {
    const inputs = [55,56,63,64,65,127,128,129,1000000].map(size => 'a'.repeat(size))
        .concat(['República Dominicana 🍃', '\uD800', '\uFFFD', 'n\u0000á𐐷']);
    for (const value of inputs) expect(sha256(value)).toBe(createHash('sha256').update(value).digest('hex'));
});

test('same financial state with reordered map properties has an identical digest; long exact strings differ', () => {
    const { emp,c } = fixture();
    split(emp,c,4000);
    const ordered = value => Array.isArray(value) ? value.map(ordered) :
        value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().reverse().map(key => [key,ordered(value[key])])) : value;
    expect(digest(ordered(emp),c.id)).toBe(digest(emp,c.id));
    root(emp,c.id).syntheticFingerprint = 'x'.repeat(5000) + '\uD800';
    const old = digest(emp,c.id);
    root(emp,c.id).syntheticFingerprint = 'x'.repeat(5000) + '\uFFFD';
    expect(old).toMatch(/^[a-f0-9]{64}$/);
    expect(digest(emp,c.id)).not.toBe(old);
});

test.each([false,true])('untouched stale first cycle merges after second restore, new payment=%p', paid => {
    const { emp,c } = fixture();
    split(emp,c,4000);
    const stale = clone(emp);
    restore(emp,c,5000);
    if (paid) pay(emp,c,200,6000);
    split(emp,c,7000);
    restore(emp,c,8000);
    const expected = paid ? 1300 : 1500;
    for (const pair of [[emp,stale],[stale,emp]]) {
        const merged = mergeEmployees(...clone(pair));
        expect(balance(merged)).toBe(expected);
        expect(root(merged,c.id).consolidationRestoreHistory).toEqual(root(emp,c.id).consolidationRestoreHistory);
        split(merged,c,9000);
        restore(merged,c,10000);
        expect(balance(mergeEmployees(clone(stale),clone(merged)))).toBe(expected);
    }
});

test('a valid causal merge still applies unrelated incoming employee updates', () => {
    const { emp,c } = fixture();
    split(emp,c,4000);
    const stale = clone(emp);
    restore(emp,c,5000);
    split(emp,c,7000);
    restore(emp,c,8000);
    const { mergeIncomingEmployees, resetIncomingMergeBaseline } = require('../modules/services/EmployeesIncomingMerge.js');
    resetIncomingMergeBaseline();
    try {
        const incoming = mergeIncomingEmployees([emp,{id:'other',name:'Antes',updatedAt:1,loans:[]}],
            [stale,{id:'other',name:'Después',updatedAt:2,loans:[]}]);
        expect(balance(incoming.find(e => e.id === emp.id))).toBe(1500);
        expect(incoming.find(e => e.id === 'other').name).toBe('Después');
    } finally { resetIncomingMergeBaseline(); }
});

test.each([4000,4001,6500])('independent source payment is not an unchanged split at clock %i', clock => {
    const { emp,a,c } = fixture();
    split(emp,c,4000);
    const stale = clone(emp);
    restore(emp,c,5000);
    pay(emp,c,900,6000);
    split(emp,c,7000);
    pay(stale,a,800,clock);
    expect([balance(emp),balance(stale)]).toEqual([600,700]);
    expectConflict(emp,stale);
});

test('a persisted forged splitEvidence digest is never promoted to a restore receipt', () => {
    const {emp,a,c} = fixture();
    split(emp,c,4000);
    const altered = clone(emp);
    pay(altered,a,800,4000);
    const forged = digest(altered,c.id);
    // Simulate an old/corrupt asserted hash in the live saved split.
    c.consolidationUndone.splitEvidence = [forged];
    restore(emp,c,5000);
    expect(c.consolidationRestoreHistory.at(-1).digest).not.toBe(forged);
    pay(emp,c,900,6000);
    split(emp,c,7000);
    expectConflict(emp,altered);
});

test('an observed-state receipt is not trusted if its active marker or predecessor chain is damaged', () => {
    const {emp,c} = fixture();
    split(emp,c,4000); const stale = clone(emp);
    restore(emp,c,5000); split(emp,c,6000); restore(emp,c,7000);
    const saved = clone(emp);
    delete root(emp,c.id).consolidationRestored.proofId;
    expectConflict(emp,stale);
    const damaged = clone(saved);
    root(damaged,c.id).consolidationRestoreHistory[1].previous = 'a'.repeat(64);
    expectConflict(damaged,stale);
    // A genuine new restore can establish a new chain, not bless history
    // retained by an older writer that omitted its evidence marker.
    split(emp,c,8000); restore(emp,c,9000);
    expect(c.consolidationRestoreHistory).toHaveLength(1);
    expect(c.consolidationRestoreHistory[0].previous).toBeNull();
    expectConflict(emp,stale);
});

test('recorded legacy restore without exact evidence fails closed; a verified new restore can establish it', () => {
    const {emp,c} = fixture();
    split(emp,c,4000); const stale = clone(emp);
    restore(emp,c,5000);
    // This split was created without proof metadata; recording a new restore
    // establishes exact evidence on the current verified ledger.
    expect(balance(mergeEmployees(clone(emp),clone(stale)))).toBe(1500);
    delete c.consolidationRestoreHistory;
    delete c.consolidationRestored.proofId;
    expectConflict(emp,stale);
});

test('receipts remain bounded and pruned copies cannot authorize merges', () => {
    const {emp,c} = fixture();
    let oldest, recent;
    for(let i=0;i<10;i++){
        split(emp,c,4000+i*2000);
        if(i===0) oldest=clone(emp);
        if(i===9) recent=clone(emp);
        restore(emp,c,5000+i*2000);
    }
    expect(c.consolidationRestoreHistory).toHaveLength(8);
    expect(JSON.stringify(c.consolidationRestoreHistory).length).toBeLessThan(3000);
    expect(balance(mergeEmployees(clone(recent),clone(emp)))).toBe(1500);
    expectConflict(oldest,emp);
});

test('large repeated strings do not bloat receipts; oversized proof does not alter balance or authorize sync', () => {
    const {emp,a,b,c} = fixture();
    const fingerprint = 'ñ'.repeat(128 * 1024);
    for(const loan of [a,b,c]) loan.syntheticFingerprint = fingerprint;
    split(emp,c,4000);
    expect(digest(emp,c.id)).toMatch(/^[a-f0-9]{64}$/);
    restore(emp,c,5000);
    expect(JSON.stringify(c.consolidationRestoreHistory).length).toBeLessThan(400);
    split(emp,c,6000);
    c.syntheticOversize = 'x'.repeat(8*1024*1024+1);
    expect(digest(emp,c.id)).toBeNull();
    // Restore remains a local financial operation; no unavailable evidence is
    // fabricated. Older evidence cannot certify this new cycle.
    restore(emp,c,7000);
    expect(balance(emp)).toBe(1500);
    expect(c.consolidationRestored.proofId).toBeUndefined();
});

test('ownership changes do not reuse a proof for the prior project', () => {
    const {emp,c} = fixture();
    emp.projectId='P1';
    split(emp,c,4000);
    const stale=clone(emp);
    restore(emp,c,5000);
    emp.projectId='P2';
    expectConflict(emp,stale);
});

test('virtual preview and portfolio do not create restore receipts or mutate original loan records', () => {
    const {emp,c} = fixture();
    const before=JSON.stringify(emp);
    expect(previewUndoConsolidation(emp,c.id).after).toBe(1500);
    expect(prepareLoanEmployees([emp]).employees.map(balance)).toEqual([1500]);
    expect(JSON.stringify(emp)).toBe(before);
    expect(c.consolidationRestoreHistory).toBeUndefined();
});

test('even a coherent-looking forged receipt does not bless independent source activity', () => {
    const {emp,a,c} = fixture();
    split(emp,c,4000);
    const altered = clone(emp);
    pay(altered,a,800,4000);
    restore(emp,c,5000);
    const receipt = c.consolidationRestoreHistory[0];
    receipt.digest = digest(altered,c.id);
    // The digest is not a signature. Emulate corruption in BOTH the receipt
    // and marker; the separate financial ledger guard must still refuse it.
    c.consolidationRestored.proofId = sha256(JSON.stringify([
        receipt.version,receipt.undoAt,receipt.at,receipt.by,receipt.digest,receipt.previous
    ]));
    pay(emp,c,900,6000);
    split(emp,c,7000);
    expectConflict(emp,altered);
});

test('detached nested projection refuses a changed stale inner source even at identical clock', () => {
    const {emp,a,c} = fixture();
    const d = at(3500, () => createLoan(emp,{principal:800,interestRate:0,startDate:'2026-08-04'}));
    const outer = at(3600, () => consolidateLoans(emp,{loanIds:[c.id,d.id],interestRate:0,
        installmentCount:3,startDate:'2026-08-05'}).consolidatedLoan);
    split(emp,outer,4000);
    split(emp,c,4500);
    const stale=clone(emp);
    restore(emp,c,5000,'reviewer');
    restore(emp,outer,6000,'reviewer');
    // Unchanged nested representation matches by replaying the child receipt.
    expect(balance(mergeEmployees(clone(stale),clone(emp)))).toBe(2300);
    pay(stale,a,800,4500);
    expect([balance(emp),balance(stale)]).toEqual([2300,1500]);
    expectConflict(emp,stale);
});

test('a converted movement with an external source claim cannot be omitted from a proof', () => {
    const {emp,c} = fixture();
    const external=at(3500,()=>createLoan(emp,{principal:200,interestRate:0,startDate:'2026-08-04'}));
    split(emp,c,4000);
    expect(digest(emp,c.id)).toMatch(/^[a-f0-9]{64}$/);
    external.payments.push({id:'orphan',amount:20,origin:'conversion',convertedFrom:{loanId:c.id,paymentId:'unknown'}});
    expect(digest(emp,c.id)).toBeNull();
});

test('a forged exact receipt cannot certify a paid source with positive balance', () => {
    const {emp,a,c} = fixture();
    split(emp,c,4000);
    const altered=clone(emp);
    root(altered,a.id).status='paid';
    // No payment covered this source despite its paid flag.
    expect(root(altered,a.id).payments).toHaveLength(0);
    restore(emp,c,5000);
    const receipt=c.consolidationRestoreHistory[0];
    receipt.digest=digest(altered,c.id);
    c.consolidationRestored.proofId=sha256(JSON.stringify([
        receipt.version,receipt.undoAt,receipt.at,receipt.by,receipt.digest,receipt.previous
    ]));
    expectConflict(emp,altered);
});

test('a previously observed converted payment absent from the restored copy cannot be reintroduced by union', () => {
    const {emp,a,c}=fixture();
    pay(emp,c,200,3500);
    split(emp,c,4000);
    const stale=clone(emp);
    restore(emp,c,5000);
    expect(balance(emp)).toBe(1300);
    // Corrupted/missing historical row: the actual merge would re-add the
    // active stale part unless the receipt exception refused the union.
    a.payments=a.payments.filter(p=>p.convertedFrom?.loanId!==c.id);
    expectConflict(emp,stale);
});

test('receipt exception does not resolve a missing legacy nested identity by guessing', () => {
    const {emp,a,c}=fixture();
    // A loan generated before explicit installment IDs were required.
    c.installments[0].id=undefined;
    split(emp,c,4000);
    const stale=clone(emp);
    restore(emp,c,5000);
    expect(balance(emp)).toBe(1500);
    expectConflict(emp,stale);
});

test('receipt exception does not certify an affected-loan tombstone on either representation', () => {
    const {emp,a,c}=fixture();
    split(emp,c,4000);
    const stale=clone(emp);
    restore(emp,c,5000);
    // A malformed tombstone and its still-live row arrived together.
    stale.deletedItemIds={loans:[a.id]};
    expectConflict(emp,stale);
});

test('receipt exception rejects differing nested row order that would depend on merge direction', () => {
    const {emp,c}=fixture();
    pay(emp,c,200,3400);
    pay(emp,c,100,3500);
    split(emp,c,4000);
    const stale=clone(emp);
    restore(emp,c,5000);
    c.payments.reverse();
    expect(balance(emp)).toBe(1200);
    expectConflict(emp,stale);
});
