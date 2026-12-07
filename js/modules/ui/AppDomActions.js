import { withActionChoice, registerDelegatedActions, withActionIndex } from '../utils/DelegatedEvents.js';

// REQ-R2B-01: allowlist de controles migrados.
registerDelegatedActions('change', {
    updateDeductionType: withActionIndex(withActionChoice(['fixed', 'percentage'], (element, choice, index) => window.updateDeductionType(index, choice))),
    updateDeductionValue: withActionIndex((element, index) => window.updateDeductionValue(index, element.value)),
    updateBonusType: withActionIndex(withActionChoice(['fixed', 'percentage'], (element, choice, index) => window.updateBonusType(index, choice))),
    updateBonusValue: withActionIndex((element, index) => window.updateBonusValue(index, element.value)),
    updateAdvanceValue: withActionIndex((element, index) => window.updateAdvanceValue(index, element.value)),
    updateAdvanceInterest: withActionIndex((element, index) => window.updateAdvanceInterest(index, element.value)),
    updateAdvanceDate: withActionIndex((element, index) => window.updateAdvanceDate(index, element.value)),
    updateAdvanceNote: withActionIndex((element, index) => window.updateAdvanceNote(index, element.value)),
});

registerDelegatedActions('input', {
    updateAttendanceDetailHoursTotal: (element) => window.updateAttendanceDetailHoursTotal(element.dataset.uiArg),
    updatePositionHours: withActionIndex(withActionChoice(['hours', 'overtimeHours'], (element, choice, index) => window.updatePositionHours(index, choice, element.value))),
});
