/**
 * ☁️🔧 CloudReconcile.js
 *
 * Red de seguridad para cuando el wizard de duplicados deja la nube en
 * estado inconsistente: local tiene N empleados ya saneados, pero
 * users/{uid}/employees/ todavía conserva los UUIDs absorbidos (porque
 * el delete encolado falló, abortó, o nunca se encoló).
 *
 * Estrategia "local-es-verdad" sin destruir datos:
 *   1. Lee la subcolección remota completa.
 *   2. Calcula los ids que están en la nube pero NO en el state local
 *      → ésos son huérfanos que el usuario quiere ver eliminados.
 *   3. Borra los huérfanos uno a uno.
 *   4. Re-empuja todos los empleados locales con saveMany (mergeRemote
 *      true por defecto: cualquier dato que la nube todavía tenga y
 *      local no, se preserva en el resultado — gracias al fix de
 *      unionById que ya no descarta items sin id).
 *
 * El helper es agnóstico al state global: recibe la lista local como
 * argumento y un repository inyectable para que los tests no necesiten
 * Firebase real.
 */

const _defaultRepoLoader = async () => {
    const mod = await import('./EmployeeRepository.js');
    return mod.EmployeeRepository || mod.default;
};

/**
 * @param {Array<object>} localEmployees Lista local autoritativa.
 * @param {object} [opts]
 * @param {object} [opts.repository] Stub para tests (debe exponer
 *   loadAll, deleteOne, saveMany).
 * @param {(progress: {phase: string, current?: number, total?: number}) => void} [opts.onProgress]
 * @returns {Promise<{cloudBefore:number, cloudAfter:number, deleted:string[], written:number, errors:Array}>}
 */
// Canonical comparison of the JSON-compatible employee payload (including
// independent photo/loan changes, which need not bump employee.updatedAt).
export function employeeReconcileFingerprint(employee) {
    return JSON.stringify(employee, (_key, value) => {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
        }
        return value;
    });
}

