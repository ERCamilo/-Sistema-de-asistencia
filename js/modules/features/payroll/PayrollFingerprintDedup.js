/**
 * 🗜️ PayrollFingerprintDedup.js (Issue #527 Parte B)
 *
 * Deduplica el campo `payrollPreviewFingerprint` dentro de los abonos de
 * nómina (`source === 'payroll'`), siguiendo el mismo patrón que ya usa
 * `payrollBatchSnapshot` en `PayrollLoanSettlement.js`:
 *
 * - Solo el abono cabecera del lote conserva la cadena canónica completa.
 * - Los abonos hermanos guardan `payrollPreviewFingerprintRef: batchId`
 *   y `payrollPreviewFingerprint: null`.
 * - 100% reversible (`hydratePayrollFingerprintsInEmployees`), idempotente y
 *   sin pérdida: nunca sustituye por un hash corto ni elimina una copia si
 *   no existe un cabecera con el mismo contenido exacto.
 */

function text(value) {
    return value == null ? '' : String(value).trim();
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function fingerprintEvidence(payment) {
    const batchId = text(payment?.payrollBatchId);
    const direct = text(payment?.payrollPreviewFingerprint);
    const snapshot = payment?.payrollBatchSnapshot;
    const fromSnap = text(snapshot?.previewFingerprint);
    const ref = text(payment?.payrollPreviewFingerprintRef);
    const snapshotId = text(snapshot?.id);
    const invalidValue = value => value != null && typeof value !== 'string';
    const conflict = invalidValue(payment?.payrollPreviewFingerprint)
        || invalidValue(payment?.payrollPreviewFingerprintRef)
        || invalidValue(snapshot?.previewFingerprint)
        || invalidValue(snapshot?.id)
        || (snapshot != null && (typeof snapshot !== 'object' || Array.isArray(snapshot)))
        || (!!ref && ref !== batchId)
        || (!!snapshotId && snapshotId !== batchId)
        || (!!direct && !!fromSnap && direct !== fromSnap);
    return { batchId, value: direct || fromSnap, conflict };
}

function getHeaderFingerprint(payment) {
    const evidence = fingerprintEvidence(payment);
    return evidence.conflict ? '' : evidence.value;
}

function collectPayrollPaymentEntries(employees = []) {
    const entries = [];
    for (const emp of (Array.isArray(employees) ? employees : [])) {
        for (const loan of (Array.isArray(emp?.loans) ? emp.loans : [])) {
            for (const payment of (Array.isArray(loan?.payments) ? loan.payments : [])) {
                if (payment && payment.source === 'payroll' && text(payment.payrollBatchId)) {
                    entries.push({ emp, loan, payment, batchId: text(payment.payrollBatchId) });
                }
            }
        }
    }
    return entries;
}

/**
 * Resuelve la huella canónica exacta de un abono de nómina, tanto si la lleva
 * embebida (legacy / cabecera) como si referencia al cabecera del lote.
 */
export function hasPayrollFingerprintConflict(payment, batchHeaderFingerprints = new Map()) {
    const evidence = fingerprintEvidence(payment);
    return evidence.conflict || batchHeaderFingerprints.get(evidence.batchId) === null;
}

export function resolvePaymentPreviewFingerprint(payment, batchHeaderFingerprints = new Map()) {
    const evidence = fingerprintEvidence(payment);
    if (!evidence.batchId || hasPayrollFingerprintConflict(payment, batchHeaderFingerprints)) return '';
    return evidence.value || text(batchHeaderFingerprints.get(evidence.batchId));
}

/**
 * Construye el mapa `batchId -> previewFingerprint` desde todos los abonos
 * que conservan la copia canónica.
 */
export function buildBatchFingerprintMap(employees = []) {
    const map = new Map();
    for (const { payment, batchId } of collectPayrollPaymentEntries(employees)) {
        const evidence = fingerprintEvidence(payment);
        // null is a permanent conflict marker for the whole batch.
        // Incomplete evidence is not a conflict; contradictory evidence is.
        if (map.get(batchId) === null) continue;
        if (evidence.conflict || (evidence.value && map.has(batchId) && map.get(batchId) !== evidence.value)) {
            map.set(batchId, null);
        } else if (evidence.value) {
            map.set(batchId, evidence.value);
        }
    }
    return map;
}

/**
 * Deduplica de forma segura e idempotente `payrollPreviewFingerprint` dentro de
 * una lista de empleados. No muta la entrada: devuelve una copia y métricas.
 */
export function deduplicatePayrollFingerprintsInEmployees(employees = []) {
    const cloned = clone(Array.isArray(employees) ? employees : []);
    const entries = collectPayrollPaymentEntries(cloned);
    const headerMap = buildBatchFingerprintMap(cloned);
    const byBatch = new Map();
    for (const entry of entries) {
        if (!byBatch.has(entry.batchId)) byBatch.set(entry.batchId, []);
        byBatch.get(entry.batchId).push(entry);
    }

    let deduplicatedCount = 0;
    let savedBytes = 0;
    const batchesTouched = new Set();

    for (const [batchId, group] of byBatch.entries()) {
        if (group.length <= 1 || headerMap.get(batchId) === null) continue;

        // Elegir cabecera: preferir el pago con `payrollBatchSnapshot` y huella exacta.
        const header = group.find((e) => e.payment.payrollBatchSnapshot && getHeaderFingerprint(e.payment))
            || group.find((e) => getHeaderFingerprint(e.payment));
        if (!header) continue;

        const canonicalFp = getHeaderFingerprint(header.payment);
        if (!canonicalFp) continue;

        // Garantizar que el cabecera conserve `payrollPreviewFingerprint` directo.
        if (!text(header.payment.payrollPreviewFingerprint)) {
            header.payment.payrollPreviewFingerprint = canonicalFp;
        }

        for (const entry of group) {
            if (entry === header) continue;
            const currentFp = text(entry.payment.payrollPreviewFingerprint);
            if (!currentFp) {
                if (!text(entry.payment.payrollPreviewFingerprintRef)) {
                    entry.payment.payrollPreviewFingerprintRef = batchId;
                }
                continue;
            }
            // Seguridad estricta: jamás borrar si el contenido difiere del cabecera.
            if (currentFp !== canonicalFp) continue;

            savedBytes += JSON.stringify(currentFp).length;
            entry.payment.payrollPreviewFingerprint = null;
            entry.payment.payrollPreviewFingerprintRef = batchId;
            deduplicatedCount += 1;
            batchesTouched.add(batchId);
        }
    }

    return {
        employees: cloned,
        deduplicatedCount,
        savedBytes,
        batchesTouched: batchesTouched.size
    };
}

/**
 * Operación inversa exacta de `deduplicatePayrollFingerprintsInEmployees`.
 * Restaura `payrollPreviewFingerprint` en cada abono hermano a partir de su
 * cabecera del lote.
 */
export function hydratePayrollFingerprintsInEmployees(employees = []) {
    const cloned = clone(Array.isArray(employees) ? employees : []);
    const headerMap = buildBatchFingerprintMap(cloned);
    let hydratedCount = 0;

    for (const { payment } of collectPayrollPaymentEntries(cloned)) {
        if (text(payment.payrollPreviewFingerprint)) continue;
        const fp = resolvePaymentPreviewFingerprint(payment, headerMap);
        if (!fp) continue;
        payment.payrollPreviewFingerprint = fp;
        hydratedCount += 1;
    }

    return {
        employees: cloned,
        hydratedCount
    };
}

export default {
    resolvePaymentPreviewFingerprint,
    hasPayrollFingerprintConflict,
    buildBatchFingerprintMap,
    deduplicatePayrollFingerprintsInEmployees,
    hydratePayrollFingerprintsInEmployees
};
