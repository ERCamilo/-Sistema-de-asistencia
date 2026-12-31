import {
    buildBatchFingerprintMap,
    resolvePaymentPreviewFingerprint,
    deduplicatePayrollFingerprintsInEmployees,
    hydratePayrollFingerprintsInEmployees
} from 'actual/features/payroll/PayrollFingerprintDedup.js';

function makeBatchEmployees(paymentCount = 50, fp = null) {
    const canonicalFp = fp || JSON.stringify({
        periodStart: '2026-11-13',
        periodEnd: '2026-12-03',
        rows: Array.from({ length: 60 }, (_, i) => ({ employeeId: `E-${i}`, net: 15000 + i }))
    });
    const batchId = 'PAYROLL-BATCH-abc123';
    const employees = Array.from({ length: paymentCount }, (_, i) => ({
        id: `E-${i}`,
        loans: [{
            id: `L-${i}`,
            payments: [{
                id: `PAY-${i}`,
                source: 'payroll',
                payrollBatchId: batchId,
                payrollPreviewFingerprint: canonicalFp,
                payrollBatchSnapshot: i === 0 ? { id: batchId, previewFingerprint: canonicalFp } : null
            }]
        }]
    }));
    return { employees, batchId, canonicalFp };
}

describe('PayrollFingerprintDedup (#527 Part B)', () => {
    test('deduplicates identical fingerprints onto the batch header and saves >90% bytes', () => {
        const { employees, batchId, canonicalFp } = makeBatchEmployees(60);
        const result = deduplicatePayrollFingerprintsInEmployees(employees);

        expect(result.deduplicatedCount).toBe(59);
        expect(result.batchesTouched).toBe(1);
        expect(result.savedBytes).toBeGreaterThan(canonicalFp.length * 50);

        const headerPay = result.employees[0].loans[0].payments[0];
        const siblingPay = result.employees[1].loans[0].payments[0];
        expect(headerPay.payrollPreviewFingerprint).toBe(canonicalFp);
        expect(siblingPay.payrollPreviewFingerprint).toBeNull();
        expect(siblingPay.payrollPreviewFingerprintRef).toBe(batchId);

        // Idempotent on second run
        const secondRun = deduplicatePayrollFingerprintsInEmployees(result.employees);
        expect(secondRun.deduplicatedCount).toBe(0);
        expect(secondRun.savedBytes).toBe(0);
    });

    test('round-trips losslessly with hydratePayrollFingerprintsInEmployees', () => {
        const { employees, canonicalFp } = makeBatchEmployees(10);
        const deduped = deduplicatePayrollFingerprintsInEmployees(employees);
        const hydrated = hydratePayrollFingerprintsInEmployees(deduped.employees);

        expect(hydrated.hydratedCount).toBe(9);
        for (const emp of hydrated.employees) {
            expect(emp.loans[0].payments[0].payrollPreviewFingerprint).toBe(canonicalFp);
        }
    });

    test('never compacts any sibling in a batch whose fingerprints contradict each other', () => {
        const { employees } = makeBatchEmployees(3);
        employees[2].loans[0].payments[0].payrollPreviewFingerprint = '{"different":true}';
        const result = deduplicatePayrollFingerprintsInEmployees(employees);

        expect(result.deduplicatedCount).toBe(0);
        expect(result.employees).toEqual(employees);
        expect(result.employees[2].loans[0].payments[0].payrollPreviewFingerprint).toBe('{"different":true}');
    });

    test('resolvePaymentPreviewFingerprint resolves both embedded and referenced payments', () => {
        const { employees, canonicalFp } = makeBatchEmployees(3);
        const deduped = deduplicatePayrollFingerprintsInEmployees(employees);
        const map = buildBatchFingerprintMap(deduped.employees);

        expect(resolvePaymentPreviewFingerprint(deduped.employees[0].loans[0].payments[0], map)).toBe(canonicalFp);
        expect(resolvePaymentPreviewFingerprint(deduped.employees[2].loans[0].payments[0], map)).toBe(canonicalFp);
    });
});

test.each([deduplicatePayrollFingerprintsInEmployees, hydratePayrollFingerprintsInEmployees])(
    '%p conserva un abono sin evidencia propia ni referencia', transform => {
        const { employees } = makeBatchEmployees(2);
        delete employees[1].loans[0].payments[0].payrollPreviewFingerprint;
        const before = JSON.parse(JSON.stringify(employees));
        expect(transform(employees).employees).toEqual(before);
        expect(employees).toEqual(before);
    }
);

test('una referencia explícitamente cruzada no hidrata ni adopta la huella ajena', () => {
    const { employees, batchId, canonicalFp } = makeBatchEmployees(3);
    const sibling = employees[1].loans[0].payments[0];
    sibling.payrollPreviewFingerprint = null;
    sibling.payrollPreviewFingerprintRef = 'OTHER';
    employees.push({id:'foreign',loans:[{id:'foreign-loan',payments:[{
        id:'foreign-pay',source:'payroll',payrollBatchId:'OTHER',payrollPreviewFingerprint:canonicalFp
    }]}]});
    const map=buildBatchFingerprintMap(employees);
    expect(resolvePaymentPreviewFingerprint(sibling,map)).toBe('');
    const hydrated=hydratePayrollFingerprintsInEmployees(employees);
    expect(hydrated.employees[1].loans[0].payments[0]).toEqual(sibling);
    expect(deduplicatePayrollFingerprintsInEmployees(employees).employees).toEqual(employees);
    expect(resolvePaymentPreviewFingerprint(employees[3].loans[0].payments[0],map)).toBe(canonicalFp);
    expect(batchId).not.toBe('OTHER');
});

test('cabeceras contradictorias no seleccionan primera huella ni cambian datos al compactar o hidratar', () => {
    const {employees, canonicalFp} = makeBatchEmployees(3);
    const sibling = employees[1].loans[0].payments[0];
    sibling.payrollPreviewFingerprint=null;
    sibling.payrollPreviewFingerprintRef=sibling.payrollBatchId;
    employees[2].loans[0].payments[0].payrollPreviewFingerprint='otra huella';
    for(const rows of [employees,[...employees].reverse()]) {
        expect(resolvePaymentPreviewFingerprint(sibling,buildBatchFingerprintMap(rows))).toBe('');
        expect(deduplicatePayrollFingerprintsInEmployees(rows).employees).toEqual(rows);
        expect(hydratePayrollFingerprintsInEmployees(rows).employees).toEqual(rows);
    }
    expect(employees[0].loans[0].payments[0].payrollPreviewFingerprint).toBe(canonicalFp);
});

test('huella directa incompatible con snapshot y snapshot de otro lote no se pueden resolver', () => {
    const {employees, canonicalFp} = makeBatchEmployees(2);
    const header=employees[0].loans[0].payments[0];
    for(const snapshot of [
        {...header.payrollBatchSnapshot,previewFingerprint:'otra'},
        {...header.payrollBatchSnapshot,id:'OTHER',previewFingerprint:canonicalFp}
    ]) {
        header.payrollBatchSnapshot=snapshot;
        expect(resolvePaymentPreviewFingerprint(header,buildBatchFingerprintMap(employees))).toBe('');
        expect(deduplicatePayrollFingerprintsInEmployees(employees).employees).toEqual(employees);
    }
});
