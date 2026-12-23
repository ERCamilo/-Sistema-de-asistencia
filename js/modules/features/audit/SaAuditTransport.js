import { SA_AUDIT_STORE } from './SaMutationAudit.js';
import { getLocalOwnerUid } from '../../services/LocalDataOwner.js';

const MAX_BATCH = 50;
// Same exact binding contract as SaLinkReview on pre-produccion. No fallback by
// human-readable worksite name, employee number, or a copied Excel's code.
export function resolveAuditBinding(projects, origin) {
    if (!origin || !Array.isArray(projects)) return null;
    const matches = projects.filter(p => p?.sa_project_id === origin || p?.origenes?.includes(origin));
    if (matches.length !== 1) return null;
    const target = matches[0];
    if (typeof target.sa_project_id !== 'string' || !target.sa_project_id ||
        !['admin', 'revisor', 'revision'].includes(target.rol) ||
        !Array.isArray(target.origenes) || !target.origenes.includes(origin) || target.origenes.some(id => id !== origin)) return null;
    return target.sa_project_id;
}

/** A future confirmation UI must present the exact pending rows and destination.
 * Binding is write-once: a new link must not retarget already bound events. */
export async function approveSaAuditBinding({ dbService, api, projectId, canonicalProjectId, eventIds, getUser, signal }) {
    const uid = getUser?.()?.uid;
    const contextValid = () => !!uid && !signal?.aborted && getUser?.()?.uid === uid &&
        (!getLocalOwnerUid() || getLocalOwnerUid() === uid);
    if (!contextValid() || !projectId || !canonicalProjectId || !Array.isArray(eventIds) || !eventIds.length || eventIds.length > MAX_BATCH) return { bound: 0 };
    const account = await api.me({ signal });
    if (!contextValid() || resolveAuditBinding(account?.proyectos, projectId) !== canonicalProjectId) return { bound: 0 };
    let bound = 0;
    for (const eventId of new Set(eventIds)) {
        if (!contextValid()) break;
        const result = await dbService.atomicMutate(SA_AUDIT_STORE, eventId, row => {
            if (!contextValid() || row?.actor?.uid !== uid || row?.projectId !== projectId || row?.source !== 'sa' || row.deliveryTarget) return { write: false, value: null };
            return { write: true, value: { ...row, deliveryTarget: canonicalProjectId } };
        });
        if (result) bound++;
    }
    return { bound };
}

/**
 * Intentionally not scheduled in main: require the signed-in SA client and
 * previously approved binding, preserving target across retries/link changes.
 */
export async function flushSaAuditOutbox({ dbService, api, projectId, getUser, signal }) {
    const uid = getUser?.()?.uid;
    const contextValid = () => !!uid && !signal?.aborted && getUser?.()?.uid === uid &&
        (!getLocalOwnerUid() || getLocalOwnerUid() === uid);
    if (!contextValid() || !projectId || !api || typeof api.me !== 'function' || typeof api.request !== 'function') return { sent: 0, status: 'unavailable' };
    try {
        const account = await api.me({ signal });
        const target = resolveAuditBinding(account?.proyectos, projectId);
        if (!target || !contextValid()) return { sent: 0, status: 'unlinked' };
        // Unbound historical events and events bound to a different former
        // destination are deliberately not included in this cursor.
        const boundary = [uid, projectId, target];
        const rows = await dbService.getPageByIndex(SA_AUDIT_STORE, 'actorProjectDelivery', {
            limit: MAX_BATCH, direction: 'next', lowerBound: boundary, upperBound: boundary
        });
        const events = rows.filter(row => row?.schemaVersion === 1 && row.source === 'sa' &&
            row.actor?.uid === uid && row.projectId === projectId && row.deliveryTarget === target)
            .map(({ deliveryTarget, ...event }) => event);
        if (!events.length || !contextValid()) return { sent: 0, status: 'empty' };
        const result = await api.request('append_audit_events', {
            sa_project_id: target, events
        }, { signal });
        if (!contextValid()) return { sent: 0, status: 'context-changed' };
        const batchIds = new Set(events.map(row => row.eventId));
        const accepted = [...new Set(Array.isArray(result?.accepted) ? result.accepted.filter(id => batchIds.has(id)) : [])];
        if (accepted.length) await dbService.batchDelete(SA_AUDIT_STORE, accepted);
        return { sent: accepted.length, status: accepted.length === events.length ? 'accepted' : 'pending' };
    } catch (_) {
        return { sent: 0, status: 'pending' };
    }
}
