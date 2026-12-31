/**
 * 🔓 LoanConsolidationUndo — deshace consolidaciones (decisión 2026-10-05).
 *
 * Antes, «Consolidar» cerraba los préstamos de origen como saldados (aunque
 * debían) y creaba uno nuevo cuyo capital era la suma de los saldos. Eso
 * convertía interés en capital, inflaba «Prestado» y hacía ver como perdonado
 * lo que solo se trasladó. La cuenta de préstamos ya cubre lo que se buscaba,
 * así que cada consolidación se deshace y los préstamos vuelven a ser separados:
 *
 *   1. Los préstamos de origen se reabren con su capital e interés reales.
 *   2. El interés propio del préstamo consolidado y sus refinanciamientos pasan
 *      a los de origen como refinanciamientos (motivo «consolidation»),
 *      repartidos según lo que debía cada uno en ese momento.
 *   3. Cada abono del consolidado se reparte con la regla de la cuenta
 *      (interés de todos, luego capital del más viejo), en el mismo orden y con
 *      la misma fecha, nómina y cierre. Origen «conversion»; el abono original
 *      queda anulado con voidReason 'consolidation-undone' y las partes nuevas
 *      lo enlazan con convertedFrom (deshacer el cierre de nómina las anula también).
 *   4. El consolidado queda anulado con consolidationUndone (no se borra) y
 *      guarda una copia de los préstamos de antes para poder revertirlo.
 *
 * El total cobrado en cada nómina no cambia: solo a qué préstamo se aplicó.
 */

import { LOAN_STATUS, REFINANCE_BASES, round2, getBalance, assertLoanEmployeeInScope } from './LoansService.js';
import { buildLoanPaymentLineage, loanPaymentEntries, paymentForRestoreComparison } from './LoanPaymentLineage.js';
import { getAccountSummary, allocateAccountPayment, getLoanPending, getLoanNumbers, MOVEMENT_ORIGIN } from './LoanAccount.js';

export const CONSOLIDATION_REASON = 'consolidation';
const AUDIT_RE = /\s*\[Consolidado en [^\]]*\]/g;

// Ids deterministas: si dos dispositivos deshacen la misma consolidación, generan
// los mismos registros y la sincronización (unión por id) no los duplica.
const convId = (...parts) => ['CONV', ...parts.map(String)].join('-');

/** Agrega o reactiva (mismo id) un registro: deshacer → revertir → deshacer no duplica. */
function upsert(list, item) {
    const index = list.findIndex(existing => String(existing.id) === String(item.id));
    if (index >= 0) list[index] = { ...list[index], ...item };
    else list.push(item);
}
const clone = value => JSON.parse(JSON.stringify(value));
const order = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.recordedAt ?? a.createdAt) || 0) - (Number(b.recordedAt ?? b.createdAt) || 0);

/**
 * Un consolidado deshecho guarda sourceIds y snapshot en consolidationUndone.
 * Un préstamo reabierto al deshacer otra consolidación solo guarda { from }; si
 * él mismo era una consolidación (consolidación de una consolidación), todavía
 * se puede deshacer.
 */
export function isUndoneConsolidation(loan) {
    return Array.isArray(loan?.consolidationUndone?.sourceIds);
}

/** Consolidaciones del empleado que todavía se pueden deshacer. */
export function findConsolidations(emp) {
    const loans = emp?.loans || [];
    return loans
        .filter(loan => Array.isArray(loan.consolidatedFromLoanIds) && loan.consolidatedFromLoanIds.length && !isUndoneConsolidation(loan))
        .map(loan => ({ loan, sources: loan.consolidatedFromLoanIds.map(id => loans.find(l => String(l.id) === String(id))).filter(Boolean) }))
        .filter(item => item.sources.length);
}

/**
 * Consolidación dañada por la versión anterior (deshacía primero la de adentro):
 * sigue abierta, pero sus préstamos de origen ya se reabrieron como si se hubiera
 * deshecho. Su saldo y el de sus préstamos se cuentan dos veces.
 */
