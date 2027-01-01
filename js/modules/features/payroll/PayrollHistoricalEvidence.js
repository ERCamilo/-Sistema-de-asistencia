// Shared historical payroll evidence. Neither caller may certify a batch from
// totals alone when the writer's individual selections remain available.
import { round2 } from '../loans/LoansService.js';

const text = value => value == null ? '' : String(value);
const money = value => round2(Number(value) || 0);
const sequence = value => value == null || value === '' ? null
    : Number.isFinite(Number(value)) ? Number(value) : null;
export function sameHistoricalPayrollCharge(expected, actual) {
    return text(expected?.kind) === text(actual?.kind) &&
        money(expected?.amount) === money(actual?.amount) &&
        sequence(expected?.installmentSeq) === sequence(actual?.installmentSeq) &&
        text(expected?.dueDate) === text(actual?.dueDate);
}

export function collectHistoricalPayrollFingerprint(payments, incomingFingerprint, fail) {
    const fingerprints = new Set();
    for (const value of [...payments.flatMap(payment => [payment.payrollPreviewFingerprint,
        payment.payrollBatchSnapshot?.previewFingerprint]), incomingFingerprint]) {
        if (value == null) continue;
        if (typeof value !== 'string') fail('huella inválida');
        if (value.trim()) fingerprints.add(value.trim());
    }
    if (fingerprints.size > 1) fail('huellas de cabeceras contradictorias');
    return [...fingerprints][0];
}

export function readHistoricalPayrollFingerprint(fingerprint, fail) {
    // Only genuinely opaque legacy tokens may lack a structured breakdown.
    // All historical canonical writers emitted an object with rows, loans and
    // loanDetails. A truncated/malformed JSON manifest is NOT an opaque token:
    // fail closed rather than silently discarding the remaining evidence.
    const serialized = text(fingerprint).trim();
    if (!serialized || !/^[{\[]/.test(serialized)) return null;
    let data;
    try {
        data = JSON.parse(serialized);
    } catch {
        fail('huella estructurada ilegible o incompleta');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)
        || !Array.isArray(data.rows) || !data.rows.length) {
        fail('huella estructurada sin filas válidas');
    }
    for (const row of data.rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)
            || !Array.isArray(row.loanDetails)
            || !['string', 'number'].includes(typeof row.employeeId)
            || (typeof row.employeeId === 'number' && !Number.isSafeInteger(row.employeeId))
            || typeof row.loans !== 'number' || !Number.isFinite(row.loans) || row.loans < 0
            || !Number.isSafeInteger(Math.round(row.loans * 100))
            || Math.abs(row.loans * 100 - Math.round(row.loans * 100)) > 1e-6
            || (row.loans > 0 && !text(row.employeeId).trim())) {
            fail('huella estructurada con desglose financiero incompleto o inválido');
        }
    }
    return data;
}

// Older opaque fingerprints and absent optional reference amounts are allowed.
// A present reference amount, however, must agree with the original movement.
export function verifyHistoricalPayrollReferenceAmount(ref, expected, amount, fail) {
    if (ref.amount == null) return null;
    const actual = amount(ref.amount);
    if (expected.some(value => value !== actual)) fail('importe de abono');
    return actual;
}

// The writer skips zero rows and empty selections. selectedAmount is the
// actual deduction, not the sum of all eligible charges. Preserve the older
// omitted-amount compatibility only when the exact matching charges prove it.
export function collectHistoricalPayrollSelections(rows, totalField, employeeField, detailsField, label, lines,
    { amount, validId, fail, normalizeId = text, omittedSelections = new Map() }) {
    const amounts = new Map();
    for (const row of rows) {
        if (!Array.isArray(row?.[detailsField])) fail('detalle de ' + label + ' malformado');
        const total = row[totalField] == null ? null : amount(row[totalField]);
        if (total === 0) continue;
        let selected = 0;
        const deductions = [];
        for (const detail of row[detailsField]) {
            if (!detail || typeof detail !== 'object' || Array.isArray(detail)) fail('detalle inválido');
            const charges = detail.selectedCharges;
            if (charges != null && !Array.isArray(charges)) fail('selección de cargos inválida');
            if (Array.isArray(charges) && !charges.length) continue;
            const chargeTotal = Array.isArray(charges)
                ? charges.reduce((sum, charge) => sum + amount(charge?.amount), 0) : null;
            let n = detail.selectedAmount == null ? chargeTotal : amount(detail.selectedAmount);
            // Older snapshots wrote zero for an omitted amount. Only
            // recover it from the original, unambiguous matching charges.
            const key = JSON.stringify([normalizeId(row[employeeField]), normalizeId(detail.loanId)]);
            if (detailsField === 'loanDetails') {
                const omitted = detail.selectedAmount == null && chargeTotal > 0 && total > 0;
                omittedSelections.set(key, omitted && !omittedSelections.has(key) ? charges : null);
            } else if (detail.selectedAmount === 0 && chargeTotal > 0) {
                const original = omittedSelections.get(key);
                if (original?.length === charges.length && original.every((c, i) => sameHistoricalPayrollCharge(c, charges[i]))) {
                    n = chargeTotal;
                }
            }
            // selectedAmount is the actual deduction; selectedCharges describe eligible
            // charges and can exceed it in salary-limited or custom modes.
            if (n == null || (chargeTotal != null && n > chargeTotal)) fail('importe de ' + label + ' contradictorio');
            if (!n) continue;
            if (!validId(row[employeeField]) || !validId(detail.loanId)) fail('identidad de ' + label);
            selected += n;
            deductions.push(n);
            if (!Number.isSafeInteger(selected)) fail('importe inválido');
            const next = (amounts.get(key) || 0) + n;
            if (!Number.isSafeInteger(next)) fail('importe inválido');
            amounts.set(key, next);
        }
        if (total != null && total !== selected) fail('importe de ' + label + ' contradictorio');
        if (deductions.length) lines.set(normalizeId(row[employeeField]), deductions);
    }
    return amounts;
}
