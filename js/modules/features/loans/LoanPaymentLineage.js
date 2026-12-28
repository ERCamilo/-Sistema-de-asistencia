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
        if (!from?.loanId || !from?.paymentId) continue;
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
    function resolve(root) {
        const seen = new Set();
        function visit(entry, ancestors = []) {
            const k = identity(entry);
            if (![entry.employee.id, entry.loan.id, entry.payment.id].every(value => id(value).trim()) || seen.has(k) || exact.get(k)?.length !== 1 || ancestors.length >= 100) throw problem();
            seen.add(k);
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
    const remote = new Map(remoteEntries.map(entry => [identity(entry), entry]));
    const localById = new Map(localEntries.map(entry => [identity(entry), entry]));
    for (const entry of localEntries) {
        const other = remote.get(identity(entry));
        if (!other) continue;
        const a = other.payment, b = entry.payment;
        const converted = structural(a) ? a : structural(b) ? b : null;
        const cancelled = converted === a ? b : a;
        if (!converted || cancelled.voided !== true || structural(cancelled) || retired(cancelled) ||
            converted.source !== 'payroll' || !(converted.payrollBatchId || converted.payrollClosureId)) continue;
        // Normal sequential restore -> cancel is not a race when the cancelling
        // snapshot demonstrably saw and retired every direct conversion leaf.
        // A later undo reuses IDs, so also require strictly newer retirements.
        const conversionSide = converted === a ? remoteEntries : localEntries;
        const cancelledSideById = converted === a ? localById : remote;
        const parts = conversionSide.filter(child => !retired(child.payment) &&
            id(child.payment.convertedFrom?.loanId) === id(entry.loan.id) &&
            id(child.payment.convertedFrom?.paymentId) === id(converted.id));
        if (parts.length && Number(cancelled.updatedAt) > Number(converted.updatedAt) &&
            parts.every(part => {
                const counterpart = cancelledSideById.get(identity(part))?.payment;
                return !part.payment.voided && retired(counterpart) &&
                    cents(counterpart.amount) === cents(part.payment.amount) &&
                    Number(counterpart.updatedAt) > Number(part.payment.updatedAt);
            })) continue;
        const error = new Error('Conflicto de nómina y consolidaciones: se anuló un abono mientras otro dispositivo deshacía su consolidación. Revisa el libro de préstamos antes de sincronizar; no se reemplazaron los datos.');
        error.code = 'failed-precondition';
        error.reason = 'payroll-consolidation-conflict';
        error.employeeId = id(entry.employee.id);
        throw error;
    }
}
