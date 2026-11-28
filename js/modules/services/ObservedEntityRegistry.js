// Local provenance only. One durable key per account, entity kind and ID:
// independent writes do not overwrite another tab's observations.
import { auth } from '../data/firebase.js';

const PREFIX = 'sa.observed-cloud-entity.v1:';
const KINDS = new Set(['employee','position','leader']);
const unavailable = new Set();
const scopeKey = (uid, kind) => JSON.stringify([String(uid),kind]);
const key = (uid, kind, id) => PREFIX + JSON.stringify([String(uid),kind,String(id).trim()]);
const activeUid = () => auth?.currentUser?.uid || null;
export function observeCloudEntities(kind, records, uid = activeUid()) {
    if (!uid || !KINDS.has(kind)) return;
    try {
        for (const item of Array.isArray(records) ? records : []) {
            if (item?.id == null || String(item.id).trim() === '') continue;
            const k = key(uid,kind,item.id);
            if (localStorage.getItem(k) !== '1') localStorage.setItem(k,'1');
        }
    } catch (_) {
        // Keep local merge intact; deny risky egress in this runtime if
        // durable provenance could not be recorded.
        unavailable.add(scopeKey(uid,kind));
    }
}
export function assertObservedEntityCanWrite(kind, id, remoteExists, uid = activeUid()) {
    if (remoteExists) return;
    if (!uid || !KINDS.has(kind)) throw blocked('OBSERVED_ENTITY_UNVERIFIED');
    if (unavailable.has(scopeKey(uid,kind))) throw blocked('OBSERVED_ENTITY_UNVERIFIED');
    try {
        if (localStorage.getItem(key(uid,kind,id)) === '1') throw blocked('OBSERVED_ENTITY_MISSING');
    } catch (error) {
        if (isObservedEntityBlock(error)) throw error;
        throw blocked('OBSERVED_ENTITY_UNVERIFIED');
    }
}
function blocked(code) {
    return Object.assign(new Error('Registro conservado: requiere revisar su origen antes de recrearlo.'), {code});
}
export function isObservedEntityBlock(error) {
    return error?.code === 'OBSERVED_ENTITY_MISSING' || error?.code === 'OBSERVED_ENTITY_UNVERIFIED';
}
