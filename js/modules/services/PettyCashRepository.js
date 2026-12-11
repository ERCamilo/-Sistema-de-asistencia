import {captureWriterAuth,assertWriterCurrent} from './WriterAuthContext.js';
import {sameMigrationCopy} from './SchemaMigration.js';
import {sanitizePettyCashForSnapshot} from './SnapshotSanitizer.js';
/**
 * 💵 PettyCashRepository.js — Caja chica (Fase 1, Paso 2)
 *
 * Capa de acceso per-doc para el modelo de 3 niveles:
 *   users/{uid}/projects/{projectId}     → sub-repo .projects
 *   users/{uid}/cashPeriods/{periodId}   → sub-repo .periods
 *   users/{uid}/pettyCash/{txId}         → sub-repo .movements
 *
 * Mismo patrón que EmployeeRepository: API pura de IO contra Firestore,
 * sin conocer el state global. Cada doc es plano (los niveles se enlazan
 * por id: period.projectId, movement.periodId), así que NO hay arreglos
 * anidados. El upsert transaccional rechaza versiones antiguas comparables
 * y conserva el cambio local en el outbox para revisión.
 */

import {
    auth, db,
    doc, setDoc, deleteDoc, collection, getDocs, onSnapshot, query, where, runTransaction
} from '../data/firebase.js';
import { SyncStatus } from './SyncStatus.js';
import { PettyCashPersistenceMetrics } from '../features/pettycash/PettyCashPersistenceMetrics.js';

/**
 * Crea un sub-repositorio per-doc para una colección dada.
 * @param {string} COLLECTION nombre de la subcolección bajo users/{uid}
 */
