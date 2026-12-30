import { mergeAttendanceRecords } from '../features/attendance/AttendanceMerge.js';

// La retención libera meses de la memoria sin quitarlos de IndexedDB.
// El respaldo de todas las obras se arma aparte, sin reactivar la caché,
// cambiar fechas de acceso ni sincronizar registros con otra cuenta.
export async function readAttendanceForBackup(db, state) {
    if (!state.useIndexedDB) return state.attendance || {};
    const rows = await db.getAll('attendance');
    if (!Array.isArray(rows)) throw new Error('No se pudo leer el historial de asistencia para el respaldo.');
    const history = Object.create(null);
    for (const row of rows) {
        if (typeof row?.key !== 'string' || !row.key || Object.hasOwn(Object.prototype, row.key)) {
            throw new Error('Hay una jornada sin una clave válida. Revisa la asistencia antes de guardar la copia.');
        }
        const { key, recoveryProtected, lastAccessed, ...record } = row;
        history[key] = record;
    }
    // Mismo criterio que al cargar un rango. Conserva ediciones recientes,
    // notas con revisión independiente y marcas de borrado.
    return mergeAttendanceRecords(state.attendance, history);
}
