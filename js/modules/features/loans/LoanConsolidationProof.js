/**
 * Compact causal receipts for consolidation conversion.
 *
 * A wall clock cannot attest that an offline copy has not changed. Bind a
 * receipt to a canonical SHA-256 digest of the exact validated loan tree,
 * including the saved snapshots and every original/converted movement.
 * No payroll fingerprint is duplicated in the receipt. Long strings are
 * type-tagged and hashed once per proof. Oversized/unsupported state fails closed.
 *
 * The bounded evidence is deliberately not a repair or a signature. If a
 * historical receipt is absent, malformed, or no longer retained, it cannot
 * authorize a causal exception to the normal conflict guard.
 */
const MAX_RECEIPTS = 8;
const MAX_PROOF_BYTES = 8 * 1024 * 1024;
const LONG_STRING = 4096;
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => value == null ? '' : String(value);
const K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const rotate = (word, n) => (word >>> n) | (word << (32 - n));
function utf8(value) {
    // TextEncoder is standard in browsers; the fallback serves Jest and
    // environments lacking it, with identical unpaired-surrogate behavior.
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value);
    const result = [];
    for (const character of value) {
        let cp = character.codePointAt(0);
        if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
        if (cp < 0x80) result.push(cp);
        else if (cp < 0x800) result.push(0xc0 | cp >>> 6, 0x80 | cp & 63);
        else if (cp < 0x10000) result.push(0xe0 | cp >>> 12, 0x80 | cp >>> 6 & 63, 0x80 | cp & 63);
        else result.push(0xf0 | cp >>> 18, 0x80 | cp >>> 12 & 63, 0x80 | cp >>> 6 & 63, 0x80 | cp & 63);
    }
    return Uint8Array.from(result);
}

/** FIPS 180-4 SHA-256, synchronous because mergeEmployees is synchronous. */
export function sha256(value) {
    return sha256Bytes(utf8(String(value)));
}

