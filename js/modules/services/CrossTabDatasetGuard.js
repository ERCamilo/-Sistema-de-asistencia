/**
 * 🧷 CrossTabDatasetGuard.js (M2, dos pestañas)
 *
 * La época del dataset (PersistenceService) protege los guardados en vuelo de
 * ESTA pestaña. Otra pestaña abierta antes de una restauración conserva en
 * memoria el estado anterior: al guardar (debounce, pagehide) o al subir con la
 * sesión recuperada pisaría lo restaurado en IndexedDB y en la nube.
 *
 * Cada reemplazo completo del dataset (FILE, FULL, restauración desconectada,
 * reparación de propiedad) se anuncia por localStorage. Las demás pestañas
 * bloquean sus guardados implícitos y recargan desde lo restaurado. Lo mismo
 * si otra pestaña resolvió la decisión de «restauración desconectada» mientras
 * aquí seguía abierto el diálogo.
 */

export const DATASET_REPLACED_LS_KEY = 'asistencia_dataset_replaced_v1';

const TAB_ID_KEY = Symbol.for('sa.crossTabDatasetGuard.tabId');
const tabId = globalThis[TAB_ID_KEY]
    || (globalThis[TAB_ID_KEY] = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

export function currentTabId() {
    return tabId;
}

export function readDatasetReplacement() {
    try { return globalThis.localStorage?.getItem(DATASET_REPLACED_LS_KEY) ?? null; }
    catch (_) { return undefined; }
}

/** A marker must be established at dataset load; absence is never proof of
 * continuity. A pending replacement blocks even newly loaded tabs. */
function hasValidReplacementToken(raw) {
    const info = parse(raw);
    return !!info && typeof info.tab === 'string' && !!info.tab
        && typeof info.nonce === 'string' && !!info.nonce
        && typeof info.reason === 'string' && Number.isFinite(info.at);
}

export function isFencedReplacement(raw) {
    return hasValidReplacementToken(raw) && ['replace-in-progress', 'replace-failed'].includes(parse(raw).reason);
}

export function isDatasetReplacementReady(raw) {
    return hasValidReplacementToken(raw) && !isFencedReplacement(raw);
}

export function ensureDatasetReplacement() {
    const raw = readDatasetReplacement();
    if (hasValidReplacementToken(raw)) return raw;
    announceDatasetReplaced('initialize');
    return readDatasetReplacement();
}

/** Anuncia a las otras pestañas que el dataset local fue reemplazado. Nunca lanza. */
export function announceDatasetReplaced(reason = 'replace', { storage = globalThis.localStorage, now = Date.now(), onPublished, expectedReplacementToken } = {}) {
    if (!storage) return false;
    let previous;
    try {
        previous = storage.getItem(DATASET_REPLACED_LS_KEY);
        // Only the operation holding the particular fence may finalize it.
        // A new explicitly locked replacement can recover a failed fence.
        if (expectedReplacementToken !== undefined && previous !== expectedReplacementToken) return false;
        if (isFencedReplacement(previous) && reason !== 'replace-in-progress'
            && expectedReplacementToken !== previous) return false;
        const token = JSON.stringify({
            at: now,
            tab: tabId,
            reason: String(reason || 'replace'),
            nonce: Math.random().toString(36).slice(2)
        });
        storage.setItem(DATASET_REPLACED_LS_KEY, token);
        onPublished?.(token);
        return true;
    } catch (_) {
        // Quota may forbid the new token. Remove the old evidence instead
        // of letting another tab certify a replacement using a stale token.
        // Never remove the active/failed fence: after a destructive failure
        // a fresh tab must still see it even if quota prevents final publication.
        if (!isFencedReplacement(previous)) {
            try { storage.removeItem(DATASET_REPLACED_LS_KEY); } catch (_) {}
        }
        return false;
    }
}

function parse(raw) {
    try {
        const value = JSON.parse(raw);
        return value && typeof value === 'object' ? value : null;
    } catch (_) {
        return null;
    }
}

/**
 * Escucha los anuncios de otras pestañas.
 * @param {{ win?: Window, onReplaced: (info) => void,
 *           onReplacing?: (info) => void, detachedKey?: string, isDetachedDecisionPending?: () => boolean,
 *           onDetachedDecidedElsewhere?: () => void }} options
 * @returns {() => void} desuscribir
 */
export function installCrossTabDatasetGuard({
    win = globalThis.window,
    onReplaced,
    onReplacing = onReplaced,
    detachedKey = null,
    isDetachedDecisionPending = () => false,
    onDetachedDecidedElsewhere = null
} = {}) {
    if (!win || typeof win.addEventListener !== 'function') return () => {};
    const listener = (event) => {
        if (event?.key === DATASET_REPLACED_LS_KEY) {
            const info = parse(event.newValue);
            if (info && info.tab !== tabId) {
                if (['replace-in-progress', 'replace-failed'].includes(info.reason)) {
                    if (typeof onReplacing === 'function') onReplacing(info);
                } else if (typeof onReplaced === 'function') onReplaced(info);
            }
            // Removal of an established token means the new generation could
            // not be published. The browser only delivers this to other tabs.
            if (!event.newValue && hasValidReplacementToken(event.oldValue)
                && typeof onReplaced === 'function') {
                onReplaced({ reason: 'replacement-marker-invalidated' });
            }
            return;
        }
        if (detachedKey && event?.key === detachedKey && !event.newValue
            && isDetachedDecisionPending() && typeof onDetachedDecidedElsewhere === 'function') {
            onDetachedDecidedElsewhere();
        }
    };
    win.addEventListener('storage', listener);
    return () => win.removeEventListener('storage', listener);
}

export default {
    DATASET_REPLACED_LS_KEY,
    currentTabId,
    announceDatasetReplaced,
    installCrossTabDatasetGuard
};
