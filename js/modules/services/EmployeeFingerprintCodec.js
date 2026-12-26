/**
 * Lossless cloud-only packing for oversized employee documents. A canonical
 * payroll preview is stored once per employee document, not once per payment.
 * References and their pool travel in the SAME atomic document. Domain objects,
 * IndexedDB, backups and the payroll identity comparisons remain unchanged.
 *
 * This is the first, deliberately self-contained fix for #527. Cross-employee
 * deduplication would require a separately versioned shared store and rollout.
 */
import { estimatePayrollClosureBytes } from '../features/payroll/PayrollClosureSize.js';

export const EMPLOYEE_FINGERPRINT_POOL = '_saPayrollFingerprintPoolV1';
export const EMPLOYEE_PACKING_REVISION = '_saPayrollPackingRevisionV2';
export function isPackingProtected(employee) {
    return !!employee && (Object.prototype.hasOwnProperty.call(employee, EMPLOYEE_FINGERPRINT_POOL) ||
        Object.prototype.hasOwnProperty.call(employee, EMPLOYEE_PACKING_REVISION));
}
export function employeePackingRevision(employee) {
    const revision = employee && Object.prototype.hasOwnProperty.call(employee, EMPLOYEE_PACKING_REVISION)
        ? employee[EMPLOYEE_PACKING_REVISION] : 0;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
        throw invalidReference();
    }
    return revision;
}
const REF_SUFFIX = 'RefV1';
export const MAX_EMPLOYEE_PACKED_BYTES = 850 * 1024;
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function poolEntries(pool) {
    if (!Array.isArray(pool)) throw invalidReference();
    const entries = new Map();
    for (const entry of pool) {
        if (!entry || typeof entry.id !== 'string' || !entry.id ||
            typeof entry.fingerprint !== 'string' || !entry.fingerprint ||
            entries.has(entry.id)) throw invalidReference();
        entries.set(entry.id, entry.fingerprint);
    }
    return entries;
}

function invalidReference() {
    return Object.assign(new Error('No se pudo recuperar la huella de nómina del empleado. No se guardaron cambios.'), {
        code: 'employee-fingerprint-invalid'
    });
}

function visitFingerprints(employee, transform) {
    if (!Array.isArray(employee?.loans)) return employee;
    return {
        ...employee,
        loans: employee.loans.map(loan => {
            if (!Array.isArray(loan?.payments)) return loan;
            return {
                ...loan,
                payments: loan.payments.map(payment => {
                    if (!payment || typeof payment !== 'object') return payment;
                    const next = transform(payment, 'payrollPreviewFingerprint');
                    const header = next.payrollBatchSnapshot;
                    if (!header || typeof header !== 'object' || Array.isArray(header)) return next;
                    return { ...next, payrollBatchSnapshot: transform(header, 'previewFingerprint') };
                })
            };
        })
    };
}

/** Fail closed on an absent/invalid reference, including mixed raw + ref. */
export function unpackEmployeeFingerprints(employee) {
    if (!employee || typeof employee !== 'object') return employee;
    employeePackingRevision(employee);
    const poolExists = has(employee, EMPLOYEE_FINGERPRINT_POOL);
    const pool = poolExists ? poolEntries(employee[EMPLOYEE_FINGERPRINT_POOL]) : new Map();
    const unpacked = visitFingerprints(employee, (object, key) => {
        const refKey = key + REF_SUFFIX;
        if (!has(object, refKey)) return object;
        const reference = object[refKey];
        if (typeof reference !== 'string' || !pool.has(reference) || has(object, key)) throw invalidReference();
        const { [refKey]: ignored, ...rest } = object;
        return { ...rest, [key]: pool.get(reference) };
    });
    if (!isPackingProtected(unpacked)) return unpacked;
    const {
        [EMPLOYEE_FINGERPRINT_POOL]: ignored,
        [EMPLOYEE_PACKING_REVISION]: ignoredRevision,
        ...rest
    } = unpacked;
    return rest;
}

/**
 * Only duplicate exact strings; no hashes, lossy truncation or change in
 * payroll identity. An ordinary document remains in the original format.
 */
export function packEmployeeFingerprints(employee, {
    enabled = false, limit = MAX_EMPLOYEE_PACKED_BYTES, previous = employee,
    makeId = () => globalThis.crypto.randomUUID()
} = {}) {
    const canonical = unpackEmployeeFingerprints(employee);
    if (!enabled || estimatePayrollClosureBytes(canonical) <= limit) return canonical;
    const counts = new Map();
    visitFingerprints(canonical, (object, key) => {
        const value = object[key];
        if (typeof value === 'string' && value) counts.set(value, (counts.get(value) || 0) + 1);
        return object;
    });
    // Opaque, never reused IDs avoid interpreting a stale reference against a
    // different pool position after a newer save. Exact strings, not hashes,
    // are the keys used for reuse and deduplication.
    const previousEntries = previous?.[EMPLOYEE_FINGERPRINT_POOL] === undefined
        ? new Map() : poolEntries(previous[EMPLOYEE_FINGERPRINT_POOL]);
    const previousRefs = new Map([...previousEntries].map(([id, fingerprint]) => [fingerprint, id]));
    const usedIds = new Set(previousEntries.keys());
    const pool = [...counts].filter(([, count]) => count > 1).map(([fingerprint]) => {
        const reused = previousRefs.get(fingerprint);
        const id = reused || makeId();
        if (typeof id !== 'string' || !id || (!reused && usedIds.has(id))) throw invalidReference();
        usedIds.add(id);
        return { id, fingerprint };
    });
    const refs = new Map(pool.map(({ id, fingerprint }) => [fingerprint, id]));
    const encoded = visitFingerprints(canonical, (object, key) => {
        if (!refs.has(object[key])) return object;
        const { [key]: ignored, ...rest } = object;
        return { ...rest, [key + REF_SUFFIX]: refs.get(object[key]) };
    });
    const packed = pool.length ? { ...encoded, [EMPLOYEE_FINGERPRINT_POOL]: pool } : canonical;
    if (estimatePayrollClosureBytes(packed) > limit) {
        throw Object.assign(new Error('El documento del empleado sigue siendo demasiado grande. El guardado queda pendiente; no se eliminaron datos.'), {
            code: 'employee-document-too-large'
        });
    }
    return packed;
}

/** Account + device opt-in only. Old clients cannot decode the new layout. */
const activationKey = 'sa.devMode.employeeFingerprintPacking.v1';
export function isEmployeeFingerprintPackingEnabled(uid, storage = undefined) {
    try {
        const local = storage ?? globalThis.localStorage;
        return typeof uid === 'string' && uid.length > 0 &&
            local?.getItem('sa.devMode.v1') === '1' && local?.getItem(activationKey) === uid;
    } catch (_) { return false; }
}
export function setEmployeeFingerprintPackingEnabled(uid, enabled, storage = undefined) {
    try {
        const local = storage ?? globalThis.localStorage;
        if (enabled && uid && local?.getItem('sa.devMode.v1') === '1') local?.setItem(activationKey, uid);
        else local?.removeItem(activationKey);
    } catch (_) { /* fail closed */ }
    return isEmployeeFingerprintPackingEnabled(uid, storage);
}
