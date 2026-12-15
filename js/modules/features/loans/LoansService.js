/**
 * 💵 LoansService — Pure data operations for the employee loans ledger.
 *
 * Replaces the thin `emp.advances[]` model with a richer `emp.loans[]` that
 * tracks:
 *   - principal + interest + concept
 *   - status (active | paid | written-off)
 *   - installments (optional repayment schedule)
 *   - payments[] (audit-trail of every abono)
 *
 * All functions are pure with respect to the `emp` object you pass in —
 * they mutate `emp.loans` in place but do not touch the global state proxy
 * or save to disk. Callers are responsible for invoking saveApplicationData()
 * after a successful operation.
 *
 * MIGRATION: legacy data lives under `emp.advances[]` with shape
 *   { id?, amount, interest, date, note }
 * The function migrateAdvancesToLoans(emp) converts each one to a loan with
 * an empty payments[] array. Idempotent — safe to run on already-migrated
 * data.
 *
 * MONEY MATH: we round to 2 decimals at the boundary (display/save) so
 * floating-point drift cannot accumulate. Internal arithmetic uses JS
 * numbers — for a payroll app of this scale, the precision is sufficient.
 */

import { getActivePayrollSettings } from '../payroll/ActivePayrollSettings.js';
import { getRemainingCapital } from './LoanTimeline.js';
import { readLoanEmployee } from './LoanChronology.js';
import {assertLoanDeletionAllowed,assertLoanContractResolved} from './LoanDeletionPolicy.js';
import { recordNestedTombstone } from '../../services/NestedTombstones.js';
import { ProjectScopedGateError } from '../../config/TandaBGate.js';
import { isProjectsEnabled } from '../../config/FeatureFlags.js';
import {
    effectiveProjectId,
    captureEntityProjectScope,
    peekEntityScope
} from '../projects/EntityProjectScope.js';

/**
 * Validates that an employee belongs to the captured/active project scope.
 * When Projects is OFF, this is an exact no-op preserving legacy behavior.
 * When Projects is ON, throws ProjectScopedGateError before any mutation if the
 * employee is outside the target project scope.
 */
export function assertLoanEmployeeInScope(emp, scope = null, context = 'LoansService') {
    if (!isProjectsEnabled()) return;
    const resolvedScope = scope || captureEntityProjectScope();
    if (!resolvedScope || !resolvedScope.enabled) return;
    if (!emp || typeof emp !== 'object' || !emp.id) {
        throw new ProjectScopedGateError(context);
    }
    const targetProjectId = resolvedScope.projectId;
    if (!targetProjectId) {
        throw new ProjectScopedGateError(context);
    }
    const empProjectId = effectiveProjectId(emp, resolvedScope);
    if (!empProjectId || empProjectId !== targetProjectId) {
        throw new ProjectScopedGateError(context);
    }
}

// ─── Constants ───────────────────────────────────────────────────────────────

export const LOAN_STATUS = Object.freeze({
    ACTIVE: 'active',
    PAID: 'paid',
    WRITTEN_OFF: 'written-off'
});

export const INSTALLMENT_MODE = Object.freeze({
    LUMP: 'lump',                 // collect everything on next payroll
    INSTALLMENTS: 'installments'  // spread across N scheduled installments
});

export const VALIDATION = Object.freeze({
    MAX_INTEREST_PERCENT: 100,    // 100% = full doubling is the cap
    MAX_PRINCIPAL: 1_000_000,     // sanity ceiling; adjust if the org needs more
    MAX_INSTALLMENTS: 52,         // one year of weekly installments
    ALLOWED_FREQUENCY_WEEKS: [1, 2, 3, 4]
});

// ─── Money helpers ───────────────────────────────────────────────────────────

/** Round to 2 decimals to avoid float drift on persisted values. */
export function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

// ─── ID generation ───────────────────────────────────────────────────────────

