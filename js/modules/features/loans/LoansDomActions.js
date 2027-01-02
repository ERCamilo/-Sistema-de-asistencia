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
        if (event.defaultPrevented) return;
        const tab = event.target?.closest?.('[role="tablist"] [role="tab"]');
        if (tab && tab.closest?.('.la, .is-portfolio, .loans-overview') && ['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) {
            const tablist = tab.closest('[role="tablist"]');
            const tabs = [...tablist.querySelectorAll('[role="tab"]:not([disabled])')];
            if (tabs.length < 2) return;
            const idx = tabs.indexOf(tab);
            if (idx === -1) return;
            event.preventDefault();
            const nextIdx = event.key === 'Home' ? 0
                : event.key === 'End' ? tabs.length - 1
                : event.key === 'ArrowRight' ? (idx + 1) % tabs.length
                : (idx - 1 + tabs.length) % tabs.length;
            const next = tabs[nextIdx];
            const nextId = next.id;
            const listId = tablist.id;
            const listAria = tablist.getAttribute('aria-label');
            const tablistSelector = '.la [role="tablist"], .is-portfolio [role="tablist"], .loans-overview [role="tablist"]';
            const allLists = [...document.querySelectorAll(tablistSelector)];
            const sameAriaLists = listAria ? allLists.filter(el => el.getAttribute('aria-label') === listAria) : [];
            const sameAriaIdx = listAria ? sameAriaLists.indexOf(tablist) : -1;
            const listIndex = allLists.indexOf(tablist);
            next.focus();
            next.click();
            if (typeof document !== 'undefined' && (!document.activeElement || document.activeElement === document.body || !document.contains(next))) {
                const refreshedLists = [...document.querySelectorAll(tablistSelector)];
                const refreshedList = (listId && document.getElementById(listId))
                    || (listAria && sameAriaIdx >= 0 ? refreshedLists.filter(el => el.getAttribute('aria-label') === listAria)[sameAriaIdx] : null)
                    || (listIndex >= 0 ? refreshedLists[listIndex] : null);
                const refocused = (nextId && document.getElementById(nextId))
                    || refreshedList?.querySelectorAll('[role="tab"]:not([disabled])')?.[nextIdx];
                if (refocused && typeof refocused.focus === 'function') refocused.focus();
            }
            return;
        }
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.target?.closest?.('button, a, input, select, textarea, summary, [contenteditable="true"]')) return;
        const target = event.target?.closest?.('[role="button"][tabindex="0"]');
        if (!target) return;
        if (!target.closest?.('.la, .is-portfolio, .loans-overview, [data-ui-click="closeLoansEmployeePicker"]')) return;
        event.preventDefault();
        target.click();
    });
}
