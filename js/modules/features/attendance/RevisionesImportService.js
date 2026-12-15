/**
 * 📥 RevisionesImportService.js
 *
 * Planifica y aplica asistencias confirmadas descargadas desde Revisiones
 * (`sa-api` -> `pull_confirmed_days`) hacia el estado canónico de SA.
 *
 * Reglas de seguridad:
 * - Nunca sobrescribe días que caigan dentro de un periodo cerrado (ni en
 *   Supabase `cierres` ni en los `localClosures` de SA).
 * - Nunca sobrescribe un día ya registrado en SA con horas distintas salvo que
 *   el usuario active explícitamente `overwriteExisting`.
 * - Idempotente: si el registro en SA ya coincide en presencia y horas, se
 *   clasifica como `unchanged` y no genera escrituras innecesarias.
 * - Toda escritura pasa por `captureAttendancePositionAssignments` +
 *   `stampAttendanceWrite` + `batchSetState` + `saveApplicationData`.
 */

import { captureAttendancePositionAssignments } from '../employees/EmployeePositionAssignments.js';
import { state, stateManager, invalidateEmployeeStats, buildAttendanceIndex } from '../../core/AppState.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { stampAttendanceWrite, attendanceNoteFields } from './AttendanceRecordWriter.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function roundHours(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.round(num * 100) / 100;
}

function isDateClosed(dateKey, closures = []) {
    if (!ISO_DATE.test(String(dateKey || ''))) return false;
    return (closures || []).some(c => {
        if (!c || c.status !== 'closed') return false;
        const start = String(c.periodStart || c.period_start || '').slice(0, 10);
        const end = String(c.periodEnd || c.period_end || '').slice(0, 10);
        return Boolean(start && end && dateKey >= start && dateKey <= end);
    });
}

function resolvePositionHours(day, employee, positionIdsSet) {
    const normalHours = roundHours(day?.horasNormales);
    const overtimeHours = roundHours(day?.horasExtraAutorizadas);

    if (Array.isArray(day?.positionHours) && day.positionHours.length > 0) {
        const mapped = [];
        const seen = new Set();
        let sumNormal = 0;
        let sumOvertime = 0;
        let valid = true;

        for (const item of day.positionHours) {
            const posId = String(item?.positionId || item?.position_id || '').trim();
            const h = roundHours(item?.hours ?? item?.horasNormales ?? item?.normalHours ?? 0);
            const ot = roundHours(item?.overtimeHours ?? item?.horasExtra ?? 0);
            if (!posId || seen.has(posId) || (positionIdsSet.size > 0 && !positionIdsSet.has(posId))) {
                valid = false;
                break;
            }
            seen.add(posId);
            sumNormal = roundHours(sumNormal + h);
            sumOvertime = roundHours(sumOvertime + ot);
            mapped.push({ positionId: posId, hours: h, overtimeHours: ot });
        }

        if (valid && mapped.length > 0 && sumNormal === normalHours && sumOvertime === overtimeHours) {
            return mapped;
        }
    }

    const empPositions = Array.isArray(employee?.positions)
        ? employee.positions.map(p => (typeof p === 'string' ? p : p?.id)).filter(Boolean)
        : [];
    const fallbackPos = empPositions.find(id => positionIdsSet.size === 0 || positionIdsSet.has(id))
        || empPositions[0]
        || [...positionIdsSet][0]
        || null;

    if (!fallbackPos) return null;
    return [{ positionId: fallbackPos, hours: normalHours, overtimeHours }];
}

function sameEffectiveAttendance(existing, candidate) {
    if (!existing || existing.deletedAt != null) return false;
    const exPresent = existing.present === true;
    const candPresent = candidate.present === true;
    if (exPresent !== candPresent) return false;
    if (!candPresent) return true;
    return roundHours(existing.hoursWorked) === roundHours(candidate.hoursWorked)
        && roundHours(existing.overtimeHours) === roundHours(candidate.overtimeHours);
}

function buildCandidateRecord(day, employee, existing, positionIdsSet) {
    const dateKey = String(day.fecha || '').slice(0, 10);
    const isAbsence = day.ausencia === true
        || (roundHours(day.horasNormales) === 0 && roundHours(day.horasExtraAutorizadas) === 0);

    const existingNotes = attendanceNoteFields(existing);
    const revNote = typeof day.nota === 'string' ? day.nota.trim() : '';
    const mergedNotes = revNote
        ? (existingNotes.notes && !existingNotes.notes.includes(revNote)
            ? `${existingNotes.notes} | ${revNote}`
            : revNote)
        : existingNotes.notes;

    const baseNoteFields = {
        ...existingNotes,
        notes: mergedNotes || ''
    };

    if (isAbsence) {
        return {
            employeeId: employee.id,
            date: dateKey,
            present: false,
            hoursWorked: 0,
            overtimeHours: 0,
            selectedPosition: null,
            positionHours: [],
            multiPosition: false,
            deletedAt: null,
            ...baseNoteFields
        };
    }

    const normalHours = roundHours(day.horasNormales);
    const overtimeHours = roundHours(day.horasExtraAutorizadas);
    const total = roundHours(normalHours + overtimeHours);
    if (total <= 0 || total > 24) {
        return null;
    }

    const positionHours = resolvePositionHours(day, employee, positionIdsSet);
    if (!positionHours || positionHours.length === 0) {
        return null;
    }

    return {
        employeeId: employee.id,
        date: dateKey,
        present: true,
        hoursWorked: normalHours,
        overtimeHours,
        selectedPosition: positionHours[0].positionId,
        positionHours,
        multiPosition: positionHours.length > 1,
        deletedAt: null,
        ...baseNoteFields
    };
}