let _idCounter = 0;
function genId(prefix) {
    _idCounter++;
    // 🫆 P4: el sufijo aleatorio evita colisiones ENTRE dispositivos — el
    // contador reinicia en cada carga de página, así que dos dispositivos
    // creando en el mismo milisegundo generaban el MISMO id y el merge
    // fusionaba préstamos/abonos distintos.
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}-${Date.now().toString(36)}-${_idCounter.toString(36)}-${rand}`;
}

// ─── Loan sequence number (Fase 2, U4) ───────────────────────────────────────

/**
 * El número que el dispositivo cree que corresponde al próximo préstamo del
 * empleado. `seq` es una SEÑAL de detección de creaciones concurrentes, NO
 * una identidad (la PK sigue siendo el UUID): dos dispositivos offline que
 * crean "el 4to préstamo" generan UUIDs distintos pero el MISMO seq=4 — esa
 * coincidencia es la primera señal del detector de duplicados
 * (LoanDuplicateDetector.js).
 *
 * max(seq)+1 y NO count+1: tras un hard-delete (deleteLoan) el conteo
 * retrocede y count+1 reciclaría el seq de un préstamo vivo, generando
 * falsas señales de duplicado. Sin ningún seq finito (datos legacy),
 * fallback a cantidad + 1.
 */
export function nextLoanSeq(loans) {
    const arr = Array.isArray(loans) ? loans : [];
    const seqs = arr.map(l => l?.seq).filter(Number.isFinite);
    if (seqs.length > 0) return Math.max(...seqs) + 1;
    return arr.length + 1;
}

// ─── Validation ──────────────────────────────────────────────────────────────

/**
 * Validate input for a new loan. Returns { valid: boolean, errors: string[] }.
 */
export function validateLoanInput(params) {
    const errors = [];
    const principal = Number(params.principal);
    const interestRate = Number(params.interestRate ?? 0);

    if (!Number.isFinite(principal) || principal <= 0) {
        errors.push('El monto del préstamo debe ser mayor a 0');
    }
    if (principal > VALIDATION.MAX_PRINCIPAL) {
        errors.push(`El monto excede el máximo permitido (${VALIDATION.MAX_PRINCIPAL.toLocaleString()})`);
    }
    if (!Number.isFinite(interestRate) || interestRate < 0) {
        errors.push('El interés no puede ser negativo');
    }
    if (interestRate > VALIDATION.MAX_INTEREST_PERCENT) {
        errors.push(`El interés excede el máximo permitido (${VALIDATION.MAX_INTEREST_PERCENT}%)`);
    }
    if (!params.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(params.startDate)) {
        errors.push('La fecha de inicio es obligatoria y debe estar en formato YYYY-MM-DD');
    } else {
        const start = new Date(params.startDate + 'T00:00:00');
        const year = start.getFullYear();
        if (year < 2000 || year > 2100) {
            errors.push('La fecha de inicio está fuera de un rango razonable (2000-2100)');
        }
    }

    if (params.installmentMode === INSTALLMENT_MODE.INSTALLMENTS) {
        const count = Number(params.installmentCount);
        const freq = Number(params.installmentFrequencyWeeks);
        if (!Number.isInteger(count) || count < 2 || count > VALIDATION.MAX_INSTALLMENTS) {
            errors.push(`La cantidad de cuotas debe estar entre 2 y ${VALIDATION.MAX_INSTALLMENTS}`);
        }
        if (!VALIDATION.ALLOWED_FREQUENCY_WEEKS.includes(freq)) {
            errors.push(`La frecuencia debe ser una de: ${VALIDATION.ALLOWED_FREQUENCY_WEEKS.join(', ')} semanas`);
        }
    }

    return { valid: errors.length === 0, errors };
}

/** Validate a payment (abono) entry. */
export function validatePaymentInput(loan, params) {
    const errors = [];
    const amount = Number(params.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
        errors.push('El monto del abono debe ser mayor a 0');
    } else {
        const balance = getBalance(loan);
        // Allow tiny rounding overpayments (e.g. 100.001 to settle 100.00)
        if (amount > balance + 0.01) {
            errors.push(`El abono (${amount.toFixed(2)}) excede el saldo pendiente (${balance.toFixed(2)})`);
        }
    }
    if (!params.date || !/^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
        errors.push('La fecha del abono es obligatoria');
    }
    return { valid: errors.length === 0, errors };
}

/** Validate a refinancing (refinanciamiento) entry. */
export const REFINANCE_BASES = Object.freeze({
    PENDING: 'pending',   // no genera interés: el pendiente se queda (solo nuevo plan de cuotas)
    CAPITAL: 'capital',   // interés sobre el capital restante (interés primero)
    BALANCE: 'balance',   // interés sobre capital + interés pendiente
    PRINCIPAL: 'principal' // histórico: capital original del préstamo
});

export function validateRefinanceInput(loan, params) {
    const errors = [];
    const rate = Number(params.interestRate);
    if (params.basis === REFINANCE_BASES.PENDING) {
        if (Number.isFinite(rate) && rate !== 0) errors.push('«Dejar pendiente» no genera interés');
        if (!(params.installmentCount != null && Number(params.installmentCount) > 0)) {
            errors.push('«Dejar pendiente» solo aplica al crear un nuevo plan de cuotas');
        }
    } else if (params.noInterest === true && rate === 0) {
        // Refinanciar sin interés: solo pasa el cobro a otra nómina (decisión del usuario).
    } else if (!Number.isFinite(rate) || rate <= 0) {
        errors.push('La tasa de interés del refinanciamiento debe ser mayor a 0');
    } else if (rate > VALIDATION.MAX_INTEREST_PERCENT) {
        errors.push(`El interés excede el máximo permitido (${VALIDATION.MAX_INTEREST_PERCENT}%)`);
    }
    if (params.date && !/^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
        errors.push('La fecha debe estar en formato YYYY-MM-DD');
    }
    if (params.basis && !Object.values(REFINANCE_BASES).includes(params.basis)) {
        errors.push('Base de interés inválida (capital restante, saldo o dejar pendiente)');
    }
    return { valid: errors.length === 0, errors };
}

// ─── Migration ───────────────────────────────────────────────────────────────

/**
 * Convert legacy `emp.advances[]` entries to `emp.loans[]`. Idempotent.
 * Each legacy advance becomes a fully-formed loan with empty payments[].
 */
export function migrateAdvancesToLoans(emp) {
    if (!emp) return 0;
    if (!Array.isArray(emp.loans)) emp.loans = [];

    const legacy = Array.isArray(emp.advances) ? emp.advances : [];
    let migrated = 0;

    for (const adv of legacy) {
        // Skip if this advance was already migrated (by id match)
        if (adv.id && emp.loans.some(l => l._migratedFromAdvanceId === adv.id)) continue;

        emp.loans.push({
            id: genId('LOAN'),
            // Fase 2 U4: los migrados también llevan seq (señal de detección).
            seq: nextLoanSeq(emp.loans),
            _migratedFromAdvanceId: adv.id || null,
            principal: round2(adv.amount || 0),
            interestRate: Number(adv.interest || 0),
            interestType: 'simple',
            interestIncluded: !!adv.interestIncluded,
            startDate: adv.date || new Date().toISOString().slice(0, 10),
            concept: adv.note || 'Adelanto (migrado)',
            status: LOAN_STATUS.ACTIVE,
            installmentMode: INSTALLMENT_MODE.LUMP,
            installmentFrequencyWeeks: 2,
            installments: [],
            payments: [],
            createdAt: Date.now(),
            updatedAt: Date.now(),
            closedAt: null,
            closedBy: null
        });
        migrated++;
    }

    return migrated;
}

// ─── CRUD ────────────────────────────────────────────────────────────────────

/**
 * Create a new loan and append it to emp.loans. Throws on validation error.
 *
 * @param {object} emp
 * @param {object} params
 * @param {number} params.principal           – principal amount in money units
 * @param {number} [params.interestRate=0]   – percentage (e.g. 5 = 5%)
 * @param {string} params.startDate           – 'YYYY-MM-DD'
 * @param {string} [params.concept]
 * @param {'lump'|'installments'} [params.installmentMode='lump']
 * @param {number} [params.installmentFrequencyWeeks=2]
 * @param {number} [params.installmentCount]
 * @returns {object} the created loan
 */
export function createLoan(emp, params, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? params?.projectScope ?? params?.scope ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.createLoan');
    if (!emp) throw new Error('Empleado no proporcionado');
    if (!Array.isArray(emp.loans)) emp.loans = [];

    const { valid, errors } = validateLoanInput(params);
    if (!valid) throw new Error(errors.join('. '));

    const mode = params.installmentMode || INSTALLMENT_MODE.LUMP;
    const installments = mode === INSTALLMENT_MODE.INSTALLMENTS
        ? generateInstallmentSchedule({
            principal: round2(params.principal),
            interestRate: Number(params.interestRate || 0),
            interestIncluded: !!params.interestIncluded,
            startDate: params.startDate,
            count: Number(params.installmentCount),
            frequencyWeeks: Number(params.installmentFrequencyWeeks),
            firstDueDate: params.firstDueDate || null
        })
        : [];

    const loan = {
        id: genId('LOAN'),
        // Fase 2 U4: señal de detección de creaciones concurrentes, no PK.
        seq: nextLoanSeq(emp.loans),
        principal: round2(params.principal),
        interestRate: Number(params.interestRate || 0),
        interestType: params.interestType || 'simple',
        interestIncluded: !!params.interestIncluded,
        startDate: params.startDate,
        concept: (params.concept || '').trim() || 'Préstamo',
        status: LOAN_STATUS.ACTIVE,
        installmentMode: mode,
        installmentFrequencyWeeks: Number(params.installmentFrequencyWeeks || 2),
        installments,
        ...(mode === INSTALLMENT_MODE.INSTALLMENTS && ISO_DAY_RE.test(String(params.firstDueDate || ''))
            ? { firstDueDate: params.firstDueDate }
            : {}),
        payments: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        closedAt: null,
        closedBy: null
    };
    emp.loans.push(loan);
    emp.updatedAt = Date.now();
    return loan;
}

/** Generate an installment schedule. Exported for testing & UI preview. */
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `firstDueDate` (opcional, YYYY-MM-DD): día de pago de la nómina en que se
 * cobra la primera cuota; las siguientes van cada `frequencyWeeks` semanas
 * desde ahí. Sin él, la primera cuota vence `frequencyWeeks` después del inicio.
 */
export function generateInstallmentSchedule({ principal, interestRate, interestIncluded, startDate, count, frequencyWeeks, firstDueDate = null }) {
    const totalDue = principal + (interestIncluded ? 0 : (principal * interestRate / 100));
    // Use floor on the per-installment amount and put the remainder in the
    // last installment so the sum exactly equals totalDue (no rounding drift).
    const perInstallment = round2(Math.floor((totalDue / count) * 100) / 100);
    const installments = [];
    let allocated = 0;
    const scheduled = ISO_DAY_RE.test(String(firstDueDate || ''));
    const start = new Date((scheduled ? firstDueDate : startDate) + 'T00:00:00Z');

    for (let i = 0; i < count; i++) {
        const dueDate = new Date(start);
        dueDate.setUTCDate(dueDate.getUTCDate() + (scheduled ? i : i + 1) * 7 * frequencyWeeks);

        const isLast = i === count - 1;
        const amount = isLast ? round2(totalDue - allocated) : perInstallment;
        allocated = round2(allocated + amount);

        installments.push({
            id: genId('INST'),
            seq: i + 1,
            dueDate: dueDate.toISOString().slice(0, 10),
            scheduledAmount: amount,
            note: ''
        });
    }
    return installments;
}

/** Record a payment (abono) against a loan. Throws on validation error. */
export function recordPayment(emp, loanId, params, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? params?.projectScope ?? params?.scope ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.recordPayment');
    if (!emp) throw new Error('Empleado no proporcionado');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    if (loan.status !== LOAN_STATUS.ACTIVE) {
        throw new Error('Solo se pueden registrar abonos en préstamos activos');
    }

    const { valid, errors } = validatePaymentInput(loan, params);
    if (!valid) throw new Error(errors.join('. '));

    const now = Number.isFinite(Number(params.recordedAt))
        ? Number(params.recordedAt)
        : Date.now();
    const paymentId = params.id || genId('PAY');
    if ((loan.payments || []).some(item => String(item.id) === String(paymentId))) {
        throw new Error(`Ya existe un abono con el identificador ${paymentId}`);
    }
    const payment = {
        id: paymentId,
        date: params.date,
        amount: round2(params.amount),
        note: (params.note || '').trim(),
        recordedBy: params.recordedBy || null,
        recordedAt: now,
        // 🕒 P2: updatedAt por-payment. Sin esto, en una colisión de merge
        // (mismo id en server y local) ganaba siempre "local" y una copia
        // vieja podía pisar una anulación hecha en otro dispositivo.
        updatedAt: now,
        voided: false,
        voidedAt: null
    };
    if (params.voiceRequestId) payment.voiceRequestId = String(params.voiceRequestId);
    if (params.voiceActorUid) payment.voiceActorUid = String(params.voiceActorUid);
    if (params.source) payment.source = String(params.source);
    // Cuenta de préstamos: de dónde vino el abono y cómo se repartió al registrarlo.
    if (params.origin) payment.origin = String(params.origin);
    if (params.accountTxId) payment.accountTxId = String(params.accountTxId);
    if (params.channel) payment.channel = String(params.channel); // nómina, efectivo o transferencia
    if (params.allocation && typeof params.allocation === 'object') {
        payment.allocation = {
            interest: round2(params.allocation.interest || 0),
            capital: round2(params.allocation.capital || 0)
        };
    }
    if (Array.isArray(params.reallocatedFrom)) payment.reallocatedFrom = params.reallocatedFrom.map(String);
    if (params.payrollBatchId) payment.payrollBatchId = String(params.payrollBatchId);
    if (params.payrollClosureId) payment.payrollClosureId = String(params.payrollClosureId);
    if (params.payrollPreviewFingerprint) {
        payment.payrollPreviewFingerprint = String(params.payrollPreviewFingerprint);
    }
    if (params.payrollIdempotencyKey) {
        payment.payrollIdempotencyKey = String(params.payrollIdempotencyKey);
    }
    if (Array.isArray(params.payrollChargeKeys)) {
        payment.payrollChargeKeys = [...new Set(params.payrollChargeKeys.map(String))];
    }
    if (params.payrollPeriodStart) payment.payrollPeriodStart = String(params.payrollPeriodStart);
    if (params.payrollPeriodEnd) payment.payrollPeriodEnd = String(params.payrollPeriodEnd);
    for (const field of [
        'payrollBatchCreatedAt',
        'payrollBatchUndoUntil',
        'payrollBatchTotal',
        'payrollBatchEmployeeCount',
        'payrollExpectedPaymentCount'
    ]) {
        if (Number.isFinite(Number(params[field]))) payment[field] = Number(params[field]);
    }
    if (params.payrollBatchSnapshot && typeof params.payrollBatchSnapshot === 'object') {
        payment.payrollBatchSnapshot = params.payrollBatchSnapshot;
    }
    loan.payments.push(payment);
    loan.updatedAt = Date.now();
    emp.updatedAt = Date.now();

    // Auto-close if fully paid (within 1 cent of zero)
    const remaining = getBalance(loan);
    if (remaining <= 0.01) {
        loan.status = LOAN_STATUS.PAID;
        loan.closedAt = Date.now();
        loan.closedBy = params.recordedBy || null;
    }

    return payment;
}

/** Restore a soft-voided payment without creating a duplicate merge identity. */
export function restorePayment(emp, loanId, paymentId, restoredBy = null, restoredAt = Date.now(), options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? (typeof restoredBy === 'object' && restoredBy?.projectScope ? restoredBy.projectScope : null) ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.restorePayment');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    if(loan.deletionConflict)throw Object.assign(Error('Resuelve primero el conflicto de eliminación del préstamo.'),{code:'failed-precondition'});
    const payment = (loan.payments || []).find(p => String(p.id) === String(paymentId));
    if (!payment) throw new Error(`Abono no encontrado: ${paymentId}`);
    if (!payment.voided) return payment;
    if (loan.status === LOAN_STATUS.WRITTEN_OFF) {
        throw new Error('No se puede restaurar un abono de un préstamo anulado');
    }

    const { valid, errors } = validatePaymentInput(loan, payment);
    if (!valid) throw new Error(errors.join('. '));

    const now = Number.isFinite(Number(restoredAt)) ? Number(restoredAt) : Date.now();
    payment.voided = false;
    payment.voidedAt = null;
    payment.voidedBy = null;
    payment.restoredAt = now;
    payment.restoredBy = restoredBy;
    payment.updatedAt = now;
    loan.updatedAt = now;
    emp.updatedAt = now;

    if (getBalance(loan) <= 0.01) {
        loan.status = LOAN_STATUS.PAID;
        loan.closedAt = now;
        loan.closedBy = restoredBy;
    } else if (loan.status === LOAN_STATUS.PAID) {
        loan.status = LOAN_STATUS.ACTIVE;
        loan.closedAt = null;
        loan.closedBy = null;
    }
    return payment;
}

/**
 * ♻️ Refinance a loan: the employee couldn't pay (fully or partially), so we
 * add interest to the loan. The interest base is chosen per refinancing:
 *   - basis 'principal' → interest on the ORIGINAL capital (loan.principal)
 *   - basis 'balance'   → interest on the REMAINING balance at this moment
 *
 * v1: only adds interest (and history). It does NOT touch due dates or
 * regenerate installments. The loan stays ACTIVE; its totalDue/balance grow.
 *
 * @returns {object} the refinancing event appended to loan.refinancings[]
 */
export function refinanceLoan(emp, loanId, params = {}, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? params?.projectScope ?? params?.scope ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.refinanceLoan');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    if (loan.status !== LOAN_STATUS.ACTIVE) {
        throw new Error('Solo se pueden refinanciar préstamos activos');
    }
    const balance = getBalance(loan);
    if (balance <= 0.01) {
        throw new Error('No se puede refinanciar un préstamo sin saldo pendiente');
    }

    const { valid, errors } = validateRefinanceInput(loan, params);
    if (!valid) throw new Error(errors.join('. '));

    const createsReplacement = params.replacement !== false && params.installmentCount != null && Number(params.installmentCount) > 0;
    const basis = Object.values(REFINANCE_BASES).includes(params.basis) ? params.basis : REFINANCE_BASES.BALANCE;
    const readLoan = readLoanEmployee(emp).loans.find(item => item.id === loanId);
    const baseAmount = refinanceBaseAmount(readLoan, basis, balance);
    const rate = basis === REFINANCE_BASES.PENDING ? 0 : Number(params.interestRate);
    const interestAmount = round2(baseAmount * rate / 100);

    const now = Date.now();
    const event = {
        id: genId('REFIN'),
        date: params.date || new Date().toISOString().slice(0, 10),
        basis,
        baseAmount,
        interestRate: rate,
        interestAmount,
        unpaidAmount: (params.unpaidAmount != null && Number.isFinite(Number(params.unpaidAmount)))
            ? round2(Number(params.unpaidAmount)) : null,
        note: (params.note || '').trim(),
        createdBy: params.createdBy || null,
        createdAt: now,
        // 🕒 updatedAt por-evento (espejo de payments): sin esto, una
        // anulación hecha en un dispositivo perdía el merge contra una copia
        // vieja no-anulada con el mismo id en otro dispositivo.
        updatedAt: now,
        voided: false,
        voidedAt: null
    };
    // Cuenta de préstamos: origen, motivo, nómina que no alcanzó y nueva nómina de cobro.
    for (const field of ['origin', 'accountTxId', 'reason', 'payrollPeriodStart', 'payrollPeriodEnd', 'nextDueDate']) {
        if (params[field]) event[field] = String(params[field]);
    }

    if (createsReplacement) {
        const count = Number(params.installmentCount);
        const frequencyWeeks = Number(params.installmentFrequencyWeeks || 2);
        if (!Number.isInteger(count) || count < 1 || count > VALIDATION.MAX_INSTALLMENTS) throw new Error(`La cantidad de cuotas debe estar entre 1 y ${VALIDATION.MAX_INSTALLMENTS}`);
        if (!VALIDATION.ALLOWED_FREQUENCY_WEEKS.includes(frequencyWeeks)) throw new Error(`La frecuencia debe ser una de: ${VALIDATION.ALLOWED_FREQUENCY_WEEKS.join(', ')} semanas`);
        const effectiveAt = Number.isFinite(Number(params.effectiveAt)) ? Number(params.effectiveAt) : now;
        const principal = balance;
        const startDate = params.date || new Date(effectiveAt).toISOString().slice(0, 10);
        const replacementInterest = interestAmount;
        const totalDue = round2(principal + replacementInterest);
        event.kind = 'replacement';
        event.effectiveAt = effectiveAt;
        event.replacementTerms = {
            version: 2, principal, interestRate: rate, interestIncluded: false, startDate,
            installmentMode: INSTALLMENT_MODE.INSTALLMENTS, installmentFrequencyWeeks: frequencyWeeks, installmentCount: count,
            installments: generateInstallmentSchedule({ principal: totalDue, interestRate: 0, interestIncluded: true, startDate, count, frequencyWeeks }),
            interestAmount: replacementInterest, totalDue,
            paidAmountAtReplacement: getPaidAmount(loan), effectiveAt
        };
    }

    if (!Array.isArray(loan.refinancings)) loan.refinancings = [];
    loan.refinancings.push(event);
    loan.updatedAt = Date.now();
    emp.updatedAt = Date.now();
    return event;
}

/**
 * Monto sobre el que se calcula el interés de un refinanciamiento.
 * - capital: capital que queda después de aplicar cada abono primero al interés
 * - balance: capital + interés pendiente (el saldo)
 * - principal: capital original (refinanciamientos anteriores)
 * - pending: no genera interés
 */
export function refinanceBaseAmount(loan, basis, balance = getBalance(loan)) {
    if (basis === REFINANCE_BASES.PENDING) return 0;
    if (basis === REFINANCE_BASES.CAPITAL) return round2(Math.min(balance, getRemainingCapital(loan)));
    if (basis === REFINANCE_BASES.PRINCIPAL) return round2(Number(loan.principal || 0));
    return balance;
}

/**
 * Anula un refinanciamiento registrado por error. Soft-void: conserva el
 * evento (auditoría) pero lo saca del cálculo de interés/saldo. Reversible a
 * nivel datos. Refresca updatedAt para que la anulación gane el merge.
 */
export function voidRefinancing(emp, loanId, refinId, voidedBy = null, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? (typeof voidedBy === 'object' && voidedBy?.projectScope ? voidedBy.projectScope : null) ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.voidRefinancing');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    if(loan.deletionConflict)throw Object.assign(Error('Resuelve primero el conflicto de eliminación del préstamo.'),{code:'failed-precondition'});
    const event = (loan.refinancings || []).find(r => r.id === refinId);
    if (!event) throw new Error(`Refinanciamiento no encontrado: ${refinId}`);
    if (event.voided) return event; // idempotent

    event.voided = true;
    event.voidedAt = Date.now();
    event.voidedBy = voidedBy;
    event.updatedAt = Date.now();
    loan.updatedAt = Date.now();
    emp.updatedAt = Date.now();

    // Si al quitar este interés el préstamo queda sin saldo, se salda solo
    // (espejo del auto-close de recordPayment).
    if (loan.status === LOAN_STATUS.ACTIVE && getBalance(loan) <= 0.01) {
        loan.status = LOAN_STATUS.PAID;
        loan.closedAt = Date.now();
        loan.closedBy = voidedBy;
    }
    return event;
}

/** Mark a previously recorded payment as voided. Preserves audit trail. */
export function voidPayment(emp, loanId, paymentId, voidedBy = null, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? (typeof voidedBy === 'object' && voidedBy?.projectScope ? voidedBy.projectScope : null) ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.voidPayment');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    if(loan.deletionConflict)throw Object.assign(Error('Resuelve primero el conflicto de eliminación del préstamo.'),{code:'failed-precondition'});
    const payment = loan.payments.find(p => p.id === paymentId);
    if (!payment) throw new Error(`Abono no encontrado: ${paymentId}`);
    if (payment.voided) return payment; // idempotent

    payment.voided = true;
    payment.voidedAt = Date.now();
    payment.voidedBy = voidedBy;
    // 🕒 P2: la anulación debe ganar el merge contra copias viejas del
    // mismo payment en otros dispositivos.
    payment.updatedAt = Date.now();
    loan.updatedAt = Date.now();
    emp.updatedAt = Date.now();

    // If voiding moves the loan back to having a balance, re-open it
    if (loan.status === LOAN_STATUS.PAID && getBalance(loan) > 0.01) {
        loan.status = LOAN_STATUS.ACTIVE;
        loan.closedAt = null;
        loan.closedBy = null;
    }
    return payment;
}

/** Soft-delete: mark the loan as written-off. Preserves all data. */
export function writeOffLoan(emp, loanId, writtenOffBy = null, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? (typeof writtenOffBy === 'object' && writtenOffBy?.projectScope ? writtenOffBy.projectScope : null) ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.writeOffLoan');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    loan.status = LOAN_STATUS.WRITTEN_OFF;
    loan.closedAt = Date.now();
    loan.closedBy = writtenOffBy;
    loan.updatedAt = Date.now();
    emp.updatedAt = Date.now();
    return loan;
}

/** Reverse a write-off (un-archive). */
export function reopenLoan(emp, loanId, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.reopenLoan');
    const loan = (emp.loans || []).find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    assertLoanContractResolved(loan);
    if(loan.deletionConflict)throw Object.assign(Error("Resuelve primero el conflicto de eliminación del préstamo."),{code:"failed-precondition"});
    if (loan.status !== LOAN_STATUS.WRITTEN_OFF) return loan;

    loan.status = getBalance(loan) <= 0.01 ? LOAN_STATUS.PAID : LOAN_STATUS.ACTIVE;
    loan.closedAt = loan.status === LOAN_STATUS.PAID ? Date.now() : null;
    loan.updatedAt = Date.now();
    emp.updatedAt = Date.now();
    return loan;
}

/**
 * Hard-delete: elimina un préstamo ANULADO de emp.loans[] de forma permanente y
 * registra un tombstone para que el borrado sobreviva al sync multi-dispositivo.
 * Sin el tombstone, el merge por unión (EmployeeMerge.unionById) lo resucitaría
 * desde la copia remota.
 *
 * Solo se permite sobre préstamos written-off: un préstamo activo o saldado
 * conserva valor contable (saldo, historial de abonos) y no debe poder borrarse
 * desde la UI. El llamador es responsable de saveApplicationData().
 *
 * @returns {object} el préstamo eliminado
 * @throws si el préstamo no existe o no está anulado
 */
export function deleteLoan(emp, loanId, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.deleteLoan');
    const loans = emp.loans || [];
    const loan = loans.find(l => l.id === loanId);
    if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
    if (loan.status !== LOAN_STATUS.WRITTEN_OFF) {
        throw new Error('Solo se pueden eliminar préstamos anulados');
    }
    assertLoanDeletionAllowed(loan,emp);
    emp.loans = loans.filter(l => l.id !== loanId);
    recordNestedTombstone(emp, 'loans', loanId); // también sube emp.updatedAt
    return loan;
}

// ─── Derived calculations ────────────────────────────────────────────────────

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

/** Number of times this loan has been refinanced (excludes voided events). */
export function getRefinanceCount(loan) {
    return (loan.refinancings || []).filter(r => !r.voided && !r.adjustment).length;
}

/** Accrued total interest: original loan interest + all refinancing interest. */
export function getTotalInterestAccrued(loan) {
    return round2(getInterestAmount(loan) + getRefinanceInterest(loan));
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

/**
 * Returns every remaining payroll charge in payment order.
 *
 * Installment loans expose the unpaid portion of the current installment plus
 * all later installments. This lets payroll select the next installment by
 * default while still allowing an employee to advance several consecutive
 * installments. `isDue` is evaluated against the payroll period end supplied
 * by the caller. The payroll UI may still select the first future option when
 * the user explicitly applies upcoming charges.
 */
export function getPayrollDeductionOptions(loan, asOfDate = null) {
    if (loan.contractConflict) return [];
    if (loan.status !== LOAN_STATUS.ACTIVE) return [];
    const balance = getBalance(loan);
    if (balance <= 0) return [];

    const today = asOfDate || new Date().toISOString().slice(0, 10);

    const terms = getActiveLoanTerms(loan);
    if (terms.installmentMode !== INSTALLMENT_MODE.INSTALLMENTS) {
        return [{
            kind: 'lump',
            amount: balance,
            dueDate: terms.startDate,
            isInstallment: false,
            installmentSeq: null,
            isDue: true
        }];
    }

    const replacement = (loan.refinancings || [])
        .filter(event => !event?.voided && event.replacementTerms && typeof event.replacementTerms === 'object')
        .sort((left, right) => (Number(left.effectiveAt ?? left.createdAt) || 0) - (Number(right.effectiveAt ?? right.createdAt) || 0) || String(left.id || '').localeCompare(String(right.id || '')))
        .at(-1)?.replacementTerms;
    let paidToAllocate = Math.max(0, getPaidAmount(loan) - Number(replacement?.paidAmountAtReplacement || 0));
    let selectableBalance = balance;
    const options = [];

    for (const inst of terms.installments) {
        const scheduledAmount = round2(inst.scheduledAmount);
        const appliedToInstallment = Math.min(paidToAllocate, scheduledAmount);
        paidToAllocate = round2(Math.max(0, paidToAllocate - appliedToInstallment));
        const remainingOfInstallment = round2(scheduledAmount - appliedToInstallment);

        if (remainingOfInstallment <= 0 || selectableBalance <= 0) {
            continue;
        }

        const amount = round2(Math.min(remainingOfInstallment, selectableBalance));
        options.push({
            kind: 'installment',
            amount,
            dueDate: inst.dueDate,
            isInstallment: true,
            installmentSeq: inst.seq,
            isDue: inst.dueDate <= today
        });
        selectableBalance = round2(selectableBalance - amount);
    }

    if (selectableBalance > 0) {
        const lastScheduledDate = terms.installments[terms.installments.length - 1]?.dueDate;
        const dueDate = lastScheduledDate || terms.startDate;
        options.push({
            kind: 'balance-adjustment',
            amount: selectableBalance,
            dueDate,
            isInstallment: false,
            installmentSeq: null,
            isDue: !dueDate || dueDate <= today
        });
    }

    return options;
}

/**
 * Returns the oldest due and unpaid payroll charge as of `asOfDate`.
 * Lump-mode loans preserve their historical behavior and return the complete
 * balance as one virtual charge.
 */
export function getNextPayrollDeduction(loan, asOfDate = null) {
    const options = getPayrollDeductionOptions(loan, asOfDate);
    if (!Array.isArray(options)) return null;
    return options.find(option => option.isDue) || null;
}

// ─── Aggregations across the whole employee set ──────────────────────────────

/** All active loans across all employees (flat list). */
export function getAllActiveLoans(state) {
    const out = [];
    for (const emp of (state.employees || [])) {
        for (const loan of (emp.loans || [])) {
            if (loan.status === LOAN_STATUS.ACTIVE) out.push({ emp, loan });
        }
    }
    return out;
}

/**
 * Resolves the most recent activity/modification date for a loan.
 * Checks updatedAt, payments, refinancings, createdAt and startDate.
 * @param {Object} loan
 * @returns {string|null} ISO date string 'YYYY-MM-DD'
 */
export function getLoanLatestActivityDate(loan) {
    if (!loan) return null;
    let latestTs = 0;
    if (loan.updatedAt) latestTs = Math.max(latestTs, Number(loan.updatedAt) || 0);
    if (loan.createdAt) {
        const cTs = typeof loan.createdAt === 'number' ? loan.createdAt : Date.parse(loan.createdAt);
        if (!isNaN(cTs)) latestTs = Math.max(latestTs, cTs);
    }
    if (loan.startDate) {
        const sTs = Date.parse(loan.startDate + 'T00:00:00');
        if (!isNaN(sTs)) latestTs = Math.max(latestTs, sTs);
    }
    for (const p of (loan.payments || [])) {
        if (!p.voided) {
            if (p.updatedAt) latestTs = Math.max(latestTs, Number(p.updatedAt) || 0);
            if (p.createdAt) {
                const cTs = typeof p.createdAt === 'number' ? p.createdAt : Date.parse(p.createdAt);
                if (!isNaN(cTs)) latestTs = Math.max(latestTs, cTs);
            }
            if (p.date) {
                const pTs = Date.parse(p.date + 'T00:00:00');
                if (!isNaN(pTs)) latestTs = Math.max(latestTs, pTs);
            }
        }
    }
    for (const r of (loan.refinancings || [])) {
        if (!r.voided) {
            if (r.updatedAt) latestTs = Math.max(latestTs, Number(r.updatedAt) || 0);
            if (r.createdAt) {
                const cTs = typeof r.createdAt === 'number' ? r.createdAt : Date.parse(r.createdAt);
                if (!isNaN(cTs)) latestTs = Math.max(latestTs, cTs);
            }
            if (r.date) {
                const rTs = Date.parse(r.date + 'T00:00:00');
                if (!isNaN(rTs)) latestTs = Math.max(latestTs, rTs);
            }
        }
    }
    if (latestTs > 0) {
        const d = new Date(latestTs);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    return loan.startDate || null;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = value => {
    const text = String(value ?? '').slice(0, 10);
    return ISO_DAY.test(text) ? text : null;
};
const latestDay = days => days.filter(Boolean).sort().pop() || null;

/**
 * Fecha asignada al préstamo más reciente: su fecha de inicio o la de su
 * último refinanciamiento vigente (YYYY-MM-DD). Solo fechas de negocio, no de
 * edición.
 */
export function getLoanAssignedDate(loan) {
    if (!loan) return null;
    const refinancings = (loan.refinancings || []).filter(item => item && !item.voided).map(item => dayOf(item.date));
    return latestDay([dayOf(loan.startDate), ...refinancings]);
}

/** Fecha del último abono vigente (YYYY-MM-DD), o null si no hay abonos. */
export function getLoanLastPaymentDate(loan) {
    if (!loan) return null;
    return latestDay((loan.payments || []).filter(payment => payment && !payment.voided)
        .map(payment => dayOf(payment.date) || (Number.isFinite(Number(payment.recordedAt)) && Number(payment.recordedAt) > 0
            ? dayOf(new Date(Number(payment.recordedAt)).toISOString()) : null)));
}

/** Las tres fechas de un conjunto de préstamos (la más reciente de cada una). */
export function summarizeLoanDates(loans = []) {
    return {
        lastLoanDate: latestDay(loans.map(getLoanLatestActivityDate)),
        lastAssignedDate: latestDay(loans.map(getLoanAssignedDate)),
        lastPaymentDate: latestDay(loans.map(getLoanLastPaymentDate))
    };
}

/**
 * Formats a date in short format (e.g. "11 sep 2026").
 * @param {string|number|Date} dateInput
 * @returns {string|null}
 */
export function formatLoanShortDate(dateInput) {
    if (!dateInput) return null;
    let d;
    if (typeof dateInput === 'number') {
        d = new Date(dateInput);
    } else if (typeof dateInput === 'string') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
            const [y, m, day] = dateInput.split('-').map(Number);
            d = new Date(y, m - 1, day);
        } else {
            d = new Date(dateInput);
        }
    } else if (dateInput instanceof Date) {
        d = dateInput;
    }
    if (!d || isNaN(d.getTime())) return null;
    const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Employees with at least one ACTIVE loan, with summary numbers.
 * Sorted by total outstanding balance descending.
 */
export function getEmployeesWithDebt(state) {
    const result = [];
    for (const emp of (state.employees || [])) {
        const loans = (emp.loans || []).filter(l => l.status === LOAN_STATUS.ACTIVE);
        if (loans.length === 0) continue;

        const totalBalance = round2(loans.reduce((s, l) => s + getBalance(l), 0));
        const totalDue = round2(loans.reduce((s, l) => s + getTotalDue(l), 0));
        const totalPaid = round2(loans.reduce((s, l) => s + getPaidAmount(l), 0));

        const { lastLoanDate, lastAssignedDate, lastPaymentDate } = summarizeLoanDates(emp.loans || []);

        result.push({
            employeeId: emp.id,
            name: emp.name,
            number: emp.number,
            active: emp.active !== false,
            loanCount: loans.length,
            totalBalance,
            totalDue,
            totalPaid,
            lastLoanDate,
            lastAssignedDate,
            lastPaymentDate
        });
    }
    result.sort((a, b) => b.totalBalance - a.totalBalance);
    return result;
}

/** Total amount currently outstanding across the org. */
export function getTotalExposure(state) {
    return round2(
        (state.employees || [])
            .flatMap(e => e.loans || [])
            .filter(l => l.status === LOAN_STATUS.ACTIVE)
            .reduce((s, l) => s + getBalance(l), 0)
    );
}

/**
 * Total amount paid (abonado) across all *active* loans org-wide. Excludes
 * loans that are already saldados/anulados — that's a separate KPI ("totales
 * recuperados") if we ever surface it.
 */
export function getTotalPaidActive(state) {
    return round2(
        (state.employees || [])
            .flatMap(e => e.loans || [])
            .filter(l => l.status === LOAN_STATUS.ACTIVE)
            .reduce((s, l) => s + getPaidAmount(l), 0)
    );
}

/** Employees who had loans in the past, but none are active currently. */
export function getEmployeesWithOnlyInactiveLoans(state) {
    const result = [];
    for (const emp of (state.employees || [])) {
        const allLoans = emp.loans || [];
        if (allLoans.length === 0) continue;
        
        const hasActive = allLoans.some(l => l.status === LOAN_STATUS.ACTIVE);
        if (hasActive) continue;
        
        const totalDue = round2(allLoans.reduce((s, l) => s + getTotalDue(l), 0));
        const totalPaid = round2(allLoans.reduce((s, l) => s + getPaidAmount(l), 0));
        // Closed accounts have no active debt; a residual needs closure review.
        const totalBalance = 0;

        const { lastLoanDate, lastAssignedDate, lastPaymentDate } = summarizeLoanDates(allLoans);
        
        result.push({
            employeeId: emp.id,
            name: emp.name,
            number: emp.number,
            loanCount: allLoans.length,
            totalDue,
            totalPaid,
            totalBalance,
            lastLoanDate,
            lastAssignedDate,
            lastPaymentDate
        });
    }
    result.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    return result;
}

/**
 * Returns a flattened array of individual loans across all employees.
 * When an employee has multiple loans, each loan appears as its own item.
 * @param {Object} state
 * @param {'active'|'all'|'inactive-emp'|'settled'} [filterView='active']
 * @returns {Array<Object>}
 */
export function getIndividualLoanRecords(state, filterView = 'active') {
    const records = [];
    const employees = state.employees || [];

    for (const emp of employees) {
        const allLoans = emp.loans || [];
        if (allLoans.length === 0) continue;

        for (let idx = 0; idx < allLoans.length; idx++) {
            const loan = allLoans[idx];
            if (filterView === 'active' && loan.status !== LOAN_STATUS.ACTIVE) continue;
            if (filterView === 'inactive-emp' && (emp.active !== false || loan.status !== LOAN_STATUS.ACTIVE)) continue;
            if (filterView === 'settled' && loan.status !== LOAN_STATUS.PAID && getBalance(loan) > 0.01) continue;
            if (filterView === 'all' && loan.status === LOAN_STATUS.WRITTEN_OFF) continue;

            const balance = loan.status === LOAN_STATUS.ACTIVE ? getBalance(loan) : 0;
            const totalDue = getTotalDue(loan);
            const totalPaid = getPaidAmount(loan);
            const lastLoanDate = getLoanLatestActivityDate(loan);
            const lastAssignedDate = getLoanAssignedDate(loan);
            const lastPaymentDate = getLoanLastPaymentDate(loan);

            records.push({
                isIndividualLoan: true,
                loanId: loan.id,
                loanIndex: idx + 1,
                employeeId: emp.id,
                name: emp.name,
                number: emp.number,
                active: emp.active !== false,
                concept: loan.concept || `Préstamo #${idx + 1}`,
                installmentMode: loan.installmentMode || 'lump',
                installmentCount: (loan.installments || []).length,
                status: loan.status,
                totalBalance: balance,
                totalDue,
                totalPaid,
                lastLoanDate,
                lastAssignedDate,
                lastPaymentDate,
                loan
            });
        }
    }
    return records;
}

