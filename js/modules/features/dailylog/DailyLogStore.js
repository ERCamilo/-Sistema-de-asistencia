import { auth, db, collection, doc, getDocs, query, runTransaction, where } from '../../data/firebase.js';
import { indexedDBService } from '../../services/IndexedDBService.js';
import { describeDailyEvent } from './DailyLogModel.js';

const STORE = 'dailyLogEvents';
const keyOf = event => [event.uid, event.projectId, event.eventId];
const collectionFor = uid => collection(db, 'users', uid, STORE);
const noWrite = row => ({ write: false, value: row });
const write = row => ({ write: true, value: row });
const revisionId = () => crypto.randomUUID();

export const readLocalDailyLog = ({ uid, projectId, day }) =>
    indexedDBService.query(STORE, 'workDay', [uid, projectId, day]);

/** The token changes on every accepted edit, including trash and restoration. */
export function saveDailyLogEvent(context, fields, previous = null) {
    const { uid, projectId, day, isCurrent } = context;
    const content = describeDailyEvent(fields);
    const eventId = previous?.eventId ?? revisionId();
    return indexedDBService.atomicMutate(STORE, [uid, projectId, eventId], current => {
        if (!isCurrent()) throw Error('Cambió la obra o la fecha. Vuelve a abrir el evento.');
        if ((current?.revision ?? null) !== (previous?.revision ?? null)) throw Error('El evento cambió. Revisa su versión actual.');
        const now = Date.now();
        return write({
            uid, projectId, day, eventId, timeZone:'America/Santo_Domingo', ...content,
            createdAt: current?.createdAt ?? now, createdBy: current?.createdBy ?? uid,
            updatedAt: now, updatedBy: uid, revision: revisionId(),
            baseRevision: current?.pending ? current.baseRevision : current?.revision ?? null,
            deletedAt: fields.deleted ? now : null, pending: true, conflict: false
        });
    });
}

async function pushEvent(row) {
    if (auth.currentUser?.uid !== row.uid) return;
    const ref = doc(collectionFor(row.uid), row.eventId);
    const { pending, conflict, baseRevision, ...payload } = row;
    const accepted = await runTransaction(db, async transaction => {
        const snap = await transaction.get(ref);
        if (auth.currentUser?.uid !== row.uid) throw Error('Cambió la cuenta.');
        const remote = snap.exists() ? snap.data() : null;
        if (remote?.revision === row.revision) return true;
        if ((remote?.revision ?? null) !== baseRevision) return false;
        transaction.set(ref, payload);
        return true;
    });
    if (typeof accepted !== 'boolean') throw Error('La nube no confirmó el evento.');
    await indexedDBService.atomicMutate(STORE, keyOf(row), current => {
        if (current?.revision === row.revision) return write({ ...current, pending: !accepted, conflict: !accepted });
        // An edit made during upload succeeds from the just-confirmed version.
        return accepted && current?.pending && current.baseRevision === baseRevision
            ? write({ ...current, baseRevision: row.revision }) : noWrite(current);
    });
}

let flushing;
export async function syncDailyLogEvents(uid) {
    if (!uid || auth.currentUser?.uid !== uid || globalThis.navigator?.onLine === false) return false;
    while (flushing) await flushing.catch(() => {});
    if (auth.currentUser?.uid !== uid) return false;
    const flight = (async () => {
        const rows = await indexedDBService.query(STORE, 'uid', uid);
        let complete = true;
        for (const row of rows) {
            if (auth.currentUser?.uid !== uid) return false;
            if (!row.pending || row.conflict) continue;
            try { await pushEvent(row); } catch (_) { complete = false; }
        }
        return complete;
    })();
    flushing = flight;
    try { return await flight; }
    finally { if (flushing === flight) flushing = null; }
}

export async function pullDailyLogEvents({ uid, projectId, day, isCurrent }) {
    if (auth.currentUser?.uid !== uid) throw Error('Cambió la cuenta.');
    const snapshot = await getDocs(query(collectionFor(uid), where('projectId','==',projectId), where('day','==',day)));
    if (!isCurrent() || snapshot.metadata.fromCache) return false;
    for (const remote of snapshot.docs.map(item => item.data())) {
        if (!isCurrent()) return false;
        if (remote.uid !== uid || remote.projectId !== projectId || remote.day !== day || !remote.eventId) continue;
        await indexedDBService.atomicMutate(STORE, keyOf(remote), local => {
            if (!isCurrent() || local?.pending) return noWrite(local);
            return write({ ...remote, pending: false, conflict: false, baseRevision: null });
        });
    }
    return true;
}
