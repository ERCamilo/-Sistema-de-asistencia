import { buildLoanPaymentLineage, loanPaymentEntries } from '../loans/LoanPaymentLineage.js';
import {
    collectHistoricalPayrollFingerprint, readHistoricalPayrollFingerprint,
    collectHistoricalPayrollSelections, verifyHistoricalPayrollReferenceAmount, hasHistoricalPayrollRecovery,
    collectHistoricalPayrollCompactSummary, verifyHistoricalPayrollSummaryLines
} from '../payroll/PayrollHistoricalEvidence.js';

// Review each settlement once. Never derive historical ownership from today's roster.
const key = value => String(value ?? '').trim();
const list = items => Array.isArray(items) ? items : [];
const validId = value => (typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) && Boolean(key(value));
const optionalId = value => value == null || value === '' || validId(value);
const validRef = ref => ref && typeof ref === 'object' && !Array.isArray(ref)
    && [ref.employeeId, ref.loanId, ref.paymentId].every(validId);
const count = value => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return NaN;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : NaN;
};
const paymentKey = (employeeId, loanId, paymentId) => {
    const parts = [employeeId, loanId, paymentId].map(key);
    return parts.every(Boolean) ? JSON.stringify(parts) : '';
};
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
function reviewAmounts(rows, fields, byEmployee, byLoan, omittedSelections) {
    const expected = new Map();
    const detailed = new Map(), lines = new Map();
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
        // Legacy rows can omit details entirely; validate every available
        // selection using exactly the same semantics as settlement.
        const fail = reason => { throw new Error(reason); };
        const amount = value => {
            const n = cents(value, true);
            if (!Number.isSafeInteger(n)) fail('importe inválido');
            return n;
        };
        try {
            for (const row of records) {
                const details = list(row?.[fields.details]);
                if (!fields.complete && !details.some(detail => hasAmount(detail, 'selectedAmount')
                    || Array.isArray(detail?.selectedCharges))) continue;
                const employeeId = key(row?.[fields.id]);
                if (!employeeId) fail('empleado sin identificar');
                const amounts = collectHistoricalPayrollSelections([row], fields.amount, fields.id, fields.details,
                    'desglose por préstamo', lines, {amount, validId, fail, normalizeId: key, omittedSelections});
                if (!detailed.has(employeeId)) detailed.set(employeeId, new Map());
                for (const [tuple, value] of amounts) {
                    const [, loanId] = JSON.parse(tuple);
                    if (!addAmount(detailed.get(employeeId), loanId, value)) fail('importe inválido');
                }
            }
        } catch (error) {
            return { problem: 'El desglose de importes por préstamo es incompleto o inválido: ' + error.message };
        }
        for (const [employeeId, amounts] of detailed) {
            if (!sameAmounts(amounts, byLoan.get(employeeId) || new Map())) {
                return { problem: 'Los importes por préstamo no coinciden.' };
            }
        }
    }
    return { employeeEvidence, detailed: new Set(detailed.keys()), lines };
}

export function payrollOwner(payment) {
    return key(payment.payrollProjectId) || key(payment.payrollBatchSnapshot?.projectId);
}

export function needsPaymentRecovery(payment, known) {
    const payroll = payment.source === 'payroll' || payment.payrollProjectId || payment.payrollBatchId
        || payment.payrollPreviewFingerprintRef || payment.payrollBatchSnapshot || payment.payrollClosureId;
    return !known.has(payroll ? payrollOwner(payment) : key(payment.projectId));
}

function validPeriodDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function review(entries, known, resolution, lineage) {
    const owners = new Set(), ids = new Map(), employees = new Set();
    const starts = new Set(), ends = new Set();
    const counts = new Set(), totals = new Set(), people = new Set(), headers = [];
    const byEmployee = new Map(), byLoan = new Map(), paidLines = new Map(), amountSources = [];
    const compactSummaries = [], previewLines = new Map();
    let fingerprintLines = new Map(), historicalProjectId = '';
    let unassigned = 0, amount = 0, problem = resolution.problem, employeeEvidence = false;
    const detailedEmployees = new Set();
    function addPeriod(start, end) {
        if ([start, end].some(value => value != null && value !== '' && typeof value !== 'string')) {
            problem ||= 'El lote tiene un período de nómina inválido.';
        }
        if (key(start)) starts.add(key(start));
        if (key(end)) ends.add(key(end));
    }
    for (const { employee, loan, payment: p } of entries) {
        const header = p.payrollBatchSnapshot;
        const pid = key(p.id);
        if (p.source != null && p.source !== '' && p.source !== 'payroll') problem ||= 'El origen del abono no es de nómina.';
        if (![p.id, employee.id, loan.id].every(validId) || ids.has(pid)) problem ||= 'Hay abonos repetidos o sin identificar.';
        if (![p.employeeId, p.loanId, p.payrollBatchId, p.payrollClosureId, header?.id, header?.closureId,
            p.projectId, p.payrollProjectId, header?.projectId, loan.projectId].every(optionalId)) {
            problem ||= 'El abono contiene identificadores no válidos.';
        }
        const fingerprintRef = p.payrollPreviewFingerprintRef;
        // A compact reference is a claim, not a substitute for a real batch ID.
        // Reject contradictory or malformed claims before certifying recovery.
        if (fingerprintRef != null && fingerprintRef !== '' && (
            typeof fingerprintRef !== 'string' || !key(fingerprintRef)
            || key(fingerprintRef) !== key(p.payrollBatchId))) {
            problem ||= 'El abono contiene una referencia de huella de otro lote o no válida.';
        }
        if (header != null && (typeof header !== 'object' || Array.isArray(header))) {
            problem ||= 'La cabecera del lote no es válida.';
        }
        // An undone consolidation moves the paid amount to verified descendant
        // records. Count its historical root once, never the descendants twice.
        if (header?.voided) problem ||= 'El lote contiene anulaciones.';
        else if (p.voided === true && p.voidReason === 'consolidation-undone') {
            try {
                const root = lineage.find({employeeId: employee.id, loanId: loan.id, paymentId: p.id});
                const leaves = lineage.resolve(root);
                if (leaves.some(({payment}) => payment.voided || payment.voidedAt)) {
                    problem ||= 'El lote contiene anulaciones.';
                }
            } catch {
                problem ||= 'El linaje de los abonos del lote está incompleto o es contradictorio.';
            }
        } else if (p.voided || p.voidedAt) problem ||= 'El lote contiene anulaciones.';
        if ((key(p.employeeId) && key(p.employeeId) !== key(employee.id))
            || (key(p.loanId) && key(p.loanId) !== key(loan.id))) {
            problem ||= 'El abono identifica a otro empleado o préstamo.';
        }
        const employeeId = key(employee.id), loanId = key(loan.id), value = cents(p.amount);
        ids.set(pid, {employeeId, loanId, value});
        employees.add(employeeId);
        amount += value;
        if (!byLoan.has(employeeId)) byLoan.set(employeeId, new Map());
        if (!paidLines.has(employeeId)) paidLines.set(employeeId, []);
        paidLines.get(employeeId).push(value);
        if (!addAmount(byEmployee, employeeId, value) || !addAmount(byLoan.get(employeeId), loanId, value)) {
            problem ||= 'El lote contiene un importe de abono inválido.';
        }
        const owner = payrollOwner(p);
        if (!known.has(owner)) unassigned++;
        for (const value of [p.payrollProjectId, header?.projectId, p.projectId, loan.projectId]) {
            if (known.has(key(value))) owners.add(key(value));
        }
        addPeriod(p.payrollPeriodStart, p.payrollPeriodEnd);
        if (header) addPeriod(header.periodStart, header.periodEnd);
        if (p.payrollExpectedPaymentCount != null) counts.add(count(p.payrollExpectedPaymentCount));
        for (const value of [p.payrollBatchTotal, header?.total]) if (value != null) totals.add(cents(value));
        for (const value of [p.payrollBatchEmployeeCount, header?.employeeCount]) if (value != null) people.add(count(value));
        if (header) {
            compactSummaries.push(header);
            amountSources.push({header, rows: header.previewRows, fields: {id: '_employeeId', amount: '_loans', details: '_loanDetails'}});
            if (Object.hasOwn(header, 'paymentRefs')) {
                if (!Array.isArray(header.paymentRefs)) problem ||= 'Las referencias del lote no son válidas.';
                else {
                    headers.push(header.paymentRefs);
                    counts.add(header.paymentRefs.length);
                }
            }
        }
    }
    // A compact fingerprint is not just a deduplication token: canonical
    // writer fingerprints preserve individual historical deductions.
    const fail = reason => { throw new Error(reason); };
    try {
        const fingerprint = collectHistoricalPayrollFingerprint(entries.map(({payment}) => payment), null, fail);
        const data = readHistoricalPayrollFingerprint(fingerprint, fail);
        if (data) {
            addPeriod(data.periodStart, data.periodEnd);
            if (!optionalId(data.projectId)) fail('obra histórica inválida');
            historicalProjectId = key(data.projectId);
            if (historicalProjectId && !hasHistoricalPayrollRecovery(entries, resolution.batchId, fingerprint, historicalProjectId)) {
                // A canonical original worksite is ownership evidence, even
                // when other metadata has been lost. A recovered batch may
                // retain its original fingerprint only with a proven trail.
                if (known.has(historicalProjectId)) owners.add(historicalProjectId);
                if (entries.some(({payment}) => [payment.payrollProjectId, payment.projectId,
                    payment.payrollBatchSnapshot?.projectId].some(value => key(value) && key(value) !== historicalProjectId))) {
                    problem ||= 'La obra histórica de la huella contradice la propiedad del lote.';
                }
            }
            amountSources.unshift({fingerprint: true, rows: data.rows, fields: {
                id: 'employeeId', amount: 'loans', details: 'loanDetails', complete: true
            }});
        }
    } catch (error) {
        problem ||= 'El lote contiene huellas contradictorias o inválidas: ' + error.message;
    }
    for (const closure of resolution.evidence) {
        if (closure.status !== 'closed') problem ||= 'El cierre del lote no está confirmado o fue anulado.';
        const owner = key(closure.projectId);
        if (known.has(owner)) owners.add(owner);
        addPeriod(closure.periodStart, closure.periodEnd);
        if (hasAmount(closure.totals, 'loans')) totals.add(cents(closure.totals.loans, true));
        if (Object.hasOwn(closure, 'paymentRefs') && !Array.isArray(closure.paymentRefs)) {
            problem ||= 'Las referencias del cierre no son válidas.';
        } else if (list(closure.paymentRefs).length || resolution.batchId) {
            headers.push(list(closure.paymentRefs));
            counts.add(list(closure.paymentRefs).length);
        }
        amountSources.push({rows: closure.rows, fields: {id: 'employeeId', amount: 'loans', details: 'loanDetails'}});
    }
    if (starts.size > 1 || ends.size > 1 || [...starts, ...ends].some(value => !validPeriodDate(value))
        || (starts.size && ends.size && [...starts][0] > [...ends][0])) {
        problem ||= 'El lote tiene un período de nómina contradictorio o inválido.';
    }
    for (const refs of headers) {
        if (refs.length !== ids.size || refs.some(ref => !validRef(ref))
            || new Set(refs.map(r => key(r?.paymentId))).size !== ids.size || refs.some(r => {
            const linked = ids.get(key(r?.paymentId));
            if (!linked || linked.employeeId !== key(r?.employeeId) || linked.loanId !== key(r?.loanId)) return true;
            try {
                verifyHistoricalPayrollReferenceAmount(r, [linked.value], value => {
                    const n = cents(value, true);
                    if (!Number.isSafeInteger(n)) fail('importe inválido');
                    return n;
                }, fail);
                return false;
            } catch { return true; }
        })) problem ||= 'Las referencias del lote no coinciden con los préstamos.';
    }
    const omittedSelections = new Map();
    for (const {rows, fields, header, fingerprint} of amountSources) {
        const result = reviewAmounts(rows, fields, byEmployee, byLoan, omittedSelections);
        if (result.problem) problem ||= result.problem;
        else {
            employeeEvidence ||= result.employeeEvidence;
            if (header) previewLines.set(header, result.lines);
            if (fingerprint) fingerprintLines = result.lines;
            for (const employeeId of result.detailed) detailedEmployees.add(employeeId);
        }
    }
    // Read every compact loan line even without IDs or a canonical fingerprint.
    // Use the settlement validator's exact ordering and multiset rules.
    try {
        const summaryLines = new Map();
        const amount = value => {
            const n = cents(value, true);
            if (!Number.isSafeInteger(n)) fail('importe inválido');
            return n;
        };
        for (const header of compactSummaries) {
            const expected = collectHistoricalPayrollCompactSummary(header.employees,
                previewLines.get(header) || new Map(), fingerprintLines, summaryLines,
                {amount, validId, fail, normalizeId: key});
            if (expected) {
                if (!sameAmounts(expected, byEmployee)) fail('importe por empleado');
                employeeEvidence = true;
            }
        }
        verifyHistoricalPayrollSummaryLines(summaryLines, paidLines, fail);
    } catch (error) {
        problem ||= 'El resumen histórico de préstamos no coincide: ' + error.message;
    }
    if (owners.size > 1) problem ||= 'El lote tiene obras contradictorias.';
    // Legacy direct references predate the batch manifest. Their complete historical
    // employee breakdown can verify the amount even if no redundant count exists.
    const legacyDirect = resolution.closure && !resolution.batchId && employeeEvidence && entries.length > 0;
    if (counts.size ? counts.size !== 1 || !counts.has(entries.length) : !legacyDirect) {
        problem ||= 'No se pudo confirmar el número de abonos.';
    }
    if (people.size && (people.size !== 1 || !people.has(employees.size))) problem ||= 'No coincide el número de empleados.';
    if (!Number.isSafeInteger(amount) || (totals.size ? totals.size !== 1 || !totals.has(amount) : !(resolution.closure && employeeEvidence && counts.size === 1))) {
        problem ||= 'No se pudo confirmar el importe total.';
    }
    return { count: entries.length, expected: counts.size === 1 && Number.isSafeInteger([...counts][0]) ? [...counts][0] : null,
        unassigned, projectId: owners.size === 1 ? [...owners][0] : '', problem,
        closureId: key(resolution.closure?.id), historicalProjectId,
        amountEvidence: [...byEmployee.keys()].every(id => detailedEmployees.has(id)) && byEmployee.size ? 'loan'
            : employeeEvidence ? 'employee' : 'total' };
}

