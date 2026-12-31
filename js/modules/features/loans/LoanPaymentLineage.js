/**
 * Payment representation can move from a consolidated loan to its sources.
 * This index resolves exact employee/loan/payment identity, never amount/date
 * matching. A structural void is not a financial cancellation.
 */
const id = value => value == null ? '' : String(value);
const key = (...parts) => JSON.stringify(parts.map(id));
const cents = value => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
    const scaled = value * 100;
    const rounded = Math.round(scaled);
    return Number.isSafeInteger(rounded) && Math.abs(scaled - rounded) < 1e-6 ? rounded : null;
};
const structural = payment => payment?.voided === true && payment.voidReason === 'consolidation-undone';
const retired = payment => payment?.voided === true && payment.voidReason === 'consolidation-restored';
const cancelledPayment = payment => payment?.voided === true && !structural(payment) && !retired(payment);
const identity = ({ employee, loan, payment }) => key(employee.id, loan.id, payment.id);
const problem = () => new Error('Revisa el linaje de los abonos de la consolidación: hay partes faltantes o contradictorias.');

const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];

export function loanPaymentEntries(employees = []) {
    return list(employees).flatMap(employee => list(employee.loans).flatMap(loan =>
        list(loan.payments).map(payment => ({ employee, loan, payment }))));
}

export function buildLoanPaymentLineage(entries) {
    const exact = new Map(), children = new Map();
    for (const entry of entries) {
        const k = identity(entry);
        if (!exact.has(k)) exact.set(k, []);
        exact.get(k).push(entry);
        const from = entry.payment.convertedFrom;
        if (!id(from?.loanId).trim() || !id(from?.paymentId).trim()) continue;
        const parent = key(entry.employee.id, from.loanId, from.paymentId);
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(entry);
    }
    // An orphan is invisible to a traversal that starts at the payment.
    // Index it against the loan and closure it claims, never by amount.
    const orphanLoans = new Set(), orphanClosures = new Set();
    for (const { employee, payment } of entries) {
        if (payment.voided || payment.origin !== 'conversion' || payment.source !== 'payroll') continue;
        const from = payment.convertedFrom;
        const parents = exact.get(key(employee.id, from?.loanId, from?.paymentId));
        if (parents?.length === 1 && structural(parents[0].payment)) continue;
        if (from?.loanId) orphanLoans.add(key(employee.id, from.loanId));
        if (payment.payrollClosureId) orphanClosures.add(key(employee.id, payment.payrollClosureId));
    }
    function find(ref) {
        if (![ref?.employeeId, ref?.loanId, ref?.paymentId].every(value => id(value).trim())) throw problem();
        const matches = exact.get(key(ref.employeeId, ref.loanId, ref.paymentId)) || [];
        if (matches.length !== 1) throw problem();
        return matches[0];
    }
    function resolve(root, onVisit = () => {}) {
        const seen = new Set();
        function visit(entry, ancestors = []) {
            const k = identity(entry);
            if (![entry.employee.id, entry.loan.id, entry.payment.id].every(value => id(value).trim()) || seen.has(k) || exact.get(k)?.length !== 1 || ancestors.length >= 100) throw problem();
            seen.add(k);
            onVisit(entry);
            const p = entry.payment;
            if (p.source === 'payroll' && (orphanLoans.has(key(entry.employee.id, entry.loan.id)) ||
                orphanClosures.has(key(entry.employee.id, p.payrollClosureId)))) throw problem();
            const parts = (children.get(k) || []).filter(child => !retired(child.payment));
            if (!structural(p)) {
                if (parts.length) throw problem();
                return [entry];
            }
            const sourceIds = entry.loan.consolidationUndone?.sourceIds;
            const sourceSet = new Set((Array.isArray(sourceIds) ? sourceIds : []).map(id));
            const configured = new Set((Array.isArray(entry.loan.consolidatedFromLoanIds) ? entry.loan.consolidatedFromLoanIds : []).map(id));
            const parentAmount = cents(p.amount);
            if (!parts.length || !sourceSet.size || sourceSet.size !== sourceIds.length || parentAmount == null) throw problem();
            let sum = 0;
            const leaves = [];
            for (const child of parts) {
                const cp = child.payment;
                const childAmount = cents(cp.amount);
                if (!sourceSet.has(id(child.loan.id)) || !configured.has(id(child.loan.id)) ||
                    cp.origin !== 'conversion' || childAmount == null) throw problem();
                // Missing optional ownership metadata is allowed; conflicting explicit
                // ownership, closure, period or source is not.
                const owners = new Set([
                    entry.employee.projectId, entry.loan.projectId, p.projectId, p.payrollProjectId,
                    child.loan.projectId, cp.projectId, cp.payrollProjectId
                ].map(id).filter(Boolean));
                if (owners.size > 1 || ['source', 'payrollClosureId', 'payrollPeriodStart', 'payrollPeriodEnd']
                    .some(field => id(p[field]) !== id(cp[field]))) throw problem();
                sum += childAmount;
                if (!Number.isSafeInteger(sum)) throw problem();
                leaves.push(...visit(child, [...ancestors, k]));
            }
            if (sum !== parentAmount) throw problem();
            return leaves;
        }
        return visit(root);
    }
    return { find, resolve };
}

