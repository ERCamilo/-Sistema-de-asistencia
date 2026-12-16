// Review each settlement once. Never derive historical ownership from today's roster.
const key = value => String(value ?? '').trim();
const list = items => Array.isArray(items) ? items : [];
const cents = value => {
    const n = Number(value);
    const rounded = Math.round(n * 100);
    return Number.isSafeInteger(rounded) && rounded > 0 && Math.abs(n * 100 - rounded) < 1e-6 ? rounded : NaN;
};

export function payrollOwner(payment) {
    return key(payment.payrollProjectId) || key(payment.payrollBatchSnapshot?.projectId);
}

export function needsPaymentRecovery(payment, known) {
    const payroll = payment.source === 'payroll' || payment.payrollProjectId || payment.payrollBatchId;
    return !known.has(payroll ? payrollOwner(payment) : key(payment.projectId));
}

function review(entries, known, closure) {
    const owners = new Set(), ids = new Map(), employees = new Set(), closures = new Set();
    const counts = new Set(), totals = new Set(), people = new Set(), headers = [];
    let unassigned = 0, amount = 0, problem = '';
    for (const { employee, loan, payment: p } of entries) {
        const header = p.payrollBatchSnapshot;
        const pid = key(p.id);
        if (!pid || ids.has(pid) || !key(employee.id) || !key(loan.id)) problem ||= 'Hay abonos repetidos o sin identificar.';
        if (p.voided || p.voidedAt || header?.voided) problem ||= 'El lote contiene anulaciones.';
        if ((key(p.employeeId) && key(p.employeeId) !== key(employee.id))
            || (key(p.loanId) && key(p.loanId) !== key(loan.id))) {
            problem ||= 'El abono identifica a otro empleado o préstamo.';
        }
        ids.set(pid, {employeeId:key(employee.id),loanId:key(loan.id)});
        employees.add(key(employee.id));
        amount += cents(p.amount);
        const owner = payrollOwner(p);
        if (!known.has(owner)) unassigned++;
        for (const value of [p.payrollProjectId, header?.projectId, p.projectId]) {
            if (known.has(key(value))) owners.add(key(value));
        }
        for (const value of [p.payrollClosureId, header?.closureId]) if (key(value)) closures.add(key(value));
        if (p.payrollExpectedPaymentCount != null) counts.add(Number(p.payrollExpectedPaymentCount));
        for (const value of [p.payrollBatchTotal, header?.total]) if (value != null) totals.add(cents(value));
        for (const value of [p.payrollBatchEmployeeCount, header?.employeeCount]) if (value != null) people.add(Number(value));
        if (header) {
            if (header.id && key(header.id) !== key(p.payrollBatchId)) problem ||= 'El identificador del lote no coincide.';
            if (Array.isArray(header.paymentRefs)) {
                headers.push(header.paymentRefs);
                counts.add(header.paymentRefs.length);
            }
        }
    }
    if (closure) {
        headers.push(list(closure.paymentRefs));
        for (const ref of closures) {
            if (ref !== key(closure.id) && ref !== key(closure.recovery?.sourceId)) {
                problem ||= 'El lote apunta a otro cierre.';
            }
        }
    }
    for (const refs of headers) {
        if (refs.length !== ids.size || new Set(refs.map(r => key(r?.paymentId))).size !== ids.size || refs.some(r => {
            const linked = ids.get(key(r?.paymentId));
            return !linked || linked.employeeId !== key(r?.employeeId) || linked.loanId !== key(r?.loanId);
        })) problem ||= 'Las referencias del lote no coinciden con los préstamos.';
    }
    if (owners.size > 1 || closures.size > 1) problem ||= 'El lote tiene obras o cierres contradictorios.';
    if (counts.size !== 1 || !counts.has(entries.length)) problem ||= 'No se pudo confirmar el número de abonos.';
    if (people.size && (people.size !== 1 || !people.has(employees.size))) problem ||= 'No coincide el número de empleados.';
    if (!Number.isSafeInteger(amount) || totals.size !== 1 || !totals.has(amount)) problem ||= 'No se pudo confirmar el importe total.';
    return { count: entries.length, expected: counts.size === 1 && Number.isSafeInteger([...counts][0]) ? [...counts][0] : null,
        unassigned, projectId: owners.size === 1 ? [...owners][0] : '', problem };
}

export function reviewPayrollPayments(employees, known, batchClosures) {
    const batches = new Map();
    for (const employee of list(employees)) for (const loan of list(employee?.loans)) {
        for (const payment of list(loan?.payments)) {
            const batch = key(payment?.payrollBatchId);
            if (!batch) continue;
            if (!batches.has(batch)) batches.set(batch, []);
            batches.get(batch).push({employee, loan, payment});
        }
    }
    return new Map([...batches].map(([batch, entries]) => [batch, review(entries, known, batchClosures?.get(batch)?.[0])]));
}
