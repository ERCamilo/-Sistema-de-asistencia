/**
 * 💵 Loans feature — public exports.
 *
 * Cuentas-por-Cobrar (accounts receivable) for employee advances/loans.
 *
 * Layout:
 *   LoansService.js     — pure data + math (testable in isolation)
 *   LoansLedger.js      — UI template for the view
 *   LoansController.js  — handlers + migration + window globals
 */

export * from './LoansService.js';
export * from './LoanPaymentPlan.js';
export { renderLoansLedger as LoansLedger, registerLoansGlobals as registerLegacyGlobals } from './LoansRuntime.js';
export { migrateAllAdvances } from './LoanAdvanceMigration.js';
export { selectLoansEmployee, clearLoansEmployee, openLoansLedgerFor } from './LoansSelection.js';
export {
    setLoansSearch,
    toggleAddLoanForm,
    setLoanDraftField,
    submitNewLoan,
    togglePaymentForm,
    setPaymentDraftField,
    submitPayment,
    settleLoanByFullPayment,
    writeOffLoanWithConfirm,
    reopenLoanHandler,
    voidPaymentHandler,
    openLoansEmployeePicker,
    closeLoansEmployeePicker,
    setLoansPickerSearch,
    openProfileForLoan,
    pickEmployeeForNewLoan,
    setLoansFilterView,
    setLoansSortBy,
    setLoansSortOrder,
    setLoansAmountFilter,
    setLoansDateFilter,
    toggleLoansFilterMenu,
    resetLoansFilters,
    setLoansDisplayMode,
    toggleLoansCapacityStyle,
    setLoansCapacityStyle,
    toggleLoansKpiDensity,
    setLoansKpiDensity,
    applySuggestedInstallmentCount,
    openLoansSettingsModal,
    closeLoansSettingsModal,
    toggleLoansKpiCard,
    moveLoansKpiCard,
    resetLoansKpiCards,
} from './LoansRuntime.js';
