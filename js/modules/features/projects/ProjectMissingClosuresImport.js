/**
 * 📦 ProjectMissingClosuresImport.js
 *
 * Importación selectiva y segura de **únicamente** los cierres de nómina
 * (`payrollClosures`) que faltan localmente, a partir de un respaldo
 * `.json` o `.json.gz`.
 *
 * Garantías:
 * - Valida cada cierre con `payrollClosureRestoreOptions` (reglas existentes).
 * - Nunca sobrescribe, borra ni altera cierres que ya existen localmente.
 * - Nunca toca empleados, asistencias, puestos, líderes ni Caja Chica.
 */

import { payrollClosureRestoreOptions } from '../payroll/PayrollClosureBackup.js';

function getContainer(backupData) {
    if (!backupData || typeof backupData !== 'object') return {};
    return (backupData.data && typeof backupData.data === 'object') ? backupData.data : backupData;
}

/**
 * Calcula qué cierres de un respaldo faltan en el almacenamiento local.
 *
 * @param {object} options
 * @param {object} options.backupData - JSON parseado del respaldo (`{ data: { payrollClosures } }` o plano).
 * @param {Array} options.existingClosures - Cierres actualmente presentes localmente.
 * @returns {{ missingClosures: Array, skippedCount: number, totalInBackup: number }}
 */
export function findMissingClosuresFromBackup({ backupData, existingClosures = [] } = {}) {
    const container = getContainer(backupData);
    if (container.payrollClosures === undefined) {
        return { missingClosures: [], skippedCount: 0, totalInBackup: 0 };
    }
    const { payrollClosures = [] } = payrollClosureRestoreOptions(container);
    const existingIds = new Set(
        (Array.isArray(existingClosures) ? existingClosures : [])
            .map((c) => c?.id)
            .filter(Boolean)
            .map(String)
    );

    const missingClosures = [];
    let skippedCount = 0;
    for (const closure of payrollClosures) {
        if (existingIds.has(String(closure.id))) {
            skippedCount += 1;
        } else {
            missingClosures.push(closure);
        }
    }

    return {
        missingClosures,
        skippedCount,
        totalInBackup: payrollClosures.length
    };
}

/**
 * Inserta únicamente los cierres faltantes en IndexedDB, re-verificando contra
 * la lista actual para evitar sobrescribir cierres agregados concurrentemente.
 */
export async function importMissingClosuresOnly({ db, closuresToImport = [] } = {}) {
    if (!db || typeof db.getAll !== 'function' || typeof db.update !== 'function') {
        throw new Error('Se requiere una instancia válida de IndexedDB para importar cierres.');
    }
    if (typeof db.init === 'function') await db.init();
    const current = await db.getAll('payrollClosures');
    if (!Array.isArray(current)) {
        throw new Error('No se pudieron leer los cierres locales antes de importar.');
    }
    const currentIds = new Set(current.map((c) => c?.id).filter(Boolean).map(String));

    const { payrollClosures: validated = [] } = payrollClosureRestoreOptions({
        payrollClosures: Array.isArray(closuresToImport) ? closuresToImport : []
    });

    const importedIds = [];
    let skippedCount = 0;
    for (const closure of validated) {
        const cid = String(closure.id);
        if (currentIds.has(cid)) {
            skippedCount += 1;
            continue;
        }
        await db.update('payrollClosures', closure);
        currentIds.add(cid);
        importedIds.push(cid);
    }

    return {
        importedCount: importedIds.length,
        skippedCount,
        importedIds
    };
}

export default {
    findMissingClosuresFromBackup,
    importMissingClosuresOnly
};