/**
 * Sorts employee loan summary records according to the chosen criteria and order.
 * @param {Array<Object>} employees
 * @param {'balance'|'number'|'date'} [sortBy='balance']
 * @param {'asc'|'desc'} [sortOrder='desc']
 * @returns {Array<Object>}
 */
export const LOAN_DATE_SORT_FIELDS = Object.freeze({
    date: 'lastLoanDate',
    assigned: 'lastAssignedDate',
    payment: 'lastPaymentDate'
});

export function sortEmployeeLoans(employees, sortBy = 'balance', sortOrder = 'desc') {
    const list = Array.isArray(employees) ? [...employees] : [];
    return list.sort((a, b) => {
        let cmp = 0;
        if (sortBy === 'number') {
            const numA = parseInt(a.number, 10);
            const numB = parseInt(b.number, 10);
            if (!isNaN(numA) && !isNaN(numB)) {
                cmp = numA - numB;
            } else {
                cmp = String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true });
            }
        } else if (LOAN_DATE_SORT_FIELDS[sortBy]) {
            // 'date' = última actualización; 'assigned' = fecha del último
            // préstamo o refinanciamiento; 'payment' = último abono. Sin fecha
            // siempre al final, en cualquier orden.
            const field = LOAN_DATE_SORT_FIELDS[sortBy];
            const dateA = a[field] || '';
            const dateB = b[field] || '';
            if (!dateA && !dateB) cmp = 0;
            else if (!dateA) return 1;
            else if (!dateB) return -1;
            else cmp = dateA.localeCompare(dateB);
        } else {
            // 'balance' (monto de saldo pendiente)
            cmp = (a.totalBalance || 0) - (b.totalBalance || 0);
            if (cmp === 0) {
                cmp = (a.totalDue || 0) - (b.totalDue || 0);
            }
        }
        return sortOrder === 'desc' ? -cmp : cmp;
    });
}

