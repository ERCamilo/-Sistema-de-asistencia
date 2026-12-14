// Destructive confirmations are snapshots of user intent, not authorization
// to mutate a different account, dataset or project after an asynchronous read.
import { getAttendanceReadContext } from '../../services/FirebaseService.js';
import { ensureAllAttendanceHistory, stampDatasetEpochOptions, isLocalDataWipeInProgress,
    isFullImportIsolationInProgress, isProjectRepairIsolationInProgress } from '../../services/PersistenceService.js';
import { getDownloadPauseRevision } from '../../services/SyncPauseService.js';
import { peekEntityScope, projectContext } from '../projects/ProjectContext.js';
import { Modal } from '../../components/Modal.js';

function contextKey() {
    return JSON.stringify([getAttendanceReadContext(), peekEntityScope(),
        projectContext.selectionRequest]);
}

export function captureDeletionContext() {
    return { key: contextKey(), epoch: stampDatasetEpochOptions() };
}

export function isDeletionContextCurrent(context) {
    const { __datasetEpochRef, __datasetEpoch } = context.epoch;
    return context.key === contextKey() && __datasetEpochRef.value === __datasetEpoch
        && !isLocalDataWipeInProgress() && !isFullImportIsolationInProgress()
        && !isProjectRepairIsolationInProgress();
}

export function notifyDeletionContextChanged() {
    void Modal.alert({ title: 'Operación cancelada',
        message: 'El contexto de los datos cambió. Vuelve a abrir la operación para verificar los datos actuales.' });
}

export function notifyHistoryVerificationFailure(retry) {
    void Modal.confirm({ title: 'No se pudo verificar el historial de asistencia',
        message: 'Comprueba la conexión o reanuda la descarga si está pausada. Después, vuelve a verificar el historial antes de eliminar.',
        confirmText: 'Reintentar verificación', cancelText: 'Cancelar', type: 'warning',
        onConfirm: once(retry) });
}

// Modal.confirm does not await callbacks. Consume each confirmation once,
// including during its closing animation. A retry opens a new confirmation.
export function once(action) {
    let used = false;
    return (...args) => {
        if (used) return;
        used = true;
        return action(...args);
    };
}

export async function verifyDeletionHistory(context, retry, { fresh = false } = {}) {
    if (!isDeletionContextCurrent(context)) {
        notifyDeletionContextChanged();
        return false;
    }
    const pauseRevision = getDownloadPauseRevision();
    try {
        await ensureAllAttendanceHistory({ fresh });
        if (pauseRevision !== getDownloadPauseRevision()) throw new Error("Cambió la pausa de descarga");
    } catch (_) {
        if (isDeletionContextCurrent(context)) notifyHistoryVerificationFailure(() => {
            if (isDeletionContextCurrent(context)) return retry();
            notifyDeletionContextChanged();
        });
        else notifyDeletionContextChanged();
        return false;
    }
    if (!isDeletionContextCurrent(context)) {
        notifyDeletionContextChanged();
        return false;
    }
    return true;
}