function makeRepo(COLLECTION, metricCollection) {

    function colRef() {
        if (!auth.currentUser) return null;
        return collection(db, 'users', auth.currentUser.uid, COLLECTION);
    }

    function docRef(id) {
        if (!auth.currentUser) return null;
        if (!id) return null;
        return doc(db, 'users', auth.currentUser.uid, COLLECTION, String(id));
    }

    function snapshotToList(snap) {
        const list = [];
        if (snap && typeof snap.forEach === 'function') {
            snap.forEach(d => {
                const data = typeof d.data === 'function' ? d.data() : d;
                if (data) list.push(data);
            });
        }
        return list;
    }

    async function loadRef(ref, source, { throwOnError = false } = {}) {
        if (!ref) {
            if (throwOnError) throw new Error(`PettyCashRepository[${COLLECTION}] no active ref`);
            return [];
        }
        const startedAt = Date.now();
        PettyCashPersistenceMetrics.record({
            operation: 'read', collection: metricCollection, stage: 'cloud-attempt', source
        });
        try {
            const snap = await (typeof getDocs.withPurpose==='function'?getDocs.withPurpose('petty-cash-load',ref):getDocs(ref));
            const result = snapshotToList(snap);
            const hasMeta = Boolean(snap?.metadata && typeof snap.metadata.fromCache === 'boolean');
            const meta = hasMeta
                ? {
                    fromCache: snap.metadata.fromCache,
                    hasPendingWrites: Boolean(snap.metadata.hasPendingWrites),
                    authoritative: !snap.metadata.fromCache && !snap.metadata.hasPendingWrites
                }
                : {
                    fromCache: false,
                    hasPendingWrites: false,
                    authoritative: false
                };
            Object.defineProperty(result, '_snapshotMeta', { value: meta, enumerable: false });
            PettyCashPersistenceMetrics.record({
                operation: 'read', collection: metricCollection, stage: 'cloud-success',
                source, count: Math.max(1, result.length), durationMs: Date.now() - startedAt
            });
            return result;
        } catch (e) {
            PettyCashPersistenceMetrics.record({
                operation: 'read', collection: metricCollection, stage: 'cloud-failure',
                source, status: 'error', durationMs: Date.now() - startedAt
            });
            console.error(`❌ PettyCashRepository[${COLLECTION}] read error:`, e);
            if (throwOnError) throw e;
            return [];
        }
    }

    function subscribeRef(ref, onChange, source = 'live-sync', onError = null) {
        if (!ref) return () => {};
        PettyCashPersistenceMetrics.record({
            operation: 'subscribe', collection: metricCollection, stage: 'requested', source
        });
        let first = true;
        try {
            return onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
                const list = snapshotToList(snap);
                const metadataOnly = !first && typeof snap?.docChanges === 'function' && snap.docChanges().length === 0;
                first = false;
                const hasExplicitMeta = Boolean(snap?.metadata && typeof snap.metadata.fromCache === 'boolean');
                const meta = snap?.metadata
                    ? {
                        fromCache: Boolean(snap.metadata.fromCache),
                        hasPendingWrites: Boolean(snap.metadata.hasPendingWrites),
                        metadataOnly,
                        authoritative: hasExplicitMeta && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites
                    }
                    : undefined;
                if (!metadataOnly) {
                    PettyCashPersistenceMetrics.record({
                        operation: 'read', collection: metricCollection, stage: 'snapshot',
                        source, count: Math.max(1, list.length)
                    });
                }
                try {
                    if (meta !== undefined) onChange(list, meta);
                    else onChange(list);
                } catch (e) { console.error('subscribe callback error:', e); }
            }, (error) => {
                PettyCashPersistenceMetrics.record({
                    operation: 'subscribe', collection: metricCollection, stage: 'cloud-failure',
                    source, status: 'error'
                });
                console.error(`❌ PettyCashRepository[${COLLECTION}].onSnapshot error:`, error);
                try { onError?.(error); } catch { /* noop */ }
            });
        } catch (e) {
            console.error(`❌ PettyCashRepository[${COLLECTION}].subscribe error:`, e);
            return () => {};
        }
    }

    return {
        /** Carga todos los docs de la colección. [] si no hay sesión. */
        async loadAll() {
            const ref = colRef();
            if (!ref) {
                PettyCashPersistenceMetrics.record({
                    operation: 'read', collection: metricCollection, stage: 'skipped',
                    source: 'startup', status: 'skipped'
                });
                return [];
            }
            return loadRef(ref, 'startup');
        },

        // Restore is intentionally stricter than ordinary LWW. An identical
        // revision is idempotent; a different revision needs human review.
        async saveRestoreExact(item,ensureCurrent){
            const context=captureWriterAuth();
            const check=()=>assertWriterCurrent(context,ensureCurrent);
            const conflict=()=>Object.assign(Error('Caja Chica: restauración requiere reconciliación.'),{code:'failed-precondition'});
            if(typeof item?.id!=='string'||!item.id.trim()||item.id.includes('/')||item.localDraft===true)throw conflict();
            const payload=sanitizePettyCashForSnapshot({[metricCollection]:[item]})[metricCollection][0];
            const ref=doc(db,'users',context.expectedUid,COLLECTION,item.id);
            await check();
            await runTransaction(db,async tx=>{
                await check();
                const current=await tx.get(ref);
                if(metricCollection!=='projects'){
                    if(typeof payload.projectId!=='string'||!payload.projectId)throw conflict();
                    const project=await tx.get(doc(db,'users',context.expectedUid,'projects',payload.projectId));
                    if(!project.exists())throw conflict();
                    if(metricCollection==='movements'){
                        if(typeof payload.periodId!=='string'||!payload.periodId)throw conflict();
                        const period=await tx.get(doc(db,'users',context.expectedUid,'cashPeriods',payload.periodId));
                        if(!period.exists()||period.data()?.projectId!==payload.projectId)throw conflict();
                    }
                }
                await check();
                if(current.exists()){
                    const comparable=sanitizePettyCashForSnapshot({[metricCollection]:[current.data()]})[metricCollection][0];
                    if(!sameMigrationCopy(comparable,payload))throw conflict();
                    return;
                }
                tx.set(ref,payload);
            });
            await check();
        },

        /** Upsert de un doc en su propio documento. No-op sin sesión o sin id. */
        async saveOne(item, context = {}) {
            if (!item || typeof item !== 'object') return;
            const id = String(item.id || '').trim();
            if (!id) return;
            const ref = docRef(id);
            if (!ref) return;

            const payload = { ...item };
            if (typeof payload.updatedAt !== 'number') {
                payload.updatedAt = Date.now();
            }
            const source = context.source || 'unspecified';
            const startedAt = Date.now();
            PettyCashPersistenceMetrics.record({
                operation: 'save', collection: metricCollection, stage: 'cloud-attempt', source
            });
            try {
                await runTransaction(db, async transaction => {
                    const current = await transaction.get(ref);
                    const remote = current.exists() ? current.data() : null;
                    const remoteTime = Number(remote?.updatedAt);
                    const localTime = Number(payload.updatedAt);
                    if (remote && Number.isFinite(remoteTime) && remoteTime > 0
                        && Number.isFinite(localTime) && localTime > 0 && remoteTime > localTime) {
                        const conflict = new Error('Caja chica: existe una versión más reciente en la nube. Revisa el cambio pendiente antes de reintentar.');
                        conflict.code = 'failed-precondition';
                        throw conflict;
                    }
                    transaction.set(ref, payload, { merge: true });
                });
                PettyCashPersistenceMetrics.record({
                    operation: 'save', collection: metricCollection, stage: 'cloud-success', source,
                    durationMs: Date.now() - startedAt
                });
                SyncStatus.markSynced();
            } catch (e) {
                PettyCashPersistenceMetrics.record({
                    operation: 'save', collection: metricCollection, stage: 'cloud-failure', source,
                    status: 'error', durationMs: Date.now() - startedAt
                });
                console.error(`❌ PettyCashRepository[${COLLECTION}].saveOne(${id}) error:`, e);
                throw e;
            }
        },

        /** Guarda múltiples docs en paralelo. Salta inválidos. */
        async saveMany(items) {
            if (!Array.isArray(items) || items.length === 0) return { written: 0 };
            if (!auth.currentUser) return { written: 0 };
            const valid = items.filter(i => i && typeof i === 'object' && String(i.id || '').trim());
            await Promise.all(valid.map(i => this.saveOne(i)));
            return { written: valid.length };
        },

        /** Borra el doc por id. No-op sin sesión o sin id. */
        async deleteOne(id, context = {}) {
            const clean = String(id || '').trim();
            const ref = docRef(clean);
            if (!ref) return;
            const source = context.source || 'unspecified';
            const startedAt = Date.now();
            PettyCashPersistenceMetrics.record({
                operation: 'delete', collection: metricCollection, stage: 'cloud-attempt', source
            });
            try {
                await deleteDoc(ref);
                PettyCashPersistenceMetrics.record({
                    operation: 'delete', collection: metricCollection, stage: 'cloud-success', source,
                    durationMs: Date.now() - startedAt
                });
            } catch (e) {
                PettyCashPersistenceMetrics.record({
                    operation: 'delete', collection: metricCollection, stage: 'cloud-failure', source,
                    status: 'error', durationMs: Date.now() - startedAt
                });
                console.error(`❌ PettyCashRepository[${COLLECTION}].deleteOne(${clean}) error:`, e);
                throw e;
            }
        },

        /** Suscripción onSnapshot. Devuelve unsubscribe. */
        subscribe(onChange) {
            const ref = colRef();
            if (!ref) return () => {};
            return subscribeRef(ref, onChange);
        },

        async loadWhere(field, value, source = 'history', { throwOnError = false } = {}) {
            const ref = colRef();
            if (!ref) {
                if (throwOnError) throw new Error(`PettyCashRepository[${COLLECTION}] no active ref`);
                return [];
            }
            return loadRef(query(ref, where(field, '==', value)), source, { throwOnError });
        },

        subscribeWhere(field, values, onChange) {
            const ref = colRef();
            const uniqueValues = [...new Set(
                (Array.isArray(values) ? values : [values])
                    .map((value) => String(value || '').trim())
                    .filter(Boolean)
            )];
            if (!ref || uniqueValues.length === 0) return () => {};

            const chunks = [];
            for (let index = 0; index < uniqueValues.length; index += 30) {
                chunks.push(uniqueValues.slice(index, index + 30));
            }
            const results = new Map();
            const chunkMetas = new Map();
            const initialized = new Set();
            const unsubscribers = chunks.map((chunk, index) => {
                const constraint = chunk.length === 1
                    ? where(field, '==', chunk[0])
                    : where(field, 'in', chunk);
                return subscribeRef(query(ref, constraint), (items, meta) => {
                    results.set(index, items);
                    if (meta !== undefined) chunkMetas.set(index, meta);
                    initialized.add(index);
                    if (initialized.size !== chunks.length) return;
                    const combined = new Map();
                    results.forEach((chunkItems) => {
                        chunkItems.forEach((item) => {
                            if (item?.id) combined.set(String(item.id), item);
                        });
                    });
                    if (chunkMetas.size === 0) {
                        onChange([...combined.values()]);
                        return;
                    }
                    let fromCache = false;
                    let hasPendingWrites = false;
                    let metadataOnly = true;
                    let authoritative = chunkMetas.size === chunks.length;
                    chunkMetas.forEach((m) => {
                        if (m?.fromCache) fromCache = true;
                        if (m?.hasPendingWrites) hasPendingWrites = true;
                        if (!m?.metadataOnly) metadataOnly = false;
                        if (m?.authoritative === false || typeof m?.fromCache !== 'boolean') authoritative = false;
                    });
                    if (fromCache || hasPendingWrites) authoritative = false;
                    onChange([...combined.values()], { fromCache, hasPendingWrites, metadataOnly, authoritative });
                });
            });
            return () => unsubscribers.forEach((unsubscribe) => {
                try { unsubscribe(); } catch { /* noop */ }
            });
        }
    };
}

const movements = makeRepo('pettyCash', 'movements');
movements.loadForPeriod = (periodId) =>
    movements.loadWhere('periodId', String(periodId || '').trim(), 'history', { throwOnError: true });
movements.subscribeForPeriods = (periodIds, onChange) =>
    movements.subscribeWhere('periodId', periodIds, onChange);

export const PettyCashRepository = {
    projects: makeRepo('projects', 'projects'),
    periods: makeRepo('cashPeriods', 'periods'),
    movements
};

export default PettyCashRepository;