/**
 * Filters employee loan summary records by view, search, amount range, and date.
 * @param {Array<Object>} employees
 * @param {Object} [filters={}]
 * @param {string} [filters.search='']
 * @param {'all'|'under5k'|'5k-15k'|'over15k'} [filters.amountFilter='all']
 * @param {'all'|'30d'|'90d'|'year'} [filters.dateFilter='all']
 * @returns {Array<Object>}
 */
export function filterEmployeeLoans(employees, { search = '', amountFilter = 'all', dateFilter = 'all' } = {}) {
    let result = Array.isArray(employees) ? [...employees] : [];
    
    // 1. Búsqueda por texto (nombre o número)
    const q = String(search || '').toLowerCase().trim();
    if (q) {
        result = result.filter(e =>
            (e.name || '').toLowerCase().includes(q) ||
            (e.number || '').toLowerCase().includes(q) ||
            (e.concept && String(e.concept).toLowerCase().includes(q))
        );
    }

    // 2. Filtro por monto
    if (amountFilter && amountFilter !== 'all') {
        result = result.filter(e => {
            const amount = typeof e.totalBalance === 'number' && e.totalBalance > 0 ? e.totalBalance : (e.totalDue || 0);
            if (amountFilter === 'under5k') return amount < 5000;
            if (amountFilter === '5k-15k') return amount >= 5000 && amount <= 15000;
            if (amountFilter === 'over15k') return amount > 15000;
            return true;
        });
    }

    // 3. Filtro por fecha de último préstamo
    if (dateFilter && dateFilter !== 'all') {
        const now = new Date();
        result = result.filter(e => {
            if (!e.lastLoanDate) return false;
            const d = new Date(e.lastLoanDate + 'T00:00:00');
            if (isNaN(d.getTime())) return false;
            const diffDays = (now - d) / (1000 * 60 * 60 * 24);
            if (dateFilter === '30d') return diffDays <= 30 && diffDays >= 0;
            if (dateFilter === '90d') return diffDays <= 90 && diffDays >= 0;
            if (dateFilter === 'year') return d.getFullYear() === now.getFullYear();
            return true;
        });
    }

    return result;
}

