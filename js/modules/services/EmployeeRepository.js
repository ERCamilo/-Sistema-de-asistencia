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
    doc, setDoc, deleteDoc, collection, getDocs, onSnapshot, getDoc, runTransaction, serverTimestamp
} from '../data/firebase.js';
import { mergeEmployees } from './EmployeeMerge.js';
import { SyncStatus } from './SyncStatus.js';
import { normalizeEmployeePhotoField } from '../features/employees/Employee.js';
import { employeeReconcileFingerprint } from './CloudReconcile.js';
import {
    EMPLOYEE_FINGERPRINT_POOL, EMPLOYEE_PACKING_REVISION, employeePackingRevision, isPackingProtected, isEmployeeFingerprintPackingEnabled,
    packEmployeeFingerprints, unpackEmployeeFingerprints
} from './EmployeeFingerprintCodec.js';

function cloudEmployee(employee, uid, previous = null) {
    // Continue reading/writing already compacted documents even after the test
    // switch is turned off, but never opt another account into the new format.
    const enabled = isEmployeeFingerprintPackingEnabled(uid) ||
        (Array.isArray(previous?.[EMPLOYEE_FINGERPRINT_POOL]) && previous[EMPLOYEE_FINGERPRINT_POOL].length > 0);
    const packed = packEmployeeFingerprints(employee, { enabled, previous });
    if (isPackingProtected(previous) || isPackingProtected(packed)) {
        packed[EMPLOYEE_PACKING_REVISION] = employeePackingRevision(previous) + 1;
    }
    return packed;
}

// A transaction read checks the server rules on the new, read-only path.
// Old rules deny it even for the owner. No new format is written without
// proof of the fence, and no extra Firebase operation for ordinary employees.
async function requirePackingRules(transaction, uid, document) {
    if (!isPackingProtected(document)) return;
    await transaction.get(doc(db, 'users', uid, 'employeePackingGuards', 'v2'));
}

async function writeEmployeeTransaction(ref, payload, uid, verify, { mergeRemote = false } = {}) {
    await runTransaction(db, async transaction => {
        const snap = await transaction.get(ref);
        verify();
        const rawRemote = snap.exists() ? snap.data() : null;
        if (isPackingProtected(rawRemote) && Object.prototype.hasOwnProperty.call(payload, 'loans') &&
            !Array.isArray(payload.loans)) {
            throw Object.assign(new Error('El libro de préstamos no es válido'), { code: 'failed-precondition' });
        }
        const remote = unpackEmployeeFingerprints(rawRemote);
        const merged = normalizeEmployeePhotoField(mergeRemote && remote ? mergeEmployees(remote, payload) : payload);
        if (mergeRemote && Number.isFinite(remote?.deletedAt) && !Number.isFinite(merged.deletedAt)) {
            merged.deletedAt = null;
        }
        const packed = cloudEmployee(merged, uid, rawRemote);
        // With merge:true, an omitted pool would leave the old pool behind.
        // Clear it only when replacing the full loans array with raw loans.
        if (!mergeRemote && Array.isArray(payload.loans) && isPackingProtected(rawRemote) &&
            !Object.prototype.hasOwnProperty.call(packed, EMPLOYEE_FINGERPRINT_POOL)) {
            packed[EMPLOYEE_FINGERPRINT_POOL] = [];
        }
        await requirePackingRules(transaction, uid, packed);
        verify();
        if (mergeRemote) transaction.set(ref, packed);
        else transaction.set(ref, packed, { merge: true });
    });
}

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

function assertReconcileScope({ expectedUid, verifyScope } = {}) {
    if ((expectedUid != null && auth.currentUser?.uid !== expectedUid)
        || (verifyScope && !verifyScope())) {
        const error = new Error('La cuenta, obra o datos locales cambiaron durante la reconciliación.');
        error.code = 'failed-precondition';
        error.reason = 'scope-changed';
        throw error;
    }
}

