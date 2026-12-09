import { planFinancialRecovery } from './ProjectFinancialRecovery.js';
import { reviewFinancialPlanRepair } from './ProjectFinancialPlanRepair.js';
import { findProjectNameConflict, duplicateProjectNameMessage } from './ProjectNames.js';
import { planProjectMerge } from './ProjectMergePlan.js';
import { protectedProjectIds, usageStoreNames } from './ProjectUsage.js';
/**
 * 🔧 ProjectOwnershipRepairService.js — R07 A2b (application service)
 *
 * Explicit, reusable, durable service the future UI calls to repair already-
 * damaged project ownership after the user has chosen a resolution action.
 * Orchestration only: all classification/planning logic lives in the pure A1
 * module (ProjectOwnershipReconciliation.js).
 *
 * Supported actions (A2b scope):
 *   MAP_TO_EXISTING        — map selected entities to a valid durable project.
 *   CREATE_PROJECT_AND_MAP — create a recovery project, then map in one tx.
 *   QUARANTINE             — persist legacy-unresolved: sentinel and record provenance.
 *   RESOLVE_LATER          — alias for QUARANTINE (user deferred without choosing).
 *
 * Unsupported (A2b): archive, delete. Returns a stable unsupported result.
 *
 * ─── Durable-truth contract (A2c-1) ──────────────────────────────────────────
 *
 * Caller-selected employee objects are SELECTORS ONLY. Their ids are resolved,
 * but authoritative employees / projects / attendance / positions / leaders
 * are read from IndexedDB inside the SAME readwrite transaction that performs
 * the repair. A forged or stale caller catalog never authorizes a target:
 *   - MAP_TO_EXISTING validates the target against DURABLE projects.
 *   - CREATE_PROJECT_AND_MAP decides existence from DURABLE projects and only
 *     treats an existing id as a safe retry when its identity is compatible.
 *
 * Read-modify-write runs inside ONE native readwrite IDB transaction spanning
 * every store the action needs. Reads (getAll / get) are issued at transaction
 * start; writes are performed synchronously from the final read callback while
 * the transaction is still active. Any request error / abort rejects the
 * promise and leaves both durable state and in-memory state unchanged.
 *
 * Only OWNERSHIP fields are mutated, on the freshest durable objects. Unrelated
 * employee fields (loans/payments/name/salary/positions/…) and unrelated
 * attendance fields are preserved. The post-commit memory update is likewise
 * field-scoped: it merges the repaired projectId into the CURRENT in-memory
 * objects instead of replacing them with durable/caller snapshots, preserving
 * unsaved in-memory edits captured by a suspended save.
 *
 * Idempotency:
 *   - MAP_TO_EXISTING is NO_OP only when both the employee AND all of its
 *     canonically-owned attendance already carry the target projectId.
 *   - QUARANTINE is NO_OP only when the employee AND all of its canonically-
 *     owned attendance already carry the same quarantine id.
 */

import indexedDBService from '../../services/IndexedDBService.js';
import {
    advanceDatasetEpoch,
    beginProjectRepairIsolation,
    endProjectRepairIsolation,
    isFullImportIsolationInProgress,
    resumeSuspendedSaveOptions,
    drainMainSyncOutbox, captureVerifiedEntityContext, isVerifiedEntityContextCurrent
} from '../../services/PersistenceService.js';
import { MainSyncStore } from '../../services/MainSyncStore.js';
import { peekEntityScope, effectiveProjectId } from './EntityProjectScope.js';
import { stateManager } from '../../core/AppState.js';
import {
    analyzeProjectOwnership,
    planEmployeeProjectReassignment,
    matchEmployeeAttendance,
    isExplicitProjectId,
    isQuarantineProjectId,
    makeQuarantineProjectId
} from './ProjectOwnershipReconciliation.js';
import { Project, PROJECT_STATUS } from './Project.js';
import { Position } from '../employees/Position.js';
import { remapPositionInAttendanceRecord } from '../../services/AttendancePositionAudit.js';
import { stampAttendanceWrite } from '../attendance/AttendanceRecordWriter.js';
import { slugify } from '../../utils/Helpers.js';
import { createDefaultConfig, cloneConfig } from '../payroll/ProjectPayrollConfig.js';

// ─── Constants ───────────────────────────────────────────────────────────────

export const REPAIR_ACTION = Object.freeze({
    MAP_TO_EXISTING:        'MAP_TO_EXISTING',
    CREATE_PROJECT_AND_MAP: 'CREATE_PROJECT_AND_MAP',
    QUARANTINE:             'QUARANTINE',
    MAP_CATALOG_ENTITIES:  'MAP_CATALOG_ENTITIES',
    MAP_FINANCIAL_PLAN: 'MAP_FINANCIAL_PLAN',
    MERGE_PROJECT:          'MERGE_PROJECT',
    RESOLVE_LATER:          'QUARANTINE', // alias
});

export const REPAIR_STATUS = Object.freeze({
    OK:          'OK',
    NO_OP:       'NO_OP',
    CONFLICT:    'CONFLICT',
    ERROR:       'ERROR',
    UNSUPPORTED: 'UNSUPPORTED'
});

/** Key under which reconciliation metadata is stored in the 'settings' IDB store. */
export const RECONCILIATION_META_KEY = 'reconciliationMeta';

/** Stores read-and-written by a repair transaction (all actions). */
const REPAIR_STORES = ['projects', 'employees', 'attendance', 'positions', 'leaders', 'settings'];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function deepCopy(value) {
    if (value === null || value === undefined) return value;
    try {
        if (typeof structuredClone === 'function') return structuredClone(value);
    } catch (_) { /* fall through */ }
    return JSON.parse(JSON.stringify(value));
}