// Index both the redundant batch ID and the explicit current/historical
// closure references. Excluded originals remain evidence, not a second identity.
export function indexPayrollBatchClosures(closures, excluded = new Set()) {
    const byBatch = new Map(), byReference = new Map(), allById = new Map(), byPayment = new Map();
    const canonical = new Set();
    const add = (map, id, closure) => {
        if (!id) return;
        if (!map.has(id)) map.set(id, new Set());
        map.get(id).add(closure);
    };
    const indexRefs = (source, canonicalClosure) => {
        for (const ref of list(source?.paymentRefs)) {
            add(byPayment, paymentKey(ref?.employeeId, ref?.loanId, ref?.paymentId), canonicalClosure);
        }
    };
    for (const closure of list(closures)) {
        const closureId = key(closure?.id);
        add(allById, closureId, closure);
        if (excluded.has(closureId)) continue;
        canonical.add(closure);
        add(byBatch, key(closure?.loanSettlementBatchId), closure);
        add(byReference, closureId, closure);
        add(byReference, key(closure?.recovery?.sourceId), closure);
        indexRefs(closure, closure);
    }
    // The original remains evidence, even if the canonical copy lost a redundant key.
    for (const source of list(closures)) {
        const sourceId = key(source?.id);
        if (!excluded.has(sourceId)) continue;
        for (const recovered of byReference.get(sourceId) || []) {
            add(byBatch, key(source?.loanSettlementBatchId), recovered);
            indexRefs(source, recovered);
        }
    }
    return { byBatch, byReference, allById, byPayment, canonical };
}