export function isDamagedConsolidation(emp, loan) {
    if (!Array.isArray(loan?.consolidatedFromLoanIds) || !loan.consolidatedFromLoanIds.length || isUndoneConsolidation(loan)) return false;
    const loans = emp?.loans || [];
    return loan.consolidatedFromLoanIds.some(id => {
        const src = loans.find(l => String(l.id) === String(id));
        return src && String(src.consolidationUndone?.from ?? '') === String(loan.id);
    });
}

/** Consolidación deshecha al reparar (o que contenía una reparada): ya no se vuelve a consolidar. */
export function isRepairedConsolidation(loan) {
    return Boolean(loan?.consolidationUndone?.repairedAt);
}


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
    const expected = new Map([['interest', cents(ownInterest(original))]]);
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
            if (charge.voided || !sources.has(String(loan.id)) || charge.reason !== CONSOLIDATION_REASON) return true;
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
function restoreFinancialConflict(emp, cons) {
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
        if (isConsolidated ? loan.status !== LOAN_STATUS.WRITTEN_OFF : loan.status === LOAN_STATUS.WRITTEN_OFF) return true;
        if (!same(loan.closure ?? null, old.closure ?? null) || loan.consolidatedIntoLoanId != null) return true;
        if (!isConsolidated && loan.status === LOAN_STATUS.PAID && getBalance(loan) > 0.01) return true;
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

/** Por qué no se puede «Volver a consolidar» esta consolidación (o null si se puede). */
export function consolidationRestoreBlock(emp, loanId) {
    const cons = (emp?.loans || []).find(l => String(l.id) === String(loanId));
    if (!cons?.consolidationUndone?.snapshot) return 'Esta consolidación no está deshecha';
    if (isRepairedConsolidation(cons)) return 'Esta consolidación se reparó: la copia de cómo estaba ya no es confiable y volver a consolidarla dejaría mal el saldo.';
    if ((emp.loans || []).some(l => isDamagedConsolidation(emp, l))) return 'Esta cuenta tiene una consolidación dañada: repárala primero desde «Consolidaciones» en la pantalla de Préstamos.';
    if (!Array.isArray(cons.consolidationUndone.sourceIds) || !Array.isArray(cons.consolidationUndone.snapshot)) return 'El historial de esta consolidación está incompleto. Revisa los préstamos antes de restaurarla.';
    const sourceIds = new Set(cons.consolidationUndone.sourceIds.map(String));
    const snapshotIds = new Set(cons.consolidationUndone.snapshot.map(loan => String(loan?.id ?? '')));
    if (!sourceIds.size || sourceIds.size !== cons.consolidationUndone.sourceIds.length ||
        snapshotIds.size !== cons.consolidationUndone.snapshot.length || snapshotIds.size !== sourceIds.size + 1 ||
        sourceIds.has(String(cons.id)) || sourceIds.has('') || !snapshotIds.has(String(cons.id)) || [...sourceIds].some(id => !snapshotIds.has(id))) return 'El historial de esta consolidación está incompleto. Revisa los préstamos antes de restaurarla.';
    if ((emp.loans || []).some(l => sourceIds.has(String(l.id)) && isUndoneConsolidation(l))) {
        return 'Uno de sus préstamos era otra consolidación que también se deshizo: vuelve a consolidar esa primero';
    }
    if (restoreFinancialConflict(emp, cons)) return 'Hay movimientos financieros posteriores o contradictorios. No se puede volver a consolidar sin revisar los abonos y conservar su saldo.';
    return null;
}

/** Consolidación (sin deshacer) que incluye a este préstamo, si la hay. */
function containingConsolidation(emp, loanId) {
    return findConsolidations(emp).find(c => String(c.loan.id) !== String(loanId)
        && c.loan.consolidatedFromLoanIds.some(id => String(id) === String(loanId))) || null;
}

/**
 * Orden para deshacer todas: de afuera hacia adentro. Si C2 consolidó a C1 (que
 * a su vez consolidó a A y B), primero C2 (reabre C1 y D) y después C1 (reabre
 * A y B). Al revés, el saldo de C1 quedaría contado dos veces.
 */
export function consolidationUndoOrder(emp) {
    const remaining = findConsolidations(emp);
    const ordered = [];
    while (remaining.length) {
        const index = remaining.findIndex(c => !remaining.some(o => o !== c
            && o.loan.consolidatedFromLoanIds.some(id => String(id) === String(c.loan.id))));
        if (index < 0) break; // ciclo imposible: no se fuerza ningún orden
        ordered.push(remaining.splice(index, 1)[0]);
    }
    return ordered;
}

/** Interés propio del consolidado (el % que se le puso al consolidar). */
function ownInterest(loan) {
    return loan.interestIncluded ? 0 : round2(Number(loan.principal || 0) * Number(loan.interestRate || 0) / 100);
}

/** Reparte un monto en proporción a lo que debe cada préstamo (el último absorbe el redondeo). */
function proportional(loans, amount) {
    const bal = loans.map(l => getBalance(l));
    const total = bal.reduce((t, v) => t + v, 0);
    if (!(total > 0)) return loans.map((l, i) => (i === loans.length - 1 ? round2(amount) : 0));
    let left = round2(amount);
    return loans.map((l, i) => {
        if (i === loans.length - 1) return left;
        const v = round2(amount * bal[i] / total);
        left = round2(left - v);
        return v;
    });
}

export function consolidationReviewReason(cons) {
    // Conversion IDs are derived from the originals. Two unidentified or
    // repeated movements would overwrite each other in upsert.
    for (const records of [cons.payments || [], cons.refinancings || []]) {
        const ids = new Set();
        for (const record of records) {
            if (record.voided) continue;
            if (record.adjustedBy || record.adjustment) {
                return 'Revisa el ajuste de la consolidación antes de separar los préstamos.';
            }
            const key = String(record.id ?? '').trim();
            if (!key || ids.has(key)) return 'Revisa los identificadores de los abonos y refinanciamientos antes de separar los préstamos.';
            ids.add(key);
        }
    }
    return null;
}

/**
 * Deshace una consolidación. Muta emp.loans.
 * @returns {{ consolidated, sources, movedPayments, movedInterest }}
 */
export function undoConsolidation(emp, consolidatedLoanId, { by = null, at = Date.now(), projectScope = null } = {}) {
    assertLoanEmployeeInScope(emp, projectScope, 'LoanConsolidationUndo.undoConsolidation');
    const item = findConsolidations(emp).find(c => String(c.loan.id) === String(consolidatedLoanId));
    if (!item) throw new Error('No es una consolidación que se pueda deshacer');
    const outer = containingConsolidation(emp, consolidatedLoanId);
    if (outer) throw new Error('Esta consolidación quedó dentro de otra más nueva: deshaz primero esa (la de afuera)');
    const { loan: cons, sources } = item;
    const reason = consolidationReviewReason(cons);
    if (reason) throw new Error(reason);
    // Reparación: la versión anterior ya había reabierto sus préstamos de origen.
    const repairing = isDamagedConsolidation(emp, cons);
    const snapshot = clone([cons, ...sources]);
    const before = getAccountSummary(emp).balance;

    // 1. Reabrir los préstamos de origen
    for (const src of sources) {
        src.concept = String(src.concept || '').replace(AUDIT_RE, '').trim() || 'Préstamo';
        // Si el préstamo de origen era a su vez una consolidación, se conserva lo que ya tenía.
        src.consolidationUndone = { ...(src.consolidationUndone || {}), from: cons.id, at, by };
        delete src.consolidatedIntoLoanId;
        src.status = LOAN_STATUS.ACTIVE;
        src.closedAt = null;
        src.closedBy = null;
        src.updatedAt = at;
    }
    const open = () => sources.filter(s => s.status === LOAN_STATUS.ACTIVE && getBalance(s) > 0.004);
    const addCharge = (amount, date, note, extra = {}, key = '') => {
        if (!(amount > 0.004)) return 0;
        const targets = open().length ? open() : sources;
        proportional(targets, amount).forEach((value, i) => {
            if (!(value > 0)) return;
            const target = targets[i];
            if (!Array.isArray(target.refinancings)) target.refinancings = [];
            upsert(target.refinancings, {
                id: convId(key, target.id), date, basis: REFINANCE_BASES.PENDING, baseAmount: 0, interestRate: 0, interestAmount: value,
                note, reason: CONSOLIDATION_REASON, origin: MOVEMENT_ORIGIN.ACCOUNT, accountTxId: extra.txId || null,
                ...(extra.effectiveAt ? { effectiveAt: extra.effectiveAt } : {}),
                convertedFrom: extra.convertedFrom || null, createdBy: by, createdAt: at, updatedAt: at, voided: false, voidedAt: null, voidedBy: null, voidReason: null
            });
            if (target.status !== LOAN_STATUS.ACTIVE && getBalance(target) > 0.01) { target.status = LOAN_STATUS.ACTIVE; target.closedAt = null; }
        });
        return amount;
    };

    // 2. Interés propio del consolidado
    let movedInterest = addCharge(ownInterest(cons), cons.startDate, `Interés de la consolidación (${cons.interestRate} %)`, { txId: convId('INT', cons.id), convertedFrom: { loanId: cons.id, kind: 'interest' } }, `INT-${cons.id}`);

    // 3. Refinanciamientos y abonos del consolidado, en orden
    const events = [
        ...(cons.refinancings || []).filter(r => !r.voided).map(r => ({ kind: 'refi', item: r, date: r.date, createdAt: r.createdAt })),
        ...(cons.payments || []).filter(p => !p.voided).map(p => ({ kind: 'pay', item: p, date: p.date, recordedAt: p.recordedAt }))
    ].sort(order);
    let movedPayments = 0;
    for (const event of events) {
        const original = event.item;
        if (event.kind === 'refi') {
            movedInterest += addCharge(Number(original.interestAmount || 0), original.date, original.note || 'Refinanciamiento de la consolidación', { txId: convId(original.id), effectiveAt: original.effectiveAt || original.createdAt, convertedFrom: { loanId: cons.id, refinancingId: original.id } }, original.id);
            original.voided = true; original.voidedAt = at; original.voidedBy = by; original.voidReason = 'consolidation-undone'; original.updatedAt = at;
            continue;
        }
        const pool = [...sources].sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')))
            .map(loan => ({ loan, number: 0, ...getLoanPending({ ...loan, status: LOAN_STATUS.ACTIVE }) })).filter(x => x.balance > 0.004);
        const { parts, excess } = allocateAccountPayment(pool, Number(original.amount || 0));
        const txId = convId(original.id);
        const pieces = parts.map(p => ({ loan: sources.find(s => s.id === p.loanId), amount: p.amount, allocation: { interest: p.interest, capital: p.capital } }));
        if (excess > 0.004) pieces.push({ loan: sources[sources.length - 1], amount: excess, allocation: { interest: 0, capital: 0 }, excess: true });
        for (const piece of pieces) {
            const payment = {
                id: convId(original.id, piece.loan.id, piece.excess ? 'x' : 'p'), date: original.date, amount: round2(piece.amount), note: original.note || '',
                recordedBy: original.recordedBy || null, recordedAt: Number(original.recordedAt) || at, updatedAt: at,
                voided: false, voidedAt: null, voidedBy: null, voidReason: null, origin: 'conversion', accountTxId: txId, allocation: piece.allocation,
                convertedFrom: { loanId: cons.id, paymentId: original.id }
            };
            for (const field of ['source', 'channel', 'payrollClosureId', 'payrollPeriodStart', 'payrollPeriodEnd']) {
                if (original[field] != null) payment[field] = original[field];
            }
            upsert(piece.loan.payments, payment);
            piece.loan.updatedAt = at;
        }
        original.voided = true; original.voidedAt = at; original.voidedBy = by; original.voidReason = 'consolidation-undone'; original.updatedAt = at;
        movedPayments += Number(original.amount || 0);
        for (const src of sources) {
            if (src.status === LOAN_STATUS.ACTIVE && getBalance(src) <= 0.01) { src.status = LOAN_STATUS.PAID; src.closedAt = at; src.closedBy = by; }
        }
    }

    // 4. Anular el consolidado (sin borrarlo) y guardar la copia para revertir
    cons.status = LOAN_STATUS.WRITTEN_OFF;
    cons.closedAt = at;
    cons.closedBy = by;
    cons.consolidationUndone = { ...(cons.consolidationUndone || {}), at, by, sourceIds: sources.map(s => s.id), snapshot };
    delete cons.consolidationRestored;
    cons.updatedAt = at;
    if (repairing) markRepaired(emp, cons, { at, by });
    emp.updatedAt = at;
    const after = getAccountSummary(emp).balance;
    return { consolidated: cons, sources, movedPayments: round2(movedPayments), movedInterest: round2(movedInterest), before, after };
}

/** Marca la reparada y las consolidaciones deshechas que la contenían (hacia afuera). */
function markRepaired(emp, cons, { at, by }) {
    const marked = new Set();
    let current = [cons];
    while (current.length && marked.size < 50) {
        for (const loan of current) {
            marked.add(String(loan.id));
            loan.consolidationUndone = { ...loan.consolidationUndone, repairedAt: at, repairedBy: by };
            loan.updatedAt = at;
        }
        const ids = new Set(current.map(l => String(l.id)));
        current = (emp.loans || []).filter(l => isUndoneConsolidation(l) && !marked.has(String(l.id))
            && l.consolidationUndone.sourceIds.some(id => ids.has(String(id))));
    }
}

/** Vista previa sin tocar los datos: cómo queda cada préstamo y la cuenta. */
export function previewUndoConsolidation(emp, consolidatedLoanId) {
    const copy = clone(emp);
    const numbers = getLoanNumbers(emp.loans || []);
    const result = undoConsolidation(copy, consolidatedLoanId, { at: Date.now(), projectScope: { enabled: false } });
    return {
        before: result.before,
        after: result.after,
        movedPayments: result.movedPayments,
        movedInterest: result.movedInterest,
        consolidatedNumber: numbers.get(consolidatedLoanId),
        sources: result.sources.map(src => ({ id: src.id, number: numbers.get(src.id), startDate: src.startDate, principal: src.principal, status: src.status, ...getLoanPending(src) }))
    };
}

/**
 * Revierte una consolidación deshecha: anula las partes convertidas (no las
 * borra, para que la sincronización no las resucite), reactiva los movimientos
 * originales del consolidado y devuelve estados y conceptos de antes.
 */
export function restoreConsolidation(emp, consolidatedLoanId, { by = null, at = Date.now(), projectScope = null } = {}) {
    assertLoanEmployeeInScope(emp, projectScope, 'LoanConsolidationUndo.restoreConsolidation');
    const cons = (emp.loans || []).find(l => String(l.id) === String(consolidatedLoanId));
    const undone = cons?.consolidationUndone;
    if (!undone?.snapshot) throw new Error('Esta consolidación no está deshecha');
    const block = consolidationRestoreBlock(emp, consolidatedLoanId);
    if (block) throw new Error(block);
    const saved = new Map(undone.snapshot.map(l => [String(l.id), l]));
    // Consolidación de una consolidación: si después se deshizo la de adentro, primero hay que volver a consolidarla.
    const innerUndone = (emp.loans || []).find(l => String(l.id) !== String(cons.id) && saved.has(String(l.id)) && isUndoneConsolidation(l));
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
    return cons;
}
