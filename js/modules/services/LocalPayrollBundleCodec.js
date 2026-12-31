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
function nativePrototype(value, name) {
    const prototype = Object.getPrototypeOf(value);
    if (!prototype) return false;
    const ctor = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
    // Cross-realm native prototypes are allowed; custom array subclasses,
    // spoofed plain prototypes and inherited toJSON never authorize packing.
    return typeof ctor === 'function' && /\[native code\]/.test(Function.prototype.toString.call(ctor)) &&
        Object.getOwnPropertyDescriptor(ctor, 'name')?.value === name &&
        Object.getOwnPropertyDescriptor(ctor, 'prototype')?.value === prototype;
}

// IndexedDB may store Date, BigInt, undefined, sparse arrays and cyclic
// graphs. The portable codec has JSON semantics; such rows MUST remain raw.
function isExactJson(value, seen = new Set(), depth = 0) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0);
    if (typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) return false;
    const array = Array.isArray(value);
    if (!nativePrototype(value, array ? 'Array' : 'Object') || 'toJSON' in value) return false;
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

function hasPackedRef(value) {
    const pending = [value], seen = new Set();
    while (pending.length) {
        const next = pending.pop();
        if (!next || typeof next !== 'object' || seen.has(next)) continue;
        if (own(next, REF_KEY)) return true;
        seen.add(next);
        const enqueue = child => { if (child && typeof child === 'object') pending.push(child); };
        // Intrinsic brand checks cover cross-realm structured-cloned Map/Set
        // without evaluating a potentially customized Symbol.toStringTag.
        if (!Array.isArray(next) && !nativePrototype(next, 'Object')) {
            try { Map.prototype.forEach.call(next, (value, key) => { enqueue(key); enqueue(value); }); } catch (_) { /* not a Map */ }
            try { Set.prototype.forEach.call(next, enqueue); } catch (_) { /* not a Set */ }
        }
        // Error.cause is preserved as a non-enumerable own property by
        // structured clone. Read own DATA descriptors, never execute getters.
        const binary = ArrayBuffer.isView(next);
        for (const key of Reflect.ownKeys(next)) {
            // A typed view's numeric indices contain primitives, not refs.
            if (binary && typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key)) continue;
            const descriptor = Object.getOwnPropertyDescriptor(next, key);
            if (descriptor && own(descriptor, 'value')) enqueue(descriptor.value);
        }
    }
    return false;
}

// Compare verified JSON-safe structures without invoking serialization hooks.
function exactValue(left, right) {
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
        Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left), other = Object.keys(right);
    return keys.length === other.length && keys.every((key, i) =>
        key === other[i] && exactValue(left[key], right[key]));
}

const payloadOf = row => ({ data: {
    scope: {
        ownerUid: row.ownerUid, projectId: row.projectId, closureId: row.closureId, schemaVersion: row.schemaVersion,
        key: row.key, revision: row.revision, ts: row.ts, status: row.status
    },
    closure: row.closure, employees: row.employees
} });

function eligible(row, uid) {
    return row?.kind === TYPE && typeof uid === 'string' && !!uid && row.ownerUid === uid &&
        typeof row.key === 'string' && !!row.key && typeof row.revision === 'string' && !!row.revision &&
        Number.isSafeInteger(row.ts) && row.ts > 0 && ['pending', 'dead'].includes(row.status) &&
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
    if (row == null) return row; // IDB get() can have no record
    if (!record(row) || !nativePrototype(row, 'Object')) throw invalid();
    if (!own(row, LOCAL_BUNDLE_POOL)) {
        // A lost pool plus altered kind must not leak a storage ref via a
        // different sync guard. Inspect all fields, not just bundle kinds.
        try { if (hasPackedRef(row)) throw invalid(); } catch (_) { throw invalid(); }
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
        if (!eligible(canonical, row.ownerUid) || hasPackedRef(canonical)) throw invalid();
        return canonical;
    } catch (_) { throw invalid(); }
}

/** Opt-in candidate for a V24 database only; caller owns schema/activation.
 * A JSON envelope is reused, then flattened into the same row to retain
 * indexed and structural fields. No changes if record is ineligible/unsaved. */
export function packLocalPayrollBundle(row, { enabled = false, ownerUid = null, minimumPayloadBytes = 0 } = {}) {
    const canonical = unpackLocalPayrollBundle(row);
    if (!enabled || !Number.isSafeInteger(minimumPayloadBytes) || minimumPayloadBytes < 0 ||
        !eligible(canonical, ownerUid) || !isExactJson(payloadOf(canonical))) return canonical;
    const payload = payloadOf(canonical);
    const serialized = JSON.stringify(payload);
    if (minimumPayloadBytes > 0 && new TextEncoder().encode(serialized).length < minimumPayloadBytes) return canonical;
    const text = encodePortableBackup(serialized);
    if (!text) return canonical;
    const { payload: packed, ...metadata } = JSON.parse(text);
    const candidate = {
        ...canonical, closure: packed.data.closure, employees: packed.data.employees,
        [LOCAL_BUNDLE_POOL]: metadata
    };
    // Measure the physical JSON representation of the payload plus metadata,
    // not the transport envelope or non-JSON routing metadata.
    const stored = { ...payloadOf(candidate), [LOCAL_BUNDLE_POOL]: metadata };
    if (utf8(stored) >= utf8(payload)) return canonical;
    // Only a newly generated candidate may fall back to the unchanged row.
    // An already-persisted corrupt record was rejected by the initial decode.
    try {
        return exactValue(payload, payloadOf(unpackLocalPayrollBundle(candidate))) ? candidate : canonical;
    } catch (_) { return canonical; }
}

/** A metadata-only view for the synthetic pilot. Cache exact physical JSON,
 * never a digest or a decoded financial record. Changed/malformed physical
 * rows re-run the authoritative decoder; no cache is used by actual writes
 * or flush. Bounds count UTF-16 characters conservatively (up to 2 bytes).
 */
export function createBundleMetadataView({ maxChars = 4 * 1024 * 1024, maxEntries = 64 } = {}) {
    const cache = new Set();
    let chars = 0, identity = null, hits = 0;
    const clear = () => { cache.clear(); chars = 0; identity = null; };
    const project = row => {
        const { key, ownerUid, projectId, closureId, schemaVersion, kind, status, revision, ts,
            operationId, entity, id, retryAt, nextRetryAt } = row;
        return { key, ownerUid, projectId, closureId, schemaVersion, kind, status, revision, ts,
            operationId, entity, id, retryAt, nextRetryAt };
    };
    return {
        clear,
        stats: () => ({ hits, entries: cache.size, chars }),
        read(row, context, ownerUid) {
            if (!context || identity !== context) { clear(); identity = context; }
            // Legacy/raw rows follow the full decoder, preserving every field
            // (notably protected employee IDs for entities coalescing).
            if (!row || !own(row, LOCAL_BUNDLE_POOL)) return unpackLocalPayrollBundle(row);
            // A string can identify a physical row only under exact JSON semantics.
            const serialized = context && ownerUid && row.ownerUid === ownerUid && isExactJson(row) ? JSON.stringify(row) : null;
            if (serialized && cache.has(serialized)) { hits++; return project(row); }
            const canonical = unpackLocalPayrollBundle(row);
            if (serialized && serialized.length <= maxChars && maxEntries > 0) {
                while (cache.size >= maxEntries || chars + serialized.length > maxChars) {
                    const oldest = cache.values().next().value;
                    if (oldest === undefined) break;
                    cache.delete(oldest); chars -= oldest.length;
                }
                cache.add(serialized); chars += serialized.length;
            }
            return project(canonical);
        }
    };
}
