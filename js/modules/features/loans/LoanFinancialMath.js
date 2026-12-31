/** Pure loan contract and balance calculations shared by the ledger and
 * synchronization validation. Implementations moved unchanged from LoansService.
 */
export const INSTALLMENT_MODE = Object.freeze({
    LUMP: 'lump',                 // collect everything on next payroll
    INSTALLMENTS: 'installments'  // spread across N scheduled installments
});

/** Round to 2 decimals to avoid float drift on persisted values. */
export function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * The effective contract for a loan. A refinancing may persist a full
 * replacementTerms snapshot; the latest non-voided snapshot becomes the one
 * source of truth for current KPIs, cards, schedules and payroll deductions.
 * Older loans and interest-only refinancing events retain their stored terms.
 */
export function getActiveLoanTerms(loan = {}) {
    const base = {
        principal: Number(loan.principal || 0),
        interestRate: Number(loan.interestRate || 0),
        interestIncluded: !!loan.interestIncluded,
        startDate: loan.startDate,
        installmentMode: loan.installmentMode || INSTALLMENT_MODE.LUMP,
        installmentFrequencyWeeks: Number(loan.installmentFrequencyWeeks || 2),
        installments: Array.isArray(loan.installments) ? loan.installments : []
    };

    const replacement = (loan.refinancings || [])
        .filter(event => !event?.voided && event.replacementTerms && typeof event.replacementTerms === 'object')
        .sort((left, right) => {
            const leftTime = Number(left.effectiveAt ?? left.createdAt) || Date.parse(left.date || '') || 0;
            const rightTime = Number(right.effectiveAt ?? right.createdAt) || Date.parse(right.date || '') || 0;
            return leftTime - rightTime || String(left.id || '').localeCompare(String(right.id || ''));
        })
        .at(-1)?.replacementTerms;
    if (!replacement) return base;
    return {
        ...base,
        ...replacement,
        principal: Number(replacement.principal ?? base.principal),
        interestRate: Number(replacement.interestRate ?? base.interestRate),
        interestIncluded: replacement.interestIncluded ?? base.interestIncluded,
        installments: Array.isArray(replacement.installments) ? replacement.installments : base.installments
    };
}

/** Total amount the loan should collect (principal + interest + refinancing interest). */
export function getTotalDue(loan) {
    const terms = getActiveLoanTerms(loan);
    const principal = terms.principal;
    const rate = terms.interestRate;
    const interest = terms.interestIncluded ? 0 : (principal * rate / 100);
    // A replacement records its exact agreed total; its rate may use another base.
    const agreed = terms.totalDue == null ? NaN : Number(terms.totalDue);
    return round2((Number.isFinite(agreed) && agreed >= 0 ? agreed : principal + interest) + getRefinanceInterest(loan));
}

/** Total interest added by all NON-VOIDED refinancing events on this loan. */
export function getRefinanceInterest(loan) {
    const events = [...(loan.refinancings || [])]
        .filter(event => !event?.voided)
        .sort((left, right) => refinancingOrder(left, right));
    const latestReplacement = events.filter(event => event.replacementTerms && typeof event.replacementTerms === 'object').at(-1);
    const applicable = latestReplacement
        ? events.filter(event => refinancingOrder(event, latestReplacement) > 0 && !event.replacementTerms)
        : events.filter(event => !event.replacementTerms);
    return round2(applicable.reduce((sum, event) => sum + Number(event.interestAmount || 0), 0));
}

function refinancingOrder(left, right) {
    const timestamp = event => Number(event?.effectiveAt ?? event?.createdAt) || Date.parse(event?.date || '') || 0;
    return timestamp(left) - timestamp(right) || String(left?.id || '').localeCompare(String(right?.id || ''));
}

/** Total of all NON-VOIDED payments made against the loan. */
export function getPaidAmount(loan) {
    return round2((loan.payments || [])
        .filter(p => !p.voided)
        .reduce((sum, p) => sum + Number(p.amount || 0), 0));
}

/** Remaining balance: totalDue - paidAmount (clamped to >= 0). */
export function getBalance(loan) {
    const due = getTotalDue(loan);
    const replacement = (loan.refinancings || [])
        .filter(event => !event?.voided && event.replacementTerms && typeof event.replacementTerms === 'object')
        .sort((left, right) => (Number(left.effectiveAt ?? left.createdAt) || 0) - (Number(right.effectiveAt ?? right.createdAt) || 0) || String(left.id || '').localeCompare(String(right.id || '')))
        .at(-1)?.replacementTerms;
    const paid = Math.max(0, getPaidAmount(loan) - Number(replacement?.paidAmountAtReplacement || 0));
    return Math.max(0, round2(due - paid));
}