function sha256Bytes(bytes) {
    const length = bytes.length;
    const size = Math.ceil((length + 9) / 64) * 64;
    const data = new Uint8Array(size);
    data.set(bytes);
    data[length] = 128;
    const view = new DataView(data.buffer);
    view.setUint32(size - 8, Math.floor(length / 0x20000000));
    view.setUint32(size - 4, (length * 8) >>> 0);
    const digestState = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    const w = new Uint32Array(64);
    for (let offset = 0; offset < size; offset += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
        for (let i = 16; i < 64; i++) {
            const x = w[i - 15], y = w[i - 2];
            w[i] = w[i - 16] + (rotate(x,7) ^ rotate(x,18) ^ x >>> 3) + w[i - 7] +
                (rotate(y,17) ^ rotate(y,19) ^ y >>> 10);
        }
        let [a,b,c,d,e,f,g,h] = digestState;
        for (let i = 0; i < 64; i++) {
            const t1 = (h + (rotate(e,6) ^ rotate(e,11) ^ rotate(e,25)) +
                ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
            const t2 = ((rotate(a,2) ^ rotate(a,13) ^ rotate(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
            h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
        }
        digestState[0]+=a;digestState[1]+=b;digestState[2]+=c;digestState[3]+=d;digestState[4]+=e;digestState[5]+=f;digestState[6]+=g;digestState[7]+=h;
    }
    return Array.from(digestState, word => word.toString(16).padStart(8,'0')).join('');
}

// Type-tag all values so a hashed long string cannot collide structurally
// with a literal array or object. Repeated exact payroll fingerprints are
// hashed once per proof, not expanded in the canonical state.
function canonical(value, budget, stack = new Set(), depth = 0, context = '') {
    if (depth > 128 || (budget.remaining -= 16) < 0) throw new Error('Tamaño de prueba no válido');
    if (value === null) return ['null'];
    if (typeof value === 'string') {
        if (value.length <= LONG_STRING) {
            if ((budget.remaining -= value.length * 3) < 0) throw new Error('Tamaño de prueba no válido');
            return ['s', value];
        }
        let digest = budget.strings.get(value);
        if (!digest) {
            if (value.length > budget.rawRemaining) throw new Error('Tamaño de prueba no válido');
            const escaped = JSON.stringify(value);
            if (escaped.length > budget.rawRemaining) throw new Error('Tamaño de prueba no válido');
            const bytes = utf8(escaped);
            if ((budget.rawRemaining -= bytes.length) < 0) throw new Error('Tamaño de prueba no válido');
            digest = sha256Bytes(bytes);
            budget.strings.set(value, digest);
        }
        if ((budget.remaining -= 80) < 0) throw new Error('Tamaño de prueba no válido');
        return ['s256', value.length, digest];
    }
    if (typeof value === 'boolean') return ['b', value];
    if (typeof value === 'number' && Number.isFinite(value)) return ['n', value];
    if (!value || typeof value !== 'object' || stack.has(value)) throw new Error('Dato de prueba no válido');
    stack.add(value);
    let result;
    if (Array.isArray(value)) {
        // Reject sparse/undefined arrays instead of conflating them with nulls.
        if (value.length > budget.remaining / 16) throw new Error('Tamaño de prueba no válido');
        result = ['a', Array.from(value, item => canonical(item, budget, stack, depth + 1, context === 'loans' ? 'loan' : ''))];
    } else {
        if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error('Objeto de prueba no válido');
        const skip = context === 'loan' ? new Set(['consolidationRestoreHistory', 'consolidationRestored'])
            : context === 'undo' ? new Set(['splitEvidence']) : new Set();
        result = ['o', Object.keys(value).sort()
            .filter(key => !skip.has(key) && value[key] !== undefined)
            .map(key => {
                if ((budget.remaining -= key.length * 3 + 8) < 0) throw new Error('Tamaño de prueba no válido');
                return [key, canonical(value[key], budget, stack, depth + 1,
                    context === 'loan' && key === 'consolidationUndone' ? 'undo'
                        : context === 'undo' && key === 'snapshot' ? 'loans' : '')];
            })];
    }
    stack.delete(value);
    return result;
}

function collectTree(root, loans) {
    if (!root || !id(root.id).trim() || loans.get(id(root.id)) !== root) return null;
    const tree = [], seen = new Set();
    function walk(loan) {
        const key = id(loan?.id);
        if (!key.trim() || seen.has(key) || loans.get(key) !== loan || seen.size >= 100) return false;
        seen.add(key);
        tree.push(loan);
        const configured = loan.consolidatedFromLoanIds;
        if (configured != null && !Array.isArray(configured)) return false;
        const activeUndo = loan.consolidationUndone?.sourceIds;
        if (activeUndo != null && (!Array.isArray(activeUndo) || !Array.isArray(configured) ||
            activeUndo.length !== configured.length || activeUndo.some((source, i) => id(source) !== id(configured[i])))) return false;
        return (configured || []).every(source => walk(loans.get(id(source))));
    }
    return walk(root) ? tree : null;
}

function indexLoans(loans) {
    const result = new Map();
    for (const loan of loans || []) {
        const key = id(loan?.id);
        if (!key.trim() || result.has(key)) return null;
        result.set(key, loan);
    }
    return result;
}

// A converted part outside the loan tree is not included in the proof and
// must not be hidden by a partial view. Reject orphan claims explicitly.
function outsideClaims(loans, tree) {
    const ids = new Set(tree.map(loan => id(loan.id)));
    for (const loan of loans.values()) {
        if (!loan || ids.has(id(loan.id))) continue;
        if (ids.has(id(loan.consolidatedIntoLoanId))) return true;
        for (const field of ['payments', 'refinancings']) {
            if (Array.isArray(loan[field]) && loan[field].some(item => ids.has(id(item?.convertedFrom?.loanId)))) return true;
        }
    }
    return false;
}

export function splitStateDigest(root, loans, employee) {
    try {
        if (!id(employee?.id).trim() || !Array.isArray(root?.consolidationUndone?.sourceIds) ||
            !root.consolidationUndone.sourceIds.length || !loans) return null;
        const tree = collectTree(root, loans);
        if (!tree || outsideClaims(loans, tree)) return null;
        const budget = { remaining: MAX_PROOF_BYTES, rawRemaining: MAX_PROOF_BYTES, strings: new Map() };
        const payload = JSON.stringify([1, id(employee.id), canonical(employee.projectId ?? null, budget), id(root.id),
            canonical(tree, budget, new Set(), 0, 'loans')]);
        if (payload.length > MAX_PROOF_BYTES) return null;
        const bytes = utf8(payload);
        return bytes.length <= MAX_PROOF_BYTES ? sha256Bytes(bytes) : null;
    } catch { return null; }
}

/** A bounded, detached copy for exact replay of nested restorations only. */
export function copyProofTree(root, loans, employee) {
    try {
        const tree = collectTree(root, loans);
        if (!tree || outsideClaims(loans, tree)) return null;
        let remaining = MAX_PROOF_BYTES;
        const serialized = JSON.stringify(tree, (key, value) => {
            remaining -= key.length * 3 + 8 + (typeof value === 'string' ? value.length * 3 : 0);
            if (remaining < 0) throw new Error('Tamaño de prueba no válido');
            return value;
        });
        if (serialized.length > MAX_PROOF_BYTES || utf8(serialized).length > MAX_PROOF_BYTES) return null;
        return { id: employee.id, projectId: employee.projectId, loans: JSON.parse(serialized) };
    } catch { return null; }
}

function validReceipt(receipt) {
    return receipt && Object.keys(receipt).sort().join(',') === 'at,by,digest,previous,undoAt,version' && receipt.version === 1 && Number.isFinite(receipt.undoAt) &&
        Number.isFinite(receipt.at) && receipt.at > receipt.undoAt && isDigest(receipt.digest) &&
        (receipt.by === null || (typeof receipt.by === 'string' && receipt.by.length <= 512)) &&
        (receipt.previous === null || isDigest(receipt.previous));
}

const receiptToken = receipt => sha256(JSON.stringify([
    receipt.version, receipt.undoAt, receipt.at, receipt.by, receipt.digest, receipt.previous
]));

function checkedHistory(restoredRoot) {
    const history = restoredRoot?.consolidationRestoreHistory;
    if (!Array.isArray(history) || !history.length || history.length > MAX_RECEIPTS || !history.every(validReceipt)) return null;
    for (let i = 1; i < history.length; i++) {
        // The oldest retained predecessor may have been pruned. Every other
        // retained link must be intact, and a clock reversal loses authority.
        if (history[i].previous !== receiptToken(history[i - 1]) || history[i].undoAt < history[i - 1].at) return null;
    }
    const latest = history[history.length - 1];
    const current = restoredRoot.consolidationRestored;
    if (!current || current.undoAt !== latest.undoAt || current.at !== latest.at ||
        current.proofId !== receiptToken(latest)) return null;
    return history;
}

export function prepareRestoreReceipt(employee, root, at, by) {
    const undoAt = root.consolidationUndone?.at;
    const observed = splitStateDigest(root, indexLoans(employee.loans), employee);
    // An actual restore validates the ledger before this is called. That
    // observed state can establish new evidence for a legacy split, but an
    // older timestamp-only receipt can never authorize a merge.
    if (!observed || !Number.isFinite(undoAt) || !Number.isFinite(at) || !(at > undoAt) ||
        (by !== null && (typeof by !== 'string' || by.length > 512))) return null;
    // Never endorse a previously stored splitEvidence hash. Seal only the
    // exact validated state actually observed immediately before restoration.
    return { version: 1, undoAt, at, by, digest: observed, previous: null };
}

export function retainRestoreReceipt(root, receipt, previousRoot) {
    if (!validReceipt(receipt)) return;
    // Only retain a chain this very split actually observed. An older client
    // can leave unknown metadata behind after a timestamp-only restore; it
    // cannot authenticate a skipped cycle or carry that chain forward.
    let old = checkedHistory(previousRoot) || [];
    const current = root.consolidationRestoreHistory;
    if (old.length && (!Array.isArray(current) || current.length !== old.length ||
        current.some((entry, i) => !validReceipt(entry) || receiptToken(entry) !== receiptToken(old[i])) ||
        receipt.undoAt < old[old.length - 1].at)) old = [];
    const previous = old.length ? receiptToken(old[old.length - 1]) : null;
    const verified = { ...receipt, previous };
    root.consolidationRestoreHistory = [...old, verified].slice(-MAX_RECEIPTS);
    // Older writers overwrite the marker with only undoAt/at. A stale retained
    // history cannot authenticate a restore made with that old implementation,
    // even if its clock happened to produce identical timestamps.
    root.consolidationRestored.proofId = receiptToken(verified);
}

/**
 * Match an untouched split against an exact observed state. No timestamp-only
 * receipt can authorize cross-representation merging, even with equal clocks.
 */
export function findVerifiedRestoreReceipt(stale, staleLoans, restoredRoot, employee, before = Infinity, project = null, validateDirect = null) {
    const history = checkedHistory(restoredRoot);
    if (!history) return null;
    const eligible = history.filter(receipt => receipt.undoAt === stale.consolidationUndone?.at && receipt.at < before);
    if (!eligible.length) return null;
    const digest = splitStateDigest(stale, staleLoans, employee);
    if (!digest) return null;
    const direct = eligible.filter(receipt => receipt.digest === digest);
    if (direct.length) return direct.length === 1 && (typeof validateDirect !== 'function' || validateDirect()) ? direct[0] : null;
    if (typeof project !== 'function') return null;
    const projected = eligible.filter(receipt => project(receipt) === receipt.digest);
    return projected.length === 1 ? projected[0] : null;
}
