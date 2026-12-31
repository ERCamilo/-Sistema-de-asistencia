import {
    getBalance,
    getPaidAmount,
    getPayrollDeductionOptions,
    LOAN_STATUS,
    recordPayment,
    restorePayment,
    round2,
    voidPayment
} from '../loans/LoansService.js';
import { buildLoanPaymentLineage } from '../loans/LoanPaymentLineage.js';
import { buildPayrollClosureSnapshot, canonicalProjectId } from './PayrollClosure.js';
import { assertTandaBBlockedWhenScoped } from '../../config/TandaBGate.js';
import { isProjectsEnabled } from '../../config/FeatureFlags.js';
import { captureEntityProjectScope, entityInScope } from '../projects/EntityProjectScope.js';
import {
    buildBatchFingerprintMap,
    hasPayrollFingerprintConflict,
    resolvePaymentPreviewFingerprint
} from './PayrollFingerprintDedup.js';

export const PAYROLL_LOAN_UNDO_WINDOW_MS = 30_000;

function text(value) {
    return value === null || value === undefined ? '' : String(value);
}

function money(value) {
    return round2(Number(value) || 0);
}

function installmentSequence(value) {
    if (value === null || value === undefined || value === '') return null;
    return Number.isFinite(Number(value)) ? Number(value) : null;
}

function canonicalCharge(charge = {}) {
    return {
        kind: text(charge.kind),
        amount: money(charge.amount),
        installmentSeq: installmentSequence(charge.installmentSeq),
        dueDate: text(charge.dueDate)
    };
}

function clone(value) {
    return value === null || value === undefined
        ? value
        : JSON.parse(JSON.stringify(value));
}

