import { auth } from '../../data/firebase.js';
import {
    isFullImportIsolationInProgress, isLocalDataWipeInProgress,
    isProjectRepairIsolationInProgress, stampDatasetEpochOptions
} from '../../services/PersistenceService.js';
import { restoreAttendanceWrite, tombstoneAttendanceWrite } from './AttendanceRecordWriter.js';

let accountEpoch = 0;

export function invalidateAttendanceUndoSession() {
    accountEpoch += 1;
}

export function snapshotAttendance(record) {
    return record ? JSON.parse(JSON.stringify(record)) : null;
}

export function restoreAttendanceSnapshot(previous, current, scope) {
    return previous
        ? restoreAttendanceWrite(previous, scope)
        : tombstoneAttendanceWrite(current, Date.now(), scope);
}

function employeeContext(employee) {
    return JSON.stringify([employee.projectId, employee.projectIds, employee.active, employee.deletedAt]);
}

// El render marca accesos para la retención; eso no modifica la asistencia.
function attendanceContext(record) {
    return JSON.stringify(record, (key, value) => key === 'lastAccessed' ? undefined : value);
}

export function captureAttendanceUndo(state, changes) {
    const epoch = accountEpoch;
    const uid = auth.currentUser?.uid ?? null;
    const attendance = state.attendance;
    const { __datasetEpochRef, __datasetEpoch } = stampDatasetEpochOptions();
    const ids = new Set(changes.map(change => change.employeeId));
    const employees = new Map(state.employees.filter(emp => ids.has(emp.id))
        .map(emp => [emp.id, [emp, employeeContext(emp)]]));
    const records = changes.map(({ key }) => [key, attendanceContext(attendance[key])]);

    return () => {
        if (epoch !== accountEpoch || uid !== (auth.currentUser?.uid ?? null)
            || attendance !== state.attendance || __datasetEpochRef.value !== __datasetEpoch
            || isFullImportIsolationInProgress() || isLocalDataWipeInProgress()
            || isProjectRepairIsolationInProgress()) return false;
        const current = state.employees.filter(emp => ids.has(emp.id));
        return employees.size === ids.size && current.length === employees.size
            && current.every(emp => {
                const [record, context] = employees.get(emp.id) ?? [];
                return record === emp && context === employeeContext(emp);
            })
            && records.every(([key, value]) => attendanceContext(state.attendance[key]) === value);
    };
}
