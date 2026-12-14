import {observeCloudEntities, observeConfirmedCloudSnapshot, assertObservedEntityCanWrite, captureObservationGeneration, isObservationCurrent} from './ObservedEntityRegistry.js';
import {captureWriterAuth, _isCapturedAuthCurrent} from './WriterAuthContext.js';
import {verifyMigrationCopy,verifyRestoreRevision,verifyRestoreFields,sameMigrationCopy} from './SchemaMigration.js';
/**
 * 👤 EmployeeRepository.js
 * Capa de acceso a la nueva colección de empleados (Fase 4.1):
 *   users/{uid}/employees/{employeeId}
 *
 * Reemplaza la escritura del arreglo gigante `data/current.employees[]`
 * por escrituras granulares — un documento por empleado. Dos dispositivos
 * editando empleados distintos dejan de pisarse.
 *
 * Esta capa NO conoce el state global. Es una API pura de IO contra
 * Firestore. Quien la invoca se encarga de mantener consistencia con
 * el estado en memoria, IndexedDB, etc.
 */

import {
    auth, db,
    doc, setDoc, deleteDoc, collection, getDocs, onSnapshot, getDoc, runTransaction
} from '../data/firebase.js';
import { mergeEmployees } from './EmployeeMerge.js';
import { SyncStatus } from './SyncStatus.js';
import { normalizeEmployeePhotoField } from '../features/employees/Employee.js';

import { entityFailureCode, entityReviewReason } from './SyncErrorClassifier.js';

const COLLECTION = 'employees';

/**
 * Devuelve la referencia a la colección employees del usuario actual,
 * o null si no hay sesión.
 */
function userEmployeesRef() {
    if (!auth.currentUser) return null;
    return collection(db, 'users', auth.currentUser.uid, COLLECTION);
}

/**
 * Devuelve la referencia a un doc específico del empleado, o null si no
 * hay sesión / id inválido.
 */
function employeeDocRef(employeeId) {
    if (!auth.currentUser) return null;
    if (!employeeId) return null;
    return doc(db, 'users', auth.currentUser.uid, COLLECTION, String(employeeId));
}

