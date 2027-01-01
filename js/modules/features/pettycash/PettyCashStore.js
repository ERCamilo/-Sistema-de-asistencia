/**
 * PettyCashStore.js — persistencia durable de caja chica (Fase capa-2: C1+L1).
 *
 * Reemplaza el caché en localStorage por **IndexedDB** (stores per-colección)
 * y añade una **outbox** (cola de escrituras pendientes) para que ningún
 * cambio hecho offline se pierda: cada save/delete se escribe local de
 * inmediato y se encola; `flush()` empuja a Firestore y va vaciando la cola
 * (al guardar, al iniciar sesión y al volver la conexión).
 *
 * No mantiene estado en memoria — eso vive en `state.pettyCash` (PettyCashUI).
 */

import { indexedDBService } from '../../services/IndexedDBService.js';
import { PettyCashRepository } from '../../services/PettyCashRepository.js';
import { auth } from '../../data/firebase.js';
import { saveOutcomeNotifier } from '../../services/SaveOutcomeNotifier.js';
import { APP_CONFIG } from '../../config/Config.js';
import { sendMovementMirror } from './PettyCashMovementMirror.js';
import { PettyCashPersistenceMetrics } from './PettyCashPersistenceMetrics.js';
import { createCrossTabLock } from '../../services/CrossTabLock.js';
import { normalizeOfficialProjectId } from './PettyCashOfficialLink.js';
import { isDetachedRestoreSyncBlocked } from '../../services/DetachedRestoreGuard.js';
import { captureOutboxDataset, captureLocalRestoreIdentity, canDrainOwner, financialStamp, ownerStamp } from '../../services/OutboxOwner.js';
import { assertFilePettyCashShape } from '../../services/SnapshotSanitizer.js';
import { getLocalOwnerUid } from '../../services/LocalDataOwner.js';

const STORE = { projects: 'pettyCashProjects', periods: 'pettyCashPeriods', movements: 'pettyCashMovements' };
const REPO = { projects: PettyCashRepository.projects, periods: PettyCashRepository.periods, movements: PettyCashRepository.movements };
const OUTBOX = 'pettyCashOutbox';
const MIRROR_OUTBOX = 'pettyCashMirrorOutbox';
const LS_KEY = '_pettycash_local_v2'; // caché viejo (a migrar una sola vez)
const OUTBOX_LOCK = 'attendance-app-petty-cash-outbox';
const MIRROR_LOCK = 'attendance-app-petty-cash-mirror-outbox';
const _crossTabLock = createCrossTabLock({ leaseStore: indexedDBService });

// ☠️ M2: tras este número de intentos fallidos, la entrada pasa a 'dead' y
// deja de bloquear la cola (una entrada envenenada — rechazada por reglas,
// payload corrupto — frenaba TODOS los demás cambios pendientes, en silencio).
export const MAX_FLUSH_ATTEMPTS = 5;

// Orígenes de las entradas que encola una restauración de respaldo.
// - merge: la nube conserva cualquier versión más reciente; el respaldo solo
//   aporta lo que falta o lo que en la nube es más antiguo.
// - replace («Borrar y Reemplazar Nube»): la versión del respaldo gana.
export const RESTORE_SOURCE = Object.freeze({
    MERGE: 'backup-restore',
    REPLACE: 'backup-replace'
});

function isRestoreMergeEntry(entry) {
    return entry?.source === RESTORE_SOURCE.MERGE && entry?.op === 'save';
}

function isVersionConflict(error) {
    return error?.code === 'failed-precondition';
}

function isNewerRemote(remoteItem, localItem) {
    const remoteVersion = Number(remoteItem?.updatedAt);
    const localVersion = Number(localItem?.updatedAt);
    return Number.isFinite(remoteVersion) && remoteVersion > 0
        && (!Number.isFinite(localVersion) || localVersion <= 0 || remoteVersion >= localVersion);
}

let _flushing = false;
let _flushRequested = false;
let _flushingMirror = false;

function compactPendingEntries(entries) {
    const groups = new Map();
    entries.forEach((entry) => {
        const groupKey = `${entry.col || ''}\u0000${entry.id || ''}`;
        const current = groups.get(groupKey) || { entry, keys: [], rows: [] };
        current.entry = entry;
        current.keys.push(entry.key);
        current.rows.push(entry);
        groups.set(groupKey, current);
    });
    return [...groups.values()];
}

async function retireGroup(group, valid, except = null) {
    const rows = group.rows.filter(row => row.key !== except);
    if (!rows.length) return;
    if (indexedDBService.retireCashGroup) return indexedDBService.retireCashGroup(rows,valid);
    for (const row of rows) {
        if (!valid()) throw Error('Cambió la cuenta');
        await indexedDBService.delete(OUTBOX,row.key);
    }
}

async function rememberAck(entry,valid) {
    if (!entry.operationId || !indexedDBService.atomicMutate) return;
    await indexedDBService.atomicMutate(OUTBOX,entry.key,row => {
        const same = valid() && row?.ownerUid === entry.ownerUid && row?.operationId === entry.operationId;
        return {write:same,value:same ? {...row,cloudAck:entry.operationId} : null};
    });
}

let _flushDebounceMs = (typeof process !== 'undefined' && process?.env?.NODE_ENV === 'test') ? 0 : 1200;
let _flushTimer = null;
let _flushMirrorTimer = null;
let _flushMirrorRequested = false;

function resolveOwnerUid() {
    const stamp = financialStamp();
    if ('ownerUid' in stamp) return stamp.ownerUid;
    return auth?.currentUser?.uid || getLocalOwnerUid?.() || null;
}

function matchesOwner(entry, uid) {
    if ('ownerUid' in ownerStamp()) return !!uid && entry.ownerUid === uid;
    return !uid || !entry.ownerUid || entry.ownerUid === uid;
}

function cashSessionActive(uid) {
    return !!uid && auth?.currentUser?.uid === uid && canDrainOwner() && !isDetachedRestoreSyncBlocked();
}

