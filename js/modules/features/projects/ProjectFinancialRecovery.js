import { needsPaymentRecovery, reviewPayrollPayments } from './PayrollPaymentReview.js';
import { buildPayrollClosureId, validatePayrollClosureForScopedWrite } from '../payroll/PayrollClosure.js';

const id = value => String(value ?? '').trim();
const list = value => Array.isArray(value) ? value : [];
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const referenceKeys = new Set(['payrollClosureId', 'payrollSupersedesClosureId', 'closureId', 'supersedesClosureId']);

export function recoveredClosureSources(closures) {
    return new Set(list(closures).filter(c => c?.recovery?.sourceId && c.projectId)
        .map(c => id(c.recovery.sourceId)));
}

/** Explicit, pure recovery plan. Originals remain available; money is never recomputed. */
export function planFinancialRecovery({
    employees = [], projects = [], payrollClosures = [], projectPayrollConfigs = [],
    targetProjectId, employeeIds = [], timestamp = Date.now(), configurationSource = ''
}) {
    const target = id(targetProjectId);
    const known = new Set(projects.map(p => id(p.id)).filter(Boolean));
    if (!target || !projects.some(p => id(p.id) === target && p.status === 'active')) {
        throw new Error('La obra de destino no está disponible o no está activa.');
    }
    const selected = new Set(employeeIds.map(id));
    const orphan = value => !known.has(id(value));
    const employeeMap = new Map(employees.map(e => [id(e.id), e]));
    const closures = new Map(payrollClosures.map(c => [id(c.id), c]));
    const closureMap = new Map(), newClosures = [], visiting = new Set();
    const ensureEmployee = (employeeId, closureId = '') => {
        const employee = employeeMap.get(id(employeeId));
        if (!selected.has(id(employeeId)) || !employee || id(employee.projectId) !== target) {
            const person = employee?.name ? employee.name + ' (' + id(employeeId) + ')' : id(employeeId);
            const detail = !employee ? 'Este empleado no está disponible en los datos actuales.'
                : id(employee.projectId) !== target ? 'Este empleado no está asignado a la obra de destino.'
                : 'Este empleado no está incluido en la recuperación.';
            throw new Error('Incluye todos los empleados del cierre y asígnalos a esta obra para recuperar sus datos financieros. Revisa a "' + person + '"' + (closureId ? ' en el cierre "' + closureId + '"' : '') + '. ' + detail);
        }
    };
    // A retry must reuse the recovered identity, even when its source still exists.
    for (const closure of payrollClosures) {
        if (!closure?.recovery?.sourceId || id(closure.projectId) !== target) continue;
        const key = id(closure.recovery.sourceId);
        if (closureMap.has(key) && closureMap.get(key) !== closure.id) {
            throw new Error('Hay más de una recuperación para el mismo cierre.');
        }
        validatePayrollClosureForScopedWrite(closure, target);
        closureMap.set(key, closure.id);
    }
    function recoverClosure(source) {
        if (closureMap.has(id(source.id))) return closureMap.get(id(source.id));
        if (payrollClosures.some(c => id(c?.recovery?.sourceId) === id(source.id) && id(c.projectId) !== target)) {
            throw new Error('El cierre ya fue recuperado en otra obra. Revisa su origen.');
        }
        if (visiting.has(id(source.id))) throw new Error('Los cierres tienen referencias circulares.');
        visiting.add(id(source.id));
        if (!source.id || !list(source.rows).length) throw new Error('El cierre original está incompleto.');
        source.rows.forEach(row => ensureEmployee(row.employeeId, source.id));
        let predecessor = source.supersedesId || null;
        if (predecessor) {
            const previous = closures.get(id(predecessor));
            if (!previous) throw new Error('Falta un cierre anterior relacionado.');
            if (orphan(previous.projectId)) predecessor = recoverClosure(previous);
            else if (id(previous.projectId) !== target) throw new Error('Un cierre anterior pertenece a otra obra existente.');
        }
        const restored = { ...copy(source), schemaVersion: 3, projectId: target, supersedesId: predecessor, periodKey: source.periodStart + ':' + source.periodEnd };
        delete restored.identityKind;
        delete restored.ownershipToken;
        restored.fingerprint = JSON.stringify({
            projectId: target, periodStart: source.periodStart, periodEnd: source.periodEnd, rows: copy(source.rows)
        });
        restored.id = buildPayrollClosureId(restored.fingerprint, predecessor, target);
        restored.recovery = {
            sourceId: source.id, sourceProjectId: source.projectId ?? null,
            sourceFingerprint: source.fingerprint, recoveredAt: timestamp
        };
        validatePayrollClosureForScopedWrite(restored, target);
        const existing = closures.get(restored.id) || newClosures.find(c => c.id === restored.id);
        if (existing && existing.recovery?.sourceId !== source.id) {
            throw new Error('La obra ya contiene un cierre equivalente. Revisa ambos antes de unirlos.');
        }
        if (!existing) newClosures.push(restored);
        closureMap.set(id(source.id), restored.id);
        visiting.delete(id(source.id));
        return restored.id;
    }
    for (const closure of payrollClosures) {
        if (orphan(closure.projectId) && list(closure.rows).some(row => selected.has(id(row.employeeId)))) {
            recoverClosure(closure);
        }
    }
    // Original and restored closures represent one settlement. Only the restored
    // identity may be attached to a payment in the destination project.
    const batchClosures = new Map();
    for (const closure of [...payrollClosures, ...newClosures]) {
        const batchId = id(closure.loanSettlementBatchId);
        if (!batchId || closureMap.has(id(closure.id))) continue;
        if (!batchClosures.has(batchId)) batchClosures.set(batchId, []);
        batchClosures.get(batchId).push(closure);
    }
    const batches = reviewPayrollPayments(employees, known, batchClosures);
    function verifiedClosure(payment) {
        const candidates = batchClosures.get(id(payment.payrollBatchId)) || [];
        if (!candidates.length) return null;
        const [closure] = candidates;
        if (candidates.length !== 1 || !id(closure.id) || closure.status !== 'closed'
            || id(closure.projectId) !== target
            || (id(payment.payrollPeriodStart) && payment.payrollPeriodStart !== closure.periodStart)
            || (id(payment.payrollPeriodEnd) && payment.payrollPeriodEnd !== closure.periodEnd)) {
            throw new Error('El cierre del lote no identifica de forma única el abono. Revisa la nómina original.');
        }
        validatePayrollClosureForScopedWrite(closure, target);
        return closure.id;
    }
    function rewriteReferences(value, context = '', recovery) {
        if (Array.isArray(value)) return value.map(item => rewriteReferences(item, context, recovery));
        if (!value || typeof value !== 'object') return value;
        const result = {};
        for (const [key, child] of Object.entries(value)) {
            if (key === 'projectRecovery') { result[key] = copy(child); continue; }
            if (referenceKeys.has(key) && id(child)) {
                const closure = closures.get(id(child));
                if (!closureMap.has(id(child)) && (!closure || id(closure.projectId) !== target)) {
                    const recoveredElsewhere = payrollClosures.some(c => id(c?.recovery?.sourceId) === id(child) && id(c.projectId) !== target);
                    // An orphan payment is already a historical fact. Keep its identity/reference
                    // when the source closure is absent; never fabricate a closure or replay money.
                    if (!closure && !recoveredElsewhere && (recovery.allowMissing || recovery.historicalIds.has(id(child)))) {
                        recovery.missing.add(id(child));
                    } else {
                        const reason = recoveredElsewhere ? 'El cierre "' + id(child) + '" ya fue recuperado en otra obra.'
                            : !closure ? 'Falta un cierre relacionado: "' + id(child) + '".'
                            : 'El cierre "' + id(child) + '" pertenece a otra obra (' + id(closure.projectId) + ').';
                        throw new Error(reason + (context ? ' Revisa ' + context + '.' : '') + ' No se modificaron sus pagos.');
                    }
                }
                result[key] = closureMap.get(id(child)) || child;
            } else result[key] = rewriteReferences(child, context, recovery);
        }
        return result;
    }
    const changes = [], warnings = [];
    for (const original of employees) {
        if (!selected.has(id(original.id))) continue;
        ensureEmployee(original.id);
        const employee = copy(original);
        let changed = false;
        for (const kind of ['loans', 'advances', 'bonuses', 'deductions']) {
            if (!Array.isArray(original[kind])) continue;
            employee[kind] = original[kind].map(record => {
                if (!record || typeof record !== 'object') return record;
                // Existing works, including archived ones, are never migrated.
                if (!orphan(record.projectId) && id(record.projectId) !== target) return record;
                if (record.employeeId && id(record.employeeId) !== id(employee.id)) {
                    throw new Error('Un plan identifica a otro empleado. Revisa su origen.');
                }
                const missing = new Set();
                const recovery = { allowMissing: orphan(record.projectId),
                    historicalIds: new Set(list(record.projectRecovery?.missingClosureIds).map(id)), missing };
                let next = copy(record);
                if (orphan(record.projectId)) {
                    next.projectId = target;
                    next.projectRecovery = { originalProjectId: record.projectId ?? null, recoveredAt: timestamp };
                }
                // Preserve valid foreign payments; resolve only unscoped/missing ownership.
                if (Array.isArray(record.payments)) next.payments = record.payments.map(payment => {
                    const previous = payment.payrollProjectId || payment.projectId || payment.payrollBatchSnapshot?.projectId;
                    if (!orphan(previous) && id(previous) !== target) return copy(payment);
                    const batch = kind === 'loans' && batches.get(id(payment.payrollBatchId));
                    const repairOwner = needsPaymentRecovery(payment, known);
                    if ((repairOwner || orphan(previous)) && [payment.projectId, payment.payrollBatchSnapshot?.projectId]
                        .some(value => known.has(id(value)) && id(value) !== target)) {
                        throw new Error('El lote o pago tiene referencias a otra obra.');
                    }
                    if (batch && repairOwner) {
                        if (batch.problem) throw new Error('Revisa el lote de abonos. ' + batch.problem + ' Comprueba la nómina antes de reasignar.');
                        if (batch.projectId && batch.projectId !== target) {
                            throw new Error('El lote de abonos tiene referencias a otra obra. Revisa la nómina original antes de continuar.');
                        }
                    }
                    const patched = rewriteReferences(copy(payment), 'el pago "' + id(payment.id) + '" de "' + (employee.name || employee.id) + '" (' + employee.id + '), registro "' + id(record.id) + '"', { ...recovery, allowMissing: recovery.allowMissing || orphan(previous) || repairOwner });
                    if (batch && repairOwner) {
                        const closureId = verifiedClosure(patched);
                        if (closureId) {
                            for (const ref of [patched.payrollClosureId, patched.payrollBatchSnapshot?.closureId]) {
                                if (id(ref) && id(ref) !== id(closureId)) throw new Error('El lote apunta a otro cierre.');
                            }
                            patched.payrollClosureId = closureId;
                            if (patched.payrollBatchSnapshot) patched.payrollBatchSnapshot.closureId = closureId;
                        }
                    }
                    if (orphan(previous) || repairOwner || !same(patched, payment)) {
                        patched.projectRecovery = patched.projectRecovery || {
                            originalProjectId: previous ?? null, originalClosureId: payment.payrollClosureId ?? null,
                            originalBatchSnapshot: copy(payment.payrollBatchSnapshot) || null, recoveredAt: timestamp
                        };
                        if (repairOwner && kind === 'loans' && (payment.source === 'payroll' || batch)) {
                            patched.projectRecovery.paymentLink ||= {
                                employeeId: employee.id, loanId: record.id, paymentId: payment.id,
                                originalPayrollProjectId: payment.payrollProjectId ?? null,
                                originalPaymentProjectId: payment.projectId ?? null,
                                linkedAt: timestamp
                            };
                        }
                        patched.projectId = target;
                        if (payment.source === 'payroll' || 'payrollProjectId' in payment || payment.payrollClosureId || payment.payrollBatchId) {
                            patched.payrollProjectId = target;
                        }
                        if (patched.payrollBatchSnapshot) patched.payrollBatchSnapshot.projectId = target;
                        patched.updatedAt = timestamp;
                    }
                    return patched;
                });
                // Rewrite the plan and installment history, keeping the original history for audit.
                const payments = next.payments;
                delete next.payments;
                const rewritten = rewriteReferences(next, 'el registro "' + id(record.id) + '" de "' + (employee.name || employee.id) + '" (' + employee.id + ')', recovery);
                if (Array.isArray(record.payments)) rewritten.payments = payments;
                if (missing.size) {
                    rewritten.projectRecovery = rewritten.projectRecovery || {
                        originalProjectId: record.projectId ?? null, recoveredAt: timestamp
                    };
                    rewritten.projectRecovery.missingClosureIds = [...missing].sort();
                    for (const closureId of missing) warnings.push({
                        kind: 'MISSING_HISTORICAL_CLOSURE', closureId, employeeId: employee.id, recordId: record.id,
                        message: 'El cierre "' + closureId + '" de "' + (employee.name || employee.id)
                            + '" (' + employee.id + '), registro "' + id(record.id)
                            + '", no está disponible. Se conservan los abonos, importes y referencias originales; no se reconstruye el cierre.'
                    });
                } else if (rewritten.projectRecovery?.missingClosureIds) {
                    delete rewritten.projectRecovery.missingClosureIds;
                }
                if (!same(rewritten, record)) {
                    rewritten.projectRecovery = rewritten.projectRecovery || {
                        originalProjectId: record.projectId ?? null, recoveredAt: timestamp
                    };
                    if (record.history && !rewritten.projectRecovery.originalHistory) {
                        rewritten.projectRecovery.originalHistory = copy(record.history);
                    }
                    rewritten.updatedAt = timestamp;
                    changed = true;
                }
                return rewritten;
            });
        }
        if (changed) { employee.updatedAt = timestamp; changes.push(employee); }
    }
    const configs = [];
    if (configurationSource) {
        const source = projectPayrollConfigs.find(c => id(c.projectId) === id(configurationSource));
        if (!source || !orphan(source.projectId)) throw new Error('La configuración elegida ya no está disponible como huérfana.');
        const destination = projectPayrollConfigs.find(c => id(c.projectId) === target);
        if (destination && id(destination.projectRecovery?.originalProjectId) !== id(source.projectId)) {
            throw new Error('La obra ya tiene configuración de nómina. Se conserva la actual; revisa las reglas antes de sustituirla.');
        }
        if (!destination) configs.push({ ...copy(source), projectId: target, updatedAt: timestamp,
            projectRecovery: { originalProjectId: source.projectId ?? null, recoveredAt: timestamp } });
    }
    return { employees: changes, closures: newClosures, configs, closureMap, warnings };
}
