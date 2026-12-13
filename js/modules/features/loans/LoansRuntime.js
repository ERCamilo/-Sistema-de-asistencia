// REQ-R4C-02: load the ledger and its handlers together before rendering it.
import { createLazyModule, createLazyView, openLazyModule } from '../../utils/LazyModule.js';
import { ensureCss } from '../../utils/LazyCss.js';
import { registerLoanAccountGlobals } from './LoanAccountController.js';
import { selectLoansEmployee, clearLoansEmployee, openLoansLedgerFor } from './LoansSelection.js';
import { migrateAllAdvances } from './LoanAdvanceMigration.js';

const runtime = createLazyModule(async () => {
    const [ledger, controller] = await Promise.all([import('./LoansLedger.js'), import('./LoansController.js')]);
    controller.registerLegacyGlobals();
    return { ledger, controller };
});

const renderLedger = createLazyView({
    lazy: runtime, view: ({ ledger }) => ledger.LoansLedger(),
    rerender: () => globalThis.render?.(), title: 'Préstamos', retry: 'retryLoansLedger'
});

export function renderLoansLedger() {
    ensureCss('loans');
    return renderLedger();
}

const controllerActions = [
    'setLoansSearch', 'toggleAddLoanForm', 'setLoanDraftField', 'submitNewLoan',
    'togglePaymentForm', 'setPaymentDraftField', 'submitPayment', 'settleLoanByFullPayment',
    'writeOffLoanWithConfirm', 'reopenLoanHandler', 'voidPaymentHandler', 'openLoansEmployeePicker',
    'closeLoansEmployeePicker', 'setLoansPickerSearch', 'openProfileForLoan', 'pickEmployeeForNewLoan',
    'setLoansFilterView', 'setLoansSortBy', 'setLoansSortOrder', 'setLoansAmountFilter',
    'setLoansDateFilter', 'toggleLoansFilterMenu', 'resetLoansFilters', 'setLoansDisplayMode',
    'toggleLoansCapacityStyle', 'setLoansCapacityStyle', 'toggleLoansKpiDensity', 'setLoansKpiDensity',
    'applySuggestedInstallmentCount', 'openLoansSettingsModal', 'closeLoansSettingsModal', 'toggleLoansKpiCard',
    'moveLoansKpiCard', 'resetLoansKpiCards', 'deleteLoanWithConfirm', 'toggleInactiveHistory',
    'resolveDupKeepBoth', 'resolveDupDeleteLoan', 'toggleRefinanceForm', 'setRefinanceDraftField',
    'submitRefinance', 'voidRefinanceHandler', 'toggleLoanHistory', 'setLoanHistoryView',
    'selectLoanHistoryBucket', 'setLoanHistoryRange', 'selectLoanHistoryDate', 'stepLoanHistory',
    'loanHistoryKey', 'toggleLoanDuplicateReview', 'toggleLoanDuplicateRecord', 'dismissLoanDuplicateGroup',
    'voidSelectedLoanDuplicates', 'deleteDuplicateLoanFromReview'
];

const actions = Object.fromEntries(controllerActions.map(name => [name, (...args) => {
    const module = runtime.peek();
    return module ? module.controller[name](...args)
        : openLazyModule(runtime, value => value.controller[name](...args), 'Préstamos');
}]));

export const {
    setLoansSearch, toggleAddLoanForm, setLoanDraftField, submitNewLoan, togglePaymentForm,
    setPaymentDraftField, submitPayment, settleLoanByFullPayment, writeOffLoanWithConfirm, reopenLoanHandler,
    voidPaymentHandler, openLoansEmployeePicker, closeLoansEmployeePicker, setLoansPickerSearch, openProfileForLoan,
    pickEmployeeForNewLoan, setLoansFilterView, setLoansSortBy, setLoansSortOrder, setLoansAmountFilter,
    setLoansDateFilter, toggleLoansFilterMenu, resetLoansFilters, setLoansDisplayMode, toggleLoansCapacityStyle,
    setLoansCapacityStyle, toggleLoansKpiDensity, setLoansKpiDensity, applySuggestedInstallmentCount, openLoansSettingsModal,
    closeLoansSettingsModal, toggleLoansKpiCard, moveLoansKpiCard, resetLoansKpiCards
} = actions;

export function registerLoansGlobals() {
    registerLoanAccountGlobals();
    Object.assign(window, actions, { selectLoansEmployee, clearLoansEmployee, openLoansLedgerFor, migrateAllAdvances });
}
