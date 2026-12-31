import { buildPayrollClosure, buildPayrollClosureSnapshot } from '../../js/modules/features/payroll/PayrollClosure.js';

export function fixture(projectId, index, legacy) {
    const periodStart = '2026-12-01', periodEnd = '2026-12-15';
    const rows = Array.from({ length: 44 }, (_, i) => ({
        _employeeId: projectId + '-e' + i, _employeeName: 'Ficticio ñ 🧱 ' + i,
        _number: String(i + 1), _brutoOriginal: 1000 + i, _bonuses: 0,
        _deductions: 0, _loans: 100, monto: 900 + i
    }));
    const fingerprint = JSON.stringify(buildPayrollClosureSnapshot({ projectId, periodStart, periodEnd, rows }));
    const closure = buildPayrollClosure({ projectId, periodStart, periodEnd, rows, fingerprint, closedAt: 1000 + index });
    const employees = rows.map((row, i) => ({
        id: row._employeeId, number: row._number, projectId, name: row._employeeName,
        loans: [{ id: 'L' + i, payments: [{
            id: 'p' + index + '-' + i, amount: 100, source: 'payroll',
            payrollBatchId: 'synthetic-' + index,
            payrollPreviewFingerprint: legacy || i === 0 ? fingerprint : null,
            ...(legacy || i === 0 ? {} : { payrollPreviewFingerprintRef: 'synthetic-' + index }),
            ...(i === 0 ? { payrollBatchSnapshot: { previewFingerprint: fingerprint } } : {})
        }] }]
    }));
    return { closure, employees };
}