// Restore/remote merge must never move the receipt counter backwards or
// erase a valid linkage merely because an older payload does not carry it.
function preserveProjectRegisters(localProject, incomingProject) {
    let next = incomingProject;
    const localCounter = Number(localProject.nextRecordNumber) || 0;
    const incomingCounter = Number(incomingProject.nextRecordNumber) || 0;
    if (localCounter > incomingCounter) next = { ...next, nextRecordNumber: localCounter };
    // The active receipt allocator uses lastMovementRecordNumber, not the
    // legacy nextRecordNumber. Match its positive-integer validity rule.
    const validCounter = value => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
    const localLast = validCounter(localProject.lastMovementRecordNumber);
    const incomingLast = validCounter(incomingProject.lastMovementRecordNumber);
    if (localLast > incomingLast) next = { ...next, lastMovementRecordNumber: localLast };
    const localLink = normalizeOfficialProjectId(localProject?.officialProjectId);
    const incomingLink = normalizeOfficialProjectId(incomingProject?.officialProjectId);
    if (localLink && !incomingLink) next = { ...next, officialProjectId: localLink };
    return next;
}

function mergeCashSnapshot(col, remote, scope, expectedUid, local, queued) {
    const localById = new Map((local || []).filter((item) => item?.id).map(
        (item) => [String(item.id), item]
    ));
    const scopedPeriodIds = col === 'movements' && Array.isArray(scope.periodIds)
        ? new Set(scope.periodIds.map((id) => String(id || '').trim()).filter(Boolean))
        : null;
    // P0 (#415): un snapshot marcado fromCache, hasPendingWrites, sin
    // autoridad explícita o respaldo parcial (retainLocal) nunca debe
    // interpretarse como borrado remoto de registros locales ausentes.
    const retainAllLocal = scope.retainLocal === true
        || scope.fromCache === true
        || scope.hasPendingWrites === true;
    const retainedLocal = retainAllLocal
        ? (local || []).filter((item) => item?.id)
        : (scopedPeriodIds
            ? (local || []).filter((item) => !scopedPeriodIds.has(String(item?.periodId || '')))
            : []);
    const merged = new Map([
        ...retainedLocal.map((item) => [String(item.id), item]),
        ...remote.map((item) => [String(item.id), item])
    ]);

    // A remote snapshot may arrive late, after a newer local edit was acknowledged.
    // Only comparable explicit numeric versions can establish that it is older.
    localById.forEach((item, id) => {
        const remoteItem = merged.get(id);
        const localVersion = Number(item.updatedAt);
        const remoteVersion = Number(remoteItem?.updatedAt);
        if (remoteItem && Number.isFinite(localVersion) && Number.isFinite(remoteVersion)
            && localVersion > 0 && remoteVersion > 0 && localVersion > remoteVersion) merged.set(id, item);
    });

    if (col === 'projects') {
        localById.forEach((localProject, id) => {
            const remoteProject = merged.get(id);
            if (!remoteProject) return;
            const next = preserveProjectRegisters(localProject, remoteProject);
            if (next !== remoteProject) merged.set(id, next);
        });
    }

    if (col === 'movements') {
        localById.forEach((item, id) => {
            if (item.localDraft === true) merged.set(id, item);
        });
    }

    const latestQueued = new Map();
    (queued || [])
        .filter((entry) => entry?.col === col
            && ['pending', 'dead'].includes(entry.status)
            && matchesOwner(entry, expectedUid))
        .sort((left, right) => (left.key || 0) - (right.key || 0))
        .forEach((entry) => latestQueued.set(String(entry.id), entry));
    const remoteById = new Map(remote.map((item) => [String(item.id), item]));
    latestQueued.forEach((entry, id) => {
        if (entry.op === 'delete') {
            merged.delete(id);
            return;
        }
        // Una restauración en modo fusión no pisa una versión igual o más
        // reciente que ya está en la nube; el flush descartará esa entrada.
        if (isRestoreMergeEntry(entry) && isNewerRemote(remoteById.get(id), entry.data)) return;
        const localItem = entry.data || localById.get(id);
        if (localItem) merged.set(id, localItem);
    });

    return [...merged.values()];
}

function restoredCashTasks(pettyCash, ownerUid, replace, now) {
    const source = replace ? RESTORE_SOURCE.REPLACE : RESTORE_SOURCE.MERGE;
    return Object.keys(STORE).flatMap(col => (Array.isArray(pettyCash[col]) ? pettyCash[col] : [])
        .filter(item => String(item?.id || '').trim() && item.localDraft !== true)
        .map(item => {
            const data = replace ? { ...item, updatedAt: now } : { ...item };
            return { op: 'save', col, id: data.id, data, source, ownerUid, ts: now, status: 'pending' };
        }));
}

/** Prepare the queue alongside the exact records that will commit locally.
 * Pending/dead entries and local drafts retain priority; no detached queue. */
function mergeFileCashQueue(col, current, queued, tasks, ownerUid, replace) {
    const records = new Map(current.map(item => [String(item.id), item]));
    const protectedIds = new Set(queued.filter(entry => entry?.col === col
        && ['pending', 'dead'].includes(entry.status) && matchesOwner(entry, ownerUid))
        .map(entry => String(entry.id)));
    const writes = [];
    for (const task of tasks.filter(entry => entry.col === col)) {
        const id = String(task.id), merged = records.get(id);
        if (protectedIds.has(id) || !merged || merged.localDraft === true) continue;
        const data = replace
            ? (col === 'projects' ? preserveProjectRegisters(merged, task.data) : task.data)
            : merged;
        records.set(id, data);
        writes.push({ ...task, data });
        protectedIds.add(id);
    }
    return { records: [...records.values()], tasks: writes };
}

function queueChanged() {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('sa:outbox-change'));
}