function stableToken(value) {
    const input = String(value);
    let first = 0x811c9dc5;
    let second = 0x9e3779b9;
    for (let index = 0; index < input.length; index++) {
        const code = input.charCodeAt(index);
        first ^= code;
        first = Math.imul(first, 0x01000193);
        second ^= code + index;
        second = Math.imul(second, 0x85ebca6b);
    }
    return `${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

function compactPreviewRow(row = {}) {
    return {
        id: row.id,
        nombre: text(row.nombre),
        monto: money(row.monto),
        _brutoOriginal: money(row._brutoOriginal),
        _bruto: money(row._bruto ?? row._brutoOriginal),
        _bonuses: money(row._bonuses),
        _deductions: money(row._deductions),
        _loans: money(row._loans),
        _employeeId: text(row._employeeId),
        _employeeName: text(row._employeeName),
        _employeePosition: text(row._employeePosition),
        _number: text(row._number ?? row.id),
        _invalidLoanNet: Boolean(row._invalidLoanNet),
        _loanDetails: (row._loanDetails || []).map(detail => ({
            loanId: text(detail.loanId),
            selectedAmount: money(detail.selectedAmount ?? (detail.selectedCharges || []).reduce((sum, charge) => sum + money(charge.amount), 0)),
            selectedCharges: (detail.selectedCharges || []).map(canonicalCharge)
        }))
    };
}

function compactBatchSnapshot(batch) {
    return {
        id: batch.id,
        projectId: batch.projectId || null,
        closureId: batch.closureId || null,
        supersedesClosureId: batch.supersedesClosureId || null,
        source: batch.source,
        periodStart: batch.periodStart,
        periodEnd: batch.periodEnd,
        paymentDate: batch.paymentDate,
        previewFingerprint: batch.previewFingerprint,
        createdAt: batch.createdAt,
        recordedBy: batch.recordedBy,
        undoUntil: batch.undoUntil,
        voided: false,
        total: batch.total,
        employeeCount: batch.employeeCount,
        employees: (batch.employees || []).map(employee => ({
            employeeId: employee.employeeId,
            employeeName: employee.employeeName,
            employeeNumber: employee.employeeNumber,
            paymentAmount: employee.paymentAmount,
            remainingBalance: employee.remainingBalance,
            hasFuturePayment: employee.hasFuturePayment,
            loans: (employee.loans || []).map(loan => ({
                concept: loan.concept,
                amount: loan.amount,
                chargeCount: loan.chargeCount,
                remainingBalance: loan.remainingBalance,
                hasFuturePayment: loan.hasFuturePayment
            }))
        })),
        paymentRefs: clone(batch.paymentRefs || []),
        previewRows: clone(batch.previewRows || [])
    };
}

function chargeIdentity(periodStart, periodEnd, employeeId, loanId, charge, index) {
    const kind = text(charge?.kind || (charge?.installmentSeq ? 'installment' : 'lump'));
    const sequence = Number.isFinite(Number(charge?.installmentSeq))
        ? Number(charge.installmentSeq)
        : `${kind}-${index + 1}`;
    return [periodStart, periodEnd, employeeId, loanId, kind, sequence].map(text).join(':');
}

/**
 * Deterministic payment id for a payroll charge. The base id depends only on
 * the charge identity (period + employee + loan + kind/seq), NOT on the
 * amount. If a previous closure for that identity was undone (payment voided)
 * and the amount changed since (e.g. an external abono lowered the lump
 * balance), restoring the old voided payment would be wrong and reusing its
 * id raised "Conflicto de identidad". In that case derive a revision id
 * (`-r2`, `-r3`, ...) that is still deterministic for the current state.
 * Live (non-voided) mismatches keep the base id so preflight still blocks.
 */
function resolvePayrollPaymentId(loan, idempotencyKey, amount, chargeKeys) {
    const base = `PAYROLL-${stableToken(idempotencyKey)}`;
    const payments = loan?.payments || [];
    const sameKeys = (payment) => JSON.stringify((payment.payrollChargeKeys || []).map(text)) ===
        JSON.stringify((chargeKeys || []).map(text));
    const reusable = (payment) => !payment.voided ||
        (text(payment.payrollIdempotencyKey) === text(idempotencyKey) &&
            money(payment.amount) === money(amount) && sameKeys(payment));
    for (let revision = 1; revision < 1000; revision++) {
        const candidate = revision === 1 ? base : `${base}-r${revision}`;
        const existing = payments.find(payment => text(payment.id) === candidate);
        if (!existing || reusable(existing)) return candidate;
    }
    throw new Error('No se pudo asignar un identificador de pago de Nómina');
}

function paymentEntries(employees) {
    const entries = [];
    for (const employee of (employees || [])) {
        for (const loan of (employee.loans || [])) {
            for (const payment of (loan.payments || [])) {
                entries.push({ employee, loan, payment });
            }
        }
    }
    return entries;
}

function sameCharge(expected, actual) {
    return text(expected?.kind) === text(actual?.kind) &&
        money(expected?.amount) === money(actual?.amount) &&
        installmentSequence(expected?.installmentSeq) ===
            installmentSequence(actual?.installmentSeq) &&
        text(expected?.dueDate) === text(actual?.dueDate);
}

/**
 * Canonical, collision-free identity for the exact payroll preview confirmed by
 * the operator. It intentionally stores the canonical JSON instead of a short
 * hash: equality is the only operation and accounting state must not rely on a
 * probabilistic collision boundary.
 */
export function buildPayrollPreviewFingerprint(options = {}) {
    const { periodStart, periodEnd, rows } = options;
    const snapshot = Object.prototype.hasOwnProperty.call(options, 'projectId')
        ? buildPayrollClosureSnapshot({ projectId: options.projectId, periodStart, periodEnd, rows, leaderAdjustments: options.leaderAdjustments })
        : buildPayrollClosureSnapshot({ periodStart, periodEnd, rows, leaderAdjustments: options.leaderAdjustments });
    return JSON.stringify(snapshot);
}

export function confirmPayrollPaid(fingerprint, confirmedAt = Date.now()) {
    if (!fingerprint || typeof fingerprint !== 'string') {
        throw new Error('No se puede confirmar una nómina sin vista previa');
    }
    if (isProjectsEnabled()) {
        let parsed = null;
        try {
            parsed = JSON.parse(fingerprint);
        } catch (_) {}
        if (!parsed || typeof parsed !== 'object' || !parsed.projectId || typeof parsed.projectId !== 'string' || parsed.projectId.trim().startsWith('legacy-unresolved:')) {
            assertTandaBBlockedWhenScoped('PayrollLoanSettlement.confirmPayrollPaid');
        }
        canonicalProjectId(parsed.projectId);
    }
    return {
        fingerprint,
        confirmedAt: Number(confirmedAt) || Date.now()
    };
}

export function getPayrollLoanSettlementGate({
    rows = [],
    fingerprint = '',
    paidConfirmation = null,
    settledBatch = null
} = {}) {
    const hasLoans = rows.some(row => money(row?._loans) > 0);
    const invalidCount = rows.filter(row => money(row?.monto) < 0).length;
    const payrollPaid = Boolean(
        fingerprint && paidConfirmation?.fingerprint === fingerprint
    );
    const alreadySettled = Boolean(
        settledBatch &&
        settledBatch.voided !== true &&
        settledBatch.previewFingerprint === fingerprint
    );

    let reason = null;
    if (!hasLoans) reason = 'no-loans';
    else if (invalidCount > 0) reason = 'invalid-net';
    else if (!payrollPaid) reason = 'payroll-not-confirmed';
    else if (alreadySettled) reason = 'already-settled';

    return {
        enabled: reason === null,
        hasLoans,
        invalidCount,
        payrollPaid,
        alreadySettled,
        reason
    };
}

export function buildPayrollLoanSettlementBatch({
    employees = [],
    rows = [],
    periodStart,
    periodEnd,
    createdAt = Date.now(),
    recordedBy = null,
    undoWindowMs = PAYROLL_LOAN_UNDO_WINDOW_MS,
    projectId
} = {}) {
    if (isProjectsEnabled() && !projectId) {
        assertTandaBBlockedWhenScoped('PayrollLoanSettlement.buildPayrollLoanSettlementBatch');
    }
    const canonicalOwner = projectId !== undefined ? canonicalProjectId(projectId) : null;
    if (!periodStart || !periodEnd) throw new Error('El período de Nómina es obligatorio');
    const operationScope = (isProjectsEnabled() && canonicalOwner)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: canonicalOwner }
        : null;
    const filteredEmployees = operationScope
        ? (employees || []).filter(employee => entityInScope(employee, operationScope))
        : (employees || []);
    if (operationScope) {
        const allowedEmployeeIds = new Set(filteredEmployees.map(e => String(e.id)));
        const foreignRow = (rows || []).find(row => !allowedEmployeeIds.has(String(row?._employeeId ?? row?.employeeId ?? row?.id ?? '')));
        if (foreignRow) {
            const foreignId = foreignRow?._employeeId ?? foreignRow?.employeeId ?? foreignRow?.id ?? 'desconocido';
            throw new Error(`El empleado "${foreignId}" no pertenece al proyecto "${canonicalOwner}"`);
        }
    }
    const employeeById = new Map(filteredEmployees.map(employee => [text(employee.id), employee]));
    const previewFingerprint = canonicalOwner
        ? buildPayrollPreviewFingerprint({ projectId: canonicalOwner, periodStart, periodEnd, rows })
        : buildPayrollPreviewFingerprint({ periodStart, periodEnd, rows });
    const batchId = `PAYROLL-BATCH-${stableToken(previewFingerprint)}`;
    const summaries = [];
    const items = [];

    for (const row of rows) {
        if (money(row?._loans) <= 0) continue;
        if (money(row?.monto) < 0) {
            throw new Error(`El pago neto de ${text(row?._employeeName) || 'un empleado'} no es válido`);
        }
        const employeeId = text(row._employeeId);
        const employee = employeeById.get(employeeId);
        if (!employee) throw new Error(`Empleado no encontrado: ${employeeId}`);
        const loanSummaries = [];

        for (const detail of (row._loanDetails || [])) {
            const loanId = text(detail.loanId);
            const loan = (employee.loans || []).find(entry => text(entry.id) === loanId);
            if (!loan) throw new Error(`Préstamo no encontrado: ${loanId}`);
            const selectedCharges = clone(detail.selectedCharges || []);
            const selectedAmount = money(
                detail.selectedAmount ?? selectedCharges.reduce((sum, charge) => sum + money(charge.amount), 0)
            );
            if (selectedAmount <= 0 || selectedCharges.length === 0) continue;
            const balanceBefore = money(detail.balance ?? getBalance(loan));
            const remainingBalance = money(Math.max(0, balanceBefore - selectedAmount));
            const chargeKeys = selectedCharges.map((charge, index) => chargeIdentity(
                text(periodStart), text(periodEnd), employeeId, loanId, charge, index
            ));
            const idempotencyKey = chargeKeys.join('|');
            const paymentId = resolvePayrollPaymentId(loan, idempotencyKey, selectedAmount, chargeKeys);
            const item = {
                employeeId,
                employeeName: text(employee.name || row._employeeName),
                employeeNumber: text(employee.number || row._number),
                loanId,
                concept: text(detail.concept || loan.concept || 'Préstamo'),
                installmentMode: text(detail.installmentMode || loan.installmentMode),
                selectedCharges,
                chargeCount: selectedCharges.length,
                amount: selectedAmount,
                balanceBefore,
                remainingBalance,
                hasFuturePayment: remainingBalance > 0.01,
                chargeKeys,
                idempotencyKey,
                paymentId
            };
            items.push(item);
            loanSummaries.push({ ...item });
        }

        if (loanSummaries.length > 0) {
            const paymentAmount = money(loanSummaries.reduce((sum, loan) => sum + loan.amount, 0));
            const remainingBalance = money(loanSummaries.reduce((sum, loan) => sum + loan.remainingBalance, 0));
            summaries.push({
                employeeId,
                employeeName: text(employee.name || row._employeeName),
                employeeNumber: text(employee.number || row._number),
                loans: loanSummaries,
                paymentAmount,
                remainingBalance,
                hasFuturePayment: remainingBalance > 0.01
            });
        }
    }

    if (items.length === 0) throw new Error('No hay préstamos aplicados para registrar');
    const normalizedCreatedAt = Number(createdAt) || Date.now();
    return {
        id: batchId,
        source: 'payroll',
        periodStart: text(periodStart),
        periodEnd: text(periodEnd),
        paymentDate: new Date(normalizedCreatedAt).toISOString().slice(0, 10),
        previewFingerprint,
        createdAt: normalizedCreatedAt,
        recordedBy,
        undoUntil: normalizedCreatedAt + Math.max(0, Number(undoWindowMs) || 0),
        voided: false,
        total: money(items.reduce((sum, item) => sum + item.amount, 0)),
        employeeCount: summaries.length,
        employees: summaries,
        items,
        paymentRefs: items.map(item => ({
            employeeId: item.employeeId,
            loanId: item.loanId,
            paymentId: item.paymentId
        })),
        previewRows: rows.map(compactPreviewRow),
        ...(canonicalOwner ? { projectId: canonicalOwner } : {})
    };
}

export function activatePayrollLoanSettlementBatch(batch, activatedAt = Date.now()) {
    if (!batch?.id) throw new Error('El lote de préstamos no es válido');
    const now = Number(activatedAt) || Date.now();
    const configuredWindow = Math.max(
        0,
        Number(batch.undoUntil || 0) - Number(batch.createdAt || 0)
    ) || PAYROLL_LOAN_UNDO_WINDOW_MS;
    return {
        ...clone(batch),
        createdAt: now,
        paymentDate: new Date(now).toISOString().slice(0, 10),
        undoUntil: now + configuredWindow
    };
}

// A persisted batch claim is evidence even when its source is contradictory.
// Use exactly the same membership rules for replay and historical inspection.
// A secondary claim can invalidate a different lot. It can never substitute
// for that lot's real header or authorize a payment.
function groupPayrollBatchEntries(entries, batchId = null) {
    const grouped = new Map();
    for (const entry of entries) {
        const payment = entry.payment;
        const claims = new Set([
            text(payment.payrollBatchId), payment.payrollPreviewFingerprintRef, payment.payrollBatchSnapshot?.id
        ].filter(value => typeof value === 'string' && value.trim()));
        for (const id of claims) {
            if (batchId != null && text(batchId) !== id) continue;
            if (!grouped.has(id)) grouped.set(id, []);
            grouped.get(id).push(entry);
        }
    }
    return grouped;
}

// When employees sync independently, the old and corrected batches may each
// have only part of the original group. Match the entire retained payment set
// against a persisted header before allowing either half to supply the other.
function splitCorrectionEvidence(batch, previous, linked, expected, transferred) {
    if (!previous.length || !linked.length) return null;
    if (!linked.every(({ payment }) => payment.payrollClosureId === batch.closureId &&
        (!payment.payrollSupersedesClosureId || payment.payrollSupersedesClosureId === batch.supersedesClosureId))) return null;
    const combined = [...previous, ...linked];
    const key = ref => JSON.stringify([ref?.employeeId, ref?.loanId, ref?.paymentId].map(text));
    const entryKey = ({ employee, loan, payment }) => key({ employeeId: employee.id, loanId: loan.id, paymentId: payment.id });
    const present = new Set(combined.map(entryKey));
    if (present.size !== combined.length || [...present].some(k => !expected.has(k))) return null;
    const oldRefs = previous.find(e => e.payment.payrollBatchSnapshot)?.payment.payrollBatchSnapshot.paymentRefs;
    // The corrected header can arrive before the remaining employees. Only
    // relinked payments came from the previous lot. Older unscoped writers
    // set the predecessor closure only on those relinked records.
    const previousId = previous[0].payment.payrollBatchId;
    const traced = linked.some(e => e.payment.payrollPreviousBatchId);
    let carried = linked.filter(({ payment }) => traced
        ? payment.payrollPreviousBatchId === previousId
        : payment.payrollSupersedesClosureId === batch.supersedesClosureId);
    // Legacy scoped writes stamped every new payment in a single operation.
    // Relinking kept the original recordedAt. Accept only two unambiguous
    // cohorts and still require the original counts, totals and full new header.
    if (!traced && !oldRefs && previous.length + carried.length > previous[0].payment.payrollExpectedPaymentCount) {
        const originalAt = previous[0].payment.recordedAt;
        const deliveredAt = linked[0].payment.updatedAt;
        if (!Number.isFinite(originalAt) || !Number.isFinite(deliveredAt) || originalAt === deliveredAt ||
            previous.some(e => e.payment.recordedAt !== originalAt) ||
            linked.some(e => e.payment.updatedAt !== deliveredAt ||
                ![originalAt, deliveredAt].includes(e.payment.recordedAt))) return null;
        carried = carried.filter(e => e.payment.recordedAt === originalAt);
    }
    const retained = Array.isArray(oldRefs) ? new Set(oldRefs.map(key)) : new Set([...previous, ...carried].map(entryKey));
    if ([...retained].some(k => !present.has(k)) || previous.some(e => !retained.has(entryKey(e)))) return null;
    if (linked.some(e => (e.payment.payrollPreviousBatchId && e.payment.payrollPreviousBatchId !== previousId) ||
        (retained.has(entryKey(e)) && e.payment.payrollSupersedesClosureId !== batch.supersedesClosureId))) return null;

    // A new employee can be missing from the delivery. Compare the previous
    // header with just the retained employees and the new one with the full lot.
    let prior = batch;
    if (retained.size !== expected.size) {
        const items = batch.items.filter(item => retained.has(key(item)));
        const people = new Set(items.map(item => text(item.employeeId)));
        if (batch.items.some(item => people.has(text(item.employeeId)) && !retained.has(key(item)))) return null;
        prior = {
            ...batch, items, total: money(items.reduce((sum, item) => sum + item.amount, 0)),
            employeeCount: people.size,
            employees: batch.employees.filter(e => people.has(text(e.employeeId))),
            paymentRefs: batch.paymentRefs.filter(ref => retained.has(key(ref))),
            previewRows: batch.previewRows.filter(row => people.has(text(row._employeeId)))
        };
    }
    const matches = (entries, lot, keys) => entries.every(({ payment: p }) => {
        const refs = p.payrollBatchSnapshot?.paymentRefs;
        return (!p.voided || transferred.has(p)) &&
            p.payrollExpectedPaymentCount === keys.size && p.payrollBatchTotal === lot.total &&
            p.payrollBatchEmployeeCount === lot.employeeCount && p.payrollPeriodStart === lot.periodStart &&
            p.payrollPeriodEnd === lot.periodEnd &&
            (!p.payrollBatchSnapshot || (Array.isArray(refs) && refs.length === keys.size && refs.every(ref => keys.has(key(ref))))) &&
            (resolvePaymentPreviewFingerprint(p) ||
                (p.payrollPreviewFingerprintRef && p.payrollPreviewFingerprintRef === p.payrollBatchId));
    });
    if (!combined.some(e => e.payment.payrollBatchSnapshot) ||
        !matches(previous, prior, retained) || !matches(linked, batch, expected)) return null;
    return prior;
}

export function assertNoAbandonedPayrollPayments(employees, previousClosureId, transferred = new Set()) {
    if (!previousClosureId) return;
    if (paymentEntries(employees).some(({ payment }) => payment.source === 'payroll' &&
        payment.payrollClosureId === previousClosureId && !payment.voided && !transferred.has(payment))) {
        throw new Error('La corrección dejaría abonos activos en el cierre anterior de Nómina');
    }
}

function preflightPayrollBatch(employees, batch) {
    if (!batch?.id || !Array.isArray(batch.items) || batch.items.length === 0) {
        throw new Error('El lote de préstamos no es válido');
    }
    const canonicalOwner = batch.projectId ? canonicalProjectId(batch.projectId) : null;
    const operationScope = (isProjectsEnabled() && canonicalOwner)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: canonicalOwner }
        : null;
    const filteredEmployees = operationScope
        ? (employees || []).filter(e => entityInScope(e, operationScope))
        : (employees || []);
    const employeeById = new Map(filteredEmployees.map(employee => [text(employee.id), employee]));
    const batchHeaderFingerprints = buildBatchFingerprintMap(filteredEmployees);
    const existingEntries = paymentEntries(filteredEmployees);
    const groups = groupPayrollBatchEntries(existingEntries);
    const linked = groups.get(text(batch.id)) || [];
    const predecessors = new Set();
    let needsPreviousHeader = false;
    const expected = new Set(batch.items.map(item => JSON.stringify([item.employeeId,item.loanId,item.paymentId].map(text))));
    if (linked.some(({employee,loan,payment})=>!expected.has(JSON.stringify([employee.id,loan.id,payment.id].map(text))))) {
        throw new Error('Lote de Nómina incompleto o contradictorio: abono adicional fuera de las referencias');
    }
    if (linked.some(({payment}) => payment.source !== 'payroll')) {
        throw new Error('Lote de Nómina incompleto o contradictorio: origen del abono');
    }
    const operations = [];
    const incomingCharges = new Set();

    for (const item of batch.items) {
        for (const [i, charge] of (item.selectedCharges || []).entries()) {
            const key = chargeIdentity(batch.periodStart, batch.periodEnd, item.employeeId, item.loanId, charge, i);
            if (incomingCharges.has(key)) throw new Error('Hay un cargo repetido en la misma Nómina');
            incomingCharges.add(key);
        }
        const employee = employeeById.get(text(item.employeeId));
        if (!employee) throw new Error(`El empleado ${item.employeeName || item.employeeId} ya no existe`);
        if (operationScope && !entityInScope(employee, operationScope)) {
            throw new Error(`El empleado ${item.employeeName || item.employeeId} no pertenece al proyecto`);
        }
        const loan = (employee.loans || []).find(entry => text(entry.id) === text(item.loanId));
        if (!loan) throw new Error(`El préstamo ${item.concept || item.loanId} ya no existe`);
        const existing = (loan.payments || []).find(payment => text(payment.id) === text(item.paymentId));

        if (existing) {
            if (existing.source !== 'payroll') {
                throw new Error(`Conflicto de origen en el pago de Nómina de ${item.concept}`);
            }
            const sameChargeKeys = JSON.stringify((existing.payrollChargeKeys || []).map(text)) ===
                JSON.stringify((item.chargeKeys || []).map(text));
            if (text(existing.payrollIdempotencyKey) !== text(item.idempotencyKey) ||
                money(existing.amount) !== money(item.amount) || !sameChargeKeys) {
                throw new Error(`Conflicto de identidad en el pago de ${item.concept}`);
            }
            if (hasPayrollFingerprintConflict(existing, batchHeaderFingerprints)) {
                throw new Error(`La huella de Nómina del pago de ${item.concept} es contradictoria`);
            }
            const existingFingerprint = resolvePaymentPreviewFingerprint(existing, batchHeaderFingerprints);
            const incomingRef = !existingFingerprint && batch.supersedesClosureId &&
                existing.payrollPreviewFingerprintRef === batch.id && existing.payrollClosureId === batch.closureId;
            const sameBatch = text(existing.payrollBatchId) === text(batch.id) &&
                (existingFingerprint === batch.previewFingerprint || incomingRef);
            if (sameBatch && incomingRef) needsPreviousHeader = true;
            const immediateSuccessor = Boolean(
                batch.closureId && batch.supersedesClosureId &&
                text(batch.closureId) !== text(batch.supersedesClosureId) &&
                text(existing.payrollClosureId) === text(batch.supersedesClosureId)
            );
            if (immediateSuccessor) {
                predecessors.add(text(existing.payrollBatchId));
            }
            if (!sameBatch && !immediateSuccessor) {
                throw new Error(`El cargo de ${item.concept} ya pertenece a otra Nómina o vista previa`);
            }
            if (!immediateSuccessor && text(existing.payrollClosureId) !== text(batch.closureId)) {
                throw new Error('El pago vinculado pertenece a otro cierre de Nómina');
            }
            if (!existing.voided) {
                operations.push({
                    kind: immediateSuccessor ? 'relink' : 'existing',
                    employee, loan, item, payment: existing
                });
                continue;
            }
        }

        if (loan.status !== LOAN_STATUS.ACTIVE) {
            throw new Error(`El préstamo ${item.concept} ya no está activo`);
        }
        if (money(getBalance(loan)) !== money(item.balanceBefore)) {
            throw new Error(`El saldo de ${item.concept} cambió desde la vista previa`);
        }
        const overlapping = (loan.payments || []).find(payment =>
            !payment.voided &&
            payment.source === 'payroll' &&
            (payment.payrollChargeKeys || []).some(key => item.chargeKeys.includes(text(key)))
        );
        if (overlapping) {
            throw new Error(`Uno de los cargos de ${item.concept} ya fue pagado`);
        }
        const currentCharges = getPayrollDeductionOptions(loan, batch.periodEnd)
            .slice(0, item.selectedCharges.length);
        if (currentCharges.length !== item.selectedCharges.length ||
            currentCharges.some((charge, index) => !sameCharge(item.selectedCharges[index], charge))) {
            throw new Error(`El plan de cuotas de ${item.concept} cambió desde la vista previa`);
        }
        operations.push({
            kind: existing?.voided ? 'restore' : 'create',
            employee,
            loan,
            item,
            payment: existing || null
        });
    }
    // Compare every persisted header (even the references of roots not yet
    // delivered) against the incoming lot before restore/relink can replace it.
    const lineage = buildLoanPaymentLineage(existingEntries);
    const transferred = new Set(operations.filter(op => op.kind === 'relink' || op.kind === 'restore').map(op => op.payment));
    assertNoAbandonedPayrollPayments(filteredEmployees, batch.supersedesClosureId, transferred);
    if (predecessors.size > 1 || (needsPreviousHeader && !predecessors.size)) {
        throw new Error('No se puede verificar el cierre anterior de Nómina');
    }
    for (const id of predecessors) {
        const previous = groups.get(id) || [];
        // A correction with an unchanged preview keeps the batch ID. Devices
        // may deliver its two closures separately. Check each cohort against
        // the same incoming references before staging a single final closure.
        if (id === text(batch.id)) {
            const prior = previous.filter(({ payment }) => payment.payrollClosureId === batch.supersedesClosureId);
            const current = previous.filter(({ payment }) => payment.payrollClosureId === batch.closureId);
            if (splitCorrectionEvidence(batch, prior, current, expected, transferred) === batch) {
                inspectBatchEvidence(id, prior, lineage, batch);
                inspectBatchEvidence(id, current, lineage, batch);
                return { operations, filteredEmployees };
            }
        }
        const split = id !== batch.id ? splitCorrectionEvidence(batch, previous, linked, expected, transferred) : null;
        // A different preview may keep exactly the same payments. Compare
        // the old header with the retained amounts even for missing roots.
        const evidence = inspectBatchEvidence(id, previous, lineage, split);
        if (!split && (needsPreviousHeader || evidence.incomplete ||
            previous.some(({ payment }) => !resolvePaymentPreviewFingerprint(payment, batchHeaderFingerprints)))) {
            throw new Error('El cierre anterior de Nómina está incompleto');
        }
    }
    inspectBatchEvidence(text(batch.id), linked, lineage, batch);
    return { operations, filteredEmployees };
}

function relinkPayrollPayment(payment, operation, batch, firstPaymentId, now) {
    const isHeader = operation.item.paymentId === firstPaymentId;
    if (batch.supersedesClosureId && payment.payrollClosureId === batch.supersedesClosureId) {
        payment.payrollPreviousBatchId = payment.payrollBatchId;
    }
    payment.payrollBatchId = batch.id;
    if (batch.projectId) payment.payrollProjectId = batch.projectId;
    payment.payrollClosureId = batch.closureId || null;
    payment.payrollSupersedesClosureId = batch.supersedesClosureId || null;
    payment.payrollPreviewFingerprint = isHeader ? batch.previewFingerprint : null;
    payment.payrollPreviewFingerprintRef = isHeader ? null : batch.id;
    payment.payrollIdempotencyKey = operation.item.idempotencyKey;
    payment.payrollChargeKeys = [...operation.item.chargeKeys];
    payment.payrollPeriodStart = batch.periodStart;
    payment.payrollPeriodEnd = batch.periodEnd;
    payment.payrollBatchCreatedAt = batch.createdAt;
    payment.payrollBatchUndoUntil = batch.undoUntil;
    payment.payrollBatchTotal = batch.total;
    payment.payrollBatchEmployeeCount = batch.employeeCount;
    payment.payrollExpectedPaymentCount = batch.paymentRefs.length;
    payment.payrollBatchSnapshot = isHeader
        ? compactBatchSnapshot(batch)
        : null;
    payment.updatedAt = Number(now) || Date.now();
    operation.loan.updatedAt = payment.updatedAt;
    operation.employee.updatedAt = payment.updatedAt;
}

function applyPayrollPaymentRecord(employee, loan, params) {
    const paymentId = params.id;
    const now = Number.isFinite(Number(params.recordedAt)) ? Number(params.recordedAt) : Date.now();
    const payment = {
        id: paymentId,
        date: params.date,
        amount: money(params.amount),
        note: (params.note || '').trim(),
        recordedBy: params.recordedBy || null,
        recordedAt: now,
        updatedAt: now,
        voided: false,
        voidedAt: null
    };
    if (params.source) payment.source = String(params.source);
    if (params.payrollBatchId) payment.payrollBatchId = String(params.payrollBatchId);
    if (params.payrollProjectId) payment.payrollProjectId = String(params.payrollProjectId);
    if (params.payrollClosureId) payment.payrollClosureId = String(params.payrollClosureId);
    if (params.payrollSupersedesClosureId) payment.payrollSupersedesClosureId = String(params.payrollSupersedesClosureId);
    if (params.payrollPreviewFingerprint) payment.payrollPreviewFingerprint = String(params.payrollPreviewFingerprint);
    if (params.payrollPreviewFingerprintRef) payment.payrollPreviewFingerprintRef = String(params.payrollPreviewFingerprintRef);
    if (params.payrollIdempotencyKey) payment.payrollIdempotencyKey = String(params.payrollIdempotencyKey);
    if (Array.isArray(params.payrollChargeKeys)) payment.payrollChargeKeys = [...new Set(params.payrollChargeKeys.map(String))];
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
    if (!Array.isArray(loan.payments)) loan.payments = [];
    loan.payments.push(payment);
    loan.updatedAt = now;
    if (employee) employee.updatedAt = now;

    const remaining = getBalance(loan);
    if (remaining <= 0.01) {
        loan.status = LOAN_STATUS.PAID;
        loan.closedAt = now;
        loan.closedBy = params.recordedBy || null;
    }
    return payment;
}

function applyPayrollPaymentRestore(employee, loan, paymentId, restoredBy, now = Date.now()) {
    const payment = (loan.payments || []).find(p => String(p.id) === String(paymentId));
    if (!payment) throw new Error(`Abono no encontrado: ${paymentId}`);
    if (!payment.voided) return payment;
    payment.voided = false;
    payment.voidedAt = null;
    payment.voidedBy = null;
    payment.restoredAt = now;
    payment.restoredBy = restoredBy;
    payment.updatedAt = now;
    loan.updatedAt = now;
    if (employee) employee.updatedAt = now;

    if (getBalance(loan) <= 0.01) {
        loan.status = LOAN_STATUS.PAID;
        loan.closedAt = now;
        loan.closedBy = restoredBy;
    } else if (loan.status === LOAN_STATUS.PAID) {
        loan.status = LOAN_STATUS.ACTIVE;
        loan.closedAt = null;
    }
    return payment;
}

function applyPayrollPaymentVoid(employee, loan, paymentId, voidedBy = null, now = Date.now()) {
    const payment = (loan.payments || []).find(p => String(p.id) === String(paymentId));
    if (!payment) throw new Error(`Abono no encontrado: ${paymentId}`);
    if (payment.voided) return payment;

    payment.voided = true;
    payment.voidedAt = now;
    payment.voidedBy = voidedBy;
    payment.updatedAt = now;
    loan.updatedAt = now;
    if (employee) employee.updatedAt = now;

    if (getBalance(loan) > 0.01 && loan.status === LOAN_STATUS.PAID) {
        loan.status = LOAN_STATUS.ACTIVE;
        loan.closedAt = null;
    }
    return payment;
}

export function applyPayrollLoanSettlementBatch(employees, batch, { now = Date.now(), recordedBy } = {}) {
    if (isProjectsEnabled() && !batch?.projectId) {
        assertTandaBBlockedWhenScoped('PayrollLoanSettlement.applyPayrollLoanSettlementBatch');
    }
    const { operations, filteredEmployees } = preflightPayrollBatch(employees, batch);
    // Run the actual domain writer on isolated copies of touched ledgers.
    // Nothing is committed until the projected lot is complete.
    const stage = stagePayrollBatch(filteredEmployees, operations);
    const result = applyPreparedPayrollBatch(stage.operations, batch, { now, recordedBy });
    const projected = findPayrollLoanSettlementBatch(stage.employees, { batchId: batch.id });
    if (!projected || projected.incomplete || projected.voided ||
        projected.previewFingerprint !== batch.previewFingerprint ||
        (batch.closureId && text(projected.closureId) !== text(batch.closureId))) {
        throw new Error(projected?.lineageConflict || projected?.fingerprintConflict ||
            'Lote de Nómina incompleto o contradictorio después de la aplicación proyectada');
    }
    return { ...result, payments: stage.commit(result.payments) };
}

/**
 * Copy only objects the writer mutates: employee timestamps, loan fields and
 * arrays, and roots to restore/relink. Untouched nested snapshots are shared
 * read-only. Commit preserves existing loan/payment and payment-array identities.
 */
function stagePayrollBatch(employees, operations) {
    const employeeCopies = new Map(), loanCopies = new Map(), originalByCopy = new Map();
    const staged = operations.map(operation => {
        if (operation.kind === 'existing') return operation;
        const { employee, loan, payment } = operation;
        if (!employeeCopies.has(employee)) employeeCopies.set(employee, { ...employee, loans: [...employee.loans] });
        const employeeCopy = employeeCopies.get(employee);
        if (!loanCopies.has(loan)) {
            const loanCopy = { ...loan, payments: [...(loan.payments || [])] };
            loanCopies.set(loan, loanCopy);
            employeeCopy.loans[employee.loans.indexOf(loan)] = loanCopy;
        }
        const loanCopy = loanCopies.get(loan);
        let paymentCopy = null;
        if (payment) {
            paymentCopy = { ...payment };
            loanCopy.payments[loan.payments.indexOf(payment)] = paymentCopy;
            originalByCopy.set(paymentCopy, payment);
        }
        return { ...operation, employee: employeeCopy, loan: loanCopy, payment: paymentCopy };
    });
    return {
        operations: staged,
        employees: employees.map(employee => employeeCopies.get(employee) || employee),
        commit(payments) {
            for (const [copy, original] of originalByCopy) Object.assign(original, copy);
            for (const [loan, copy] of loanCopies) {
                const originalPayments = loan.payments || [];
                const added = copy.payments.slice(originalPayments.length);
                const { payments: _payments, ...fields } = copy;
                Object.assign(loan, fields);
                if (!loan.payments) loan.payments = originalPayments;
                loan.payments.push(...added);
            }
            for (const [employee, copy] of employeeCopies) employee.updatedAt = copy.updatedAt;
            return payments.map(payment => originalByCopy.get(payment) || payment);
        }
    };
}

function applyPreparedPayrollBatch(operations, batch, { now, recordedBy }) {
    const firstPaymentId = batch.paymentRefs?.[0]?.paymentId;
    let createdCount = 0;
    let restoredCount = 0;
    const payments = [];

    for (const operation of operations) {
        if (operation.kind === 'existing') {
            payments.push(operation.payment);
            continue;
        }
        if (operation.kind === 'relink') {
            relinkPayrollPayment(operation.payment, operation, batch, firstPaymentId, now);
            payments.push(operation.payment);
            continue;
        }
        if (operation.kind === 'restore') {
            const payment = isProjectsEnabled()
                ? applyPayrollPaymentRestore(
                    operation.employee,
                    operation.loan,
                    operation.payment.id,
                    recordedBy ?? batch.recordedBy ?? null,
                    now
                )
                : restorePayment(
                    operation.employee,
                    operation.loan.id,
                    operation.payment.id,
                    recordedBy ?? batch.recordedBy ?? null,
                    now
                );
            relinkPayrollPayment(payment, operation, batch, firstPaymentId, now);
            restoredCount++;
            payments.push(payment);
            continue;
        }
        const isHeader = operation.item.paymentId === firstPaymentId;
        const paymentParams = {
            id: operation.item.paymentId,
            date: batch.paymentDate,
            amount: operation.item.amount,
            note: `Nómina ${batch.periodStart} – ${batch.periodEnd}`,
            recordedBy: recordedBy ?? batch.recordedBy ?? null,
            recordedAt: now,
            source: 'payroll',
            payrollBatchId: batch.id,
            payrollProjectId: batch.projectId || null,
            payrollClosureId: batch.closureId || null,
            payrollSupersedesClosureId: batch.supersedesClosureId || null,
            payrollPreviewFingerprint: isHeader ? batch.previewFingerprint : null,
            payrollPreviewFingerprintRef: isHeader ? null : batch.id,
            payrollIdempotencyKey: operation.item.idempotencyKey,
            payrollChargeKeys: operation.item.chargeKeys,
            payrollPeriodStart: batch.periodStart,
            payrollPeriodEnd: batch.periodEnd,
            payrollBatchCreatedAt: batch.createdAt,
            payrollBatchUndoUntil: batch.undoUntil,
            payrollBatchTotal: batch.total,
            payrollBatchEmployeeCount: batch.employeeCount,
            payrollExpectedPaymentCount: batch.paymentRefs.length,
            payrollBatchSnapshot: isHeader
                ? compactBatchSnapshot(batch)
                : null
        };
        const payment = isProjectsEnabled()
            ? applyPayrollPaymentRecord(operation.employee, operation.loan, paymentParams)
            : recordPayment(operation.employee, operation.loan.id, paymentParams);
        if (batch.supersedesClosureId) payment.payrollSupersedesClosureId = batch.supersedesClosureId;
        createdCount++;
        payments.push(payment);
    }

    return { batch, payments, createdCount, restoredCount };
}

// Only exact composite identities and available historical amounts authorize
// cancellation. A fingerprint is not a substitute for a consistent ledger.
function inspectBatchEvidence(id, linked, lineage, incoming = null) {
    const fail = reason => { throw new Error('Lote de Nómina incompleto o contradictorio: ' + reason); };
    const present = value => value !== undefined && value !== null && value !== '';
    const validId = value => (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) && text(value).trim();
    const refKey = ref => {
        if (![ref?.employeeId, ref?.loanId, ref?.paymentId].every(validId)) fail('referencia de abono inválida');
        return JSON.stringify([ref.employeeId, ref.loanId, ref.paymentId].map(text));
    };
    const entryRef = ({employee, loan, payment}) => ({employeeId: employee.id, loanId: loan.id, paymentId: payment.id});
    const amount = value => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 ||
            !Number.isSafeInteger(Math.round(value * 100)) || Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) fail('importe inválido');
        return Math.round(value * 100);
    };
    const count = value => {
        if (!Number.isSafeInteger(value) || value < 0) fail('recuento inválido');
        return value;
    };
    const add = (map, key, value) => {
        const next = (map.get(key) || 0) + value;
        if (!Number.isSafeInteger(next)) fail('importe inválido');
        map.set(key, next);
    };
    const sameMap = (a,b) => a.size === b.size && [...a].every(([k,v]) => b.get(k) === v);
    const loanKey = (employeeId, loanId) => JSON.stringify([text(employeeId),text(loanId)]);
    const headers = linked.map(e=>e.payment.payrollBatchSnapshot).filter(value=>value != null);
    let incomingAmounts = null;
    if (incoming) {
        // An explicit correction successor can change closure metadata,
        // but not the references/amounts of the same lot.
        const header = compactBatchSnapshot(incoming);
        if (incoming.id !== id) delete header.id;
        delete header.closureId;
        delete header.supersedesClosureId;
        headers.push(header);
        incomingAmounts = new Map();
        for (const item of incoming.items) {
            const k = refKey(item);
            if (incomingAmounts.has(k)) fail('identidades entrantes repetidas');
            incomingAmounts.set(k, amount(item.amount));
        }
        if (!Array.isArray(incoming.paymentRefs) ||
            incoming.paymentRefs.length !== incomingAmounts.size ||
            new Set(incoming.paymentRefs.map(refKey)).size !== incomingAmounts.size ||
            incoming.paymentRefs.some(ref => !incomingAmounts.has(refKey(ref)))) fail('referencias entrantes contradictorias');
    }
    const byKey = new Map();
    const counts = new Set(), totals = new Set(), employeeCounts = new Set();
    const meta = new Map();
    const compareMeta = (key,value) => {
        if (!present(value)) return;
        if (key === 'projectId') value = text(value);
        const v = text(value);
        if (meta.has(key) && meta.get(key) !== v) fail(key === 'closureId' ? 'El pago vinculado pertenece a otro cierre de Nómina' : 'metadatos ' + key);
        meta.set(key,v);
    };
    const perLoan = new Map(), perEmployee = new Map(), paidLines = new Map();
    let actualTotal = 0;
    for (const entry of linked) {
        const p = entry.payment;
        if (p.source !== 'payroll') fail('origen del abono');
        if (!validId(p.payrollBatchId) || text(p.payrollBatchId) !== id) fail('identificador de lote faltante o contradictorio');
        const k = refKey(entryRef(entry));
        if (byKey.has(k)) fail('identidad repetida');
        byKey.set(k,entry);
        if (present(p.payrollExpectedPaymentCount)) counts.add(count(p.payrollExpectedPaymentCount));
        if (present(p.payrollBatchTotal)) totals.add(amount(p.payrollBatchTotal));
        if (present(p.payrollBatchEmployeeCount)) employeeCounts.add(count(p.payrollBatchEmployeeCount));
        for (const [field,value] of Object.entries({closureId:p.payrollClosureId,projectId:p.payrollProjectId,periodStart:p.payrollPeriodStart,periodEnd:p.payrollPeriodEnd,supersedesClosureId:p.payrollSupersedesClosureId})) compareMeta(field,value);
        const n = amount(p.amount);
        if (!n) fail('abono sin importe');
        actualTotal += n;
        if (!Number.isSafeInteger(actualTotal)) fail('importe inválido');
        add(perLoan,loanKey(entry.employee.id,entry.loan.id),n);
        add(perEmployee,text(entry.employee.id),n);
        const employeeId = text(entry.employee.id);
        if (!paidLines.has(employeeId)) paidLines.set(employeeId, []);
        paidLines.get(employeeId).push(n);
    }
    let expected = null;
    const expectedPerLoan = [], expectedPerEmployee = [];
    // The real writer persists a JSON fingerprint containing canonical rows.
    // When that recognized format is available, it provides an additional
    // historical amount check even if previewRows have been stripped.
    const fingerprints = new Set();
    for (const value of [...linked.flatMap(({payment}) => [payment.payrollPreviewFingerprint,
        payment.payrollBatchSnapshot?.previewFingerprint]), incoming?.id === id ? incoming.previewFingerprint : null]) {
        if (value == null) continue;
        if (typeof value !== 'string') fail('huella inválida');
        if (value.trim()) fingerprints.add(value.trim());
    }
    if (fingerprints.size > 1) fail('huellas de cabeceras contradictorias');
    // The writer skips zero-deduction rows and unselected details. The same
    // selection semantics must be used for the historical evidence, but the
    // advertised deduction must still equal the sum of actual selected deductions.
    const omittedSelections = new Map();
    const collectSelected = (rows, totalField, employeeField, detailsField, label, lines) => {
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
                const key = loanKey(row[employeeField], detail.loanId);
                if (detailsField === 'loanDetails') {
                    const omitted = detail.selectedAmount == null && chargeTotal > 0 && total > 0;
                    omittedSelections.set(key, omitted && !omittedSelections.has(key) ? charges : null);
                } else if (detail.selectedAmount === 0 && chargeTotal > 0) {
                    const original = omittedSelections.get(key);
                    if (original?.length === charges.length && original.every((c, i) => sameCharge(c, charges[i]))) {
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
                add(amounts, key, n);
            }
            if (total != null && total !== selected) fail('importe de ' + label + ' contradictorio');
            if (deductions.length) lines.set(text(row[employeeField]), deductions);
        }
        return amounts;
    };
    const fingerprintLines = new Map();
    let fingerprintData;
    try { fingerprintData = JSON.parse([...fingerprints][0]); } catch { /* legacy opaque fingerprint */ }
    if (Array.isArray(fingerprintData?.rows) && fingerprintData.rows.length &&
        fingerprintData.rows.every(row => Array.isArray(row?.loanDetails))) {
        expectedPerLoan.push(collectSelected(fingerprintData.rows, 'loans', 'employeeId', 'loanDetails', 'huella', fingerprintLines));
        for (const field of ['periodStart','periodEnd']) compareMeta(field,fingerprintData[field]);
        // Recovery moves ownership but retains the exact preview of the old project.
        // Require the original header and recovery trail on every payment.
        const from = text(fingerprintData.projectId);
        const recovered = from && linked.length && linked.every(({ payment, loan }) =>
            payment.projectRecovery && text(payment.projectRecovery.originalProjectId ?? loan.projectRecovery?.originalProjectId) === from &&
            payment.payrollProjectId && payment.payrollProjectId === payment.projectId
        ) && linked.some(({ payment }) => {
            const original = payment.projectRecovery?.originalBatchSnapshot;
            return original?.id === id && original.projectId === from &&
                original.previewFingerprint === [...fingerprints][0];
        });
        if (!recovered) compareMeta('projectId', fingerprintData.projectId);
    }
    const refAmounts = new Map(), summaryLines = new Map();
    const sameLines = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
    const sorted = values => [...values].sort((a, b) => a - b);
    for (const header of headers) {
        if (typeof header !== 'object' || Array.isArray(header)) fail('cabecera inválida');
        if (header.id != null && (typeof header.id !== 'string' || (header.id.trim() && text(header.id) !== id))) fail('identificador de lote');
        for (const field of ['closureId','projectId','periodStart','periodEnd','supersedesClosureId']) compareMeta(field,header[field]);
        if (present(header.total)) totals.add(amount(header.total));
        if (present(header.employeeCount)) employeeCounts.add(count(header.employeeCount));
        if (Object.prototype.hasOwnProperty.call(header,'paymentRefs')) {
            if (!Array.isArray(header.paymentRefs)) fail('referencias de pago malformadas');
            const refs = new Map();
            for (const ref of header.paymentRefs) {
                const k = refKey(ref);
                if (refs.has(k)) fail('referencias de pago repetidas');
                refs.set(k,ref);
                if (ref.amount != null) {
                    const n = amount(ref.amount);
                    if ((refAmounts.has(k) && refAmounts.get(k) !== n) ||
                        (byKey.has(k) && n !== amount(byKey.get(k).payment.amount)) ||
                        (incomingAmounts?.has(k) && n !== incomingAmounts.get(k))) fail('importe de abono');
                    refAmounts.set(k, n);
                }
            }
            if (expected && (expected.size !== refs.size || [...expected.keys()].some(k=>!refs.has(k)))) fail('cabeceras contradictorias');
            expected = refs;
            counts.add(refs.size);
        }
        const previewLines = new Map();
        if (header.previewRows != null) {
            if (!Array.isArray(header.previewRows)) fail('vista previa malformada');
            if (header.previewRows.length) {
                expectedPerLoan.push(collectSelected(header.previewRows, '_loans', '_employeeId', '_loanDetails', 'vista previa', previewLines));
            }
        }
        if (header.employees != null) {
            if (!Array.isArray(header.employees)) fail('desglose de empleados malformado');
            if (header.employees.length) {
                const rows = new Map();
                for (const row of header.employees) {
                    if (!validId(row?.employeeId) || rows.has(text(row.employeeId))) fail('desglose de empleados contradictorio');
                    const employeeId = text(row.employeeId);
                    const paymentAmount = amount(row.paymentAmount);
                    rows.set(employeeId, paymentAmount);
                    // Compact summaries omit loan IDs. The writer preserves the
                    // order of selected loans, whereas payment refs can reorder.
                    if (row.loans === undefined) continue;
                    if (!Array.isArray(row.loans)) fail('desglose de préstamos malformado');
                    const lines = row.loans.map(loan => amount(loan?.amount));
                    const expectedLines = previewLines.get(employeeId) ?? fingerprintLines.get(employeeId);
                    if (lines.some(n => !n) || lines.reduce((sum, n) => sum + n, 0) !== paymentAmount ||
                        (expectedLines && !sameLines(lines, expectedLines))) fail('importe del desglose de préstamos');
                    const amounts = sorted(lines);
                    if (summaryLines.has(employeeId) && !sameLines(amounts, summaryLines.get(employeeId))) {
                        fail('desgloses de préstamos contradictorios');
                    }
                    summaryLines.set(employeeId, amounts);
                }
                expectedPerEmployee.push(rows);
            }
        }
    }
    if (counts.size > 1 || totals.size > 1 || employeeCounts.size > 1) fail('totales o recuentos contradictorios');
    if (expectedPerLoan.some(rows=>!sameMap(rows,expectedPerLoan[0])) ||
        expectedPerEmployee.some(rows=>!sameMap(rows,expectedPerEmployee[0]))) fail('desgloses de cabeceras contradictorios');
    if (expected && [...byKey.keys()].some(k=>!expected.has(k))) fail('abono adicional fuera de las referencias');
    const expectedCount = counts.size ? [...counts][0] : 0;
    if (byKey.size > expectedCount && expectedCount > 0) fail('cantidad de abonos excede el recuento');
    const missingPaymentCount = Math.max(0,expectedCount-byKey.size);
    const incomplete = expectedCount === 0 || missingPaymentCount > 0 || !expected?.size;
    // Missing records are distinct from contradictory amounts; compare complete
    // totals only when all referenced roots have arrived.
    if (!incomplete) {
        if (totals.size && !totals.has(actualTotal)) fail('importe total de los abonos');
        if (employeeCounts.size && !employeeCounts.has(perEmployee.size)) fail('recuento de empleados');
        if (expectedPerLoan.some(rows=>!sameMap(rows,perLoan))) fail('importe por préstamo');
        if (expectedPerEmployee.some(rows=>!sameMap(rows,perEmployee))) fail('importe por empleado');
        for (const [employeeId, lines] of summaryLines) {
            if (!sameLines(lines, sorted(paidLines.get(employeeId) || []))) fail('importe del desglose de préstamos');
        }
    }
    const leaves = [], seen = new Set();
    for (const [k,ref] of expected || []) {
        if (!byKey.has(k)) continue;
        const root = lineage.find(ref);
        if (root !== byKey.get(k)) fail('identidad del abono');
        if (text(root.payment.payrollClosureId) !== text(meta.get('closureId'))) fail('El pago vinculado pertenece a otro cierre de Nómina');
        const owners = new Set([root.employee.projectId,root.loan.projectId,root.payment.projectId,root.payment.payrollProjectId,meta.get('projectId')].map(text).filter(Boolean));
        if (owners.size > 1) fail('obra del abono contradictoria');
        for (const leaf of lineage.resolve(root)) {
            if (seen.has(leaf)) fail('referencias de abonos repetidas');
            seen.add(leaf);
            leaves.push(leaf);
        }
    }
    return {incomplete,missingPaymentCount,leaves,refs:expected ? [...expected.values()] : []};
}

export function listPayrollLoanSettlementBatches(employees, {
    periodStart = null,
    periodEnd = null,
    previewFingerprint = null,
    batchId = null
} = {}) {
    const entries = paymentEntries(employees);
    const batchHeaderFingerprints = buildBatchFingerprintMap(employees);
    const lineage = buildLoanPaymentLineage(entries);
    const grouped = groupPayrollBatchEntries(entries, batchId);

    const candidates = [...grouped.entries()].filter(([id, linked]) =>
        // An invalid secondary link alone must not invent a new history entry.
        linked.some(({ payment }) => !text(payment.payrollBatchId) || text(payment.payrollBatchId) === id)
    ).map(([id, linked]) => {
        // Contradictory records invalidate the evidence, but cannot replace a
        // genuine payroll header or hide it by changing its displayed period.
        const roots = linked.filter(({payment}) => payment.source === 'payroll' && text(payment.payrollBatchId) === id);
        const snapshotEntry = roots.find(({payment}) => payment.payrollBatchSnapshot);
        const header = snapshotEntry?.payment.payrollBatchSnapshot;
        const metadata = (snapshotEntry || roots[0] || linked[0]).payment;
        const fingerprintConflict = linked.some(({ payment }) => hasPayrollFingerprintConflict(payment, batchHeaderFingerprints))
            ? 'La huella de Nómina del lote es contradictoria' : null;
        const snapshot = header ? clone(header) : {
            id,
            projectId: snapshotEntry?.payment.payrollProjectId || metadata.payrollProjectId || null,
            closureId: text(metadata.payrollClosureId) || null,
            supersedesClosureId: text(metadata.payrollSupersedesClosureId) || null,
            source: 'payroll',
            periodStart: text(metadata.payrollPeriodStart),
            periodEnd: text(metadata.payrollPeriodEnd),
            previewFingerprint: resolvePaymentPreviewFingerprint(metadata, batchHeaderFingerprints),
            createdAt: Number(metadata.payrollBatchCreatedAt || metadata.recordedAt || 0),
            undoUntil: Number(metadata.payrollBatchUndoUntil || 0),
            total: money(metadata.payrollBatchTotal),
            employeeCount: Number(metadata.payrollBatchEmployeeCount || 0),
            employees: [],
            items: [],
            paymentRefs: [],
            previewRows: null
        };
        let lineageConflict = null;
        let evidence = {incomplete:true,missingPaymentCount:0,leaves:[],refs:[]};
        try {
            evidence = inspectBatchEvidence(id, linked, lineage);
        } catch (error) {
            lineageConflict = error.message;
        }
        const {leaves,missingPaymentCount} = evidence;
        const incomplete = evidence.incomplete || !!lineageConflict || !!fingerprintConflict;
        const voided = !incomplete && leaves.length > 0 &&
            leaves.every(({ payment }) => payment.voided === true);
        const voidedPayment = voided
            ? leaves.map(entry => entry.payment)
                .sort((left, right) => Number(right.voidedAt || 0) - Number(left.voidedAt || 0))[0]
            : null;
        return {
            ...snapshot,
            id,
            paymentRefs: evidence.refs,
            projectId: snapshot.projectId || metadata.payrollProjectId || null,
            incomplete,
            ...(lineageConflict ? { lineageConflict } : {}),
            ...(fingerprintConflict ? { fingerprintConflict, previewFingerprint: '' } : {}),
            missingPaymentCount,
            voided,
            voidedAt: voidedPayment ? Number(voidedPayment.voidedAt || voidedPayment.updatedAt || 0) : null,
            voidedBy: voidedPayment?.voidedBy ?? null
        };
    })
        .filter(batch => !batchId || text(batch.id) === text(batchId))
        .filter(batch => !periodStart || text(batch.periodStart) === text(periodStart))
        .filter(batch => !periodEnd || text(batch.periodEnd) === text(periodEnd))
        .filter(batch => !previewFingerprint || batch.previewFingerprint === previewFingerprint)
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    return candidates;
}

export function findPayrollLoanSettlementBatch(employees, filters = {}) {
    return listPayrollLoanSettlementBatches(employees, filters)[0] || null;
}

export function getClosedPayrollPreviewRows(employees, periodStart, periodEnd) {
    const batch = findPayrollLoanSettlementBatch(employees, { periodStart, periodEnd });
    if (!batch || batch.voided || batch.incomplete || !Array.isArray(batch.previewRows)) return null;
    return clone(batch.previewRows);
}

export function undoPayrollLoanSettlementBatch(employees, batchId, {
    now = Date.now(),
    voidedBy = null,
    expectedClosure = null
} = {}) {
    const batch = findPayrollLoanSettlementBatch(employees, { batchId });
    if (!batch) throw new Error('No se encontró el lote de pagos');
    if (isProjectsEnabled() && !batch?.projectId) {
        assertTandaBBlockedWhenScoped('PayrollLoanSettlement.undoPayrollLoanSettlementBatch');
    }
    if (batch.incomplete) {
        throw new Error(batch.lineageConflict || batch.fingerprintConflict || 'El lote está incompleto y todavía se está sincronizando');
    }
    if (batch.voided) {
        throw new Error('El lote ya fue anulado y no se puede deshacer nuevamente');
    }
    if (expectedClosure) {
        const key = ref => JSON.stringify([ref.employeeId, ref.loanId, ref.paymentId].map(text));
        const refs = new Set(batch.paymentRefs.map(key));
        if ((batch.closureId && text(batch.closureId) !== text(expectedClosure.id)) ||
            !Array.isArray(expectedClosure.paymentRefs) || expectedClosure.paymentRefs.length !== refs.size ||
            !expectedClosure.paymentRefs.every(ref => ref && refs.delete(key(ref)))) {
            throw new Error('El cierre y las referencias de sus abonos no coinciden con el lote de Nómina');
        }
    }
    const canonicalOwner = batch.projectId ? canonicalProjectId(batch.projectId) : null;
    const operationScope = (isProjectsEnabled() && canonicalOwner)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: canonicalOwner }
        : null;
    const scopedEmployees = operationScope
        ? (employees || []).filter(e => entityInScope(e, operationScope))
        : (employees || []);
    const entries = paymentEntries(scopedEmployees);
    const lineage = buildLoanPaymentLineage(entries);
    const targets = [];
    const toVoidByLoan = new Map();
    const seen = new Set();
    // Preflight the entire graph, even branches that are already voided, before
    // mutating a single payment. The same leaf must never be counted twice.
    for (const ref of (batch.paymentRefs || [])) {
        const target = lineage.find(ref);
        if (text(target.payment.payrollClosureId) !== text(batch.closureId) ||
            text(target.payment.payrollBatchId) !== text(batch.id)) {
            throw new Error('El pago vinculado pertenece a otro cierre de Nómina');
        }
        for (const leaf of lineage.resolve(target)) {
            if (seen.has(leaf)) throw new Error('Hay referencias de abonos repetidas.');
            if (!leaf.payment.voided && (leaf.payment.adjustedBy || leaf.loan.payments.some(p =>
                !p.voided && p.adjustment && text(p.adjustment.ofId) === text(leaf.payment.id)))) {
                throw new Error('El abono ya tiene un ajuste. Revisa el ajuste antes de anular la Nómina.');
            }
            if (!leaf.payment.voided && leaf.loan.consolidatedIntoLoanId != null) {
                throw new Error('El abono forma parte de otra consolidación. Revisa esa consolidación antes de anularlo.');
            }
            if (!leaf.payment.voided && (leaf.loan.closure || leaf.loan.status === LOAN_STATUS.WRITTEN_OFF ||
                (leaf.loan.status === LOAN_STATUS.PAID && getBalance(leaf.loan) > 0.01))) {
                throw new Error('El préstamo tiene un cierre posterior. Revisa el cierre antes de anular la Nómina.');
            }
            // A replacement fixes the principal net of the payments already
            // received. Voiding one of them cannot change that agreed balance.
            if (!leaf.payment.voided) {
                const toVoid = money((toVoidByLoan.get(leaf.loan) || 0) + leaf.payment.amount);
                toVoidByLoan.set(leaf.loan, toVoid);
                if ((leaf.loan.refinancings || []).some(event =>
                    !event.voided && event.replacementTerms?.paidAmountAtReplacement > 0 &&
                    (!(leaf.payment.recordedAt > (event.createdAt ?? event.effectiveAt)) ||
                        money(getPaidAmount(leaf.loan) - toVoid) < event.replacementTerms.paidAmountAtReplacement))) {
                    throw new Error('Un refinanciamiento ya incluye este abono. Revísalo antes de anular la Nómina.');
                }
            }
            if (leaf.employee.loans.filter(l => text(l.id) === text(leaf.loan.id)).length !== 1) {
                throw new Error('Hay préstamos repetidos en la Nómina');
            }
            seen.add(leaf);
            targets.push(leaf);
        }
    }
    if (!targets.length) throw new Error('El lote está incompleto y no se puede deshacer de forma segura');
    let voidedCount = 0;
    for (const { employee, loan, payment } of targets) {
        if (payment.voided) continue;
        if (isProjectsEnabled()) {
            applyPayrollPaymentVoid(employee, loan, payment.id, voidedBy, now);
        } else {
            voidPayment(employee, loan.id, payment.id, voidedBy);
        }
        voidedCount++;
    }
    return { batch: { ...batch, voided: true }, voidedCount };
}

export default {
    buildPayrollPreviewFingerprint,
    confirmPayrollPaid,
    getPayrollLoanSettlementGate,
    buildPayrollLoanSettlementBatch,
    activatePayrollLoanSettlementBatch,
    applyPayrollLoanSettlementBatch,
    listPayrollLoanSettlementBatches,
    findPayrollLoanSettlementBatch,
    getClosedPayrollPreviewRows,
    undoPayrollLoanSettlementBatch
};
