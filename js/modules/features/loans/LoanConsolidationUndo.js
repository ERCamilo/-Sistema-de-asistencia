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
import { applyValidatedRestore, consolidatedInterest as ownInterest, restoreFinancialConflict } from './LoanConsolidationRestoreCore.js';
import { prepareRestoreReceipt, retainRestoreReceipt } from './LoanConsolidationProof.js';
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
        // Keep incomplete groups visible for review; filtering missing sources
        // must never turn a partial delivery into a valid consolidation.
        .map(loan => ({ loan, sources: loan.consolidatedFromLoanIds.map(id => loans.find(l => String(l.id) === String(id))).filter(Boolean) }));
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

export function consolidationReviewReason(cons, loans = null) {
    if (loans !== null) {
        const ids = Array.isArray(cons.consolidatedFromLoanIds) ? cons.consolidatedFromLoanIds.map(id => String(id ?? '')) : [];
        const own = String(cons.id ?? '');
        if (!own.trim() || !ids.length || ids.some(id => !id.trim() || id === own) ||
            new Set(ids).size !== ids.length || !Array.isArray(loans) ||
            [own, ...ids].some(id => loans.filter(loan => loan && String(loan.id ?? '') === id).length !== 1)) {
            return 'La consolidación tiene préstamos de origen incompletos o identificadores repetidos. Sincroniza o revisa los datos antes de separarla; no se cambió el saldo.';
        }
    }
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
    const reason = consolidationReviewReason(cons, emp.loans);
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
    const receipt = prepareRestoreReceipt(emp, cons, at, by);
    const previousRoot = applyValidatedRestore(emp, cons, { at, by });
    retainRestoreReceipt(cons, receipt, previousRoot);
    return cons;
}