// An untouched device can still hold the exact pre-conversion ledger. Compare
// against the saved records, not just clocks (two devices can disagree on time).
function matchesSavedLoans(loans, snapshot) {
    if (!Array.isArray(snapshot) || !snapshot.length) return false;
    const stable = value => Array.isArray(value) ? value.map(stable)
        : value && typeof value === 'object'
            ? Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])])) : value;
    const normalized = loan => JSON.stringify(stable({ payments: [], installments: [], refinancings: [], edits: [], ...loan }));
    return snapshot.every(saved => loans.has(id(saved.id)) && normalized(loans.get(id(saved.id))) === normalized(saved));
}

// Recovery rewrites closure references inside saved snapshots, but the
// ownership and receipt on the live payment change only on the new project.
function recoveredFromSnapshot(payment, saved, loan) {
    const trail = payment?.projectRecovery;
    if (!trail || saved.projectRecovery || !loan?.projectId || payment.projectId !== loan.projectId ||
        (payment.source === 'payroll' && payment.payrollProjectId !== loan.projectId) ||
        id(payment.payrollClosureId) !== id(saved.payrollClosureId)) return false;
    const from = saved.payrollProjectId || saved.projectId || saved.payrollBatchSnapshot?.projectId;
    if (id(from) !== id(trail.originalProjectId)) return false;
    const original = trail.originalBatchSnapshot;
    return !saved.payrollBatchSnapshot ? !original : original?.id === saved.payrollBatchSnapshot.id &&
        original.projectId === from && original.previewFingerprint === saved.payrollBatchSnapshot.previewFingerprint &&
        id(original.closureId) === id(trail.originalClosureId) && payment.payrollBatchSnapshot?.projectId === loan.projectId;
}

export function paymentForRestoreComparison(payment, saved, loan) {
    if (!recoveredFromSnapshot(payment, saved, loan)) return payment;
    const comparable = { ...payment };
    delete comparable.projectRecovery;
    for (const field of ['projectId', 'payrollProjectId']) {
        if (saved[field] === undefined) delete comparable[field];
        else comparable[field] = saved[field];
    }
    if (saved.payrollBatchSnapshot) {
        comparable.payrollBatchSnapshot = { ...payment.payrollBatchSnapshot, projectId: saved.payrollBatchSnapshot.projectId };
    }
    return comparable;
}

// Only when both devices already split the group, ignore the bookkeeping
// left by an intervening restore. Keep dates and order that affect allocation.
function allocationInputs(loan, current) {
    const copy = { ...loan };
    delete copy.updatedAt;
    delete copy.consolidationRestored;
    if (!copy.consolidationUndone) delete copy.consolidationUndone;
    for (const field of ['payments', 'refinancings']) {
        copy[field] = (loan[field] || []).filter(item => !retired(item)).map(item => {
            const movement = { ...item };
            if (field === 'payments' && current?.projectRecovery) {
                const live = current.payments?.find(p => id(p.id) === id(item.id));
                if (recoveredFromSnapshot(live, item, current) && live.projectRecovery.originalClosureId) {
                    movement.payrollClosureId = live.projectRecovery.originalClosureId;
                    if (movement.payrollBatchSnapshot) {
                        movement.payrollBatchSnapshot = { ...movement.payrollBatchSnapshot, closureId: movement.payrollClosureId };
                    }
                }
            }
            delete movement.updatedAt;
            if (!movement.voided) {
                delete movement.voidedAt;
                delete movement.voidedBy;
                delete movement.voidReason;
            }
            return movement;
        });
    }
    return copy;
}