function trimId(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/** Index a list of records by trimmed `id`. */
function indexById(list) {
    const m = new Map();
    for (const item of (Array.isArray(list) ? list : [])) {
        if (item && typeof item === 'object') {
            const id = trimId(item.id);
            if (id) m.set(id, item);
        }
    }
    return m;
}

/** Same key derivation as the pure module for list-form records. */
function recordKeyOfListRecord(record, index) {
    const id = trimId(record?.id);
    if (id) return id;
    const num = trimId(record?.number);
    if (num) return `num:${num}`;
    return `index:${index}`;
}

/** Normalize caller attendance (map or array) to a keyed map. */
function collectCallerAttendanceMap(attendance) {
    const map = {};
    if (Array.isArray(attendance)) {
        attendance.forEach((r, i) => {
            if (!r || typeof r !== 'object') return;
            map[recordKeyOfListRecord(r, i)] = r;
        });
    } else if (attendance && typeof attendance === 'object') {
        for (const key of Object.keys(attendance)) {
            const r = attendance[key];
            if (r && typeof r === 'object') map[key] = r;
        }
    }
    return map;
}

/** Durable attendance keyed exactly as stored in IndexedDB. */
function buildDurableAttendanceMap(durableAttendance) {
    const map = {};
    for (const rec of (Array.isArray(durableAttendance) ? durableAttendance : [])) {
        if (!rec || typeof rec !== 'object') continue;
        const key = trimId(rec.key);
        if (key) map[key] = rec;
    }
    return map;
}

/**
 * Caller state is selection/UI context only. If it contains attendance for a
 * selected employee that is not durable yet, fail closed instead of silently
 * creating it or ignoring it and letting a suspended save resurrect it later.
 */
function findCallerOnlyAttendanceConflict(selectedEmployees, callerAttendance, durableAttendanceMap) {
    const callerMap = collectCallerAttendanceMap(callerAttendance);
    if (Object.keys(callerMap).length === 0) return null;

    for (const employee of selectedEmployees) {
        const match = matchEmployeeAttendance(employee, callerMap);
        if (!match.ok) {
            return {
                reason: `caller attendance for employee "${trimId(employee?.id)}" is ambiguous and cannot be reconciled safely`,
                conflicts: match.conflicts || []
            };
        }
        for (const { key } of match.matched) {
            if (!Object.prototype.hasOwnProperty.call(durableAttendanceMap, key)) {
                return {
                    reason: `unpersisted attendance "${key}" for employee "${trimId(employee?.id)}" is not durable yet`,
                    conflicts: [{ kind: 'UNPERSISTED_ATTENDANCE', key, employeeId: trimId(employee?.id) }]
                };
            }
        }
    }
    return null;
}

/** Put a record into a store obtained from an open transaction. */
function txPut(tx, storeName, record) {
    tx.objectStore(storeName).put(record);
}

/** Counts from analyzeProjectOwnership for a given dataset/catalog. */
function analyzeCounts(employees, attendance, positions, leaders, catalog) {
    return analyzeProjectOwnership(
        { employees, positions, leaders, attendance },
        catalog
    ).summary.counts;
}


function moveKeyedEmployeeSetting(container, fromId, toId) {
    const source = container && typeof container === 'object' ? { ...container } : {};
    if (!Object.prototype.hasOwnProperty.call(source, fromId)) return source;
    if (!Object.prototype.hasOwnProperty.call(source, toId)) {
        source[toId] = deepCopy(source[fromId]);
    }
    delete source[fromId];
    return source;
}

/**
 * Detach an operational leader relation that is invalid for the destination
 * project (R07 Direction): a leader belonging to another project is NOT an
 * operational relation to preserve nor a conflict the user must resolve — it is
 * silently detached (leaderId nulled) when reconciling the employee. Historical
 * /audit metadata (e.g. crossProjectLeaderId) is optional and never affects
 * operation. Returns a deep copy only when a change is required.
 */
function detachInvalidLeader(employee, leadersById, targetProjectId) {
    const leaderId = trimId(employee?.leaderId);
    if (!leaderId) return { employee, changed: false, detached: null };
    const leader = leadersById.get(leaderId);
    const invalid = !leader || leader.active === false || trimId(leader?.projectId) !== trimId(targetProjectId);
    if (!invalid) return { employee, changed: false, detached: null };
    const copy = deepCopy(employee);
    copy.leaderId = null;
    return { employee: copy, changed: true, detached: leaderId };
}

function describeDetachedLeader({ leaderId, leader, targetProjectId, entityName, positionId } = {}) {
    const id = trimId(leaderId);
    const name = String(leader?.name || entityName || id || 'Líder');
    const currentProjectId = trimId(leader?.projectId) || null;
    let kind;
    let message;

    if (!leader) {
        kind = 'MISSING_LEADER_DEFINITION';
        message = `Referenced leader "${id}" is missing and will be detached.`;
    } else if (leader.active === false) {
        kind = 'INACTIVE_LEADER';
        message = `Leader "${name}" (${id}) is inactive and will be detached.`;
    } else if (!isExplicitProjectId(currentProjectId)) {
        kind = 'UNRESOLVED_LEADER_OWNERSHIP';
        message = `Leader "${name}" (${id}) has no valid project ownership and will be detached.`;
    } else if (currentProjectId !== trimId(targetProjectId)) {
        kind = 'LEADER_PROJECT_CONFLICT';
        message = `Leader "${name}" (${id}) belongs to another project and will be detached.`;
    } else {
        return null;
    }

    return {
        kind,
        leaderId: id,
        entityId: id,
        entityName: leader?.name || entityName,
        currentProjectId,
        targetProjectId: trimId(targetProjectId),
        message,
        ...(positionId ? { positionId } : {})
    };
}

/**
 * F1: true when an attendance record is owned by a valid durable catalog
 * project DIFFERENT from the repair target. Such a record is legitimate
 * history and must stay byte-stable during position-history migration; only
 * empty/invalid/quarantine-owned/target-owned records may be migrated.
 */
function isRecordOwnedByOtherValidProject(record, catalogIds, targetProjectId) {
    const recPid = trimId(record?.projectId);
    if (!recPid) return false;
    if (recPid === trimId(targetProjectId)) return false;
    return catalogIds.has(recPid);
}

function applyEmployeePositionRemaps(employee, remaps = [], repairTimestamp = Date.now()) {
    const copy = deepCopy(employee);
    let changed = false;
    for (const remap of remaps) {
        const fromId = trimId(remap?.fromPositionId);
        const toId = trimId(remap?.toPositionId);
        if (!fromId || !toId || fromId === toId) continue;
        const positions = Array.isArray(copy.positions) ? copy.positions.map(String) : [];
        const legacyMatch = String(copy.positionId || '') === fromId;
        if (!positions.includes(fromId) && !legacyMatch) continue;
        const nextPositions = positions.includes(fromId)
            ? positions.map(id => id === fromId ? toId : id)
            : [...positions, toId];
        copy.positions = [...new Set(nextPositions)];
        if (legacyMatch) copy.positionId = toId;
        copy.positionSalaries = moveKeyedEmployeeSetting(copy.positionSalaries, fromId, toId);
        copy.positionSalaryModes = moveKeyedEmployeeSetting(copy.positionSalaryModes, fromId, toId);
        if (copy.positionAssignments) copy.positionAssignments = moveKeyedEmployeeSetting(copy.positionAssignments, fromId, toId);
        copy.customWorkingDays = moveKeyedEmployeeSetting(copy.customWorkingDays, fromId, toId);
        changed = true;
    }
    if (changed) {
        copy.positionsUpdatedAt = repairTimestamp;
        copy.updatedAt = repairTimestamp;
    }
    return { employee: copy, changed };
}

function preparePositionRemaps({ selectedEmployees, durablePositions, targetProjectId, positionRemaps = [], repairTimestamp }) {
    const requested = Array.isArray(positionRemaps) ? positionRemaps : [];
    if (!requested.length) {
        return {
            ok: true,
            conflicts: [],
            byEmployeeId: new Map(),
            previewEmployees: selectedEmployees
        };
    }

    const selectedById = indexById(selectedEmployees);
    const positionsById = indexById(durablePositions);
    const byEmployeeId = new Map();
    const conflicts = [];
    const seen = new Set();

    for (const raw of requested) {
        const employeeId = trimId(raw?.employeeId);
        const fromPositionId = trimId(raw?.fromPositionId);
        const toPositionId = trimId(raw?.toPositionId);
        const key = `${employeeId}\u0000${fromPositionId}`;
        const employee = selectedById.get(employeeId);
        const targetPosition = positionsById.get(toPositionId);

        if (!employeeId || !employee) {
            conflicts.push({ kind: 'POSITION_REMAP_EMPLOYEE_NOT_SELECTED', employeeId });
            continue;
        }
        if (!fromPositionId || !toPositionId || fromPositionId === toPositionId) {
            conflicts.push({ kind: 'POSITION_REMAP_INVALID', employeeId, fromPositionId, toPositionId });
            continue;
        }
        if (seen.has(key)) {
            conflicts.push({ kind: 'POSITION_REMAP_DUPLICATE', employeeId, fromPositionId });
            continue;
        }
        seen.add(key);
        const assignedPositions = Array.isArray(employee.positions) ? employee.positions.map(String) : [];
        const sourceAssigned = assignedPositions.includes(fromPositionId)
            || String(employee.positionId || '') === fromPositionId;
        if (!sourceAssigned) {
            conflicts.push({ kind: 'POSITION_REMAP_SOURCE_NOT_ASSIGNED', employeeId, fromPositionId });
            continue;
        }
        if (!targetPosition) {
            conflicts.push({ kind: 'POSITION_REMAP_TARGET_MISSING', employeeId, toPositionId });
            continue;
        }
        if (trimId(targetPosition.projectId) !== trimId(targetProjectId)) {
            conflicts.push({
                kind: 'POSITION_REMAP_TARGET_WRONG_PROJECT',
                employeeId,
                toPositionId,
                targetProjectId,
                actualProjectId: trimId(targetPosition.projectId) || null
            });
            continue;
        }
        const item = {
            employeeId,
            fromPositionId,
            toPositionId,
            // Phase B: la reconciliación inicial corrige la asignación actual
            // sin reescribir historia. La migración histórica queda como una
            // operación explícita separada y opt-in.
            migrateHistory: raw?.migrateHistory === true
        };
        const list = byEmployeeId.get(employeeId) || [];
        list.push(item);
        byEmployeeId.set(employeeId, list);
    }

    // A single destination position can store only one special salary and
    // schedule per employee. Reject incompatible merges instead of silently
    // keeping the first value and losing another custom rate.
    for (const employee of selectedEmployees) {
        const id = trimId(employee?.id);
        const remaps = byEmployeeId.get(id) || [];
        for (const field of ['positionSalaries', 'positionSalaryModes', 'positionAssignments', 'customWorkingDays']) {
            const values = employee?.[field] || {};
            const byTarget = new Map();
            for (const remap of remaps) {
                const to = remap.toPositionId;
                const candidates = [
                    ...(Object.prototype.hasOwnProperty.call(values, to) ? [values[to]] : []),
                    ...(Object.prototype.hasOwnProperty.call(values, remap.fromPositionId) ? [values[remap.fromPositionId]] : []),
                    ...(byTarget.has(to) ? [byTarget.get(to)] : [])
                ];
                if (candidates.some(value => JSON.stringify(value) !== JSON.stringify(candidates[0]))) {
                    conflicts.push({ kind: 'POSITION_SPECIAL_SETTING_CONFLICT', employeeId: id, field, toPositionId: to });
                }
                if (candidates.length) byTarget.set(to, candidates[0]);
            }
        }
    }
    if (conflicts.length) {
        return { ok: false, conflicts, byEmployeeId: new Map(), previewEmployees: selectedEmployees };
    }

    const previewEmployees = selectedEmployees.map(employee =>
        applyEmployeePositionRemaps(
            employee,
            byEmployeeId.get(trimId(employee?.id)) || [],
            repairTimestamp
        ).employee
    );

    return { ok: true, conflicts: [], byEmployeeId, previewEmployees };
}

function preparePositionCopies({
    durablePositions,
    durableLeaders,
    targetProjectId,
    positionCopies = [],
    repairTimestamp
}) {
    const requested = Array.isArray(positionCopies) ? positionCopies : [];
    if (!requested.length) {
        return {
            ok: true,
            conflicts: [],
            writes: [],
            effectivePositions: durablePositions || [],
            copies: [],
            detachedLeaders: []
        };
    }

    const target = trimId(targetProjectId);
    const positionsById = indexById(durablePositions);
    const leadersById = indexById(durableLeaders);
    const conflicts = [];
    const writes = [];
    const copies = [];
    const detachedLeaders = [];
    const seenEquivalentCopies = new Set();
    const initialPositionIds = new Set(positionsById.keys());
    const queuedCopyIds = new Set();
    const effectivePositions = [...(durablePositions || [])];

    for (const raw of requested) {
        const fromPositionId = trimId(raw?.fromPositionId);
        const newPositionId = trimId(raw?.newPositionId);
        const source = positionsById.get(fromPositionId);
        let leaderId = trimId(raw?.leaderId) || null;
        const requestedName = String(raw?.name || '').trim();

        if (!source) {
            conflicts.push({ kind: 'POSITION_COPY_SOURCE_MISSING', fromPositionId });
            continue;
        }
        if (!newPositionId || newPositionId === fromPositionId) {
            conflicts.push({ kind: 'POSITION_COPY_ID_INVALID', fromPositionId, newPositionId });
            continue;
        }

        const equivalentKey = `${target}\u0000${fromPositionId}\u0000${slugify(requestedName || source?.name || '')}`;
        if (seenEquivalentCopies.has(equivalentKey)) {
            // A duplicate generated by the UI reuses the one queued id. A
            // durable id requested again is still a real collision and must
            // fail closed (F2).
            if (initialPositionIds.has(newPositionId) && !queuedCopyIds.has(newPositionId)) {
                conflicts.push({
                    kind: 'POSITION_COPY_ID_COLLISION',
                    fromPositionId,
                    newPositionId,
                    targetProjectId: target
                });
            }
            continue;
        }
        seenEquivalentCopies.add(equivalentKey);

        const existing = positionsById.get(newPositionId);
        if (existing) {
            // F2: any pre-existing newPositionId — same-project or not — is a
            // collision. create-similar must produce a NEW destination-owned id;
            // an id collision fails closed with zero durable writes.
            conflicts.push({
                kind: 'POSITION_COPY_ID_COLLISION',
                fromPositionId,
                newPositionId,
                targetProjectId: target
            });
            continue;
        }

        let detachedLeader = null;
        if (leaderId) {
            const leader = leadersById.get(leaderId);
            detachedLeader = describeDetachedLeader({
                leaderId,
                leader,
                targetProjectId: target,
                positionId: newPositionId
            });
            if (detachedLeader) {
                detachedLeaders.push(detachedLeader);
                leaderId = null;
            }
        }

        const payload = deepCopy(source);
        payload.id = newPositionId;
        payload.projectId = target;
        payload.name = requestedName || source.name;
        payload.leaderId = leaderId;
        payload.active = true;
        payload.updatedAt = repairTimestamp;
        payload.lastStatusChange = null;
        payload.statusHistory = [];
        delete payload.crossProjectLeaderId;

        // Normaliza la copia con el modelo real para no persistir campos fuera
        // del contrato Position.
        const model = new Position(payload);
        const normalized = model.toJSON();
        writes.push(normalized);
        effectivePositions.push(normalized);
        positionsById.set(newPositionId, normalized);
        queuedCopyIds.add(newPositionId);
        copies.push({
            fromPositionId,
            newPositionId,
            payload: normalized,
            created: true
        });
    }

    if (conflicts.length) {
        return {
            ok: false,
            conflicts,
            writes: [],
            effectivePositions: durablePositions || [],
            copies: [],
            detachedLeaders: []
        };
    }

    return { ok: true, conflicts: [], writes, effectivePositions, copies, detachedLeaders };
}

/**
 * F4 (R07 Direction): a destination position the employee ends up on (remap
 * target) may still reference a leader from another project, a missing leader,
 * or an inactive leader. Such a leader is NOT an operational relation to
 * preserve nor a conflict the user must resolve — it is detached (leaderId
 * nulled and crossProjectLeaderId cleared) during the repair and surfaced as
 * non-blocking `detachedPositionLeaders` info.
 */
function preparePositionLeaderDetachments({
    remapPreparation,
    positionsById,
    leadersById,
    targetProjectId,
    repairTimestamp
}) {
    const writes = [];
    const detached = [];
    const visited = new Map();
    const target = trimId(targetProjectId);

    for (const remaps of (remapPreparation?.byEmployeeId?.values() || [])) {
        for (const remap of remaps) {
            const toId = trimId(remap?.toPositionId);
            if (!toId || visited.has(toId)) continue;
            const position = positionsById.get(toId);
            visited.set(toId, position || null);
            if (!position) continue;
            const leaderId = trimId(position?.leaderId);
            if (!leaderId) continue;
            const leader = leadersById.get(leaderId);
            const detachedLeader = describeDetachedLeader({
                leaderId,
                leader,
                targetProjectId: target,
                positionId: toId
            });
            if (!detachedLeader) continue;

            const copy = deepCopy(position);
            copy.leaderId = null;
            delete copy.crossProjectLeaderId;
            copy.updatedAt = repairTimestamp;
            writes.push(copy);
            detached.push(detachedLeader);
        }
    }

    return { writes, detached };
}

// ─── Dependency analysis ──────────────────────────────────────────────────────

/**
 * Inspect whether the selected employees reference positions or leaders whose
 * project ownership would become inconsistent after reassignment. Returns a
 * structured summary for the future UI.
 *
 * Rule for A2b:
 * - A position/leader is "inconsistent" only when it has an EXPLICIT projectId
 *   that differs from the repair target AND is NOT already shared by employees
 *   remaining in the source project. Positions/leaders with no explicit
 *   projectId are legacy-unscoped and are NOT silently moved.
 * - Returns { ok, conflicts, dependencySummary }.
 */
function inspectDependencies({ employees, allEmployees, positions, leaders, targetProjectId }) {
    const selectedIds = new Set(employees.map(e => trimId(e.id)).filter(Boolean));
    const conflicts = [];
    const dependencySummary = {
        positions: [],
        leaders:  [],
        sharedPositions: [],
        sharedLeaders:  [],
        detachedLeaders: []
    };

    // Collect position ids referenced by selected employees.
    const referencedPositionIds = new Set();
    for (const emp of employees) {
        if (Array.isArray(emp.positions)) {
            emp.positions.forEach(pid => {
                const id = trimId(pid);
                if (id) referencedPositionIds.add(id);
            });
        }
        const singlePositionId = trimId(emp.positionId);
        if (singlePositionId) referencedPositionIds.add(singlePositionId);
    }

    // Determine which referenced positions are also referenced by employees NOT
    // in the selected set (i.e., shared across the move boundary).
    const sharedPositionIds = new Set();
    for (const emp of (allEmployees || [])) {
        if (selectedIds.has(trimId(emp.id))) continue;
        const empPosIds = Array.isArray(emp.positions) ? emp.positions.map(trimId) : [];
        if (emp.positionId) empPosIds.push(trimId(emp.positionId));
        for (const pid of empPosIds) {
            if (referencedPositionIds.has(pid)) sharedPositionIds.add(pid);
        }
    }

    const foundPositionIds = new Set();
    for (const pos of (positions || [])) {
        const posId = trimId(pos?.id);
        if (!referencedPositionIds.has(posId)) continue;
        foundPositionIds.add(posId);
        const posProjectId = trimId(pos?.projectId);
        const isShared = sharedPositionIds.has(posId);

        if (isShared) dependencySummary.sharedPositions.push(posId);
        else dependencySummary.positions.push(posId);

        if (!isExplicitProjectId(posProjectId) || posProjectId !== targetProjectId) {
            const kind = !isExplicitProjectId(posProjectId)
                ? 'UNRESOLVED_POSITION_OWNERSHIP'
                : (isShared ? 'SHARED_POSITION_CONFLICT' : 'POSITION_PROJECT_CONFLICT');
            conflicts.push({
                kind,
                entityId: posId,
                entityName: pos.name,
                currentProjectId: posProjectId || null,
                targetProjectId,
                shared: isShared,
                message: `Position "${pos.name}" (${posId}) is not safely owned by target project "${targetProjectId}".`
            });
        }
    }
    for (const posId of referencedPositionIds) {
        if (!foundPositionIds.has(posId)) {
            conflicts.push({
                kind: 'MISSING_POSITION_DEFINITION',
                entityId: posId,
                currentProjectId: null,
                targetProjectId,
                message: `Referenced position "${posId}" is missing from the durable catalog.`
            });
        }
    }

    // Leaders: collect both employee-level relations and the leader attached
    // to a resulting destination position. A missing, unresolved, inactive, or
    // cross-project leader is detached, never surfaced as a blocking conflict.
    const referencedLeaderIds = new Set();
    const leaderPositionById = new Map();
    for (const emp of employees) {
        const leaderId = trimId(emp.leaderId);
        if (leaderId) referencedLeaderIds.add(leaderId);
    }

    // `employees` is the post-remap preview. Only target-owned positions are
    // resulting operational positions; a source position that still blocks
    // remains outside this non-blocking leader summary.
    for (const pos of (positions || [])) {
        const positionId = trimId(pos?.id);
        if (!referencedPositionIds.has(positionId)) continue;
        if (trimId(pos?.projectId) !== trimId(targetProjectId)) continue;
        const leaderId = trimId(pos?.leaderId);
        if (leaderId) {
            referencedLeaderIds.add(leaderId);
            if (!leaderPositionById.has(leaderId)) leaderPositionById.set(leaderId, positionId);
        }
    }

    const foundLeaderIds = new Set();
    for (const lead of (leaders || [])) {
        const leadId = trimId(lead?.id);
        if (!referencedLeaderIds.has(leadId)) continue;
        foundLeaderIds.add(leadId);
        dependencySummary.leaders.push(leadId);
        const detached = describeDetachedLeader({
            leaderId: leadId,
            leader: lead,
            targetProjectId,
            entityName: lead.name,
            positionId: leaderPositionById.get(leadId)
        });
        if (detached) dependencySummary.detachedLeaders.push(detached);
    }
    for (const leadId of referencedLeaderIds) {
        if (!foundLeaderIds.has(leadId)) {
            const detached = describeDetachedLeader({
                leaderId: leadId,
                targetProjectId,
                positionId: leaderPositionById.get(leadId)
            });
            if (detached) dependencySummary.detachedLeaders.push(detached);
        }
    }

    // The same leader can be referenced by both the employee and its position.
    // One summary row is enough; the repair still clears every invalid edge.
    const seenDetachedLeaderIds = new Set();
    dependencySummary.detachedLeaders = dependencySummary.detachedLeaders.filter(item => {
        const id = trimId(item?.entityId);
        if (!id || seenDetachedLeaderIds.has(id)) return false;
        seenDetachedLeaderIds.add(id);
        return true;
    });

    return { ok: conflicts.length === 0, conflicts, dependencySummary };
}

// ─── Reconciliation metadata helpers ─────────────────────────────────────────

/**
 * Merge a repair event into the persisted reconciliation metadata record.
 * The record is stored under key RECONCILIATION_META_KEY in the 'settings' store.
 */
function buildUpdatedMeta(existingMeta, event) {
    const base = existingMeta || { key: RECONCILIATION_META_KEY, repairs: [] };
    const repairs = Array.isArray(base.repairs) ? [...base.repairs] : [];
    repairs.push({
        ...event,
        timestamp: Date.now()
    });
    return { ...base, key: RECONCILIATION_META_KEY, repairs };
}

// ─── In-memory state helpers (field-scoped) ─────────────────────────────────

/**
 * Merge repaired projectIds into the CURRENT in-memory employees/attendance.
 * Field-scoped: only the projectId (and its fresh updatedAt) are touched on the
 * current object, so any unsaved in-memory edit (name, loans, …) captured by a
 * suspended save is preserved instead of being replaced by a durable/caller
 * snapshot. The updatedAt stamp matches the durable write so EntityUploadTracker
 * does not filter the change.
 */
function applyFieldScopedMemoryUpdate(memoryUpdate) {
    if (!memoryUpdate) return;
    if (memoryUpdate.pettyCashProjectIds?.size && stateManager._state.pettyCash) {
        const current = stateManager._state.pettyCash;
        stateManager.setState({ pettyCash: { ...current, projects: (current.projects || []).map(record => {
            const target = memoryUpdate.pettyCashProjectIds.get(trimId(record.id));
            return target === undefined ? record : { ...record, officialProjectId: target, updatedAt: memoryUpdate.repairTimestamp };
        }) } });
    }
    if (memoryUpdate.financialPlanPatch) {
        const patch = memoryUpdate.financialPlanPatch;
        stateManager.setState({ employees: (stateManager._state.employees || []).map(employee => {
            if (trimId(employee.id) !== trimId(patch.employeeId)) return employee;
            return { ...employee, updatedAt: memoryUpdate.repairTimestamp,
                [patch.kind]: (employee[patch.kind] || []).map(plan => trimId(plan.id) === trimId(patch.planId)
                    ? { ...plan, projectId: patch.targetProjectId, updatedAt: memoryUpdate.repairTimestamp } : plan) };
        }) });
    }
    if (memoryUpdate.employeeMerges?.size) {
        // Fusión de obras: solo los campos que el plan cambió, sobre el objeto ACTUAL
        // en memoria, para no pisar ediciones sin guardar de otros campos.
        stateManager.setState({ employees: (stateManager._state.employees || []).map(employee => {
            const patch = memoryUpdate.employeeMerges.get(trimId(employee?.id));
            if (!patch) return employee;
            return { ...employee, ...deepCopy(patch), updatedAt: memoryUpdate.repairTimestamp };
        }) });
    }
    const employeeProjectIds = memoryUpdate.employeeProjectIds;
    const attendanceProjectIds = memoryUpdate.attendanceProjectIds;
    const employeePositionPatches = memoryUpdate.employeePositionPatches;
    const attendanceRecordPatches = memoryUpdate.attendanceRecordPatches;
    const employeeLeaderPatches = memoryUpdate.employeeLeaderPatches;
    const positionLeaderPatches = memoryUpdate.positionLeaderPatches;
    const positionCopies = memoryUpdate.positionCopies;
    const positionProjectIds = memoryUpdate.positionProjectIds;
    const leaderProjectIds = memoryUpdate.leaderProjectIds;
    const repairTimestamp = memoryUpdate.repairTimestamp;
    if (memoryUpdate.leaderCopies?.length) {
        const current = stateManager._state.leaders || [];
        const ids = new Set(current.map(leader => trimId(leader.id)));
        stateManager.setState({ leaders: [...current, ...memoryUpdate.leaderCopies.filter(leader => !ids.has(trimId(leader.id)))] });
    }

    if (positionProjectIds?.size) {
        stateManager.setState({ positions: (stateManager._state.positions || []).map(position => {
            const target = positionProjectIds.get(trimId(position?.id));
            return target === undefined ? position : { ...position, projectId: target, updatedAt: repairTimestamp };
        }) });
    }
    if (leaderProjectIds?.size) {
        stateManager.setState({ leaders: (stateManager._state.leaders || []).map(leader => {
            const target = leaderProjectIds.get(trimId(leader?.id));
            return target === undefined ? leader : { ...leader, projectId: target, updatedAt: repairTimestamp };
        }) });
    }

    if ((employeeProjectIds && employeeProjectIds.size) || (employeePositionPatches && employeePositionPatches.size) || (employeeLeaderPatches && employeeLeaderPatches.size)) {
        const newEmployees = (stateManager._state.employees || []).map(e => {
            const empId = trimId(e?.id);
            const pid = employeeProjectIds?.get(empId);
            const positionPatch = employeePositionPatches?.get(empId);
            const leaderPatch = employeeLeaderPatches?.get(empId);
            if (pid === undefined && !positionPatch && leaderPatch === undefined) return e;
            const copy = deepCopy(e);
            if (pid !== undefined) copy.projectId = pid;
            if (leaderPatch !== undefined) copy.leaderId = leaderPatch;
            if (positionPatch) {
                for (const key of ['positions', 'positionSalaries', 'positionSalaryModes', 'positionAssignments', 'customWorkingDays', 'positionsUpdatedAt']) {
                    if (Object.prototype.hasOwnProperty.call(positionPatch, key)) {
                        copy[key] = deepCopy(positionPatch[key]);
                    }
                }
                if (Object.prototype.hasOwnProperty.call(positionPatch, 'positionId')) {
                    if (positionPatch.positionId === undefined) delete copy.positionId;
                    else copy.positionId = positionPatch.positionId;
                }
            }
            if (repairTimestamp != null) copy.updatedAt = repairTimestamp;
            return copy;
        });
        stateManager.setState({ employees: newEmployees });
    }

    if ((attendanceProjectIds && attendanceProjectIds.size) || (attendanceRecordPatches && attendanceRecordPatches.size)) {
        const newAttendance = { ...(stateManager._state.attendance || {}) };
        const keys = new Set([
            ...(attendanceProjectIds ? attendanceProjectIds.keys() : []),
            ...(attendanceRecordPatches ? attendanceRecordPatches.keys() : [])
        ]);
        for (const key of keys) {
            const existing = newAttendance[key];
            if (!existing) continue;
            const copy = deepCopy(existing);
            const pid = attendanceProjectIds?.get(key);
            const recordPatch = attendanceRecordPatches?.get(key);
            if (pid !== undefined) copy.projectId = pid;
            if (recordPatch) {
                if (Object.prototype.hasOwnProperty.call(recordPatch, 'selectedPosition')) {
                    copy.selectedPosition = recordPatch.selectedPosition;
                }
                if (Object.prototype.hasOwnProperty.call(recordPatch, 'positionHours')) {
                    copy.positionHours = deepCopy(recordPatch.positionHours);
                }
            }
            if (repairTimestamp != null) copy.updatedAt = repairTimestamp;
            newAttendance[key] = copy;
        }
        stateManager.setState({ attendance: newAttendance });
    }

    // Destination-owned position copies are merged into the in-memory catalog so
    // the UI sees the created position without a reload (durable/memory parity).
    if (Array.isArray(positionCopies) && positionCopies.length) {
        const positions = Array.isArray(stateManager._state.positions) ? stateManager._state.positions : [];
        const positionsById = new Map(positions.map(p => [trimId(p?.id), p]));
        const nextPositions = [...positions];
        for (const copy of positionCopies) {
            const id = trimId(copy?.id);
            if (!id) continue;
            if (!positionsById.has(id)) {
                positionsById.set(id, copy);
                nextPositions.push(copy);
            }
        }
        if (nextPositions.length !== positions.length) {
            stateManager.setState({ positions: nextPositions });
        }
    }

    // F4: detach cross-project/missing/inactive leaders from destination
    // positions in memory (durable/memory parity for leaderId nulling).
    if (positionLeaderPatches && positionLeaderPatches.size) {
        const positions = Array.isArray(stateManager._state.positions) ? stateManager._state.positions : [];
        const nextPositions = positions.map(p => {
            const patch = positionLeaderPatches.get(trimId(p?.id));
            if (!patch) return p;
            const copy = deepCopy(p);
            if (Object.prototype.hasOwnProperty.call(patch, 'leaderId')) {
                copy.leaderId = patch.leaderId;
            }
            if (patch.crossProjectLeaderId === undefined) delete copy.crossProjectLeaderId;
            else copy.crossProjectLeaderId = patch.crossProjectLeaderId;
            if (repairTimestamp != null) copy.updatedAt = repairTimestamp;
            return copy;
        });
        stateManager.setState({ positions: nextPositions });
    }
    if (memoryUpdate.financialEmployeePatches?.length) {
        const financialById = new Map(memoryUpdate.financialEmployeePatches.map(e => [trimId(e.id), e]));
        stateManager.setState({ employees: (stateManager._state.employees || []).map(e => {
            const patched = financialById.get(trimId(e.id));
            if (!patched) return e;
            const fields = {};
            for (const kind of ['loans','advances','bonuses','deductions']) if (Array.isArray(patched[kind])) fields[kind] = patched[kind];
            return { ...e, ...fields, updatedAt: memoryUpdate.repairTimestamp };
        }) });
    }

}

// ─── Transaction helper ──────────────────────────────────────────────────────

/**
 * Run one native readwrite IDB transaction spanning `storeNames`. Issues a read
 * (getAll for every store, get for the settings meta key) at transaction start,
 * then invokes `planFn(reads, tx)` synchronously from the final read callback
 * while the transaction is still active. `planFn` may perform writes through
 * `tx` and must return a value. Resolves with that value on oncomplete and
 * rejects on onerror/onabort.
 */
function runReadWriteTransaction(db, storeNames, planFn, { fullRead = [] } = {}) {
    return new Promise((resolve, reject) => {
        const stores = [...new Set(storeNames)];
        const tx = db.transaction(stores, 'readwrite');
        const reads = {};
        let settled = false;
        let pending = stores.length;
        let result;

        const fail = (err) => {
            if (settled) return;
            settled = true;
            try { tx.abort(); } catch (_) { /* noop */ }
            reject(err || tx.error || new Error('Reconciliation transaction failed'));
        };

        tx.oncomplete = () => {
            if (settled) return;
            settled = true;
            resolve(result);
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        for (const name of stores) {
            const store = tx.objectStore(name);
            const req = (name === 'settings' && !fullRead.includes(name))
                ? store.get(RECONCILIATION_META_KEY)
                : store.getAll();
            req.onsuccess = (event) => {
                if (settled) return;
                reads[name] = event.target.result;
                pending -= 1;
                if (pending === 0) {
                    try {
                        result = planFn(reads, tx);
                    } catch (err) {
                        fail(err);
                    }
                }
            };
            req.onerror = () => fail(req.error);
        }
    });
}

// ─── In-transaction planning (durable truth) ────────────────────────────────

function conflictResult(reason, extra = {}) {
    return { status: REPAIR_STATUS.CONFLICT, reason, conflicts: [], affected: [], ...extra };
}

/**
 * Compute the "after" counts by applying the same field-scoped projectId merge
 * (used for memory) to the effective durable dataset. Classification only reads
 * projectId, so unrelated unsaved edits do not affect these counts.
 */
function computeAfterCounts({ effEmployees, effAttendanceMap, effPositions, effLeaders, catalog, employeeProjectIds, attendanceProjectIds }) {
    const afterEmployees = effEmployees.map(e => {
        const pid = employeeProjectIds.get(trimId(e?.id));
        if (pid === undefined) return e;
        const copy = deepCopy(e);
        copy.projectId = pid;
        return copy;
    });
    const afterAttendance = { ...effAttendanceMap };
    for (const [key, pid] of attendanceProjectIds) {
        const existing = afterAttendance[key];
        if (existing) {
            const copy = deepCopy(existing);
            copy.projectId = pid;
            afterAttendance[key] = copy;
        }
    }
    return analyzeCounts(afterEmployees, afterAttendance, effPositions, effLeaders, catalog);
}

/** Plan one employee's reassignment and return durable write + memory info. */
function planEmployeeRepair({
    freshest,
    effAttendanceMap,
    targetProjectId,
    planCatalog,
    repairTimestamp,
    positionRemaps = [],
    assignUnpositionedHistory = false,
    leadersById = new Map()
}) {
    const empId = trimId(freshest.id);
    const plan = planEmployeeProjectReassignment({
        employee: freshest,
        attendance: effAttendanceMap,
        targetProjectId,
        catalog: planCatalog
    });
    if (!plan.ok) {
        return { ok: false, conflicts: plan.conflicts, empId };
    }

    // F1: valid other-project catalog ids must stay byte-stable during
    // position-history migration.
    const planCatalogIds = new Set(
        (Array.isArray(planCatalog) ? planCatalog : [])
            .map(p => trimId(p?.id))
            .filter(id => isExplicitProjectId(id))
    );

    const projectChanged = trimId(plan.employee?.projectId) !== trimId(freshest.projectId);
    // Target-project position/leader reconciliation is valid only when the
    // employee itself will belong to the target after this repair. An
    // attendance-only repair may deliberately preserve a valid employee in
    // another project; in that case its current position/leader are unrelated
    // to the attendance target and must remain byte-stable.
    const employeeUsesTargetProject = trimId(plan.employee?.projectId) === trimId(targetProjectId);
    const positionOutcome = employeeUsesTargetProject
        ? applyEmployeePositionRemaps(plan.employee, positionRemaps, repairTimestamp)
        : { employee: plan.employee, changed: false };
    plan.employee = positionOutcome.employee;
    const leaderOutcome = employeeUsesTargetProject
        ? detachInvalidLeader(plan.employee, leadersById, targetProjectId)
        : { employee: plan.employee, changed: false, detached: null };
    plan.employee = leaderOutcome.employee;
    const employeeChanged = projectChanged || positionOutcome.changed || leaderOutcome.changed;
    if (employeeChanged) plan.employee.updatedAt = repairTimestamp;

    const attendanceChanges = [];
    for (const planned of plan.attendanceRecords) {
        const key = planned.key;
        const original = effAttendanceMap[key];
        let record = planned.record;
        let positionChanged = false;

        for (const remap of positionRemaps) {
            if (remap?.migrateHistory !== true) continue;
            // F1: a record already owned by a valid catalog project different
            // from the target is legitimate history — skip its position-history
            // migration so it stays byte-stable (identity, projectId,
            // selectedPosition, positionHours, updatedAt).
            if (isRecordOwnedByOtherValidProject(original, planCatalogIds, targetProjectId)) continue;
            const remapped = remapPositionInAttendanceRecord(record, {
                fromId: remap.fromPositionId,
                toId: remap.toPositionId,
                now: repairTimestamp
            });
            if (remapped.changed) {
                record = remapped.record;
                positionChanged = true;
            }
        }

        // For the existing-account recovery flow, put unclassified worked days
        // on the employee's first resulting position. Preserve every recorded
        // hour; only fill the portion not already attributed by positionHours.
        const primaryPosition = plan.employee?.positions?.[0] || plan.employee?.positionId;
        if (assignUnpositionedHistory && employeeUsesTargetProject && primaryPosition && record?.present === true
            && record?.deletedAt == null && !record?.selectedPosition
            && !isRecordOwnedByOtherValidProject(original, planCatalogIds, targetProjectId)) {
            const entries = Array.isArray(record.positionHours) ? record.positionHours.map(entry => ({ ...entry })) : [];
            const remainingHours = Math.max(0, (Number(record.hoursWorked) || 0)
                - entries.reduce((sum, entry) => sum + (Number(entry.hours) || 0), 0));
            const remainingOvertime = Math.max(0, (Number(record.overtimeHours) || 0)
                - entries.reduce((sum, entry) => sum + (Number(entry.overtimeHours) || 0), 0));
            const existing = entries.find(entry => String(entry?.positionId || '') === String(primaryPosition));
            if (existing) {
                existing.hours = (Number(existing.hours) || 0) + remainingHours;
                existing.overtimeHours = (Number(existing.overtimeHours) || 0) + remainingOvertime;
            } else if (remainingHours || remainingOvertime || !entries.length) {
                entries.push({ positionId: primaryPosition, hours: remainingHours, overtimeHours: remainingOvertime });
            }
            record = stampAttendanceWrite({ ...record, selectedPosition: primaryPosition, positionHours: entries }, repairTimestamp);
            positionChanged = true;
        }
        const projectChanged = trimId(original?.projectId) !== trimId(record?.projectId);
        if (projectChanged || positionChanged) {
            // Solo los campos que realmente cambian reciben un timestamp fresco.
            // Una asistencia histórica ya vinculada a otra obra válida se deja
            // byte-estable durante una reparación de pertenencia actual.
            record.updatedAt = repairTimestamp;
            attendanceChanges.push({ key, record, positionChanged, projectChanged });
        }
    }

    return {
        ok: true,
        empId,
        employeeChanged,
        projectChanged,
        positionChanged: positionOutcome.changed,
        detachedLeader: leaderOutcome.detached,
        plannedEmployee: plan.employee,
        attendanceChanges
    };
}

/**
 * Split selected employees by whether their employee ownership will actually
 * use the requested target. A valid employee may be selected only because an
 * attendance record is orphaned; that employee must stay out of all
 * target-project position/leader preparation while its attendance is repaired.
 */
function prepareTargetOwnershipScope({ employees, attendance, targetProjectId, catalog, positionRemaps = [], positionCopies = [] }) {
    const target = trimId(targetProjectId);
    const targetEmployees = [];
    const targetEmployeeIds = new Set();

    for (const employee of (employees || [])) {
        const plan = planEmployeeProjectReassignment({
            employee,
            attendance,
            targetProjectId: target,
            catalog
        });
        if (!plan.ok) {
            return { ok: false, conflicts: plan.conflicts || [], targetEmployees: [], positionRemaps: [], positionCopies: [] };
        }
        if (trimId(plan.employee?.projectId) === target) {
            targetEmployees.push(employee);
            targetEmployeeIds.add(trimId(employee?.id));
        }
    }

    const scopedRemaps = (Array.isArray(positionRemaps) ? positionRemaps : [])
        .filter(item => targetEmployeeIds.has(trimId(item?.employeeId)));
    const referencedCopyIds = new Set(scopedRemaps.map(item => trimId(item?.toPositionId)).filter(Boolean));
    const scopedCopies = (Array.isArray(positionCopies) ? positionCopies : [])
        .filter(item => referencedCopyIds.has(trimId(item?.newPositionId)));

    return { ok: true, conflicts: [], targetEmployees, positionRemaps: scopedRemaps, positionCopies: scopedCopies };
}

/**
 * MAP_TO_EXISTING: map selected employees (and their canonically-owned
 * attendance) to an existing durable project.
 */
/**
 * "Asignar todo a esta obra" también lleva a la obra destino la asistencia
 * cuyo empleado ya no existe y cuya obra falta o no está en el catálogo.
 * Solo cambia projectId (y updatedAt); la asistencia con obra válida queda
 * byte-estable. Con assignAllOrphanAttendance se recorre lo DURABLE: la memoria
 * puede haber compactado tombstones que siguen en IndexedDB. Los keys
 * explícitos son un selector y también se revalidan contra lo durable.
 */
function planOrphanAttendanceAssignment(reads, p, target, catalog) {
    const durable = buildDurableAttendanceMap(reads.attendance);
    // Lo que se ve en pantalla puede venir de la nube y ser más nuevo que lo
    // guardado (o aún no estar en IndexedDB): se usa la versión más reciente.
    const caller = collectCallerAttendanceMap(p.attendance);
    const keys = p.assignAllOrphanAttendance === true
        ? [...new Set([...Object.keys(durable), ...Object.keys(caller)])]
        : [...new Set((p.orphanAttendanceKeys || []).map(trimId).filter(Boolean))];
    if (!keys.length) return [];
    const employeeIds = new Set((reads.employees || []).map(employee => trimId(employee?.id)).filter(Boolean));
    const catalogIds = new Set((catalog || []).map(project => trimId(project?.id)).filter(Boolean));
    const writes = [];
    for (const key of keys) {
        const stored = durable[key];
        const shown = caller[key];
        const original = !stored ? shown : !shown ? stored
            : (Number(shown.updatedAt) || 0) > (Number(stored.updatedAt) || 0) ? shown : stored;
        if (!original || typeof original !== 'object' || employeeIds.has(trimId(original.employeeId))) continue;
        const owner = trimId(original.projectId);
        if (owner && catalogIds.has(owner)) continue;
        const { key: _key, ...record } = deepCopy(original);
        writes.push({ key, record: { ...record, projectId: target, updatedAt: p.repairTimestamp } });
    }
    return writes;
}

/**
 * Una obra creada desde la reconciliación nace con configuración de nómina
 * (D2: copia de la obra por defecto; sin ella, los valores por defecto). Nunca
 * pisa una configuración existente. null si el store no está en la transacción.
 */
function planNewProjectPayrollConfig(reads, target, p) {
    if (!Array.isArray(reads.projectPayrollConfigs)) return null;
    const configs = reads.projectPayrollConfigs;
    if (configs.some(config => trimId(config?.projectId) === target)) return null;
    const seedId = trimId(p.configurationSeedProjectId || peekEntityScope()?.defaultProjectId);
    const seed = seedId ? configs.find(config => trimId(config?.projectId) === seedId) : null;
    const config = seed ? { ...cloneConfig(seed), projectId: target } : createDefaultConfig(target, {});
    return { ...config, seeded: true, updatedAt: p.repairTimestamp };
}

function computeMapToExisting(reads, tx, p) {
    const target = trimId(p.targetProjectId);
    const durableProjects = reads.projects || [];
    const durableProjectsById = indexById(durableProjects);

    // H1: the target must be an explicit, DURABLE project. A forged/stale caller
    // catalog must not authorize a target absent from IndexedDB.
    if (!isExplicitProjectId(target)) {
        return { result: conflictResult(`targetProjectId "${target}" is not a valid explicit project id`) };
    }
    if (!durableProjectsById.has(target)) {
        return { result: conflictResult(`targetProjectId "${target}" does not exist in the durable project store`) };
    }

    const durableEmployeesById = indexById(reads.employees);
    const effAllEmployees = Array.isArray(reads.employees) ? reads.employees : [];
    const effPositions = Array.isArray(reads.positions) ? reads.positions : [];
    const effLeaders = Array.isArray(reads.leaders) ? reads.leaders : [];
    const effAttendanceMap = buildDurableAttendanceMap(reads.attendance);
    const leadersById = indexById(effLeaders);

    // Caller employees are selectors only. Every selected id must already be
    // durable before a reconciliation can mutate ownership.
    const freshestSelected = [];
    for (const sel of p.employees) {
        const empId = trimId(sel?.id);
        if (!empId) continue;
        const freshest = durableEmployeesById.get(empId);
        if (!freshest) {
            return { result: conflictResult(`selected employee "${empId}" is not a durable employee yet`) };
        }
        freshestSelected.push(freshest);
    }

    const callerAttendanceConflict = findCallerOnlyAttendanceConflict(
        freshestSelected,
        p.attendance,
        effAttendanceMap
    );
    if (callerAttendanceConflict) {
        return {
            result: conflictResult(callerAttendanceConflict.reason, {
                conflicts: callerAttendanceConflict.conflicts
            })
        };
    }

    const targetScope = prepareTargetOwnershipScope({
        employees: freshestSelected,
        attendance: effAttendanceMap,
        targetProjectId: target,
        catalog: durableProjects,
        positionRemaps: p.positionRemaps,
        positionCopies: p.positionCopies
    });
    if (!targetScope.ok) {
        return { result: conflictResult('Selected employee ownership cannot be planned safely', { conflicts: targetScope.conflicts }) };
    }

    // Validate the complete caller proposal first so stale/colliding copy IDs
    // still fail closed even when their employee turns out to be attendance-only.
    // A second scoped preparation below controls what may actually be written.
    const copyValidation = preparePositionCopies({
        durablePositions: effPositions,
        durableLeaders: effLeaders,
        targetProjectId: target,
        positionCopies: p.positionCopies,
        repairTimestamp: p.repairTimestamp
    });
    if (!copyValidation.ok) {
        return {
            result: conflictResult('Position copy proposal is not safe to apply', {
                conflicts: copyValidation.conflicts
            })
        };
    }

    const copyPreparation = preparePositionCopies({
        durablePositions: effPositions,
        durableLeaders: effLeaders,
        targetProjectId: target,
        positionCopies: targetScope.positionCopies,
        repairTimestamp: p.repairTimestamp
    });
    if (!copyPreparation.ok) {
        return {
            result: conflictResult('Position copy proposal is not safe to apply', {
                conflicts: copyPreparation.conflicts
            })
        };
    }

    const remapPreparation = preparePositionRemaps({
        selectedEmployees: targetScope.targetEmployees,
        durablePositions: copyPreparation.effectivePositions,
        targetProjectId: target,
        positionRemaps: targetScope.positionRemaps,
        repairTimestamp: p.repairTimestamp
    });
    if (!remapPreparation.ok) {
        return {
            result: conflictResult('Position remap is not safe to apply', {
                conflicts: remapPreparation.conflicts
            })
        };
    }

    // H9: dependency validation uses the explicit post-remap current-position
    // preview, so a user-selected target position can resolve a cross-project
    // position blocker without moving the position entity itself.
    if (!p.skipDependencyCheck) {
        const depResult = inspectDependencies({
            employees: remapPreparation.previewEmployees,
            allEmployees: effAllEmployees,
            positions: copyPreparation.effectivePositions,
            leaders: effLeaders,
            targetProjectId: target
        });
        if (!depResult.ok) {
            return {
                result: conflictResult('Dependency conflicts prevent repair without risk of inconsistency', {
                    conflicts: depResult.conflicts,
                    dependencySummary: depResult.dependencySummary
                })
            };
        }
    }

    const before = analyzeCounts(effAllEmployees, effAttendanceMap, effPositions, effLeaders, durableProjects);

    // F4: calculate position-leader detachments before the no-op decision. A
    // selected employee may already be mapped to the target while its
    // resulting position still carries an invalid leader.
    const positionLeaderDetachment = preparePositionLeaderDetachments({
        remapPreparation,
        positionsById: indexById(copyPreparation.effectivePositions),
        leadersById,
        targetProjectId: target,
        repairTimestamp: p.repairTimestamp
    });

    const skipped = [];
    const affected = [];
    const writeEmployees = [];
    const writeAttendance = [];
    const employeeProjectIds = new Map();
    const attendanceProjectIds = new Map();
    const employeePositionPatches = new Map();
    const attendanceRecordPatches = new Map();
    const employeeLeaderPatches = new Map();
    const detachedLeaders = [];

    for (const freshest of freshestSelected) {
        const empId = trimId(freshest.id);
        const employeeRemaps = remapPreparation.byEmployeeId.get(empId) || [];
        const r = planEmployeeRepair({
            freshest,
            effAttendanceMap,
            targetProjectId: target,
            planCatalog: durableProjects,
            repairTimestamp: p.repairTimestamp,
            positionRemaps: employeeRemaps,
            assignUnpositionedHistory: p.assignUnpositionedHistory === true,
            leadersById
        });
        if (!r.ok) {
            return { result: conflictResult(`planEmployeeProjectReassignment rejected employee "${empId}"`, { conflicts: r.conflicts }) };
        }
        if (r.detachedLeader) {
            detachedLeaders.push({ employeeId: empId, leaderId: r.detachedLeader });
            employeeLeaderPatches.set(empId, null);
        }
        const needsChange = r.employeeChanged || r.attendanceChanges.length > 0;
        if (!needsChange) {
            skipped.push(empId);
            continue;
        }
        if (r.employeeChanged) {
            writeEmployees.push(r.plannedEmployee);
            employeeProjectIds.set(empId, r.plannedEmployee.projectId);
            if (r.positionChanged) {
                employeePositionPatches.set(empId, {
                    positions: deepCopy(r.plannedEmployee.positions || []),
                    positionId: r.plannedEmployee.positionId,
                    positionSalaries: deepCopy(r.plannedEmployee.positionSalaries || {}),
                    positionSalaryModes: deepCopy(r.plannedEmployee.positionSalaryModes || {}),
                    ...(r.plannedEmployee.positionAssignments ? { positionAssignments: deepCopy(r.plannedEmployee.positionAssignments) } : {}),
                    customWorkingDays: deepCopy(r.plannedEmployee.customWorkingDays || {}),
                    positionsUpdatedAt: r.plannedEmployee.positionsUpdatedAt,
                    updatedAt: r.plannedEmployee.updatedAt
                });
            }
        }
        let remappedHistoryCount = 0;
        for (const { key, record, positionChanged, projectChanged } of r.attendanceChanges) {
            writeAttendance.push({ key, record });
            if (projectChanged) attendanceProjectIds.set(key, record.projectId);
            if (positionChanged) {
                remappedHistoryCount += 1;
                attendanceRecordPatches.set(key, {
                    projectId: record.projectId,
                    selectedPosition: record.selectedPosition,
                    positionHours: deepCopy(record.positionHours),
                    updatedAt: record.updatedAt
                });
            }
        }
        affected.push({
            employeeId: empId,
            attendanceCount: r.attendanceChanges.length,
            remappedHistoryCount
        });
    }

    const orphanAttendanceWrites = planOrphanAttendanceAssignment(reads, p, target, durableProjects);
    for (const write of orphanAttendanceWrites) {
        writeAttendance.push(write);
        attendanceProjectIds.set(write.key, target);
    }

    if (affected.length === 0
        && orphanAttendanceWrites.length === 0
        && positionLeaderDetachment.writes.length === 0
        && copyPreparation.writes.length === 0) {
        return {
            result: {
                status: REPAIR_STATUS.NO_OP,
                reason: skipped.length > 0
                    ? `All ${skipped.length} selected employee(s) and their attendance are already mapped to "${target}"`
                    : 'No employees to process',
                skipped,
                affected: [],
                before,
                after: before
            }
        };
    }

    const metaEvent = {
        action: REPAIR_ACTION.MAP_TO_EXISTING,
        targetProjectId: target,
        employeeIds: affected.map(a => a.employeeId),
        orphanAttendanceCount: orphanAttendanceWrites.length,
        detachedLeaders: detachedLeaders.map(d => d.leaderId),
        positionRemaps: (p.positionRemaps || []).map(item => ({
            employeeId: trimId(item?.employeeId),
            fromPositionId: trimId(item?.fromPositionId),
            toPositionId: trimId(item?.toPositionId),
            migrateHistory: item?.migrateHistory === true
        })),
        positionCopies: copyPreparation.copies.map(item => ({
            fromPositionId: item.fromPositionId,
            newPositionId: item.newPositionId,
            created: item.created
        }))
    };
    const updatedMeta = buildUpdatedMeta(reads.settings, metaEvent);

    const positionLeaderPatches = new Map();
    for (const pos of positionLeaderDetachment.writes) {
        positionLeaderPatches.set(trimId(pos.id), { leaderId: null, crossProjectLeaderId: undefined });
    }

    for (const copy of copyPreparation.writes) txPut(tx, 'positions', copy);
    for (const pos of positionLeaderDetachment.writes) txPut(tx, 'positions', pos);
    for (const emp of writeEmployees) txPut(tx, 'employees', emp);
    for (const { key, record } of writeAttendance) txPut(tx, 'attendance', { ...record, key });
    txPut(tx, 'settings', updatedMeta);

    const after = computeAfterCounts({
        effEmployees: effAllEmployees,
        effAttendanceMap,
        effPositions: copyPreparation.effectivePositions,
        effLeaders,
        catalog: durableProjects,
        employeeProjectIds,
        attendanceProjectIds
    });

    return {
        result: {
            status: REPAIR_STATUS.OK,
            action: REPAIR_ACTION.MAP_TO_EXISTING,
            targetProjectId: target,
            affected,
            skipped,
            detachedLeaders,
            detachedPositionLeaders: [
                ...copyPreparation.detachedLeaders,
                ...positionLeaderDetachment.detached
            ],
            before,
            after,
            durableCommitted: true,
            createdPositions: copyPreparation.writes.map(deepCopy)
        },
        memoryUpdate: {
            employeeProjectIds,
            attendanceProjectIds,
            employeePositionPatches,
            attendanceRecordPatches,
            employeeLeaderPatches,
            positionLeaderPatches,
            positionCopies: copyPreparation.writes.map(deepCopy),
            repairTimestamp: p.repairTimestamp
        },
        repairAttendanceRecords: writeAttendance
    };
}

/**
 * CREATE_PROJECT_AND_MAP: create a recovery project with a caller-supplied
 * stable id/name (or safely retry when the durable id already exists with a
 * compatible identity), then map selected employees to it in the SAME tx.
 */
function computeCreateProjectAndMap(reads, tx, p) {
    const resolvedName = String(p.projectName || '').trim();
    const target = trimId(p.projectId);

    if (!resolvedName) {
        return { result: conflictResult('projectName is required for CREATE_PROJECT_AND_MAP') };
    }
    if (!isExplicitProjectId(target)) {
        return { result: conflictResult('A stable explicit projectId is required for CREATE_PROJECT_AND_MAP') };
    }

    const durableProjects = reads.projects || [];
    const durableProjectsById = indexById(durableProjects);
    const existingProject = durableProjectsById.get(target) || null;
    // Defensa en la escritura (la UI ya lo valida): la obra nueva no puede
    // repetir el nombre de otra obra del catálogo durable.
    const nameConflict = findProjectNameConflict(resolvedName, durableProjects, { excludeId: target });
    if (nameConflict) {
        return { result: conflictResult(duplicateProjectNameMessage(nameConflict)) };
    }

    let projectAlreadyExists = false;
    let createdProject = false;
    let projectPayload = null;

    if (existingProject) {
        // H3: existence is decided from DURABLE IDB. Only a safe retry when the
        // durable identity is compatible with the requested project.
        if (!isExplicitProjectId(trimId(existingProject.id))) {
            return { result: conflictResult(`durable project "${target}" has an invalid (sentinel) id`) };
        }
        const existingName = trimId(existingProject.name);
        if (existingName && existingName.toLowerCase() !== resolvedName.toLowerCase()) {
            return {
                result: conflictResult(
                    `requested name "${resolvedName}" conflicts with existing durable project "${existingName}" (id "${target}")`
                )
            };
        }
        projectAlreadyExists = true;
        projectPayload = deepCopy(existingProject);
    } else {
        createdProject = true;
        const project = new Project({
            id: target,
            name: resolvedName,
            status: p.projectStatus || PROJECT_STATUS.ACTIVE,
            createdAt: Date.now()
        });
        projectPayload = project?.toJSON ? project.toJSON() : { ...project };
    }

    // Effective catalog for planning includes the project being created.
    const planCatalog = projectAlreadyExists ? durableProjects : [...durableProjects, projectPayload];

    const durableEmployeesById = indexById(reads.employees);
    const effAllEmployees = Array.isArray(reads.employees) ? reads.employees : [];
    const effPositions = Array.isArray(reads.positions) ? reads.positions : [];
    const effLeaders = Array.isArray(reads.leaders) ? reads.leaders : [];
    const effAttendanceMap = buildDurableAttendanceMap(reads.attendance);
    const leadersById = indexById(effLeaders);

    const freshestSelected = [];
    for (const sel of p.employees) {
        const empId = trimId(sel?.id);
        if (!empId) continue;
        const freshest = durableEmployeesById.get(empId);
        if (!freshest) {
            return { result: conflictResult(`selected employee "${empId}" is not a durable employee yet`) };
        }
        freshestSelected.push(freshest);
    }

    const callerAttendanceConflict = findCallerOnlyAttendanceConflict(
        freshestSelected,
        p.attendance,
        effAttendanceMap
    );
    if (callerAttendanceConflict) {
        return {
            result: conflictResult(callerAttendanceConflict.reason, {
                conflicts: callerAttendanceConflict.conflicts
            })
        };
    }

    const targetScope = prepareTargetOwnershipScope({
        employees: freshestSelected,
        attendance: effAttendanceMap,
        targetProjectId: target,
        catalog: planCatalog,
        positionRemaps: p.positionRemaps,
        positionCopies: p.positionCopies
    });
    if (!targetScope.ok) {
        return { result: conflictResult('Selected employee ownership cannot be planned safely', { conflicts: targetScope.conflicts }) };
    }

    // Validate the complete caller proposal first so stale/colliding copy IDs
    // still fail closed even when their employee turns out to be attendance-only.
    // A second scoped preparation below controls what may actually be written.
    const copyValidation = preparePositionCopies({
        durablePositions: effPositions,
        durableLeaders: effLeaders,
        targetProjectId: target,
        positionCopies: p.positionCopies,
        repairTimestamp: p.repairTimestamp
    });
    if (!copyValidation.ok) {
        return {
            result: conflictResult('Position copy proposal is not safe to apply', {
                conflicts: copyValidation.conflicts
            })
        };
    }

    const copyPreparation = preparePositionCopies({
        durablePositions: effPositions,
        durableLeaders: effLeaders,
        targetProjectId: target,
        positionCopies: targetScope.positionCopies,
        repairTimestamp: p.repairTimestamp
    });
    if (!copyPreparation.ok) {
        return {
            result: conflictResult('Position copy proposal is not safe to apply', {
                conflicts: copyPreparation.conflicts
            })
        };
    }

    const remapPreparation = preparePositionRemaps({
        selectedEmployees: targetScope.targetEmployees,
        durablePositions: copyPreparation.effectivePositions,
        targetProjectId: target,
        positionRemaps: targetScope.positionRemaps,
        repairTimestamp: p.repairTimestamp
    });
    if (!remapPreparation.ok) {
        return {
            result: conflictResult('Position remap is not safe to apply', {
                conflicts: remapPreparation.conflicts
            })
        };
    }

    if (!p.skipDependencyCheck) {
        const depResult = inspectDependencies({
            employees: remapPreparation.previewEmployees,
            allEmployees: effAllEmployees,
            positions: copyPreparation.effectivePositions,
            leaders: effLeaders,
            targetProjectId: target
        });
        if (!depResult.ok) {
            return {
                result: conflictResult('Dependency conflicts prevent repair without risk of inconsistency', {
                    conflicts: depResult.conflicts,
                    dependencySummary: depResult.dependencySummary
                })
            };
        }
    }

    const before = analyzeCounts(effAllEmployees, effAttendanceMap, effPositions, effLeaders, durableProjects);

    // F4: calculate position-leader detachments before deciding whether an
    // existing-project repair is a no-op (see MAP_TO_EXISTING above).
    const positionLeaderDetachment = preparePositionLeaderDetachments({
        remapPreparation,
        positionsById: indexById(copyPreparation.effectivePositions),
        leadersById,
        targetProjectId: target,
        repairTimestamp: p.repairTimestamp
    });

    const skipped = [];
    const affected = [];
    const writeEmployees = [];
    const writeAttendance = [];
    const employeeProjectIds = new Map();
    const attendanceProjectIds = new Map();
    const employeePositionPatches = new Map();
    const attendanceRecordPatches = new Map();
    const employeeLeaderPatches = new Map();
    const detachedLeaders = [];

    for (const freshest of freshestSelected) {
        const empId = trimId(freshest.id);
        const employeeRemaps = remapPreparation.byEmployeeId.get(empId) || [];
        const r = planEmployeeRepair({
            freshest,
            effAttendanceMap,
            targetProjectId: target,
            planCatalog,
            repairTimestamp: p.repairTimestamp,
            positionRemaps: employeeRemaps,
            assignUnpositionedHistory: p.assignUnpositionedHistory === true,
            leadersById
        });
        if (!r.ok) {
            return { result: conflictResult(`planEmployeeProjectReassignment rejected employee "${empId}"`, { conflicts: r.conflicts }) };
        }
        if (r.detachedLeader) {
            detachedLeaders.push({ employeeId: empId, leaderId: r.detachedLeader });
            employeeLeaderPatches.set(empId, null);
        }
        const needsChange = r.employeeChanged || r.attendanceChanges.length > 0;
        if (!needsChange) {
            skipped.push(empId);
            continue;
        }
        if (r.employeeChanged) {
            writeEmployees.push(r.plannedEmployee);
            employeeProjectIds.set(empId, r.plannedEmployee.projectId);
            if (r.positionChanged) {
                employeePositionPatches.set(empId, {
                    positions: deepCopy(r.plannedEmployee.positions || []),
                    positionId: r.plannedEmployee.positionId,
                    positionSalaries: deepCopy(r.plannedEmployee.positionSalaries || {}),
                    positionSalaryModes: deepCopy(r.plannedEmployee.positionSalaryModes || {}),
                    ...(r.plannedEmployee.positionAssignments ? { positionAssignments: deepCopy(r.plannedEmployee.positionAssignments) } : {}),
                    customWorkingDays: deepCopy(r.plannedEmployee.customWorkingDays || {}),
                    positionsUpdatedAt: r.plannedEmployee.positionsUpdatedAt,
                    updatedAt: r.plannedEmployee.updatedAt
                });
            }
        }
        let remappedHistoryCount = 0;
        for (const { key, record, positionChanged, projectChanged } of r.attendanceChanges) {
            writeAttendance.push({ key, record });
            if (projectChanged) attendanceProjectIds.set(key, record.projectId);
            if (positionChanged) {
                remappedHistoryCount += 1;
                attendanceRecordPatches.set(key, {
                    projectId: record.projectId,
                    selectedPosition: record.selectedPosition,
                    positionHours: deepCopy(record.positionHours),
                    updatedAt: record.updatedAt
                });
            }
        }
        affected.push({ employeeId: empId, attendanceCount: r.attendanceChanges.length, remappedHistoryCount });
    }

    const orphanAttendanceWrites = planOrphanAttendanceAssignment(reads, p, target, durableProjects);
    for (const write of orphanAttendanceWrites) {
        writeAttendance.push(write);
        attendanceProjectIds.set(write.key, target);
    }

    if (projectAlreadyExists
        && affected.length === 0
        && orphanAttendanceWrites.length === 0
        && positionLeaderDetachment.writes.length === 0
        && copyPreparation.writes.length === 0) {
        return {
            result: {
                status: REPAIR_STATUS.NO_OP,
                action: REPAIR_ACTION.CREATE_PROJECT_AND_MAP,
                targetProjectId: target,
                projectAlreadyExisted: true,
                createdProject: null,
                reason: 'Project already exists and all selected employees are already mapped to it',
                skipped,
                affected: [],
                durableCommitted: false
            }
        };
    }

    const metaEvent = {
        action: REPAIR_ACTION.CREATE_PROJECT_AND_MAP,
        targetProjectId: target,
        projectName: resolvedName,
        projectAlreadyExisted: projectAlreadyExists,
        employeeIds: affected.map(a => a.employeeId),
        orphanAttendanceCount: orphanAttendanceWrites.length,
        detachedLeaders: detachedLeaders.map(d => d.leaderId),
        positionRemaps: (p.positionRemaps || []).map(item => ({
            employeeId: trimId(item?.employeeId),
            fromPositionId: trimId(item?.fromPositionId),
            toPositionId: trimId(item?.toPositionId),
            migrateHistory: item?.migrateHistory === true
        })),
        positionCopies: copyPreparation.copies.map(item => ({
            fromPositionId: item.fromPositionId,
            newPositionId: item.newPositionId,
            created: item.created
        }))
    };
    const updatedMeta = buildUpdatedMeta(reads.settings, metaEvent);

    const positionLeaderPatches = new Map();
    for (const pos of positionLeaderDetachment.writes) {
        positionLeaderPatches.set(trimId(pos.id), { leaderId: null, crossProjectLeaderId: undefined });
    }

    if (createdProject) {
        txPut(tx, 'projects', projectPayload);
        const payrollConfig = planNewProjectPayrollConfig(reads, target, p);
        if (payrollConfig) txPut(tx, 'projectPayrollConfigs', payrollConfig);
    }
    for (const copy of copyPreparation.writes) txPut(tx, 'positions', copy);
    for (const pos of positionLeaderDetachment.writes) txPut(tx, 'positions', pos);
    for (const emp of writeEmployees) txPut(tx, 'employees', emp);
    for (const { key, record } of writeAttendance) txPut(tx, 'attendance', { ...record, key });
    txPut(tx, 'settings', updatedMeta);

    const afterCatalog = projectAlreadyExists ? durableProjects : [...durableProjects, projectPayload];
    const after = computeAfterCounts({
        effEmployees: effAllEmployees,
        effAttendanceMap,
        effPositions: copyPreparation.effectivePositions,
        effLeaders,
        catalog: afterCatalog,
        employeeProjectIds,
        attendanceProjectIds
    });

    return {
        result: {
            status: REPAIR_STATUS.OK,
            action: REPAIR_ACTION.CREATE_PROJECT_AND_MAP,
            targetProjectId: target,
            createdProject: createdProject ? projectPayload : null,
            projectAlreadyExisted: projectAlreadyExists,
            createdPositions: copyPreparation.writes.map(deepCopy),
            affected,
            skipped,
            detachedLeaders,
            detachedPositionLeaders: [
                ...copyPreparation.detachedLeaders,
                ...positionLeaderDetachment.detached
            ],
            before,
            after,
            durableCommitted: true
        },
        memoryUpdate: {
            employeeProjectIds,
            attendanceProjectIds,
            employeePositionPatches,
            attendanceRecordPatches,
            employeeLeaderPatches,
            positionLeaderPatches,
            positionCopies: copyPreparation.writes.map(deepCopy),
            repairTimestamp: p.repairTimestamp
        },
        repairAttendanceRecords: writeAttendance
    };
}

/**
 * QUARANTINE: persist a legacy-unresolved: sentinel for each selected employee
 * (and any canonically-owned attendance still pointing elsewhere) without
 * auto-mapping to any real project. Preserves original orphan projectId as
 * provenance. Already-quarantined employees are only a NO_OP when all their
 * canonically-owned attendance already carries the same quarantine id.
 */
function computeQuarantine(reads, tx, p) {
    const durableProjects = reads.projects || [];
    const durableProjectsById = indexById(durableProjects);
    const durableEmployeesById = indexById(reads.employees);

    const effAllEmployees = Array.isArray(reads.employees) ? reads.employees : [];
    const effPositions = Array.isArray(reads.positions) ? reads.positions : [];
    const effLeaders = Array.isArray(reads.leaders) ? reads.leaders : [];
    const effAttendanceMap = buildDurableAttendanceMap(reads.attendance);

    const before = analyzeCounts(effAllEmployees, effAttendanceMap, effPositions, effLeaders, durableProjects);

    const skipped = [];
    const provenance = [];
    const writeEmployees = [];
    const writeAttendance = [];
    const employeeProjectIds = new Map();
    const attendanceProjectIds = new Map();

    const freshestSelected = [];
    for (const sel of p.employees) {
        const empId = trimId(sel?.id);
        if (!empId) continue;
        const freshest = durableEmployeesById.get(empId);
        if (!freshest) {
            return { result: conflictResult(`selected employee "${empId}" is not a durable employee yet`) };
        }
        freshestSelected.push(freshest);
    }

    const callerAttendanceConflict = findCallerOnlyAttendanceConflict(
        freshestSelected,
        p.attendance,
        effAttendanceMap
    );
    if (callerAttendanceConflict) {
        return {
            result: conflictResult(callerAttendanceConflict.reason, {
                conflicts: callerAttendanceConflict.conflicts
            })
        };
    }

    for (const freshest of freshestSelected) {
        const empId = trimId(freshest.id);
        const currentPid = trimId(freshest.projectId);
        const alreadyQuarantined = isQuarantineProjectId(currentPid);
        const quarantineId = alreadyQuarantined ? currentPid : makeQuarantineProjectId(empId);

        // Canonically-owned attendance (fail-closed).
        const match = matchEmployeeAttendance(freshest, effAttendanceMap);
        if (!match.ok) {
            return { result: conflictResult(`canonical attendance for "${empId}" is ambiguous`, { conflicts: match.conflicts }) };
        }
        const attendanceChanges = [];
        for (const { key, record } of match.matched) {
            const recPid = trimId(record?.projectId);
            // R07 Direction (addendum, defense in depth): a record already owned
            // by a valid durable catalog project is legitimate history and must
            // be preserved byte-stable. Only empty/invalid/quarantine-mismatched
            // ids are rewritten to this employee's quarantine id.
            const ownedByValidCatalog = isExplicitProjectId(recPid) && durableProjectsById.has(recPid);
            if (recPid !== quarantineId && !ownedByValidCatalog) {
                const copy = deepCopy(record);
                copy.projectId = quarantineId;
                copy.updatedAt = p.repairTimestamp;
                attendanceChanges.push({ key, record: copy });
            }
        }

        const employeeChanged = !alreadyQuarantined;
        const needsChange = employeeChanged || attendanceChanges.length > 0;
        if (!needsChange) {
            skipped.push(empId);
            continue;
        }

        const originalProjectId = currentPid || null;
        if (employeeChanged) {
            const copy = deepCopy(freshest);
            copy.projectId = quarantineId;
            copy.updatedAt = p.repairTimestamp;
            writeEmployees.push(copy);
            employeeProjectIds.set(empId, quarantineId);
        }
        for (const { key, record } of attendanceChanges) {
            writeAttendance.push({ key, record });
            attendanceProjectIds.set(key, quarantineId);
        }
        provenance.push({ employeeId: empId, originalProjectId, quarantineId });
    }

    if (writeEmployees.length === 0 && writeAttendance.length === 0) {
        return {
            result: {
                status: REPAIR_STATUS.NO_OP,
                reason: skipped.length > 0
                    ? `All ${skipped.length} selected employee(s) are already quarantined`
                    : 'No employees to process',
                skipped,
                affected: [],
                before,
                after: before
            }
        };
    }

    const metaEvent = {
        action: REPAIR_ACTION.QUARANTINE,
        provenance,
        employeeIds: provenance.map(p => p.employeeId)
    };
    const updatedMeta = buildUpdatedMeta(reads.settings, metaEvent);

    for (const emp of writeEmployees) txPut(tx, 'employees', emp);
    for (const { key, record } of writeAttendance) txPut(tx, 'attendance', { ...record, key });
    txPut(tx, 'settings', updatedMeta);

    const after = computeAfterCounts({
        effEmployees: effAllEmployees,
        effAttendanceMap,
        effPositions,
        effLeaders,
        catalog: durableProjects,
        employeeProjectIds,
        attendanceProjectIds
    });

    return {
        result: {
            status: REPAIR_STATUS.OK,
            action: REPAIR_ACTION.QUARANTINE,
            affected: provenance,
            skipped,
            before,
            after,
            durableCommitted: true
        },
        memoryUpdate: { employeeProjectIds, attendanceProjectIds, repairTimestamp: p.repairTimestamp },
        repairAttendanceRecords: writeAttendance
    };
}

/** Assign explicitly selected position/leader definitions in one durable transaction.
 * Resolve employees first: a definition cannot be assigned while its current
 * users have unknown ownership or belong to another project. */
function computeCatalogEntityMap(reads, tx, p) {
    const target = trimId(p.targetProjectId);
    const projects = indexById(reads.projects);
    if (!projects.has(target) || projects.get(target)?.status !== 'active') {
        return { result: conflictResult('Select an active destination project') };
    }
    const positionIds = [...new Set((p.positionIds || []).map(trimId).filter(Boolean))];
    const leaderIds = [...new Set((p.leaderIds || []).map(trimId).filter(Boolean))];
    if (!positionIds.length && !leaderIds.length) return { result: conflictResult('Select positions or leaders') };
    const positions = indexById(reads.positions);
    const leaders = indexById(reads.leaders);
    const selectedPositions = new Set(positionIds);
    const selectedLeaders = new Set(leaderIds);
    const valid = id => projects.has(trimId(id));
    const selectedEmployees = new Set((p.employees || []).map(employee => trimId(employee?.id)));
    const employeeProject = employee => selectedEmployees.has(trimId(employee?.id))
        && !valid(employee?.projectId) ? target : trimId(employee?.projectId);
    const effectiveProject = (record, selected) => selected.has(trimId(record?.id)) ? target : trimId(record?.projectId);
    const conflicts = [];
    const writePositions = [];
    const writeLeaders = [];
    for (const id of positionIds) {
        const position = positions.get(id);
        if (!position || valid(position.projectId)) {
            conflicts.push({ kind: 'CATALOG_POSITION_STALE', entityId: id }); continue;
        }
        for (const employee of reads.employees || []) {
            if (![...(employee.positions || []), employee.positionId].map(trimId).includes(id)) continue;
            if (employeeProject(employee) !== target) {
                conflicts.push({ kind: 'CATALOG_POSITION_EMPLOYEE_PROJECT', entityId: id, employeeId: employee.id });
            }
        }
        for (const record of reads.attendance || []) {
            const referenced = trimId(record.selectedPosition) === id
                || (record.positionHours || []).some(entry => trimId(entry?.positionId) === id);
            if (referenced && valid(record.projectId) && trimId(record.projectId) !== target) {
                conflicts.push({ kind: 'CATALOG_POSITION_ATTENDANCE_PROJECT', entityId: id });
                break;
            }
        }
        const leader = leaders.get(trimId(position.leaderId));
        if (leader && effectiveProject(leader, selectedLeaders) !== target) {
            conflicts.push({ kind: 'CATALOG_POSITION_LEADER_PROJECT', entityId: id, leaderId: leader.id });
        }
        writePositions.push({ ...position, projectId: target, updatedAt: p.repairTimestamp });
    }
    for (const id of leaderIds) {
        const leader = leaders.get(id);
        if (!leader || valid(leader.projectId)) {
            conflicts.push({ kind: 'CATALOG_LEADER_STALE', entityId: id }); continue;
        }
        for (const position of reads.positions || []) {
            if (trimId(position.leaderId) !== id) continue;
            if (effectiveProject(position, selectedPositions) !== target) {
                conflicts.push({ kind: 'CATALOG_LEADER_POSITION_PROJECT', entityId: id, positionId: position.id });
            }
        }
        for (const employee of reads.employees || []) {
            if (trimId(employee.leaderId) === id && employeeProject(employee) !== target) {
                conflicts.push({ kind: 'CATALOG_LEADER_EMPLOYEE_PROJECT', entityId: id, employeeId: employee.id });
            }
        }
        writeLeaders.push({ ...leader, projectId: target, updatedAt: p.repairTimestamp });
    }
    if (conflicts.length) return { result: conflictResult('Revisa las relaciones entre empleados, puestos y líderes antes de continuar.', { conflicts }) };
    const updatedMeta = buildUpdatedMeta(reads.settings, {
        action: REPAIR_ACTION.MAP_CATALOG_ENTITIES, targetProjectId: target,
        positionIds, leaderIds
    });
    for (const position of writePositions) txPut(tx, 'positions', position);
    for (const leader of writeLeaders) txPut(tx, 'leaders', leader);
    txPut(tx, 'settings', updatedMeta);
    return {
        result: { status: REPAIR_STATUS.OK, action: REPAIR_ACTION.MAP_CATALOG_ENTITIES,
            targetProjectId: target, positionIds, leaderIds, durableCommitted: true },
        memoryUpdate: { positionProjectIds: new Map(positionIds.map(id => [id, target])),
            leaderProjectIds: new Map(leaderIds.map(id => [id, target])), repairTimestamp: p.repairTimestamp },
        repairAttendanceRecords: []
    };
}

/** Leader choices are scoped to the selected personnel and source positions.
 * Original definitions in other projects remain untouched. */
function prepareWizardLeaders(reads, p, target, projects, tx) {
    const leaders = indexById(reads.leaders);
    const projectIds = new Set(projects.map(project => trimId(project.id)));
    const selected = new Set((p.employees || []).map(employee => trimId(employee.id)));
    const ownedPositions = new Set(p.positionIds || []);
    const copiedPositions = new Set((p.positionCopies || []).map(copy => trimId(copy.fromPositionId)));
    const employeePatches = new Map();
    const positionPatches = new Map();
    const copies = [];
    const remaps = new Map();
    for (const copy of p.leaderCopies || []) {
        const source = leaders.get(trimId(copy.fromLeaderId));
        const id = trimId(copy.newLeaderId);
        const name = String(copy.name || '').trim();
        if (!source || !id || !name || leaders.has(id)) {
            return { ok: false, conflicts: [{ kind: 'LEADER_COPY_INVALID', entityId: id }] };
        }
        const leader = { ...deepCopy(source), id, name, projectId: target, active: true,
            createdDate: new Date(p.repairTimestamp).toISOString(), updatedAt: p.repairTimestamp,
            lastStatusChange: null, statusHistory: [] };
        leaders.set(id, leader);
        copies.push(leader);
    }
    for (const remap of p.leaderRemaps || []) {
        const from = trimId(remap.fromLeaderId);
        const to = trimId(remap.toLeaderId);
        const destination = leaders.get(to);
        if (!leaders.has(from) || !destination || destination.active === false
            || trimId(destination.projectId) !== target || from === to || remaps.has(from)) {
            return { ok: false, conflicts: [{ kind: 'LEADER_REMAP_INVALID', entityId: from }] };
        }
        remaps.set(from, to);
    }
    if (copies.some(copy => ![...remaps.values()].includes(copy.id))) {
        return { ok: false, conflicts: [{ kind: 'LEADER_COPY_UNUSED' }] };
    }
    const employees = reads.employees.map(employee => {
        const to = remaps.get(trimId(employee.leaderId));
        if (!to || !selected.has(trimId(employee.id))
            || (projectIds.has(trimId(employee.projectId)) && trimId(employee.projectId) !== target)) return employee;
        const patched = { ...employee, leaderId: to, updatedAt: p.repairTimestamp };
        employeePatches.set(trimId(employee.id), to);
        txPut(tx, 'employees', patched);
        return patched;
    });
    const positions = reads.positions.map(position => {
        const id = trimId(position.id);
        const to = remaps.get(trimId(position.leaderId));
        if (!to || (!ownedPositions.has(id) && !copiedPositions.has(id))) return position;
        const patched = { ...position, leaderId: to, updatedAt: p.repairTimestamp };
        if (ownedPositions.has(id)) positionPatches.set(id, { leaderId: to });
        return patched;
    });
    const usedLeaders = new Set([...employeePatches.values(),
        ...positions.filter(position => ownedPositions.has(trimId(position.id)) || copiedPositions.has(trimId(position.id)))
            .map(position => trimId(position.leaderId))]);
    if (copies.some(copy => !usedLeaders.has(copy.id))) {
        return { ok: false, conflicts: [{ kind: 'LEADER_COPY_UNUSED' }] };
    }
    for (const leader of copies) txPut(tx, 'leaders', leader);
    return { ok: true, reads: { ...reads, employees, positions, leaders: [...leaders.values()] },
        employeePatches, positionPatches, copies };
}

/** Plan the catalog and personnel changes against one durable snapshot, then
 * issue their writes together. A failed second plan leaves the transaction
 * untouched. Dependency checks see ownership selected in the same operation. */
function computeCombinedAssignment(reads, tx, p, createProject) {
    const target = trimId(createProject ? p.projectId : p.targetProjectId);
    const projects = createProject && !indexById(reads.projects).has(target)
        ? [...reads.projects, { id: target, name: p.projectName, status: p.projectStatus || 'active' }]
        : reads.projects;
    const queued = new Map();
    const stagingTx = {
        objectStore(name) {
            return { put(record) {
                if (!queued.has(name)) queued.set(name, new Map());
                queued.get(name).set(trimId(record?.key || record?.id), record);
            } };
        }
    };
    const leaderPlan = prepareWizardLeaders(reads, p, target, projects, stagingTx);
    if (!leaderPlan.ok) return { result: conflictResult('Revisa las decisiones de líderes.', { conflicts: leaderPlan.conflicts }) };
    const plannedReads = leaderPlan.reads;
    const hasCatalog = (p.positionIds || []).length || (p.leaderIds || []).length;
    const catalog = hasCatalog ? computeCatalogEntityMap({ ...plannedReads, projects }, stagingTx,
        { ...p, targetProjectId: target }) : { result: { status: REPAIR_STATUS.OK }, memoryUpdate: {} };
    if (catalog.result.status !== REPAIR_STATUS.OK) return catalog;
    const selectedPositions = new Set(p.positionIds || []);
    const selectedLeaders = new Set(p.leaderIds || []);
    const virtualReads = {
        ...plannedReads,
        positions: plannedReads.positions.map(position => selectedPositions.has(trimId(position?.id))
            ? { ...position, projectId: target } : position),
        leaders: plannedReads.leaders.map(leader => selectedLeaders.has(trimId(leader?.id))
            ? { ...leader, projectId: target } : leader),
        settings: queued.get('settings')?.get(RECONCILIATION_META_KEY) || reads.settings
    };
    const effectivePositions = indexById(virtualReads.positions);
    const effectiveLeaders = indexById(virtualReads.leaders);
    const personnelParams = {
        ...p,
        positionCopies: (p.positionCopies || []).map(copy => {
            const source = effectivePositions.get(trimId(copy.fromPositionId));
            const leader = effectiveLeaders.get(trimId(source?.leaderId));
            return { ...copy, leaderId: leader && trimId(leader.projectId) === target
                ? trimId(leader.id) : copy.leaderId };
        })
    };
    const personnel = createProject
        ? computeCreateProjectAndMap(virtualReads, stagingTx, personnelParams)
        : computeMapToExisting(virtualReads, stagingTx, personnelParams);
    if (![REPAIR_STATUS.OK, REPAIR_STATUS.NO_OP].includes(personnel.result.status)) return personnel;
    for (const [store, records] of queued) {
        for (const record of records.values()) txPut(tx, store, record);
    }
    const merged = store => {
        const records = new Map((reads[store] || []).map(record => [
            trimId(record?.key || record?.id), record
        ]));
        for (const [id, record] of queued.get(store) || []) records.set(id, record);
        return [...records.values()];
    };
    const before = analyzeCounts(reads.employees, buildDurableAttendanceMap(reads.attendance),
        reads.positions, reads.leaders, reads.projects);
    const after = analyzeCounts(merged('employees'), buildDurableAttendanceMap(merged('attendance')),
        merged('positions'), merged('leaders'), merged('projects'));
    return {
        ...personnel,
        result: {
            ...personnel.result, status: REPAIR_STATUS.OK, before, after,
            positionIds: p.positionIds, leaderIds: p.leaderIds,
            durableCommitted: true
        },
        memoryUpdate: {
            ...personnel.memoryUpdate,
            ...catalog.memoryUpdate,
            leaderCopies: leaderPlan.copies,
            employeeLeaderPatches: new Map([...leaderPlan.employeePatches, ...(personnel.memoryUpdate?.employeeLeaderPatches || [])]),
            positionLeaderPatches: new Map([...leaderPlan.positionPatches, ...(personnel.memoryUpdate?.positionLeaderPatches || [])]),
            repairTimestamp: p.repairTimestamp
        }
    };
}

/** Link whole cash ledgers, preserving their internal ids and financial history.
 * All validation precedes writes; links and cloud outbox commit with personnel. */
function computeCashAssignment(action, reads, tx, p) {
    const target = trimId(action === REPAIR_ACTION.CREATE_PROJECT_AND_MAP ? p.projectId : p.targetProjectId);
    const projects = indexById(reads.projects);
    const cash = indexById(reads.pettyCashProjects);
    const ids = [...new Set(p.pettyCashIds.map(trimId).filter(Boolean))];
    const patches = [];
    for (const id of ids) {
        const record = cash.get(id);
        const previous = trimId(record?.officialProjectId);
        if (!record || (previous !== target && projects.has(previous))) {
            return { result: conflictResult('Una caja ya pertenece a otra obra o dejó de estar disponible.', {
                conflicts: [{ kind: 'PETTY_CASH_PROJECT_CONFLICT', entityId: id }]
            }) };
        }
        if (previous !== target) patches.push({ ...record, officialProjectId: target, updatedAt: p.repairTimestamp });
    }
    const queued = [];
    const staging = { objectStore: name => ({ put: record => queued.push([name, record]) }) };
    const personnel = computeRepair(action, reads, staging, { ...p, pettyCashIds: [] });
    if (![REPAIR_STATUS.OK, REPAIR_STATUS.NO_OP].includes(personnel.result.status)) return personnel;
    for (const [store, record] of queued) txPut(tx, store, record);
    for (const record of patches) {
        txPut(tx, 'pettyCashProjects', record);
        txPut(tx, 'pettyCashOutbox', {
            op: 'save', col: 'projects', id: record.id, data: record,
            source: 'project-reconciliation', ts: p.repairTimestamp, status: 'pending'
        });
    }
    return {
        ...personnel,
        result: { ...personnel.result, status: patches.length ? REPAIR_STATUS.OK : personnel.result.status,
            pettyCashIds: ids, durableCommitted: true },
        memoryUpdate: { ...personnel.memoryUpdate,
            pettyCashProjectIds: new Map(patches.map(record => [record.id, target])),
            repairTimestamp: p.repairTimestamp }
    };
}

function computeFinancialPlanMap(reads, tx, p) {
    const choice = p.financialPlan;
    const employee = (reads.employees || []).find(item => trimId(item.id) === trimId(choice?.employeeId));
    if (!choice || !(p.employees || []).some(item => trimId(item.id) === trimId(choice.employeeId))) {
        return { result: conflictResult('Selecciona explícitamente el empleado y el plan.') };
    }
    const review = reviewFinancialPlanRepair(employee, choice.kind, choice.planId, reads.projects, reads.payrollClosures);
    if (!review.ok) return { result: conflictResult(review.reason) };
    if (review.noOp) return { result: { status: REPAIR_STATUS.NO_OP } };
    if (trimId(choice.expectedProjectId) !== trimId(review.plan.projectId)
        || trimId(choice.targetProjectId) !== trimId(review.target.id)
        || Number(choice.expectedUpdatedAt) !== Number(review.plan.updatedAt)) {
        return { result: conflictResult('El plan o la obra del empleado cambió. Vuelve a revisar la propuesta.') };
    }
    const patched = deepCopy(employee);
    const target = trimId(review.target.id);
    patched[choice.kind] = patched[choice.kind].map(plan => trimId(plan.id) === trimId(choice.planId)
        ? { ...plan, projectId: target, updatedAt: p.repairTimestamp } : plan);
    patched.updatedAt = p.repairTimestamp;
    txPut(tx, 'employees', patched);
    return {
        result: { status: REPAIR_STATUS.OK, durableCommitted: true, targetProjectId: target },
        memoryUpdate: { financialPlanPatch: { ...choice, targetProjectId: target }, repairTimestamp: p.repairTimestamp },
        repairAttendanceRecords: []
    };
}

function computeWholeFinancialRecovery(action, reads, tx, p) {
    const staged = new Map();
    const staging = { objectStore: name => ({ put(record) {
        if (!staged.has(name)) staged.set(name, new Map());
        staged.get(name).set(trimId(record.key || record.id || record.projectId) || Symbol(), record);
    } }) };
    const base = computeRepair(action, reads, staging, { ...p, recoverFinancial: false });
    if (![REPAIR_STATUS.OK, REPAIR_STATUS.NO_OP].includes(base.result.status)) return base;
    const merged = name => {
        const rows = new Map((reads[name] || []).map(r => [trimId(r.key || r.id || r.projectId), r]));
        for (const [key, row] of staged.get(name) || []) rows.set(key, row);
        return [...rows.values()];
    };
    let financial;
    try {
        financial = planFinancialRecovery({ employees: merged('employees'), projects: merged('projects'),
            payrollClosures: reads.payrollClosures, projectPayrollConfigs: reads.projectPayrollConfigs,
            targetProjectId: action === REPAIR_ACTION.CREATE_PROJECT_AND_MAP ? p.projectId : p.targetProjectId,
            employeeIds: p.financialEmployeeIds || p.employees.map(e => e.id),
            timestamp: p.repairTimestamp, configurationSource: p.configurationSource });
    } catch (error) { return { result: conflictResult(error.message, { conflicts: [{ kind: 'FINANCIAL_RECOVERY', message: error.message }] }) }; }
    for (const employee of financial.employees) {
        const current = p.memoryFinancialEmployees?.find(e => trimId(e.id) === trimId(employee.id));
        const durable = (reads.employees || []).find(e => trimId(e.id) === trimId(employee.id));
        if (current && durable && ['loans', 'advances', 'bonuses', 'deductions'].some(kind =>
            JSON.stringify(current[kind] || []) !== JSON.stringify(durable[kind] || []))) {
            return { result: conflictResult('Hay cambios financieros sin guardar. Guarda o recarga y vuelve a revisar antes de recuperar.') };
        }
    }
    for (const [name, rows] of staged) for (const row of rows.values()) txPut(tx, name, row);
    for (const employee of financial.employees) txPut(tx, 'employees', employee);
    for (const config of financial.configs) txPut(tx, 'projectPayrollConfigs', config);
    for (const closure of financial.closures) {
        txPut(tx, 'payrollClosures', closure);
        txPut(tx, 'mainSyncOutbox', { kind: 'payrollRecoveredClosure',ownerUid:p.verifiedOwnerUid??null,ownershipUnverified:!p.verifiedOwnerUid, closureId: closure.id, closure, ts: p.repairTimestamp, status: 'pending' });
    }
    const changed = financial.employees.length + financial.closures.length + financial.configs.length;
    return { ...base,
        result: { ...base.result, status: changed ? REPAIR_STATUS.OK : base.result.status, financialRecovered: changed, financialWarnings: financial.warnings, durableCommitted: true },
        memoryUpdate: { ...base.memoryUpdate, financialEmployeePatches: financial.employees, repairTimestamp: p.repairTimestamp }
    };
}

/**
 * Lo que llega de la nube con una obra inexistente se ve en pantalla, pero el
 * guardado local lo omite para no crear huérfanos (IndexedDB.saveState). La
 * reparación lee IndexedDB, así que sin esto rechazaría justo esos registros
 * («not a durable employee yet»). Se incorporan a la lectura durable SOLO los
 * que faltan en IndexedDB y cuya obra no es válida; lo ya guardado manda.
 */
export function adoptMemoryOnlyOrphans(durable, memory, scope = peekEntityScope()) {
    const validIds = new Set((durable.projects || []).map(project => trimId(project?.id)).filter(Boolean));
    let defaultProjectId = trimId(scope?.defaultProjectId);
    if ((!defaultProjectId || !validIds.has(defaultProjectId)) && validIds.size === 1) defaultProjectId = validIds.values().next().value;
    const validation = { ...(scope || {}), enabled: true, defaultProjectId: defaultProjectId || null };
    const isOrphan = record => {
        const owner = trimId(effectiveProjectId(record, validation));
        return !owner || !validIds.has(owner);
    };
    const adopted = { employees: 0, positions: 0, leaders: 0, attendance: 0 };
    for (const store of ['employees', 'positions', 'leaders']) {
        const known = new Set((durable[store] || []).map(record => trimId(record?.id)).filter(Boolean));
        const extra = (memory?.[store] || []).filter(record => record && typeof record === 'object'
            && trimId(record.id) && !known.has(trimId(record.id)) && isOrphan(record));
        if (extra.length) durable[store] = [...(durable[store] || []), ...extra.map(deepCopy)];
        adopted[store] = extra.length;
    }
    const knownKeys = new Set((durable.attendance || []).map(record => trimId(record?.key)).filter(Boolean));
    const extraAttendance = Object.entries(memory?.attendance || {})
        .filter(([key, record]) => record && typeof record === 'object' && trimId(key) && !knownKeys.has(trimId(key)) && isOrphan(record))
        .map(([key, record]) => ({ ...deepCopy(record), key: trimId(key) }));
    if (extraAttendance.length) durable.attendance = [...(durable.attendance || []), ...extraAttendance];
    adopted.attendance = extraAttendance.length;
    return adopted;
}

/**
 * Lo que está en memoria y aún no se guardó no puede quedar atrás: un registro
 * nuevo de la obra sobrante resucitaría su id, y un préstamo editado se pisaría.
 */
function findUnsavedMergeChanges(reads, plan, p) {
    const memory = p.memorySnapshot;
    if (!memory) return [];
    const source = trimId(p.sourceProjectId);
    const known = {
        employees: indexById(reads.employees), positions: indexById(reads.positions), leaders: indexById(reads.leaders),
        attendance: new Set((reads.attendance || []).map(record => trimId(record?.key)))
    };
    let count = 0;
    for (const name of ['employees', 'positions', 'leaders']) {
        for (const record of memory[name] || []) {
            if (trimId(record?.projectId) === source && !known[name].has(trimId(record.id))) count++;
        }
    }
    for (const [key, record] of Object.entries(memory.attendance || {})) {
        if (trimId(record?.projectId) === source && !known.attendance.has(trimId(key))) count++;
    }
    const memoryEmployees = indexById(memory.employees);
    for (const [employeeId, patch] of plan.memory.employeeMerges) {
        const current = memoryEmployees.get(employeeId);
        const saved = known.employees.get(employeeId);
        if (!current || !saved) continue;
        if (Object.keys(patch).some(key => key !== 'projectId' && JSON.stringify(current[key]) !== JSON.stringify(saved[key]))) count++;
    }
    return count ? [{
        kind: 'UNSAVED_CHANGES', count,
        message: 'Hay cambios sin guardar que afectan estas obras. Espera a que se guarden y vuelve a intentarlo.'
    }] : [];
}

/**
 * MERGE_PROJECT: cambia de dueño todo lo de la obra sobrante (empleados, puestos,
 * líderes, asistencia y lo financiero de esas personas) y la retira del catálogo
 * con `mergedIntoId`, en UNA transacción. El plan es puro y falla cerrado
 * (ProjectMergePlan): si algo no se puede mover con seguridad, no cambia nada.
 */
function computeMergeProject(reads, tx, p) {
    const source = trimId(p.sourceProjectId);
    const target = trimId(p.targetProjectId);
    const plan = planProjectMerge({
        sourceId: source, targetId: target, projectName: p.projectName, data: reads,
        timestamp: p.repairTimestamp, protectedIds: p.protectedIds || {}, adopt: p.adopt === true
    });
    const asConflicts = blockers => blockers.map(({ code, message, count }) => ({ kind: code, message, ...(count ? { count } : {}) }));
    if (!plan.ok) return { result: conflictResult(plan.blockers[0].message, { conflicts: asConflicts(plan.blockers) }) };
    const unsaved = findUnsavedMergeChanges(reads, plan, p);
    if (unsaved.length) return { result: conflictResult(unsaved[0].message, { conflicts: unsaved }) };
    if (plan.empty) {
        return { result: { status: REPAIR_STATUS.NO_OP, reason: 'No queda nada por mover a la obra de destino', affected: [] } };
    }

    for (const record of plan.writes.employees) txPut(tx, 'employees', record);
    for (const record of plan.writes.positions) txPut(tx, 'positions', record);
    for (const record of plan.writes.leaders) txPut(tx, 'leaders', record);
    for (const { key, record } of plan.writes.attendance) txPut(tx, 'attendance', { ...record, key });
    for (const record of plan.writes.pettyCash) {
        txPut(tx, 'pettyCashProjects', record);
        txPut(tx, 'pettyCashOutbox', {
            op: 'save', col: 'projects', id: record.id, data: record,
            source: 'project-merge', ts: p.repairTimestamp, status: 'pending'
        });
    }
    for (const row of plan.writes.projects) txPut(tx, 'projects', row);
    const metaRow = (reads.settings || []).find(row => row?.key === RECONCILIATION_META_KEY) || null;
    // `fromProject`/`intoProject` (no `sourceProjectId`/`targetProjectId`): la contabilidad
    // de uso de obras (ProjectUsage) lee `settings` y contaría estas claves como
    // referencias vivas, dejando las dos obras «en uso» para siempre.
    txPut(tx, 'settings', buildUpdatedMeta(metaRow, {
        action: REPAIR_ACTION.MERGE_PROJECT, fromProject: source, intoProject: target,
        adopt: p.adopt === true, counts: plan.counts, targetName: plan.targetName
    }));

    return {
        result: {
            status: REPAIR_STATUS.OK,
            action: REPAIR_ACTION.MERGE_PROJECT,
            sourceProjectId: source, targetProjectId: target, targetName: plan.targetName,
            adopt: p.adopt === true, counts: plan.counts, affected: [], durableCommitted: true
        },
        memoryUpdate: { ...plan.memory, repairTimestamp: p.repairTimestamp },
        repairAttendanceRecords: plan.writes.attendance
    };
}

/** Dispatch to the correct in-transaction planner for the given action. */
function computeRepair(action, reads, tx, p) {
    if (p.recoverFinancial && [REPAIR_ACTION.MAP_TO_EXISTING, REPAIR_ACTION.CREATE_PROJECT_AND_MAP].includes(action)) return computeWholeFinancialRecovery(action, reads, tx, p);
    if (p.pettyCashIds?.length && [REPAIR_ACTION.MAP_TO_EXISTING, REPAIR_ACTION.CREATE_PROJECT_AND_MAP].includes(action)) return computeCashAssignment(action, reads, tx, p);
    switch (action) {
        case REPAIR_ACTION.MAP_FINANCIAL_PLAN:
            return computeFinancialPlanMap(reads, tx, p);
        case REPAIR_ACTION.MERGE_PROJECT:
            return computeMergeProject(reads, tx, p);
        case REPAIR_ACTION.MAP_TO_EXISTING:
            if ((p.positionIds || []).length || (p.leaderIds || []).length || (p.leaderRemaps || []).length || (p.leaderCopies || []).length) {
                return computeCombinedAssignment(reads, tx, p, false);
            }
            return computeMapToExisting(reads, tx, p);
        case REPAIR_ACTION.CREATE_PROJECT_AND_MAP:
            if ((p.positionIds || []).length || (p.leaderIds || []).length || (p.leaderRemaps || []).length || (p.leaderCopies || []).length) {
                return computeCombinedAssignment(reads, tx, p, true);
            }
            return computeCreateProjectAndMap(reads, tx, p);
        case REPAIR_ACTION.QUARANTINE:
            return computeQuarantine(reads, tx, p);
        case REPAIR_ACTION.MAP_CATALOG_ENTITIES:
            return computeCatalogEntityMap(reads, tx, p);
        default:
            return { result: conflictResult(`Action "${action}" is not supported`) };
    }
}

// ─── H2: propagación a la nube (outbox durable, independiente de la red) ────

/** Clon profundo defensivo (los datos para el outbox deben ser inmutables). */
function cloneForOutbox(value) {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (_) {
        return {};
    }
}

/**
 * Scope del remitente para un patch de reparación. Reusa peekEntityScope sólo
 * como fuente de defaultProjectId; `projectId` debe coincidir con el projectId
 * reparado de CADA registro para que el filtrado de scope de
 * saveDailyAttendance no descarte el registro.
 */
function buildRepairPatchScope(repairedProjectId) {
    const current = peekEntityScope();
    return {
        enabled: true,
        projectId: repairedProjectId || null,
        defaultProjectId: current?.defaultProjectId ?? null
    };
}

/**
 * Agrupa los registros de asistencia cambiados por (dateKey, projectId). Una
 * fecha con cambios para varios projectIds produce entradas separadas, cada una
 * con su scope de remitente correspondiente.
 */
function groupRepairAttendanceByDateAndProject(attendanceChanges) {
    const groups = new Map();
    for (const { key, record } of (Array.isArray(attendanceChanges) ? attendanceChanges : [])) {
        if (!record || typeof record !== 'object') continue;
        const dateKey = trimId(record.date);
        const projectId = trimId(record.projectId);
        if (!dateKey) continue;
        const groupKey = `${dateKey}\u0000${projectId || ''}`;
        let group = groups.get(groupKey);
        if (!group) {
            group = { dateKey, projectId: projectId || null, records: {} };
            groups.set(groupKey, group);
        }
        group.records[key] = record;
    }
    return [...groups.values()];
}

/**
 * Encola el trabajo de propagación cloud de una reparación comprometida.
 * - Entidades: snapshot COMPLETO actual (empleados/puestos/líderes), no sólo los
 *   reparados — enqueueEntities coalesce la entrada 'entities' pendiente previa,
 *   así que subir el estado completo evita perder ediciones ajenas pendientes.
 * - Asistencia: patches daily 'ownership-repair' agrupados por fecha+proyecto.
 * - Flush best-effort vía el drenado existente (los guards se re-evalúan ahí:
 *   offline/logout deja las entradas pendientes). Nunca se espera la red.
 *
 * Devuelve { queued, error } SIN lanzar: un fallo de encolado NO revierte la
 * reparación local ya comprometida.
 */
async function enqueueRepairCloudPropagation(txOutcome, entityContext) {
    try {
        const rawState = stateManager.getState();
        const snapshot = cloneForOutbox(rawState);

        await MainSyncStore.enqueueEntities(
            snapshot.employees || [],
            snapshot.positions || [],
            snapshot.leaders || [],
            snapshot.settings?.schemaVersion,
            isVerifiedEntityContextCurrent(entityContext) ? entityContext.expectedUid : null
        );

        const groups = groupRepairAttendanceByDateAndProject(txOutcome.repairAttendanceRecords);
        let deferredQuarantinePatches = 0;
        for (const group of groups) {
            // Un sentinel legacy-unresolved:* NO es una obra válida. Encolarlo
            // como scope.projectId haría que el writer diario lo tratara como
            // una obra real. La cuarentena queda durable/local y el estado se
            // reporta explícitamente para una sincronización futura segura.
            if (isQuarantineProjectId(group.projectId)) {
                deferredQuarantinePatches += 1;
                continue;
            }
            await MainSyncStore.enqueueDailyRepairPatch(
                group.dateKey,
                group.records,
                buildRepairPatchScope(group.projectId),
                isVerifiedEntityContextCurrent(entityContext)?entityContext.expectedUid:null
            );
        }

        drainMainSyncOutbox().catch(e =>
            console.warn('⚠️ El drenado del outbox tras la reparación falló (las entradas quedan pendientes):', e)
        );

        return { queued: true, deferredQuarantinePatches };
    } catch (error) {
        console.warn('⚠️ La propagación cloud de la reparación no se pudo encolar (la reparación local queda durable):', error);
        return { queued: false, error: error?.message || String(error) };
    }
}

// ─── Public API ────────────────────────────────────────────────────────────────

/**
 * Main entry point: apply an explicit repair action to a selected set of
 * employees. Never repairs globally unless the caller explicitly supplies the
 * complete target set.
 *
 * @param {object} params
 * @param {string}          params.action               - REPAIR_ACTION value
 * @param {Array<object>}   params.employees            - explicit selected employees (selectors; required)
 * @param {object|Array}    [params.attendance]         - caller attendance snapshot (fallback only)
 * @param {Array<object>}   [params.positions]          - caller positions snapshot (fallback only)
 * @param {Array<object>}   [params.leaders]            - caller leaders snapshot (fallback only)
 * @param {Array<object>}   [params.allEmployees]       - all employees (for shared-entity checks; fallback only)
 * @param {Array<object>}   params.catalog              - caller catalog (backward-compatible; NOT authorization)
 * @param {string}          [params.targetProjectId]    - for MAP_TO_EXISTING
 * @param {string}          params.projectId            - stable id required for CREATE_PROJECT_AND_MAP
 * @param {string}          [params.projectName]        - for CREATE_PROJECT_AND_MAP
 * @param {string}          [params.projectStatus]      - for CREATE_PROJECT_AND_MAP
 * @param {boolean}         [params.skipDependencyCheck] - advanced: bypass dep inspection
 * @param {Array<object>}   [params.positionRemaps]     - explicit employee position/history remaps for MAP_TO_EXISTING / CREATE_PROJECT_AND_MAP
 * @param {Array<object>}   [params.positionCopies]     - destination-owned "similar position" copies for MAP_TO_EXISTING / CREATE_PROJECT_AND_MAP
 * @param {object}          [params._db]                - injectable IDB service (tests)
 *
 * @returns {Promise<object>} result with status, affected, before/after counts,
 *   durableCommitted, and phase-B UI hooks.
 */
/** Read-only UI preview. The commit always repeats this plan with durable reads. */
export function previewOwnershipRepair(params = {}) {
    const attendance = collectCallerAttendanceMap(params.attendance);
    const reads = {
        payrollClosures: params.payrollClosures || [], projectPayrollConfigs: params.projectPayrollConfigs || [], projects: params.catalog || [], employees: params.allEmployees || params.employees || [],
        positions: params.positions || [], leaders: params.leaders || [],
        attendance: Object.entries(attendance).map(([key, record]) => ({ ...record, key: record.key || key })),
        settings: null, pettyCashProjects: params.pettyCashProjects || []
    };
    const outcome = computeRepair(params.action, reads, { objectStore: () => ({ put() {} }) }, {
        employees: [], positionIds: [], leaderIds: [], leaderRemaps: [], leaderCopies: [],
        positionRemaps: [], positionCopies: [], ...params, repairTimestamp: Date.now()
    });
    return outcome.result;
}

export async function applyOwnershipRepair(params = {}) {
    const entityContext = captureVerifiedEntityContext();
    const {
        action,
        employees,
        attendance  = {},
        positions   = [],
        leaders     = [],
        allEmployees = null,
        catalog     = [],
        targetProjectId,
        projectId,
        projectName,
        projectStatus,
        skipDependencyCheck = false,
        positionRemaps = [],
        positionCopies = [],
        assignUnpositionedHistory = false,
        positionIds = [],
        leaderIds = [],
        leaderRemaps = [],
        leaderCopies = [],
        pettyCashIds = [],
        orphanAttendanceKeys = [],
        assignAllOrphanAttendance = false,
        financialPlan = null,
        recoverFinancial = false, configurationSource = '', financialEmployeeIds = null,
        sourceProjectId, adopt = false, protectedIds = null,
        _db = indexedDBService
    } = params;
    const isMerge = action === REPAIR_ACTION.MERGE_PROJECT;

    // --- Input guard: employees must be an explicit non-empty array.
    const catalogOnly = [REPAIR_ACTION.MAP_TO_EXISTING, REPAIR_ACTION.CREATE_PROJECT_AND_MAP].includes(action)
        && Array.isArray(employees) && !employees.length && (positionIds.length || leaderIds.length || pettyCashIds.length || orphanAttendanceKeys.length || assignAllOrphanAttendance || recoverFinancial);
    if (action !== REPAIR_ACTION.MAP_CATALOG_ENTITIES && !isMerge && !catalogOnly && (!Array.isArray(employees) || employees.length === 0)) {
        return {
            status: REPAIR_STATUS.CONFLICT,
            reason: 'employees must be a non-empty explicit array; global repair is not supported',
            conflicts: [],
            affected: []
        };
    }

    const supportedActions = new Set(Object.values(REPAIR_ACTION));
    if (!supportedActions.has(action)) {
        return {
            status: REPAIR_STATUS.UNSUPPORTED,
            reason: `Action "${action}" is not supported in A2b. Supported: MAP_TO_EXISTING, CREATE_PROJECT_AND_MAP, QUARANTINE.`,
            supportedActions: Object.keys(REPAIR_ACTION),
            affected: []
        };
    }

    await _db.init();

    // H3: mutual exclusion — un FULL import es dueño de la mutación del dataset
    // ahora mismo. Chequeo síncrono inmediatamente ANTES de entrar en la
    // isolación de reparación (sin await entre ambos) para que un FULL import no
    // pueda colarse en el hueco.
    if (isFullImportIsolationInProgress()) {
        return {
            status: REPAIR_STATUS.CONFLICT,
            reason: 'A FULL import is in progress; project repair is blocked until it completes.',
            conflicts: [{ kind: 'FULL_IMPORT_ISOLATION_ACTIVE' }],
            affected: []
        };
    }

    const effectiveAllEmployees = Array.isArray(allEmployees) ? allEmployees : employees;
    const suspendedSaveOptions = beginProjectRepairIsolation();
    const repairTimestamp = Date.now();

    const computeParams = {
        targetProjectId,
        projectId,
        projectName,
        projectStatus,
        employees,
        attendance,
        positions,
        leaders,
        positionIds,
        leaderIds,
        leaderRemaps,
        leaderCopies,
        pettyCashIds,
        orphanAttendanceKeys,
        assignAllOrphanAttendance,
        financialPlan, recoverFinancial, configurationSource, financialEmployeeIds,
        memoryFinancialEmployees: recoverFinancial ? deepCopy(stateManager._state.employees || []) : null,
        sourceProjectId, adopt,
        protectedIds: isMerge ? (protectedIds || protectedProjectIds()) : null,
        memorySnapshot: isMerge ? deepCopy({
            employees: stateManager._state.employees || [], positions: stateManager._state.positions || [],
            leaders: stateManager._state.leaders || [], attendance: stateManager._state.attendance || {}
        }) : null,
        allEmployees: effectiveAllEmployees,
        catalog,
        skipDependencyCheck,
        positionRemaps,
        positionCopies,
        assignUnpositionedHistory,
        repairTimestamp
    };

    try {
        const rawDb = _db.db || _db;
        let txOutcome = null;

        const mergeStores = isMerge ? usageStoreNames(rawDb) : [];
        await runReadWriteTransaction(rawDb, [...REPAIR_STORES, ...mergeStores, ...(recoverFinancial ? ['payrollClosures', 'projectPayrollConfigs', 'mainSyncOutbox'] : action === REPAIR_ACTION.MAP_FINANCIAL_PLAN ? ['payrollClosures'] : action === REPAIR_ACTION.CREATE_PROJECT_AND_MAP ? ['projectPayrollConfigs'] : []), ...(pettyCashIds.length ? ['pettyCashProjects', 'pettyCashOutbox'] : [])], (reads, tx) => {
            const durable = {
                ...(isMerge ? reads : {}),
                payrollClosures: reads.payrollClosures || [], projectPayrollConfigs: reads.projectPayrollConfigs || [],
                projects: reads.projects || [],
                employees: reads.employees || [],
                attendance: reads.attendance || [],
                positions: reads.positions || [],
                leaders: reads.leaders || [],
                pettyCashProjects: reads.pettyCashProjects || [],
                settings: reads.settings || null
            };
            adoptMemoryOnlyOrphans(durable, stateManager._state);
            txOutcome = computeRepair(action, durable, tx, {...computeParams,verifiedOwnerUid:isVerifiedEntityContextCurrent(entityContext)?entityContext.expectedUid:null});
            return txOutcome.result;
        }, { fullRead: isMerge ? ['settings'] : [] });

        if (!txOutcome || !txOutcome.result) {
            throw new Error('Reconciliation produced no result');
        }

        const result = txOutcome.result;
        if (result.status === REPAIR_STATUS.OK && txOutcome.memoryUpdate) {
            if (txOutcome.memoryUpdate.pettyCashProjectIds?.size) {
                import('../pettycash/PettyCashStore.js').then(({ PettyCashStore }) => PettyCashStore.flush())
                    .catch(error => console.warn('Caja chica: sincronización pendiente', error));
            }
            advanceDatasetEpoch();
            applyFieldScopedMemoryUpdate(txOutcome.memoryUpdate);

            // H2: propagación cloud vía outbox durable — ocurre DESPUÉS del
            // commit local y nunca revierte la reparación si el encolado falla.
            const cloudOutcome = await enqueueRepairCloudPropagation(txOutcome, entityContext);
            result.cloudQueued = cloudOutcome.queued;
            if (cloudOutcome.deferredQuarantinePatches > 0) {
                result.cloudDeferredQuarantine = true;
                result.cloudDeferredQuarantinePatches = cloudOutcome.deferredQuarantinePatches;
            }
            if (!cloudOutcome.queued) result.cloudError = cloudOutcome.error;
        }

        return result;
    } finally {
        endProjectRepairIsolation();
        resumeSuspendedSaveOptions(suspendedSaveOptions);
    }
}

/**
 * Read the persisted reconciliation metadata (for future UI phase B).
 */
export async function getReconciliationMeta(db = indexedDBService) {
    await db.init();
    return db.get('settings', RECONCILIATION_META_KEY);
}

/**
 * Dependency summary for a proposed repair (pre-flight, no mutation).
 * Returns { ok, conflicts, dependencySummary } — the UI can show this
 * before asking the user to confirm. Caller-supplied data only (no IDB).
 */
export function preflightDependencies({
    employees,
    allEmployees,
    positions,
    leaders,
    targetProjectId,
    positionRemaps = [],
    positionCopies = []
}) {
    // UI preview only. The transaction re-reads and revalidates the same
    // remaps/copies against durable positions before committing anything.
    const copyPreparation = preparePositionCopies({
        durablePositions: positions || [],
        durableLeaders: leaders || [],
        targetProjectId,
        positionCopies,
        repairTimestamp: Date.now()
    });
    if (!copyPreparation.ok) {
        return {
            ok: false,
            conflicts: copyPreparation.conflicts,
            dependencySummary: { positions: [], leaders: [], sharedPositions: [], sharedLeaders: [], detachedLeaders: [] }
        };
    }
    const prepared = preparePositionRemaps({
        selectedEmployees: employees || [],
        durablePositions: copyPreparation.effectivePositions,
        targetProjectId,
        positionRemaps,
        repairTimestamp: Date.now()
    });
    if (!prepared.ok) {
        return {
            ok: false,
            conflicts: prepared.conflicts,
            dependencySummary: { positions: [], leaders: [], sharedPositions: [], sharedLeaders: [], detachedLeaders: [] }
        };
    }
    const dependencyResult = inspectDependencies({
        employees: prepared.previewEmployees,
        allEmployees: allEmployees || employees,
        positions: copyPreparation.effectivePositions,
        leaders,
        targetProjectId
    });

    // Preflight must show every leader that the durable repair will detach,
    // including leaders attached to resulting positions and invalid leaders
    // supplied on a destination-owned copy. These are informational only.
    const positionLeaderDetachment = preparePositionLeaderDetachments({
        remapPreparation: prepared,
        positionsById: indexById(copyPreparation.effectivePositions),
        leadersById: indexById(leaders),
        targetProjectId,
        repairTimestamp: Date.now()
    });
    const detached = [
        ...(dependencyResult.dependencySummary?.detachedLeaders || []),
        ...(copyPreparation.detachedLeaders || []),
        ...positionLeaderDetachment.detached
    ];
    const seen = new Set();
    dependencyResult.dependencySummary.detachedLeaders = detached.filter(item => {
        const id = trimId(item?.entityId);
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    return dependencyResult;
}

export default { applyOwnershipRepair, getReconciliationMeta, preflightDependencies, REPAIR_ACTION, REPAIR_STATUS, RECONCILIATION_META_KEY };
