import { captureAttendancePositionAssignments } from '../employees/EmployeePositionAssignments.js';
import { state, stateManager, invalidateEmployeeStats, buildAttendanceIndex } from '../../core/AppState.js';
import { saveApplicationData } from '../../services/PersistenceService.js';
import { stampAttendanceWrite } from './AttendanceRecordWriter.js';
import { stageSaAudit, discardSaAuditCandidate } from '../audit/SaMutationAudit.js';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function isValidIsoDate(value) {
    const match = ISO_DATE.exec(value || '');
    if (!match) return false;
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
        date.getUTCMonth() + 1 === month &&
        date.getUTCDate() === day;
}

function isNonNegativeHours(value) {
    return Number.isFinite(value) && value >= 0;
}

function validateWrite(write, date) {
    if (!write || typeof write.key !== 'string' || !write.key) {
        throw new TypeError('Invalid attendance write key');
    }
    const record = write.record;
    const positions = record?.positionHours;
    const positionIds = Array.isArray(positions)
        ? positions.map(position => position?.positionId)
        : [];
    const uniquePositionIds = new Set(positionIds);
    const positionHoursValid = Array.isArray(positions) &&
        positions.length > 0 &&
        positions.every(position =>
            typeof position?.positionId === 'string' &&
            position.positionId &&
            isNonNegativeHours(position.hours) &&
            isNonNegativeHours(position.overtimeHours));
    const positionTotals = positionHoursValid
        ? positions.reduce((totals, position) => ({
            normalHours: totals.normalHours + position.hours,
            overtimeHours: totals.overtimeHours + position.overtimeHours
        }), { normalHours: 0, overtimeHours: 0 })
        : null;
    const totalHours = record && isNonNegativeHours(record.hoursWorked) && isNonNegativeHours(record.overtimeHours)
        ? record.hoursWorked + record.overtimeHours
        : NaN;
    const explicitZeroHours = record?.present === false &&
        totalHours === 0 &&
        record.deletedAt == null;
    const attendanceStateValid = record?.present === true
        ? totalHours > 0 && totalHours <= 24
        : explicitZeroHours;
    const zeroPositionShapeValid = explicitZeroHours &&
        record.selectedPosition === null &&
        Array.isArray(positions) &&
        positions.length === 0 &&
        record.multiPosition === false;
    const workedPositionShapeValid = record?.present === true &&
        typeof record.selectedPosition === 'string' &&
        Boolean(record.selectedPosition) &&
        positionHoursValid &&
        uniquePositionIds.size === positions?.length &&
        positions?.[0]?.positionId === record.selectedPosition &&
        record.multiPosition === (positions?.length > 1) &&
        positionTotals?.normalHours === record.hoursWorked &&
        positionTotals?.overtimeHours === record.overtimeHours;
    const malformed = !record ||
        typeof record.employeeId !== 'string' || !record.employeeId ||
        record.date !== date ||
        !attendanceStateValid ||
        !isNonNegativeHours(record.hoursWorked) ||
        !isNonNegativeHours(record.overtimeHours) ||
        (!zeroPositionShapeValid && !workedPositionShapeValid);
    if (malformed) throw new TypeError(`Malformed attendance write: ${write.key}`);
    if (write.key !== `${record.employeeId}-${date}`) {
        throw new TypeError(`Attendance write key does not match record: ${write.key}`);
    }
}

export function validateMiniAttendanceApplyPlan(plan) {
    if (!plan || !isValidIsoDate(plan.date)) throw new TypeError('Invalid apply plan date');
    if (!Number.isInteger(plan.draftRevision) || plan.draftRevision < 1 ||
        !Number.isInteger(plan.conflictRevision) || plan.conflictRevision < 1 ||
        !Array.isArray(plan.writes) || !Array.isArray(plan.keptKeys)) {
        throw new TypeError('Malformed resolved apply plan');
    }

    const writeKeys = new Set();
    for (const write of plan.writes) {
        validateWrite(write, plan.date);
        if (writeKeys.has(write.key)) throw new TypeError(`Duplicate attendance write key: ${write.key}`);
        writeKeys.add(write.key);
    }
    const keptKeys = new Set();
    for (const key of plan.keptKeys) {
        if (typeof key !== 'string' || !key) throw new TypeError('Invalid kept attendance key');
        if (keptKeys.has(key) || writeKeys.has(key)) {
            throw new TypeError(`Duplicate attendance plan key: ${key}`);
        }
        keptKeys.add(key);
    }
    return true;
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

function mutableClone(value, seen = new WeakMap()) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (seen.has(value)) return seen.get(value);

    const clone = Array.isArray(value) ? [] : {};
    seen.set(value, clone);
    Object.entries(value).forEach(([key, child]) => {
        clone[key] = mutableClone(child, seen);
    });
    return clone;
}

