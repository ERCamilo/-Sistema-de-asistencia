import {isLocalWipeGenerationStale} from '../../services/CrossTabDatasetGuard.js';
/**
 * 🤝 EmployeeDuplicateService — un solo camino para resolver duplicados.
 *
 * Antes cada pantalla resolvía a su manera (asistente de conflictos, limpieza
 * automática, conflicto de número al editar, asignación de pendientes) y no
 * todas borraban la copia en la nube; las que lo hacían usaban un borrado
 * directo que no dejaba rastro. Además la copia seguía en IndexedDB y volvía
 * al recargar. Resultado: duplicados que «resucitaban» (#004 Wilmer).
 *
 * Reglas:
 *   - Fusionar: la asistencia, préstamos, abonos, puestos y sueldos pasan al
 *     empleado que se conserva (mergeEmployees). La copia recibe una lápida en
 *     la nube con `mergedIntoId` (id del empleado conservado), se anota en el
 *     registro local y se borra de IndexedDB tras guardar.
 *   - Una copia que reaparece (otro dispositivo, respaldo viejo) con una lápida
 *     `mergedIntoId` se une sola a ese empleado: la decisión ya se tomó.
 *   - Cambiar número y eliminar pasan por aquí para que todas las pantallas
 *     hagan exactamente lo mismo.
 */
import { state, stateManager } from '../../core/AppState.js';
import indexedDBService from '../../services/IndexedDBService.js';
import {
    mergeEmployees as mergeInState,
    enqueueEmployeeTombstone,
    reassignEmployeeNumber,
    saveApplicationData,
    persistIncomingEmployeeMergeLocally
} from '../../services/PersistenceService.js';
import { mergeEmployees as mergeRecords, unionById } from '../../services/EmployeeMerge.js';
import { assertIncomingLoanMergeSafety, assertFinancialRecordsRetained } from '../../services/EmployeesIncomingMerge.js';
import { purgeEmployeeAttendanceHistory } from '../../services/AttendanceCleanupRunner.js';
import { rememberEmployeeMerge, isMergedAway, captureEmployeeMergeRegistry, projectEmployeeMerge, commitIncomingEmployeeMergeRegistry, rollbackIncomingEmployeeMergeRegistry, isEmployeeMergeRegistryBounded, resolveEmployeeMergeChain } from './EmployeeMergeRegistry.js';

const pendingLocalPurge = new Set();
// A split failure can leave the master merged in RAM while the durable
// duplicate is still the only saved copy. Until a fresh load, missing RAM
// alone must not certify a historical marker or enqueue its tombstone.
const uncertainIncomingMergeIds = new Set();
// Production resets this guard only by reloading the module. Test fixtures
// emulate separate sessions within one Jest process.
export function resetIncomingMergeQuarantineForTests() {
    if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') uncertainIncomingMergeIds.clear();
}
const idOf = value => String(value ?? '').trim();
const findEmployee = id => (state.employees || []).find(employee => idOf(employee?.id) === idOf(id));

function stripHelpers(record) {
    const copy = { ...record };
    delete copy._source;
    delete copy._reassignTo;
    delete copy.role;
    delete copy.attendanceCount;
    delete copy.lastAttendance;
    delete copy.completeness;
    return copy;
}

/**
 * Fusiona `duplicateIds` en `masterId`. No guarda: llamar a
 * persistDuplicateResolution() al terminar el lote.
 * `members` (opcional): registros vistos en la nube que no están en memoria.
 * @returns {{ merged: number, skipped: string[] }}
 */