function compatibleSplits(loan, other, current, opposite) {
    const first = loan.consolidationUndone, second = other.consolidationUndone;
    if (first.at > second.at) return compatibleSplits(other, loan, opposite, current);
    const saved = first.snapshot.map(l => allocationInputs(l, current.get(id(l.id))));
    const byId = new Map(second.snapshot.map(l => [id(l.id), allocationInputs(l, opposite.get(id(l.id)))]));
    if (byId.size !== saved.length) return false;
    const receipt = second.snapshot.find(l => id(l.id) === id(loan.id))?.consolidationRestored;
    // Only an untouched earlier split can accept new movements following
    // a proven restoration of that particular split. All old inputs must match.
    if (receipt && receipt.undoAt === first.at && receipt.at > first.at && second.at > receipt.at &&
        saved.every(l => current.get(id(l.id))?.updatedAt === first.at)) {
        const prior = saved.find(l => id(l.id) === id(loan.id));
        const next = byId.get(id(loan.id));
        if (!prior || !next) return false;
        for (const field of ['payments', 'refinancings']) {
            const originalIds = new Set(prior[field].map(item => id(item.id)));
            next[field] = next[field].filter(item => originalIds.has(id(item.id)) ||
                !((item.recordedAt ?? item.createdAt) > receipt.at));
        }
    }
    return matchesSavedLoans(byId, saved);
}

// A new movement on either representation cannot be carried across by an
// id-based union. It would count on a closed loan or reopen both sides.
function hasUnsharedActivity(loan, baseline, convertedFrom) {
    if (!baseline || loan.closure?.reason !== baseline.closure?.reason ||
        loan.closure?.at !== baseline.closure?.at || loan.principal !== baseline.principal ||
        loan.interestRate !== baseline.interestRate ||
        (loan.status === 'written-off' && !loan.consolidationUndone?.sourceIds) ||
        JSON.stringify(loan.edits || []) !== JSON.stringify(baseline.edits || [])) return true;
    for (const field of ['payments', 'refinancings']) {
        const previous = new Map((baseline[field] || []).map(item => [id(item.id), item]));
        for (const item of loan[field] || []) {
            if (convertedFrom != null && id(item.convertedFrom?.loanId) === id(convertedFrom)) {
                if (cancelledPayment(item)) return true;
                continue;
            }
            if (structural(item) || retired(item)) continue;
            const peer = previous.get(id(item.id));
            if (!peer || peer.amount !== item.amount || peer.interestAmount !== item.interestAmount ||
                id(peer.payrollBatchId) !== id(item.payrollBatchId) || id(peer.payrollClosureId) !== id(item.payrollClosureId) ||
                id(peer.adjustedBy) !== id(item.adjustedBy) ||
                !!peer.voided !== !!item.voided) return true;
        }
    }
    return false;
}

