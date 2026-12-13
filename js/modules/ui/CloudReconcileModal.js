/**
 * CloudReconcileModal.js — Reconciliación nube ↔ local fuera de MaintenanceUI.
 * Trazabilidad SDD: REQ-R1D-01.
 * NASA Power of 10: funciones <= 45 líneas, manejo explícito de errores/cancelación/Escape, cero window.prompt.
 */

import { Modal } from '../components/Modal.js';
import { Notification as NotificationSystem } from '../components/Notification.js';
import { state } from '../core/AppState.js';
import { EmployeeRepository } from '../services/EmployeeRepository.js';
import FirebaseService from '../services/FirebaseService.js';
import { reconcileCloudFromLocal, employeeReconcileFingerprint } from '../services/CloudReconcile.js';
import { peekEntityScope } from '../features/projects/ProjectContext.js';
import { html, safeJoin } from '../utils/SafeHtml.js';

let _inFlight = false;

function _localFingerprint(list) {
    if (!Array.isArray(list)) return '';
    return employeeReconcileFingerprint(list.filter(e => e?.id != null).map(employeeReconcileFingerprint).sort());
}

function _captureScope(deps) {
    return {
        uid: deps.getUserUid(),
        projectId: deps.getProjectId(),
        localSig: _localFingerprint(deps.getLocalEmployees())
    };
}

function _isScopeIntact(deps, snap) {
    return Boolean(snap.uid)
        && deps.getUserUid() === snap.uid
        && deps.getProjectId() === snap.projectId
        && _localFingerprint(deps.getLocalEmployees()) === snap.localSig;
}

function _abortScopeChanged(deps) {
    deps.notify.error('La cuenta, la obra o los datos locales cambiaron durante la confirmación. Operación cancelada.');
    return { status: 'aborted', reason: 'scope-changed' };
}

function _resolveDeps(overrides = {}) {
    const getUserUid = overrides.getUserUid ?? (() => (globalThis.currentUser?.uid ?? (overrides.hasUser ? '__session__' : null)));
    const getProjectId = overrides.getProjectId ?? (() => peekEntityScope()?.projectId ?? null);
    const getLocalEmployees = overrides.getLocalEmployees ?? (() => overrides.employees ?? state.employees);
    return {
        employees: overrides.employees ?? state.employees,
        schemaVersion: overrides.schemaVersion ?? state.settings?.schemaVersion,
        hasUser: overrides.hasUser ?? Boolean(getUserUid()),
        getUserUid,
        getProjectId,
        getLocalEmployees,
        loadCloudEmployees: overrides.loadCloudEmployees ?? (() => EmployeeRepository.loadAll()),
        confirm: overrides.confirm ?? ((opts) => Modal.confirm(opts)),
        createSnapshot: overrides.createSnapshot ?? (async (employees) => {
            if (typeof globalThis.createFirebaseSnapshot !== 'function') {
                throw new Error('createFirebaseSnapshot no disponible');
            }
            const snapshotId = await globalThis.createFirebaseSnapshot('pre-restore', 'pre-cloud-reconcile', employees);
            if (!snapshotId) throw new Error('Snapshot de seguridad no confirmado');
            return snapshotId;
        }),
        reconcile: overrides.reconcile ?? reconcileCloudFromLocal,
        repository: overrides.repository ?? EmployeeRepository,
        markUploaded: overrides.markUploaded ?? ((saved) => FirebaseService.markEmployeesUploaded(saved)),
        notify: overrides.notify ?? NotificationSystem,
        render: overrides.render ?? (() => globalThis.render?.())
    };
}

function _buildOrphanConfirmMessage(orphans, localCount) {
    const items = orphans.slice(0, 6).map(
        (o) => html`<li><code>${o.id}</code> · ${o.name || '?'}</li>`
    );
    const more = orphans.length > 6 ? html`<li>… y ${orphans.length - 6} más</li>` : '';
    return html`<p>Se detectaron <strong>${orphans.length} documentos huérfanos</strong> en la nube que no existen en local.</p><p>Esta acción los <strong>borrará</strong> de Firestore y re-empujará los ${localCount} empleados locales como verdad.</p><p><strong>Huérfanos a eliminar:</strong></p><ul style="margin: 0 0 8px 18px; font-size: 0.9em;">${safeJoin(items)}${more}</ul><p style="font-size: 0.85em; opacity: 0.8;">Se crea snapshot de seguridad antes de empezar.</p>`;
}

