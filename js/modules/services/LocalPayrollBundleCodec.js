/**
 * Record-local IndexedDB encoding for payrollClosureBundle only.
 * All references and exact strings live in THIS row; every external reader
 * must get the ordinary row. Index fields and payload object geometry remain.
 * No domain fingerprintRef changes, shared pool, GC or historical migration.
 */
import { encodePortableBackup, decodePortableBackup } from './PortableBackupCodec.js';

export const LOCAL_BUNDLE_POOL = '_saLocalPayrollBundlePoolV1';
const REF_KEY = '$saFingerprintRef';
const TYPE = 'payrollClosureBundle';
const MAX_DEPTH = 90;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const invalid = () => Object.assign(new Error('El paquete local de nómina está dañado. No se confirmó su envío.'), {
    code: 'local-payroll-bundle-invalid'
});
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const utf8 = value => new TextEncoder().encode(JSON.stringify(value)).length;
const plainObject = value => {
    const prototype = Object.getPrototypeOf(value);
    // Structured clones can come from a different JS realm.
    return prototype !== null && Object.getPrototypeOf(prototype) === null &&
        Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value?.name === 'Object';
};

// IndexedDB may store Date, BigInt, undefined, sparse arrays and cyclic
// graphs. The portable codec has JSON semantics; such rows MUST remain raw.
function isExactJson(value, seen = new Set(), depth = 0) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0);
    if (typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) return false;
    const array = Array.isArray(value);
    if (!array && !plainObject(value)) return false;
    if (Object.getOwnPropertySymbols(value).length || (array && Object.keys(value).length !== value.length)) return false;
    const keys = Object.keys(value);
    if (Object.getOwnPropertyNames(value).length !== keys.length + (array ? 1 : 0)) return false;
    seen.add(value);
    return keys.every((key, i) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return (!array || key === String(i)) && own(descriptor, 'value') &&
            isExactJson(descriptor.value, seen, depth + 1);
    });
}

function hasPackedRef(value, depth = 0, stack = new Set()) {
    if (!value || typeof value !== 'object') return false;
    if (depth > MAX_DEPTH || stack.has(value)) return false; // raw non-JSON data stays raw
    if (own(value, REF_KEY)) return true;
    stack.add(value);
    const found = Object.values(value).some(child => hasPackedRef(child, depth + 1, stack));
    stack.delete(value);
    return found;
}

const payloadOf = row => ({ data: {
    scope: { ownerUid: row.ownerUid, projectId: row.projectId, closureId: row.closureId, schemaVersion: row.schemaVersion },
    closure: row.closure, employees: row.employees
} });

function eligible(row, uid) {
    return row?.kind === TYPE && typeof uid === 'string' && !!uid && row.ownerUid === uid &&
        typeof row.projectId === 'string' && !!row.projectId && row.projectId.trim() === row.projectId &&
        !row.projectId.startsWith('legacy-unresolved:') &&
        typeof row.closureId === 'string' && row.closureId === row.closure?.id &&
        Number.isSafeInteger(row.schemaVersion) && row.schemaVersion >= 2 &&
        row.closure?.projectId === row.projectId && Array.isArray(row.employees) &&
        row.employees.every(employee => employee?.projectId === row.projectId) &&
        record(row.closure);
}

/** Always decode protected rows, even with packing disabled. A missing pool
 * with references is corruption, not a legacy row or an empty queue. */
export function unpackLocalPayrollBundle(row) {
    if (!record(row)) return row;
    if (!own(row, LOCAL_BUNDLE_POOL)) {
        if (row.kind === TYPE && (hasPackedRef(row.closure) || hasPackedRef(row.employees))) throw invalid();
        return row;
    }
    if (row.kind !== TYPE || !record(row[LOCAL_BUNDLE_POOL])) throw invalid();
    const metadata = row[LOCAL_BUNDLE_POOL];
    if (own(metadata, 'payload') || !isExactJson(metadata) || !isExactJson(payloadOf(row))) throw invalid();
    try {
        const decoded = decodePortableBackup({ ...metadata, payload: payloadOf(row) });
        if (decoded === undefined || !record(decoded.data?.closure) || !Array.isArray(decoded.data?.employees) ||
            hasPackedRef(decoded.data)) throw invalid();
        const { [LOCAL_BUNDLE_POOL]: ignored, ...rest } = row;
        const canonical = { ...rest, closure: decoded.data.closure, employees: decoded.data.employees };
        if (!eligible(canonical, row.ownerUid)) throw invalid();
        return canonical;
    } catch (_) { throw invalid(); }
}

/** Opt-in candidate for a V24 database only; caller owns schema/activation.
 * A JSON envelope is reused, then flattened into the same row to retain
 * indexed and structural fields. No changes if record is ineligible/unsaved. */
export function packLocalPayrollBundle(row, { enabled = false, ownerUid = null } = {}) {
    const canonical = unpackLocalPayrollBundle(row);
    if (!enabled || !eligible(canonical, ownerUid) || !isExactJson(payloadOf(canonical))) return canonical;
    const payload = payloadOf(canonical);
    const text = encodePortableBackup(JSON.stringify(payload));
    if (!text) return canonical;
    const { payload: packed, ...metadata } = JSON.parse(text);
    const candidate = {
        ...canonical, closure: packed.data.closure, employees: packed.data.employees,
        [LOCAL_BUNDLE_POOL]: metadata
    };
    // Measure the physical JSON representation of the payload plus metadata,
    // not the transport envelope or non-JSON routing metadata.
    const stored = { ...payloadOf(candidate), [LOCAL_BUNDLE_POOL]: metadata };
    return utf8(stored) < utf8(payload) ? candidate : canonical;
}