export function mergeDuplicateEmployees({ masterId, duplicateIds = [], members = [] } = {}) {
    const result = { merged: 0, skipped: [] };
    if(isLocalWipeGenerationStale())return {...result,skipped:duplicateIds.map(idOf)};
    const master = idOf(masterId);
    if (!master) return result;
    const memberById = new Map(members.map(member => [idOf(member?.id), member]));
    if (!findEmployee(master)) {
        const cloudMaster = memberById.get(master);
        if (!cloudMaster) return { ...result, skipped: duplicateIds.map(idOf) };
        stateManager.batchSetState(() => { state.employees.push(stripHelpers(cloudMaster)); });
    }
    for (const rawId of duplicateIds) {
        const dup = idOf(rawId);
        if (!dup || dup === master) continue;
        if (findEmployee(dup)) {
            if (!mergeInState(master, dup)) { result.skipped.push(dup); continue; }
        } else if (memberById.has(dup)) {
            // Copia que solo está en la nube: se asimilan sus datos (préstamos
            // por id) sin traerla a la lista.
            const current = findEmployee(master);
            const fused = stripHelpers(mergeRecords(stripHelpers(memberById.get(dup)), current));
            fused.id = master;
            fused.updatedAt = Date.now();
            stateManager.batchSetState(() => {
                const index = state.employees.findIndex(employee => idOf(employee?.id) === master);
                if (index >= 0) state.employees[index] = fused;
            });
        } else {
            result.skipped.push(dup);
            continue;
        }
        const at = Date.now();
        if(rememberEmployeeMerge(dup, master, at)===false || isLocalWipeGenerationStale()) {
            result.skipped.push(dup);continue;
        }
        enqueueEmployeeTombstone(dup, at, { mergedIntoId: master });
        pendingLocalPurge.add(dup);
        result.merged++;
    }
    return result;
}

/** Guarda y borra de IndexedDB las copias fusionadas que nada usa ya. */
export async function persistDuplicateResolution(saveOptions = { immediate: true }) {
    const saved = await saveApplicationData({ ...saveOptions, immediate: true, requireLocalSuccess: true });
    if (saved?.localOk !== true) throw new Error('No se confirmó el guardado local de la fusión. No se borraron las copias.');
    return purgeMergedEmployeesFromLocalStore();
}

const incomingDurabilityIds = new Set();
const transferFields = ['id', 'projectId', 'loans', 'advances', 'bonuses', 'deductions', 'positions',
    'positionSalaries', 'positionAssignments', 'phone', 'email', 'entryDate', 'salary', 'dailyRate'];