export const EmployeeRepository = {

    async savePhotoSignal(employeeId, signal) {
        const id = String(employeeId || '').trim();
        const ref = employeeDocRef(id);
        const photo = normalizeEmployeePhotoField({ photo: signal }).photo;
        if (!ref || !photo) throw new TypeError('A valid employee photo signal is required');
        try {
            // Deliberately avoid the employee-level updatedAt: photo uses its
            // own LWW timestamp and must not win unrelated scalar fields.
            // setDoc(merge) creaba un documento con solo `photo` si el empleado
            // ya no existía (borrado físico) o aún no se había subido. Se
            // escribe solo sobre un documento existente.
            const result = await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(ref);
                if (!snapshot?.exists?.()) {
                    if (photo.state === 'deleted') return { skipped: true };
                    const error = new Error('El empleado todavía no está en la nube; la foto se publicará en el próximo intento.');
                    error.code = 'EMPLOYEE_PHOTO_SIGNAL_NO_EMPLOYEE';
                    error.retryable = true;
                    throw error;
                }
                transaction.set(ref, { photo }, { merge: true });
                return { skipped: false };
            });
            SyncStatus.markSynced();
            return result;
        } catch (e) {
            console.error(`❌ EmployeeRepository.savePhotoSignal(${id}) error:`, e);
            throw e;
        }
    },

    /**
     * Carga todos los empleados de la colección.
     * @returns {Promise<Array|null>} [] si no hay sesión o la colección está
     *   vacía; **null si la lectura FALLA** (M1: distinguible de "vacío" para
     *   que el caller no blanquee el estado con un error transitorio).
     */
    async loadAll(opts = {}) {
        const ref = userEmployeesRef();
        if (!ref) return [];
        const readContext = captureWriterAuth();
        const readObservation = captureObservationGeneration();
        // 🪦 Por defecto se filtran los tombstoneados (deletedAt): así la carga
        // inicial y el wizard de duplicados ven state.employees limpio, sin que
        // cada consumidor tenga que recordar filtrar. includeDeleted:true los
        // trae (para la compactación de tombstones vencidos). subscribe() NO
        // usa esto: entrega todo y mergeIncomingEmployees hace su propio filtro.
        const includeDeleted = opts.includeDeleted === true;
        try {
            const snap = await getDocs(ref);
            if (!_isCapturedAuthCurrent(readContext) || !isObservationCurrent(readObservation)) return null;
            observeConfirmedCloudSnapshot('employee', snap, readContext.expectedUid);
            const result = [];
            snap.forEach(d => {
                const data = typeof d.data === 'function' ? d.data() : d;
                if (!data) return;
                if (!includeDeleted && Number.isFinite(data.deletedAt)) return;
                result.push(normalizeEmployeePhotoField(data));
            });
            return result;
        } catch (e) {
            console.error('❌ EmployeeRepository.loadAll error:', e);
            return null; // M1: null = fallo de lectura, NO "colección vacía"
        }
    },

    /**
     * Guarda (upsert) un empleado en su propio documento.
     * No-op si no hay sesión o falta id.
     *
     * @param {object} employee
     * @param {object} [opts]
     * @param {boolean} [opts.mergeRemote] (Fase 2.2) Lee primero la versión
     *   remota y fusiona con la local antes de escribir, para no perder
     *   préstamos / adelantos / etc. cuando ambos lados editaron offline.
     *   Lectura y escritura transaccionales. Si falla, conserva el pendiente;
     *   nunca sustituye la nube con una copia local sin comprobar.
     * @returns {Promise<void>}
     */
    async saveOne(employee, opts = {}) {
        if (!employee || typeof employee !== 'object') return;
        const id = String(employee.id || '').trim();
        if (!id) return;

        const ref = employeeDocRef(id);
        if (!ref) return;
        const uid = auth.currentUser?.uid;
        const writeContext = captureWriterAuth();
        const writeObservation = captureObservationGeneration();
        const assertCurrent = async () => {
            if (!_isCapturedAuthCurrent(writeContext) || !isObservationCurrent(writeObservation)) throw Object.assign(Error('La sesión cambió.'), {code:'unauthenticated'});
            if (opts.ensureCurrent && !await opts.ensureCurrent()) throw Object.assign(Error('Se perdió el permiso de sincronización.'), {code:'aborted'});
            if (!_isCapturedAuthCurrent(writeContext) || !isObservationCurrent(writeObservation)) throw Object.assign(Error('La sesión cambió.'), {code:'unauthenticated'});
        };

        // Garantizar updatedAt. Si el caller ya pasó uno (ej. en migración),
        // respetarlo.
        let payload = { ...employee };
        if (typeof payload.updatedAt !== 'number') {
            payload.updatedAt = Date.now();
        }

        try {
            if(opts.ensureCurrent)await assertCurrent();
            if (opts.mergeRemote) {
                await runTransaction(db, async transaction => {
                    await assertCurrent();
                    const snap = await transaction.get(ref);
                    await assertCurrent();
                    assertObservedEntityCanWrite('employee', id, snap.exists(), uid);
                    const remote = snap.exists() ? snap.data() : null;
                    if(opts.migrationCopy){
                        const copy=normalizeEmployeePhotoField(payload);
                        if(remote)verifyMigrationCopy(remote,copy);
                        else transaction.set(ref,copy);
                        return;
                    }
                    const normalized=normalizeEmployeePhotoField(payload);
                    if(opts.restoreExact){
                        verifyRestoreRevision(remote,normalized);
                        if(remote&&sameMigrationCopy(remote,normalized))return;
                    }
                    const merged = normalizeEmployeePhotoField(remote ? mergeEmployees(remote, payload) : payload);
                    // Explicitly clear an old deletion marker when the merge
                    // selected a newer recovery.
                    if (Number.isFinite(remote?.deletedAt) && !Number.isFinite(merged.deletedAt)) {
                        merged.deletedAt = null;
                    }
                    // `merged` ya contiene todos los campos del remoto (mergeEmployees
                    // parte de {...remoto, ...local}), así que se REEMPLAZA el
                    // documento. Con merge:true Firestore fusiona los mapas anidados
                    // clave a clave: una clave quitada localmente (p. ej. un puesto
                    // duplicado en positionSalaries) nunca se borraba en la nube,
                    // volvía en el siguiente snapshot, la validación la quitaba otra
                    // vez y los dispositivos entraban en un bucle de re-subidas.
                    if(opts.restoreExact)verifyRestoreFields(merged,normalized);
                    if(opts.verifyMerged)opts.verifyMerged(merged);
                    transaction.set(ref, merged);
                });
            } else {
                await setDoc(ref, normalizeEmployeePhotoField(payload), { merge: true });
            }
            if(opts.ensureCurrent)await assertCurrent();
            if(_isCapturedAuthCurrent(writeContext)&&isObservationCurrent(writeObservation))observeCloudEntities('employee', [{id}], uid);
            if(!opts.suppressSyncStatus&&auth.currentUser?.uid===uid)SyncStatus.markSynced();
        } catch (e) {
            console.error(`❌ EmployeeRepository.saveOne(${id}) error:`, e);
            throw e;
        }
    },

    /**
     * Guarda múltiples empleados en paralelo. Cuenta los efectivamente
     * escritos (los inválidos se saltan).
     *
     * @param {Array<object>} employees
     * @param {object} [opts]
     * @param {boolean} [opts.mergeRemote] Propaga el merge-por-id a cada
     *   saveOne. Útil para el camino de guardado normal (Fase 2.2).
     *   Por defecto false porque saveMany se usa también en la
     *   migración inicial donde no hay versión remota.
     * @returns {Promise<{written: number, saved: Array<object>}>} `saved` son
     *   las entidades cuyo write resolvió OK — el caller marca como subidas
     *   SOLO esas. allSettled (no Promise.all): si un write falla, los demás
     *   ya escritos no deben perder su crédito de "subido" ni re-subirse todos.
     */
    async saveMany(employees, opts = {}) {
        if (!Array.isArray(employees) || employees.length === 0) {
            return { written: 0, saved: [], failed: [] };
        }

        const valid = employees.filter(e => e && typeof e === 'object' && String(e.id || '').trim());
        if (!auth.currentUser) return { written: 0, saved: [], failed: valid.map(item => ({ id: String(item.id), code: 'unauthenticated' })) };
        const batchUid=auth.currentUser.uid;
        const results = await Promise.allSettled(valid.map(e => this.saveOne(e, {...opts,suppressSyncStatus:true})));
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
     * 🪦 Marca el empleado como eliminado (soft-delete / lápida) en vez de
     * borrar el doc. A diferencia de deleteOne (hard), el tombstone SOBREVIVE
     * al multi-dispositivo: un dispositivo que estaba offline al borrar recibe
     * el doc con deletedAt y lo saca de su vista, en vez de re-subir el
     * empleado vivo y resucitarlo. merge:true conserva name/loans/etc por si
     * hiciera falta un undelete. updatedAt = deletedAt para que el LWW del
     * merge propague el borrado (una edición POSTERIOR lo revive).
     */
    async tombstoneOne(employeeId, deletedAt, { mergedIntoId = null } = {}) {
        const id = String(employeeId || '').trim();
        const ref = employeeDocRef(id);
        if (!ref) return;
        const ts = Number.isFinite(deletedAt) ? deletedAt : Date.now();
        try {
            await runTransaction(db, async transaction => {
                const snap = await transaction.get(ref);
                const remote = snap.exists() ? snap.data() : null;
                if (Number.isFinite(remote?.updatedAt) && remote.updatedAt > ts) {
                    const conflict = new Error('El empleado tiene cambios posteriores a este borrado. Revisa el pendiente antes de reintentar.');
                    conflict.code = 'failed-precondition';
                    throw conflict;
                }
                const marker = { deletedAt: ts, updatedAt: ts, active: false };
                // Fusión de duplicados: queda registrado en quién se fusionó
                // (por id). Otro dispositivo o un respaldo viejo que traiga la
                // copia la une a ese empleado en vez de mostrarla como nueva.
                const into = String(mergedIntoId || '').trim();
                if (into && into !== id) { marker.mergedIntoId = into; marker.mergedAt = ts; }
                transaction.set(ref, marker, { merge: true });
            });
            SyncStatus.markSynced();
        } catch (e) {
            console.error(`❌ EmployeeRepository.tombstoneOne(${id}) error:`, e);
            throw e;
        }
    },

    /**
     * Borra el documento de un empleado.
     * No-op si no hay sesión o falta id.
     */
    async deleteOne(employeeId) {
        const id = String(employeeId || '').trim();
        const ref = employeeDocRef(id);
        if (!ref) return;
        try {
            await deleteDoc(ref);
        } catch (e) {
            console.error(`❌ EmployeeRepository.deleteOne(${id}) error:`, e);
            throw e;
        }
    },

    /**
     * Suscribirse a cambios en la colección de empleados. El callback
     * recibe la lista completa cada vez que algo cambia. Retorna una
     * función para cancelar.
     * @param {(employees: Array<object>) => void} onChange
     * @returns {() => void} unsubscribe
     */
    subscribe(onChange) {
        const ref = userEmployeesRef();
        if (!ref) return () => {};
        const listenerContext = captureWriterAuth();
        const listenerObservation = captureObservationGeneration();
        try {
            return onSnapshot(ref, (snap) => {
                if (!_isCapturedAuthCurrent(listenerContext) || !isObservationCurrent(listenerObservation)) return;
                observeConfirmedCloudSnapshot('employee', snap, listenerContext.expectedUid);
                const list = [];
                if (snap && typeof snap.forEach === 'function') {
                    snap.forEach(d => {
                        const data = typeof d.data === 'function' ? d.data() : d;
                        if (data) list.push(normalizeEmployeePhotoField(data));
                    });
                }
                try { onChange(list); } catch (e) { console.error('subscribe callback error:', e); }
            });
        } catch (e) {
            console.error('❌ EmployeeRepository.subscribe error:', e);
            return () => {};
        }
    }
};

export default EmployeeRepository;
