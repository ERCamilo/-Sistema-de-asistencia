import {observeCloudEntities, observeConfirmedCloudSnapshot, assertObservedEntityCanWrite, captureObservationGeneration, isObservationCurrent} from './ObservedEntityRegistry.js';
import {captureWriterAuth, _isCapturedAuthCurrent} from './WriterAuthContext.js';
import {verifyMigrationCopy,verifyRestoreRevision,verifyRestoreFields,sameMigrationCopy} from './SchemaMigration.js';
/**
 * 👥 LeaderRepository.js
 * Capa de acceso a la colección de líderes (Fase 4.1 / Schema v3):
 *   users/{uid}/leaders/{leaderId}
 *
 * Esta capa NO conoce el state global. Es una API pura de IO contra
 * Firestore. Quien la invoca se encarga de mantener consistencia con
 * el estado en memoria, IndexedDB, etc.
 */

import {
    auth, db,
    doc, setDoc, deleteDoc, collection, getDocs, onSnapshot, runTransaction
} from '../data/firebase.js';
import { SyncStatus } from './SyncStatus.js';

import { entityFailureCode, entityReviewReason } from './SyncErrorClassifier.js';

const COLLECTION = 'leaders';

function userLeadersRef() {
    if (!auth.currentUser) return null;
    return collection(db, 'users', auth.currentUser.uid, COLLECTION);
}

function leaderDocRef(leaderId) {
    if (!auth.currentUser) return null;
    if (!leaderId) return null;
    return doc(db, 'users', auth.currentUser.uid, COLLECTION, String(leaderId));
}