function checkSplitLoans(opened, closed, unchanged, conflict) {
    const index = loans => new Map(list(loans).map(loan => [id(loan.id), loan]));
    const current = index(opened.loans), opposite = index(closed.loans);
    for (const loan of current.values()) {
        const undo = loan.consolidationUndone;
        const other = opposite.get(id(loan.id));
        if (!other) continue;
        if (loan.consolidationRestored && !other.consolidationUndone?.sourceIds) {
            if (((other.closure && !loan.closure) || (other.status === 'written-off' && loan.status !== 'written-off')) &&
                !(other.updatedAt > loan.updatedAt)) conflict({ employee: opened });
            for (const charge of other.refinancings || []) {
                if (!cancelledPayment(charge)) continue;
                const active = (loan.refinancings || []).find(r => id(r.id) === id(charge.id));
                if (active && !active.voided && !(charge.updatedAt > active.updatedAt)) conflict({ employee: opened });
            }
        }
        if (!Array.isArray(undo?.sourceIds)) continue;
        if (other.consolidationUndone?.sourceIds) {
            // Deterministic part IDs are only comparable when the devices
            // allocated the same original ledger. An earlier payment can
            // move part of a later one to a different source loan.
            const peerSnapshot = other.consolidationUndone.snapshot;
            if (Array.isArray(undo.snapshot) && Array.isArray(peerSnapshot) &&
                !compatibleSplits(loan, other, current, opposite)) conflict({ employee: opened });
            // Both saw the split, but one device may have rolled its sources
            // into a new principal while the other changed the underlying debt.
            for (const sourceId of undo.sourceIds) {
                const source = current.get(id(sourceId)), peer = opposite.get(id(sourceId));
                if (!source || !peer) continue;
                // A second split can have a newer clock without knowing about
                // a later decision to close a source or cancel its interest.
                const closedSource = source.closure || (source.status === 'written-off' && !source.consolidationUndone?.sourceIds);
                if (closedSource && !peer.closure && peer.status !== 'written-off' &&
                    !(source.updatedAt > peer.updatedAt)) conflict({ employee: opened });
                for (const charge of source.refinancings || []) {
                    if (id(charge.convertedFrom?.loanId) !== id(loan.id) || !cancelledPayment(charge)) continue;
                    const match = (peer.refinancings || []).find(r => id(r.id) === id(charge.id));
                    if (match && !cancelledPayment(match) && !(charge.updatedAt > match.updatedAt)) conflict({ employee: opened });
                }
                if (!peer.consolidatedIntoLoanId || source.consolidatedIntoLoanId === peer.consolidatedIntoLoanId) continue;
                if (source.consolidatedIntoLoanId || !(peer.updatedAt > source.updatedAt) ||
                    hasUnsharedActivity(source, peer)) conflict({ employee: opened });
            }
            continue;
        }
        if (matchesSavedLoans(opposite, undo.snapshot)) {
            // The merge picks a winner per record. A tied or slower clock
            // can otherwise retain both the consolidated loan and its sources.
            if (undo.snapshot.some(saved => {
                const split = current.get(id(saved.id));
                return !split || (Number.isFinite(saved.updatedAt) &&
                    !(Number.isFinite(split.updatedAt) && split.updatedAt > saved.updatedAt));
            })) conflict({ employee: opened });
            unchanged.add(loan);
            continue;
        }
        const saved = undo.snapshot?.find(item => id(item.id) === id(loan.id));
        const receipt = other.consolidationRestored;
        const restored = receipt && receipt.undoAt === undo.at && receipt.at > undo.at &&
            undo.sourceIds.every(sourceId => {
                const src = opposite.get(id(sourceId));
                return src && id(src.consolidatedIntoLoanId) === id(loan.id) && src.updatedAt >= receipt.at;
            });
        if (!restored && (!(loan.updatedAt > other.updatedAt) || hasUnsharedActivity(other, saved))) conflict({ employee: opened });
        for (const sourceId of undo.sourceIds) {
            const source = current.get(id(sourceId)), original = opposite.get(id(sourceId));
            if (!source || !original || id(original.consolidatedIntoLoanId) !== id(loan.id)) continue;
            const wins = restored ? original.updatedAt > source.updatedAt : source.updatedAt > original.updatedAt;
            if (!wins || source.consolidatedIntoLoanId != null || hasUnsharedActivity(source, original, loan.id)) {
                conflict({ employee: opened });
            }
        }
    }
}

/**
 * Conversion and cancellation of the same payroll payment on independent
 * snapshots cannot be merged as unrelated LWW records. Fail closed before
 * any merge/write until a coherent ledger can be reconciled explicitly.
 */
