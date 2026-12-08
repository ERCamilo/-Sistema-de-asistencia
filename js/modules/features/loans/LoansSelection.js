// REQ-R4C-02: allow account selection before the ledger opens.
import { state, stateManager } from '../../core/AppState.js';
import { getDateKey } from '../../utils/DateUtils.js';
import { INSTALLMENT_MODE } from './LoansService.js';
import { PAYMENT_PLAN_MODE } from './LoanPaymentPlan.js';
import { entityInScope, peekEntityScope } from '../projects/ProjectContext.js';

export function ensureLedgerState() {
    stateManager.batchSetState(() => {
        if (!state.loansLedger) {
            state.loansLedger = {
                selectedEmployeeId: null,
                search: '',
                showAddForm: false,
                newLoanDraft: createEmptyLoanDraft(),
                showPaymentFormForLoan: null,
                paymentDraft: {
                    amount: 0,
                    date: getDateKey(new Date()),
                    note: '',
                    mode: PAYMENT_PLAN_MODE.CUSTOM,
                    installmentCount: 1
                },
                showEmployeePicker: false,
                pickerSearch: '',
                showInactiveHistory: false,
                showRefinanceFormForLoan: null,
                refinanceDraft: createEmptyRefinanceDraft(),
                filterView: 'active',
                sortBy: 'balance',
                sortOrder: 'desc',
                amountFilter: 'all',
                dateFilter: 'all',
                showFilterMenu: false,
                displayMode: 'grouped'
            };
        } else {
            backfillLedgerState(state.loansLedger);
        }
    });
}

function backfillLedgerState(ledger) {
    const defaults = {
        showEmployeePicker: false, pickerSearch: '', showInactiveHistory: false,
        showRefinanceFormForLoan: null, refinanceDraft: createEmptyRefinanceDraft(),
        filterView: 'active', sortBy: 'balance', sortOrder: 'desc', amountFilter: 'all',
        dateFilter: 'all', showFilterMenu: false, displayMode: 'grouped',
        showConsolidateForm: false, consolidateDraft: null, showSettingsModal: false
    };
    for (const [key, value] of Object.entries(defaults)) {
        if (ledger[key] === undefined) ledger[key] = value;
    }
}

export function createEmptyRefinanceDraft() {
    return { basis: 'capital', mode: 'lump', interestRate: 0, installmentCount: 2, installmentFrequencyWeeks: 2, note: '' };
}

export function createEmptyLoanDraft() {
    return {
        principal: 0,
        interestRate: 0,
        interestIncluded: false,
        startDate: getDateKey(new Date()),
        concept: '',
        installmentMode: INSTALLMENT_MODE.LUMP,
        installmentCount: 4,
        installmentFrequencyWeeks: 2
    };
}

export function findScopedLoanEmployee(employeeId) {
    if (!employeeId) return null;
    const projectScope = peekEntityScope();
    const employee = (state.employees || []).find(item => String(item.id) === String(employeeId));
    return employee && entityInScope(employee, projectScope) ? employee : null;
}

export function rejectForeignLoanEmployee(employeeId) {
    const projectScope = peekEntityScope();
    if (!projectScope.enabled || !projectScope.projectId) return true;
    const employee = findScopedLoanEmployee(employeeId);
    if (employee) return employee;
    (globalThis.showAlert || globalThis.showNotification)?.('Empleado no disponible en el proyecto activo', 'error');
    return null;
}

export function selectLoansEmployee(employeeId) {
    ensureLedgerState();
    if (!rejectForeignLoanEmployee(employeeId)) return false;
    stateManager.batchSetState(() => {
        state.loansLedger.selectedEmployeeId = employeeId;
        state.loansLedger.showAddForm = false;
        state.loansLedger.showPaymentFormForLoan = null;
    });
}

export function clearLoansEmployee() {
    ensureLedgerState();
    stateManager.batchSetState(() => {
        state.loansLedger.selectedEmployeeId = null;
        state.loansLedger.showAddForm = false;
        state.loansLedger.showPaymentFormForLoan = null;
        state.loansLedger.showSettingsModal = false;
    });
}

/**
 * 📊 Sentido inverso: del PERFIL al LEDGER.
 * Cierra el modal del perfil del empleado, preselecciona al empleado en
 * el ledger de Cuentas por Cobrar, navega a esa vista y abre el form
 * de "Nuevo préstamo" (el usuario vino aquí justamente a registrar).
 *
 * Reemplaza el flujo dual viejo donde se podía registrar tanto desde el
 * perfil (via emp.advances[]) como desde el ledger. Ahora el perfil es
 * solo-lectura; este handler es el puente.
 *
 * Defensivo si window.openCuentasPorCobrar no está disponible: prepara
 * el state del ledger igual para que la próxima navegación manual lo
 * encuentre listo.
 */
export function openLoansLedgerFor(employeeId) {
    if (!employeeId) return false;
    ensureLedgerState();
    if (!rejectForeignLoanEmployee(employeeId)) return false;

    stateManager.batchSetState(() => {
        // 1. Cerrar el modal del perfil si estaba abierto.
        if (typeof state !== 'undefined') {
            state.showEmployeeProfile = false;
        }

        // 2. Preseleccionar al empleado en el ledger.
        state.loansLedger.selectedEmployeeId = employeeId;
        state.loansLedger.showPaymentFormForLoan = null;

        // 3. Abrir el formulario de nuevo préstamo (el usuario vino a registrar).
        state.loansLedger.showAddForm = true;
        state.loansLedger.newLoanDraft = createEmptyLoanDraft();
    });

    // 4. Navegar a la vista de Cuentas por Cobrar (defensivo).
    if (typeof window !== 'undefined' && typeof window.openCuentasPorCobrar === 'function') {
        window.openCuentasPorCobrar();
    }
}