async function commitCash(store, col, op, item, opts, ownerUid, receiptId) {
    const valid = captureOutboxDataset();
    const source = opts.source || 'unspecified';
    const base = {op,source,ownerUid,ts:Date.now(),status:'pending',
        operationId:crypto.randomUUID(), ...(receiptId ? {receiptId} : {})};
    const task = {...base,col,id:item.id,...(opts.receiptToken ? {receiptToken:opts.receiptToken} : {}),...(op === 'save' ? {data:item} : {})};
    const mirror = col === 'movements' ? {...base,id:['movement',ownerUid || '',item.id],
        part:'replica',movementId:item.id,data:item,attempts:0,lastError:null} : null;
    let localOk = false;
    try {
        await indexedDBService.commitPettyCash(STORE[col],task,mirror,
            () => (!ownerUid || valid()) && resolveOwnerUid() === ownerUid);
        localOk = true;
    } catch (error) {
        console.warn('Caja chica sin confirmar', error);
    }
    PettyCashPersistenceMetrics.record({operation:op,collection:col,source,
        stage:localOk ? 'local-success' : 'local-failure',status:localOk ? 'ok' : 'error'});
    if (opts.announce) saveOutcomeNotifier.recordLocalResult({localOk,receiptId,
        cloudExpected:localOk && cashSessionActive(ownerUid),label:opts.announce});
    if (!localOk) return {localOk:false,queuedOffline:false};
    queueChanged();
    store.scheduleFlush(opts);
    if (mirror) store.scheduleFlushMirror(opts);
    return {localOk:true};
}

function clearScheduledFlush() {
    if (_flushTimer !== null) {
        clearTimeout(_flushTimer);
        _flushTimer = null;
    }
}

function clearScheduledFlushMirror() {
    if (_flushMirrorTimer !== null) {
        clearTimeout(_flushMirrorTimer);
        _flushMirrorTimer = null;
    }
}

