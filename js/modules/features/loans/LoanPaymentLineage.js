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

export function loanPaymentEntries(employees = []) {
    const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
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

/**
 * Conversion and cancellation of the same payroll payment on independent
 * snapshots cannot be merged as unrelated LWW records. Fail closed before
 * any merge/write until a coherent ledger can be reconciled explicitly.
 */
export function assertNoConcurrentPayrollConversion(server, local) {
    if (id(server?.id) !== id(local?.id)) return;
    const remoteEntries = loanPaymentEntries([server]), localEntries = loanPaymentEntries([local]);
    const conflict = (entry, message) => {
        const error = new Error(message || 'Conflicto de nómina y consolidaciones: se anuló un abono mientras otro dispositivo modificaba su consolidación. Revisa el libro de préstamos antes de sincronizar; no se reemplazaron los datos.');
        error.code = 'failed-precondition';
        error.reason = 'payroll-consolidation-conflict';
        error.employeeId = id(entry.employee.id);
        throw error;
    };
    const indexUnique = entries => {
        const index = new Map();
        for (const entry of entries) {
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
        // A converted leaf financially cancelled on one side cannot be retired
        // on the other: restoration never legitimately retires a cancelled leaf.
        if (a.source === 'payroll' && b.source === 'payroll' && a.origin === 'conversion' && b.origin === 'conversion' &&
            ((retired(a) && cancelledPayment(b)) || (retired(b) && cancelledPayment(a)))) conflict(entry);
        // A live root versus a structurally voided root with cancelled terminal
        // leaves is also ambiguous, even if a counterpart leaf is missing locally.
        // Recursive traversal includes nested conversions.
        if (a.source === 'payroll' && b.source === 'payroll' && (a.payrollBatchId || b.payrollBatchId || a.payrollClosureId || b.payrollClosureId || a.origin === 'conversion')) {
            for (const [convertedEntry, live, index] of [[other, b, indexes[0]], [entry, a, indexes[1]]]) {
                if (!structural(convertedEntry.payment) || live.voided === true) continue;
                let leaves;
                try { leaves = index.resolve(convertedEntry); } catch { conflict(entry); }
                if (leaves.some(leaf => cancelledPayment(leaf.payment))) conflict(entry);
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
