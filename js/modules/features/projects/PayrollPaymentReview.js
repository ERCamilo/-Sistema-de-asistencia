// Review each settlement once. Never derive historical ownership from today's roster.
const key = value => String(value ?? '').trim();
const list = items => Array.isArray(items) ? items : [];
const cents = (value, allowZero = false) => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return NaN;
    const n = Number(value);
    const rounded = Math.round(n * 100);
    return Number.isSafeInteger(rounded) && (allowZero ? rounded >= 0 : rounded > 0) && Math.abs(n * 100 - rounded) < 1e-6 ? rounded : NaN;
};

const hasAmount = (row, field) => row != null && Object.hasOwn(row, field);
function addAmount(map, id, amount) {
    if (!id || !Number.isSafeInteger(amount)) return false;
    const sum = (map.get(id) || 0) + amount;
    if (!Number.isSafeInteger(sum)) return false;
    if (sum) map.set(id, sum);
    return true;
}
function sameAmounts(expected, actual) {
    return expected.size === actual.size && [...expected].every(([id, amount]) => actual.get(id) === amount);
}

// Historical snapshots can lack a breakdown. Verify every available amount
// without inferring a missing amount from today's loans or employee roster.
function reviewAmounts(rows, fields, byEmployee, byLoan) {
    const expected = new Map();
    const detailed = new Map();
    const records = list(rows);
    const employeeEvidence = records.some(row => hasAmount(row, fields.amount));
    if (employeeEvidence) {
        for (const row of records) {
            if (!addAmount(expected, key(row?.[fields.id]), cents(row?.[fields.amount], true))) {
                return { problem: 'El desglose de importes por empleado es incompleto o inválido.' };
            }
        }
        if (!sameAmounts(expected, byEmployee)) return { problem: 'Los importes por empleado no coinciden.' };
    }
    if (fields.details) {
        for (const row of records) {
            const details = list(row?.[fields.details]);
            if (!details.some(detail => hasAmount(detail, 'selectedAmount'))) continue;
            const employeeId = key(row?.[fields.id]);
            if (!employeeId) return { problem: 'El desglose de importes por préstamo no identifica al empleado.' };
            if (!detailed.has(employeeId)) detailed.set(employeeId, new Map());
            for (const detail of details) {
                if (!addAmount(detailed.get(employeeId), key(detail?.loanId), cents(detail?.selectedAmount, true))) {
                    return { problem: 'El desglose de importes por préstamo es incompleto o inválido.' };
                }
            }
        }
        for (const [employeeId, amounts] of detailed) {
            if (!sameAmounts(amounts, byLoan.get(employeeId) || new Map())) {
                return { problem: 'Los importes por préstamo no coinciden.' };
            }
        }
    }
    return { employeeEvidence, detailed: new Set(detailed.keys()) };
}

export function payrollOwner(payment) {
    return key(payment.payrollProjectId) || key(payment.payrollBatchSnapshot?.projectId);
}

export function needsPaymentRecovery(payment, known) {
    const payroll = payment.source === 'payroll' || payment.payrollProjectId || payment.payrollBatchId;
    return !known.has(payroll ? payrollOwner(payment) : key(payment.projectId));
}

function validPeriodDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function review(entries, known, resolution) {
    const owners = new Set(), ids = new Map(), employees = new Set();
    const starts = new Set(), ends = new Set();
    const counts = new Set(), totals = new Set(), people = new Set(), headers = [];
    const byEmployee = new Map(), byLoan = new Map(), amountSources = [];
    let unassigned = 0, amount = 0, problem = resolution.problem, employeeEvidence = false;
    const detailedEmployees = new Set();
    function addPeriod(start, end) {
        if (key(start)) starts.add(key(start));
        if (key(end)) ends.add(key(end));
    }
    for (const { employee, loan, payment: p } of entries) {
        const header = p.payrollBatchSnapshot;
        const pid = key(p.id);
        if (!pid || ids.has(pid) || !key(employee.id) || !key(loan.id)) problem ||= 'Hay abonos repetidos o sin identificar.';
        if (p.voided || p.voidedAt || header?.voided) problem ||= 'El lote contiene anulaciones.';
        if ((key(p.employeeId) && key(p.employeeId) !== key(employee.id))
            || (key(p.loanId) && key(p.loanId) !== key(loan.id))) {
            problem ||= 'El abono identifica a otro empleado o préstamo.';
        }
        const employeeId = key(employee.id), loanId = key(loan.id), value = cents(p.amount);
        ids.set(pid, {employeeId, loanId});
        employees.add(employeeId);
        amount += value;
        if (!byLoan.has(employeeId)) byLoan.set(employeeId, new Map());
        if (!addAmount(byEmployee, employeeId, value) || !addAmount(byLoan.get(employeeId), loanId, value)) {
            problem ||= 'El lote contiene un importe de abono inválido.';
        }
        const owner = payrollOwner(p);
        if (!known.has(owner)) unassigned++;
        for (const value of [p.payrollProjectId, header?.projectId, p.projectId]) {
            if (known.has(key(value))) owners.add(key(value));
        }
        addPeriod(p.payrollPeriodStart, p.payrollPeriodEnd);
        if (header) addPeriod(header.periodStart, header.periodEnd);
        if (p.payrollExpectedPaymentCount != null) counts.add(Number(p.payrollExpectedPaymentCount));
        for (const value of [p.payrollBatchTotal, header?.total]) if (value != null) totals.add(cents(value));
        for (const value of [p.payrollBatchEmployeeCount, header?.employeeCount]) if (value != null) people.add(Number(value));
        if (header) {
            amountSources.push({rows: header.employees, fields: {id: 'employeeId', amount: 'paymentAmount'}});
            amountSources.push({rows: header.previewRows, fields: {id: '_employeeId', amount: '_loans', details: '_loanDetails'}});
            if (header.id && key(header.id) !== key(p.payrollBatchId)) problem ||= 'El identificador del lote no coincide.';
            if (Array.isArray(header.paymentRefs)) {
                headers.push(header.paymentRefs);
                counts.add(header.paymentRefs.length);
            }
        }
    }
    for (const closure of resolution.evidence) {
        if (closure.status !== 'closed') problem ||= 'El cierre del lote no está confirmado o fue anulado.';
        const owner = key(closure.projectId);
        if (known.has(owner)) owners.add(owner);
        addPeriod(closure.periodStart, closure.periodEnd);
        headers.push(list(closure.paymentRefs));
        amountSources.push({rows: closure.rows, fields: {id: 'employeeId', amount: 'loans', details: 'loanDetails'}});
    }
    if (starts.size > 1 || ends.size > 1 || [...starts, ...ends].some(value => !validPeriodDate(value))
        || (starts.size && ends.size && [...starts][0] > [...ends][0])) {
        problem ||= 'El lote tiene un período de nómina contradictorio o inválido.';
    }
    for (const refs of headers) {
        if (refs.length !== ids.size || new Set(refs.map(r => key(r?.paymentId))).size !== ids.size || refs.some(r => {
            const linked = ids.get(key(r?.paymentId));
            return !linked || linked.employeeId !== key(r?.employeeId) || linked.loanId !== key(r?.loanId);
        })) problem ||= 'Las referencias del lote no coinciden con los préstamos.';
    }
    for (const {rows, fields} of amountSources) {
        const result = reviewAmounts(rows, fields, byEmployee, byLoan);
        if (result.problem) problem ||= result.problem;
        else {
            employeeEvidence ||= result.employeeEvidence;
            for (const employeeId of result.detailed) detailedEmployees.add(employeeId);
        }
    }
    if (owners.size > 1) problem ||= 'El lote tiene obras contradictorias.';
    if (counts.size !== 1 || !counts.has(entries.length)) problem ||= 'No se pudo confirmar el número de abonos.';
    if (people.size && (people.size !== 1 || !people.has(employees.size))) problem ||= 'No coincide el número de empleados.';
    if (!Number.isSafeInteger(amount) || totals.size !== 1 || !totals.has(amount)) problem ||= 'No se pudo confirmar el importe total.';
    return { count: entries.length, expected: counts.size === 1 && Number.isSafeInteger([...counts][0]) ? [...counts][0] : null,
        unassigned, projectId: owners.size === 1 ? [...owners][0] : '', problem,
        closureId: key(resolution.closure?.id),
        amountEvidence: [...byEmployee.keys()].every(id => detailedEmployees.has(id)) && byEmployee.size ? 'loan'
            : employeeEvidence ? 'employee' : 'total' };
}

// Index both the redundant batch ID and the explicit current/historical
// closure references. Excluded originals remain evidence, not a second identity.
export function indexPayrollBatchClosures(closures, excluded = new Set()) {
    const byBatch = new Map(), byReference = new Map(), allById = new Map();
    const add = (map, id, closure) => {
        if (!id) return;
        if (!map.has(id)) map.set(id, new Set());
        map.get(id).add(closure);
    };
    for (const closure of list(closures)) {
        const closureId = key(closure?.id);
        add(allById, closureId, closure);
        if (excluded.has(closureId)) continue;
        add(byBatch, key(closure?.loanSettlementBatchId), closure);
        add(byReference, closureId, closure);
        add(byReference, key(closure?.recovery?.sourceId), closure);
    }
    // The canonical copy may lack a redundant ID present on its source.
    for (const source of list(closures)) {
        const sourceId = key(source?.id);
        if (!excluded.has(sourceId)) continue;
        for (const recovered of byReference.get(sourceId) || []) {
            add(byBatch, key(source?.loanSettlementBatchId), recovered);
        }
    }
    return { byBatch, byReference, allById };
}

function resolveClosure(batch, entries, index) {
    const references = new Set(entries.flatMap(({payment}) =>
        [payment.payrollClosureId, payment.payrollBatchSnapshot?.closureId].map(key).filter(Boolean)));
    const candidates = new Set(index?.byBatch.get(batch) || []);
    for (const ref of references) {
        for (const candidate of index?.byReference.get(ref) || []) candidates.add(candidate);
    }
    const conflict = problem => ({closure:null,evidence:[],problem});
    if (candidates.size > 1) return conflict('El lote está asociado a más de un cierre.');
    if (!candidates.size) {
        return {closure:null,evidence:[],problem:references.size > 1 ? 'El lote apunta a cierres contradictorios.' : ''};
    }
    const [closure] = candidates;
    if (!key(closure.id)) return conflict('El cierre del lote no tiene un identificador válido.');
    if ([...references].some(ref => !index.byReference.get(ref)?.has(closure))) {
        return conflict('El lote apunta a otro cierre o falta una referencia del cierre.');
    }
    const original = [...(index.allById.get(key(closure.recovery?.sourceId)) || [])].filter(source => source !== closure);
    if (original.length > 1) return conflict('El lote tiene más de un cierre original.');
    const evidence = [closure, ...original];
    if (evidence.some(source => key(source.loanSettlementBatchId) && key(source.loanSettlementBatchId) !== batch)) {
        return conflict('El cierre histórico pertenece a otro lote de abonos.');
    }
    return {closure,evidence,problem:''};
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
    return new Map([...batches].map(([batch, entries]) => {
        return [batch, review(entries, known, resolveClosure(batch, entries, batchClosures))];
    }));
}