function resultFor(plan, writtenKeys) {
    return Object.freeze({
        date: plan.date,
        appliedCount: writtenKeys.length,
        writtenKeys: Object.freeze([...writtenKeys]),
        keptCount: plan.keptKeys.length,
        keptKeys: Object.freeze([...plan.keptKeys])
    });
}

export async function applyMiniAttendancePlan(plan, {
    now = Date.now(),
    announce = 'Asistencia importada',
    confirmLocalSave = false,
    deps = {}
} = {}) {
    validateMiniAttendanceApplyPlan(plan);
    const runtime = runtimeDependencies(deps);
    if (!runtime.state?.attendance || typeof runtime.state.attendance !== 'object') {
        throw new TypeError('Attendance state is unavailable');
    }
    if (plan.writes.length === 0) return resultFor(plan, []);

    const stampedWrites = plan.writes.map(write => ({
        key: write.key,
        employeeId: write.record.employeeId,
        // The review/apply plan is deeply frozen to prevent accidental edits
        // after user approval. Frozen nested arrays cannot be placed directly
        // behind AppState's recursive Proxy: proxying positionHours[0] would
        // violate the ECMAScript invariant for non-configurable properties.
        // Cross the boundary with a fully mutable copy before stamping/storing.
        record: runtime.stampAttendanceWrite(captureAttendancePositionAssignments(mutableClone(write.record), runtime.state, now), now)
    }));
    const touchedEmployees = [...new Set(stampedWrites.map(write => write.employeeId))];
    const unwrap = value => value?._rawTarget || value;
    const originalMap = confirmLocalSave ? unwrap(runtime.state.attendance) : null;
    const previous = confirmLocalSave ? new Map(stampedWrites.map(write => [
        write.key, Object.hasOwn(originalMap, write.key) ? mutableClone(originalMap[write.key]) : undefined
    ])) : null;
    const writtenSnapshot = confirmLocalSave ? new Map(stampedWrites.map(write => [
        write.key, JSON.stringify(write.record)
    ])) : null;

    runtime.batchSetState(batchState => {
        const target = batchState || runtime.state;
        for (const write of stampedWrites) {
            target.attendance[write.key] = write.record;
            stageSaAudit('attendance', write.record, 'attendance.import');
        }
        touchedEmployees.forEach(employeeId => runtime.invalidateEmployeeStats(employeeId));
        runtime.buildAttendanceIndex(plan.date);
    });
    if (!confirmLocalSave) {
        await runtime.saveApplicationData({ dateKey: plan.date, announce });
    } else {
        try {
            const outcome = await runtime.saveApplicationData({
                dateKey: plan.date, announce, immediate: true, requireLocalSuccess: true
            });
            if (outcome?.localOk !== true) throw new Error('No se pudo confirmar el guardado en este dispositivo.');
        } catch (error) {
            for (const { record } of stampedWrites) discardSaAuditCandidate('attendance', record);
            // Only roll back our own speculative writes. A dataset swap or a
            // newer edit during the save must win over this rollback.
            runtime.batchSetState(batchState => {
                const target = batchState || runtime.state;
                if (unwrap(target.attendance) !== originalMap) return;
                for (const { key, record } of stampedWrites) {
                    const current = unwrap(target.attendance[key]);
                    if (current !== record || JSON.stringify(current) !== writtenSnapshot.get(key)) continue;
                    if (previous.get(key) === undefined) delete target.attendance[key];
                    else target.attendance[key] = previous.get(key);
                }
                touchedEmployees.forEach(employeeId => runtime.invalidateEmployeeStats(employeeId));
                runtime.buildAttendanceIndex(plan.date);
            });
            throw error;
        }
    }
    return resultFor(plan, stampedWrites.map(write => write.key));
}

export default applyMiniAttendancePlan;