/**
 * Función pura: clasifica los días confirmados recibidos de `sa_pull_confirmed_days`
 * contra el estado local de SA antes de escribir nada.
 */
export function planRevisionesImport({
    days = [],
    cierres = [],
    localClosures = [],
    employees = [],
    positions = [],
    attendance = {},
    overwriteExisting = false
} = {}) {
    const employeeById = new Map((employees || []).map(emp => [String(emp?.id), emp]));
    const positionIdsSet = new Set((positions || []).map(pos => String(pos?.id)).filter(Boolean));
    const allClosures = [...(cierres || []), ...(localClosures || [])];

    const toApply = [];
    const conflicts = [];
    const unchanged = [];
    const blockedClosed = [];
    const unmatched = [];
    const skippedRejected = [];

    for (const day of (days || [])) {
        const aliasEmpId = String(day?.origenEmployeeId || '').trim();
        const canonicalEmpId = String(day?.saEmployeeId || '').trim();
        const empId = aliasEmpId || canonicalEmpId;
        const dateKey = String(day?.fecha || '').slice(0, 10);
        if (!empId || !ISO_DATE.test(dateKey)) continue;

        if (isDateClosed(dateKey, allClosures)) {
            blockedClosed.push({ employeeId: empId, date: dateKey, day });
            continue;
        }

        const employee = (aliasEmpId ? employeeById.get(aliasEmpId) : null) || employeeById.get(canonicalEmpId);
        if (!employee) {
            unmatched.push({ employeeId: empId, date: dateKey, number: day?.number || '', name: day?.name || '', day });
            continue;
        }

        if (day.estado === 'rechazado' && day.ausencia !== true) {
            skippedRejected.push({ employeeId: empId, date: dateKey, employee, day });
            continue;
        }

        const key = `${employee.id}-${dateKey}`;
        const existing = attendance?.[key] || null;
        const record = buildCandidateRecord(day, employee, existing, positionIdsSet);
        if (!record) {
            skippedRejected.push({ employeeId: empId, date: dateKey, employee, day, reason: 'invalid_hours_or_position' });
            continue;
        }

        if (sameEffectiveAttendance(existing, record)) {
            unchanged.push({ key, employeeId: employee.id, date: dateKey, employee, record, day });
            continue;
        }

        const hasExistingActive = Boolean(existing && existing.deletedAt == null && (existing.present === true || roundHours(existing.hoursWorked) > 0));
        const item = { key, employeeId: employee.id, date: dateKey, employee, record, existing, day };

        if (hasExistingActive && !overwriteExisting) {
            conflicts.push(item);
        } else {
            toApply.push(item);
        }
    }

    const touchedDates = [...new Set(toApply.map(item => item.date))].sort();

    return {
        toApply,
        conflicts,
        unchanged,
        blockedClosed,
        unmatched,
        skippedRejected,
        touchedDates,
        overwriteExisting: Boolean(overwriteExisting)
    };
}

function runtimeDependencies(overrides = {}) {
    return {
        state,
        stampAttendanceWrite,
        batchSetState: callback => stateManager.batchSetState(callback),
        invalidateEmployeeStats,
        buildAttendanceIndex,
        saveApplicationData,
        ...overrides
    };
}

/**
 * Aplica los registros listos (`plan.toApply`) al estado de SA y persiste.
 */
export async function applyRevisionesImportPlan(plan, {
    now = Date.now(),
    announce = 'Asistencia importada desde Revisiones',
    deps = {}
} = {}) {
    if (!plan || !Array.isArray(plan.toApply)) {
        throw new TypeError('Plan de importación de Revisiones inválido');
    }
    const runtime = runtimeDependencies(deps);
    if (!runtime.state?.attendance || typeof runtime.state.attendance !== 'object') {
        throw new TypeError('Estado de asistencia no disponible');
    }
    if (plan.toApply.length === 0) {
        return { appliedCount: 0, writtenKeys: [], touchedDates: [] };
    }

    const stampedWrites = plan.toApply.map(item => ({
        key: item.key,
        employeeId: item.employeeId,
        date: item.date,
        record: runtime.stampAttendanceWrite(
            captureAttendancePositionAssignments({ ...item.record, positionHours: item.record.positionHours.map(p => ({ ...p })) }, runtime.state, now),
            now
        )
    }));

    const touchedEmployees = [...new Set(stampedWrites.map(w => w.employeeId))];
    const touchedDates = [...new Set(stampedWrites.map(w => w.date))].sort();

    runtime.batchSetState(batchState => {
        const target = batchState || runtime.state;
        for (const write of stampedWrites) {
            target.attendance[write.key] = write.record;
        }
        touchedEmployees.forEach(empId => runtime.invalidateEmployeeStats(empId));
        touchedDates.forEach(dateKey => runtime.buildAttendanceIndex(dateKey));
    });

    await runtime.saveApplicationData({
        dateKey: touchedDates[touchedDates.length - 1],
        announce
    });

    return {
        appliedCount: stampedWrites.length,
        writtenKeys: stampedWrites.map(w => w.key),
        touchedDates
    };
}

export default { planRevisionesImport, applyRevisionesImportPlan };