export function assertNoConcurrentPayrollConversion(server, local) {
    if (id(server?.id) !== id(local?.id)) return;
    const remoteEntries = loanPaymentEntries([server]), localEntries = loanPaymentEntries([local]);
    const conflict = (entry, message) => {
        const error = new Error(message || 'Conflicto de nómina y consolidaciones: hay cambios incompatibles en los préstamos. Revisa los movimientos antes de sincronizar. No se reemplazaron los datos.');
        error.code = 'failed-precondition';
        error.reason = 'payroll-consolidation-conflict';
        error.employeeId = id(entry.employee.id);
        throw error;
    };
    const unchanged = new Set();
    checkSplitLoans(server, local, unchanged, conflict);
    checkSplitLoans(local, server, unchanged, conflict);
    const indexUnique = entries => {
        const index = new Map();
        for (const entry of entries) {
            // Legacy manual records get deterministic IDs in unionById.
            if (!id(entry.payment.id) && entry.payment.source !== 'payroll' && !entry.payment.convertedFrom) continue;
            const k = identity(entry);
            if (index.has(k)) conflict(entry, 'Identidad de abono repetida: revisa el libro de préstamos antes de sincronizar; no se reemplazaron los datos.');
            index.set(k, entry);
        }
        return index;
    };
    const remote = indexUnique(remoteEntries), localById = indexUnique(localEntries);
    const indexes = [buildLoanPaymentLineage(remoteEntries), buildLoanPaymentLineage(localEntries)];
    for (const entry of localEntries) {
        const other = remote.get(identity(entry));
        if (!other) continue;
        const a = other.payment, b = entry.payment;
        // Restoring a group reactivates the roots with the restore timestamp.
        // It must not win over a cancellation it never observed.
        if (Boolean(a.voided) !== Boolean(b.voided)) {
            const live = a.voided ? entry : other;
            const cancelled = a.voided ? a : b;
            const restoredAt = live.loan.consolidationRestored?.at;
            if (restoredAt && cancelledPayment(cancelled) && !(cancelled.updatedAt > live.payment.updatedAt) &&
                !(live.payment.restoredAt > cancelled.updatedAt)) conflict(entry);
        }
        if (a.origin === 'conversion' && b.origin === 'conversion') {
            for (const [side, peer] of [[other, b], [entry, a]]) {
                const cancelled = side.payment;
                if (!cancelledPayment(cancelled)) continue;
                if (retired(peer)) {
                    // A second undo reuses the part ID from the previous cycle.
                    const parent = side.employee.loans.find(l => id(l?.id) === id(cancelled.convertedFrom?.loanId));
                    if (!unchanged.has(parent)) conflict(entry);
                }
                if ((!peer.voided || retired(peer)) && !(Number(cancelled.updatedAt) > Number(peer.updatedAt))) conflict(entry);
            }
        }
        // A live root versus a structurally voided root with cancelled terminal
        // leaves is also ambiguous, even if a counterpart leaf is missing locally.
        // Recursive traversal includes nested conversions.
        if (a.source === 'payroll' && b.source === 'payroll' && (a.payrollBatchId || b.payrollBatchId || a.payrollClosureId || b.payrollClosureId || a.origin === 'conversion')) {
            for (const [convertedEntry, live, index] of [[other, b, indexes[0]], [entry, a, indexes[1]]]) {
                if (!structural(convertedEntry.payment) || live.voided === true) continue;
                let leaves;
                try { leaves = index.resolve(convertedEntry); } catch { conflict(entry); }
                if (leaves.some(leaf => cancelledPayment(leaf.payment))) {
                    if (!unchanged.has(convertedEntry.loan) ||
                        !(Number(convertedEntry.payment.updatedAt) > Number(live.updatedAt))) conflict(entry);
                }
            }
        }
        const converted = structural(a) ? a : structural(b) ? b : null;
        const cancelled = converted === a ? b : a;
        if (!converted || cancelled.voided !== true || structural(cancelled) || retired(cancelled) ||
            converted.source !== 'payroll' || !(converted.payrollBatchId || converted.payrollClosureId)) continue;
        // Normal sequential restore -> cancel is not a race when the cancelling
        // snapshot demonstrably saw and retired every node in the conversion
        // graph, including intermediate structural nodes of nested conversions.
        // Require matching identity, amounts, and strictly newer retirement
        // timestamps; a re-undo can reuse deterministic IDs.
        const conversionIndex = converted === a ? indexes[0] : indexes[1];
        const convertedEntry = converted === a ? other : entry;
        const cancelledSideById = converted === a ? localById : remote;
        const nodes = [];
        try { conversionIndex.resolve(convertedEntry, node => { if (node !== convertedEntry) nodes.push(node); }); }
        catch { conflict(entry); }
        if (nodes.length && Number(cancelled.updatedAt) > Number(converted.updatedAt) &&
            nodes.every(node => {
                const counterpart = cancelledSideById.get(identity(node))?.payment;
                const p = node.payment;
                return !cancelledPayment(p) && retired(counterpart) &&
                    cents(counterpart.amount) === cents(p.amount) &&
                    id(counterpart.convertedFrom?.loanId) === id(p.convertedFrom?.loanId) &&
                    id(counterpart.convertedFrom?.paymentId) === id(p.convertedFrom?.paymentId) &&
                    id(counterpart.payrollClosureId) === id(p.payrollClosureId) &&
                    Number(counterpart.updatedAt) > Number(p.updatedAt) &&
                    Number(cancelled.updatedAt) > Number(counterpart.updatedAt);
            })) continue;
        conflict(entry);
    }
}
