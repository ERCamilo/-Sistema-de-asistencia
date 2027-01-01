import { indexPayrollBatchClosures, payrollOwner, reviewPayrollPayments } from './PayrollPaymentReview.js';
/** Read-only diagnostics. Financial snapshots and embedded plans are never rewritten. */
import { recoveredClosureSources } from './ProjectFinancialRecovery.js';
import { isPayrollAdjustmentInstallmentPlan } from '../payroll/PayrollAdjustmentInstallmentPlan.js';

const id = value => String(value ?? '').trim();
const list = value => Array.isArray(value) ? value.filter(record => record && typeof record === 'object') : [];
export function diagnoseExtendedProjectData(data = {}, projects = []) {
    const known = new Set(list(projects).map(project => id(project.id)).filter(Boolean));
    const employees = list(data.employees);
    const employeeIds = new Set(employees.map(employee => id(employee.id)).filter(Boolean));
    const issues = [];
    const recovered = recoveredClosureSources(data.payrollClosures);
    const batches = reviewPayrollPayments(employees, known, indexPayrollBatchClosures(data.payrollClosures, recovered));
    const closures = new Map(list(data.payrollClosures).map(closure => [id(closure.id), closure]));
    const ownershipReason = record => !id(record.projectId) ? 'Sin obra asignada'
        : !known.has(id(record.projectId)) ? 'La obra de origen no está disponible' : '';
    const add = (kind, key, label, reason, projectId) =>
        issues.push({ kind, key: String(key), label, reason, projectId: id(projectId) });
    for (const [index, closure] of list(data.payrollClosures).entries()) {
        if (recovered.has(id(closure.id))) continue;
        const reason = ownershipReason(closure);
        const deletedEmployees = list(closure.rows).map(row => id(row.employeeId))
            .filter(employeeId => employeeId && !employeeIds.has(employeeId));
        if (reason || (deletedEmployees.length && !closure.recovery?.historicalOnly)) {
            add('closures', closure.id || index,
                [closure.periodStart, closure.periodEnd].filter(Boolean).join(' — ') || 'Cierre de nómina',
                reason || 'El empleado original ya no está disponible; se conserva el cierre histórico',
                closure.projectId);
            // A valid closed work retains its own financial history. Missing
            // roster rows are informational, not a reason to migrate it.
            if (!reason) issues[issues.length - 1].informational = true;
        }
    }
    for (const [index, config] of list(data.projectPayrollConfigs).entries()) {
        const reason = ownershipReason(config);
        if (reason) add('configs', config.projectId || index, 'Configuración de nómina', reason, config.projectId);
    }
    for (const employee of employees) {
        for (const kind of ['bonuses', 'deductions']) {
            for (const [index, plan] of list(employee[kind]).entries()) {
                if (!isPayrollAdjustmentInstallmentPlan(plan)) continue;
                let reason = ownershipReason(plan);
                if (!reason && id(plan.projectId) !== id(employee.projectId)) reason = 'La obra del plan no coincide con la del empleado';
                if (id(plan.employeeId) && id(plan.employeeId) !== id(employee.id)) reason = 'El empleado del plan no coincide con su registro';
                const historicalReasons = new Set();
                const disputed = [];
                for (const movement of list(plan.history)) {
                    if (movement.source !== 'payroll' && !id(movement.payrollClosureId)) continue;
                    const closure = closures.get(id(movement.payrollClosureId));
                    if (!id(movement.payrollClosureId)) historicalReasons.add('Un movimiento de nómina no identifica su cierre');
                    else if (!closure) historicalReasons.add('Un cierre del historial no está disponible localmente; comprueba la sincronización o el respaldo');
                    else if (closure.status === 'voided' && !movement.voided && !movement.voidedAt
                        && movement.action === 'applied') {
                        const details = kind === 'deductions' ? 'deductionDetails' : 'bonusDetails';
                        const matches = list(closure.rows).filter(r => id(employee.id) && id(r.employeeId) === id(employee.id))
                            .flatMap(r => list(r[details])).filter(d => id(plan.id) && id(d.planId) === id(plan.id)
                                && id(movement.sequence) && id(d.sequence) === id(movement.sequence));
                        disputed.push({
                            period: [closure.periodStart, closure.periodEnd].filter(Boolean).join(' — '),
                            amount: id(movement.amount),
                            recorded: matches.length === 1 ? id(matches[0].amount) : ''
                        });
                        historicalReasons.add('Hay una cuota aplicada en un cierre anulado');
                    }
                    else if (id(closure.projectId) !== id(plan.projectId)) historicalReasons.add('La obra de un cierre del historial no coincide con la del plan');
                }
                const ownershipProblem = Boolean(reason);
                reason = [reason, ...historicalReasons].filter(Boolean).join('. ');
                if (reason) {
                    add('plans', id(employee.id) + ':' + kind + ':' + (plan.id || index),
                        [employee.number, employee.name, plan.name || (kind === 'bonuses' ? 'Bonificación' : 'Deducción')].filter(Boolean).join(' · '),
                        reason, plan.projectId);
                    issues[issues.length - 1].planSelection = { employeeId: id(employee.id), kind, planId: id(plan.id) };
                    // Solo historial (p. ej. un cierre que llega sincronizando): se
                    // informa, pero no es una asignación pendiente.
                    if (disputed.length) issues[issues.length - 1].disputed = disputed;
                    if (!ownershipProblem && !disputed.length) issues[issues.length - 1].informational = true;
                }
            }
        }
    }
    // Payroll payments retain their historical work; never infer it from the employee's current work.
    for (const employee of employees) {
        for (const loan of list(employee.loans)) {
            for (const [index, payment] of list(loan.payments).entries()) {
                const batch = batches.forPayment(employee.id, loan.id, payment.id);
                if (payment.source !== 'payroll' && !payment.payrollProjectId && !payment.payrollBatchId
                    && !payment.payrollClosureId && !payment.payrollBatchSnapshot && !batch) continue;
                const projectId = payrollOwner(payment);
                if (known.has(projectId)) continue;
                add('payments', id(employee.id) + ':' + id(loan.id) + ':' + (payment.id || index),
                    [employee.number, employee.name, payment.date || 'Pago de préstamo'].filter(Boolean).join(' · '),
                    projectId ? 'La obra original del pago no está disponible' : 'El pago de nómina no identifica su obra',
                    projectId);
                const issue = issues[issues.length - 1];
                if (batch) {
                    const {closureId, ...summary} = batch;
                    issue.batchReview = summary;
                    issue.paymentClosureMissing = !closureId;
                }
                issue.paymentEmployeeId = id(employee.id);
                issue.paymentAmount = id(payment.amount);
                issue.paymentPeriod = [payment.payrollPeriodStart, payment.payrollPeriodEnd].filter(Boolean).join(' — ');
                if (!batch) issue.paymentClosureMissing = !closures.has(id(payment.payrollClosureId));
            }
        }
    }
    const cashProjects = new Set(list(data.pettyCash?.projects).map(record => id(record.id)));
    const periods = new Map(list(data.pettyCash?.periods).map(record => [id(record.id), record]));
    for (const [key, period] of periods) {
        if (!cashProjects.has(id(period.projectId))) add('cashLinks', 'period:' + key,
            period.name || 'Período de caja chica', 'La caja del período no está disponible localmente', '');
    }
    for (const [index, movement] of list(data.pettyCash?.movements).entries()) {
        const period = periods.get(id(movement.periodId));
        const reason = !period ? 'El período del movimiento no está disponible localmente'
            : id(movement.projectId) !== id(period.projectId) ? 'La caja del movimiento no coincide con la de su período' : '';
        if (reason) add('cashLinks', 'movement:' + (movement.id || index), movement.description || movement.date || 'Movimiento de caja chica', reason, '');
    }
    const attendance = Array.isArray(data.attendance)
        ? data.attendance.map((record, index) => [String(record?.key || index), record])
        : Object.entries(data.attendance || {});
    for (const [key, record] of attendance) {
        if (!record || typeof record !== 'object') continue;
        // Con obra válida es historial conservado; solo sin obra es pendiente.
        if (!employeeIds.has(id(record.employeeId)) && ownershipReason(record)) add('attendance', key,
            record.date || 'Asistencia sin fecha',
            id(record.employeeId) ? 'El empleado no está disponible' : 'El registro no identifica al empleado',
            record.projectId);
    }
    return issues;
}
