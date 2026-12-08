import { PayrollUI } from '../modules/features/ApplicationTabs.js';
import * as payroll from '../modules/features/payroll/PayrollUI.js';

jest.mock('../modules/features/payroll/PayrollUI.js', () => ({
    init: jest.fn(), PayrollTab: () => 'Nómina lista',
    setExportPreset: jest.fn(), addExportBonus: jest.fn(), addExportDeduction: jest.fn(),
    togglePayrollPaidConfirmation: jest.fn(), setPayrollHistoryFilter: jest.fn(),
    setPayrollHistoryDetailFilter: jest.fn(), printPayrollHistoryDetail: jest.fn()
}));

test('REQ-R4C-02: la superficie de Nómina atiende llamadas aun desde una referencia previa a la carga', async () => {
    const old = window.PayrollUI;
    const context = { render: jest.fn() };
    window.PayrollUI = PayrollUI;
    try {
        PayrollUI.init(context);
        expect(payroll.init).not.toHaveBeenCalled();
        expect(PayrollUI.PayrollTab()).toContain('Cargando');
        await PayrollUI.setExportPreset('thisWeek');
        expect(payroll.init).toHaveBeenCalledTimes(1);
        expect(payroll.init).toHaveBeenCalledWith(context);
        expect(payroll.setExportPreset).toHaveBeenCalledWith('thisWeek');
        expect(window.PayrollUI.setPayrollHistoryFilter).toBe(payroll.setPayrollHistoryFilter);
        PayrollUI.addExportBonus();
        window.PayrollUI.setPayrollHistoryFilter('status', 'confirmed');
        expect(payroll.addExportBonus).toHaveBeenCalledTimes(1);
        expect(payroll.setPayrollHistoryFilter).toHaveBeenCalledWith('status', 'confirmed');
        expect(PayrollUI.PayrollTab()).toBe('Nómina lista');
    } finally {
        window.PayrollUI = old;
    }
});
