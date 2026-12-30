import { withActionChoice, registerDelegatedActions } from '../../utils/DelegatedEvents.js';

// REQ-R2B-02: allowlist de controles migrados.
registerDelegatedActions('input', {
    setLoansSearch: (element) => window.setLoansSearch(element.value),
    setPaymentDraftField: withActionChoice(['partialAmount', 'amount', 'note'], (element, choice) => window.setPaymentDraftField(choice, element.value)),
    setRefinanceDraftField: withActionChoice(['interestRate', 'installmentCount', 'note'], (element, choice) => window.setRefinanceDraftField(choice, element.value)),
    setLoansPickerSearch: (element) => window.setLoansPickerSearch(element.value),
    setLoanDraftField: withActionChoice(['principal', 'interestRate', 'concept', 'installmentCount'], (element, choice) => window.setLoanDraftField(choice, element.value)),
    laFixWhy: (element) => window.laFixWhy(element.value),
    laField: withActionChoice(['amount', 'count', 'rate', 'reason'], (element, choice) => window.laField(choice, element.value)),
    laFieldQuiet: withActionChoice(['concept', 'note'], (element, choice) => window.laFieldQuiet(choice, element.value)),
});

registerDelegatedActions('click', {
    clearLoansSearch: () => window.setLoansSearch(''),
    closeLoansEmployeePicker: (element, event) => {
        if (event.target === element) window.closeLoansEmployeePicker();
    },
});

registerDelegatedActions('change', {
    setLoansAmountFilter: (element) => window.setLoansAmountFilter(element.value),
    setLoansDateFilter: (element) => window.setLoansDateFilter(element.value),
    setPaymentDraftField: withActionChoice(['date'], (element, choice) => window.setPaymentDraftField(choice, element.value)),
    setRefinanceDraftField: withActionChoice(['installmentFrequencyWeeks'], (element, choice) => window.setRefinanceDraftField(choice, element.value)),
    setLoanDraftField: withActionChoice(['startDate', 'installmentFrequencyWeeks'], (element, choice) => window.setLoanDraftField(choice, element.value)),
    laToggleShowVoid: () => window.laToggleShowVoid(),
    laField: withActionChoice(['date', 'dueDate', 'period', 'startPayDate', 'basis', 'channel', 'freq', 'reason', 'target'], (element, choice) => window.laField(choice, element.value)),
    laToggleSel: (element) => window.laToggleSel(element.dataset.uiArg),
    laSelectReason: (element) => window.laField('reason', element.dataset.uiArg2),
    lxSetRange: (element) => window.lxSet('range', element.dataset.uiArg2),
    lxSet: (element) => window.lxSet(element.dataset.uiArg, element.value),
    lxPart: (element) => window.lxPart(element.dataset.uiArg),
    selectLoanHistoryDate: (element) => window.selectLoanHistoryDate(element.dataset.uiArg, element.value),
    selectLoanHistoryBucket: (element) => window.selectLoanHistoryBucket(element.dataset.uiArg, element.value),
});

registerDelegatedActions('keydown', {
    loanHistoryKey: (element, event) => window.loanHistoryKey(event, element.dataset.uiArg),
});

if (typeof document !== 'undefined' && !globalThis.__loansRoleButtonKeyBound) {
    globalThis.__loansRoleButtonKeyBound = true;
    document.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || (event.key !== 'Enter' && event.key !== ' ')) return;
        if (event.target?.closest?.('button, a, input, select, textarea, summary, [contenteditable="true"]')) return;
        const target = event.target?.closest?.('[role="button"][tabindex="0"]');
        if (!target) return;
        if (!target.closest?.('.la, .is-portfolio, .loans-overview, [data-ui-click="closeLoansEmployeePicker"]')) return;
        event.preventDefault();
        target.click();
    });
}

