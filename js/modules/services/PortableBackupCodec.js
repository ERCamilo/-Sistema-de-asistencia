/**
 * Portable backup format only. The canonical payroll strings are never
 * shortened or replaced by hashes in the application or durable stores.
 * The envelope intentionally has no top-level "data"/legacy table property:
 * old SA versions reject it before restoring anything.
 */
import { DEFAULT_MAX_DECOMPRESSED_BYTES } from './SnapshotCodec.js';

export const PORTABLE_BACKUP_ENCODING = 'sa-payroll-fingerprint-pool-v1';
const ENCODING_KEY = 'saBackupEncoding';
const REF_KEY = '$saFingerprintRef';
const FIELDS = new Set(['fingerprint', 'previewFingerprint', 'payrollPreviewFingerprint', 'sourceFingerprint']);
const MIN_LENGTH = 128;
const MAX_DEPTH = 100;
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bytes = value => new TextEncoder().encode(value);
const jsonBytes = value => bytes(JSON.stringify(value)).length;
const invalid = () => new Error('El respaldo compacto está dañado o contiene referencias inválidas. No se restauraron datos.');
const tooLarge = () => new Error('El respaldo compacto excede el límite seguro después de recuperar las huellas.');
const exactKeys = (obj, keys) => record(obj) && Object.keys(obj).length === keys.length && keys.every(key => own(obj, key));

// CRC32 is an accidental-corruption check, not an authenticity/signature
// mechanism. Applied to the entire canonical JSON, including metadata.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
});
function checksum(input) {
    let crc = 0xffffffff;
    for (const byte of input) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function visit(value, transform, key = null, depth = 0) {
    if (depth > MAX_DEPTH) throw invalid();
    const decision = transform(value, key);
    if (decision !== value) return decision;
    if (Array.isArray(value)) return value.map(item => visit(item, transform, null, depth + 1));
    if (record(value)) {
        // Object.fromEntries defines own properties even for "__proto__".
        return Object.fromEntries(Object.entries(value).map(([name, child]) =>
            [name, visit(child, transform, name, depth + 1)]));
    }
    return value;
}
function requirePayload(payload) {
    if (!record(payload) || !record(payload.data) || own(payload, ENCODING_KEY)) throw invalid();
}
function checkLimit(size, maxBytes) {
    if (!Number.isSafeInteger(size) || size > maxBytes) throw tooLarge();
}

/**
 * The input is the ordinary serialized backup (JSON semantics, including
 * dates/toJSON already applied). Return null for a dataset with no savings.
 */
export function encodePortableBackup(json, { maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES } = {}) {
    const payload = JSON.parse(json);
    const canonical = JSON.stringify(payload);
    const originalBytes = bytes(canonical);
    // Large pre-existing backups may still be exported in the legacy format;
    // do not produce a compact file this app's own importer cannot expand.
    if (originalBytes.length > maxBytes) return null;
    requirePayload(payload);
    const counts = new Map();
    visit(payload, (value, key) => {
        if (record(value) && own(value, REF_KEY)) throw invalid();
        if (FIELDS.has(key) && typeof value === 'string' && value.length >= MIN_LENGTH) {
            counts.set(value, (counts.get(value) || 0) + 1);
        }
        return value;
    });
    const fingerprints = [];
    const indexes = new Map();
    for (const [value, uses] of counts) {
        if (uses < 2) continue;
        indexes.set(value, fingerprints.length);
        fingerprints.push({ value, uses });
    }
    if (!fingerprints.length) return null;
    const packed = visit(payload, (value, key) =>
        FIELDS.has(key) && indexes.has(value) ? { [REF_KEY]: indexes.get(value) } : value);
    const envelope = {
        [ENCODING_KEY]: PORTABLE_BACKUP_ENCODING,
        decodedBytes: originalBytes.length,
        checksum: checksum(originalBytes),
        fingerprints,
        payload: packed
    };
    const text = JSON.stringify(envelope);
    return bytes(text).length < originalBytes.length ? text : null;
}

/** Reads legacy payloads unchanged. Every compact read is fail-closed. */
export function decodePortableBackup(backup, { maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES } = {}) {
    if (!record(backup) || !own(backup, ENCODING_KEY)) return backup;
    if (backup[ENCODING_KEY] !== PORTABLE_BACKUP_ENCODING) {
        throw new Error('Formato de respaldo compacto no compatible. Actualiza SA antes de restaurarlo.');
    }
    if (!exactKeys(backup, [ENCODING_KEY, 'decodedBytes', 'checksum', 'fingerprints', 'payload']) ||
        !Number.isSafeInteger(backup.decodedBytes) || backup.decodedBytes <= 0 ||
        typeof backup.checksum !== 'string' || !/^[0-9a-f]{8}$/.test(backup.checksum) ||
        !Array.isArray(backup.fingerprints) || !backup.fingerprints.length) throw invalid();
    checkLimit(backup.decodedBytes, maxBytes);
    requirePayload(backup.payload);
    const known = new Set();
    const table = backup.fingerprints.map(entry => {
        if (!exactKeys(entry, ['value', 'uses']) || typeof entry.value !== 'string' ||
            entry.value.length < MIN_LENGTH || !Number.isSafeInteger(entry.uses) ||
            entry.uses < 2 || known.has(entry.value)) throw invalid();
        known.add(entry.value);
        return { ...entry, seen: 0, byteLength: jsonBytes(entry.value) };
    });
    // Count the exact expanded size BEFORE serializing expanded JSON, so a
    // tiny, repeated reference cannot bypass the GZIP expansion ceiling.
    let expandedBytes = jsonBytes(backup.payload);
    checkLimit(expandedBytes, maxBytes);
    const expanded = visit(backup.payload, (value, key) => {
        if (!record(value) || !own(value, REF_KEY)) return value;
        if (!FIELDS.has(key) || !exactKeys(value, [REF_KEY]) ||
            !Number.isSafeInteger(value[REF_KEY])) throw invalid();
        const index = value[REF_KEY];
        if (index < 0 || index >= table.length) throw invalid();
        const entry = table[index];
        entry.seen++;
        if (entry.seen > entry.uses) throw invalid();
        expandedBytes += entry.byteLength - jsonBytes(value);
        checkLimit(expandedBytes, maxBytes);
        return entry.value;
    });
    if (table.some(entry => entry.seen !== entry.uses) ||
        expandedBytes !== backup.decodedBytes) throw invalid();
    const canonical = bytes(JSON.stringify(expanded));
    if (canonical.length !== expandedBytes || checksum(canonical) !== backup.checksum) throw invalid();
    return expanded;
}

export function parsePortableBackup(text, options) {
    return decodePortableBackup(JSON.parse(text), options);
}
