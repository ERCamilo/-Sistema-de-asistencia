/**
 * Pure consolidation restore validation and mutation shared by the actual
 * loan command and detached synchronization proof replay. No dependency on
 * application state, browser globals or Firebase.
 */
import { getBalance, round2 } from './LoanFinancialMath.js';
import { buildLoanPaymentLineage, loanPaymentEntries, paymentForRestoreComparison } from './LoanPaymentLineage.js';

export const consolidatedInterest = loan => loan.interestIncluded ? 0 :
    round2(Number(loan.principal || 0) * Number(loan.interestRate || 0) / 100);

const stable = value => Array.isArray(value) ? value.map(stable)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])])) : value;
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const without = (value, fields) => Object.fromEntries(Object.entries(value || {}).filter(([key]) => !fields.includes(key)));
const auditFields = ['updatedAt'];
const movement = value => Object.fromEntries(Object.entries(without(value, auditFields))
    .filter(([key, v]) => !(['voidedAt', 'voidedBy', 'voidReason'].includes(key) && v == null)));
const structuralFields = ['updatedAt', 'voided', 'voidedAt', 'voidedBy', 'voidReason'];

// Restoring retires the generated charges as well as payments. Verify that
// the active generated charges still represent precisely the original debt.
function hasConvertedChargeConflict(emp, cons, saved) {
    const original = saved.find(loan => String(loan.id) === String(cons.id));
    if (!original) return true;
    const sources = new Set(cons.consolidationUndone.sourceIds.map(String));
    const cents = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 &&
        Number.isSafeInteger(Math.round(value * 100)) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
        ? Math.round(value * 100) : null;
    const expected = new Map([['interest', cents(consolidatedInterest(original))]]);
    for (const charge of original.refinancings || []) {
        if (charge.voided) continue;
        const id = String(charge.id ?? '');
        const key = 'refinancing:' + id;
        if (!id || expected.has(key)) return true;
        expected.set(key, cents(charge.interestAmount));
    }
    if ([...expected.values()].some(value => value == null)) return true;
    const totals = new Map(), seen = new Set();
    for (const loan of emp.loans || []) {
        for (const charge of loan.refinancings || []) {
            const from = charge.convertedFrom;
            if (String(from?.loanId ?? '') !== String(cons.id)) continue;
            if (charge.voided && charge.voidReason === 'consolidation-restored') continue;
            if (charge.voided || !sources.has(String(loan.id)) || charge.reason !== 'consolidation') return true;
            const origin = from.kind === 'interest' && from.refinancingId == null
                ? 'interest' : from.kind == null && from.refinancingId != null ? 'refinancing:' + String(from.refinancingId) : null;
            const identity = JSON.stringify([String(loan.id), String(charge.id ?? '')]);
            const n = cents(charge.interestAmount);
            if (!expected.has(origin) || seen.has(identity) || !charge.id || !n) return true;
            seen.add(identity);
            const sum = (totals.get(origin) || 0) + n;
            if (!Number.isSafeInteger(sum)) return true;
            totals.set(origin, sum);
        }
    }
    return [...expected].some(([key, value]) => (totals.get(key) || 0) !== value);
}