/** Get the interest amount of a single loan. */
export function getInterestAmount(loan) {
    const terms = getActiveLoanTerms(loan);
    if (terms.interestIncluded) return 0;
    const agreed = terms.interestAmount == null ? NaN : Number(terms.interestAmount);
    return round2(Number.isFinite(agreed) && agreed >= 0 ? agreed : terms.principal * terms.interestRate / 100);
}

/** Sum of interest for all currently active loans. */
export function getTotalActiveInterest(state) {
    return round2(
        (state.employees || [])
            .flatMap(e => e.loans || [])
            .filter(l => l.status === LOAN_STATUS.ACTIVE)
            .reduce((s, l) => s + getInterestAmount(l), 0)
    );
}

/** Sum of interest for all historical loans (active, paid, written-off). */
export function getTotalHistoricalInterest(state) {
    return round2(
        (state.employees || [])
            .flatMap(e => e.loans || [])
            .reduce((s, l) => s + getInterestAmount(l), 0)
    );
}

/** Sum of totalDue for all historical loans. */
export function getTotalHistoricalDue(state) {
    return round2(
        (state.employees || [])
            .flatMap(e => e.loans || [])
            .reduce((s, l) => s + getTotalDue(l), 0)
    );
}

/** Sum of paidAmount for all historical loans. */
export function getTotalHistoricalPaid(state) {
    return round2(
        (state.employees || [])
            .flatMap(e => e.loans || [])
            .reduce((s, l) => s + getPaidAmount(l), 0)
    );
}

