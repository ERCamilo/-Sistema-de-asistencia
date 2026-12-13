import { withActionChoice, registerDelegatedActions, withActionIndex } from '../../utils/DelegatedEvents.js';

// REQ-R2C-01: allowlist de controles migrados.
registerDelegatedActions('change', {
    setLeaderFilter: (element) => window.PayrollUI.setLeaderFilter(element.value),
    setLeaderHoursScope: (element) => window.PayrollUI.setLeaderHoursScope(element.value),
    updateScopedPeriod: withActionChoice(['start', 'end'], (element, choice) => window.PayrollUI.updateScopedPeriod(choice, element.value)),
    updateExportPeriod: withActionChoice(['start', 'end'], (element, choice) => window.PayrollUI.updateExportPeriod(choice, element.value)),
    updateExportDeductionType: withActionIndex(withActionChoice(['fixed', 'percentage'], (element, choice, index) => window.PayrollUI.updateExportDeductionType(index, choice))),
    updateExportBonusType: withActionIndex(withActionChoice(['fixed', 'percentage'], (element, choice, index) => window.PayrollUI.updateExportBonusType(index, choice))),
    setPayrollLoanCustomAmount: (element) => window.PayrollUI.setPayrollLoanCustomAmount(element.dataset.id, element.value),
});

registerDelegatedActions('input', {
    updateExportDeductionValue: withActionIndex((element, index) => window.PayrollUI.updateExportDeductionValue(index, element.value)),
    updateExportDeductionName: withActionIndex((element, index) => window.PayrollUI.updateExportDeductionName(index, element.value)),
    updateExportBonusValue: withActionIndex((element, index) => window.PayrollUI.updateExportBonusValue(index, element.value)),
    updateExportBonusName: withActionIndex((element, index) => window.PayrollUI.updateExportBonusName(index, element.value)),
});