// The undo snapshot is an audit baseline, not a license to replace newer
// financial activity. Exclude only the deterministic records this undo made.
export function restoreFinancialConflict(emp, cons) {
    const saved = cons.consolidationUndone.snapshot;
    if (hasConvertedChargeConflict(emp, cons, saved)) return true;
    const current = new Map((emp.loans || []).map(loan => [String(loan.id), loan]));
    const entries = loanPaymentEntries([emp]);
    const lineage = buildLoanPaymentLineage(entries);
    // Every active part retired by restoration needs exactly one original payment.
    const unmatched = new Set(entries.filter(({ payment }) => !payment.voided &&
        String(payment.convertedFrom?.loanId ?? '') === String(cons.id)));
    for (const old of saved) {
        const loan = current.get(String(old.id));
        if (!loan) return true;
        const isConsolidated = String(loan.id) === String(cons.id);
        if (isConsolidated ? loan.status !== 'written-off' : loan.status === 'written-off') return true;
        if (!same(loan.closure ?? null, old.closure ?? null) || loan.consolidatedIntoLoanId != null) return true;
        if (!isConsolidated && loan.status === 'paid' && getBalance(loan) > 0.01) return true;
        for (const field of ['principal', 'interestRate', 'interestIncluded', 'startDate', 'dueDate', 'installmentMode', 'installmentCount', 'installments', 'edits', 'consolidatedFromLoanIds']) {
            const fallback = ['installments', 'edits', 'consolidatedFromLoanIds'].includes(field) ? [] : null;
            if (!same(old[field] ?? fallback, loan[field] ?? fallback)) return true;
        }
        for (const field of ['payments', 'refinancings']) {
            const generated = item => String(item.convertedFrom?.loanId ?? '') === String(cons.id);
            const oldItems = (old[field] || []).filter(item => !generated(item));
            const items = (loan[field] || []).filter(item => !generated(item));
            if (oldItems.length !== items.length) return true;
            const byId = new Map(items.map(item => [String(item.id), item]));
            if (byId.size !== items.length) return true;
            for (const previous of oldItems) {
                const item = byId.get(String(previous.id));
                if (!item) return true;
                const comparable = field === 'payments' ? paymentForRestoreComparison(item, previous, loan) : item;
                if (isConsolidated && !previous.voided) {
                    if (item.voided !== true || item.voidReason !== 'consolidation-undone' ||
                        !same(without(previous, structuralFields), without(comparable, structuralFields))) return true;
                    if (field === 'payments') {
                        try {
                            const entry = lineage.find({employeeId:emp.id, loanId:loan.id, paymentId:item.id});
                            if (lineage.resolve(entry).some(leaf => leaf.payment.voided || !unmatched.delete(leaf))) return true;
                        } catch { return true; }
                    }
                } else if (!same(movement(previous), movement(comparable))) return true;
            }
            // If a generated payment/charge was cancelled after the undo, the
            // previous snapshot cannot safely replace it.
            if ((loan[field] || []).filter(generated).some(item => item.voided && item.voidReason !== 'consolidation-restored')) return true;
        }
    }
    return unmatched.size !== 0;
}

/**
 * Additional ledger check for an exact restore receipt. Use the same
 * financial preflight and balance calculations as the normal command; a
 * stored hash alone cannot bless independent activity.
 */
export function receiptLedgerValid(employee, root) {
    const undo = root?.consolidationUndone;
    if (undo?.repairedAt || !Array.isArray(undo?.sourceIds) || !Array.isArray(undo?.snapshot)) return false;
    const ids = new Set(undo.sourceIds.map(String));
    const saved = new Set(undo.snapshot.map(loan => String(loan?.id ?? '')));
    if (!ids.size || ids.has('') || ids.size !== undo.sourceIds.length ||
        saved.size !== undo.snapshot.length || saved.size !== ids.size + 1 ||
        ids.has(String(root.id)) || !saved.has(String(root.id)) || [...ids].some(id => !saved.has(id))) return false;
    if ((employee.loans || []).some(loan => ids.has(String(loan.id)) && Array.isArray(loan?.consolidationUndone?.sourceIds))) return false;
    return !restoreFinancialConflict(employee, root);
}

/**
 * Apply only the already validated structural restoration; the caller
 * provides scope checks, ledger validation and (for a real restore) receipt
 * recording. This is also used on a detached projection, never live data.
 */
export function applyValidatedRestore(employee, cons, { at, by = null }) {
    const emp = employee;
    const undone = cons.consolidationUndone;
    const saved = new Map(undone.snapshot.map(l => [String(l.id), l]));
    // Consolidación de una consolidación: si después se deshizo la de adentro, primero hay que volver a consolidarla.
    const innerUndone = (emp.loans || []).find(l => String(l.id) !== String(cons.id) && saved.has(String(l.id)) && Array.isArray(l?.consolidationUndone?.sourceIds));
    if (innerUndone) throw new Error('Uno de sus préstamos era otra consolidación que también se deshizo: vuelve a consolidar esa primero');
    for (const loan of emp.loans || []) {
        const old = saved.get(String(loan.id));
        if (!old) continue;
        for (const item of [...(loan.payments || []), ...(loan.refinancings || [])]) {
            if (item.convertedFrom?.loanId === cons.id && !item.voided) {
                item.voided = true; item.voidedAt = at; item.voidedBy = by; item.voidReason = 'consolidation-restored'; item.updatedAt = at;
            }
            if (loan.id === cons.id && item.voidReason === 'consolidation-undone') {
                item.voided = false; item.voidedAt = null; item.voidedBy = null; item.voidReason = null; item.updatedAt = at;
            }
        }
        for (const key of ['status', 'closedAt', 'closedBy', 'concept', 'consolidatedIntoLoanId']) {
            if (old[key] === undefined) delete loan[key]; else loan[key] = old[key];
        }
        loan.consolidationUndone = null;
        loan.updatedAt = at;
    }
    // A later payment on a restored loan is sequential, even if another
    // device still has the split and there were no converted payments.
    cons.consolidationRestored = { undoAt: undone.at, at };
    emp.updatedAt = at;
    return saved.get(String(cons.id));
}