export const LeaderRepository = {

    /**
     * Carga todos los líderes de la colección.
     * @returns {Promise<Array>}
     */
    async loadAll() {
        const ref = userLeadersRef();
        if (!ref) return [];
        const readContext = captureWriterAuth();
        const readObservation = captureObservationGeneration();
        try {
            const snap = await getDocs(ref);
            if (!_isCapturedAuthCurrent(readContext) || !isObservationCurrent(readObservation)) return null;
            observeConfirmedCloudSnapshot('leader', snap, readContext.expectedUid);
            const result = [];
            snap.forEach(d => {
                const data = typeof d.data === 'function' ? d.data() : d;
                if (data) result.push(data);
            });
            return result;
        } catch (e) {
            console.error('❌ LeaderRepository.loadAll error:', e);
            return null; // M1: null = fallo de lectura, NO "colección vacía"
        }
    },

    /**
     * Guarda (upsert) un líder en su propio documento.
     * @param {object} leader
     * @param {object} [opts]
     * @param {boolean} [opts.mergeRemote] Reconciliación básica LWW por updatedAt.
     */
    async saveOne(leader, opts = {}) {
        if (!leader || typeof leader !== 'object') return;
        const id = String(leader.id || '').trim();
        if (!id) return;

        const ref = leaderDocRef(id);
        if (!ref) return;
        const uid = auth.currentUser?.uid;
        const writeContext = captureWriterAuth();
        const writeObservation = captureObservationGeneration();
        const assertCurrent = async () => {
            if (!_isCapturedAuthCurrent(writeContext) || !isObservationCurrent(writeObservation)) throw Object.assign(Error('La sesión cambió.'), {code:'unauthenticated'});
            if (opts.ensureCurrent && !await opts.ensureCurrent()) throw Object.assign(Error('Se perdió el permiso de sincronización.'), {code:'aborted'});
            if (!_isCapturedAuthCurrent(writeContext) || !isObservationCurrent(writeObservation)) throw Object.assign(Error('La sesión cambió.'), {code:'unauthenticated'});
        };

        let payload = { ...leader };
        if (typeof payload.updatedAt !== 'number') {
            payload.updatedAt = Date.now();
        }

        try {
            if(opts.ensureCurrent)await assertCurrent();
            if(opts.mergeRemote){
                // Read and write in the same transaction; no blind fallback.
                // A stale edit needs explicit review, not a rewritten timestamp.
                await runTransaction(db,async tx=>{
                    await assertCurrent();
                    const snap=await tx.get(ref);
                    await assertCurrent();
                    assertObservedEntityCanWrite('leader', id, snap.exists(), uid);
                    const remote=snap.exists()?snap.data():null;
                    if(opts.migrationCopy){
                        if(remote)verifyMigrationCopy(remote,payload);
                        else tx.set(ref,payload);
                        return;
                    }
                    if(opts.restoreExact){
                        verifyRestoreRevision(remote,payload);
                        if(remote&&sameMigrationCopy(remote,payload))return;
                        const merged={...remote,...payload};
                        verifyRestoreFields(merged,payload);
                        tx.set(ref,merged);
                        return;
                    }
                    if(remote&&Number.isFinite(remote.updatedAt)&&remote.updatedAt>payload.updatedAt){
                        throw Object.assign(Error('La entidad remota tiene una revisión posterior.'),{code:'failed-precondition',reviewReason:'remote-newer'});
                    }
                    tx.set(ref,payload,{merge:true});
                });
            }else await setDoc(ref,payload,{merge:true});
            if(opts.ensureCurrent)await assertCurrent();
            if(_isCapturedAuthCurrent(writeContext)&&isObservationCurrent(writeObservation))observeCloudEntities('leader', [{id}], uid);
            if(!opts.suppressSyncStatus&&auth.currentUser?.uid===uid)SyncStatus.markSynced();
        } catch (e) {
            console.error(`❌ LeaderRepository.saveOne(${id}) error:`, e);
            throw e;
        }
    },

    /**
     * Guarda múltiples líderes en paralelo.
     * @param {Array<object>} leaders
     * @param {object} [opts]
     */
    async saveMany(leaders, opts = {}) {
        if (!Array.isArray(leaders) || leaders.length === 0) {
            return { written: 0, saved: [], failed: [] };
        }

        const valid = leaders.filter(l => l && typeof l === 'object' && String(l.id || '').trim());
        // allSettled (no Promise.all): un write fallido no debe descartar el
        // crédito de "subido" de los demás ni forzar la re-subida de todos.
        if (!auth.currentUser) return { written: 0, saved: [], failed: valid.map(item => ({ id: String(item.id), code: 'unauthenticated' })) };
        const batchUid=auth.currentUser.uid;
        const results = await Promise.allSettled(valid.map(l => this.saveOne(l, {...opts,suppressSyncStatus:true})));
        const saved = valid.filter((_, i) => results[i].status === 'fulfilled');
        const failed = valid.flatMap((item, i) => results[i].status === 'rejected'
            ? [{ id: String(item.id), code: entityFailureCode(results[i].reason), ...(entityReviewReason(results[i].reason?.reviewReason)?{reviewReason:entityReviewReason(results[i].reason.reviewReason)}:{}) }] : []);
        if(!opts.suppressSyncStatus&&auth.currentUser?.uid===batchUid){
            if(failed.length)SyncStatus.markError(Object.assign(Error('Hay entidades sin confirmar.'),{code:failed[0].code}));
            else if(saved.length)SyncStatus.markSynced();
        }
        return { written: saved.length, saved, failed };
    },

    /**
     * Borra un líder.
     */
    async deleteOne(leaderId) {
        const id = String(leaderId || '').trim();
        const ref = leaderDocRef(id);
        if (!ref) return;
        try {
            await deleteDoc(ref);
        } catch (e) {
            console.error(`❌ LeaderRepository.deleteOne(${id}) error:`, e);
            throw e;
        }
    },

    /**
     * Suscribirse a cambios en la colección.
     */
    subscribe(onChange) {
        const ref = userLeadersRef();
        if (!ref) return () => {};
        const listenerContext = captureWriterAuth();
        const listenerObservation = captureObservationGeneration();
        try {
            return onSnapshot(ref, (snap) => {
                if (!_isCapturedAuthCurrent(listenerContext) || !isObservationCurrent(listenerObservation)) return;
                observeConfirmedCloudSnapshot('leader', snap, listenerContext.expectedUid);
                const list = [];
                if (snap && typeof snap.forEach === 'function') {
                    snap.forEach(d => {
                        const data = typeof d.data === 'function' ? d.data() : d;
                        if (data) list.push(data);
                    });
                }
                try { onChange(list); } catch (e) { console.error('subscribe callback error:', e); }
            });
        } catch (e) {
            console.error('❌ LeaderRepository.subscribe error:', e);
            return () => {};
        }
    }
};

export default LeaderRepository;