function transferredData(record) {
    if (!record) return null;
    // Canonical JSON comparison ignores object key order, not movement order.
    const plain = JSON.parse(JSON.stringify(Object.fromEntries(transferFields.map(key => [key, record[key]]))));
    return JSON.stringify(plain, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

/** Persist the already applied received fusion locally, verify its actual
 * durable master, and only then allow this batch's copies to be purged. */
export async function persistIncomingDuplicateResolution(resolution) {
    const ids = resolution?.absorbedIds || [];
    const targets = resolution?.targets || [];
    if (!ids.length) return 0;
    for (const id of ids) incomingDurabilityIds.add(id);
    try {
        const targetIds = new Set(targets.map(item => item.target));
        if (targets.length !== ids.length || new Set(targets.map(item => item.id)).size !== ids.length ||
            ids.some(id => !targets.some(item => item.id === id && item.target && item.target !== id))) throw new Error('Destino de fusión incompleto');
        const expected = new Map([...targetIds].map(target => [target, transferredData(findEmployee(target))]));
        if ([...expected.values()].some(value => value === null)) throw new Error('Maestro de fusión ausente');
        const saved = await persistIncomingEmployeeMergeLocally();
        if (saved?.localOk !== true || saved.isCurrent?.() !== true) throw new Error('Guardado local no confirmado');
        for (const [target, value] of expected) {
            if (saved.isCurrent() !== true || transferredData(await indexedDBService.get('employees', target)) !== value) throw new Error('La copia durable del maestro no coincide');
        }
        if (saved.isCurrent() !== true) throw new Error('El contexto de los datos cambió');
        // Only this verified incoming batch, never another pending manual or
        // in-flight fusion, is eligible for destructive removal.
        return await purgeMergedEmployeesFromLocalStore(ids, true, saved.isCurrent);
    } catch (error) {
        const restored = resolution.onPersistenceFailure?.() === true;
        const detail = restored ? 'Se restauró el registro local de este intento.' : 'Revisa también el registro local de fusiones.';
        throw Object.assign(new Error('No se pudo confirmar el guardado de los empleados fusionados. No se inició la purga. ' + detail + ' Conserva un respaldo y vuelve a abrir la aplicación antes de sincronizar.', { cause:error }), {
            code:'failed-precondition', reason:'employee-merge-registry-conflict'
        });
    } finally {
        for (const id of ids) incomingDurabilityIds.delete(id);
    }
}

export async function purgeMergedEmployeesFromLocalStore(ids = [...pendingLocalPurge], verifiedIncoming = false, isCurrent = () => true) {
    let removed = 0;
    for (const id of ids) {
        if (isLocalWipeGenerationStale() || !isCurrent()) break;
        if (!pendingLocalPurge.has(id) || (incomingDurabilityIds.has(id) && !verifiedIncoming)) continue;
        if (findEmployee(id)) continue;
        try {
            await indexedDBService.delete('employees', id);
            pendingLocalPurge.delete(id);
            removed++;
        } catch (error) {
            console.warn(`⚠️ No se pudo borrar del dispositivo la copia fusionada ${id}:`, error?.message || error);
        }
    }
    return removed;
}

/** Cambia el número de ficha (mismo comportamiento en todas las pantallas). */
export function changeEmployeeNumber(employeeId, newNumber, options = {}) {
    return reassignEmployeeNumber(employeeId, newNumber, options);
}

/**
 * Elimina un duplicado sobrante (lápida sin fusión). Con `purgeAttendance`
 * también borra su historial de asistencia.
 */
export function deleteDuplicateEmployee(employeeId, { purgeAttendance = true, at = Date.now() } = {}) {
    const id = idOf(employeeId);
    if (!id) return false;
    stateManager.batchSetState(() => {
        state.employees = state.employees.filter(employee => idOf(employee?.id) !== id);
    });
    enqueueEmployeeTombstone(id, at);
    if (purgeAttendance) purgeEmployeeAttendanceHistory(id);
    return true;
}

/**
 * Aplica las decisiones de un grupo de la pantalla «Duplicados» (plan de
 * DuplicateGroups.planGroupDecisions). Un solo camino para las cuatro
 * acciones: unir, cambiar ficha, eliminar y conservar.
 *   - Un integrante que solo está en la nube y se queda (conservar u otra
 *     persona) se trae a la lista antes de tocarlo.
 *   - Las fichas se cambian antes de unir, para que el principal no herede un
 *     número repetido.
 * No guarda: llamar a persistDuplicateResolution() al terminar.
 * @returns {{ merged: number, renumbered: number, deleted: number, skipped: string[] }}
 */
export function applyDuplicateGroupPlan(group, plan) {
    const result = { merged: 0, renumbered: 0, deleted: 0, skipped: [] };
    if (!group || !plan?.ok) return result;
    const members = (group.members || []).map(member => ({ ...(member.record || member), id: member.id }));
    const staying = new Set([plan.keeperId, ...plan.renumber.map(item => item.id)].filter(Boolean));
    for (const member of members) {
        if (!staying.has(member.id) || findEmployee(member.id)) continue;
        stateManager.batchSetState(() => { state.employees.push(stripHelpers(member)); });
    }
    for (const { id, number } of plan.renumber) {
        // allowCollision: la ficha ya se validó dentro de su obra; otra obra
        // puede usar el mismo número sin conflicto.
        if (changeEmployeeNumber(id, number, { allowCollision: true })) result.renumbered++;
        else result.skipped.push(id);
    }
    if (plan.keeperId && plan.mergeIds.length) {
        const merged = mergeDuplicateEmployees({ masterId: plan.keeperId, duplicateIds: plan.mergeIds, members });
        result.merged += merged.merged;
        result.skipped.push(...merged.skipped);
    }
    const at = Date.now();
    for (const id of plan.deleteIds) {
        if (deleteDuplicateEmployee(id, { at })) result.deleted++;
    }
    return result;
}

/**
 * Antes de aplicar la lista de la nube:
 *   - una lápida con `mergedIntoId` cuya copia sigue viva aquí se une a ese
 *     empleado (su asistencia o préstamos solo-locales no se pierden);
 *   - una copia que el registro local marca como fusionada se descarta aunque
 *     la nube todavía no tenga su lápida.
 * Devuelve la lista entrante sin esas copias vivas.
 */
export function absorbIncomingMergeMarkers(incoming = []) {
    if(isLocalWipeGenerationStale())throw Object.assign(new Error('Los datos locales cambiaron. Recarga antes de fusionar fichas.'),{code:'stale-intent'});
    const capture = captureEmployeeMergeRegistry();
    const plan = planIncomingMergeMarkers(state.employees || [], incoming, capture.entries);
    // A financial conflict used to throw only after the registry and local
    // state were mutated. That registry can hide the only persisted copy of
    // a loan on reload even though its master was never saved. Check the
    // projected masters, not the original pairs, before ANY write below.
    // Without markers/reenqueues there are no earlier side effects, so the
    // regular merge does this check only once.
    if (plan.markers.length || plan.reenqueue.length) {
        assertIncomingLoanMergeSafety(plan.employees, plan.incoming, plan.markers.filter(marker => marker.absorb).map(marker => marker.final));
    }
    const absorbed = [], attempted = [];
    const quarantine = () => {
        for (const { id, target, final } of attempted) {
            uncertainIncomingMergeIds.add(id);
            uncertainIncomingMergeIds.add(target);
            uncertainIncomingMergeIds.add(final);
        }
    };
    let expectedRegistry = capture, bounded = isEmployeeMergeRegistryBounded(capture.entries);
    const commitRegistry = registry => {
        expectedRegistry = commitIncomingEmployeeMergeRegistry(expectedRegistry, registry);
    };
    try {
        for (const { id, target, final, absorb, at, updates } of plan.markers) {
            // The complete pure financial preflight already passed. Replay
            // its compact operations on just one registry copy, exposing
            // only this begun marker, never the remaining duplicates.
            let registry = expectedRegistry.entries;
            if (updates.length) {
                registry = { ...registry };
                for (const into of updates) {
                    projectEmployeeMerge(registry, id, into, at, bounded);
                    bounded = true;
                }
            }
            commitRegistry(registry);
            if (!absorb) continue;
            attempted.push({ id, target, final });
            if (!mergeInState(target, id)) {
                throw Object.assign(new Error('No se pudo completar la fusión de empleados.'), {
                    code: 'failed-precondition', reason: 'employee-merge-registry-conflict'
                });
            }
            absorbed.push(id);
        }
        if (plan.reenqueue.length) {
            // Even without new markers, the planned stale-copy tombstones
            // depend on a registry that must still match our capture.
            commitRegistry(expectedRegistry.entries);
            for (const { id, into } of plan.reenqueue) {
                enqueueEmployeeTombstone(id, Date.now(), { mergedIntoId: into });
            }
        }
    } catch (error) {
        // Restore the original registry only while the last successful raw
        // value is still ours; no cumulative prefix strings are retained.
        // Neither the registry rollback nor this in-memory quarantine proves
        // that an earlier RAM absorption was saved durably.
        const reverted = rollbackIncomingEmployeeMergeRegistry(capture, expectedRegistry);
        quarantine();
        if (attempted.length || !reverted) {
            const detail = !reverted ? 'No se pudo revertir por completo el registro local.' : capture.raw === expectedRegistry.raw
                ? 'No hay cambios propios nuevos del registro que revertir.'
                : 'Se restauró el registro local anterior a este intento.';
            throw Object.assign(new Error('La sincronización se interrumpió; puede haber fusiones parciales en memoria. ' + detail + ' No se inició la purga de este lote. Conserva una copia local y verifica que los datos se guardaron antes de volver a abrir y sincronizar.', { cause: error }), {
                code: 'failed-precondition', reason: 'employee-merge-registry-conflict', employeeId: error?.employeeId
            });
        }
        throw error;
    }
    for (const id of absorbed) pendingLocalPurge.add(id);
    // The caller owns durable persistence. If it cannot confirm a local
    // save, it may invalidate this completed RAM prefix before any purge.
    let failureResult;
    const onPersistenceFailure = absorbed.length ? () => {
        if (failureResult !== undefined) return failureResult;
        quarantine();
        for (const id of absorbed) pendingLocalPurge.delete(id);
        failureResult = rollbackIncomingEmployeeMergeRegistry(capture, expectedRegistry);
        return failureResult;
    } : null;
    return {
        incoming: plan.incoming,
        absorbed: absorbed.length,
        absorbedIds: absorbed.slice(),
        targets: attempted.map(({ id, final }) => ({ id, target: final })),
        onPersistenceFailure
    };
}

/**
 * Plan the existing ordered absorption semantics without mutating state,
 * localStorage, the incoming baseline, attendance, or the outbox.
 */
function unsafeIncomingMarker(id, detail) {
    return Object.assign(new Error('No se puede aplicar la fusión recibida: ' + detail + '. Revisa los empleados antes de sincronizar.'), {
        code: 'failed-precondition', reason: 'employee-merge-registry-conflict', employeeId: id
    });
}

function planIncomingMergeMarkers(employees, incoming, currentRegistry) {
    const registry = { ...currentRegistry };
    let bounded = isEmployeeMergeRegistryBounded(registry);
    // Validate the complete graph before the first action: marker order alone
    // cannot prove that an intermediate target will remain materialized.
    // Keep this overlay independent of the capped durable registry.
    const graph = { ...currentRegistry }, requested = new Map(), markers = [];
    const incomingDeleted = new Set();
    for (const record of incoming) {
        const id = idOf(record?.id);
        const into = idOf(record?.mergedIntoId);
        if (!id || !Number.isFinite(record?.deletedAt)) continue;
        incomingDeleted.add(id);
        if (!into) continue;
        if (requested.has(id) && requested.get(id) !== into) {
            throw unsafeIncomingMarker(id, 'hay destinos contradictorios para el mismo empleado');
        }
        requested.set(id, into);
        const at = Number(record.mergedAt) || Number(record.deletedAt);
        Object.defineProperty(graph, id, { value: { into, at }, enumerable: true, configurable: true, writable: true });
        markers.push({ id, into, at });
    }
    // A live remote record can also revive a duplicate whose local RAM
    // counterpart was already absorbed. Quarantine every incoming record
    // that touches the uncertain source/target chain, including ordinary
    // alive records. Unrelated deliveries remain available.
    const uncertain = id => unsafeIncomingMarker(id, 'hay una fusión parcial anterior sin guardar de forma comprobada; verifica una copia local y el guardado antes de volver a abrir');
    if (uncertainIncomingMergeIds.size) {
        // There is no durable proof for the interrupted state. Do not start
        // another duplicate-marker delivery or stale-copy purge from it,
        // even if the next marker happens to name a different employee.
        if (markers.length) throw uncertain(markers[0].id);
        for (const record of incoming) {
            const id = idOf(record?.id);
            if (!id) continue;
            const resolution = resolveEmployeeMergeChain(id, graph);
            if ([id, ...resolution.sources, resolution.target].some(related => uncertainIncomingMergeIds.has(related))) {
                throw uncertain(id);
            }
        }
    }
    const terminal = id => {
        const resolution = resolveEmployeeMergeChain(id, graph);
        if (resolution.invalid) throw unsafeIncomingMarker(id, 'la cadena de fusiones es circular o no válida');
        return resolution.target;
    };
    // Only explicitly referenced chains are checked. An unrelated corrupt
    // legacy registry must not block an ordinary incoming employee update.
    const terminals = new Map([...requested.keys()].map(id => [id, terminal(id)]));
    let projected = employees.slice();
    const materialized = (id, sourceId) => {
        const matches = projected.filter(employee => idOf(employee?.id) === id);
        if (!matches.some(employee => !Number.isFinite(employee.deletedAt))) return null;
        if (matches.length > 1) throw unsafeIncomingMarker(sourceId, 'hay identificadores locales de empleados repetidos');
        const employee = matches[0];
        if (employee.id !== id) throw unsafeIncomingMarker(sourceId, 'la identidad local no coincide con la fusión recibida');
        return employee;
    };
    const requireMaster = (id, target) => {
        if (!target || incomingDeleted.has(target) || !materialized(target, id)) {
            throw unsafeIncomingMarker(id, 'el empleado que debe conservar los datos todavía no está disponible en el dispositivo');
        }
    };
    // A pre-existing registry chain can acquire a different target without
    // its live local source having an explicit marker in this delivery. Do
    // not update that chain (or delete its terminal) behind the source's back.
    for (const employee of employees) {
        if (!employee || Number.isFinite(employee.deletedAt)) continue;
        const id = idOf(employee.id);
        if (!id || requested.has(id) || !isMergedAway(id, currentRegistry)) continue;
        const resolved = resolveEmployeeMergeChain(id, graph);
        if (resolved.sources.some(source => requested.has(source)) || incomingDeleted.has(resolved.target)) {
            if (resolved.invalid) throw unsafeIncomingMarker(id, 'la cadena de fusiones es circular o no válida');
            requireMaster(id, resolved.target);
            throw unsafeIncomingMarker(id, 'la copia local vinculada a esta cadena todavía no se ha incorporado a su empleado');
        }
    }
    const actions = [], protectedSources = new Map();
    for (const { id, into, at } of markers) {
        const updates = [];
        if (projectEmployeeMerge(registry, id, into, at, bounded)) updates.push(into);
        bounded = true;
        const final = terminals.get(id);
        const source = materialized(id, id);
        if (source) {
            requireMaster(id, final);
            protectedSources.set(id, final);
        }
        // Preserve the old ordered union when the intermediate master exists.
        // If it is absent, a proven terminal already in local state is safe
        // instead of leaving this duplicate behind a durable registry marker.
        const partial = resolveEmployeeMergeChain(id, registry);
        let target = partial.invalid ? final : partial.target || into;
        if (source) {
            // A prior registry path can be rewritten by a later marker in this
            // same delivery. Its obsolete terminal must not receive the loan.
            const targetPath = resolveEmployeeMergeChain(target, graph);
            if (targetPath.invalid || (targetPath.target || target) !== final || !materialized(target, id)) target = final;
        }
        // Historical tombstones need no absorption. In particular a source
        // already deleted in local state must not resurrect its old ledger.
        const toMerge = source;
        const master = source ? materialized(target, id) : null;
        const absorb = !!toMerge && !!master && target !== id;
        // If we bypass an absent/deleted/obsolete intermediate, the marker
        // being exposed must already name the actual target. A later marker
        // that completes the full graph may not be committed yet.
        if (absorb && isMergedAway(id, registry) && resolveEmployeeMergeChain(id, registry).target !== target) {
            if (projectEmployeeMerge(registry, id, target, at, bounded)) updates.push(target);
        }
        // No-op historical markers are already confirmed facts, not registry
        // writes. Skip them without retaining or rereading cumulative copies.
        if (updates.length || absorb) actions.push({ id, target, final, absorb, at, updates });
        if (absorb) {
            const projectedMaster = { ...master };
            for (const field of ['loans','advances','bonuses','deductions']) projectedMaster[field] = unionById(master[field], toMerge[field]);
            assertFinancialRecordsRetained(master, projectedMaster, target);
            assertFinancialRecordsRetained(toMerge, projectedMaster, target);
            projected = projected.map(employee => employee === master ? projectedMaster : employee)
                .filter(employee => employee.id !== id);
        }
    }
    // A capped registry must not silently retain a different target than the
    // one the plan used, e.g. when an intermediate edge was evicted.
    for (const [id, final] of protectedSources) {
        const durable = resolveEmployeeMergeChain(id, registry);
        if (durable.invalid || (durable.target && durable.target !== final)) {
            throw unsafeIncomingMarker(id, 'el registro no conserva la cadena de fusiones completa');
        }
        if (materialized(id, id)) throw unsafeIncomingMarker(id, 'la copia local no se pudo incorporar a su empleado');
    }
    const filtered = [], reenqueue = [];
    for (const record of incoming) {
        if (Number.isFinite(record?.deletedAt) || !isMergedAway(record?.id, registry)) { filtered.push(record); continue; }
        // The cloud still carries an already merged copy. Requeue only after
        // we know the complete snapshot can be applied safely.
        const id = idOf(record?.id);
        const final = terminal(id);
        const into = resolveEmployeeMergeChain(id, registry);
        if (into.invalid || into.target !== final) throw unsafeIncomingMarker(id, 'la cadena de fusiones no coincide con el registro');
        if (materialized(id, id)) {
            requireMaster(id, final);
            throw unsafeIncomingMarker(id, 'la copia local todavía no se ha incorporado a su empleado');
        }
        if (into.target) {
            if (uncertainIncomingMergeIds.size) throw uncertain(id);
            reenqueue.push({ id, into: into.target });
        }
    }
    return { employees: projected, markers: actions, incoming: filtered, reenqueue };
}