export const PettyCashStore = {

    /** Carga las 3 colecciones desde IndexedDB. */
    async loadLocal({ strict = false } = {}) {
        try {
            const [projects, periods, movements] = await Promise.all([
                indexedDBService.getAll(STORE.projects),
                indexedDBService.getAll(STORE.periods),
                indexedDBService.getAll(STORE.movements)
            ]);
            if (strict && ![projects, periods, movements].every(Array.isArray)) {
                throw new Error('Respuesta inválida al leer la Caja Chica local.');
            }
            return { projects: projects || [], periods: periods || [], movements: movements || [] };
        } catch (e) {
            if (strict) throw e;
            console.warn('⚠️ PettyCashStore.loadLocal:', e);
            return { projects: [], periods: [], movements: [] };
        }
    },

    /**
     * Persiste un borrador exclusivamente en IndexedDB.
     *
     * Se usa mientras una factura está en OCR/revisión: todavía no es un
     * movimiento contable confirmado y por eso no debe consumir escrituras de
     * Firebase ni publicarse en el espejo de Supabase.
     */
    async saveLocal(col, item, opts = {}) {
        if (!STORE[col] || !item || !item.id) return false;
        const source = opts.source || 'unspecified';
        PettyCashPersistenceMetrics.record({
            operation: 'save', collection: col, stage: 'requested', source
        });
        const startedAt = Date.now();
        try {
            await indexedDBService.update(STORE[col], item);
            PettyCashPersistenceMetrics.record({
                operation: 'save', collection: col, stage: 'local-success', source,
                durationMs: Date.now() - startedAt
            });
            return true;
        } catch (e) {
            PettyCashPersistenceMetrics.record({
                operation: 'save', collection: col, stage: 'local-failure', source,
                status: 'error', durationMs: Date.now() - startedAt
            });
            console.warn('pc save local-only:', e);
            return false;
        }
    },

    /**
     * Guarda un item: local (durable) + encola para la nube + intenta flush.
     * opts.announce (string opcional): anuncia el resultado REAL vía el toast
     * honesto — local OK al instante; el color final (verde nube / amarillo
     * solo-local) lo decide el flush al drenar la outbox.
     */
    async save(col, item, opts = {}) {
        const ownerUid = resolveOwnerUid();
        if (!STORE[col] || !item || !item.id) return;
        const receiptId = opts.announce && ownerUid && cashSessionActive(ownerUid)
            ? saveOutcomeNotifier.trackSave?.({ownerUid,required:col === 'movements' && indexedDBService.commitPettyCash && APP_CONFIG?.PETTY_CASH_MIRROR_URL
                ? ['cash','replica'] : ['cash'],cash:true,
                valid:()=>cashSessionActive(ownerUid)}) : undefined;
        if (typeof indexedDBService.commitPettyCash === 'function') {
            return commitCash(this,col,'save',item,opts,ownerUid,receiptId);
        }
        let queued = false;
        const source = opts.source || 'unspecified';
        PettyCashPersistenceMetrics.record({
            operation: 'save', collection: col, stage: 'requested', source
        });
        let localOk = true;
        const localStartedAt = Date.now();
        try {
            await indexedDBService.update(STORE[col], item);
            PettyCashPersistenceMetrics.record({
                operation: 'save', collection: col, stage: 'local-success', source,
                durationMs: Date.now() - localStartedAt
            });
        } catch (e) {
            localOk = false;
            PettyCashPersistenceMetrics.record({
                operation: 'save', collection: col, stage: 'local-failure', source,
                status: 'error', durationMs: Date.now() - localStartedAt
            });
            console.warn('pc save local:', e);
        }
        // A voice draft needs durable local confirmation before any remote queue.
        if (opts.requireLocal && !localOk) {
            if (opts.announce) saveOutcomeNotifier.recordLocalResult({ localOk: false, cloudExpected: !!auth?.currentUser, label: opts.announce });
            return { localOk: false };
        }
        try {
            await indexedDBService.update(OUTBOX, {
                op: 'save', col, id: item.id, data: item, source,
                ownerUid, ...(receiptId ? {receiptId} : {}),
                ts: Date.now(), status: 'pending'
            });
            queued = true;
            PettyCashPersistenceMetrics.record({
                operation: 'queue', collection: 'outbox', stage: 'queue-success', source
            });
        } catch (e) {
            PettyCashPersistenceMetrics.record({
                operation: 'queue', collection: 'outbox', stage: 'queue-failure', source,
                status: 'error'
            });
            console.warn('pc enqueue:', e);
        }
        if (col === 'movements') {
            await this.enqueueMovementMirror('save', item, { source, ownerUid })
                .catch((e) => console.warn('pc mirror enqueue:', e));
        }
        if (opts.announce) {
            saveOutcomeNotifier.recordLocalResult({
                localOk,
                receiptId, queuedOffline:queued ? undefined : false,
                cloudExpected: queued && !!(auth && auth.currentUser),
                label: opts.announce
            });
        }
        this.scheduleFlush(opts);
        if (col === 'movements') this.scheduleFlushMirror(opts);
        return queued ? { localOk } : { localOk, queuedOffline:false };
    },

    /** Borra un item: local + encola delete + intenta flush.
     *  opts.announce: igual que en save(). */
    async remove(col, id, opts = {}) {
        const ownerUid = resolveOwnerUid();
        if (!STORE[col] || !id) return;
        const receiptId = opts.announce && ownerUid && cashSessionActive(ownerUid)
            ? saveOutcomeNotifier.trackSave?.({ownerUid,required:col === 'movements' && indexedDBService.commitPettyCash && APP_CONFIG?.PETTY_CASH_MIRROR_URL
                ? ['cash','replica'] : ['cash'],cash:true,
                valid:()=>cashSessionActive(ownerUid)}) : undefined;
        if (typeof indexedDBService.commitPettyCash === 'function') {
            return commitCash(this,col,'delete',{id},opts,ownerUid,receiptId);
        }
        let queued = false;
        const source = opts.source || 'unspecified';
        PettyCashPersistenceMetrics.record({
            operation: 'delete', collection: col, stage: 'requested', source
        });
        let removedSnapshot = null;
        if (col === 'movements') {
            try { removedSnapshot = await indexedDBService.get(STORE[col], id); } catch { /* noop */ }
        }
        let localOk = true;
        const localStartedAt = Date.now();
        try {
            await indexedDBService.delete(STORE[col], id);
            PettyCashPersistenceMetrics.record({
                operation: 'delete', collection: col, stage: 'local-success', source,
                durationMs: Date.now() - localStartedAt
            });
        } catch (e) {
            localOk = false;
            PettyCashPersistenceMetrics.record({
                operation: 'delete', collection: col, stage: 'local-failure', source,
                status: 'error', durationMs: Date.now() - localStartedAt
            });
            console.warn('pc del local:', e);
        }
        try {
            await indexedDBService.update(OUTBOX, {
                op: 'delete', col, id, source,
                expectedUpdatedAt:removedSnapshot?.updatedAt || removedSnapshot?.createdAt || null,
                expectedOperationId:removedSnapshot?.cashOperationId || null,
                ownerUid, ...(receiptId ? {receiptId} : {}),
                ts: Date.now(), status: 'pending'
            });
            queued = true;
            PettyCashPersistenceMetrics.record({
                operation: 'queue', collection: 'outbox', stage: 'queue-success', source
            });
        } catch (e) {
            PettyCashPersistenceMetrics.record({
                operation: 'queue', collection: 'outbox', stage: 'queue-failure', source,
                status: 'error'
            });
            console.warn('pc enqueue del:', e);
        }
        if (col === 'movements') {
            await this.enqueueMovementMirror('delete', removedSnapshot || { id }, { source, ownerUid })
                .catch((e) => console.warn('pc mirror delete enqueue:', e));
        }
        if (opts.announce) {
            saveOutcomeNotifier.recordLocalResult({
                localOk,
                receiptId, queuedOffline:queued ? undefined : false,
                cloudExpected: queued && !!(auth && auth.currentUser),
                label: opts.announce
            });
        }
        this.scheduleFlush(opts);
        if (col === 'movements') this.scheduleFlushMirror(opts);
        if (!queued) return {localOk,queuedOffline:false};
    },

    /** Compacta por id la última operación que falta reflejar en Supabase. */
    async enqueueMovementMirror(op, movement, opts = {}) {
        if (!movement?.id) return;
        const ownerUid = 'ownerUid' in opts ? opts.ownerUid : resolveOwnerUid();
        const source = opts.source || 'unspecified';
        const now = Date.now();
        try {
            await indexedDBService.update(MIRROR_OUTBOX, {
                id: 'ownerUid' in ownerStamp()
                    ? ['movement',ownerUid || '',movement.id] : movement.id,
                movementId: movement.id,
                op: op === 'delete' ? 'delete' : 'save',
                data: { ...movement },
                ownerUid,
                source,
                ts: now,
                status: 'pending',
                attempts: 0,
                lastError: null
            });
            PettyCashPersistenceMetrics.record({
                operation: 'queue',
                collection: 'mirror',
                stage: 'queue-success',
                source
            });
        } catch (error) {
            PettyCashPersistenceMetrics.record({
                operation: 'queue',
                collection: 'mirror',
                stage: 'queue-failure',
                source,
                status: 'error'
            });
            throw error;
        }
    },

    /** Programa un flush consolidado para el espejo de Supabase. */
    scheduleFlushMirror(opts = {}) {
        const delayMs = opts.immediate ? 0 : (
            Number.isFinite(Number(opts.debounceMs)) ? Math.max(0, Number(opts.debounceMs)) : _flushDebounceMs
        );
        if (delayMs <= 0) {
            clearScheduledFlushMirror();
            return this.flushMirror();
        }
        clearScheduledFlushMirror();
        _flushMirrorTimer = setTimeout(() => {
            _flushMirrorTimer = null;
            this.flushMirror();
        }, delayMs);
        return null;
    },

    /**
     * Drena el espejo de Supabase sin bloquear ni alterar la cola principal de
     * Firebase. Una edición posterior con el mismo id reemplaza la anterior.
     */
    async flushMirror(report) {
        clearScheduledFlushMirror();
        if (_flushingMirror) {
            _flushMirrorRequested = true;
            return;
        }
        const user = auth?.currentUser;
        const url = APP_CONFIG?.PETTY_CASH_MIRROR_URL;
        if (!user || typeof user.getIdToken !== 'function' || !url) return;
        if (isDetachedRestoreSyncBlocked()) return; // M2: igual que flush()
        const expectedUid = user.uid;
        const dataset = captureOutboxDataset();
        const valid = () => dataset() && cashSessionActive(expectedUid);
        _flushingMirror = true;
        try {
            await _crossTabLock.run(MIRROR_LOCK, async () => {
                do {
                    _flushMirrorRequested = false;
                    if (!valid()) return;
                    let pending = [];
                    try { pending = (await indexedDBService.getAll(MIRROR_OUTBOX)) || []; } catch { pending = []; }
                    // Las peticiones de borrado de comprobantes (M3) comparten el store
                    // pero las drena PettyCashReceiptRemoteDelete contra otra función.
                    pending = pending
                        .filter((entry) => entry?.status === 'pending' && !entry?.kind && matchesOwner(entry, expectedUid))
                        .sort((left, right) => (Number(left.ts) || 0) - (Number(right.ts) || 0));
                    if (pending.length === 0) return;

                    const idToken = await user.getIdToken();
                    if (!valid()) return;
                    let transientFailure = false;

                    for (const entry of pending) {
                        if (!valid()) return;
                        const source = entry.source || 'unspecified';
                        const startedAt = Date.now();
                        try {
                            PettyCashPersistenceMetrics.record({
                                operation: 'mirror',
                                collection: 'mirror',
                                stage: 'cloud-attempt',
                                source
                            });
                            if (entry.op === 'delete' && entry.operationId) {
                                const current = await indexedDBService.get(MIRROR_OUTBOX,entry.id);
                                if (current?.operationId !== entry.operationId) continue;
                                const waiting = await indexedDBService.getAll(OUTBOX);
                                if (waiting.some(row => row.operationId === entry.operationId)) continue;
                                if (!valid()) return;
                            }
                            const payload = entry.movementId ? {...entry, id:entry.movementId} : entry;
                            await sendMovementMirror({ url, entry:payload, idToken });
                            PettyCashPersistenceMetrics.record({
                                operation: 'mirror',
                                collection: 'mirror',
                                stage: 'cloud-success',
                                source,
                                durationMs: Date.now() - startedAt
                            });
                            if (!valid()) return;
                            // No borrar una edición más nueva que haya reemplazado esta
                            // entrada mientras la petición estaba en vuelo.
                            if (entry.operationId) {
                                const removed = await indexedDBService.atomicMutate(MIRROR_OUTBOX,entry.id,current => {
                                    const same = valid() && current?.operationId === entry.operationId && current.ownerUid === expectedUid;
                                    return {write:false,remove:same,value:same};
                                });
                                if (!removed) continue;
                                if (report) report.replicas++;
                                saveOutcomeNotifier.recordCloudResult(true,entry);
                                continue;
                            }
                            const current = await indexedDBService.get(MIRROR_OUTBOX, entry.id).catch(() => null);
                            if (current && current.ts === entry.ts && current.op === entry.op) {
                                await indexedDBService.delete(MIRROR_OUTBOX, entry.id);
                                if (report) report.replicas++;
                            }
                        } catch (error) {
                            PettyCashPersistenceMetrics.record({
                                operation: 'mirror',
                                collection: 'mirror',
                                stage: 'cloud-failure',
                                source,
                                status: 'error',
                                durationMs: Date.now() - startedAt
                            });
                            if (!valid()) return;
                            const current = await indexedDBService.get(MIRROR_OUTBOX, entry.id).catch(() => null);
                            if (!current || current.ts !== entry.ts || current.op !== entry.op) {
                                continue;
                            }
                            if (entry.operationId) saveOutcomeNotifier.recordCloudResult(false,entry);
                            const attempts = (Number(entry.attempts) || 0) + 1;
                            const updated = {
                                ...entry,
                                attempts,
                                lastError: String(error?.message || error),
                                status: error?.message === 'MOVEMENT_VERSION_CONFLICT' || attempts >= MAX_FLUSH_ATTEMPTS ? 'dead' : 'pending'
                            };
                            if (entry.operationId) {
                                await indexedDBService.atomicMutate(MIRROR_OUTBOX,entry.id,row => ({
                                    write:row?.operationId === entry.operationId,value:updated
                                }));
                            } else await indexedDBService.update(MIRROR_OUTBOX, updated).catch(() => null);
                            if (updated.status === 'dead') {
                                console.error(`☠️ Espejo de Caja Chica: ${entry.id} agotó sus reintentos.`, error);
                                continue;
                            }
                            console.warn(`⚠️ Espejo de Caja Chica: ${entry.id} se reintentará.`, error);
                            transientFailure = true;
                            break;
                        }
                    }
                    if (transientFailure) break;
                } while (_flushMirrorRequested);
            });
        } catch (error) {
            console.warn('⚠️ No se pudo iniciar el espejo de Caja Chica:', error);
        } finally {
            _flushingMirror = false;
            queueChanged();
            if (_flushMirrorRequested) {
                _flushMirrorRequested = false;
                queueMicrotask(() => this.flushMirror());
            }
        }
    },

    /** Explicit local backup restore, never remote authority. Merge runs inside the
     * same transaction as the main dataset; no session or cloud write is required. */
    prepareLocalRestore(pettyCash, { retainLocal = false, isDatasetCurrent = () => true, cloudMode = 'none' } = {}) {
        assertFilePettyCashShape(pettyCash);
        const expectedUid = ownerStamp().ownerUid ?? null;
        const identity = captureLocalRestoreIdentity();
        const queueMode = retainLocal && cloudMode === 'replace' ? 'merge' : cloudMode;
        const queue = queueMode !== 'none';
        if (!['none', 'merge', 'replace'].includes(queueMode) || (queue && !cashSessionActive(expectedUid))) {
            throw new Error('No se puede restaurar y sincronizar Caja Chica sin una cuenta verificada');
        }
        const replace = queueMode === 'replace';
        const tasks = queue ? restoredCashTasks(pettyCash, expectedUid, replace, Date.now()) : [];
        return {
            data: pettyCash,
            isCurrent: () => identity.isCurrent() && isDatasetCurrent() && (!queue || cashSessionActive(expectedUid)),
            isLocalDatasetCurrent: () => identity.isLocalDatasetCurrent() && isDatasetCurrent(),
            subscribe: identity.subscribe,
            canEnqueue: () => identity.isCurrent() && cashSessionActive(expectedUid),
            queueForCollection: queue ? (col, records, pending) => mergeFileCashQueue(
                col, records, pending, tasks, expectedUid, replace
            ) : null,
            flushCommittedQueue: () => { if (queue && cashSessionActive(expectedUid)) this.flush(); },
            merge: (col, local, queued) => mergeCashSnapshot(
                col, pettyCash[col].filter(item => item?.id), { retainLocal }, expectedUid, local, queued
            )
        };
    },

    /**
     * Aplica un snapshot remoto sin pisar trabajo local todavía no confirmado.
     *
     * Las entradas finales del outbox prevalecen sobre el snapshot; un delete
     * pendiente tampoco puede resucitar. Los borradores OCR marcados
     * `localDraft` se conservan aunque, por diseño, aún no existan en Firebase.
     */
    async applyRemote(col, list, scope = {}) {
        if (!STORE[col]) return [];
        const remote = Array.isArray(list) ? list.filter((item) => item?.id) : [];
        const bound = 'ownerUid' in ownerStamp();
        const expectedUid = scope.expectedUid || (bound ? ownerStamp().ownerUid : null);
        const isCurrent = () => (!bound || cashSessionActive(expectedUid))
            && (typeof scope.isCurrent !== 'function' || scope.isCurrent());
        if (!isCurrent()) return null;
        try {
            const mergeFn = (local, queued) => mergeCashSnapshot(col, remote, scope, expectedUid, local, queued);
            return bound || typeof scope.isCurrent === 'function'
                ? await indexedDBService.reconcilePettyCashSnapshot(STORE[col], mergeFn, { isCurrent })
                : await indexedDBService.reconcilePettyCashSnapshot(STORE[col], mergeFn);
        } catch (error) {
            if (error?.code === 'stale-session') return null;
            throw error;
        }
    },

    /**
     * Vacía la outbox hacia Firestore. No-op sin sesión (deja pendiente).
     *
     * ☠️ M2 (Auditoría): cada fallo incrementa entry.attempts y registra
     * entry.lastError. Tras MAX_FLUSH_ATTEMPTS la entrada pasa a 'dead' y el
     * drenado CONTINÚA con la siguiente (antes una entrada envenenada
     * bloqueaba la cola completa para siempre). Un fallo "joven" (transitorio,
     * p. ej. sin red) sigue cortando el ciclo para no martillar.
     */
    /** Configura el debounce de consolidación de la outbox (ms; 0 = inmediato). */
    setFlushDebounceMs(ms) {
        const parsed = Number(ms);
        _flushDebounceMs = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        if (_flushDebounceMs === 0) {
            const hadFlush = _flushTimer !== null;
            const hadMirror = _flushMirrorTimer !== null;
            clearScheduledFlush();
            clearScheduledFlushMirror();
            if (hadFlush) this.flush();
            if (hadMirror) this.flushMirror();
        }
    },

    /** Cancela flushes diferidos pendientes (logout / cambio de cuenta). */
    cancelScheduledFlush() {
        clearScheduledFlush();
        clearScheduledFlushMirror();
    },

    /** Programa un flush consolidado para agrupar ediciones seguidas del mismo doc. */
    scheduleFlush(opts = {}) {
        const delayMs = opts.immediate ? 0 : (
            Number.isFinite(Number(opts.debounceMs)) ? Math.max(0, Number(opts.debounceMs)) : _flushDebounceMs
        );
        if (delayMs <= 0) {
            clearScheduledFlush();
            return this.flush();
        }
        clearScheduledFlush();
        _flushTimer = setTimeout(() => {
            _flushTimer = null;
            this.flush();
        }, delayMs);
        return null;
    },

    async flush(report) {
        clearScheduledFlush();
        if (_flushing) {
            _flushRequested = true;
            return;
        }
        if (!auth || !auth.currentUser) return; // sin sesión → reintentar luego
        // M2: restauración desconectada sin decidir → la cola espera la elección.
        if (isDetachedRestoreSyncBlocked()) return;
        const expectedUid = auth.currentUser.uid;
        const dataset = captureOutboxDataset();
        const valid = () => dataset() && cashSessionActive(expectedUid);
        _flushing = true;
        try {
            await _crossTabLock.run(OUTBOX_LOCK, async () => {
                if (!cashSessionActive(expectedUid)) return;
                do {
                    _flushRequested = false;
                    if (!cashSessionActive(expectedUid)) return;
                    let pending = [];
                    try { pending = (await indexedDBService.getAll(OUTBOX)) || []; } catch { pending = []; }
                    pending = pending
                        .filter(e => e && e.status === 'pending' && matchesOwner(e, expectedUid))
                        .sort((a, b) => (a.key || 0) - (b.key || 0));
                    const compacted = compactPendingEntries(pending);
                    let transientFailure = false;

                    for (const group of compacted) {
                        if (!cashSessionActive(expectedUid)) return;
                        const entry = group.entry;
                        const superseded = group.keys.length - 1;
                        if (superseded > 0) {
                            PettyCashPersistenceMetrics.record({
                                operation: 'queue',
                                collection: 'outbox',
                                stage: 'compacted',
                                source: entry.source,
                                count: superseded
                            });
                        }
                        const repo = REPO[entry.col];
                        if (!repo || !valid()) return;
                        let confirmed = !!entry.operationId && entry.cloudAck === entry.operationId;
                        try {
                            if (!confirmed) {
                                const context = {source:entry.source,ownerUid:entry.ownerUid,
                                    operationId:entry.operationId,valid};
                                if (entry.op === 'delete') {
                                    await repo.deleteOne(entry.id,{...context,
                                        expectedUpdatedAt:entry.expectedUpdatedAt,
                                        expectedOperationId:entry.expectedOperationId});
                                } else if (entry.data) {
                                    await repo.saveOne(entry.data,context);
                                } else throw Error('Faltan datos del movimiento');
                                confirmed = true;
                            }
                            if (!valid()) return;
                            // El espejo de Supabase no compara versiones: un movimiento
                            // restaurado solo se refleja cuando Firestore ya lo aceptó.
                            if (entry.col === 'movements' && entry.op === 'save'
                                && Object.values(RESTORE_SOURCE).includes(entry.source)) {
                                await this.enqueueMovementMirror('save', entry.data, { source: entry.source, ownerUid: expectedUid });
                                this.flushMirror();
                            }
                            await retireGroup(group,valid);
                            if (!valid()) return;
                            if (report) report.cash++;
                            if (entry.col === 'movements' && entry.op === 'delete' && entry.operationId) {
                                await this.flushMirror(report);
                            }
                            // 💬 Toast honesto: si hay un guardado anunciado esperando,
                            // confirmar que la nube ya lo tiene (el notifier ignora el
                            // reporte si no hay nada pendiente).
                            saveOutcomeNotifier.recordCloudResult(true, entry);
                        } catch (e) {
                            if (!cashSessionActive(expectedUid)) return;
                            if (!valid()) return;
                            if (confirmed) {
                                // El servidor aceptó la operación. Si la limpieza aborta, conservar
                                // el grupo y, si es posible, persistir el acuse para reintentar solo el cierre.
                                try { await rememberAck(entry,valid); } catch { /* el grupo sigue íntegro */ }
                                if (valid()) saveOutcomeNotifier.recordCloudResult(false,{...entry,cleanupPending:true});
                                return;
                            }
                            if (isRestoreMergeEntry(entry) && isVersionConflict(e)) {
                                // La nube ya tiene una versión más reciente: en modo fusión
                                // gana la nube y la entrada del respaldo queda resuelta.
                                await retireGroup(group,valid);
                                PettyCashPersistenceMetrics.record({
                                    operation: 'flush', collection: 'outbox', stage: 'restore-superseded',
                                    source: entry.source
                                });
                                continue;
                            }
                            // Las operaciones anteriores del mismo documento ya están
                            // representadas por la última. Quitarlas evita que vuelvan
                            // a generar escrituras cuando se reintente.
                            await retireGroup(group,valid,entry.key);
                            saveOutcomeNotifier.recordCloudResult(false, entry);
                            const attempts = (Number(entry.attempts) || 0) + 1;
                            const updated = { ...entry, attempts, lastError: String(e?.message || e) };
                            if (attempts >= MAX_FLUSH_ATTEMPTS) {
                                updated.status = 'dead';
                                PettyCashPersistenceMetrics.record({
                                    operation: 'flush', collection: 'outbox', stage: 'dead',
                                    source: entry.source, status: 'error'
                                });
                                console.error(`☠️ PettyCashStore.flush — entrada ${entry.key} marcada DEAD tras ${attempts} intentos (ya no bloquea la cola):`, e);
                                try { await indexedDBService.update(OUTBOX, updated); } catch { /* noop */ }
                                continue; // la cola sigue con la próxima entrada
                            }
                            PettyCashPersistenceMetrics.record({
                                operation: 'flush', collection: 'outbox', stage: 'retry',
                                source: entry.source, status: 'error'
                            });
                            console.warn(`⚠️ PettyCashStore.flush — entrada ${entry.key} falló (intento ${attempts}/${MAX_FLUSH_ATTEMPTS}), se reintentará:`, e);
                            try { await indexedDBService.update(OUTBOX, updated); } catch { /* noop */ }
                            transientFailure = true;
                            break; // fallo transitorio: cortar y reintentar en el próximo flush
                        }
                    }
                    if (transientFailure) break;
                } while (_flushRequested);
            });
        } finally {
            _flushing = false;
            queueChanged();
            // Una petición puede llegar entre la última comprobación del bucle
            // y este finally. Programarla evita dejar la entrada dormida hasta
            // otro evento de red/guardado.
            if (_flushRequested) {
                _flushRequested = false;
                queueMicrotask(() => this.flush());
            }
        }
    },

    /**
     * Encola para la nube la caja chica que una restauración ya aplicó en local.
     *
     * Sin esto, el primer snapshot de Firestore reemplazaba la colección local y
     * borraba lo restaurado que la nube no tenía. Los ids con trabajo local ya
     * encolado se omiten: ese cambio pendiente sigue siendo el que manda.
     * En modo `replace` se estampa `updatedAt` para que la versión del respaldo
     * gane también en los demás dispositivos; nunca se borran documentos de la
     * nube que el respaldo no trae.
     *
     * @returns {Promise<{queued: number, skipped: number}>}
     */
    async enqueueRestored(pettyCash, { mode = 'merge', now = Date.now(), awaitFlush = false, isCurrent = null, subscribe = null } = {}) {
        const assertCurrent = () => { if (isCurrent && !isCurrent()) throw new Error('Cambió la cuenta durante la restauración de Caja Chica'); };
        assertCurrent();
        const ownerUid = resolveOwnerUid();
        const result = { queued: 0, skipped: 0 };
        if (!pettyCash || typeof pettyCash !== 'object') return result;
        const replace = mode === 'replace';
        if (isCurrent) {
            const guarded = await indexedDBService.enqueueRestoredPettyCash(
                restoredCashTasks(pettyCash, ownerUid, replace, now),
                { isCurrent, subscribe, matchesOwner: entry => matchesOwner(entry, ownerUid), replace });
            if (guarded.queued > 0 && isCurrent()) {
                const flushing = this.flush();
                if (awaitFlush) await flushing;
            }
            return guarded;
        }
        const source = replace ? RESTORE_SOURCE.REPLACE : RESTORE_SOURCE.MERGE;
        const outbox = (await indexedDBService.getAll(OUTBOX)) || [];
        const queuedIds = new Set(outbox
            .filter((entry) => ['pending', 'dead'].includes(entry?.status) && matchesOwner(entry, ownerUid))
            .map((entry) => `${entry.col}\u0000${entry.id}`));
        for (const col of Object.keys(STORE)) {
            const items = Array.isArray(pettyCash[col]) ? pettyCash[col] : [];
            for (const original of items) {
                const id = String(original?.id || '').trim();
                if (!id || original.localDraft === true) continue;
                if (queuedIds.has(`${col}\u0000${id}`)) {
                    result.skipped++;
                    continue;
                }
                const item = replace ? { ...original, updatedAt: now } : { ...original };
                if (replace) await indexedDBService.update(STORE[col], item);
                await indexedDBService.update(OUTBOX, {
                    op: 'save', col, id: item.id, data: item, source,
                    ownerUid,
                    ts: now, status: 'pending'
                });
                queuedIds.add(`${col}\u0000${id}`);
                result.queued++;
            }
        }
        if (result.queued > 0) {
            const flushing = this.flush();
            if (awaitFlush) await flushing;
        }
        return result;
    },

    /** ¿Hay escrituras pendientes en pettyCashOutbox para el uid dado? (solo IDB, 0 red) */
    async hasPendingOutbox(uid = auth?.currentUser?.uid || null) {
        try {
            const all = (await indexedDBService.getAll(OUTBOX)) || [];
            return all.some(e => e && e.status === 'pending' && matchesOwner(e, uid));
        } catch { return false; }
    },

    /** ¿Hay reflejos pendientes en pettyCashMirrorOutbox para el uid dado? (solo IDB, 0 red) */
    async hasPendingMirror(uid = auth?.currentUser?.uid || null) {
        try {
            const all = (await indexedDBService.getAll(MIRROR_OUTBOX)) || [];
            return all.some(e => e && e.status === 'pending' && !e.kind && matchesOwner(e, uid));
        } catch { return false; }
    },

    /** ¿Cuántas escrituras quedan pendientes? (para UI/diagnóstico) */
    async pendingCount() {
        try {
            const all = (await indexedDBService.getAll(OUTBOX)) || [];
            return all.filter(e => e && e.status === 'pending' && matchesOwner(e, ownerStamp().ownerUid)).length;
        } catch { return 0; }
    },

    /** ¿Cuántas entradas quedaron muertas (descartadas tras N intentos)? */
    async deadCount() {
        try {
            const all = (await indexedDBService.getAll(OUTBOX)) || [];
            return all.filter(e => e && e.status === 'dead' && matchesOwner(e, ownerStamp().ownerUid)).length;
        } catch { return 0; }
    },

    /**
     * Revive las entradas 'dead' (attempts en cero, status 'pending') para
     * reintentarlas — p. ej. después de corregir reglas de Firestore.
     * @returns {Promise<number>} cuántas revivió
     */
    async retryAll() {
        const uid = auth?.currentUser?.uid;
        const valid = captureOutboxDataset();
        if (!cashSessionActive(uid) || !valid()) return;
        for (const name of [OUTBOX,MIRROR_OUTBOX]) {
            for (const row of await indexedDBService.getAll(name)) {
                if (row.status !== 'dead' || row.ownerUid !== uid) continue;
                await indexedDBService.atomicMutate(name,name === OUTBOX ? row.key : row.id, current => {
                    const same = valid() && cashSessionActive(uid) && current?.ownerUid === uid
                        && current.status === 'dead' && current.ts === row.ts && current.operationId === row.operationId;
                    return {write:same,value:same ? {...current,status:'pending',attempts:0,nextRetryAt:0,lastError:null} : null};
                });
            }
        }
        const report = {cash:0,replicas:0};
        if (valid() && cashSessionActive(uid)) await this.flush(report);
        if (valid() && cashSessionActive(uid)) await this.flushMirror(report);
        return report;
    },

    async requeueDeadEntries() {
        let revived = 0;
        try {
            const all = (await indexedDBService.getAll(OUTBOX)) || [];
            for (const entry of all) {
                if (!entry || entry.status !== 'dead' || !matchesOwner(entry, ownerStamp().ownerUid)) continue;
                try {
                    await indexedDBService.update(OUTBOX, { ...entry, status: 'pending', attempts: 0, lastError: null });
                    revived++;
                } catch { /* noop */ }
            }
        } catch { /* noop */ }
        if (revived > 0) this.flush();
        return revived;
    },

    /** Migración única: si hay datos viejos en localStorage y el IDB está vacío,
     *  los mueve a los stores nuevos y borra la clave vieja. */
    async migrateFromLocalStorage() {
        let raw;
        try { raw = localStorage.getItem(LS_KEY); } catch { return; }
        if (!raw) return;
        try {
            const d = JSON.parse(raw) || {};
            const existing = await indexedDBService.getAll(STORE.movements).catch(() => []);
            if (existing && existing.length) { try { localStorage.removeItem(LS_KEY); } catch { /* noop */ } return; }
            if (Array.isArray(d.projects) && d.projects.length) await indexedDBService.batchUpdate(STORE.projects, d.projects);
            if (Array.isArray(d.periods) && d.periods.length) await indexedDBService.batchUpdate(STORE.periods, d.periods);
            if (Array.isArray(d.movements) && d.movements.length) await indexedDBService.batchUpdate(STORE.movements, d.movements);
            try { localStorage.removeItem(LS_KEY); } catch { /* noop */ }
            console.log('✅ Caja chica migrada de localStorage a IndexedDB');
        } catch (e) {
            console.warn('⚠️ PettyCashStore.migrateFromLocalStorage:', e);
        }
    }
};

// 🌐 M2: drenar la outbox al volver la conexión. El docstring siempre
// prometió "al volver la conexión", pero nadie escuchaba el evento — los
// cambios hechos offline esperaban hasta el próximo save o login.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => {
        try { PettyCashStore.flush(); } catch { /* noop */ }
        try { PettyCashStore.flushMirror(); } catch { /* noop */ }
    });
}

export default PettyCashStore;