/** Number of closed loans (paid or written-off). */
export function getClosedLoansCount(state) {
    return (state.employees || [])
        .flatMap(e => e.loans || [])
        .filter(l => l.status === LOAN_STATUS.PAID || l.status === LOAN_STATUS.WRITTEN_OFF)
        .length;
}

// ─── Payroll repayment capacity (Fase 3: Alerta de Capacidad en Nómina) ─────

/**
 * 📅 Resolves the pay period duration in fractional weeks from the system calendar settings.
 * If not set or invalid, defaults to standard biweekly (15 days / 2.14 weeks).
 *
 * @param {object} [stateObj] - State proxy or snapshot
 * @returns {number} Period duration in weeks (rounded to 2 decimals)
 */
export function getCalendarPeriodWeeks(stateObj = null) {
    const resolvedState = stateObj || (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {};
    const periodLength = Number(getActivePayrollSettings(resolvedState).payPeriod?.periodLength);
    if (Number.isInteger(periodLength) && periodLength > 0) {
        return round2(periodLength / 7);
    }
    return 2;
}

/**
 * 💰 Calculates the estimated regular earnings of an employee for a given period (in weeks).
 *
 * Resolves salary with the same precedence as PayrollService & ProfilePickers:
 *  1. emp.positionSalaries[posId] override
 *  2. pos.hourlyRate
 *  3. pos.salaryConfig.amount / 30 / regularHours (legacy position fallback)
 *  4. emp.salaryConfig (standard or custom period)
 *  5. emp.customSalary (legacy monthly amount)
 *
 * @param {object} emp - The employee object
 * @param {number|null} [frequencyWeeks=null] - Duration of regular period in weeks. If omitted/null, takes calendar period length.
 * @param {object} [stateObj] - State proxy or snapshot (defaults to window.state if in browser)
 * @returns {number} Estimated gross regular salary for that period (rounded to 2 decimals)
 */
export function getEmployeePeriodSalary(emp, frequencyWeeks = null, stateObj = null) {
    if (!emp) return 0;
    const resolvedState = stateObj || (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {};
    const weeks = frequencyWeeks && Number(frequencyWeeks) > 0 ? Number(frequencyWeeks) : getCalendarPeriodWeeks(resolvedState);
    const regularHours = Number(getActivePayrollSettings(resolvedState).regularHoursPerDay) || 8;
    const WEEKS_PER_MONTH = 52 / 12;

    let weeklyEarnings = 0;
    let hasPositionEarnings = false;

    // 1. Iterate over assigned positions
    const posIds = Array.isArray(emp.positions) ? emp.positions : [];
    if (posIds.length > 0 && Array.isArray(resolvedState.positions)) {
        for (const posId of posIds) {
            const pos = resolvedState.positions.find(p => p.id === posId);
            if (!pos) continue;

            let hourlyRate = Number(emp.positionSalaries?.[posId] ?? pos.hourlyRate ?? 0);
            if (!hourlyRate && pos.salaryConfig?.amount) {
                hourlyRate = Number(pos.salaryConfig.amount) / 30 / regularHours;
            }

            if (hourlyRate > 0) {
                const workingDays = emp.customWorkingDays?.[posId] || pos.workingDays || [1, 2, 3, 4, 5, 6];
                const daysPerWeek = Array.isArray(workingDays) && workingDays.length > 0 ? workingDays.length : 6;
                weeklyEarnings += hourlyRate * regularHours * daysPerWeek;
                hasPositionEarnings = true;
            }
        }
    }

    // 2. Fallback to employee's salaryConfig or customSalary if no position earnings resolved
    if (!hasPositionEarnings) {
        if (emp.salaryConfig?.amount && Number(emp.salaryConfig.amount) > 0) {
            const amt = Number(emp.salaryConfig.amount);
            switch (emp.salaryConfig.period) {
                case 'day':
                    weeklyEarnings = amt * 6;
                    break;
                case 'week':
                    weeklyEarnings = amt;
                    break;
                case 'biweekly':
                    weeklyEarnings = amt / 2;
                    break;
                case '3weeks':
                    weeklyEarnings = amt / 3;
                    break;
                case 'month':
                default:
                    weeklyEarnings = amt / WEEKS_PER_MONTH;
                    break;
            }
        } else if (emp.customSalary && Number(emp.customSalary) > 0) {
            weeklyEarnings = Number(emp.customSalary) / WEEKS_PER_MONTH;
        }
    }

    return round2(weeklyEarnings * weeks);
}

/**
 * 📥 Calculates total upcoming payroll deductions across an employee's active loans
 * (scheduled installments + pending lump-sum balances).
 *
 * @param {object} emp - The employee object
 * @param {string|null} [excludeLoanId=null] - Optional loan ID to exclude (e.g. loan being refinanced)
 * @returns {number} Total amount scheduled to be deducted on next payroll close
 */
export function getEmployeeUpcomingDeductions(emp, excludeLoanId = null) {
    if (!emp || !Array.isArray(emp.loans)) return 0;
    const active = emp.loans.filter(l => l.status === LOAN_STATUS.ACTIVE && (!excludeLoanId || l.id !== excludeLoanId));
    const total = active.reduce((sum, loan) => {
        const options = getPayrollDeductionOptions(loan);
        return sum + (options.length > 0 ? Number(options[0].amount || 0) : getBalance(loan));
    }, 0);
    return round2(total);
}

/**
 * 📊 Evaluates the repayment capacity of an installment or lump-sum deduction
 * against an employee's estimated regular earnings for that period, factoring in
 * all existing upcoming deductions.
 *
 * Thresholds:
 *  - Safe (<= 30%): optimal capacity, low payroll impact.
 *  - Moderate (30% - 50%): moderate debt ratio, requires caution.
 *  - Danger (> 50%): high risk of negative or severely depleted net payroll paycheck.
 *
 * @param {object} params
 * @param {number} params.installmentAmount - Proposed installment or lump deduction amount
 * @param {number} [params.existingDeductions=0] - Already queued deductions on next payroll close
 * @param {number} params.periodSalary - Estimated regular earnings for the period
 * @param {number|null} [params.frequencyWeeks=null] - Weeks in the period (defaults to calendar period)
 * @param {object|null} [params.stateObj=null] - State proxy or snapshot
 * @returns {object} Repayment capacity evaluation
 */
export function calculateRepaymentCapacity({
    installmentAmount = 0,
    existingDeductions = 0,
    periodSalary = 0,
    frequencyWeeks = null,
    stateObj = null
} = {}) {
    const inst = round2(Math.max(0, Number(installmentAmount) || 0));
    const existing = round2(Math.max(0, Number(existingDeductions) || 0));
    const totalDeduction = round2(inst + existing);
    const salary = round2(Math.max(0, Number(periodSalary) || 0));
    const weeks = frequencyWeeks && Number(frequencyWeeks) > 0 ? Number(frequencyWeeks) : getCalendarPeriodWeeks(stateObj);

    const resolvedState = stateObj || (typeof state !== 'undefined' ? state : (typeof window !== 'undefined' ? window.state : null)) || {};
    const configuredDays = Number(getActivePayrollSettings(resolvedState).payPeriod?.periodLength);

    const periodNames = {
        1: 'semanal',
        2: 'quincenal',
        3: '3 semanas',
        4: 'mensual'
    };
    const periodLabel = periodNames[weeks] || (configuredDays ? `período (${configuredDays} días)` : `${weeks} sem`);

    if (salary <= 0) {
        return {
            periodSalary: 0,
            installmentAmount: inst,
            existingDeductions: existing,
            totalDeduction,
            frequencyWeeks: weeks,
            periodLabel,
            ratio: 0,
            percentage: null,
            instPercentage: null,
            existingPercentage: null,
            status: 'unknown',
            statusLabel: 'Sin salario base registrado',
            color: '#64748b',
            badgeText: 'Sin salario base',
            warningText: 'No es posible calcular la tasa de retención sin un salario o posición configurada.',
            isAvailable: false
        };
    }

    const ratio = totalDeduction / salary;
    const percentage = round2(ratio * 100);
    const instPct = round2((inst / salary) * 100);
    const existingPct = round2((existing / salary) * 100);

    let status = 'safe';
    let statusLabel = 'Capacidad óptima (≤ 30%)';
    let color = '#10b981';
    let badgeText = `${percentage}% del sueldo · Óptimo`;
    let warningText = existing > 0
        ? `Retención total de ${percentage}% ($${existing.toFixed(2)} previas + $${inst.toFixed(2)} nuevo) dentro del margen saludable.`
        : 'Cuota dentro del margen saludable recomendado (≤ 30% del salario del período).';

    if (percentage > 50) {
        status = 'danger';
        statusLabel = percentage > 100
            ? 'Riesgo crítico (> 100% del sueldo)'
            : 'Riesgo alto de retención (> 50%)';
        color = '#ef4444';
        badgeText = `${percentage}% del sueldo · Riesgo Alto`;
        if (percentage > 100) {
            warningText = existing > 0
                ? `⚠️ Retención total de ${percentage}% ($${existing.toFixed(2)} en cola + $${inst.toFixed(2)} nuevo) excede el 100% del sueldo. Generará nómina negativa.`
                : '⚠️ La cuota excede el 100% del salario regular del período. Generará nómina negativa si no hay otros ingresos.';
        } else {
            warningText = existing > 0
                ? `⚠️ Retención total de ${percentage}% ($${existing.toFixed(2)} en cola + $${inst.toFixed(2)} nuevo). Alto riesgo de insuficiencia en el neto a pagar.`
                : '⚠️ La cuota absorbe más de la mitad del salario del período. Alto riesgo de insuficiencia en el neto a pagar.';
        }
    } else if (percentage > 30) {
        status = 'moderate';
        statusLabel = 'Compromiso moderado (31% – 50%)';
        color = '#f59e0b';
        badgeText = `${percentage}% del sueldo · Moderado`;
        warningText = existing > 0
            ? `ℹ️ Retención total considerable de ${percentage}% ($${existing.toFixed(2)} en cola + $${inst.toFixed(2)} nuevo).`
            : 'ℹ️ Retención considerable sobre el salario. Verificar que el empleado no tenga otros descuentos recurrentes.';
    }

    return {
        periodSalary: salary,
        installmentAmount: inst,
        existingDeductions: existing,
        totalDeduction,
        frequencyWeeks: weeks,
        periodLabel,
        ratio,
        percentage,
        instPercentage: instPct,
        existingPercentage: existingPct,
        status,
        statusLabel,
        color,
        badgeText,
        warningText,
        isAvailable: true
    };
}

/**
 * 🔗 Consolidates multiple active loans into a single unified loan with a restructured installment schedule.
 *
 * Marks old loans as PAID with audit tracking and creates a single consolidated loan
 * for the total alive balance.
 *
 * @param {object} emp - Employee object
 * @param {object} options
 * @param {string[]} [options.loanIds=null] - Specific active loan IDs to consolidate (or all if null)
 * @param {string} [options.concept=''] - Optional custom concept for the consolidated loan
 * @param {number} [options.installmentCount=4] - Number of installments
 * @param {number|null} [options.installmentFrequencyWeeks=null] - Installment frequency in weeks
 * @param {number} [options.interestRate=0] - Additional interest rate (if any)
 * @param {string|null} [options.startDate=null] - Effective date (YYYY-MM-DD)
 * @param {string} [options.note=''] - Additional note
 * @param {string|null} [user=null] - Identifier of user performing the consolidation
 * @returns {object} { consolidatedLoan, closedLoans }
 */
export function consolidateLoans(emp, {
    loanIds = null,
    concept = '',
    installmentCount = 4,
    installmentFrequencyWeeks = null,
    interestRate = 0,
    startDate = null,
    note = ''
} = {}, user = null, options = {}) {
    const scope = options?.projectScope ?? options?.scope ?? (typeof user === 'object' && user?.projectScope ? user.projectScope : null) ?? captureEntityProjectScope();
    assertLoanEmployeeInScope(emp, scope, 'LoansService.consolidateLoans');
    if (!emp) throw new Error('Empleado no proporcionado');
    if (!Array.isArray(emp.loans)) emp.loans = [];

    const activeLoans = emp.loans.filter(l => l.status === LOAN_STATUS.ACTIVE);
    const targetLoans = Array.isArray(loanIds) && loanIds.length > 0
        ? activeLoans.filter(l => loanIds.includes(l.id))
        : activeLoans;

    targetLoans.forEach(assertLoanContractResolved);
    if (targetLoans.length < 2) {
        throw new Error('Se requieren al menos 2 préstamos activos para consolidar.');
    }

    const totalBalanceToConsolidate = round2(
        targetLoans.reduce((sum, l) => sum + getBalance(l), 0)
    );

    if (totalBalanceToConsolidate <= 0) {
        throw new Error('No hay saldo pendiente a consolidar en los préstamos seleccionados.');
    }

    const newLoanId = genId('LOAN');
    const now = Date.now();
    const effectiveStartDate = startDate || new Date().toISOString().slice(0, 10);
    const resolvedFrequencyWeeks = Number(installmentFrequencyWeeks) || Math.round(getCalendarPeriodWeeks()) || 2;
    const count = Math.max(1, Number(installmentCount) || 1);
    const mode = count > 1 ? INSTALLMENT_MODE.INSTALLMENTS : INSTALLMENT_MODE.LUMP;

    // 1. Close source loans with full audit trace
    for (const sourceLoan of targetLoans) {
        sourceLoan.status = LOAN_STATUS.PAID;
        sourceLoan.closedAt = now;
        sourceLoan.closedBy = user;
        sourceLoan.consolidatedIntoLoanId = newLoanId;
        const consolidationAudit = `[Consolidado en ${newLoanId} el ${effectiveStartDate}]`;
        sourceLoan.concept = sourceLoan.concept ? `${sourceLoan.concept} ${consolidationAudit}` : consolidationAudit;
        sourceLoan.updatedAt = now;
    }

    // 2. Build consolidated installment schedule
    const installments = mode === INSTALLMENT_MODE.INSTALLMENTS
        ? generateInstallmentSchedule({
            principal: totalBalanceToConsolidate,
            interestRate: Number(interestRate || 0),
            interestIncluded: false,
            startDate: effectiveStartDate,
            count,
            frequencyWeeks: resolvedFrequencyWeeks
        })
        : [];

    const consolidatedConcept = (concept || '').trim() ||
        `Consolidación de deuda (${targetLoans.length} préstamos)${note ? ` · ${note}` : ''}`;

    const newLoan = {
        id: newLoanId,
        seq: nextLoanSeq(emp.loans),
        principal: totalBalanceToConsolidate,
        interestRate: Number(interestRate || 0),
        interestType: 'simple',
        interestIncluded: false,
        startDate: effectiveStartDate,
        concept: consolidatedConcept,
        status: LOAN_STATUS.ACTIVE,
        installmentMode: mode,
        installmentFrequencyWeeks: resolvedFrequencyWeeks,
        installments,
        payments: [],
        consolidatedFromLoanIds: targetLoans.map(l => l.id),
        createdAt: now,
        updatedAt: now,
        closedAt: null,
        closedBy: null
    };

    emp.loans.push(newLoan);
    emp.updatedAt = now;

    return {
        consolidatedLoan: newLoan,
        closedLoans: targetLoans
    };
}


