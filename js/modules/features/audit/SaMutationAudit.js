/**
 * SA audit capture: only explicit user mutation entrypoints stage candidates.
 * A candidate becomes an event only inside the transaction committing its row.
 * Inbound sync, backups, automatic maintenance and replay never stage edits.
 */
import { peekEntityScope, effectiveProjectId } from '../projects/EntityProjectScope.js';
import { getLocalOwnerUid } from '../../services/LocalDataOwner.js';

export const SA_AUDIT_STORE = 'saAuditOutbox';
const DEVICE_KEY = 'asistencia_audit_installation_id';
const pending = new Map();
let deviceId;
let readUser = () => globalThis.currentUser;
// Optional verified link cache, supplied only after the Connections feature lands.
let readBinding = () => null;
const text = (value, max = 240) => typeof value === 'string' && value.trim() && !value.includes('@') ? value.trim().slice(0, max) : null;
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 240 ? value : null;
const hours = value => Number.isFinite(Number(value)) && Number(value) >= 0 && value !== null && value !== '' ? Number(value) : 0;
const uuid = () => globalThis.crypto.randomUUID?.() || [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
const signature = value => JSON.stringify(value);
const localDate = now => {
    const date = new Date(now);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
};
export function configureSaAuditIdentity(provider, bindingProvider = () => null) {
    if (typeof provider === 'function') readUser = provider;
    readBinding = typeof bindingProvider === 'function' ? bindingProvider : () => null;
}
export function clearSaAuditCandidates() { pending.clear(); }

function identity() {
    const user = readUser();
    const uid = id(user?.uid);
    const owner = getLocalOwnerUid();
    if (!uid || (owner && owner !== uid) || globalThis._isApplyingRemoteData) return null;
    if (!deviceId) {
        try {
            deviceId = id(localStorage.getItem(DEVICE_KEY));
            if (!deviceId) { deviceId = uuid(); localStorage.setItem(DEVICE_KEY, deviceId); }
        } catch (_) { deviceId ||= uuid(); }
    }
    return { actor: { uid, name: text(user.displayName) }, device: { id: deviceId, alias: null } };
}

export function attendanceAuditSnapshot(record) {
    if (!record || record.deletedAt != null) return { status: 'unmarked', normalHours: 0, extraHours: 0, totalHours: 0 };
    const status = record.present === true ? 'present' : 'absent';
    const parts = Array.isArray(record.positionHours) ? record.positionHours : [];
    const normalHours = status !== 'present' ? 0 : parts.length ? parts.reduce((sum, part) => sum + hours(part.hours), 0) : hours(record.hoursWorked);
    const extraHours = status !== 'present' ? 0 : parts.length ? parts.reduce((sum, part) => sum + hours(part.overtimeHours), 0) : hours(record.overtimeHours);
    return { status, normalHours, extraHours, totalHours: normalHours + extraHours };
}

export function employeeAuditSnapshot(record, projectId) {
    if (!record) return null;
    const positions = [...new Set((Array.isArray(record.positions) ? record.positions : []).flatMap(p => id(p) ? [p] : []))].sort();
    const leaders = [...new Set(positions.flatMap(p => id(record.positionAssignments?.[p]?.workLeaderId) ? [record.positionAssignments[p].workLeaderId] : []))].sort();
    return { name: text(record.name), number: text(String(record.number ?? '')), position: text(positions.join(', ')), leader: text(leaders.join(', ')), paused: record.active === false, projectId };
}

const snapshot = (store, record, projectId) => store === 'attendance' ? attendanceAuditSnapshot(record) : employeeAuditSnapshot(record, projectId);
const keyOf = (store, row) => store === 'attendance' ? row?.employeeId && row?.date && `${row.employeeId}-${row.date}` : row?.id;
const eventKey = (store, row) => `${store}:${keyOf(store, row)}`;

function candidate(store, row, eventType, scope, now) {
    const captured = identity();
    if (!captured || !scope?.enabled || !scope.projectId || !row || !Number.isFinite(row.updatedAt)) return null;
    const projectId = effectiveProjectId(row, scope);
    const employeeId = id(store === 'attendance' ? row.employeeId : row.id);
    const date = store === 'attendance' ? row.date : localDate(now);
    if (projectId !== scope.projectId || !employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
    const binding = readBinding(projectId);
    const deliveryTarget = binding?.ownerUid === captured.actor.uid && binding?.localProjectId === projectId
        ? id(binding.canonicalProjectId) : null;
    return {
        deliveryTarget, eventId: uuid(), projectId, employeeId, date, occurredAt: new Date(now).toISOString(),
        ...captured, store, eventType, updatedAt: row.updatedAt, scope: { ...scope },
        expected: signature(snapshot(store, row, projectId))
    };
}

/** Return the unchanged business object; pure writer remains separate. */
export function stageSaAudit(store, row, eventType, { scope = peekEntityScope(), now = Date.now() } = {}) {
    // Capture failures must not prevent recording real attendance.
    try {
        const item = candidate(store, row, eventType, scope, now);
        if (item) pending.set(eventKey(store, row), item);
    } catch (_) { /* audit context unavailable */ }
    return row;
}

export function discardSaAuditCandidate(store, row) {
    const key = eventKey(store, row);
    const item = pending.get(key);
    if (item && item.updatedAt === row?.updatedAt && item.expected === signature(snapshot(store, row, item.projectId))) pending.delete(key);
}

/** Return the captured identity only if the exact candidate is still being committed. */
export function pendingSaAudit(store, row) {
    const captured = pending.get(eventKey(store, row));
    if (!captured || readUser()?.uid !== captured.actor.uid || (getLocalOwnerUid() && getLocalOwnerUid() !== captured.actor.uid)) return null;
    if (row.updatedAt !== captured.updatedAt || effectiveProjectId(row, captured.scope) !== captured.projectId || captured.expected !== signature(snapshot(store, row, captured.projectId))) return null;
    return captured;
}

export function completeSaAudit(store, row, item) {
    const key = eventKey(store, row);
    if (pending.get(key) === item) pending.delete(key);
}

/** Construct only from previously durable state and the exact row about to commit.
 * Never inspect/copy another worksite's old data in a forced cross-worksite import.
 */
export function buildSaAuditEvent(item, beforeRow, afterRow) {
    if (!item || readUser()?.uid !== item.actor.uid || (getLocalOwnerUid() && getLocalOwnerUid() !== item.actor.uid)) return null;
    if (beforeRow && (effectiveProjectId(beforeRow, item.scope) !== item.projectId || Number(beforeRow.updatedAt || 0) > Number(afterRow.updatedAt))) return null;
    const before = snapshot(item.store, beforeRow, item.projectId);
    const after = snapshot(item.store, afterRow, item.projectId);
    if (signature(before) === signature(after)) return null;
    let eventType = item.eventType;
    if (!eventType) {
        if (item.store === 'attendance') {
            eventType = after.status === 'unmarked' ? 'attendance.clear' : after.status === 'absent' ? 'attendance.absent' : before.status !== 'present' ? 'attendance.mark' : 'attendance.edit';
        } else {
            eventType = !before ? 'employee.create' : before.paused !== after.paused ? after.paused ? 'employee.pause' : 'employee.reactivate' : 'employee.edit';
        }
    }
    const { eventId, projectId, employeeId, date, occurredAt, actor, device } = item;
    return { schemaVersion: 1, eventId, source: 'sa', eventType, projectId, employeeId, date, occurredAt, actor, device, before, after, ...(item.deliveryTarget ? { deliveryTarget: item.deliveryTarget } : {}) };
}

/** For a specialized user-confirmed transaction with its own writes (e.g. intake). */
export function createCommittedSaAuditEvent(store, before, after, options = {}) {
    try {
        const item = candidate(store, after, options.eventType, options.scope || peekEntityScope(), options.now || Date.now());
        return buildSaAuditEvent(item, before, after);
    } catch (_) { return null; }
}
