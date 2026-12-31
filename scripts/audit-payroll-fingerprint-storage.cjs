// Read-only diagnostic; never called by the production app. Byte figures are
// UTF-8 JSON estimates, not IndexedDB disk usage or a migration authorization.
const STORES = ['employees', 'payrollClosures', 'mainSyncOutbox'];
const FIELDS = new Set(['fingerprint', 'previewFingerprint', 'payrollPreviewFingerprint', 'sourceFingerprint']);
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;

function collect(value, counts, field = null) {
    if (typeof value === 'string') {
        if (FIELDS.has(field) && value.length >= 128) counts.set(value, (counts.get(value) || 0) + 1);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) collect(item, counts);
    } else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) collect(child, counts, key);
    }
}

function summarize(counts) {
    let occurrences = 0, candidateValueBytes = 0, distinctValueBytes = 0;
    for (const [value, count] of counts) {
        const size = bytes(value);
        occurrences += count;
        candidateValueBytes += count * size;
        distinctValueBytes += size;
    }
    return {
        occurrences, distinct: counts.size, candidateValueBytes,
        grossDuplicateValueBytes: candidateValueBytes - distinctValueBytes
    };
}

// Deliberately counts exact strings by field name, including within queued
// payloads. These are *candidates*, not proven financial identity equivalences.
// Global gross bytes ignore owner/project/ref overhead; never claim this is
// achievable savings. No source strings, row IDs or account IDs leave this API.
function measureStorage(records) {
    const global = new Map();
    const stores = {};
    for (const name of STORES) {
        const rows = records[name];
        if (!Array.isArray(rows)) throw new TypeError('Missing required store: ' + name);
        const counts = new Map();
        const serializedBytes = rows.reduce((total, row) => total + bytes(row), 0);
        for (const row of rows) collect(row, counts);
        for (const [value, count] of counts) global.set(value, (global.get(value) || 0) + count);
        stores[name] = { records: rows.length, serializedBytes, ...summarize(counts) };
    }
    return { stores, total: {
        serializedBytes: STORES.reduce((total, name) => total + stores[name].serializedBytes, 0),
        ...summarize(global)
    } };
}

// Read all three durable stores in a SINGLE readonly snapshot. Reject on any
// read/transaction failure, never present a partial scan as complete.
// Caller controls the database; this helper does not open the browser's DB,
// modify records, obtain credentials, log identities, or send any data.
function readStorage(db) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES, 'readonly');
        const rows = {};
        tx.onabort = () => reject(tx.error || new Error('Storage audit aborted'));
        tx.onerror = () => reject(tx.error || new Error('Storage audit failed'));
        tx.oncomplete = () => {
            try { resolve(measureStorage(rows)); } catch (error) { reject(error); }
        };
        for (const name of STORES) {
            const request = tx.objectStore(name).getAll();
            request.onsuccess = () => { rows[name] = request.result; };
        }
    });
}

module.exports = { measureStorage, readStorage };