async function _loadCloudOrphans(deps) {
    const isMigrated = typeof deps.schemaVersion === 'number' && deps.schemaVersion >= 2;
    if (!isMigrated || !deps.hasUser) {
        deps.notify.error('La reconciliación requiere sesión activa y cuenta migrada al modelo per-doc.');
        return null;
    }
    let cloud = null;
    try {
        cloud = await deps.loadCloudEmployees();
    } catch (e) {
        console.error('No se pudo leer la subcolección de empleados:', e);
        deps.notify.error('No se pudo leer la nube. Revisa tu conexión.');
        return null;
    }
    if (!Array.isArray(cloud)) {
        deps.notify.error('No se pudo leer la nube. Revisa tu conexión.');
        return null;
    }
    const localIds = new Set((deps.getLocalEmployees() || []).map((e) => String(e.id)));
    const orphans = cloud.filter((c) => c && c.id && !localIds.has(String(c.id)));
    if (orphans.length === 0) {
        deps.notify.info('✨ La nube ya está alineada con local. Nada que reconciliar.');
        return [];
    }
    return orphans;
}

async function _executeReconcile(deps, orphans, scopeSnap) {
    try {
        const snapshotId = await deps.createSnapshot([...deps.getLocalEmployees(), ...orphans]);
        if (!snapshotId) throw new Error('Snapshot de seguridad no confirmado');
    } catch (e) {
        console.error('No se pudo crear snapshot pre-cloud-reconcile:', e);
        deps.notify.error('No se pudo crear el snapshot de seguridad. Cancelando.');
        return { status: 'snapshot-error' };
    }
    if (!_isScopeIntact(deps, scopeSnap)) return _abortScopeChanged(deps);
    try {
        const res = await deps.reconcile(deps.getLocalEmployees(), {
            repository: deps.repository,
            onUploaded: deps.markUploaded,
            allowedDeleteIds: orphans.map((o) => String(o.id)),
            confirmedOrphans: orphans,
            expectedUid: scopeSnap.uid,
            abortOnDrift: true,
            verifyScope: () => _isScopeIntact(deps, scopeSnap)
        });
        if (res?.aborted) {
            deps.notify.error('La reconciliación se detuvo antes de completarse. Revisa el respaldo y los cambios pendientes antes de reintentar.');
            return { status: 'aborted', reason: res.reason || 'aborted', result: res };
        }
        const summary = `${res.deleted.length} huérfanos borrados · ${res.written} empleados re-empujados`;
        if (res.errors.length > 0) {
            console.warn('Reconciliación con errores parciales:', res.errors);
            deps.notify.error(`Reconciliación parcial: ${summary}. ${res.errors.length} errores — revisa la consola.`);
        } else {
            deps.notify.success(`✅ Reconciliación completa: ${summary}.`);
        }
        deps.render?.();
        return { status: res.errors.length > 0 ? 'partial' : 'completed', result: res };
    } catch (e) {
        console.error('Error en reconcileCloudFromLocal:', e);
        deps.notify.error('Error durante la reconciliación. Revisa la consola.');
        return { status: 'reconcile-error' };
    }
}

async function _runCloudReconcile(deps) {
    const scopeSnap = _captureScope(deps);
    const loaded = await _loadCloudOrphans(deps);
    if (!loaded) return { status: 'error' };
    // Freeze the confirmed data by value, not by reference to a live roster.
    const orphans = loaded.map(e => JSON.parse(employeeReconcileFingerprint(e)));
    if (orphans.length === 0) return { status: 'aligned' };
    if (!_isScopeIntact(deps, scopeSnap)) return _abortScopeChanged(deps);

    const confirm = await deps.confirm({
        title: 'Forzar limpieza nube ↔ local',
        message: _buildOrphanConfirmMessage(orphans, (deps.getLocalEmployees() || []).length),
        confirmText: `Sí, eliminar ${orphans.length} y reconciliar`,
        cancelText: 'Cancelar'
    });
    if (!confirm) return { status: 'cancelled' };
    if (!_isScopeIntact(deps, scopeSnap)) return _abortScopeChanged(deps);
    return _executeReconcile(deps, orphans, scopeSnap);
}

export async function openCloudReconcileModal(overrides = {}) {
    if (_inFlight) return { status: 'busy' };
    _inFlight = true;
    try {
        return await _runCloudReconcile(_resolveDeps(overrides));
    } finally {
        _inFlight = false;
    }
}

export const handleCloudReconcile = openCloudReconcileModal;
export default openCloudReconcileModal;