export async function reconcileCloudFromLocal(localEmployees, opts = {}) {
    const errors = [];
    const repository = opts.repository || await _defaultRepoLoader();
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
    // Callback para que el caller (que sí conoce el EntityUploadTracker) marque
    // como subidas las entidades re-empujadas: este flujo escribe por fuera de
    // saveEntities, así que sin esto el watermark queda stale y el próximo
    // saveEntities re-sube todo (cuota). CloudReconcile es repository-agnóstico
    // por diseño, así que no toca el tracker directamente.
    const onUploaded = typeof opts.onUploaded === 'function' ? opts.onUploaded : () => {};

    const localList = Array.isArray(localEmployees) ? localEmployees : [];
    const localIds = new Set(
        localList
            .map(e => e && e.id != null ? String(e.id) : null)
            .filter(Boolean)
    );

    const verifyScope = typeof opts.verifyScope === 'function' ? opts.verifyScope : () => true;
    const allowedSet = opts.allowedDeleteIds != null
        ? new Set(Array.from(opts.allowedDeleteIds, (id) => String(id)))
        : null;
    const confirmed = opts.confirmedOrphans == null ? null : new Map(
        opts.confirmedOrphans.map(e => [String(e.id), e])
    );
    const abortResult = (reason, extra = {}) => ({
        cloudBefore: extra.cloudBefore ?? 0,
        cloudAfter: extra.cloudAfter ?? 0,
        deleted: extra.deleted ?? [],
        written: extra.written ?? 0,
        saved: extra.saved ?? [],
        errors,
        aborted: true,
        reason,
        ...(extra.unexpectedIds ? { unexpectedIds: extra.unexpectedIds } : {})
    });

    if (!verifyScope()) {
        errors.push({ op: 'scope', error: 'La cuenta, la obra o los datos locales cambiaron antes de iniciar.' });
        return abortResult('scope-changed');
    }

    onProgress({ phase: 'loading-cloud' });
    // M1: loadAll() devuelve null (o valor no-array) ante fallo de lectura.
    // Si no pudimos leer la nube NO calculamos ni ejecutamos borrados.
    const cloudListRaw = await repository.loadAll();
    const validCloud = Array.isArray(cloudListRaw);
    if (!validCloud) {
        errors.push({ op: 'loadCloud', error: 'No se pudo leer la nube; se omite el borrado de huérfanos' });
        if (confirmed) return abortResult('cloud-read-error');
    }
    const cloudList = validCloud ? cloudListRaw : [];
    const cloudBefore = cloudList.length;

    const orphans = cloudList
        .map(e => e && e.id != null ? String(e.id) : null)
        .filter(Boolean)
        .filter(id => !localIds.has(id));

    if (allowedSet) {
        const unexpectedIds = orphans.filter(id => !allowedSet.has(id));
        if (opts.abortOnDrift && unexpectedIds.length > 0) {
            errors.push({ op: 'drift', error: 'Nuevos registros en la nube tras la confirmación', ids: unexpectedIds });
            return abortResult('cloud-drift', { cloudBefore, cloudAfter: cloudBefore, unexpectedIds });
        }
    }
    const toDelete = allowedSet ? orphans.filter(id => allowedSet.has(id)) : orphans;
    if (confirmed) {
        const changed = cloudList.filter(e => e && toDelete.includes(String(e.id))
            && (!confirmed.has(String(e.id)) || employeeReconcileFingerprint(e) !== employeeReconcileFingerprint(confirmed.get(String(e.id)))));
        if (changed.length || typeof repository.deleteConfirmed !== 'function') {
            errors.push({ op: 'drift', error: 'Los registros confirmados cambiaron o no se pueden verificar.', ids: changed.map(e => String(e.id)) });
            return abortResult('cloud-drift', { cloudBefore, cloudAfter: cloudBefore });
        }
    }

    const deleted = [];
    for (let i = 0; i < toDelete.length; i++) {
        if (!verifyScope()) {
            errors.push({ op: 'scope', error: 'Cambio de cuenta o de obra detectado durante la limpieza.' });
            return abortResult('scope-changed', { cloudBefore, cloudAfter: cloudBefore - deleted.length, deleted });
        }
        const id = toDelete[i];
        onProgress({ phase: 'deleting', current: i + 1, total: toDelete.length });
        try {
            if (confirmed) {
                const removed = await repository.deleteConfirmed(confirmed.get(id), {
                    expectedUid: opts.expectedUid, verifyScope
                });
                if (removed) deleted.push(id);
            } else {
                await repository.deleteOne(id);
                deleted.push(id);
            }
        } catch (e) {
            errors.push({ id, op: 'delete', error: String(e?.message || e) });
            if (confirmed) {
                return abortResult(e?.reason || 'delete-conflict', {
                    cloudBefore, cloudAfter: cloudBefore - deleted.length, deleted
                });
            }
        }
    }

    if (!verifyScope()) {
        errors.push({ op: 'scope', error: 'Cambio de cuenta o de obra detectado antes de escribir en la nube.' });
        return abortResult('scope-changed', { cloudBefore, cloudAfter: cloudBefore - deleted.length, deleted });
    }

    onProgress({ phase: 'pushing-local', total: localList.length });
    let written = 0;
    let saved = [];
    try {
        const saveOptions = { mergeRemote: true };
        if (opts.expectedUid != null) Object.assign(saveOptions, { expectedUid: opts.expectedUid, verifyScope });
        const res = await repository.saveMany(localList, saveOptions);
        written = res?.written ?? 0;
        saved = Array.isArray(res?.saved) ? res.saved : [];
        const savedIds = new Set(saved.filter(e => e?.id != null).map(e => String(e.id)));
        const missingIds = [...localIds].filter(id => !savedIds.has(id));
        if (missingIds.length || written !== localIds.size || saved.length !== written) {
            errors.push({ op: 'saveMany', error: 'No se guardaron todos los empleados locales.', ids: missingIds });
        }
        if (!verifyScope()) {
            errors.push({ op: 'scope', error: 'La sesión cambió durante la escritura.' });
            return abortResult('scope-changed', { cloudBefore, cloudAfter: cloudBefore - deleted.length, deleted, written, saved });
        }
        // Actualizar el watermark con lo efectivamente escrito (no toda la
        // lista): si un write falló, ese id sigue siendo candidato.
        try { onUploaded(saved); } catch (e) { errors.push({ op: 'onUploaded', error: String(e?.message || e) }); }
    } catch (e) {
        errors.push({ op: 'saveMany', error: String(e?.message || e) });
    }

    onProgress({ phase: 'done' });

    return {
        cloudBefore,
        cloudAfter: cloudBefore - deleted.length,
        deleted,
        written,
        saved,
        errors
    };
}

export default { reconcileCloudFromLocal };
