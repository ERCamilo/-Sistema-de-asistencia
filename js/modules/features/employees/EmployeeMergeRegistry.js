import {isLocalWipeGenerationStale,localStorageKeyForRevision} from '../../services/CrossTabDatasetGuard.js';
/**
 * Registro local de fusiones de empleados: id de la copia → id del empleado en
 * que se fusionó. Complementa la lápida con `mergedIntoId` que viaja a la nube:
 * mientras esa lápida no se haya subido (sin red, pestaña cerrada), la copia no
 * debe volver desde IndexedDB ni desde la nube (caso real 2026-09-29: Wilmer
 * #004, fusionado en #031, volvió sin obra al descargar antes de subir).
 *
 * Sin dependencias para poder usarse desde la carga de datos.
 */
export const EMPLOYEE_MERGE_REGISTRY_KEY = 'asistencia_employee_merges_v1';
const MAX_ENTRIES = 2000;

function parseRegistry(raw) {
    try {
        const parsed = JSON.parse(raw || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
        return {};
    }
}

export function captureEmployeeMergeRegistry() {
    try {
        const key=localStorageKeyForRevision(EMPLOYEE_MERGE_REGISTRY_KEY);
        const raw = localStorage.getItem(key);
        return { key, raw, entries: parseRegistry(raw), readable: true };
    } catch (_) {
        return { raw: null, entries: {}, readable: false };
    }
}

export function readEmployeeMergeRegistry() {
    return captureEmployeeMergeRegistry().entries;
}

function registryConflict(message) {
    return Object.assign(new Error(message), {
        code: 'failed-precondition',
        reason: 'employee-merge-registry-conflict'
    });
}

// Each incoming marker depends on this exact registry. Commit only its
// planned prefix immediately before absorption, so a crash cannot hide later
// unprocessed duplicates. Fail closed on quota/permission errors or an
// observed registry change. localStorage has no CAS: this is a freshness
// check, not a cross-tab lock or a transaction with employee storage.
export function commitIncomingEmployeeMergeRegistry(capture, projected) {
    const storageError = 'No se pudo guardar el registro local de empleados fusionados. Revisa el almacenamiento y vuelve a sincronizar; no se aplicaron los cambios.';
    if (isLocalWipeGenerationStale() || !capture.readable) throw registryConflict(storageError);
    let current,key;
    try { key=localStorageKeyForRevision(EMPLOYEE_MERGE_REGISTRY_KEY);if(capture.key!==key)throw registryConflict(storageError);current = localStorage.getItem(key); }
    catch (_) { throw registryConflict(storageError); }
    if (current !== capture.raw) {
        throw registryConflict('El registro de empleados fusionados cambió en otra pestaña. Vuelve a sincronizar antes de aplicar los cambios.');
    }
    // A successful setItem is synchronous; its exception leaves the previous
    // value intact. Do not abort on a second read after a successful write,
    // since our newly stored marker could then hide an unmerged local copy.
    if (projected === capture.entries) return capture;
    const serialized = JSON.stringify(projected);
    if (serialized === (capture.serialized ?? JSON.stringify(capture.entries))) return capture;
    // A reset may complete during serialization of the registry. Check
    // again just before publishing, including the previously observed raw.
    try {
        if(isLocalWipeGenerationStale()||localStorage.getItem(key)!==capture.raw)throw registryConflict(storageError);
        localStorage.setItem(key, serialized);
    }
    catch (_) { throw registryConflict(storageError); }
    // Only the latest successful prefix is needed to guard rollback. Keeping
    // every cumulative registry/string until this snapshot finishes would
    // multiply the registry's size by the number of incoming markers.
    return { key, raw: serialized, entries: projected, readable: true, serialized };
}

// Restore the original value in one checked synchronous write rather than
// retaining all prior complete registries. Never overwrite an observed
// competing tab's change. Still best-effort, not a CAS or an IDB transaction.
export function rollbackIncomingEmployeeMergeRegistry(initial, latest) {
    if (isLocalWipeGenerationStale()) return false;
    if (initial.raw === latest.raw) return true;
    try {
        const key=localStorageKeyForRevision(EMPLOYEE_MERGE_REGISTRY_KEY);
        if(initial.key!==key||latest.key!==key||localStorage.getItem(key)!==latest.raw)return false;
        if (initial.raw === null) localStorage.removeItem(key);
        else localStorage.setItem(key, initial.raw);
        return true;
    } catch (_) { return false; }
}

export function isEmployeeMergeRegistryBounded(entries) {
    return Object.keys(entries).length <= MAX_ENTRIES;
}

function write(entries,key) {
    try {
        const serialized=JSON.stringify(entries);
        if(isLocalWipeGenerationStale())return false;
        localStorage.setItem(key, serialized);
    } catch (_) { /* sin almacenamiento: queda la lápida en la nube */ }
}

// Shared by real absorption and its dry-run. The caller owns this in-memory
// registry; this operation never writes localStorage.
export function projectEmployeeMerge(entries, duplicateId, intoId, at, bounded = false) {
    const dup = String(duplicateId ?? '').trim();
    const into = String(intoId ?? '').trim();
    if (!dup || !into || dup === into) return false;
    const existing = Object.prototype.hasOwnProperty.call(entries, dup);
    const previous = existing ? entries[dup] : null;
    // Ordinary snapshots repeat the same exact historical markers. No new
    // state, clone, write or allocation is necessary for those entries.
    if (previous?.into === into && previous.at === at && Object.keys(previous).length === 2 &&
        (bounded || isEmployeeMergeRegistryBounded(entries))) return false;
    Object.defineProperty(entries, dup, { value: { into, at }, enumerable: true, writable: true, configurable: true });
    if (bounded && existing) return true;
    const ids = Object.keys(entries);
    if (ids.length > MAX_ENTRIES) {
        ids.sort((a, b) => (entries[a]?.at || 0) - (entries[b]?.at || 0))
            .slice(0, ids.length - MAX_ENTRIES).forEach(id => { delete entries[id]; });
    }
    return true;
}

export function rememberEmployeeMerge(duplicateId, intoId, at = Date.now()) {
    if(isLocalWipeGenerationStale())return false;
    const capture=captureEmployeeMergeRegistry();
    if(!capture.readable)return false;
    if (projectEmployeeMerge(capture.entries, duplicateId, intoId, at)) return write(capture.entries,capture.key);
}

/** Pure traversal: distinguish a terminal target from an invalid chain. */
export function resolveEmployeeMergeChain(employeeId, entries) {
    let id = String(employeeId ?? '').trim();
    let target = null;
    const seen = new Set();
    while (Object.prototype.hasOwnProperty.call(entries, id) && entries[id]?.into) {
        if (seen.has(id)) return { target: null, invalid: true, sources: [...seen] };
        seen.add(id);
        const into = entries[id].into;
        if (typeof into !== 'string' || !into.trim() || into !== into.trim()) {
            return { target: null, invalid: true, sources: [...seen] };
        }
        target = into;
        id = target;
    }
    return { target, invalid: false, sources: [...seen] };
}

/** Id final en que terminó una copia (sigue cadenas A→B→C), o null. */
export function mergedTargetOf(employeeId, entries = readEmployeeMergeRegistry()) {
    return resolveEmployeeMergeChain(employeeId, entries).target;
}

export function isMergedAway(employeeId, entries = readEmployeeMergeRegistry()) {
    const id = String(employeeId ?? '').trim();
    return Object.prototype.hasOwnProperty.call(entries, id) && Boolean(entries[id]?.into);
}

/** Quita de una lista las copias ya fusionadas (no muta la lista). */
export function withoutMergedAway(employees = []) {
    const entries = readEmployeeMergeRegistry();
    if (!Object.keys(entries).length) return employees;
    return employees.filter(employee => !isMergedAway(employee?.id, entries));
}