export const EmployeeRepository = {
    // Recuperar solo el libro de préstamos. No recrear empleados eliminados
    // ni reemplazar el salario, la obra o la ficha con una copia sin conexión.
    async saveLoanLedger(ledger, uid) {
        const verify = () => {
            if (!uid || auth.currentUser?.uid !== uid) throw new Error('Cambió la cuenta de préstamos');
        };
        verify();
        const ref = employeeDocRef(ledger.id);
        await runTransaction(db, async tx => {
            const snap = await tx.get(ref);
            verify();
            const rawRemote = snap.exists() ? snap.data() : null;
            const remote = unpackEmployeeFingerprints(rawRemote);
            if (!remote || remote.deletedAt != null ||
                (remote.id != null && String(remote.id) !== String(ledger.id)) ||
                (remote.projectId ?? null) !== (ledger.projectId ?? null)) {
                throw Object.assign(new Error('Revisa el empleado y su obra antes de recuperar préstamos'),
                    {code:'failed-precondition'});
            }
            const merged = mergeEmployees(remote, unpackEmployeeFingerprints(ledger));
            const packed = cloudEmployee(merged, uid, rawRemote);
            const patch = {loans: packed.loans, updatedAt: Math.max(Number(remote.updatedAt)||0, Number(ledger.updatedAt)||0)};
            if (Array.isArray(packed.loanAgreements)) patch.loanAgreements = packed.loanAgreements;
            if (packed[EMPLOYEE_FINGERPRINT_POOL] || rawRemote?.[EMPLOYEE_FINGERPRINT_POOL]) {
                patch[EMPLOYEE_FINGERPRINT_POOL] = packed[EMPLOYEE_FINGERPRINT_POOL] || [];
            }
            if (isPackingProtected(packed)) patch[EMPLOYEE_PACKING_REVISION] = packed[EMPLOYEE_PACKING_REVISION];
            await requirePackingRules(tx, uid, packed);
            verify();
            tx.set(ref, patch, {merge:true});
        });
    },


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
        // 🪦 Por defecto se filtran los tombstoneados (deletedAt): así la carga
        // inicial y el wizard de duplicados ven state.employees limpio, sin que
        // cada consumidor tenga que recordar filtrar. includeDeleted:true los
        // trae (para la compactación de tombstones vencidos). subscribe() NO
        // usa esto: entrega todo y mergeIncomingEmployees hace su propio filtro.
        const includeDeleted = opts.includeDeleted === true;
        try {
            const snap = await getDocs(ref);
            const result = [];
            snap.forEach(d => {
                const data = typeof d.data === 'function' ? d.data() : d;
                if (!data) return;
                if (!includeDeleted && Number.isFinite(data.deletedAt)) return;
                result.push(normalizeEmployeePhotoField(unpackEmployeeFingerprints(data)));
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
        assertReconcileScope(opts);
        if (!employee || typeof employee !== 'object') return;
        const id = String(employee.id || '').trim();
        if (!id) return;

        const ref = employeeDocRef(id);
        if (!ref) return;

        // Garantizar updatedAt. Si el caller ya pasó uno (ej. en migración),
        // respetarlo.
        let payload = { ...unpackEmployeeFingerprints(employee) };
        const uid = auth.currentUser?.uid;
        const verify = () => {
            if (!uid || auth.currentUser?.uid !== uid) throw new Error('Cambió la cuenta al guardar el empleado');
        };
        if (typeof payload.updatedAt !== 'number') {
            payload.updatedAt = Date.now();
        }

        try {
            const hasFinancialFields = ['loans', 'loanAgreements', 'deletedItemIds']
                .some(key => Object.prototype.hasOwnProperty.call(payload, key));
            if (opts.mergeRemote || hasFinancialFields || isEmployeeFingerprintPackingEnabled(uid)) {
                await writeEmployeeTransaction(ref, payload, uid, verify, { mergeRemote: Boolean(opts.mergeRemote) });
            } else {
                // A scalar-only merge cannot touch a previously packed loan
                // array or its pool, even under the old rules.
                verify();
                await setDoc(ref, normalizeEmployeePhotoField(payload), { merge: true });
            }
            SyncStatus.markSynced();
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
            return { written: 0, saved: [] };
        }
        if (!auth.currentUser) return { written: 0, saved: [] };

        const valid = employees.filter(e => e && typeof e === 'object' && String(e.id || '').trim());
        const results = await Promise.allSettled(valid.map(e => this.saveOne(e, opts)));
        const saved = valid.filter((_, i) => results[i].status === 'fulfilled');
        return { written: saved.length, saved };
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
    async deleteConfirmed(employee, opts = {}) {
        assertReconcileScope(opts);
        const id = String(employee?.id ?? '').trim();
        const ref = employeeDocRef(id);
        if (!ref || !id) {
            const error = new Error('No se puede verificar el empleado autorizado.');
            error.code = 'failed-precondition';
            throw error;
        }
        const expected = employeeReconcileFingerprint(employee);
        return runTransaction(db, async transaction => {
            assertReconcileScope(opts);
            const snap = await transaction.get(ref);
            assertReconcileScope(opts);
            if (!snap.exists()) return false;
            if (employeeReconcileFingerprint(normalizeEmployeePhotoField(snap.data())) !== expected) {
                const error = new Error('El empleado cambió desde la confirmación.');
                error.code = 'failed-precondition';
                error.reason = 'cloud-drift';
                throw error;
            }
            transaction.delete(ref);
            return true;
        });
    },

    async deleteOne(employeeId) {
        const id = String(employeeId || '').trim();
        const ref = employeeDocRef(id);
        if (!ref) return;
        const uid = auth.currentUser?.uid;
        const verify = () => {
            if (!uid || auth.currentUser?.uid !== uid) throw new Error('Cambió la cuenta al borrar el empleado');
        };
        try {
            verify();
            try {
                await deleteDoc(ref);
                return;
            } catch (error) {
                if (error?.code !== 'permission-denied') throw error;
            }
            // A protected record can be hard-deleted only by issuing a permit
            // and deleting in the SAME transaction. Rules bind its revision and
            // request.time; a stale client cannot replay a previous permit.
            const permit = doc(db, 'users', uid, 'employeePackingDeletePermits', id);
            await runTransaction(db, async tx => {
                const snap = await tx.get(ref);
                verify();
                if (!snap.exists()) return;
                const raw = snap.data();
                if (!isPackingProtected(raw)) throw Object.assign(new Error('No se pudo eliminar el empleado'), { code: 'permission-denied' });
                await requirePackingRules(tx, uid, raw);
                verify();
                tx.set(permit, { revision: employeePackingRevision(raw), issuedAt: serverTimestamp() });
                tx.delete(ref);
            });
            // Permits are single-request proof, not permanent authorizations.
            // Cleanup is best effort, and only under the captured account.
            if (auth.currentUser?.uid === uid) {
                try { await deleteDoc(permit); } catch (_) {}
            }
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
        try {
            return onSnapshot(ref, (snap) => {
                const list = [];
                try {
                    if (snap && typeof snap.forEach === 'function') {
                        snap.forEach(d => {
                            const data = typeof d.data === 'function' ? d.data() : d;
                            if (data) list.push(normalizeEmployeePhotoField(unpackEmployeeFingerprints(data)));
                        });
                    }
                } catch (error) {
                    // Never emit a partial employee collection on decode failure.
                    SyncStatus.markError(error);
                    console.error('No se pudo recuperar un empleado de la nube:', error);
                    return;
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