function resolveClosure(group, index) {
    const references = new Set(group.entries.flatMap(({payment}) =>
        [payment.payrollClosureId, payment.payrollBatchSnapshot?.closureId].map(key).filter(Boolean)));
    const conflict = problem => ({closure:null,evidence:[],problem});
    if (group.batchIds.size > 1) return conflict('El lote contiene identificadores contradictorios.');
    const [batchId] = group.batchIds;
    if (group.closures.size > 1) return conflict('El lote está asociado a más de un cierre.');
    if (!group.closures.size) {
        return {closure:null,evidence:[],batchId,problem:references.size > 1 ? 'El lote apunta a cierres contradictorios.' : ''};
    }
    const [closure] = group.closures;
    if (!key(closure.id)) return conflict('El cierre del lote no tiene un identificador válido.');
    if ([...references].some(ref => !index.byReference.get(ref)?.has(closure))) {
        return conflict('El lote apunta a otro cierre o falta una referencia del cierre.');
    }
    const original = [...(index.allById.get(key(closure.recovery?.sourceId)) || [])].filter(source => source !== closure);
    if (original.length > 1) return conflict('El lote tiene más de un cierre original.');
    return {closure,evidence:[closure, ...original],batchId,problem:''};
}

export function reviewPayrollPayments(employees, known, batchClosures = indexPayrollBatchClosures([])) {
    // Connected components join only explicit identities (batch, canonical closure,
    // exact employee/loan/payment tuple). Never infer a link by amount or date.
    const entries = loanPaymentEntries(employees);
    // During worksite recovery the employee has already been assigned to the
    // destination, while the historical loans and payments still belong to the
    // original worksite. Use the employee's exact identity, not their current
    // roster worksite, when checking the historical payment lineage. All actual
    // loan/payment ownership, closure and amount checks remain in the validator.
    const lineage = buildLoanPaymentLineage(entries.map(entry => ({
        ...entry, employee: { id: entry.employee.id }
    })));
    const nodes = new Map();
    const node = (type, id) => JSON.stringify([type, id]);
    function root(tag) {
        if (!nodes.has(tag)) nodes.set(tag, tag);
        let parent = nodes.get(tag);
        while (parent !== nodes.get(parent)) parent = nodes.get(parent);
        let cursor = tag;
        while (nodes.get(cursor) !== parent) {
            const next = nodes.get(cursor);
            nodes.set(cursor, parent);
            cursor = next;
        }
        return parent;
    }
    function join(tags) {
        if (!tags.length) return;
        const first = root(tags[0]);
        for (const tag of tags.slice(1)) nodes.set(root(tag), first);
    }
    const closureTag = closure => node('closure', key(closure.id));
    const batchTag = batchId => node('batch', batchId);
    const canonical = batchClosures.canonical;
    for (const [batchId, closures] of batchClosures.byBatch) {
        join([batchTag(batchId), ...[...closures].map(closureTag)]);
    }
    for (const closures of batchClosures.byPayment.values()) join([...closures].map(closureTag));
    for (const closure of canonical) {
        if (list(closure.paymentRefs).length || key(closure.loanSettlementBatchId)) root(closureTag(closure));
    }

    const links = [];
    for (const entry of entries) {
        const {employee, loan, payment} = entry;
        const tuple = paymentKey(employee.id, loan.id, payment.id);
        const inverse = [...(batchClosures.byPayment.get(tuple) || [])];
        // Like the settlement guard, secondary claims join every affected
        // component even if the payment has a different primary batch ID.
        const batchIds = [payment.payrollBatchId, payment.payrollBatchSnapshot?.id,
            typeof payment.payrollPreviewFingerprintRef === 'string' ? payment.payrollPreviewFingerprintRef : '']
            .map(key).filter(Boolean);
        const refs = [payment.payrollClosureId, payment.payrollBatchSnapshot?.closureId].map(key).filter(Boolean);
        const direct = refs.flatMap(ref => [...(batchClosures.byReference.get(ref) || [])]);
        // Conversion descendants are representations, not another historical abono.
        // Only skip an inherited direct link if the exact parent chain belongs to
        // the same closure. Explicit batch/manifest references always remain evidence.
        let inherited = false;
        if (!batchIds.length && !inverse.length && payment.origin === 'conversion' && payment.convertedFrom) {
            try {
                const parent = lineage.find({employeeId:employee.id, loanId:payment.convertedFrom.loanId, paymentId:payment.convertedFrom.paymentId});
                inherited = !!key(payment.payrollClosureId) && key(parent.payment.payrollClosureId) === key(payment.payrollClosureId)
                    && (parent.payment.voidReason === 'consolidation-undone' || payment.voidReason === 'consolidation-restored');
            } catch { /* A missing parent is not evidence to skip a payment. */ }
        }
        if (inherited) continue;
        const tags = [...batchIds.map(batchTag), ...direct.map(closureTag), ...inverse.map(closureTag)];
        if (!tags.length) continue; // No verified identity; preserve the existing missing-closure warning path.
        join(tags);
        links.push({entry,tags,tuple});
    }
    const groups = new Map();
    function groupFor(tag) {
        const identity = root(tag);
        if (!groups.has(identity)) groups.set(identity, {entries:[],closures:new Set(),batchIds:new Set()});
        return groups.get(identity);
    }
    for (const closure of canonical) {
        const tag = closureTag(closure);
        if (nodes.has(tag)) groupFor(tag).closures.add(closure);
    }
    for (const tag of nodes.keys()) {
        const [type, id] = JSON.parse(tag);
        if (type === 'batch') groupFor(tag).batchIds.add(id);
    }
    for (const {entry,tags} of links) groupFor(tags[0]).entries.push(entry);
    const batches = new Map(), byPayment = new Map(), byClosure = new Map();
    for (const group of groups.values()) {
        const result = review(group.entries, known, resolveClosure(group, batchClosures), lineage);
        for (const batchId of group.batchIds) batches.set(batchId, result);
        for (const closure of group.closures) byClosure.set(key(closure.id), result);
        for (const {employee,loan,payment} of group.entries) byPayment.set(paymentKey(employee.id,loan.id,payment.id), result);
    }
    // Keep the public batch Map API; exact-reference consumers also get the same
    // review object, including groups with no surviving payment or batch ID.
    Object.defineProperties(batches, {
        byClosure: {value:byClosure},
        forPayment: {value:(employeeId,loanId,paymentId) => byPayment.get(paymentKey(employeeId,loanId,paymentId))}
    });
    return batches;
}
