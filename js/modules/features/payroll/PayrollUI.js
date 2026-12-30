import { ensureCss } from '../../utils/LazyCss.js';
import './PayrollDomActions.js';
import { buildPayrollLeaderAdjustments, renderPayrollLeaderAdjustments, rememberPayrollLeaderAdjustmentExpansion } from './PayrollLeaderAdjustments.js';
import icons from '../../ui/IconSystem.js';
import { stateManager } from '../../core/AppState.js';
import { Modal } from '../../components/Modal.js';
import { formatCurrency } from '../../utils/Formatters.js';
import { getDateKey, formatDateShort } from '../../utils/DateUtils.js';
import { ensureJsPDFLoaded } from '../../utils/LazyCDN.js';
import { renderLoansLedger } from '../loans/LoansRuntime.js';
import { migrateAllAdvances } from '../loans/LoanAdvanceMigration.js';
import { escapeHTML } from '../../utils/Sanitize.js';
import { editPayrollAdjustmentPlan, archivePayrollAdjustmentPlan } from './PayrollAdjustmentPlanEdit.js';
import {
    applyPayrollLoanDeductions,
    buildPayrollLoanSelection,
    calculatePayrollBeforeLoans,
    getEligiblePayrollLoans,
    getInvalidPayrollLoanRows,
    removeEmployeePayrollLoans as removeEmployeePayrollLoansFromSelection,
    setEmployeePayrollLoans,
    setPayrollLoanChargeCount,
    setPayrollLoanMode,
    getPayrollLoanMode,
    resolvePayrollLoanSelection,
    PAYROLL_LOAN_MODE,
    summarizePayrollLoans,
    togglePayrollLoan
} from './PayrollLoans.js';
import { buildSplitXExport } from './PayrollSplitXExport.js';
import { renderPayrollLoansDesktop } from './PayrollLoansDesktop.js';
import { handlePayrollLoanListFilter, resetPayrollLoanListFilters } from './PayrollLoanListFilters.js';
import { getPayrollReviewEmployeeSelection, filterPayrollReviewEmployees, renderPayrollReviewEmployeeFilter,
    getPayrollReviewExclusions, payrollReviewExclusionKey, isPayrollReviewPartial } from './PayrollReviewEmployees.js';
import { payrollWorkedDays, formatPayrollDays } from './PayrollWorkDays.js';
import { parsePayrollLoanAmount } from './PayrollLoanAmount.js';
import { payrollPreviewInputKey } from './PayrollPreviewInputs.js';
import { DEFAULT_PAYROLL_LOAN_PERCENTAGE, getPayrollLoanSalaryAmounts, getPayrollLoanEquivalentPercentage, buildPayrollLoanSalarySelection } from './PayrollLoanSalary.js';
import {
    buildPayrollPreviewFingerprint,
    confirmPayrollPaid
} from './PayrollLoanSettlement.js';
import {
    applyPayrollPreviewInclusion,
    filterPayablePayrollPreviewRows,
    filterPayrollRowsByLeader,
    normalizeLeaderHoursScope,
    LEADER_HOURS_SCOPES,
    getPayrollPreviewCategoryCounts,
    getPayrollPreviewInclusion
} from './PayrollPreview.js';
import {
    openPayrollClosureModal,
    renderPayrollClosurePanel,
    payrollClosureBlockerMessage
} from './PayrollClosureUI.js';
import { renderPayrollHistoryView } from './PayrollHistoryUI.js';
import { printPayrollHistoryClosure } from './PayrollHistoryPrint.js';
import { buildClosureReview, voidDuplicatePayrollClosure } from './PayrollClosureReview.js';
import {
    applyRegistrationLoans,
    collectExcludedRegistrationPayments,
    collectRegistrationPayments,
    getActivePayrollRegistration,
    normalizePayrollRegistration,
    REGISTRATION_LOAN_MODE,
    registrationExcessRows,
    summarizeRegistrationPayments
} from './PayrollRegistration.js';
import {
    renderPayrollRegistrationActions,
    renderPayrollRegistrationBanner,
    renderPayrollRegistrationLoans
} from './PayrollRegistrationUI.js';
import { renderPayrollReviewTable } from './PayrollReviewTable.js';
import {
    applyPayrollClosureEffects,
    buildPayrollClosureDraft,
    getPayrollClosureGate,
    undoPayrollClosureEffects
} from './PayrollClosureWorkflow.js';
import payrollClosureStore from './PayrollClosureStore.js';
import payrollClosureSync from './PayrollClosureSync.js';
import {
    consumePayrollClosureAdjustments,
    restorePayrollClosureAdjustments
} from './PayrollClosureAdjustments.js';
import { getPayrollEmployeesForPeriod, resolvePayrollPeriod, getUnresolvedPayrollPositions } from './PayrollPeriod.js';
import { summarizeAdjustmentDetails } from './PayrollSummary.js';
import { buildPayrollHistoricalOrganization } from './PayrollHistoricalIdentity.js';
import {
    hydrateRememberedAdjustments,
    resolveAdjustmentScope,
    summarizeGlobalAdjustments,
    updateRememberedDefault
} from './PayrollAdjustments.js';
import {
    readAdjustmentForm,
    renderDesktopAdjustmentWorkspace,
    updateAdjustmentEmployeeSelection,
    updateAdjustmentFormPresentation
} from './PayrollAdjustmentDesktop.js';
import {
    openPayrollAdjustmentEmployeePicker
} from './PayrollAdjustmentEmployeePicker.js';
import {
    buildPayrollAdjustmentInstallmentSave,
    filterLegacyEmployeeAdjustments
} from './PayrollAdjustmentInstallmentWorkflow.js';
import {
    isPayrollAdjustmentInstallmentPlan,
    setPayrollAdjustmentPlanPaused
} from './PayrollAdjustmentInstallmentPlan.js';
import {
    removeOrCancelPayrollAdjustmentPlans
} from './PayrollAdjustmentCancellation.js';
import {
    resolveScheduledActionReference
} from './PayrollAdjustmentScheduled.js';
import {
    clearPayrollAdjustmentPeriodRuntime,
    getPayrollAdjustmentPeriodRuntimeSelections,
    parsePayrollAdjustmentPeriodSelectionValue,
    removePayrollAdjustmentPeriodRuntimeSelections,
    setPayrollAdjustmentPeriodRuntimeSelection,
    setPayrollAdjustmentPeriodRuntimeSelections
} from './PayrollAdjustmentPeriodSelection.js';
import { assertTandaBBlockedWhenScoped, isTandaBBlocked } from '../../config/TandaBGate.js';
import { isProjectsEnabled } from '../../config/FeatureFlags.js';
import { canonicalProjectId } from './PayrollClosure.js';
import { createPayrollProjectContext } from './PayrollProjectContext.js';
import { calculateEmployeePayrollWithContext } from './PayrollService.js';
import { captureOutboxDataset } from '../../services/OutboxOwner.js';
import { getLocalOwnerUid } from '../../services/LocalDataOwner.js';
import { captureEntityProjectScope, entityInScope, peekEntityScope } from '../projects/EntityProjectScope.js';

function ensurePayrollScopeNotStale(capturedPid, capturedRequest = null) {
    const cur = peekEntityScope();
    const curPid = cur?.projectId ? String(cur.projectId).trim() : null;
    const runtimeStale = Boolean(capturedRequest && payrollRuntime?.isCurrent && !payrollRuntime.isCurrent(capturedRequest));
    if (!cur?.enabled || curPid !== capturedPid || runtimeStale) {
        const err = new Error('Payroll closure operation stale: project switched');
        err.code = 'PAYROLL_CLOSURE_STALE_READ';
        err.name = 'PayrollClosureStaleReadError';
        throw err;
    }
}

function isPayrollHistoryDetailReadOnly(closure) {
    if (!isProjectsEnabled()) return false;
    if (isTandaBBlocked()) return true;
    const scopedView = payrollRuntime?.getCurrentView?.();
    const activePid = (scopedView?.enabled && scopedView.status === 'ready' && scopedView.projectId)
        ? String(scopedView.projectId).trim()
        : null;
    if (!activePid || activePid.startsWith('legacy-unresolved:')) {
        return true;
    }
    if (closure && String(closure.projectId || '') !== activePid) {
        return true;
    }
    return false;
}

let context = null;
let payrollService = null;
let payrollRuntime = null;
let unsubscribeRuntimeInvalidation = null;
let latestPayrollPreviewRows = [];
const payrollLoanAmountDrafts = new Map();
const payrollLoanPercentageDrafts = new Map();
const STALE_PAYROLL_MESSAGE = 'La asistencia, las tarifas o la configuración cambiaron. Actualiza la vista previa antes de exportar o confirmar la nómina.';

function scopedHistoricalPositionProblems(view) {
    return view?.enabled && view.status === 'ready' && view.period
        ? getUnresolvedPayrollPositions(view.request?.ctx, view.period.periodStart, view.period.periodEnd) : [];
}

const HISTORICAL_POSITION_MESSAGE = 'Hay horas con un puesto histórico sin tarifa verificable. Revisa las asistencias indicadas antes de exportar o cerrar la nómina.';

function payrollPreviewBlocker(view) {
    if (view?.enabled && view.previewStale) return STALE_PAYROLL_MESSAGE;
    if (scopedHistoricalPositionProblems(view).length) return HISTORICAL_POSITION_MESSAGE;
    if (payrollLoanPercentageDrafts.size) return 'Corrige el porcentaje antes de exportar o confirmar la nómina.';
    if (payrollLoanAmountDrafts.size) return 'Corrige el campo «Otro monto» o elige Todo o Solo interés antes de exportar o confirmar la nómina.';
    return null;
}
let payrollClosureInProgress = false;
let payrollPeriodClosureCache = {
    key: null,
    items: [],
    ready: false,
    loading: false,
    error: null
};
const emptyPayrollHistoryState = () => ({
    items: [],
    pages: [],
    pageIndex: 0,
    page: 1,
    hasPrevious: false,
    filters: { status: '', periodStart: '', periodEnd: '' },
    nextCursor: null,
    selectedClosure: null,
    loading: false,
    ready: false,
    error: null,
    review: null,
    detailFilters: {
        leaderId: '',
        includeBonuses: true,
        includeDeductions: true,
        includeLoans: true
    }
});
let payrollHistoryState = emptyPayrollHistoryState();
let payrollHistoryLoadToken = 0;
let payrollHistoryScope = null;

function resetPayrollHistoryState() {
    payrollHistoryLoadToken++;
    payrollHistoryScope = null;
    payrollHistoryState = emptyPayrollHistoryState();
}

function ensurePayrollHistoryContext() {
    const scoped = isProjectsEnabled();
    const projectId = scoped ? peekEntityScope()?.projectId ?? null : null;
    const uid = globalThis.currentUser?.uid ?? null;
    const sameDataset = captureOutboxDataset();
    // Un dispositivo nunca vinculado puede tener historial local. No confundimos
    // ese caso con datos de una cuenta anterior que sigue siendo su propietaria.
    const dataset = !uid && !getLocalOwnerUid()
        ? () => !globalThis.currentUser?.uid && !getLocalOwnerUid()
        : sameDataset;
    const allowed = dataset();
    if (!payrollHistoryScope || payrollHistoryScope.uid !== uid ||
        payrollHistoryScope.scoped !== scoped || payrollHistoryScope.projectId !== projectId ||
        payrollHistoryScope.allowed !== allowed || (allowed && !payrollHistoryScope.dataset())) {
        resetPayrollHistoryState();
        payrollHistoryScope = { uid, scoped, projectId, allowed, dataset };
    }
    return payrollHistoryScope;
}

function isPayrollHistoryContextCurrent(scope) {
    return scope === payrollHistoryScope && scope.allowed && scope.dataset() &&
        scope.uid === (globalThis.currentUser?.uid ?? null) && scope.scoped === isProjectsEnabled() &&
        scope.projectId === (scope.scoped ? peekEntityScope()?.projectId ?? null : null);
}

function localHistoryScopeNotice() {
    return 'No se ha confirmado la cuenta local. Vuelve a abrir el historial cuando esté disponible.';
}

// Montos desplegados en la vista previa ("empleado|categoría"); solo pantalla.
const payrollReviewExpanded = new Set();
let payrollReviewFiltersExpanded = false;
let payrollShareModal = null;

// ============================================
// 🎯 EVENT DELEGATION (data-payroll-action)
// ============================================
const _ACTION_MAP = {
    'toggle-step': (step) => window.PayrollUI?.toggleStep?.(step),
    'set-payroll-guide-step': (step) => window.PayrollUI?.setPayrollGuideStep?.(step),
    'toggle-payroll-mobile-summary': () => window.PayrollUI?.togglePayrollMobileSummary?.(),
    'toggle-payroll-summary-detail': (kind) => window.PayrollUI?.togglePayrollSummaryDetail?.(kind),
    'set-export-preset': (preset) => window.PayrollUI?.setExportPreset?.(preset),
    'set-scoped-preset': (preset) => window.PayrollUI?.setScopedPreset?.(preset),
    'add-export-deduction': () => window.PayrollUI?.addExportDeduction?.(),
    'remove-export-deduction': (idx) => window.PayrollUI?.removeExportDeduction?.(parseInt(idx, 10)),
    'add-employee-deductions-to-export': () => window.PayrollUI?.addEmployeeDeductionsToExport?.(),
    'add-employee-deduction-from-form': () => window.PayrollUI?.addEmployeeDeductionFromForm?.(),
    'add-export-bonus': () => window.PayrollUI?.addExportBonus?.(),
    'remove-export-bonus': (idx) => window.PayrollUI?.removeExportBonus?.(parseInt(idx, 10)),
    'add-employee-bonuses-to-export': () => window.PayrollUI?.addEmployeeBonusesToExport?.(),
    'add-employee-bonus-from-form': () => window.PayrollUI?.addEmployeeBonusFromForm?.(),
    'add-payroll-loans': () => window.PayrollUI?.addPayrollLoansToExport?.(),
    'set-payroll-loans-salary-bulk': (_id, target) => window.PayrollUI?.setPayrollLoansSalaryBulk?.(target.dataset.kind),
    'remove-employee-payroll-loans': (employeeId) => window.PayrollUI?.removeEmployeePayrollLoans?.(employeeId),
    'clear-payroll-loans': () => window.PayrollUI?.clearPayrollLoans?.(),
    'toggle-payroll-loan-employee': (employeeId, _target, event) => {
        event.preventDefault();
        event.stopPropagation();
        window.PayrollUI?.toggleEmployeePayrollLoans?.(employeeId);
    },
    'toggle-payroll-loan': (employeeId, target, event) => {
        event.stopPropagation();
        window.PayrollUI?.togglePayrollLoanSelection?.(employeeId, target.dataset.loanId);
    },
    'adjust-payroll-loan-charge-count': (employeeId, target, event) => {
        event.stopPropagation();
        window.PayrollUI?.adjustPayrollLoanChargeCount?.(
            employeeId,
            target.dataset.loanId,
            Number(target.dataset.delta) || 0
        );
    },
    'set-payroll-loan-mode': (employeeId, target, event) => {
        event.stopPropagation();
        window.PayrollUI?.setPayrollLoanModeFor?.(employeeId, target.dataset.mode);
    },
    'set-payroll-loan-salary-amount': (employeeId, target, event) => {
        event.stopPropagation();
        const percentage = DEFAULT_PAYROLL_LOAN_PERCENTAGE;
        window.PayrollUI?.setPayrollLoanSalaryAmount?.(employeeId, target.dataset.kind, percentage);
    },
    'select-all-payroll-loan-charges': (employeeId, target, event) => {
        event.stopPropagation();
        window.PayrollUI?.selectAllPayrollLoanCharges?.(employeeId, target.dataset.loanId);
    },
    'toggle-payroll-review-detail': (key) => window.PayrollUI?.togglePayrollReviewDetail?.(key),
    'toggle-payroll-review-filters': () => togglePayrollReviewFilters(),
    'open-payroll-share': () => openPayrollShare(),
    'clear-payroll-leader-filter': () => window.PayrollUI?.setLeaderFilter?.('all'),
    'set-payroll-leader-hours-scope': (scope) => window.PayrollUI?.setLeaderHoursScope?.(scope),
    'toggle-payroll-review-employee-filter': (_id, target) => window.PayrollUI?.togglePayrollReviewEmployeeFilter?.(target.checked),
    'toggle-payroll-review-employee': (id, target) => window.PayrollUI?.togglePayrollReviewEmployee?.(id, target.checked),
    'reset-payroll-review-exclusions': () => window.PayrollUI?.resetPayrollReviewExclusions?.(),
    'open-payroll-review-employees': () => window.PayrollUI?.openPayrollReviewEmployees?.(),
    'toggle-payroll-paid': (_id, target) => window.PayrollUI?.togglePayrollPaidConfirmation?.(target.checked),
    'toggle-payroll-preview-category': (category, target) => window.PayrollUI?.togglePayrollPreviewCategory?.(
        category,
        target.checked
    ),
    'open-payroll-closure': () => window.PayrollUI?.openPayrollClosure?.(),
    'undo-payroll-closure': (closureId) => window.PayrollUI?.undoPayrollClosure?.(closureId),
    'prepare-payroll-correction': (closureId) => window.PayrollUI?.preparePayrollCorrection?.(closureId),
    'open-payroll-history-detail': (closureId) => window.PayrollUI?.openPayrollHistoryDetail?.(closureId),
    'close-payroll-history-detail': () => window.PayrollUI?.closePayrollHistoryDetail?.(),
    'print-payroll-history-detail': () => window.PayrollUI?.printPayrollHistoryDetail?.(),
    'remove-duplicate-payroll-closure': (closureId) => window.PayrollUI?.removeDuplicatePayrollClosure?.(closureId),
    'start-payroll-registration': (period, target) => window.PayrollUI?.startPayrollRegistration?.(
        period,
        target.dataset.supersedesId || null
    ),
    'cancel-payroll-registration': () => window.PayrollUI?.cancelPayrollRegistration?.(),
    'set-payroll-registration-loan-mode': (mode) => window.PayrollUI?.setPayrollRegistrationLoanMode?.(mode),
    'previous-payroll-history-page': () => window.PayrollUI?.loadPayrollHistory?.({ direction: 'previous' }),
    'next-payroll-history-page': () => window.PayrollUI?.loadPayrollHistory?.({ direction: 'next' }),
    'refresh-payroll-history': () => window.PayrollUI?.loadPayrollHistory?.({ force: true }),
    'toggle-payroll-loan-details': (_employeeId, target, event) => {
        event.preventDefault();
        event.stopPropagation();
        const group = target.closest('.payroll-loan-group');
        if (!group) return;
        group.open = !group.open;
        target.setAttribute('aria-expanded', String(group.open));
        target.setAttribute(
            'aria-label',
            `${group.open ? 'Ocultar' : 'Mostrar'} préstamos de ${group.querySelector('.payroll-loan-group__employee-copy strong')?.textContent || 'empleado'}`
        );
    },
    'toggle-remember-adjustment': (index, target) => window.PayrollUI?.toggleRememberGlobalAdjustment?.(
        target.dataset.kind,
        parseInt(index, 10),
        target.checked
    ),
    'add-desktop-adjustment': (kind, target) => window.PayrollUI?.addDesktopAdjustment?.(kind, target),
    'update-desktop-adjustment': (kind, target) => window.PayrollUI?.updateDesktopAdjustment?.(kind, target),
    'remove-desktop-adjustment': (kind, target) => window.PayrollUI?.removeDesktopAdjustment?.(kind, target),
    'pause-scheduled-adjustment': (_value, target) =>
        window.PayrollUI?.setScheduledAdjustmentPaused?.(
            target.dataset.scheduledReference,
            true
        ),
    'resume-scheduled-adjustment': (_value, target) =>
        window.PayrollUI?.setScheduledAdjustmentPaused?.(
            target.dataset.scheduledReference,
            false
        ),
    'set-scheduled-adjustment-group-period-selection': (_value, target) =>
        window.PayrollUI?.setScheduledAdjustmentGroupPeriodSelection?.(
            target.dataset.scheduledReference,
            target.dataset.selectionValue
        ),
    'save-scheduled-adjustment-edit': (_value, target) =>
        window.PayrollUI?.saveScheduledAdjustmentEdit?.(target.dataset.scheduledReference, target.closest('form')),
    'archive-scheduled-adjustment': (_value, target) =>
        window.PayrollUI?.archiveScheduledAdjustment?.(target.dataset.scheduledReference),
    'remove-scheduled-adjustment-plan': (_value, target) =>
        window.PayrollUI?.removeScheduledAdjustment?.(target.dataset.scheduledReference),
    'cancel-scheduled-adjustment-group': (_value, target) =>
        window.PayrollUI?.removeScheduledAdjustment?.(target.dataset.scheduledReference),
    'open-adjustment-employee-picker': (_value, target) => {
        window.PayrollUI?.openAdjustmentEmployeePicker?.(target);
    },
    'remove-adjustment-employee': (_value, target) => window.PayrollUI?.removeAdjustmentEmployee?.(
        target.dataset.employeeId,
        target
    ),
    'copy-export-json': () => window.PayrollUI?.copyExportJSON?.(),
    'download-export-json': () => window.PayrollUI?.downloadExportJSON?.(),
    'toggle-leader-adjustment': (_value, target) => togglePayrollLeaderAdjustment(target),
    'export-payroll-pdf': () => window.PayrollUI?.exportPayrollPDF?.(),
    'send-to-splitx': () => window.PayrollUI?.sendToSplitX?.(),
    'change-payroll-view-mode': (mode) => window.PayrollUI?.changePayrollViewMode?.(mode),
    'refresh-scoped-payroll-preview': () => window.PayrollUI?.refreshScopedPayrollPreview?.().catch?.(() => {})
};

function _handlePayrollClick(e) {
    if (handlePayrollLoanListFilter(e)) return;
    const summary = e.target.closest('[data-payroll-leader-details]');
    if (summary) {
        e.preventDefault();
        const details = summary.closest('details');
        details.open = !details.open;
        rememberPayrollLeaderAdjustmentExpansion(details);
        return;
    }
    const target = e.target.closest('[data-payroll-action]');
    if (!target) return;
    const action = target.dataset.payrollAction;
    const handler = _ACTION_MAP[action];
    if (!handler) return;
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    handler(arg, target, e);
}

function _handlePayrollKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target.closest('[data-payroll-action]');
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'A') return;
    if (target.getAttribute('role') !== 'button') return;
    e.preventDefault();
    _handlePayrollClick(e);
}

function _handlePayrollAdjustmentChoiceCapture(e) {
    if (!e.target.matches?.(
        '.payroll-adjustment-form input[name="scope"], '
        + '.payroll-adjustment-form input[name="type"], '
        + '.payroll-adjustment-form input[name="remembered"], '
        + '.payroll-adjustment-form input[name="installmentsEnabled"]'
    )) return;
    _handlePayrollAdjustmentInput(e);
}

function _handlePayrollLoanPercentageInput(event) {
    const input = event.target.closest?.('[data-payroll-loan-percentage], [data-payroll-loan-custom-amount]');
    if (!input) return;
    const panel = input.closest('.payroll-loan-mode');
    if (!panel) return;
    const id = String(input.dataset.id);
    const isPercentage = input.hasAttribute('data-payroll-loan-percentage');
    if (event.type === 'change') {
        if (!isPercentage) return; // The money field commits through its existing onchange handler.
        const percent = panel.dataset.pendingPercentage ?? input.value;
        delete panel.dataset.pendingPercentage;
        window.PayrollUI?.setPayrollLoanSalaryAmount?.(id, 'percentage', percent);
        return;
    }
    const salary = Number(panel.dataset.salaryAvailable) || 0;
    const debt = Number(panel.dataset.collectibleDebt) || 0;
    let amount;
    if (isPercentage) {
        const amounts = getPayrollLoanSalaryAmounts({ _montoBeforeLoans: salary }, debt, input.value);
        const error = panel.querySelector('[data-payroll-loan-percentage-error]');
        if (error) error.hidden = amounts.validPercentage;
        input.setAttribute('aria-invalid', String(!amounts.validPercentage));
        if (!amounts.validPercentage) {
            payrollLoanPercentageDrafts.set(id, { value: input.value, error: 'Indica un porcentaje entre 0 y 100.' });
            return;
        }
        payrollLoanPercentageDrafts.delete(id);
        panel.dataset.pendingPercentage = input.value;
        amount = amounts.suggested;
        const money = panel.querySelector('[data-payroll-loan-custom-amount]');
        if (money) money.value = amount.toFixed(2);
    } else {
        const parsed = parsePayrollLoanAmount(input.value);
        if (parsed === null) return;
        amount = Math.min(parsed, debt);
        payrollLoanPercentageDrafts.delete(id);
        delete panel.dataset.pendingPercentage;
    }
    const equivalent = getPayrollLoanEquivalentPercentage(amount, salary);
    const error = panel.querySelector('[data-payroll-loan-percentage-error]');
    if (error) error.hidden = true;
    panel.querySelectorAll('[data-payroll-loan-percentage]').forEach(control => {
        if (control === input && control.type === 'number') return;
        control.value = control.type === 'range' ? Math.min(100, equivalent || 0) : equivalent === null ? '' : Number(equivalent.toFixed(4));
        control.setAttribute('aria-invalid', 'false');
        if (control.type === 'range') control.setAttribute('aria-valuetext', equivalent === null ? 'Sin sueldo disponible' : `${Number(equivalent.toFixed(4))} % del sueldo disponible`);
    });
    const net = panel.querySelector('[data-payroll-loan-live-net]');
    if (net) {
        net.textContent = formatCurrency(salary - amount);
        net.classList.toggle('is-negative', salary - amount < -0.004);
    }
}

function _handlePayrollAdjustmentInput(e) {
    if (e.type === 'change' && e.target.matches?.('[data-payroll-adjustment-period-selection]')) {
        window.PayrollUI?.setScheduledAdjustmentPeriodSelection?.(
            e.target.dataset.scheduledReference,
            e.target.value
        );
        return;
    }
    const historyFilter = e.target.dataset.payrollHistoryFilter;
    if (historyFilter && e.type === 'change') {
        window.PayrollUI?.setPayrollHistoryFilter?.(historyFilter, e.target.value);
        return;
    }
    const historyDetailFilter = e.target.dataset.payrollHistoryDetailFilter;
    if (historyDetailFilter && e.type === 'change') {
        const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        window.PayrollUI?.setPayrollHistoryDetailFilter?.(historyDetailFilter, value);
        return;
    }
    const form = e.target.closest('.payroll-adjustment-form');
    if (!form) return;
    updateAdjustmentFormPresentation(
        form,
        latestPayrollPreviewRows,
        getState().positions || []
    );
}

let _payrollDelegationAttached = false;

export function init(ctx) {
    resetPayrollHistoryState();
    payrollShareModal?.close(); payrollShareModal = null;
    payrollReviewFiltersExpanded = false;
    resetPayrollLoanListFilters();
    unsubscribeRuntimeInvalidation?.();
    payrollLoanAmountDrafts.clear();
    payrollLoanPercentageDrafts.clear();
    context = ctx;
    payrollService = ctx.services.payroll;
    payrollRuntime = ctx.services.payrollRuntime || null;
    unsubscribeRuntimeInvalidation = payrollRuntime?.subscribeInvalidation?.(change => {
        payrollShareModal?.close(); payrollShareModal = null;
        if (change?.reason === 'config-changed') {
            context?.render?.();
            return;
        }
        resetPayrollHistoryState();
        latestPayrollPreviewRows = [];
        payrollLoanAmountDrafts.clear();
        payrollLoanPercentageDrafts.clear();
        clearPayrollAdjustmentPeriodRuntime();
        const state = getState();
        if (state?.exportConfig) {
            stateManager.batchSetState(() => {
                state.exportConfig.payrollAdjustmentComposerScopes = {};
                state.exportConfig.payrollGuideStep = 'period';
                state.exportConfig.collapsedSteps = [];
                state.exportConfig.payrollLoanSelection = [];
                state.exportConfig.payrollLoanExpandedEmployees = [];
                state.exportConfig.deductions = [];
                state.exportConfig.bonuses = [];
                state.exportConfig.rememberedGlobalsHydrated = false;
                delete state.exportConfig.payrollAdjustmentPeriodSelections;
                delete state.exportConfig.payrollSummaryExpanded;
                delete state.exportConfig.payrollMobileSummaryExpanded;
            });
        }
        context?.render?.();
    }) || null;
    if (ctx.state?.exportConfig) {
        delete ctx.state.exportConfig.payrollAdjustmentPeriodSelections;
        delete ctx.state.exportConfig.payrollGuideStep;
        delete ctx.state.exportConfig.collapsedSteps;
        delete ctx.state.exportConfig.payrollSummaryExpanded;
        delete ctx.state.exportConfig.payrollMobileSummaryExpanded;
    }
    if (!_payrollDelegationAttached) {
        document.addEventListener('input', _handlePayrollAdjustmentChoiceCapture, true);
        document.addEventListener('change', _handlePayrollAdjustmentChoiceCapture, true);
        document.addEventListener('click', _handlePayrollClick);
        document.addEventListener('keydown', _handlePayrollKeydown);
        document.addEventListener('input', _handlePayrollAdjustmentInput);
        document.addEventListener('input', _handlePayrollLoanPercentageInput);
        document.addEventListener('change', _handlePayrollLoanPercentageInput);
        document.addEventListener('input', handlePayrollLoanListFilter);
        document.addEventListener('change', handlePayrollLoanListFilter);
        document.addEventListener('toggle', event => rememberPayrollLeaderAdjustmentExpansion(event.target), true);
        document.addEventListener('change', _handlePayrollAdjustmentInput);
        _payrollDelegationAttached = true;
    }
}

function getState() {
    return context.state;
}

function renderPayrollMobileSummary({ expanded, periodStart, periodEnd, employeeCount, total, invalid, zero }) {
    return `<button type="button" class="payroll-guide-summary__mobile-toggle"
                    data-payroll-action="toggle-payroll-mobile-summary"
                    aria-expanded="${expanded}"
                    aria-label="${expanded ? 'Ocultar' : 'Mostrar'} resumen y opciones de exportación">
        <span class="payroll-guide-summary__mobile-meta">
            <strong>${formatDateShort(periodStart)} – ${formatDateShort(periodEnd)}</strong>
            <small>${employeeCount} empleados</small>
        </span>
        <span class="payroll-guide-summary__mobile-total"><small>Total neto</small><strong>${formatCurrency(total)}</strong></span>
        <span class="payroll-guide-summary__mobile-state ${invalid ? 'is-invalid' : zero ? 'is-warning' : 'is-valid'}">
            <i aria-hidden="true"></i>${invalid || zero ? 'Revisar' : 'Listo'}
        </span>
        <span class="payroll-guide-summary__mobile-label">${expanded ? 'Ocultar' : 'Resumen y exportar'}
            ${icons.get(expanded ? 'chevron-up' : 'chevron-down', { size: 15 })}
        </span>
    </button>`;
}

function getSummaryAmountClass(amount, nonZeroClass) {
    return Math.abs(Number(amount) || 0) < 0.005 ? 'is-zero' : nonZeroClass;
}

function renderPayrollLeaderFilters(leaders, leaderId, hoursScope, selectId) {
    if (!leaders.length) return '';
    const active = leaders.find(leader => String(leader.id) === String(leaderId));
    return `<div class="payroll-review-filter-fields">
        <label><span>Líder</span><select id="${selectId}" name="leaderFilter" aria-label="Filtrar por líder" data-ui-change="setLeaderFilter">
            <option value="all" ${!active ? 'selected' : ''}>Todos</option>
            ${leaders.map(leader => `<option value="${escapeHTML(String(leader.id))}" ${String(leader.id) === String(leaderId) ? 'selected' : ''}>${escapeHTML(leader.name || 'Líder')}</option>`).join('')}
        </select></label>
        ${active ? `<label><span>Incluir</span><select data-payroll-hours-scope name="leaderHoursScope" aria-label="Trabajo incluido en la nómina" data-ui-change="setLeaderHoursScope">
            ${[['payroll', 'En nómina'], ['all', 'Todos sus puestos'], ['leader', `Solo puestos de ${active.name || 'este líder'}`]].map(([value, label]) => `<option value="${value}" ${normalizeLeaderHoursScope(hoursScope) === value ? 'selected' : ''}>${escapeHTML(label)}</option>`).join('')}
        </select></label>` : ''}
    </div>`;
}

const payrollShareSymbol = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-4 4 4-4 4 4M5 13v7h14v-7"/></svg>`;

function renderPayrollReviewControls({ selection, leaderId, count, total, invalid }) {
    const active = selection.enabled || selection.excludedIds?.length;
    return `<div class="payroll-review-secondary-controls">
        <button type="button" class="payroll-review-filter-toggle ${active ? 'is-active' : ''}" data-payroll-action="toggle-payroll-review-filters" aria-expanded="${payrollReviewFiltersExpanded}" aria-controls="payroll-review-extra-filters" aria-label="${active ? 'Filtros activos' : 'Filtros'}"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 7h16M4 17h16M8 4v6m8 4v6"/></svg><span>Filtros</span>${active ? '<i class="payroll-review-filter-dot" aria-hidden="true"></i>' : ''} <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="${payrollReviewFiltersExpanded ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'}"/></svg></button>
        <button type="button" class="payroll-review-share" data-payroll-action="open-payroll-share" ${invalid ? 'disabled aria-disabled="true"' : ''}>${payrollShareSymbol} Compartir</button>
    </div>
    <div id="payroll-review-extra-filters" class="payroll-review-extra-filters" ${payrollReviewFiltersExpanded ? '' : 'hidden'}>
        ${leaderId && leaderId !== 'all' ? `<span class="payroll-review-filter-chip" role="status"><span>${count} de ${total} empleados</span>
            <button type="button" data-payroll-action="clear-payroll-leader-filter" aria-label="Quitar filtro de líder"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button></span>` : ''}
        ${renderPayrollReviewEmployeeFilter(selection)}
    </div>`;
}

export function togglePayrollReviewFilters() {
    payrollReviewFiltersExpanded = !payrollReviewFiltersExpanded;
    context.render();
    document.querySelector('[data-payroll-action="toggle-payroll-review-filters"]')?.focus({ preventScroll: true });
}

export function openPayrollShare() {
    const snapshot = () => {
        const rows = getEffectiveExportRows();
        if (!rows) return null;
        const state = getState(), view = getScopedPayrollView();
        return JSON.stringify([view?.enabled ? view.projectId : 'legacy', view?.period || [state.exportConfig.periodStart, state.exportConfig.periodEnd],
            state.exportConfig.leaderFilter, state.exportConfig.leaderHoursScope, rows, payrollLeaderAdjustmentView(view)]);
    };
    const rows = getEffectiveExportRows();
    if (!rows) return;
    if ((!rows.length && !payrollLeaderAdjustmentView(getScopedPayrollView()).length) || getInvalidPayrollLoanRows(rows).length) {
        window.showNotification?.(!rows.length ? 'No hay empleados incluidos para compartir.' : 'Revisa los pagos negativos antes de compartir.', 'warning');
        return;
    }
    const captured = snapshot();
    const symbol = path => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
    const actions = [
        ['splitx', 'Abrir en SplitX', symbol('M14 3h7v7m-1-6L10 14M10 3H3v18h18v-7'), sendToSplitX],
        ['copy', 'Copiar JSON', symbol('M8 8h12v12H8zM16 8V4H4v12h4'), copyExportJSON],
        ['pdf', 'Exportar PDF', symbol('M14 2H5v20h14V7l-5-5v5h5M8 12h8m-8 4h8'), exportPayrollPDF],
        ['download', 'Descargar JSON', symbol('M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4'), downloadExportJSON]
    ];
    payrollShareModal?.close();
    const modal = new Modal({ title: 'Compartir nómina', size: 'small',
        content: `<div class="payroll-share-actions">${actions.map(([id, label, icon]) => `<button type="button" data-payroll-share-export="${id}" ${!rows.length && id !== 'pdf' ? 'disabled' : ''}>${icon}<span>${label}</span></button>`).join('')}</div><p class="payroll-share-error" role="alert" hidden></p>`,
        onClose: () => { if (payrollShareModal === modal) payrollShareModal = null; }
    });
    payrollShareModal = modal;
    modal.open();
    modal.element.addEventListener('click', event => {
        const button = event.target.closest('[data-payroll-share-export]');
        if (!button || !modal.isOpen) return;
        if (snapshot() !== captured) {
            const error = modal.element.querySelector('.payroll-share-error');
            error.textContent = 'Cambió la nómina. Cierra y vuelve a abrir Compartir.'; error.hidden = false;
            return;
        }
        const action = actions.find(([id]) => id === button.dataset.payrollShareExport);
        if (!action) return;
        modal.close();
        action[3](); // Within the user gesture: preserve clipboard/popup activation.
    });
}

function payrollPeriodKey(periodStart, periodEnd, projectId = null) {
    const prefix = projectId ? `${projectId}:` : '';
    return `${prefix}${String(periodStart || '')}:${String(periodEnd || '')}`;
}

function getPayrollRemoteAvailability() {
    const authenticated = Boolean(globalThis.currentUser);
    const online = globalThis.navigator?.onLine !== false;
    return {
        available: authenticated && online,
        authenticated,
        online,
        key: `${authenticated ? 'auth' : 'anon'}:${online ? 'online' : 'offline'}`
    };
}

function canUsePayrollRemote() {
    return getPayrollRemoteAvailability().available;
}

function payrollRemoteUnavailableError(availability) {
    const error = new Error(availability.online
        ? 'Inicia sesión para verificar el historial remoto de nómina.'
        : 'Sin conexión: mostrando historial local sin verificación remota.');
    error.code = availability.online
        ? 'PAYROLL_HISTORY_AUTH_REQUIRED'
        : 'PAYROLL_HISTORY_OFFLINE';
    error.expectedRemoteUnavailable = true;
    return error;
}

function requestPayrollPeriodClosures(periodStart, periodEnd, { force = false, projectId = null } = {}) {
    const key = payrollPeriodKey(periodStart, periodEnd, projectId);
    const availability = getPayrollRemoteAvailability();
    if (payrollPeriodClosureCache.key !== key) {
        payrollPeriodClosureCache = {
            key,
            items: [],
            ready: false,
            loading: false,
            error: null,
            availabilityKey: null
        };
    }
    if ((payrollPeriodClosureCache.ready && !force) || payrollPeriodClosureCache.loading) {
        return payrollPeriodClosureCache;
    }
    if (!force && payrollPeriodClosureCache.error
        && payrollPeriodClosureCache.availabilityKey === availability.key) {
        return payrollPeriodClosureCache;
    }
    payrollPeriodClosureCache.loading = true;
    payrollPeriodClosureCache.error = null;
    payrollPeriodClosureCache.availabilityKey = availability.key;
    Promise.resolve()
        .then(async () => {
            if (!availability.available) {
                return {
                    items: await payrollClosureStore.getByPeriod(periodStart, periodEnd),
                    ready: false,
                    error: payrollRemoteUnavailableError(availability)
                };
            }
            await payrollClosureSync.pullPeriod(periodStart, periodEnd);
            return {
                items: await payrollClosureStore.getByPeriod(periodStart, periodEnd),
                ready: true,
                error: null
            };
        })
        .then(result => {
            if (payrollPeriodClosureCache.key !== key) return;
            payrollPeriodClosureCache = {
                key,
                items: result.items,
                ready: result.ready,
                loading: false,
                error: result.error,
                availabilityKey: availability.key
            };
            context?.render?.();
        })
        .catch(async error => {
            if (payrollPeriodClosureCache.key !== key) return;
            let items = payrollPeriodClosureCache.items;
            try {
                items = await payrollClosureStore.getByPeriod(periodStart, periodEnd);
            } catch (_) {}
            if (payrollPeriodClosureCache.key !== key) return;
            payrollPeriodClosureCache = {
                key,
                items,
                ready: false,
                loading: false,
                error,
                availabilityKey: availability.key
            };
            console.warn('No se pudo cargar el historial de nómina:', error);
            context?.render?.();
        });
    return payrollPeriodClosureCache;
}

function updatePayrollPeriodClosureCache(closure) {
    const key = payrollPeriodKey(closure.periodStart, closure.periodEnd, closure.projectId);
    if (payrollPeriodClosureCache.key !== key) return;
    const byId = new Map(payrollPeriodClosureCache.items.map(item => [item.id, item]));
    byId.set(closure.id, closure);
    payrollPeriodClosureCache = {
        key,
        items: [...byId.values()],
        ready: true,
        loading: false,
        error: null,
        availabilityKey: getPayrollRemoteAvailability().key
    };
}

function getScopedPayrollView() {
    return payrollRuntime?.getCurrentView?.() || null;
}

function getEmployeesWithDeductions() {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const isScoped = Boolean(scopedView?.enabled);
    const activeProjectId = isScoped ? scopedView.projectId : null;
    const operationScope = (isScoped && activeProjectId)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: String(activeProjectId) }
        : null;
    let employees = state.employees || [];
    if (operationScope) {
        employees = employees.filter(e => entityInScope(e, operationScope));
    }
    return employees.filter(e => filterLegacyEmployeeAdjustments(e.deductions).length > 0);
}

function getEmployeesWithBonuses() {
    const state = getState();
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const activeProjectId = isScoped ? scopedView.projectId : null;
    const operationScope = (isScoped && activeProjectId)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: String(activeProjectId) }
        : null;
    let employees = state.employees || [];
    if (operationScope) {
        employees = employees.filter(e => entityInScope(e, operationScope));
    }
    return employees.filter(e => filterLegacyEmployeeAdjustments(e.bonuses).length > 0);
}

function getLeaderFilteredEmployees(state) {
    return getPayrollEmployeesForPeriod(
        state,
        state.exportConfig.periodStart,
        state.exportConfig.periodEnd
    );
}

function getScopedProjectEmployees(projectId, state = getState()) {
    if (!projectId) return [];
    const activePid = String(projectId).trim();
    const opScope = { ...captureEntityProjectScope(), enabled: true, projectId: activePid };
    return (state?.employees || []).filter(e => entityInScope(e, opScope));
}

function getScopedEffectivePreviewRows(scopedView = null, state = getState()) {
    const view = scopedView || payrollRuntime?.getCurrentView?.();
    if (!view?.enabled || view.status !== 'ready' || view.previewStale) {
        return [];
    }
    const baseRows = view.previewRows || [];
    const activePid = view.projectId ? String(view.projectId).trim() : null;
    if (!activePid) return baseRows;

    const scopedEmployees = getScopedProjectEmployees(activePid, state);
    const periodEnd = view.period?.periodEnd || state?.exportConfig?.periodEnd || null;
    const registration = getActivePayrollRegistration(
        state?.exportConfig?.payrollRegistration,
        view.period?.periodStart,
        view.period?.periodEnd
    );
    const selection = registration ? [] : (state?.exportConfig?.payrollLoanSelection || []);
    const rows = applyPayrollLoanDeductions(baseRows, scopedEmployees, selection, periodEnd);
    return registration
        ? applyRegistrationLoans(
            rows,
            collectRegistrationPayments(scopedEmployees, registration.periodStart, registration.periodEnd),
            registration.loanMode
        )
        : rows;
}

/** Registro de un periodo ya pagado para la vista actual (o null). */
function payrollRegistrationView(state, periodStart, periodEnd, employees, rows) {
    const registration = normalizePayrollRegistration(state?.exportConfig?.payrollRegistration);
    if (!registration) return null;
    const active = Boolean(getActivePayrollRegistration(registration, periodStart, periodEnd));
    const summary = summarizeRegistrationPayments(
        collectRegistrationPayments(employees, registration.periodStart, registration.periodEnd),
        rows,
        collectExcludedRegistrationPayments(employees, registration.periodStart, registration.periodEnd)
    );
    return { registration, active, summary, excess: active ? registrationExcessRows(rows) : [] };
}

function registrationStepDetail(view) {
    if (view.registration.loanMode === REGISTRATION_LOAN_MODE.NONE) return 'Sin préstamos';
    return `${view.summary.count} ${view.summary.count === 1 ? 'abono anotado' : 'abonos anotados'}`;
}

/** Líderes de la obra y del trabajo histórico del período (para el filtro). */
function getScopedPayrollLeaders(view, state = getState()) {
    const activePid = view?.projectId ? String(view.projectId).trim() : null;
    const scope = activePid ? { ...captureEntityProjectScope(), enabled: true, projectId: activePid } : null;
    const leaderIds = new Set((state?.positions || [])
        .filter(position => !scope || entityInScope(position, scope))
        .map(position => position?.leaderId)
        .filter(id => id != null && id !== '')
        .map(String));
    for (const employee of state?.employees || []) {
        if (scope && !entityInScope(employee, scope)) continue;
        for (const assignment of Object.values(employee.positionAssignments || {})) {
            if (assignment.workLeaderId) leaderIds.add(String(assignment.workLeaderId));
            if (assignment.isLoanPosition && assignment.payerLeaderId) leaderIds.add(String(assignment.payerLeaderId));
        }
    }
    const periodLeaders = new Map();
    if (view?.status === 'ready' && !view.previewStale) {
        for (const row of view.previewRows || []) {
            for (const part of row._positionBreakdown || []) {
                if (part.assignmentSchemaVersion !== 1) continue;
                for (const [id, name] of [[part.workLeaderId, part.workLeaderName], [part.payerLeaderId, part.payerLeaderName]]) {
                    if (id == null || id === '') continue;
                    leaderIds.add(String(id));
                    periodLeaders.set(String(id), { id: String(id), name: name || 'Líder del período', active: false });
                }
            }
        }
    }
    const available = new Map(periodLeaders);
    for (const leader of state?.leaders || []) {
        if (!leader || scope && !entityInScope(leader, scope) || !leaderIds.has(String(leader.id))) continue;
        if (leader.active !== false || periodLeaders.has(String(leader.id))) available.set(String(leader.id), leader);
    }
    return [...available.values()]
        .sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'es'));
}

/** Líder elegido; uno que no pertenece a esta obra equivale a «Todos». */
function getScopedLeaderFilter(view, state = getState()) {
    const leaderId = String(state?.exportConfig?.leaderFilter || 'all');
    if (leaderId === 'all') return 'all';
    return getScopedPayrollLeaders(view, state).some(leader => String(leader.id) === leaderId) ? leaderId : 'all';
}

/**
 * Filas que se revisan y se exportan: bonificaciones, deducciones y préstamos
 * según sus casillas en la vista previa, y solo los empleados del líder
 * elegido. El cierre usa byLeader:false (siempre cierra la obra completa).
 */
function getScopedReviewRows(view = null, state = getState(), { byLeader = true, withInclusion = true, withEmployeeSelection = true } = {}) {
    const resolved = view || payrollRuntime?.getCurrentView?.();
    const effective = getScopedEffectivePreviewRows(resolved, state);
    const rows = withInclusion
        ? applyPayrollPreviewInclusion(effective, state?.exportConfig?.payrollPreviewInclusion)
        : effective;
    if (!byLeader) return rows;
    const byTeam = filterPayrollRowsByLeader(rows, {
        leaderId: getScopedLeaderFilter(resolved, state),
        positions: state?.positions || [],
        employees: getScopedProjectEmployees(resolved?.projectId, state),
        hoursScope: state?.exportConfig?.leaderHoursScope
    });
    return withEmployeeSelection ? filterPayrollReviewEmployees(byTeam, payrollReviewEmployeeSelection(resolved, state)) : byTeam;
}

function payrollReviewEmployeeSelection(view, state = getState()) {
    const scoped = Boolean(view?.enabled);
    const selectionContext = { ...reviewExclusionContext(view, state),
        employees: scoped ? getScopedProjectEmployees(view.projectId, state) : state.employees };
    return { ...getPayrollReviewEmployeeSelection(state.exportConfig.payrollReviewEmployees, selectionContext),
        excludedIds: getPayrollReviewExclusions(state.exportConfig.payrollReviewEmployeeExclusions, selectionContext) };
}

function payrollLeaderAdjustmentView(view = null, state = getState(), { all = false } = {}) {
    const scoped = Boolean(view?.enabled);
    const periodStart = scoped ? view.period?.periodStart : state.exportConfig.periodStart;
    const periodEnd = scoped ? view.period?.periodEnd : state.exportConfig.periodEnd;
    const rows = scoped ? getScopedReviewRows(view, state, { byLeader: false }) : generateExportData({ byLeader: false });
    const groups = buildPayrollLeaderAdjustments(rows, {
        ownerId: globalThis.currentUser?.uid || 'local', projectId: scoped ? view.projectId : 'legacy', periodStart, periodEnd,
        positions: state.positions || [], employees: scoped ? getScopedProjectEmployees(view.projectId, state) : state.employees,
        selections: state.exportConfig.payrollLeaderAdjustments || {}
    });
    const leaderId = scoped ? getScopedLeaderFilter(view, state) : String(state.exportConfig.leaderFilter || 'all');
    return all || leaderId === 'all' ? groups : groups.filter(group => group.leaderId === leaderId);
}

export function togglePayrollLeaderAdjustment(target) {
    rememberPayrollLeaderAdjustmentExpansion(target.closest('.payroll-leader-adjustment')?.querySelector('details'));
    const state = getState(), view = getScopedPayrollView();
    if (isPayrollReviewPartial(payrollReviewEmployeeSelection(view, state))) return;
    const group = payrollLeaderAdjustmentView(view, state)[Number(target.dataset.payrollLeaderAdjustment)];
    if (!group) return;
    stateManager.setState({ exportConfig: { ...state.exportConfig,
        payrollLeaderAdjustments: { ...(state.exportConfig.payrollLeaderAdjustments || {}), [group.key]: target.checked },
        payrollPaidConfirmation: null
    } });
    context.saveToLocalStorage?.(); context.render();
}

/**
 * Top-level Nómina tab. Mirrors the Reports tab pattern: a header with two
 * sub-tab buttons that switch the inner view between the existing payroll
 * generator and the new Cuentas-por-Cobrar (loans ledger).
 */
function PayrollViewSwitcher(mode) {
    return `
        <div class="date-controls payroll-view-switcher">
            <div class="view-controls">
                <button type="button"
                        class="view-btn ${mode === 'generator' ? 'active' : ''}"
                        data-payroll-action="change-payroll-view-mode"
                        data-value="generator"
                        aria-label="Generar Nómina">
                    ${icons.get('payroll')}
                    <span class="label-full">Generar Nómina</span>
                    <span class="label-short">Nómina</span>
                </button>
                <button type="button"
                        class="view-btn ${mode === 'ledger' ? 'active' : ''}"
                        data-payroll-action="change-payroll-view-mode"
                        data-value="ledger"
                        aria-label="Préstamos y adelantos">
                    ${icons.get('dollar')}
                    <span class="label-full">Préstamos / Adelantos</span>
                    <span class="label-short">Préstamos</span>
                </button>
                <button type="button"
                        class="view-btn ${mode === 'history' ? 'active' : ''}"
                        data-payroll-action="change-payroll-view-mode"
                        data-value="history"
                        aria-label="Historial de nómina">
                    ${icons.get('calendar')}
                    <span>Historial</span>
                </button>
            </div>
        </div>
    `;
}

export function PayrollTab() {
    ensureCss('payroll');
    const state = getState();
    const mode = state.payrollViewMode || 'generator';
    // F1 R02 / F1.8 frozen gate: loans must remain reachable even when
    // project payroll configuration is unavailable. Resolve ledger first.
    if (mode === 'ledger') return renderLoansLedger();
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (scopedView?.enabled) {
        const body = mode === 'history' ? PayrollHistoryTab() : ScopedPayrollTab(scopedView);
        return `<div>${PayrollViewSwitcher(mode)}${body}</div>`;
    }
    // Con obras activas, el generador legacy no puede calcular (lanza
    // LegacyPayrollUnavailableError). Mientras la obra no está lista (arranque,
    // datos remotos aplicándose) se muestra un estado de carga.
    if (isProjectsEnabled()) {
        const body = mode === 'history' ? PayrollHistoryTab() : ScopedPayrollPendingTab();
        return `<div>${PayrollViewSwitcher(mode)}${body}</div>`;
    }

    return `
        <div>
            ${PayrollViewSwitcher(mode)}
            ${mode === 'history' ? PayrollHistoryTab() : PayrollGeneratorTab()}
        </div>
    `;
}

function ScopedPayrollPendingTab() {
    return `
        <div class="payroll-generator payroll-project-preview payroll-loading-placeholder" aria-busy="true" role="status" style="min-height: 400px;">
            <div class="payroll-generator__header">
                <div>
                    <h2><span>Nómina</span></h2>
                    <p>Preparando la nómina de la obra…</p>
                </div>
            </div>
        </div>
    `;
}

let scopedPreviewRefreshKey = null;
function ScopedPayrollTab(view) {
    const statusMarkup = renderScopedPayrollStatus(view);
    if (statusMarkup !== null) return statusMarkup;

    const state = getState();
    const exportConfig = state?.exportConfig || {};
    const mobileSummaryExpanded = Boolean(exportConfig.payrollMobileSummaryExpanded);
    const { guideStep, guideStepIndex, previousGuideStep, nextGuideStep } = getScopedPayrollGuideStep(exportConfig);

    const period = view.period || resolvePayrollPeriod(view.config.payPeriod, new Date());
    const configuredPeriod = resolvePayrollPeriod(view.config.payPeriod, new Date());
    const activePreset = view.preset || (period.periodStart === configuredPeriod.periodStart && period.periodEnd === configuredPeriod.periodEnd ? 'payPeriod' : (exportConfig.activePreset || null));
    const {
        rows, sourceRows, allRowsCount, leaderAdjustments, leaders, leaderFilter, activeLeader,
        leaderHoursScope, previewInclusion, reviewEmployeeSelection, displayRows
    } = getScopedPayrollReviewData(view, state, exportConfig);
    const { totalAmount, grossAmount, bonusAmount, deductionAmount, loanAmount, dayHours, totalDays, getReviewNet, invalidNetRows, hasInvalidNetRows } = summarizeScopedPayrollRows(rows, view);
    const isStepCollapsed = (id) => (exportConfig.collapsedSteps || []).includes(id);

    const scopedEmployees = getScopedProjectEmployees(view.projectId, state);
    const loanSummary = summarizePayrollLoans(
        scopedEmployees,
        exportConfig.payrollLoanSelection || [],
        period.periodEnd
    );
    const closureState = currentPayrollClosureState();
    const historicalPositionProblems = scopedHistoricalPositionProblems(view);
    const registrationView = payrollRegistrationView(
        state,
        period.periodStart,
        period.periodEnd,
        scopedEmployees,
        getScopedReviewRows(view, state, { byLeader: false })
    );
    const activeRegistration = registrationView?.active ? registrationView : null;

    const guideItems = buildScopedPayrollGuideItems({
        period, deductionAmount, bonusAmount, activeRegistration, loanSummary, rows
    });

    return (renderScopedPayrollHeader({
        view, registrationView, guideItems, guideStep, guideStepIndex, historicalPositionProblems
    }) +
        renderScopedPayrollPeriod(guideStep, view, isStepCollapsed, period, activePreset) +
        renderScopedPayrollAdjustmentsAndLoans({
            guideStep, state, rows, period, activeRegistration, scopedEmployees, view, leaderFilter,
            exportConfig, previewInclusion
        }) +
        renderScopedPayrollReview({
            guideStep, rows, leaders, leaderFilter, leaderHoursScope, reviewEmployeeSelection, allRowsCount,
            hasInvalidNetRows, invalidNetRows, displayRows, dayHours, view, sourceRows, state,
            previewInclusion, activeLeader, leaderAdjustments, activeRegistration, closureState
        }) +
        renderScopedPayrollNavigationAndSummary({
            previousGuideStep, guideStep, nextGuideStep, mobileSummaryExpanded, period, rows, totalAmount,
            hasInvalidNetRows, historicalPositionProblems, invalidNetRows, getReviewNet, activeLeader,
            totalDays, grossAmount, deductionAmount, bonusAmount, activeRegistration, loanAmount, view
        }) +
        renderScopedPayrollClosingActions(activeRegistration, closureState, hasInvalidNetRows, historicalPositionProblems));
}

function getScopedPayrollReviewData(view, state, exportConfig) {
    const rows = getScopedReviewRows(view, state);
    const sourceRows = getScopedReviewRows(view, state, { withInclusion: false, withEmployeeSelection: false });
    const allRowsCount = getScopedReviewRows(view, state, { byLeader: false }).length;
    const leaderAdjustments = payrollLeaderAdjustmentView(view, state);
    const leaders = getScopedPayrollLeaders(view, state);
    const leaderFilter = getScopedLeaderFilter(view, state);
    const activeLeader = leaders.find(leader => String(leader.id) === leaderFilter) || null;
    const leaderHoursScope = normalizeLeaderHoursScope(exportConfig.leaderHoursScope);
    const previewInclusion = getPayrollPreviewInclusion(exportConfig.payrollPreviewInclusion);
    const reviewEmployeeSelection = payrollReviewEmployeeSelection(view, state);
    const displayRows = filterPayrollReviewEmployees(getScopedReviewRows(view, state, { withEmployeeSelection: false }),
        { ...reviewEmployeeSelection, excludedIds: [] });
    return {
        rows, sourceRows, allRowsCount, leaderAdjustments, leaders, leaderFilter, activeLeader,
        leaderHoursScope, previewInclusion, reviewEmployeeSelection, displayRows
    };
}

function getScopedPayrollGuideStep(exportConfig) {
    const guideSteps = ['period', 'deductions', 'bonuses', 'loans', 'review'];
    const guideStep = guideSteps.includes(exportConfig.payrollGuideStep)
        ? exportConfig.payrollGuideStep
        : 'period';
    const guideStepIndex = guideSteps.indexOf(guideStep);
    const previousGuideStep = guideSteps[Math.max(guideStepIndex - 1, 0)];
    const nextGuideStep = guideSteps[Math.min(guideStepIndex + 1, guideSteps.length - 1)];
    return { guideStep, guideStepIndex, previousGuideStep, nextGuideStep };
}

function buildScopedPayrollGuideItems({ period, deductionAmount, bonusAmount, activeRegistration, loanSummary, rows }) {
    const guideItems = [
        ['period', '1', 'Período', `${formatDateShort(period.periodStart)} – ${formatDateShort(period.periodEnd)}`, 'Período'],
        ['deductions', '2', 'Deducciones', deductionAmount > 0 ? `${formatCurrency(deductionAmount)} aplicado` : '$0.00', 'Deducc.'],
        ['bonuses', '3', 'Bonificaciones', bonusAmount > 0 ? `${formatCurrency(bonusAmount)} agregado` : '$0.00', 'Bonos'],
        ['loans', '4', 'Préstamos', activeRegistration ? registrationStepDetail(activeRegistration) : `${loanSummary.selectedCount} seleccionados`, 'Préstamos'],
        ['review', '5', 'Vista previa', `${rows.length} empleados`, 'Vista']
    ];
    return guideItems;
}

function renderScopedPayrollStatus(view) {
    // Sin período vigente (primera carga o la configuración de la obra cambió):
    // se genera una vez por configuración, sin reintentos en cada render.
    const refreshKey = `${view.projectId}:${view.config?.updatedAt || ''}`;
    if (view.status === 'idle' || (view.status === 'ready' && !view.previewStale && !view.period && scopedPreviewRefreshKey !== refreshKey)) {
        scopedPreviewRefreshKey = refreshKey;
        queueMicrotask(() => refreshScopedPayrollPreview().catch(() => {}));
    }
    const errorMessage = view.error?.message || `Payroll config unavailable for project "${view.projectId}"`;
    if (view.status === 'unavailable') {
        return `
            <section class="payroll-project-preview" data-project-id="${escapeHTML(view.projectId)}">
                <h2>Nómina del proyecto</h2>
                <div role="alert">${escapeHTML(errorMessage)}</div>
            </section>
        `;
    }
    if (view.status !== 'ready') {
        return `
            <div class="payroll-generator payroll-project-preview payroll-loading-placeholder" data-project-id="${escapeHTML(view.projectId)}" aria-busy="true" style="min-height: 400px;">
                <div class="payroll-generator__header">
                    <div>
                        <h2>
                            <span>Nómina · ${escapeHTML(view.projectId)}</span>
                        </h2>
                        <p>Cargando configuración de nómina para ${escapeHTML(view.projectId)}...</p>
                    </div>
                </div>
            </div>
        `;
    }
    if (view.previewStale) {
        return `
            <section class="payroll-generator payroll-project-preview" data-project-id="${escapeHTML(view.projectId)}">
                <div class="payroll-preview-stale">
                    <h2>Nómina · Actualizar cálculo</h2>
                    <p role="alert">${STALE_PAYROLL_MESSAGE}</p>
                    <p>Se conserva tu selección de préstamos.</p>
                    <button type="button" class="payroll-preview-stale__refresh"
                            data-payroll-action="refresh-scoped-payroll-preview">Actualizar vista previa</button>
                </div>
            </section>
        `;
    }
    return null;
}

function summarizeScopedPayrollRows(rows, view) {
    const totalAmount = rows.reduce((sum, row) => sum + (Number(row.monto) || 0), 0);
    const grossAmount = rows.reduce((sum, row) => sum + (Number(row._brutoOriginal) || 0), 0);
    const bonusAmount = rows.reduce((sum, row) => sum + (Number(row._bonuses) || 0), 0);
    const deductionAmount = rows.reduce((sum, row) => sum + (Number(row._deductions) || 0), 0);
    const loanAmount = rows.reduce((sum, row) => sum + (Number(row._loans) || 0), 0);
    const dayHours = view.config?.regularHoursPerDay || 8;
    const totalDays = rows.reduce((sum, row) => sum + payrollWorkedDays(row, dayHours), 0);
    const getReviewNet = (row) => Math.round((((Number(row?.monto) || 0) + Number.EPSILON) * 100)) / 100;
    const invalidNetRows = rows.filter(row => getReviewNet(row) < 0 || row._invalidLoanNet);
    const hasInvalidNetRows = invalidNetRows.length > 0;
    return { totalAmount, grossAmount, bonusAmount, deductionAmount, loanAmount, dayHours, totalDays, getReviewNet, invalidNetRows, hasInvalidNetRows };
}

function renderScopedPayrollHeader({
    view, registrationView, guideItems, guideStep, guideStepIndex, historicalPositionProblems
}) {
    return `
        <div class="payroll-generator payroll-project-preview" data-project-id="${escapeHTML(view.projectId)}">
            <!-- Header -->
            <div class="payroll-generator__header">
                <div>
                    <h2>
                        <span>Nómina · ${escapeHTML(view.projectId)}</span>
                    </h2>
                    <p>
                        Generador de nómina por obra con cálculo aislado. Tarifa y período de la obra activos.
                    </p>
                </div>
            </div>

            ${registrationView ? renderPayrollRegistrationBanner(registrationView.registration, { active: registrationView.active }) : ''}
            <div class="payroll-guided-layout">
                <nav class="payroll-guide-steps" aria-label="Pasos de nómina de la obra">
                    ${guideItems.map(([id, number, label, detail, mobileLabel], index) => `
                        <button type="button"
                                class="payroll-guide-step ${id === guideStep ? 'is-active' : ''} ${index < guideStepIndex ? 'is-complete' : ''} payroll-guide-step--${id}"
                                data-payroll-action="set-payroll-guide-step"
                                data-value="${id}"
                                aria-label="Paso ${number}: ${label}"
                                aria-current="${id === guideStep ? 'step' : 'false'}">
                            <span class="payroll-guide-step__number">${index < guideStepIndex ? '<svg class="payroll-step-check-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>' : number}</span>
                            <span class="payroll-guide-step__copy" data-mobile-label="${mobileLabel}">
                                <small>Paso ${number}</small>
                                <strong>${label}</strong>
                                <span>${detail}</span>
                            </span>
                        </button>
                    `).join('')}
                </nav>

                <main class="payroll-guide-content">
                    ${historicalPositionProblems.length ? `<section class="payroll-preview-stale" role="alert" data-payroll-historical-position-warning>
                        <strong>${HISTORICAL_POSITION_MESSAGE}</strong>
                        <ul>${historicalPositionProblems.slice(0, 5).map(item => `<li>${escapeHTML(item.employeeName || item.employeeId)} · ${escapeHTML(item.date || '')}</li>`).join('')}</ul>
                        ${historicalPositionProblems.length > 5 ? `<p>Y ${historicalPositionProblems.length - 5} incidencia(s) más.</p>` : ''}
                    </section>` : ''}

`;
}

function renderScopedPayrollPeriod(guideStep, view, isStepCollapsed, period, activePreset) {
    return `                    <!-- Paso 1: Período -->
                    <section class="payroll-guide-panel payroll-guide-panel--period" ${guideStep === 'period' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Período de pago</h3>
                            <p>Seleccioná el rango de fechas a liquidar para la obra ${escapeHTML(view.projectId)}.</p>
                        </div>
                        <div style="background: #1e293b; border-radius: 12px; padding: ${isStepCollapsed('step1') ? '14px 20px' : '20px'}; margin-bottom: 20px; border: 1px solid #334155; transition: all 0.2s;">
                            <div role="button" tabindex="0" data-payroll-action="toggle-step" data-value="step1" style="display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none;">
                                <h3 style="margin: 0; font-size: 1.125rem; color: #06b6d4; font-weight: 700; display: flex; align-items: center; gap: 8px;">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="transform: rotate(${isStepCollapsed('step1') ? '0deg' : '90deg'}); transition: transform 0.2s; display: inline-block;"><polyline points="9 18 15 12 9 6"></polyline></svg>
                                    Paso 1: Período de Pago
                                </h3>
                                ${isStepCollapsed('step1') ? `<span style="font-size: 0.75rem; color: #64748b; font-weight: 600;">${formatDateShort(period.periodStart)} - ${formatDateShort(period.periodEnd)}</span>` : ''}
                            </div>
                            <div style="display: ${isStepCollapsed('step1') ? 'none' : 'block'}; margin-top: 20px;">
                                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 16px;">
                                    <div class="form-group">
                                        <label class="form-label" for="payroll-scoped-period-start">Desde:</label>
                                        <input type="date"
                                               id="payroll-scoped-period-start"
                                               name="scopedPeriodStart"
                                               autocomplete="off"
                                               value="${escapeHTML(period.periodStart)}"
                                               data-ui-change="updateScopedPeriod" data-ui-arg="start"
                                               class="form-input">
                                    </div>
                                    <div class="form-group">
                                        <label class="form-label" for="payroll-scoped-period-end">Hasta:</label>
                                        <input type="date"
                                               id="payroll-scoped-period-end"
                                               name="scopedPeriodEnd"
                                               autocomplete="off"
                                               value="${escapeHTML(period.periodEnd)}"
                                               data-ui-change="updateScopedPeriod" data-ui-arg="end"
                                               class="form-input">
                                    </div>
                                </div>
                                <div class="payroll-period-presets" style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
                                    <button type="button" class="payroll-period-preset" data-payroll-action="set-export-preset" data-value="thisMonth"
                                            style="padding: 6px 12px; background: ${activePreset === 'thisMonth' ? '#06b6d4' : '#0f172a'}; border: 1px solid ${activePreset === 'thisMonth' ? '#06b6d4' : '#334155'}; border-radius: 6px; color: ${activePreset === 'thisMonth' ? '#000' : '#94a3b8'}; cursor: pointer; font-size: 0.75rem; font-weight: 600;">
                                        Este mes
                                    </button>
                                    <button type="button" class="payroll-period-preset" data-payroll-action="set-export-preset" data-value="lastMonth"
                                            style="padding: 6px 12px; background: ${activePreset === 'lastMonth' ? '#06b6d4' : '#0f172a'}; border: 1px solid ${activePreset === 'lastMonth' ? '#06b6d4' : '#334155'}; border-radius: 6px; color: ${activePreset === 'lastMonth' ? '#000' : '#94a3b8'}; cursor: pointer; font-size: 0.75rem; font-weight: 600;">
                                        Mes anterior
                                    </button>
                                    <button type="button" class="payroll-period-preset" data-payroll-action="set-export-preset" data-value="payPeriod"
                                            style="padding: 6px 12px; background: ${activePreset === 'payPeriod' ? '#8b5cf6' : '#0f172a'}; border: 1px solid ${activePreset === 'payPeriod' ? '#8b5cf6' : '#334155'}; border-radius: 6px; color: ${activePreset === 'payPeriod' ? '#fff' : '#a78bfa'}; cursor: pointer; font-size: 0.75rem; font-weight: 700;">
                                        Período Configurado
                                    </button>
`;
}

function renderScopedPayrollAdjustmentsAndLoans({
    guideStep, state, rows, period, activeRegistration, scopedEmployees, view, leaderFilter, exportConfig,
    previewInclusion
}) {
    return `                                    <button type="button" class="payroll-btn-secondary" data-payroll-action="refresh-scoped-payroll-preview"
                                            style="margin-left: auto; padding: 6px 14px; background: #1e293b; border: 1px solid #334155; color: #e2e8f0; border-radius: 6px; font-size: 0.8rem; font-weight: 600; cursor: pointer;">
                                        Actualizar vista previa
                                    </button>
                                </div>
                            </div>
                        </div>
                    </section>

                    <!-- Paso 2: Deducciones -->
                    <section class="payroll-guide-panel" ${guideStep === 'deductions' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Deducciones de nómina</h3>
                            <p>Ajustes y descuentos para la obra activa.</p>
                        </div>
                        ${renderDesktopAdjustmentWorkspace('deductions', state, rows, { period })}
                    </section>

                    <!-- Paso 3: Bonificaciones -->
                    <section class="payroll-guide-panel" ${guideStep === 'bonuses' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Bonificaciones de nómina</h3>
                            <p>Abonos adicionales para la obra activa.</p>
                        </div>
                        ${renderDesktopAdjustmentWorkspace('bonuses', state, rows, { period })}
                    </section>

                    <!-- Paso 4: Préstamos -->
                    <section class="payroll-guide-panel payroll-guide-panel--loans" ${guideStep === 'loans' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Préstamos del período</h3>
                            <p>${activeRegistration
                                ? 'Este periodo ya se pagó: los abonos de préstamos ya están anotados en las cuentas.'
                                : 'Esta selección es temporal y no registra abonos en préstamos / adelantos.'}</p>
                        </div>
                        ${guideStep === 'loans' && activeRegistration ? renderPayrollRegistrationLoans(activeRegistration) : ''}
                        ${guideStep === 'loans' && !activeRegistration ? renderPayrollLoansDesktop({
                            employees: scopedEmployees,
                            positions: state.positions || [],
                            leaders: state.leaders || [],
                            filterKey: JSON.stringify([view.projectId, period.periodStart, period.periodEnd, leaderFilter]),
                            selection: exportConfig.payrollLoanSelection || [],
                            payrollRows: getScopedReviewRows(view, state, { withEmployeeSelection: false }),
                            expandedEmployeeIds: exportConfig.payrollLoanExpandedEmployees || [],
                            customAmountDrafts: Object.fromEntries(payrollLoanAmountDrafts),
                            percentageDrafts: Object.fromEntries(payrollLoanPercentageDrafts),
                            bulkEnabled: previewInclusion.loans,
                            periodEnd: period.periodEnd,
                            periodStart: period.periodStart
                        }) : ''}
                    </section>

`;
}

function renderScopedPayrollReview({
    guideStep, rows, leaders, leaderFilter, leaderHoursScope, reviewEmployeeSelection, allRowsCount,
    hasInvalidNetRows, invalidNetRows, displayRows, dayHours, view, sourceRows, state, previewInclusion,
    activeLeader, leaderAdjustments, activeRegistration, closureState
}) {
    return `                    <!-- Paso 5: Vista previa / Revisión -->
                    <section class="payroll-guide-panel payroll-guide-panel--review" ${guideStep === 'review' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Vista previa · ${rows.length} empleados</h3>
                            <p>Revisa los días e importes incluidos en esta nómina.</p>
                        </div>
                        <div class="payroll-review-card">
                            <div class="payroll-review-toolbar">
                                ${renderPayrollLeaderFilters(leaders, leaderFilter, leaderHoursScope, 'payroll-scoped-leader-filter')}
                                ${renderPayrollReviewControls({ selection: reviewEmployeeSelection, leaderId: leaderFilter, count: rows.length, total: allRowsCount, invalid: hasInvalidNetRows })}
                            </div>
                            ${hasInvalidNetRows ? `
                                <div role="alert" class="payroll-review-alert">
                                    ${icons.get('alert', { size: 15 })} ${invalidNetRows.length} pago(s) negativos requieren revisión antes de continuar
                                </div>
                            ` : ''}
                            ${renderPayrollReviewTable({
                                rows,
                                displayRows,
                                excludedIds: reviewEmployeeSelection.excludedIds,
                                allowEmployeeExclusion: true,
                                hoursPerDay: dayHours,
                                dayFactors: view.config,
                                sourceRows,
                                positions: state.positions || [],
                                leaders: state.leaders || [],
                                inclusion: previewInclusion,
                                expanded: payrollReviewExpanded,
                                emptyMessage: isPayrollReviewPartial(reviewEmployeeSelection)
                                    ? 'Ningún empleado seleccionado tiene trabajo en este filtro. Cambia los empleados o el líder.'
                                    : activeLeader
                                    ? `Ningún empleado de ${activeLeader.name || 'este líder'} tiene asistencia en el período.`
                                    : 'No hay registros de asistencia para esta obra en el período seleccionado.'
                            })}

                            ${renderPayrollLeaderAdjustments(leaderAdjustments, {
                                partial: isPayrollReviewPartial(reviewEmployeeSelection),
                                hoursFiltered: Boolean(activeLeader) && leaderHoursScope === LEADER_HOURS_SCOPES.LEADER
                            })}

                            ${guideStep === 'review' && activeRegistration ? renderPayrollRegistrationActions({
                                registration: activeRegistration.registration,
                                gate: closureState.gate,
                                excess: activeRegistration.excess
                            }) : ''}
                            ${guideStep === 'review' && !activeRegistration ? renderPayrollClosurePanel({
                                gate: closureState.gate,
                                now: Date.now()
                            }) : ''}
                        </div>
                    </section>

`;
}

function renderScopedPayrollNavigationAndSummary({
    previousGuideStep, guideStep, nextGuideStep, mobileSummaryExpanded, period, rows, totalAmount,
    hasInvalidNetRows, historicalPositionProblems, invalidNetRows, getReviewNet, activeLeader, totalDays,
    grossAmount, deductionAmount, bonusAmount, activeRegistration, loanAmount, view
}) {
    return `                    <!-- Navegación entre pasos -->
                    <div class="payroll-guide-navigation">
                        <button type="button"
                                class="payroll-guide-navigation__back"
                                data-payroll-action="set-payroll-guide-step"
                                data-value="${previousGuideStep}"
                                ${guideStep === 'period' ? 'disabled aria-disabled="true"' : ''}>
                            Atrás
                        </button>
                        ${guideStep !== 'review' ? `
                            <button type="button"
                                    class="payroll-guide-navigation__next"
                                    data-payroll-action="set-payroll-guide-step"
                                    data-value="${nextGuideStep}">
                                Continuar
                            </button>
                        ` : '<span class="payroll-guide-navigation__ready">Cálculo completado</span>'}
                    </div>
                </main>

                <!-- Resumen lateral -->
                <aside class="payroll-guide-summary ${mobileSummaryExpanded ? 'is-mobile-expanded' : ''}" aria-label="Resumen de nómina de la obra">
                    ${renderPayrollMobileSummary({ expanded: mobileSummaryExpanded, periodStart: period.periodStart, periodEnd: period.periodEnd,
                        employeeCount: rows.length, total: totalAmount, invalid: hasInvalidNetRows || historicalPositionProblems.length > 0, zero: invalidNetRows.length === 0 && rows.some(row => getReviewNet(row) === 0) })}
                    <div class="payroll-guide-summary__details">
                        <div class="payroll-guide-summary__header">
                            <span>Resumen de nómina</span>
                            <strong>${formatDateShort(period.periodStart)} – ${formatDateShort(period.periodEnd)}</strong>
                        </div>
                        <dl class="payroll-guide-summary__values">
                            <div class="payroll-guide-summary__employee-count"><dt>${activeLeader ? `Líder: ${escapeHTML(activeLeader.name || '')}` : 'Empleados de obra'}</dt><dd>${rows.length}</dd></div>
                            <div><dt>Días trabajados</dt><dd>${formatPayrollDays(totalDays)}</dd></div>
                            <div><dt>Salario bruto</dt><dd>${formatCurrency(grossAmount)}</dd></div>
                            <div><dt>Deducciones</dt><dd style="${deductionAmount > 0 ? 'color: #ef4444;' : 'color: #94a3b8;'}">${deductionAmount > 0 ? `-${formatCurrency(deductionAmount)}` : '$0.00'}</dd></div>
                            <div><dt>Bonificaciones</dt><dd style="${bonusAmount > 0 ? 'color: #10b981;' : 'color: #94a3b8;'}">${bonusAmount > 0 ? `+${formatCurrency(bonusAmount)}` : '$0.00'}</dd></div>
                            <div><dt>Préstamos${activeRegistration ? ' · ya anotados' : ''}</dt><dd style="${loanAmount > 0 ? 'color: #f59e0b;' : 'color: #94a3b8;'}">${loanAmount > 0 ? `-${formatCurrency(loanAmount)}` : '$0.00'}</dd></div>
                            <div class="is-total"><dt>Total neto</dt><dd>${formatCurrency(totalAmount)}</dd></div>
                        </dl>
                        <div class="payroll-guide-summary__validation ${historicalPositionProblems.length ? 'is-invalid' : 'is-valid'}">
                            ${historicalPositionProblems.length ? 'Cálculo incompleto: revisa los puestos históricos.' : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-right: 6px; vertical-align: -2px;"><polyline points="20 6 9 17 4 12"></polyline></svg>Obra: ${escapeHTML(view.projectId)} · Cálculo listo`}
                        </div>
`;
}

function renderScopedPayrollClosingActions(activeRegistration, closureState, hasInvalidNetRows, historicalPositionProblems) {
    return `                        ${activeRegistration ? renderPayrollRegistrationActions({
                            registration: activeRegistration.registration,
                            gate: closureState.gate,
                            excess: activeRegistration.excess,
                            variant: 'summary'
                        }) : ''}
                        <div class="payroll-guide-summary__actions">
                            <button type="button"
                                    data-payroll-action="send-to-splitx"
                                    ${hasInvalidNetRows || historicalPositionProblems.length ? 'disabled aria-disabled="true"' : ''}>
                                ${icons.get('splitx', { size: 16 })} Abrir en SplitX
                            </button>
                            <button type="button"
                                    data-payroll-action="export-payroll-pdf"
                                    ${hasInvalidNetRows || historicalPositionProblems.length ? 'disabled aria-disabled="true"' : ''}>
                                ${icons.get('file-pdf', { size: 15 })} Exportar PDF
                            </button>
                            <button type="button"
                                    data-payroll-action="copy-export-json"
                                    ${hasInvalidNetRows || historicalPositionProblems.length ? 'disabled aria-disabled="true"' : ''}>
                                ${icons.get('copy', { size: 15 })} Copiar JSON
                            </button>
                            <button type="button"
                                    data-payroll-action="download-export-json"
                                    ${hasInvalidNetRows || historicalPositionProblems.length ? 'disabled aria-disabled="true"' : ''}>
                                ${icons.get('download', { size: 15 })} Descargar .json
                            </button>
                        </div>
                    </div>
                </aside>
            </div>
        </div>
    `;
}

export async function refreshScopedPayrollPreview(options = {}) {
    if (!payrollRuntime) throw new Error('Project payroll UI runtime unavailable');
    try {
        const result = await payrollRuntime.generatePreview(options);
        result.current = result.current && (!payrollRuntime.isCurrent || payrollRuntime.isCurrent(result.request));
        if (result.current) {
            const state = getState();
            const { periodStart, periodEnd } = result.period;
            if (!state.exportConfig?.rememberedGlobalsHydrated && result.config) {
                stateManager.batchSetState(() => {
                    const hydrated = hydrateRememberedAdjustments(state.exportConfig || {}, result.config);
                    if (!state.exportConfig) state.exportConfig = {};
                    state.exportConfig.deductions = hydrated.deductions;
                    state.exportConfig.bonuses = hydrated.bonuses;
                    state.exportConfig.rememberedGlobalsHydrated = true;
                });
            }
            const deductions = state.exportConfig?.deductions || [];
            const bonuses = state.exportConfig?.bonuses || [];
            const adjustmentSelections = getPayrollAdjustmentPeriodRuntimeSelections(periodStart, periodEnd);
            const captured = result.request?.ctx || createPayrollProjectContext({ state, scope: { enabled: true, projectId: result.projectId } });
            const ctx = { ...captured, exportConfig: { ...captured.exportConfig, deductions, bonuses } };

            result.rows.forEach(row => {
                const payroll = calculateEmployeePayrollWithContext(
                    ctx,
                    result.config,
                    row._employeeId,
                    periodStart,
                    periodEnd,
                    deductions,
                    bonuses,
                    [],
                    adjustmentSelections
                );
                row.monto = payroll.neto;
                row._montoBeforeLoans = payroll.neto;
                row._brutoOriginal = payroll.brutoOriginal;
                row._bruto = payroll.bruto;
                row._bonuses = payroll.bonuses;
                row._deductions = payroll.deductions;
                row._bonusDetails = payroll.bonusBreakdown || [];
                row._deductionDetails = payroll.deductionBreakdown || [];
                row._loans = 0;
            });
            const effectiveRows = getScopedEffectivePreviewRows({
                enabled: true,
                status: 'ready',
                projectId: result.projectId,
                period: result.period,
                previewRows: result.rows
            }, state);
            result.rows = effectiveRows;
            if (result.request?.session) {
                result.request.session.previewRows = effectiveRows;
                result.request.session.previewKey = payrollPreviewInputKey(ctx, result.config, result.period, adjustmentSelections);
            }
            latestPayrollPreviewRows = effectiveRows;
            context?.render?.();
        }
        return result;
    } catch (error) {
        context?.render?.();
        throw error;
    }
}

export function updateScopedPeriod(type, value) {
    const view = payrollRuntime?.getCurrentView?.();
    if (!view?.enabled || view.status !== 'ready') return Promise.resolve(null);
    const resolved = view.period || resolvePayrollPeriod(view.config.payPeriod, new Date());
    return refreshScopedPayrollPreview({
        periodStart: type === 'start' ? value : resolved.periodStart,
        periodEnd: type === 'end' ? value : resolved.periodEnd,
        preset: null
    });
}

export function setScopedPreset(preset) {
    const view = payrollRuntime?.getCurrentView?.();
    if (!view?.enabled || view.status !== 'ready') return Promise.resolve(null);
    const today = new Date();
    let periodStart, periodEnd;
    if (preset === 'thisMonth') {
        const start = new Date(today.getFullYear(), today.getMonth(), 1);
        periodStart = getDateKey(start);
        periodEnd = getDateKey(today);
    } else if (preset === 'lastMonth') {
        const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        const end = new Date(today.getFullYear(), today.getMonth(), 0);
        periodStart = getDateKey(start);
        periodEnd = getDateKey(end);
    } else if (preset === 'payPeriod') {
        const resolved = resolvePayrollPeriod(view.config.payPeriod, today);
        periodStart = resolved.periodStart;
        periodEnd = resolved.periodEnd;
    }
    if (periodStart && periodEnd) {
        return refreshScopedPayrollPreview({ periodStart, periodEnd, preset });
    }
    return Promise.resolve(null);
}

/** Setter wired through data-payroll-action="change-payroll-view-mode". */
export function changePayrollViewMode(mode) {
    if (!['generator', 'ledger', 'history'].includes(mode)) return;
    stateManager.setState({ payrollViewMode: mode });
    // 🛡️ When entering the loans ledger, pull any legacy advances that the
    // user just registered through the in-profile editor into emp.loans[] so
    // they appear immediately (without forcing a page refresh). The migration
    // is idempotent and free when nothing new exists.
    if (mode === 'ledger') {
        try { migrateAllAdvances(); } catch (_) { /* never block the view switch */ }
    }
    context.render();
    if (mode === 'history') loadPayrollHistory();
}

/**
 * The existing payroll-generation view (previously the entire body of
 * PayrollTab). Renamed to make room for the sub-tab dispatcher above.
 */
function PayrollGeneratorTab() {
    const state = getState();
    const guideSteps = ['period', 'deductions', 'bonuses', 'loans', 'review'];

    initializePayrollGenerator(state, guideSteps);
    const isStepCollapsed = (id) => (state.exportConfig.collapsedSteps || []).includes(id);

    const exportData = generateExportData();
    const leaderAdjustments = payrollLeaderAdjustmentView(null, state);
    latestPayrollPreviewRows = exportData;
    const { invalidNetRows, zeroNetRows, hasInvalidNetRows, hasZeroNetRows, invalidPaymentMessage, zeroPaymentMessage, payrollClosureGate } = preparePayrollGeneratorReview(state, exportData, leaderAdjustments);
    const totalAmount = exportData.reduce((sum, item) => sum + item.monto, 0);
    const filteredPayrollEmployees = getLeaderFilteredEmployees(state);
    const loanSummary = summarizePayrollLoans(
        filteredPayrollEmployees,
        state.exportConfig.payrollLoanSelection || [],
        state.exportConfig.periodEnd
    );
    const registrationView = payrollRegistrationView(
        state,
        state.exportConfig.periodStart,
        state.exportConfig.periodEnd,
        state.employees || [],
        exportData
    );
    const activeRegistration = registrationView?.active ? registrationView : null;
    const { deductionSummary, bonusSummary, employeesWithDeductions, hasEmployeeDeductions, employeeDeductionsAdded, employeesWithBonuses, hasEmployeeBonuses, employeeBonusesAdded, employeeOptions } = preparePayrollAdjustmentControls(state);
    const { leaderFilter, leaders, guideStep, guideStepIndex, previousGuideStep, nextGuideStep, grossAmount, bonusAmount, deductionAmount, loanAmount, previewInclusion, previewCategoryCounts, deductionDetails, bonusDetails, expandedSummary, mobileSummaryExpanded, guideItems } = preparePayrollGeneratorSummary({ state, exportData, loanSummary, activeRegistration, guideSteps });

    return (renderPayrollGeneratorHeader(registrationView, guideItems, guideStep, guideStepIndex) +
        renderPayrollGeneratorPeriod(isStepCollapsed, state) +
        renderPayrollGeneratorDeductions({
            guideStep, state, exportData, isStepCollapsed, deductionSummary, hasEmployeeDeductions,
            employeeDeductionsAdded, employeesWithDeductions
        }) +
        renderPayrollGeneratorBonusInputs({ employeeOptions, guideStep, state, exportData, isStepCollapsed, bonusSummary }) +
        renderPayrollGeneratorBonusOptions({
            hasEmployeeBonuses, employeeBonusesAdded, employeesWithBonuses, employeeOptions, guideStep,
            activeRegistration
        }) +
        renderPayrollGeneratorLoansAndReviewTotals({
            activeRegistration, filteredPayrollEmployees, state, exportData, previewInclusion, guideStep,
            isStepCollapsed, hasInvalidNetRows, hasZeroNetRows, invalidNetRows, zeroNetRows, totalAmount,
            leaders, leaderFilter, invalidPaymentMessage, zeroPaymentMessage
        }) +
        renderPayrollGeneratorReviewAndNavigation({
            exportData, state, previewInclusion, previewCategoryCounts, leaderAdjustments, leaderFilter,
            activeRegistration, payrollClosureGate, previousGuideStep, guideStep, nextGuideStep
        }) +
        renderPayrollGeneratorSummaryAmounts({
            mobileSummaryExpanded, state, exportData, totalAmount, hasInvalidNetRows, hasZeroNetRows,
            grossAmount, expandedSummary, bonusAmount, bonusDetails, deductionAmount, deductionDetails,
            activeRegistration, loanSummary, loanAmount
        }) +
        renderPayrollGeneratorSummaryActions({
            hasInvalidNetRows, hasZeroNetRows, invalidNetRows, zeroNetRows, activeRegistration,
            payrollClosureGate
        }));
}

function initializePayrollGenerator(state, guideSteps) {
    // Inicializar secciones colapsadas y defaults recordados una sola vez por sesión.
    // Guard first: this runs during render, and batchSetState schedules a render
    // when it closes — entering it unconditionally would re-render on every pass.
    const needsInit = state.exportConfig.collapsedSteps === undefined ||
        !guideSteps.includes(state.exportConfig.payrollGuideStep) ||
        !state.exportConfig.rememberedGlobalsHydrated ||
        !state.exportConfig.periodStart || !state.exportConfig.periodEnd ||
        !state.exportConfig.leaderFilter;
    if (needsInit) {
        stateManager.batchSetState(() => {
            if (!guideSteps.includes(state.exportConfig.payrollGuideStep)) {
                state.exportConfig.payrollGuideStep = 'period';
            }
            if (state.exportConfig.collapsedSteps === undefined) {
                state.exportConfig.collapsedSteps = ['step2', 'step2b', 'step2c', 'step3'];
            }
            if (!state.exportConfig.rememberedGlobalsHydrated) {
                const hydrated = hydrateRememberedAdjustments(state.exportConfig, state.settings);
                state.exportConfig.deductions = hydrated.deductions;
                state.exportConfig.bonuses = hydrated.bonuses;
                state.exportConfig.rememberedGlobalsHydrated = true;
            }
            if (!state.exportConfig.periodStart || !state.exportConfig.periodEnd) {
                const period = resolvePayrollPeriod(state.settings.payPeriod, new Date());
                state.exportConfig.periodStart = period.periodStart;
                state.exportConfig.periodEnd = period.periodEnd;
                state.exportConfig.periodSource = period.source;
                state.exportConfig.activePreset = period.source === 'configured' ? 'payPeriod' : 'thisMonth';
            }
            if (!state.exportConfig.leaderFilter) state.exportConfig.leaderFilter = 'all';
            state.exportConfig.payrollPreviewInclusion = getPayrollPreviewInclusion(
                state.exportConfig.payrollPreviewInclusion
            );
        });
    }
}

function preparePayrollGeneratorReview(state, exportData, leaderAdjustments) {
    const getReviewNet = (row) => Math.round((((Number(row?.monto) || 0) + Number.EPSILON) * 100)) / 100;
    const invalidLoanRows = getInvalidPayrollLoanRows(exportData);
    const invalidNetRows = exportData.filter(row => getReviewNet(row) < 0);
    const zeroNetRows = exportData.filter(row => getReviewNet(row) === 0);
    const hasInvalidNetRows = invalidNetRows.length > 0;
    const hasZeroNetRows = zeroNetRows.length > 0;
    const hasNonLoanInvalidRows = invalidNetRows.some(row => !row._invalidLoanNet);
    const invalidPaymentMessage = hasNonLoanInvalidRows
        ? `Hay ${invalidNetRows.length} empleado(s) cuyo pago queda negativo. Ajusta sus bonificaciones o deducciones antes de exportar.`
        : `Hay ${invalidLoanRows.length} empleado(s) cuyo descuento de préstamos deja el pago negativo. Elimina sus préstamos temporales para habilitar la exportación.`;
    const zeroPaymentMessage = `Hay ${zeroNetRows.length} empleado(s) con pago en cero. Puedes continuar, pero revísalo antes de aceptar.`;
    const previewFingerprint = buildPayrollPreviewFingerprint({
        periodStart: state.exportConfig.periodStart,
        periodEnd: state.exportConfig.periodEnd,
        rows: exportData,
        leaderAdjustments
    });
    const closureCache = requestPayrollPeriodClosures(
        state.exportConfig.periodStart,
        state.exportConfig.periodEnd
    );
    let payrollClosureGate = getPayrollClosureGate({
        rows: exportData,
        fingerprint: previewFingerprint,
        paidConfirmation: state.exportConfig.payrollPaidConfirmation,
        activeClosures: closureCache.items,
        correctionSupersedesId: state.exportConfig.payrollCorrectionSupersedesId,
        historyReady: closureCache.ready,
        inProgress: payrollClosureInProgress
    });
    if (closureCache.error) {
        payrollClosureGate = { ...payrollClosureGate, enabled: false, reason: 'history-error' };
    }
    return { invalidNetRows, zeroNetRows, hasInvalidNetRows, hasZeroNetRows, invalidPaymentMessage, zeroPaymentMessage, payrollClosureGate };
}

function preparePayrollAdjustmentControls(state) {
    const deductionSummary = summarizeGlobalAdjustments(state.exportConfig.deductions, '-', formatCurrency);
    const bonusSummary = summarizeGlobalAdjustments(state.exportConfig.bonuses, '+', formatCurrency);
    const employeesWithDeductions = getEmployeesWithDeductions();
    const hasEmployeeDeductions = employeesWithDeductions.length > 0;
    const employeeDeductionsAdded = !!state.exportConfig.employeeDeductionsAdded;

    const employeesWithBonuses = getEmployeesWithBonuses();
    const hasEmployeeBonuses = employeesWithBonuses.length > 0;
    const employeeBonusesAdded = !!state.exportConfig.employeeBonusesAdded;

    const employeeOptions = [...state.employees]
        .sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }))
        .map(e => `<option value="${e.id}">${e.number} - ${e.name}${e.active === false ? ' (Inactivo)' : ''}</option>`)
        .join('');
    return { deductionSummary, bonusSummary, employeesWithDeductions, hasEmployeeDeductions, employeeDeductionsAdded, employeesWithBonuses, hasEmployeeBonuses, employeeBonusesAdded, employeeOptions };
}

function preparePayrollGeneratorSummary({ state, exportData, loanSummary, activeRegistration, guideSteps }) {
    const leaderFilter = state.exportConfig.leaderFilter || 'all';
    const leaders = state.leaders.filter(l => l.active);
    const guideStep = guideSteps.includes(state.exportConfig.payrollGuideStep)
        ? state.exportConfig.payrollGuideStep
        : 'period';
    const guideStepIndex = guideSteps.indexOf(guideStep);
    const previousGuideStep = guideSteps[Math.max(guideStepIndex - 1, 0)];
    const nextGuideStep = guideSteps[Math.min(guideStepIndex + 1, guideSteps.length - 1)];
    const grossAmount = exportData.reduce((sum, item) => sum + (Number(item._brutoOriginal) || 0), 0);
    const bonusAmount = exportData.reduce((sum, item) => sum + (Number(item._bonuses) || 0), 0);
    const deductionAmount = exportData.reduce((sum, item) => sum + (Number(item._deductions) || 0), 0);
    const loanAmount = exportData.reduce((sum, item) => sum + (Number(item._loans) || 0), 0);
    const previewCategoryTotals = {
        bonuses: state.exportConfig.bonuses?.length || 0,
        deductions: state.exportConfig.deductions?.length || 0,
        loans: loanSummary.selectedCount
    };
    const previewInclusion = getPayrollPreviewInclusion(state.exportConfig.payrollPreviewInclusion);
    const previewCategoryCounts = getPayrollPreviewCategoryCounts(previewCategoryTotals, previewInclusion);
    const deductionDetails = summarizeAdjustmentDetails(
        state.exportConfig.deductions,
        exportData,
        'Deducción'
    );
    const bonusDetails = summarizeAdjustmentDetails(
        state.exportConfig.bonuses,
        exportData,
        'Bonificación'
    );
    const expandedSummary = state.exportConfig.payrollSummaryExpanded || {};
    const mobileSummaryExpanded = Boolean(state.exportConfig.payrollMobileSummaryExpanded);
    const guideItems = [
        ['period', '1', 'Período', 'Seleccionar rango', 'Período'],
        ['deductions', '2', 'Deducciones', `${formatCurrency(deductionAmount)} aplicado`, 'Deducc.'],
        ['bonuses', '3', 'Bonificaciones', `${formatCurrency(bonusAmount)} agregado`, 'Bonos'],
        ['loans', '4', 'Préstamos', activeRegistration ? registrationStepDetail(activeRegistration) : `${loanSummary.selectedCount} seleccionados`, 'Préstamos'],
        ['review', '5', 'Vista previa', `${exportData.length} empleados`, 'Vista']
    ];
    return { leaderFilter, leaders, guideStep, guideStepIndex, previousGuideStep, nextGuideStep, grossAmount, bonusAmount, deductionAmount, loanAmount, previewInclusion, previewCategoryCounts, deductionDetails, bonusDetails, expandedSummary, mobileSummaryExpanded, guideItems };
}

function renderPayrollGeneratorHeader(registrationView, guideItems, guideStep, guideStepIndex) {
    return `
        <div class="payroll-generator">
            <!-- Header -->
            <div class="payroll-generator__header">
                <div>
                    <h2>
                        <span>Nómina</span>
                    </h2>
                    <p>
                        Generá la nómina del período y exportala a tu sistema de pagos.
                    </p>
                </div>
            </div>

            ${registrationView ? renderPayrollRegistrationBanner(registrationView.registration, { active: registrationView.active }) : ''}
            <div class="payroll-guided-layout">
                <nav class="payroll-guide-steps" aria-label="Pasos de nómina">
                    ${guideItems.map(([id, number, label, detail, mobileLabel], index) => `
                        <button type="button"
                                class="payroll-guide-step ${id === guideStep ? 'is-active' : ''} ${index < guideStepIndex ? 'is-complete' : ''} payroll-guide-step--${id}"
                                data-payroll-action="set-payroll-guide-step"
                                data-value="${id}"
                                aria-label="Paso ${number}: ${label}"
                                aria-current="${id === guideStep ? 'step' : 'false'}">
                            <span class="payroll-guide-step__number">${index < guideStepIndex ? '<svg class="payroll-step-check-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>' : number}</span>
                            <span class="payroll-guide-step__copy" data-mobile-label="${mobileLabel}">
                                <small>Paso ${number}</small>
                                <strong>${label}</strong>
                                <span>${detail}</span>
                            </span>
                        </button>
                    `).join('')}
                </nav>

                <main class="payroll-guide-content">
                    <section class="payroll-guide-panel payroll-guide-panel--period" ${guideStep === 'period' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Período de pago</h3>
                            <p>Seleccioná el rango de fechas a liquidar.</p>
                        </div>
            
`;
}

function renderPayrollGeneratorPeriod(isStepCollapsed, state) {
    return `            <!-- Paso 1: Período -->
            <div style="background: #1e293b; border-radius: 12px; padding: ${isStepCollapsed('step1') ? '14px 20px' : '20px'}; margin-bottom: 20px; border: 1px solid #334155; transition: all 0.2s;">
                <div role="button" tabindex="0" data-payroll-action="toggle-step" data-value="step1" style="display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none;">
                    <h3 style="margin: 0; font-size: 1.125rem; color: #06b6d4; font-weight: 700; display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 0.8rem; transform: rotate(${isStepCollapsed('step1') ? '0deg' : '90deg'}); transition: transform 0.2s; display: inline-block;">▶</span>
                        Paso 1: Período de Pago
                    </h3>
                    ${isStepCollapsed('step1') ? `<span style="font-size: 0.75rem; color: #64748b; font-weight: 600;">${formatDateShort(state.exportConfig.periodStart)} - ${formatDateShort(state.exportConfig.periodEnd)}</span>` : ''}
                </div>
                
                <div style="display: ${isStepCollapsed('step1') ? 'none' : 'block'}; margin-top: 20px;">
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 16px;">
                        <div class="form-group">
                            <label class="form-label" for="payroll-export-period-start">Desde:</label>
                            <input type="date" 
                                   id="payroll-export-period-start"
                                   name="payrollPeriodStart"
                                   autocomplete="off"
                                   value="${state.exportConfig.periodStart}" 
                                   data-ui-change="updateExportPeriod" data-ui-arg="start"
                                   class="form-input">
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="payroll-export-period-end">Hasta:</label>
                            <input type="date" 
                                   id="payroll-export-period-end"
                                   name="payrollPeriodEnd"
                                   autocomplete="off"
                                   value="${state.exportConfig.periodEnd}" 
                                   data-ui-change="updateExportPeriod" data-ui-arg="end"
                                   class="form-input">
                        </div>
                    </div>
                
                <div class="payroll-period-presets" style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <button type="button" class="payroll-period-preset" data-payroll-action="set-export-preset" data-value="thisMonth"
                            style="padding: 6px 12px; background: ${state.exportConfig.activePreset === 'thisMonth' ? '#06b6d4' : '#0f172a'}; border: 1px solid ${state.exportConfig.activePreset === 'thisMonth' ? '#06b6d4' : '#334155'}; border-radius: 6px; color: ${state.exportConfig.activePreset === 'thisMonth' ? '#000' : '#94a3b8'}; cursor: pointer; font-size: 0.75rem; font-weight: 600;">
                        Este mes
                    </button>
                    <button type="button" class="payroll-period-preset" data-payroll-action="set-export-preset" data-value="lastMonth"
                            style="padding: 6px 12px; background: ${state.exportConfig.activePreset === 'lastMonth' ? '#06b6d4' : '#0f172a'}; border: 1px solid ${state.exportConfig.activePreset === 'lastMonth' ? '#06b6d4' : '#334155'}; border-radius: 6px; color: ${state.exportConfig.activePreset === 'lastMonth' ? '#000' : '#94a3b8'}; cursor: pointer; font-size: 0.75rem; font-weight: 600;">
                        Mes anterior
                    </button>
                    <button type="button" class="payroll-period-preset" data-payroll-action="set-export-preset" data-value="payPeriod"
                            style="padding: 6px 12px; background: ${state.exportConfig.activePreset === 'payPeriod' ? '#8b5cf6' : '#0f172a'}; border: 1px solid ${state.exportConfig.activePreset === 'payPeriod' ? '#8b5cf6' : '#334155'}; border-radius: 6px; color: ${state.exportConfig.activePreset === 'payPeriod' ? '#fff' : '#a78bfa'}; cursor: pointer; font-size: 0.75rem; font-weight: 700;">
                        ${icons.get('calendar', { size: 14 })} Período Actual
                    </button>
                </div>
                </div>
            </div>
                    </section>

`;
}

function renderPayrollGeneratorDeductions({
    guideStep, state, exportData, isStepCollapsed, deductionSummary, hasEmployeeDeductions,
    employeeDeductionsAdded, employeesWithDeductions
}) {
    return `                    <section class="payroll-guide-panel" ${guideStep === 'deductions' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Deducciones</h3>
                            <p>Aplicá descuentos generales, individuales y préstamos activos.</p>
                        </div>
            
            ${renderDesktopAdjustmentWorkspace('deductions', state, exportData)}

            <!-- Interfaz móvil heredada: se mantiene hasta el rediseño móvil -->
            <div id="export-deductions-section" class="payroll-adjustment-legacy" style="background: #1e293b; border-radius: 12px; padding: ${isStepCollapsed('step2') ? '14px 20px' : '20px'}; margin-bottom: 20px; border: 1px solid #334155; transition: all 0.2s;">
                <div role="button" tabindex="0" data-payroll-action="toggle-step" data-value="step2" style="display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none;">
                    <h3 style="margin: 0; font-size: 1.125rem; color: #06b6d4; font-weight: 700; display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 0.8rem; transform: rotate(${isStepCollapsed('step2') ? '0deg' : '90deg'}); transition: transform 0.2s; display: inline-block;">▶</span>
                        ${icons.get('payroll')} Paso 2: Deducciones Globales
                    </h3>
                    ${isStepCollapsed('step2') ? `<span style="font-size:0.75rem;color:#94a3b8;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:50%;">${deductionSummary}</span>` : ''}
                </div>
                
                <div style="display: ${isStepCollapsed('step2') ? 'none' : 'block'}; margin-top: 20px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                        <button type="button" data-payroll-action="add-export-deduction" 
                                style="background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; min-width: 44px; min-height: 44px; padding: 10px 16px; border-radius: 6px; font-size: 1.25rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                                class="hover-scale-up">
                            +
                        </button>
                    </div>
                
                <p style="font-size: 0.75rem; color: #94a3b8; margin-bottom: 16px;">
                    Estas deducciones se aplicarán a todos los empleados de forma encadenada
                </p>

                ${hasEmployeeDeductions ? `
                    <div style="margin-bottom: 16px; padding: 10px 12px; border: 1px solid ${employeeDeductionsAdded ? '#10b981' : '#ef4444'}; border-radius: 8px; background: ${employeeDeductionsAdded ? 'rgba(16, 185, 129, 0.08)' : 'rgba(239, 68, 68, 0.08)'};">
                        <div style="display: flex; align-items: center; gap: 8px; justify-content: space-between;">
                            <div style="display: flex; align-items: center; gap: 8px; color: ${employeeDeductionsAdded ? '#86efac' : '#fecaca'}; font-size: 0.875rem;">
                                <span style="width: 8px; height: 8px; border-radius: 999px; background: ${employeeDeductionsAdded ? '#10b981' : '#ef4444'}; display: inline-block; ${employeeDeductionsAdded ? '' : 'animation: pulse 1.5s infinite;'}"></span>
                                <span>${employeeDeductionsAdded ? `${icons.get('check')} Descuentos individuales agregados` : `${icons.get('alert')} Hay ${employeesWithDeductions.length} empleados con descuentos programados`}</span>
                            </div>
                            <button type="button" data-payroll-action="add-employee-deductions-to-export"
                                    style="padding: 6px 12px; background: ${employeeDeductionsAdded ? '#10b981' : '#ef4444'}; border: none; border-radius: 6px; color: #fff; font-size: 0.75rem; font-weight: 700; cursor: pointer;">
                                ${employeeDeductionsAdded ? 'Actualizar lista' : 'Agregar a nómina'}
                            </button>
                        </div>
                    </div>
                ` : ''}

`;
}

function renderPayrollGeneratorBonusInputs({
    employeeOptions, guideStep, state, exportData, isStepCollapsed, bonusSummary
}) {
    return `                <div style="margin-bottom: 16px; padding: 12px; border: 1px solid #334155; border-radius: 8px; background: #0f172a;">
                    <p style="font-size: 0.75rem; color: #94a3b8; margin-bottom: 8px;">Cargo individual por empleado</p>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px;">
                        <select id="payroll-emp-deduction-employee" name="deductionEmployee" aria-label="Seleccionar empleado para cargo individual" class="form-input">
                            <option value="">Seleccionar empleado</option>
                            ${employeeOptions}
                        </select>
                        <select id="payroll-emp-deduction-type" name="deductionType" aria-label="Tipo de cargo individual" class="form-input">
                            <option value="fixed">Monto</option>
                            <option value="percentage">Porcentaje</option>
                        </select>
                        <input id="payroll-emp-deduction-value" name="deductionValue" aria-label="Monto o porcentaje del cargo individual" autocomplete="off" type="number" inputmode="decimal" class="form-input" placeholder="0.00" min="0" step="0.01">
                        <input id="payroll-emp-deduction-name" name="deductionName" aria-label="Nombre del cargo individual" autocomplete="off" type="text" class="form-input" placeholder="Nombre del cargo">
                        <button type="button" data-payroll-action="add-employee-deduction-from-form"
                                style="padding: 8px 12px; background: #06b6d4; border: none; border-radius: 6px; color: #000; font-weight: 700; cursor: pointer;">
                            Agregar cargo
                        </button>
                    </div>
                </div>
                
                ${generateExportDeductionsHTML()}
            </div>
            </div>
                    </section>

                    <section class="payroll-guide-panel" ${guideStep === 'bonuses' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Bonificaciones</h3>
                            <p>Agregá bonos generales o individuales al período actual.</p>
                        </div>

            ${renderDesktopAdjustmentWorkspace('bonuses', state, exportData)}

            <!-- Interfaz móvil heredada: se mantiene hasta el rediseño móvil -->
            <div id="export-bonuses-section" class="payroll-adjustment-legacy" style="background: #1e293b; border-radius: 12px; padding: ${isStepCollapsed('step2b') ? '14px 20px' : '20px'}; margin-bottom: 20px; border: 1px solid #334155; transition: all 0.2s;">
                <div role="button" tabindex="0" data-payroll-action="toggle-step" data-value="step2b" style="display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none;">
                    <h3 style="margin: 0; font-size: 1.125rem; color: #10b981; font-weight: 700; display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 0.8rem; transform: rotate(${isStepCollapsed('step2b') ? '0deg' : '90deg'}); transition: transform 0.2s; display: inline-block;">▶</span>
                        ${icons.get('star', { size: 18 })} Paso 2B: Bonificaciones Globales
                    </h3>
                    ${isStepCollapsed('step2b') ? `<span style="font-size:0.75rem;color:#10b981;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:50%;">${bonusSummary}</span>` : ''}
                </div>
                
                <div style="display: ${isStepCollapsed('step2b') ? 'none' : 'block'}; margin-top: 20px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                        <button type="button" data-payroll-action="add-export-bonus" 
                                style="background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; min-width: 44px; min-height: 44px; padding: 10px 16px; border-radius: 6px; font-size: 1.25rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                                class="hover-scale-up">
                            +
                        </button>
                    </div>
                
`;
}

function renderPayrollGeneratorBonusOptions({
    hasEmployeeBonuses, employeeBonusesAdded, employeesWithBonuses, employeeOptions, guideStep,
    activeRegistration
}) {
    return `                <p style="font-size: 0.75rem; color: #94a3b8; margin-bottom: 16px;">
                    Estos bonos se sumarán a todos los empleados de forma general o por empleado
                </p>

                ${hasEmployeeBonuses ? `
                    <div style="margin-bottom: 16px; padding: 10px 12px; border: 1px solid ${employeeBonusesAdded ? '#10b981' : '#f59e0b'}; border-radius: 8px; background: ${employeeBonusesAdded ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)'};">
                        <div style="display: flex; align-items: center; gap: 8px; justify-content: space-between;">
                            <div style="display: flex; align-items: center; gap: 8px; color: ${employeeBonusesAdded ? '#86efac' : '#fcd34d'}; font-size: 0.875rem;">
                                <span style="width: 8px; height: 8px; border-radius: 999px; background: ${employeeBonusesAdded ? '#10b981' : '#f59e0b'}; display: inline-block; ${employeeBonusesAdded ? '' : 'animation: pulse 1.5s infinite;'}"></span>
                                <span>${employeeBonusesAdded ? `${icons.get('check')} Bonos individuales agregados` : `${icons.get('star', { size: 14 })} Hay ${employeesWithBonuses.length} empleados con bonos programados`}</span>
                            </div>
                            <button type="button" data-payroll-action="add-employee-bonuses-to-export"
                                    style="padding: 6px 12px; background: ${employeeBonusesAdded ? '#10b981' : '#f59e0b'}; border: none; border-radius: 6px; color: #fff; font-size: 0.75rem; font-weight: 700; cursor: pointer;">
                                ${employeeBonusesAdded ? 'Actualizar lista' : 'Agregar a nómina'}
                            </button>
                        </div>
                    </div>
                ` : ''}

                <div style="margin-bottom: 16px; padding: 12px; border: 1px solid #334155; border-radius: 8px; background: #0f172a;">
                    <p style="font-size: 0.75rem; color: #94a3b8; margin-bottom: 8px;">Abonar bono individual por empleado</p>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px;">
                        <select id="payroll-emp-bonus-employee" name="bonusEmployee" aria-label="Seleccionar empleado para bono individual" class="form-input">
                            <option value="">Seleccionar empleado</option>
                            ${employeeOptions}
                        </select>
                        <select id="payroll-emp-bonus-type" name="bonusType" aria-label="Tipo de bono individual" class="form-input">
                            <option value="fixed">Monto</option>
                            <option value="percentage">Porcentaje</option>
                        </select>
                        <input id="payroll-emp-bonus-value" name="bonusValue" aria-label="Monto o porcentaje del bono individual" autocomplete="off" type="number" inputmode="decimal" class="form-input" placeholder="0.00" min="0" step="0.01">
                        <input id="payroll-emp-bonus-name" name="bonusName" aria-label="Nombre del bono individual" autocomplete="off" type="text" class="form-input" placeholder="Nombre del bono">
                        <button type="button" data-payroll-action="add-employee-bonus-from-form"
                                style="padding: 8px 12px; background: #10b981; border: none; border-radius: 6px; color: #fff; font-weight: 700; cursor: pointer;">
                            Agregar bono
                        </button>
                    </div>
                </div>
                
                ${generateExportBonusesHTML()}
            </div>
            </div>
                    </section>

                    <section class="payroll-guide-panel payroll-guide-panel--loans" ${guideStep === 'loans' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Préstamos del período</h3>
                            <p>${activeRegistration
                                ? 'Este periodo ya se pagó: los abonos de préstamos ya están anotados en las cuentas.'
                                : 'Esta selección es temporal y no registra abonos en préstamos / adelantos.'}</p>
                        </div>

`;
}

function renderPayrollGeneratorLoansAndReviewTotals({
    activeRegistration, filteredPayrollEmployees, state, exportData, previewInclusion, guideStep,
    isStepCollapsed, hasInvalidNetRows, hasZeroNetRows, invalidNetRows, zeroNetRows, totalAmount, leaders,
    leaderFilter, invalidPaymentMessage, zeroPaymentMessage
}) {
    return `                        ${activeRegistration ? renderPayrollRegistrationLoans(activeRegistration) : `${renderPayrollLoansDesktop({
                            employees: filteredPayrollEmployees,
                            positions: state.positions || [],
                            leaders: state.leaders || [],
                            filterKey: JSON.stringify(['legacy', state.exportConfig.periodStart, state.exportConfig.periodEnd, state.exportConfig.leaderFilter || 'all']),
                            selection: state.exportConfig.payrollLoanSelection || [],
                            payrollRows: exportData,
                            expandedEmployeeIds: state.exportConfig.payrollLoanExpandedEmployees || [],
                            customAmountDrafts: Object.fromEntries(payrollLoanAmountDrafts),
                            percentageDrafts: Object.fromEntries(payrollLoanPercentageDrafts),
                            bulkEnabled: previewInclusion.loans,
                            periodEnd: state.exportConfig.periodEnd,
                            periodStart: state.exportConfig.periodStart
                        })}`}
                    </section>

                    <section class="payroll-guide-panel payroll-guide-panel--review" ${guideStep === 'review' ? '' : 'hidden'}>
                        <div class="payroll-guide-panel__intro">
                            <h3>Vista previa · ${exportData.length} empleados</h3>
                            <p>Revisá los montos antes de exportar.</p>
                        </div>

            <!-- Paso 3: Vista Previa -->
            <div style="background: #1e293b; border-radius: 12px; padding: ${isStepCollapsed('step3') ? '14px 20px' : '20px'}; margin-bottom: 20px; border: 1px solid ${hasInvalidNetRows ? '#ef4444' : hasZeroNetRows ? '#f59e0b' : '#334155'}; transition: all 0.2s;">
                <div role="button" tabindex="0" aria-expanded="${!isStepCollapsed('step3')}" data-payroll-action="toggle-step" data-value="step3" style="display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none;">
                    <h3 style="margin: 0; font-size: 1.125rem; color: #06b6d4; font-weight: 700; display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 0.8rem; transform: rotate(${isStepCollapsed('step3') ? '0deg' : '90deg'}); transition: transform 0.2s; display: inline-block;">▶</span>
                        Paso 3: Vista Previa (${exportData.length} empleados)
                    </h3>
                    ${isStepCollapsed('step3') ? `<span style="font-size: 1rem; color: ${hasInvalidNetRows ? '#f87171' : hasZeroNetRows ? '#fbbf24' : '#10b981'}; font-weight: 700;">${hasInvalidNetRows ? `⚠️ ${invalidNetRows.length} pago(s) negativos` : hasZeroNetRows ? `⚠️ ${zeroNetRows.length} pago(s) en cero` : formatCurrency(totalAmount)}</span>` : ''}
                </div>
                
                <div style="display: ${isStepCollapsed('step3') ? 'none' : 'block'}; margin-top: 20px;">
                    <div class="payroll-review-toolbar">
                    ${renderPayrollLeaderFilters(leaders, leaderFilter, state.exportConfig.leaderHoursScope, 'payroll-leader-filter')}
                    ${renderPayrollReviewControls({ selection: payrollReviewEmployeeSelection(null, state), leaderId: leaderFilter, count: exportData.length, total: payrollReviewFiltersExpanded ? generateExportData({ byLeader: false, withEmployeeSelection: false }).length : exportData.length, invalid: hasInvalidNetRows })}
                </div>

                ${hasInvalidNetRows ? `
                    <div role="alert" style="margin-bottom: 14px; padding: 12px; border: 1px solid #ef4444; border-radius: 8px; background: rgba(239, 68, 68, 0.1); color: #fca5a5; font-weight: 700; font-size: 0.85rem;">
                        ⚠️ ${invalidPaymentMessage}
                    </div>
                ` : hasZeroNetRows ? `
                    <div role="status" style="margin-bottom: 14px; padding: 12px; border: 1px solid #f59e0b; border-radius: 8px; background: rgba(245, 158, 11, 0.1); color: #fcd34d; font-weight: 700; font-size: 0.85rem;">
                        ⚠️ ${zeroPaymentMessage}
                    </div>
                ` : ''}

`;
}

function renderPayrollGeneratorReviewAndNavigation({
    exportData, state, previewInclusion, previewCategoryCounts, leaderAdjustments, leaderFilter,
    activeRegistration, payrollClosureGate, previousGuideStep, guideStep, nextGuideStep
}) {
    return `                ${renderPayrollReviewTable({
                    rows: exportData, displayRows: generateExportData({ withEmployeeSelection: false }),
                    sourceRows: generateExportData({ withEmployeeSelection: false, withInclusion: false }),
                    excludedIds: payrollReviewEmployeeSelection(null, state).excludedIds,
                    allowEmployeeExclusion: true, hoursPerDay: state.settings.regularHoursPerDay || 8, dayFactors: state.settings,
                    positions: state.positions, leaders: state.leaders, inclusion: previewInclusion,
                    categoryCounts: previewCategoryCounts,
                    expanded: payrollReviewExpanded, emptyMessage: 'No hay empleados incluidos en esta nómina.'
                })}

                ${renderPayrollLeaderAdjustments(leaderAdjustments, {
                    partial: isPayrollReviewPartial(payrollReviewEmployeeSelection(null, state)),
                    hoursFiltered: leaderFilter !== 'all' && normalizeLeaderHoursScope(state.exportConfig.leaderHoursScope) === LEADER_HOURS_SCOPES.LEADER
                })}

                ${activeRegistration ? renderPayrollRegistrationActions({
                    registration: activeRegistration.registration,
                    gate: payrollClosureGate,
                    excess: activeRegistration.excess
                }) : renderPayrollClosurePanel({
                    gate: payrollClosureGate,
                    now: Date.now()
                })}
            </div>
            </div>
            
                    </section>

                    <div class="payroll-guide-navigation">
                        <button type="button"
                                class="payroll-guide-navigation__back"
                                data-payroll-action="set-payroll-guide-step"
                                data-value="${previousGuideStep}"
                                ${guideStep === 'period' ? 'disabled aria-disabled="true"' : ''}>
                            Atrás
                        </button>
                        ${guideStep !== 'review' ? `
                            <button type="button"
                                    class="payroll-guide-navigation__next"
                                    data-payroll-action="set-payroll-guide-step"
                                    data-value="${nextGuideStep}">
                                Continuar <span aria-hidden="true">→</span>
                            </button>
                        ` : '<span class="payroll-guide-navigation__ready">Listo para exportar →</span>'}
                    </div>
                </main>

`;
}

function renderPayrollGeneratorSummaryAmounts({
    mobileSummaryExpanded, state, exportData, totalAmount, hasInvalidNetRows, hasZeroNetRows, grossAmount,
    expandedSummary, bonusAmount, bonusDetails, deductionAmount, deductionDetails, activeRegistration,
    loanSummary, loanAmount
}) {
    return `                <aside class="payroll-guide-summary ${mobileSummaryExpanded ? 'is-mobile-expanded' : ''}" aria-label="Resumen de nómina">
                    ${renderPayrollMobileSummary({ expanded: mobileSummaryExpanded, periodStart: state.exportConfig.periodStart,
                        periodEnd: state.exportConfig.periodEnd, employeeCount: exportData.length, total: totalAmount,
                        invalid: hasInvalidNetRows, zero: hasZeroNetRows })}
                    <div class="payroll-guide-summary__details">
                        <div class="payroll-guide-summary__header">
                            <span>Resumen de nómina</span>
                            <strong>${formatDateShort(state.exportConfig.periodStart)} – ${formatDateShort(state.exportConfig.periodEnd)}</strong>
                        </div>
                        <dl class="payroll-guide-summary__values">
                        <div class="payroll-guide-summary__employee-count"><dt>Empleados</dt><dd>${exportData.length}</dd></div>
                        <div><dt>Salario bruto</dt><dd>${formatCurrency(grossAmount)}</dd></div>
                        <div class="payroll-guide-summary__expandable">
                            <dt>
                                <button type="button"
                                        class="payroll-guide-summary__toggle"
                                        data-payroll-action="toggle-payroll-summary-detail"
                                        data-value="bonuses"
                                        aria-expanded="${Boolean(expandedSummary.bonuses)}"
                                        aria-label="${expandedSummary.bonuses ? 'Ocultar' : 'Mostrar'} detalle de bonificaciones">
                                    <span>Bonificaciones</span>
                                    ${icons.get(expandedSummary.bonuses ? 'chevron-up' : 'chevron-down', { size: 13 })}
                                </button>
                            </dt>
                            <dd class="${getSummaryAmountClass(bonusAmount, 'is-positive')}">+${formatCurrency(bonusAmount)}</dd>
                        </div>
                        ${expandedSummary.bonuses ? renderAdjustmentSummaryDetails(bonusDetails, 'bonuses') : ''}
                        <div class="payroll-guide-summary__expandable">
                            <dt>
                                <button type="button"
                                        class="payroll-guide-summary__toggle"
                                        data-payroll-action="toggle-payroll-summary-detail"
                                        data-value="deductions"
                                        aria-expanded="${Boolean(expandedSummary.deductions)}"
                                        aria-label="${expandedSummary.deductions ? 'Ocultar' : 'Mostrar'} detalle de deducciones">
                                    <span>Deducciones</span>
                                    ${icons.get(expandedSummary.deductions ? 'chevron-up' : 'chevron-down', { size: 13 })}
                                </button>
                            </dt>
                            <dd class="${getSummaryAmountClass(deductionAmount, 'is-negative')}">−${formatCurrency(deductionAmount)}</dd>
                        </div>
                        ${expandedSummary.deductions ? renderAdjustmentSummaryDetails(deductionDetails, 'deductions') : ''}
                        <div class="payroll-guide-summary__loan-row">
                            <dt>Préstamos</dt>
                            ${activeRegistration
                                ? '<span class="is-zero">ya anotados</span>'
                                : `<span class="${getSummaryAmountClass(loanSummary.selectedInterest, 'is-loan')}">Interés ${formatCurrency(loanSummary.selectedInterest)}</span>`}
                            <dd class="${getSummaryAmountClass(loanAmount, 'is-loan')}">−${formatCurrency(loanAmount)}</dd>
                        </div>
                        <div class="is-total"><dt>Total neto</dt><dd>${formatCurrency(totalAmount)}</dd></div>
`;
}

function renderPayrollGeneratorSummaryActions({
    hasInvalidNetRows, hasZeroNetRows, invalidNetRows, zeroNetRows, activeRegistration, payrollClosureGate
}) {
    return `                        </dl>
                        <div class="payroll-guide-summary__validation ${hasInvalidNetRows ? 'is-invalid' : hasZeroNetRows ? 'is-warning' : 'is-valid'}">
                        ${hasInvalidNetRows
                            ? `${icons.get('alert', { size: 16 })} ${invalidNetRows.length} pago(s) negativos requieren revisión`
                            : hasZeroNetRows
                                ? `${icons.get('alert', { size: 16 })} ${zeroNetRows.length} pago(s) en cero: puedes continuar`
                                : `${icons.get('check', { size: 16 })} Cálculo listo para continuar`}
                        </div>
                        ${activeRegistration ? renderPayrollRegistrationActions({
                            registration: activeRegistration.registration,
                            gate: payrollClosureGate,
                            excess: activeRegistration.excess,
                            variant: 'summary'
                        }) : ''}
                        <div class="payroll-guide-summary__actions">
                        <button type="button"
                                data-payroll-action="send-to-splitx"
                                ${hasInvalidNetRows ? 'disabled aria-disabled="true"' : ''}>
                            ${icons.get('splitx', { size: 16 })} Abrir en SplitX
                        </button>
                        <button type="button"
                                data-payroll-action="export-payroll-pdf"
                                ${hasInvalidNetRows ? 'disabled aria-disabled="true"' : ''}>
                            ${icons.get('file-pdf', { size: 15 })} Exportar PDF
                        </button>
                        <button type="button"
                                data-payroll-action="copy-export-json"
                                ${hasInvalidNetRows ? 'disabled aria-disabled="true"' : ''}>
                            ${icons.get('copy', { size: 15 })} Copiar JSON
                        </button>
                        <button type="button"
                                data-payroll-action="download-export-json"
                                ${hasInvalidNetRows ? 'disabled aria-disabled="true"' : ''}>
                            ${icons.get('download', { size: 15 })} Descargar .json
                        </button>
                        </div>
                    </div>
                </aside>
            </div>
        </div>
    `;
}

function renderAdjustmentSummaryDetails(summary, kind) {
    const isBonus = kind === 'bonuses';
    const amountClass = isBonus ? 'is-positive' : 'is-negative';
    const individualLabel = isBonus ? 'Bonificaciones individuales' : 'Deducciones individuales';
    const totalLabel = isBonus ? 'Total bonificaciones' : 'Total deducciones';
    const globalRows = summary.globals.map(item => {
        const basis = item.type === 'percentage'
            ? `${item.value}%`
            : formatCurrency(item.value);
        return `
            <div class="payroll-summary-detail__row">
                <span>
                    <strong>${escapeHTML(item.label)}</strong>
                    <small>${basis}</small>
                </span>
                <b class="${getSummaryAmountClass(item.amount, amountClass)}">${formatCurrency(item.amount)}</b>
            </div>
        `;
    }).join('');
    const individualRow = summary.individualCount > 0
        ? `
            <div class="payroll-summary-detail__row">
                <span>
                    <strong>${individualLabel}</strong>
                    <small>${summary.individualCount} ajuste(s) agrupado(s)</small>
                </span>
                <b class="${getSummaryAmountClass(summary.individualAmount, amountClass)}">${formatCurrency(summary.individualAmount)}</b>
            </div>
        `
        : '';

    return `
        <div class="payroll-summary-detail payroll-summary-detail--${kind}">
            ${globalRows || individualRow ? `${globalRows}${individualRow}` : '<p>No hay ajustes incluidos.</p>'}
            <div class="payroll-summary-detail__total">
                <span>${totalLabel}</span>
                <strong class="${getSummaryAmountClass(summary.totalAmount, amountClass)}">${formatCurrency(summary.totalAmount)}</strong>
            </div>
        </div>
    `;
}

function generateExportData({ byLeader = true, withEmployeeSelection = true, withInclusion = true } = {}) {
    // Cálculo legacy: con obras activas lanzaría LegacyPayrollUnavailableError.
    // Las filas de la obra salen de getScopedReviewRows().
    if (isProjectsEnabled()) return [];
    const state = getState();
    const { periodStart, periodEnd, deductions } = state.exportConfig;
    const adjustmentSelections = getPayrollAdjustmentPeriodRuntimeSelections(
        periodStart,
        periodEnd
    );
    if (!periodStart || !periodEnd) return [];

    const filteredEmployees = getPayrollEmployeesForPeriod({ ...state, exportConfig: { ...state.exportConfig, leaderFilter: 'all' } }, periodStart, periodEnd);

    const baseRows = filteredEmployees.map(emp => {
        // PayrollService resuelve el alcance contra el desglose real del período.
        // Pasar la colección completa evita decidir aquí con posiciones actuales
        // y perder trabajo histórico o multiposición.
        // Loans are applied once, below, from the temporary selection.
        const payroll = calculatePayrollBeforeLoans(
            payrollService,
            emp.id,
            periodStart,
            periodEnd,
            deductions || [],
            state.exportConfig.bonuses || [],
            adjustmentSelections
        );
        
        const organization = buildPayrollHistoricalOrganization({
            employee: emp,
            breakdown: payroll.breakdown || [],
            positions: state.positions,
            leaders: state.leaders
        });
            
        return {
            id: parseInt(emp.number) || 0,
            nombre: `${emp.name} (Ref #${emp.number})`,
            monto: payroll.neto, // <--- PRECISIÓN TOTAL: No redondear aquí (Permitir estilo Excel)
            _brutoOriginal: payroll.brutoOriginal,
            _bruto: payroll.bruto,
            _bonuses: payroll.bonuses,
            _deductions: payroll.deductions,
            _bonusDetails: payroll.bonusBreakdown || [],
            _deductionDetails: payroll.deductionBreakdown || [],
            _positionBreakdown: payroll.breakdown || [],
            ...(payroll.personalAdjustmentPayerId !== undefined ? { _personalAdjustmentPayerId: payroll.personalAdjustmentPayerId } : {}),
            _employeeId: emp.id,
            _employeeName: emp.name,
            _employeePosition: organization.positionName,
            _leaderRefs: organization.leaderRefs,
            _number: emp.number
        };
    });

    const registration = getActivePayrollRegistration(state.exportConfig.payrollRegistration, periodStart, periodEnd);
    const sourceRows = applyPayrollLoanDeductions(
        baseRows,
        state.employees,
        registration ? [] : (state.exportConfig.payrollLoanSelection || []),
        periodEnd
    );
    const previewRows = withInclusion ? applyPayrollPreviewInclusion(
        sourceRows,
        state.exportConfig.payrollPreviewInclusion
    ) : sourceRows;
    const rows = filterPayablePayrollPreviewRows(previewRows)
        // Keep selected-loan rows even when their resulting payment is invalid,
        // and keep applied adjustment rows so the UI can show zero/negative
        // conflicts instead of silently omitting the employee.
        .filter(emp =>
            emp._montoBeforeLoans > 0.001
            || emp._loans > 0
            || (emp._bonusDetails || []).length > 0
            || (emp._deductionDetails || []).length > 0
        )
        .sort((a, b) => String(a._number || a.id).localeCompare(String(b._number || b.id), 'es', { numeric: true }));
    const effective = registration ? applyRegistrationLoans(rows,
        collectRegistrationPayments(state.employees, periodStart, periodEnd), registration.loanMode) : rows;
    if (!byLeader) return effective;
    const byPayer = filterPayrollRowsByLeader(effective, { leaderId: state.exportConfig.leaderFilter,
        positions: state.positions, employees: state.employees, hoursScope: state.exportConfig.leaderHoursScope });
    return withEmployeeSelection ? filterPayrollReviewEmployees(byPayer, payrollReviewEmployeeSelection(null, state)) : byPayer;
}

function adjustmentKindLabel(kind) {
    return kind === 'bonuses' ? 'bonificación' : 'deducción';
}

function createPayrollAdjustmentIdFactory(createdAt) {
    let serial = 0;
    return prefix => {
        serial += 1;
        const entropy = globalThis.crypto?.randomUUID?.()
            || Math.random().toString(36).slice(2);
        return `${prefix}-${createdAt}-${serial}-${entropy}`;
    };
}

function buildDesktopAdjustment(kind, draft, current = {}) {
    const state = getState();
    const prefix = kind === 'bonuses' ? 'BON' : 'DED';
    const defaultName = kind === 'bonuses' ? 'Bonificación' : 'Descuento';
    const employeeTargetIds = draft.scope === 'employee'
        ? [...new Set((draft.targetIds || []).map(String))]
            .sort((left, right) => left.localeCompare(right, 'es', { numeric: true }))
        : [];
    const item = {
        id: current.id || `${prefix}-${Date.now()}-${state.exportConfig[kind]?.length || 0}`,
        name: draft.name || defaultName,
        type: draft.type,
        value: draft.value,
        scope: draft.scope,
        targetId: draft.scope === 'global'
            ? null
            : draft.scope === 'employee'
                ? employeeTargetIds[0]
                : String(draft.targetId),
        remembered: Boolean(draft.remembered),
        source: current.source || 'manual'
    };

    if (draft.scope === 'employee') {
        const selectedEmployees = employeeTargetIds.map(employeeId =>
            (state.employees || []).find(entry => String(entry.id) === employeeId)
        ).filter(Boolean);
        item.targetIds = employeeTargetIds;
        item.employeeIds = employeeTargetIds;
        item.employeeId = employeeTargetIds[0];
        item.employeeName = selectedEmployees.map(employee => employee.name).join(', ');
    }

    return item;
}

function validateDesktopAdjustment(draft) {
    if (!draft) return 'No se pudo leer el ajuste.';
    if (!Number.isFinite(draft.value) || draft.value <= 0) {
        return 'El valor debe ser mayor que cero.';
    }
    if (draft.scope !== 'global' && !draft.targetId) {
        return 'Seleccioná el destino del ajuste.';
    }
    if (
        draft.remembered &&
        ['leader', 'position', 'employee'].includes(draft.scope) &&
        !String(draft.name || '').trim()
    ) {
        return 'Escribe un concepto antes de guardar este ajuste.';
    }
    if (draft.remembered && draft.scope === 'employee' && draft.type !== 'fixed') {
        return 'Guardar como pago programado solo está disponible para monto fijo.';
    }
    return null;
}

function resolveActivePayrollPeriod(state) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (scopedView?.enabled && scopedView.period) {
        return scopedView.period;
    }
    return state?.exportConfig || {};
}

function buildAdjustmentEmployeePickerEntries() {
    const state = getState();
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const activeProjectId = isScoped ? scopedView.projectId : null;
    const operationScope = (isScoped && activeProjectId)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: String(activeProjectId) }
        : null;
    const period = scopedView?.period || state?.exportConfig || {};
    const { periodStart, periodEnd } = period;
    // One snapshot for the whole picker; active employees already have a calculated gross.
    const ctx = isScoped && scopedView.config
        ? (scopedView.request?.ctx || createPayrollProjectContext({ state, scope: operationScope }))
        : null;
    const previewById = new Map((scopedView?.previewRows || []).map(row => [String(row._employeeId), row]));

    let employees = ctx?.employees || state.employees || [];
    if (operationScope && !ctx) {
        employees = employees.filter(emp => entityInScope(emp, operationScope));
    }

    return [...employees]
        .sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), 'es', { numeric: true }))
        .map(employee => {
            let payroll = { brutoOriginal: 0, breakdown: [] };
            if (periodStart && periodEnd) {
                try {
                    if (isScoped && scopedView.config) {
                        const cached = previewById.get(String(employee.id));
                        payroll = cached ? { brutoOriginal: cached._brutoOriginal, breakdown: cached._positionBreakdown || [] }
                            : calculateEmployeePayrollWithContext(
                            ctx,
                            scopedView.config,
                            employee.id,
                            periodStart,
                            periodEnd,
                            state.exportConfig?.deductions || [],
                            state.exportConfig?.bonuses || []
                        );
                    } else {
                        payroll = calculatePayrollBeforeLoans(
                            payrollService,
                            employee.id,
                            periodStart,
                            periodEnd,
                            state.exportConfig.deductions || [],
                            state.exportConfig.bonuses || []
                        );
                    }
                } catch (_) {
                    // The picker must remain usable even if one historical payroll cannot be calculated.
                }
            }
            const organization = buildPayrollHistoricalOrganization({
                employee,
                breakdown: payroll.breakdown || [],
                positions: ctx?.positions || state.positions || [],
                leaders: ctx?.leaders || state.leaders || []
            });
            const positions = organization.positionName === 'Sin posicion'
                ? []
                : organization.positionName.split(',').map(name => name.trim()).filter(Boolean);
            return {
                id: String(employee.id),
                number: employee.number,
                name: employee.name,
                active: employee.active !== false,
                inPayroll: isScoped && scopedView.period && !scopedView.previewStale ? previewById.has(String(employee.id)) : null,
                positions,
                gross: Number(payroll.brutoOriginal) || 0
            };
        });
}

export async function openAdjustmentEmployeePicker(target) {
    const form = target?.closest('.payroll-adjustment-form');
    if (!form) return;
    const draft = readAdjustmentForm(form);
    const selectedIds = await openPayrollAdjustmentEmployeePicker({
        employees: buildAdjustmentEmployeePickerEntries(),
        selectedIds: draft?.targetIds || []
    });
    if (!selectedIds) return;
    updateAdjustmentEmployeeSelection(form, selectedIds, getState().employees || []);
    updateAdjustmentFormPresentation(form, latestPayrollPreviewRows, getState().positions || []);
}

export function removeAdjustmentEmployee(employeeId, target) {
    const form = target?.closest('.payroll-adjustment-form');
    if (!form || employeeId == null) return;
    const selectedIds = (readAdjustmentForm(form)?.targetIds || [])
        .filter(id => id !== String(employeeId));
    updateAdjustmentEmployeeSelection(form, selectedIds, getState().employees || []);
    updateAdjustmentFormPresentation(form, latestPayrollPreviewRows, getState().positions || []);
}

function persistAdjustmentDefault(kind, previous, next) {
    const state = getState();
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);

    if (isScoped && scopedView.config && scopedView.projectId) {
        const currentConfig = scopedView.config;
        let defaults = currentConfig;
        if (previous?.id && resolveAdjustmentScope(previous).scope !== 'employee') {
            defaults = { ...defaults, payrollDefaults: updateRememberedDefault(defaults, kind, previous, false) };
        }
        if (next?.remembered && resolveAdjustmentScope(next).scope !== 'employee') {
            defaults = { ...defaults, payrollDefaults: updateRememberedDefault(defaults, kind, next, true) };
        }
        const updatedConfig = {
            ...currentConfig,
            payrollDefaults: defaults.payrollDefaults,
            __payrollDefaultsPatch: defaults.payrollDefaults,
            updatedAt: Date.now()
        };
        payrollRuntime.saveConfig(updatedConfig).catch(err => {
            console.error('Failed to save project payroll defaults:', err);
        });
        return;
    }

    stateManager.batchSetState(() => {
        let defaults = state.settings;
        if (previous?.id && resolveAdjustmentScope(previous).scope !== 'employee') {
            state.settings.payrollDefaults = updateRememberedDefault(defaults, kind, previous, false);
            defaults = state.settings;
        }
        if (next?.remembered && resolveAdjustmentScope(next).scope !== 'employee') {
            state.settings.payrollDefaults = updateRememberedDefault(defaults, kind, next, true);
        }
    });
    context.saveToLocalStorage({ immediate: true, announce: false });
}

export async function addDesktopAdjustment(kind, target) {
    if (!['deductions', 'bonuses'].includes(kind)) return;
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const startingProjectId = isScoped ? scopedView.projectId : null;

    const form = target?.closest('.payroll-adjustment-form');
    const draft = readAdjustmentForm(form);
    const validationError = validateDesktopAdjustment(draft);
    if (validationError) {
        window.showNotification?.(validationError, 'error');
        return;
    }

    const state = getState();
    const savesEmployeePayment = draft.remembered &&
        draft.scope === 'employee' &&
        draft.type === 'fixed';
    if (savesEmployeePayment) {
        const previousEmployees = [...(state.employees || [])];
        const previousExportConfig = {
            ...state.exportConfig,
            payrollAdjustmentComposerScopes: {
                ...(state.exportConfig.payrollAdjustmentComposerScopes || {})
            }
        };
        let stateApplied = false;
        let result;
        try {
            const createdAt = Date.now();
            result = buildPayrollAdjustmentInstallmentSave({
                employees: state.employees,
                kind,
                draft: isScoped ? { ...draft, projectId: startingProjectId } : draft,
                createdAt
            }, { createId: createPayrollAdjustmentIdFactory(createdAt) });

            if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
                return;
            }

            stateManager.setState({
                employees: result.employees,
                exportConfig: {
                    ...state.exportConfig,
                    payrollAdjustmentComposerScopes: {
                        ...(state.exportConfig.payrollAdjustmentComposerScopes || {}),
                        [kind]: draft.scope
                    }
                }
            });
            stateApplied = true;
            const persistenceOutcome = await Promise.resolve(context.saveToLocalStorage({
                immediate: true,
                announce: false,
                requireLocalSuccess: true
            }));
            if (persistenceOutcome?.localOk !== true) {
                throw new Error(draft.installmentsEnabled
                    ? 'No se pudieron guardar las cuotas en este dispositivo. No se realizó ningún cambio.'
                    : 'No se pudieron guardar los pagos programados en este dispositivo. No se realizó ningún cambio.');
            }
        } catch (error) {
            if (stateApplied) {
                stateManager.setState({
                    employees: previousEmployees,
                    exportConfig: previousExportConfig
                });
            }
            window.showNotification?.(
                error?.message || 'No se pudieron guardar los pagos programados. No se realizó ningún cambio.',
                'error'
            );
            return;
        }

        if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
            return;
        }

        window.showNotification?.(result.notice, 'success');
        if (isScoped) {
            await refreshScopedPayrollPreview();
        } else {
            context.render();
        }
        return;
    }

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return;
    }
    const item = buildDesktopAdjustment(kind, draft);
    if (isScoped && startingProjectId) {
        item.projectId = startingProjectId;
    }
    stateManager.batchSetState(() => {
        if (!state.exportConfig[kind]) state.exportConfig[kind] = [];
        state.exportConfig[kind].push(item);
        state.exportConfig.payrollAdjustmentComposerScopes = {
            ...(state.exportConfig.payrollAdjustmentComposerScopes || {}),
            [kind]: draft.scope
        };
    });
    if (item.remembered) persistAdjustmentDefault(kind, null, item);
    window.showNotification?.(`${adjustmentKindLabel(kind)} agregada.`, 'success');
    if (isScoped) {
        await refreshScopedPayrollPreview();
    } else {
        context.render();
    }
}

function notifyScheduledSelectionChanged() {
    window.showNotification?.(
        'Esta lista cambió. Abre nuevamente Programados e inténtalo otra vez.',
        'error'
    );
    return false;
}

function getScheduledSelectionPlan(state, reference) {
    if (!reference || reference.referenceType !== 'plan' ||
        !['deductions', 'bonuses'].includes(reference.kind)) {
        return null;
    }
    const period = resolveActivePayrollPeriod(state);
    if (reference.periodStart !== String(period?.periodStart || '') ||
        reference.periodEnd !== String(period?.periodEnd || '')) {
        return null;
    }
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const activeProjectId = isScoped ? scopedView.projectId : null;
    const operationScope = (isScoped && activeProjectId)
        ? { ...captureEntityProjectScope(), enabled: true, projectId: String(activeProjectId) }
        : null;

    const employee = (state.employees || []).find(item =>
        String(item?.id) === reference.employeeId &&
        (!operationScope || entityInScope(item, operationScope))
    );
    const plan = (employee?.[reference.kind] || []).find(item =>
        String(item?.id) === reference.planId
    );
    if (!employee || employee.active === false || !plan ||
        String(plan.employeeId) !== reference.employeeId ||
        plan.kind !== reference.kind || plan.status !== 'active' ||
        String(plan.firstPeriodStart || '') > reference.periodStart) {
        return null;
    }
    return { employee, plan };
}

export function setScheduledAdjustmentPeriodSelection(referenceToken, value) {
    const reference = resolveScheduledActionReference(referenceToken);
    const state = getState();
    if (!getScheduledSelectionPlan(state, reference)) {
        return notifyScheduledSelectionChanged();
    }
    let choice;
    try {
        choice = parsePayrollAdjustmentPeriodSelectionValue(value);
    } catch (error) {
        window.showNotification?.(error.message, 'error');
        return false;
    }
    setPayrollAdjustmentPeriodRuntimeSelection(reference, choice);
    const { payrollAdjustmentPeriodSelections: _residue, ...exportConfig } =
        state.exportConfig;
    stateManager.setState({
        exportConfig: {
            ...exportConfig,
            payrollPaidConfirmation: null
        }
    });
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (scopedView?.enabled) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.render();
    }
    return true;
}

export function setScheduledAdjustmentGroupPeriodSelection(referenceToken, value) {
    const reference = resolveScheduledActionReference(referenceToken);
    const state = getState();
    const period = resolveActivePayrollPeriod(state);
    if (!reference || reference.referenceType !== 'group' ||
        !['deductions', 'bonuses'].includes(reference.kind) ||
        reference.periodStart !== String(period?.periodStart || '') ||
        reference.periodEnd !== String(period?.periodEnd || '') ||
        !Array.isArray(reference.members) || reference.members.length === 0) {
        return notifyScheduledSelectionChanged();
    }
    const memberReferences = reference.members.map(member => ({
        referenceType: 'plan',
        kind: reference.kind,
        planId: member.planId,
        employeeId: member.employeeId,
        periodStart: reference.periodStart,
        periodEnd: reference.periodEnd,
        projectionRevision: reference.projectionRevision
    }));
    if (memberReferences.some(member => !getScheduledSelectionPlan(state, member))) {
        return notifyScheduledSelectionChanged();
    }
    let choice;
    try {
        choice = parsePayrollAdjustmentPeriodSelectionValue(value);
    } catch (error) {
        window.showNotification?.(error.message, 'error');
        return false;
    }
    setPayrollAdjustmentPeriodRuntimeSelections(memberReferences, choice);
    const { payrollAdjustmentPeriodSelections: _residue, ...exportConfig } =
        state.exportConfig;
    stateManager.setState({
        exportConfig: {
            ...exportConfig,
            payrollPaidConfirmation: null
        }
    });
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (scopedView?.enabled) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.render();
    }
    return true;
}

function cancellationMembers(reference) {
    if (reference?.referenceType === 'plan') {
        return [{
            employeeId: reference.employeeId,
            planId: reference.planId,
            groupId: reference.groupId,
            updatedAt: reference.updatedAt,
            currentPayrollTotal: reference.currentPayrollTotal
        }];
    }
    if (reference?.referenceType === 'group') {
        return Array.isArray(reference.cancellationMembers)
            ? reference.cancellationMembers.map(member => ({ ...member }))
            : [];
    }
    return [];
}

function prepareScheduledRemoval(state, reference) {
    const period = resolveActivePayrollPeriod(state);
    if (!reference || !['deductions', 'bonuses'].includes(reference.kind) ||
        reference.periodStart !== String(period?.periodStart || '') ||
        reference.periodEnd !== String(period?.periodEnd || '')) {
        throw new Error('Esta lista cambió. Abre nuevamente Programados e inténtalo otra vez.');
    }
    const members = cancellationMembers(reference);
    if (reference.referenceType === 'group') {
        const actualMembers = (state.employees || []).flatMap(employee =>
            (Array.isArray(employee?.[reference.kind]) ? employee[reference.kind] : [])
                .filter(plan => isPayrollAdjustmentInstallmentPlan(plan) &&
                    String(plan.groupId) === String(reference.groupId) &&
                    ['active', 'paused', 'completed'].includes(plan.status)
                )
                .map(plan => `${String(plan.employeeId)}:${String(plan.id)}`)
        ).sort();
        const expectedMembers = members.map(member =>
            `${String(member.employeeId)}:${String(member.planId)}`
        ).sort();
        if (JSON.stringify(actualMembers) !== JSON.stringify(expectedMembers)) {
            throw new Error('La programación cambió. Ábrela nuevamente e inténtalo otra vez.');
        }
    }
    if (members.length === 0) {
        throw new Error('Esta lista cambió. Abre nuevamente Programados e inténtalo otra vez.');
    }
    const result = removeOrCancelPayrollAdjustmentPlans(state.employees || [], {
        kind: reference.kind,
        members,
        now: Date.now(),
        actor: settlementOperatorId()
    });
    const employeeById = new Map((state.employees || []).map(employee => [String(employee.id), employee]));
    return {
        ...result,
        members,
        employeeNames: members.map(member => employeeById.get(String(member.employeeId))?.name || 'Empleado'),
        currentPayrollTotal: members.reduce(
            (sum, member) => sum + (Number(member.currentPayrollTotal) || 0), 0
        )
    };
}

/** Guarda en el dispositivo el cambio de un plan; si falla, vuelve atrás. */
async function commitScheduledPlanChange(compute, successMessage) {
    const state = getState();
    const previousEmployees = state.employees;
    let next;
    try {
        next = compute(state.employees || []);
        stateManager.setState({ employees: next.employees });
        const outcome = await Promise.resolve(context.saveToLocalStorage({ immediate: true, announce: false, requireLocalSuccess: true }));
        if (outcome?.localOk !== true) throw new Error('No se pudo guardar el cambio en este dispositivo. No se realizó ningún cambio.');
    } catch (error) {
        if (next) stateManager.setState({ employees: previousEmployees });
        window.showNotification?.(error?.message || 'No se pudo guardar el cambio. No se realizó ningún cambio.', 'error');
        return false;
    }
    window.showNotification?.(successMessage, 'success');
    if (payrollRuntime?.getCurrentView?.()?.enabled) await refreshScopedPayrollPreview();
    else context.render();
    return true;
}

/** «Editar» un plan programado: lo aplicado queda igual; cambia lo pendiente. */
export async function saveScheduledAdjustmentEdit(referenceToken, form) {
    const reference = resolveScheduledActionReference(referenceToken);
    if (!reference || reference.referenceType !== 'plan' || !form) return notifyScheduledSelectionChanged();
    const field = name => form.querySelector(`[name="${name}"]`)?.value ?? '';
    return commitScheduledPlanChange(employees => editPayrollAdjustmentPlan(employees, {
        kind: reference.kind,
        employeeId: reference.employeeId,
        planId: reference.planId,
        expectedUpdatedAt: reference.updatedAt,
        name: field('name'),
        amount: Number(String(field('amount')).replace(/[^0-9.]/g, '')),
        installmentCount: Number(field('installmentCount')),
        firstPeriodStart: field('firstPeriodStart'),
        now: Date.now(),
        actor: settlementOperatorId()
    }), 'Programación actualizada. Lo ya aplicado no cambió.');
}

/** «Quitar de la lista» un plan completado o cancelado (el historial se conserva). */
export async function archiveScheduledAdjustment(referenceToken) {
    const reference = resolveScheduledActionReference(referenceToken);
    if (!reference || reference.referenceType !== 'plan') return notifyScheduledSelectionChanged();
    const confirmed = await Modal.confirm({
        title: 'Quitar de la lista',
        message: 'No queda nada pendiente. Se oculta de Programados; los pagos siguen en el historial de las nóminas cerradas.',
        confirmText: 'Quitar de la lista',
        cancelText: 'Volver',
        type: 'warning'
    });
    if (!confirmed) return false;
    return commitScheduledPlanChange(employees => archivePayrollAdjustmentPlan(employees, {
        kind: reference.kind,
        employeeId: reference.employeeId,
        planId: reference.planId,
        expectedUpdatedAt: reference.updatedAt,
        now: Date.now(),
        actor: settlementOperatorId()
    }), 'Quitado de la lista. El historial se conserva.');
}

export async function removeScheduledAdjustment(referenceToken) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const startingProjectId = isScoped ? scopedView.projectId : null;

    const initialReference = resolveScheduledActionReference(referenceToken);
    let initial;
    try {
        initial = prepareScheduledRemoval(getState(), initialReference);
    } catch (error) {
        window.showNotification?.(error?.message ||
            'Esta lista cambió. Abre nuevamente Programados e inténtalo otra vez.', 'error');
        return false;
    }
    const count = initial.members.length;
    const retained = initial.cancelledCount;
    const confirmed = await Modal.confirm({
        title: count === 1 ? 'Quitar pago programado' : 'Quitar programación',
        message: `${count === 1 ? initial.employeeNames[0] : `${count} empleados`}. ` +
            `En esta nómina se quitarán ${formatCurrency(initial.currentPayrollTotal)}. ` +
            (retained > 0
                ? `Se conservarán los pagos ya registrados y el saldo de ${retained} ${retained === 1 ? 'empleado' : 'empleados'}. `
                : 'No hay pagos anteriores que conservar. ') +
            'Los demás datos de los empleados permanecerán sin cambios.',
        confirmText: initial.cancelledCount > 0 ? 'Cancelar programación' : 'Eliminar programación',
        cancelText: 'Volver',
        type: 'warning'
    });
    if (!confirmed) return false;

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return notifyScheduledSelectionChanged();
    }

    const confirmedReference = resolveScheduledActionReference(referenceToken);
    if (!confirmedReference || confirmedReference.projectionRevision !== initialReference.projectionRevision ||
        confirmedReference.referenceType !== initialReference.referenceType ||
        confirmedReference.kind !== initialReference.kind) {
        return notifyScheduledSelectionChanged();
    }

    const state = getState();
    const previousEmployees = state.employees;
    let committed;
    try {
        committed = prepareScheduledRemoval(state, confirmedReference);
        stateManager.setState({ employees: committed.employees });
        const persistenceOutcome = await Promise.resolve(context.saveToLocalStorage({
            immediate: true,
            announce: false,
            requireLocalSuccess: true
        }));
        if (persistenceOutcome?.localOk !== true) {
            throw new Error('No se pudo guardar el cambio en este dispositivo. No se realizó ningún cambio.');
        }
    } catch (error) {
        if (committed) stateManager.setState({ employees: previousEmployees });
        window.showNotification?.(
            error?.message || 'No se pudo quitar la programación. No se realizó ningún cambio.',
            'error'
        );
        return false;
    }

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return false;
    }

    removePayrollAdjustmentPeriodRuntimeSelections(committed.members.map(member => ({
        kind: confirmedReference.kind,
        planId: member.planId,
        employeeId: member.employeeId,
        periodStart: confirmedReference.periodStart,
        periodEnd: confirmedReference.periodEnd
    })));
    window.showNotification?.(
        committed.cancelledCount > 0
            ? 'Programación cancelada. Los pagos anteriores se conservaron.'
            : 'Programación eliminada.',
        'success'
    );
    if (isScoped) {
        await refreshScopedPayrollPreview();
    } else {
        context.render();
    }
    return true;
}

export async function setScheduledAdjustmentPaused(referenceToken, paused) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const startingProjectId = isScoped ? scopedView.projectId : null;

    const planReference = resolveScheduledActionReference(referenceToken);
    if (!planReference) {
        window.showNotification?.(
            'Esta lista cambió. Abre nuevamente Programados e inténtalo otra vez.',
            'error'
        );
        return false;
    }
    if (!['deductions', 'bonuses'].includes(planReference.kind)) return false;

    if (paused) {
        const confirmed = await Modal.confirm({
            title: 'Pausar pago programado',
            message: 'No se aplicará en la nómina hasta que lo reanudes.',
            confirmText: 'Pausar',
            cancelText: 'Cancelar',
            type: 'warning'
        });
        if (!confirmed) return false;
    }

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return notifyScheduledSelectionChanged();
    }

    const confirmedReference = resolveScheduledActionReference(referenceToken);
    const sameCanonicalIdentity = confirmedReference &&
        confirmedReference.kind === planReference.kind &&
        confirmedReference.planId === planReference.planId &&
        confirmedReference.employeeId === planReference.employeeId &&
        confirmedReference.projectionRevision === planReference.projectionRevision;
    if (!sameCanonicalIdentity) {
        window.showNotification?.(
            'Esta lista cambió. Abre nuevamente Programados e inténtalo otra vez.',
            'error'
        );
        return false;
    }

    const { kind, employeeId, planId } = confirmedReference;
    const state = getState();
    const previousEmployees = state.employees;
    const now = Date.now();
    let changed = false;
    let nextEmployees;
    try {
        nextEmployees = (state.employees || []).map(employee => {
            if (String(employee.id) !== employeeId) return employee;
            let employeeChanged = false;
            const plans = (Array.isArray(employee[kind]) ? employee[kind] : []).map(plan => {
                if (String(plan?.id) !== planId) return plan;
                changed = true;
                employeeChanged = true;
                return setPayrollAdjustmentPlanPaused(plan, paused, now);
            });
            return employeeChanged ? { ...employee, [kind]: plans, updatedAt: now } : employee;
        });
        if (!changed) throw new Error('El pago programado ya no está disponible.');

        stateManager.setState({ employees: nextEmployees });
        const persistenceOutcome = await Promise.resolve(context.saveToLocalStorage({
            immediate: true,
            announce: false,
            requireLocalSuccess: true
        }));
        if (persistenceOutcome?.localOk !== true) {
            throw new Error(
                (paused ? 'No se pudo pausar' : 'No se pudo reanudar') +
                ' el pago programado en este dispositivo. No se realizó ningún cambio.'
            );
        }
    } catch (error) {
        if (changed) stateManager.setState({ employees: previousEmployees });
        window.showNotification?.(
            error?.message || 'No se pudo actualizar el pago programado. No se realizó ningún cambio.',
            'error'
        );
        return false;
    }

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return false;
    }

    window.showNotification?.(
        paused ? 'Pago programado pausado.' : 'Pago programado reanudado.',
        'success'
    );
    if (isScoped) {
        await refreshScopedPayrollPreview();
    } else {
        context.render();
    }
    return true;
}

export function updateDesktopAdjustment(kind, target) {
    if (!['deductions', 'bonuses'].includes(kind)) return;
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const startingProjectId = isScoped ? scopedView.projectId : null;

    const index = Number(target?.dataset.index);
    const state = getState();
    const previous = state.exportConfig[kind]?.[index];
    if (!previous) return;

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return;
    }

    const form = target.closest('.payroll-adjustment-form');
    const draft = readAdjustmentForm(form);
    const validationError = validateDesktopAdjustment(draft);
    if (validationError) {
        window.showNotification?.(validationError, 'error');
        return;
    }

    const next = buildDesktopAdjustment(kind, draft, previous);
    if (isScoped && startingProjectId) {
        next.projectId = startingProjectId;
    }
    stateManager.batchSetState(() => {
        state.exportConfig[kind][index] = next;
        state.exportConfig.payrollAdjustmentComposerScopes = {
            ...(state.exportConfig.payrollAdjustmentComposerScopes || {}),
            [kind]: draft.scope
        };
    });
    if (previous.remembered || next.remembered) {
        persistAdjustmentDefault(kind, previous, next);
    }
    window.showNotification?.(`${adjustmentKindLabel(kind)} actualizada.`, 'success');
    if (isScoped) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.render();
    }
}

export function removeDesktopAdjustment(kind, target) {
    if (!['deductions', 'bonuses'].includes(kind)) return;
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(scopedView?.enabled);
    const startingProjectId = isScoped ? scopedView.projectId : null;

    const index = Number(target?.dataset.index);
    const state = getState();
    const item = state.exportConfig[kind]?.[index];
    if (!item) return;

    if (isScoped && payrollRuntime?.getCurrentView?.()?.projectId !== startingProjectId) {
        return;
    }

    stateManager.batchSetState(() => {
        state.exportConfig[kind].splice(index, 1);
    });
    if (item.remembered || resolveAdjustmentScope(item).scope !== 'employee') {
        persistAdjustmentDefault(kind, item, null);
    }
    window.showNotification?.(`${adjustmentKindLabel(kind)} eliminada.`, 'success');
    if (isScoped) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.render();
    }
}

function generateExportDeductionsHTML() {
    const state = getState();
    const deductions = state.exportConfig.deductions || [];
    if (deductions.length === 0) return '<div style="text-align: center; color: #64748b; padding: 20px;">No hay deducciones configuradas</div>';

    // 🛡️ REFACTOR INDUSTRIAL: Preservar índices originales antes de filtrar
    // El sistema de Proxy de AppState genera nuevas instancias en cada acceso,
    // por lo que indexOf(ded) fallaría devolviendo -1.
    const mappedDeductions = deductions.map((ded, originalIndex) => ({ 
        data: ded, 
        index: originalIndex 
    }));

    const globalDeductions = mappedDeductions.filter(item => !item.data.employeeId);
    const employeeDeductions = mappedDeductions.filter(item => item.data.employeeId);

    const groupedByEmployee = employeeDeductions.reduce((acc, item) => {
        const key = item.data.employeeId || 'unknown';
        if (!acc[key]) acc[key] = [];
        acc[key].push(item);
        return acc;
    }, {});

    const renderDeductionRow = (item, allItems) => {
        const ded = item.data;
        const index = item.index;
        return renderExportDeductionInputRow(index, ded, state, allItems);
    };

    const globalHTML = globalDeductions.length > 0
        ? `<div style="margin-bottom: 12px; color: #94a3b8; font-size: 0.75rem; font-weight: 700;">${icons.get('info')} Deducciones generales</div>
           ${globalDeductions.map(item => renderDeductionRow(item, globalDeductions)).join('')}`
        : '';

    const employeeHTML = Object.entries(groupedByEmployee).map(([id, items]) => `
        <div style="margin-top: 16px; margin-bottom: 12px; color: #94a3b8; font-size: 0.75rem; font-weight: 700;">
            ${icons.get('personnel')} ${items[0].data.employeeName || (state.employees.find(e => e.id === id)?.name || 'Empleado')}
        </div>
        ${items.map(item => renderDeductionRow(item, items)).join('')}
    `).join('');

    return `${globalHTML}${employeeHTML}`;
}

function renderExportDeductionInputRow(index, ded, state, allItems) {
    return `
        <div style="background: #0f172a; padding: 12px; border-radius: 8px; border: 1px solid #334155; margin-bottom: 12px;">
            <div style="display: flex; gap: 12px; align-items: start;">
                <div style="flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;">
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                        <input type="radio" name="exportDeductionType_${index}" value="fixed" ${ded.type === 'fixed' ? 'checked' : ''} data-ui-change="updateExportDeductionType" data-ui-index="${index}" data-ui-arg="fixed" style="accent-color: #06b6d4;">
                        <span style="color: #f1f5f9;">Monto</span>
                    </label>
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                        <input type="radio" name="exportDeductionType_${index}" value="percentage" ${ded.type === 'percentage' ? 'checked' : ''} data-ui-change="updateExportDeductionType" data-ui-index="${index}" data-ui-arg="percentage" style="accent-color: #06b6d4;">
                        <span style="color: #f1f5f9;">Porcentaje%</span>
                    </label>
                </div>
                <div style="flex: 1;">
                    <input type="number" inputmode="decimal" class="form-input" 
                        id="export-deduction-value-${index}"
                        name="exportDeductionValue_${index}"
                        aria-label="Valor de deducción ${index + 1}"
                        autocomplete="off"
                        value="${ded.value || 0}" 
                        data-ui-input="updateExportDeductionValue" data-ui-index="${index}"
                        placeholder="0.00" min="0" step="${ded.type === 'fixed' ? '0.01' : '0.1'}" 
                        style="width: 100%; font-size: 0.875rem; padding: 8px; margin-bottom: 8px;">
                    <input type="text" class="form-input" 
                        id="export-deduction-name-${index}"
                        name="exportDeductionName_${index}"
                        aria-label="Nombre de deducción ${index + 1}"
                        autocomplete="off"
                        value="${ded.name || ''}" 
                        data-ui-input="updateExportDeductionName" data-ui-index="${index}"
                        placeholder="Nombre (ej: AFP, SFS...)" 
                        style="width: 100%; font-size: 0.75rem; padding: 6px;">
                    ${ded.employeeId ? `<div style="font-size: 0.7rem; color: #94a3b8; margin-top: 6px;">Empleado: ${ded.employeeName || (state.employees.find(e => e.id === ded.employeeId)?.name || 'N/A')}</div>` : ''}
                    ${!ded.employeeId ? `<label style="display: flex; align-items: center; gap: 6px; margin-top: 8px; cursor: pointer; font-size: 0.75rem; color: #cbd5e1;">
                        <input type="checkbox" data-payroll-action="toggle-remember-adjustment" data-kind="deductions" data-id="${index}" ${ded.remembered ? 'checked' : ''} style="accent-color: #06b6d4;">
                        Recordar
                    </label>` : ''}
                </div>
                ${allItems.length > 0 ? `<button type="button" data-payroll-action="remove-export-deduction" data-value="${index}" aria-label="Eliminar deducción" style="background: #ef4444; color: white; border: none; padding: 8px 12px; border-radius: 6px; cursor: pointer; font-size: 0.75rem; transition: all 0.2s;">${icons.get('delete')}</button>` : ''}
            </div>
        </div>
    `;
}

export function addExportDeduction() {
    const state = getState();
    if (!state.exportConfig.deductions) state.exportConfig.deductions = [];
    state.exportConfig.deductions.push({ type: 'percentage', value: 0, name: '' });
    context.render();
}

export function removeExportDeduction(index) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const item = state.exportConfig.deductions?.[index];
    if (item && !item.employeeId && item.id) {
        persistAdjustmentDefault('deductions', item, null);
    }
    stateManager.batchSetState(() => {
        state.exportConfig.deductions.splice(index, 1);
    });
    if (scopedView?.enabled) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.render();
    }
}

function syncRememberedAdjustment(kind, item, immediate = false) {
    if (!item || item.employeeId || !item.remembered) return;
    persistAdjustmentDefault(kind, null, item);
    if (!getScopedPayrollView()?.enabled) {
        context.saveToLocalStorage(immediate ? { immediate: true, announce: false } : undefined);
    }
}

export function toggleRememberGlobalAdjustment(kind, index, checked) {
    if (!['deductions', 'bonuses'].includes(kind)) return;
    const state = getState();
    const scopedView = getScopedPayrollView();
    const item = state.exportConfig[kind]?.[index];
    if (!item || item.employeeId) return;
    if (checked && !item.id) item.id = `${kind === 'deductions' ? 'DED' : 'BON'}-${Date.now()}-${index}`;
    const previous = { ...item };
    item.remembered = Boolean(checked);
    persistAdjustmentDefault(kind, previous, checked ? item : null);
    if (scopedView?.enabled) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.saveToLocalStorage({ immediate: true, announce: false });
        context.render();
    }
}

export function updateExportDeductionType(index, type) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const deductions = state.exportConfig.deductions;
    if (deductions && deductions[index]) {
        stateManager.batchSetState(() => {
            deductions[index].type = type;
        });
        syncRememberedAdjustment('deductions', deductions[index]);
        if (scopedView?.enabled) {
            refreshScopedPayrollPreview().catch(() => {});
        } else {
            context.render();
        }
    }
}

export function updateExportDeductionValue(index, value) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const deductions = state.exportConfig.deductions;
    if (deductions && deductions[index]) {
        stateManager.batchSetState(() => {
            deductions[index].value = parseFloat(value) || 0;
        });
        syncRememberedAdjustment('deductions', deductions[index]);
        if (scopedView?.enabled) {
            refreshScopedPayrollPreview().catch(() => {});
        } else {
            window.renderOptimizer.scheduleRender(() => context.render());
        }
    }
}

export function updateExportDeductionName(index, value) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const deductions = state.exportConfig.deductions;
    if (deductions && deductions[index]) {
        stateManager.batchSetState(() => {
            deductions[index].name = value;
        });
        syncRememberedAdjustment('deductions', deductions[index]);
        if (scopedView?.enabled) {
            refreshScopedPayrollPreview().catch(() => {});
        } else {
            window.renderOptimizer.scheduleRender(() => context.render());
        }
    }
}

export function addEmployeeDeductionsToExport() {
    const state = getState();
    if (!state.exportConfig.deductions) state.exportConfig.deductions = [];

    const employeesWithDeductions = getEmployeesWithDeductions();
    const existingKeys = new Set(
        state.exportConfig.deductions
            .filter(d => d.employeeId)
            .map(d => `${d.employeeId}:${d.type}:${d.value}:${d.name || ''}`)
    );

    employeesWithDeductions.forEach(emp => {
        filterLegacyEmployeeAdjustments(emp.deductions).forEach(ded => {
            const newDed = {
                id: ded.id || `DED-${Date.now()}`,
                type: ded.type,
                value: ded.value,
                name: ded.name || `Deducción ${emp.name}`,
                employeeId: emp.id,
                employeeName: emp.name,
                source: 'employee'
            };
            const key = `${newDed.employeeId}:${newDed.type}:${newDed.value}:${newDed.name || ''}`;
            if (!existingKeys.has(key)) {
                state.exportConfig.deductions.push(newDed);
                existingKeys.add(key);
            }
        });
    });

    state.exportConfig.employeeDeductionsAdded = true;
    if (window.showNotification) window.showNotification('✅ Deducciones individuales agregadas', 'success');
    context.render();
}

export function addEmployeeDeductionFromForm() {
    const state = getState();
    const employeeId = document.getElementById('payroll-emp-deduction-employee')?.value;
    const type = document.getElementById('payroll-emp-deduction-type')?.value || 'fixed';
    const value = parseFloat(document.getElementById('payroll-emp-deduction-value')?.value) || 0;
    const name = document.getElementById('payroll-emp-deduction-name')?.value?.trim() || 'Cargo individual';

    if (!employeeId) {
        if (window.showNotification) window.showNotification('❌ Selecciona un empleado', 'error');
        return;
    }
    if (value <= 0) {
        if (window.showNotification) window.showNotification('❌ El valor debe ser mayor a 0', 'error');
        return;
    }

    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return;

    if (!state.exportConfig.deductions) state.exportConfig.deductions = [];
    state.exportConfig.deductions.push({
        id: `DED-${Date.now()}`,
        type,
        value,
        name,
        employeeId: emp.id,
        employeeName: emp.name,
        source: 'manual'
    });

    if (window.showNotification) window.showNotification('✅ Cargo individual agregado', 'success');
    context.render();
}

// ---------------------- BONIFICACIONES GLOBALES E INDIVIDUALES ----------------------

function generateExportBonusesHTML() {
    const state = getState();
    const bonuses = state.exportConfig.bonuses || [];
    if (bonuses.length === 0) return '<div style="text-align: center; color: #64748b; padding: 20px;">No hay bonificaciones configuradas</div>';

    const mappedBonuses = bonuses.map((bon, originalIndex) => ({ 
        data: bon, 
        index: originalIndex 
    }));

    const globalBonuses = mappedBonuses.filter(item => !item.data.employeeId);
    const employeeBonuses = mappedBonuses.filter(item => item.data.employeeId);

    const groupedByEmployee = employeeBonuses.reduce((acc, item) => {
        const key = item.data.employeeId || 'unknown';
        if (!acc[key]) acc[key] = [];
        acc[key].push(item);
        return acc;
    }, {});

    const renderBonusRow = (item, allItems) => {
        const bon = item.data;
        const index = item.index;
        return renderExportBonusInputRow(index, bon, state, allItems);
    };

    const globalHTML = globalBonuses.length > 0
        ? `<div style="margin-bottom: 12px; color: #10b981; font-size: 0.75rem; font-weight: 700; display: flex; align-items: center; gap: 6px;">${icons.get('star', { size: 12 })} Bonos generales</div>
           ${globalBonuses.map(item => renderBonusRow(item, globalBonuses)).join('')}`
        : '';

    const employeeHTML = Object.entries(groupedByEmployee).map(([id, items]) => `
        <div style="margin-top: 16px; margin-bottom: 12px; color: #10b981; font-size: 0.75rem; font-weight: 700;">
            ${icons.get('personnel')} ${items[0].data.employeeName || (state.employees.find(e => e.id === id)?.name || 'Empleado')}
        </div>
        ${items.map(item => renderBonusRow(item, items)).join('')}
    `).join('');

    return `${globalHTML}${employeeHTML}`;
}

function renderExportBonusInputRow(index, bon, state, allItems) {
    return `
        <div style="background: rgba(16, 185, 129, 0.05); padding: 12px; border-radius: 8px; border: 1px solid #10b981; margin-bottom: 12px;">
            <div style="display: flex; gap: 12px; align-items: start;">
                <div style="flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;">
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                        <input type="radio" name="exportBonusType_${index}" value="fixed" ${bon.type === 'fixed' ? 'checked' : ''} data-ui-change="updateExportBonusType" data-ui-index="${index}" data-ui-arg="fixed" style="accent-color: #10b981;">
                        <span style="color: #f1f5f9;">Monto</span>
                    </label>
                    <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                        <input type="radio" name="exportBonusType_${index}" value="percentage" ${bon.type === 'percentage' ? 'checked' : ''} data-ui-change="updateExportBonusType" data-ui-index="${index}" data-ui-arg="percentage" style="accent-color: #10b981;">
                        <span style="color: #f1f5f9;">Porcentaje%</span>
                    </label>
                </div>
                <div style="flex: 1;">
                    <input type="number" inputmode="decimal" class="form-input" 
                        id="export-bonus-value-${index}"
                        name="exportBonusValue_${index}"
                        aria-label="Valor de bono ${index + 1}"
                        autocomplete="off"
                        value="${bon.value || 0}" 
                        data-ui-input="updateExportBonusValue" data-ui-index="${index}"
                        placeholder="0.00" min="0" step="${bon.type === 'fixed' ? '0.01' : '0.1'}" 
                        style="width: 100%; font-size: 0.875rem; padding: 8px; margin-bottom: 8px; border-color: rgba(16, 185, 129, 0.3);">
                    <input type="text" class="form-input" 
                        id="export-bonus-name-${index}"
                        name="exportBonusName_${index}"
                        aria-label="Nombre de bono ${index + 1}"
                        autocomplete="off"
                        value="${bon.name || ''}" 
                        data-ui-input="updateExportBonusName" data-ui-index="${index}"
                        placeholder="Nombre (ej: Bono mensual...)" 
                        style="width: 100%; font-size: 0.75rem; padding: 6px; border-color: rgba(16, 185, 129, 0.3);">
                    ${bon.employeeId ? `<div style="font-size: 0.7rem; color: #10b981; margin-top: 6px;">Empleado: ${bon.employeeName || (state.employees.find(e => e.id === bon.employeeId)?.name || 'N/A')}</div>` : ''}
                    ${!bon.employeeId ? `<label style="display: flex; align-items: center; gap: 6px; margin-top: 8px; cursor: pointer; font-size: 0.75rem; color: #cbd5e1;">
                        <input type="checkbox" data-payroll-action="toggle-remember-adjustment" data-kind="bonuses" data-id="${index}" ${bon.remembered ? 'checked' : ''} style="accent-color: #10b981;">
                        Recordar
                    </label>` : ''}
                </div>
                ${allItems.length > 0 ? `<button type="button" data-payroll-action="remove-export-bonus" data-value="${index}" aria-label="Eliminar bono" style="background: #ef4444; color: white; border: none; padding: 8px 12px; border-radius: 6px; cursor: pointer; font-size: 0.75rem; transition: all 0.2s;">${icons.get('delete')}</button>` : ''}
            </div>
        </div>
    `;
}

export function addExportBonus() {
    const state = getState();
    if (!state.exportConfig.bonuses) state.exportConfig.bonuses = [];
    state.exportConfig.bonuses.push({ type: 'fixed', value: 0, name: '' });
    context.render();
}

export function removeExportBonus(index) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const item = state.exportConfig.bonuses?.[index];
    if (item && !item.employeeId && item.id) {
        persistAdjustmentDefault('bonuses', item, null);
    }
    stateManager.batchSetState(() => {
        state.exportConfig.bonuses.splice(index, 1);
    });
    if (scopedView?.enabled) {
        refreshScopedPayrollPreview().catch(() => {});
    } else {
        context.render();
    }
}

export function updateExportBonusType(index, type) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const bonuses = state.exportConfig.bonuses;
    if (bonuses && bonuses[index]) {
        stateManager.batchSetState(() => {
            bonuses[index].type = type;
        });
        syncRememberedAdjustment('bonuses', bonuses[index]);
        if (scopedView?.enabled) {
            refreshScopedPayrollPreview().catch(() => {});
        } else {
            context.render();
        }
    }
}

export function updateExportBonusValue(index, value) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const bonuses = state.exportConfig.bonuses;
    if (bonuses && bonuses[index]) {
        stateManager.batchSetState(() => {
            bonuses[index].value = parseFloat(value) || 0;
        });
        syncRememberedAdjustment('bonuses', bonuses[index]);
        if (scopedView?.enabled) {
            refreshScopedPayrollPreview().catch(() => {});
        } else {
            window.renderOptimizer.scheduleRender(() => context.render());
        }
    }
}

export function updateExportBonusName(index, value) {
    const state = getState();
    const scopedView = getScopedPayrollView();
    const bonuses = state.exportConfig.bonuses;
    if (bonuses && bonuses[index]) {
        stateManager.batchSetState(() => {
            bonuses[index].name = value;
        });
        syncRememberedAdjustment('bonuses', bonuses[index]);
        if (scopedView?.enabled) {
            refreshScopedPayrollPreview().catch(() => {});
        } else {
            window.renderOptimizer.scheduleRender(() => context.render());
        }
    }
}

export function addEmployeeBonusesToExport() {
    const state = getState();
    if (!state.exportConfig.bonuses) state.exportConfig.bonuses = [];

    const employeesWithBonuses = getEmployeesWithBonuses();
    const existingKeys = new Set(
        state.exportConfig.bonuses
            .filter(b => b.employeeId)
            .map(b => `${b.employeeId}:${b.type}:${b.value}:${b.name || ''}`)
    );

    employeesWithBonuses.forEach(emp => {
        filterLegacyEmployeeAdjustments(emp.bonuses).forEach(bon => {
            const newBon = {
                id: bon.id || `BON-${Date.now()}`,
                type: bon.type,
                value: bon.value,
                name: bon.name || `Bono ${emp.name}`,
                employeeId: emp.id,
                employeeName: emp.name,
                source: 'employee'
            };
            const key = `${newBon.employeeId}:${newBon.type}:${newBon.value}:${newBon.name || ''}`;
            if (!existingKeys.has(key)) {
                state.exportConfig.bonuses.push(newBon);
                existingKeys.add(key);
            }
        });
    });

    state.exportConfig.employeeBonusesAdded = true;
    if (window.showNotification) window.showNotification('✅ Bonos individuales agregados', 'success');
    context.render();
}

export function addEmployeeBonusFromForm() {
    const state = getState();
    const employeeId = document.getElementById('payroll-emp-bonus-employee')?.value;
    const type = document.getElementById('payroll-emp-bonus-type')?.value || 'fixed';
    const value = parseFloat(document.getElementById('payroll-emp-bonus-value')?.value) || 0;
    const name = document.getElementById('payroll-emp-bonus-name')?.value?.trim() || 'Abono individual';

    if (!employeeId) {
        if (window.showNotification) window.showNotification('❌ Selecciona un empleado', 'error');
        return;
    }
    if (value <= 0) {
        if (window.showNotification) window.showNotification('❌ El valor debe ser mayor a 0', 'error');
        return;
    }

    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return;

    if (!state.exportConfig.bonuses) state.exportConfig.bonuses = [];
    state.exportConfig.bonuses.push({
        id: `BON-${Date.now()}`,
        type,
        value,
        name,
        employeeId: emp.id,
        employeeName: emp.name,
        source: 'manual'
    });

    if (window.showNotification) window.showNotification('✅ Bono individual agregado', 'success');
    context.render();
}

// ---------------------- PRÉSTAMOS TEMPORALES DE NÓMINA ----------------------

export function addPayrollLoansToExport() {
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (isProjectsEnabled()) {
        const activePid = (scopedView?.enabled && scopedView.status === 'ready' && scopedView.projectId)
            ? String(scopedView.projectId).trim()
            : null;
        if (!activePid || activePid.startsWith('legacy-unresolved:')) {
            assertTandaBBlockedWhenScoped('PayrollUI.addPayrollLoansToExport');
        }
    }
    const state = getState();
    let eligibleEmployees = getLeaderFilteredEmployees(state);
    if (isProjectsEnabled() && scopedView?.projectId) {
        const activePid = String(scopedView.projectId).trim();
        const opScope = { ...captureEntityProjectScope(), enabled: true, projectId: activePid };
        eligibleEmployees = eligibleEmployees.filter(e => entityInScope(e, opScope));
    }
    const effectivePeriodEnd = (isProjectsEnabled() && scopedView?.period?.periodEnd)
        ? scopedView.period.periodEnd
        : state.exportConfig.periodEnd;
    const selection = buildPayrollLoanSelection(eligibleEmployees, effectivePeriodEnd, getEffectivePayrollPeriodStart(state));
    stateManager.batchSetState(() => {
        state.exportConfig.payrollLoanSelection = selection;
    });

    if (window.showNotification) {
        const previewRows = isProjectsEnabled() ? getScopedEffectivePreviewRows(scopedView, state) : generateExportData();
        const invalidRows = getInvalidPayrollLoanRows(previewRows);
        if (invalidRows.length > 0) {
            window.showNotification(
                `❌ ${invalidRows.length} pago(s) quedan en cero o negativo. Elimina sus préstamos temporales.`,
                'error'
            );
        } else {
            const message = selection.length > 0
                ? `✅ Préstamos activos agregados para ${selection.length} empleado(s)`
                : 'ℹ️ No hay préstamos activos con saldo para agregar';
            window.showNotification(message, selection.length > 0 ? 'success' : 'info');
        }
    }
    context.render();
}

export function removeEmployeePayrollLoans(employeeId) {
    payrollLoanAmountDrafts.delete(String(employeeId));
    payrollLoanPercentageDrafts.delete(String(employeeId));
    const state = getState();
    stateManager.batchSetState(() => {
        state.exportConfig.payrollLoanSelection = removeEmployeePayrollLoansFromSelection(
            state.exportConfig.payrollLoanSelection || [],
            employeeId
        );
    });
    if (window.showNotification) window.showNotification('✅ Préstamos eliminados del listado temporal', 'success');
    context.render();
}

// ---------------------- PERIODOS DE EXPORTACIÓN ----------------------

export function updateExportPeriod(type, value) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (scopedView?.enabled) {
        return updateScopedPeriod(type, value);
    }
    const state = getState();
    clearPayrollAdjustmentPeriodRuntime();
    stateManager.batchSetState(() => {
        if (type === 'start') state.exportConfig.periodStart = value;
        if (type === 'end') state.exportConfig.periodEnd = value;
        state.exportConfig.activePreset = null;
        state.exportConfig.payrollLoanSelection = [];
        state.exportConfig.payrollLoanExpandedEmployees = [];
        state.exportConfig.payrollPreviewInclusion = getPayrollPreviewInclusion();
    });
    context.render();
}

export function setLeaderHoursScope(scope) {
    const state = getState();
    stateManager.batchSetState(() => {
        state.exportConfig.leaderHoursScope = normalizeLeaderHoursScope(scope);
        state.exportConfig.payrollPaidConfirmation = null;
    });
    context.render();
}

export function setLeaderFilter(leaderId) {
    const state = getState();
    stateManager.batchSetState(() => {
        if (String(state.exportConfig.leaderFilter || 'all') !== String(leaderId || 'all')) {
            state.exportConfig.leaderHoursScope = LEADER_HOURS_SCOPES.PAYROLL;
        }
        state.exportConfig.leaderFilter = leaderId || 'all';
        state.exportConfig.payrollPaidConfirmation = null;
    });
    context.render();
}

function reviewExclusionContext(view, state) {
    return { projectId: view?.enabled ? view.projectId : 'legacy',
        period: view?.enabled ? view.period : { periodStart: state.exportConfig.periodStart, periodEnd: state.exportConfig.periodEnd },
        leaderId: view?.enabled ? getScopedLeaderFilter(view, state) : state.exportConfig.leaderFilter };
}

export function togglePayrollReviewEmployee(employeeId, included) {
    const state = getState(), view = getScopedPayrollView();
    if (payrollPreviewBlocker(view)) return false;
    const candidates = view?.enabled ? getScopedReviewRows(view, state, { withEmployeeSelection: false })
        : generateExportData({ withEmployeeSelection: false });
    const id = String(employeeId);
    if (!candidates.some(row => String(row._employeeId) === id)) return false;
    const key = payrollReviewExclusionKey(reviewExclusionContext(view, state));
    const excluded = new Set(payrollReviewEmployeeSelection(view, state).excludedIds);
    if (included) excluded.delete(id); else excluded.add(id);
    stateManager.batchSetState(() => {
        state.exportConfig.payrollReviewEmployeeExclusions = { ...(state.exportConfig.payrollReviewEmployeeExclusions || {}), [key]: [...excluded] };
        state.exportConfig.payrollPaidConfirmation = null;
    });
    context.render();
    [...document.querySelectorAll('[data-payroll-action="toggle-payroll-review-employee"]')]
        .find(input => input.dataset.id === id)?.focus({ preventScroll: true });
    return true;
}

export function resetPayrollReviewExclusions() {
    const state = getState(), view = getScopedPayrollView();
    const key = payrollReviewExclusionKey(reviewExclusionContext(view, state));
    stateManager.batchSetState(() => {
        state.exportConfig.payrollReviewEmployeeExclusions = { ...(state.exportConfig.payrollReviewEmployeeExclusions || {}), [key]: [] };
        state.exportConfig.payrollPaidConfirmation = null;
    });
    context.render();
}

function storePayrollReviewEmployees(view, ids, enabled) {
    stateManager.batchSetState(() => {
        const state = getState();
        state.exportConfig.payrollReviewEmployees = {
            projectId: view.projectId, periodStart: view.period.periodStart, periodEnd: view.period.periodEnd,
            enabled, ids
        };
        state.exportConfig.payrollPaidConfirmation = null;
    });
    context.render();
}

export async function togglePayrollReviewEmployeeFilter(checked) {
    const view = getScopedPayrollView();
    if (!view?.enabled || view.status !== 'ready' || view.previewStale) return false;
    const selection = payrollReviewEmployeeSelection(view);
    if (checked && !selection.ids.length) return openPayrollReviewEmployees();
    storePayrollReviewEmployees(view, selection.ids, Boolean(checked));
    return true;
}

export async function openPayrollReviewEmployees() {
    const view = getScopedPayrollView();
    if (!view?.enabled || view.status !== 'ready' || view.previewStale) return false;
    const state = getState();
    const rows = getScopedReviewRows(view, state, { byLeader: false });
    const byId = new Map(getScopedProjectEmployees(view.projectId, state).map(employee => [String(employee.id), employee]));
    const positionNames = new Map(state.positions.map(position => [String(position.id), position.name]));
    const candidates = rows.map(row => {
        const employee = byId.get(String(row._employeeId));
        return employee ? { id: String(employee.id), number: employee.number, name: employee.name,
            active: employee.active, gross: row._brutoOriginal,
            positions: (row._positionBreakdown || []).map(part => part.positionName || positionNames.get(String(part.positionId))).filter(Boolean) } : null;
    }).filter(Boolean);
    const ids = await openPayrollAdjustmentEmployeePicker({
        employees: candidates, selectedIds: payrollReviewEmployeeSelection(view, state).ids,
        subtitle: 'Elige las personas que quieres incluir en este reporte.'
    });
    const current = getScopedPayrollView();
    if (ids === null || !current?.enabled || current.projectId !== view.projectId
        || current.period?.periodStart !== view.period?.periodStart || current.period?.periodEnd !== view.period?.periodEnd) {
        context.render();
        return false;
    }
    const allowed = new Set(candidates.map(employee => employee.id));
    storePayrollReviewEmployees(current, ids.filter(id => allowed.has(String(id))).map(String), true);
    return true;
}

/** Despliega o pliega el detalle de una categoría de un empleado en la vista previa. */
export function togglePayrollReviewDetail(key) {
    const value = String(key || '');
    if (!/^.+\|(bonuses|deductions|loans|calculation)$/.test(value)) return;
    const findButton = () => [...document.querySelectorAll('[data-payroll-action="toggle-payroll-review-detail"]')].find(button => button.dataset.value === value);
    const previousButton = findButton(), previousWrapper = previousButton?.closest('.responsive-table-wrapper');
    const scrollLeft = previousWrapper?.scrollLeft || 0;
    const atEnd = previousWrapper && Math.abs(scrollLeft - (previousWrapper.scrollWidth - previousWrapper.clientWidth)) < 2;
    const anchor = previousButton && previousWrapper ? previousButton.getBoundingClientRect().left - previousWrapper.getBoundingClientRect().left : null;
    if (payrollReviewExpanded.has(value)) payrollReviewExpanded.delete(value);
    else payrollReviewExpanded.add(value);
    context.render();
    const button = findButton(), wrapper = button?.closest('.responsive-table-wrapper');
    if (wrapper) {
        wrapper.scrollLeft = atEnd ? wrapper.scrollWidth : scrollLeft;
        if (!atEnd && anchor !== null) wrapper.scrollLeft += button.getBoundingClientRect().left - wrapper.getBoundingClientRect().left - anchor;
    }
    button?.focus({ preventScroll: true });
}

export function togglePayrollPreviewCategory(category, checked) {
    if (!['bonuses', 'deductions', 'loans'].includes(category)) return;
    const state = getState();
    const inclusion = getPayrollPreviewInclusion(state.exportConfig.payrollPreviewInclusion);
    stateManager.setState({
        exportConfig: {
            ...state.exportConfig,
            payrollPreviewInclusion: { ...inclusion, [category]: Boolean(checked) },
            payrollPaidConfirmation: null
        }
    });
    context.render();
    queueMicrotask(() => {
        const target = document.querySelector(`[data-payroll-action="toggle-payroll-preview-category"][data-value="${category}"]`);
        if (target) {
            try {
                target.focus({ preventScroll: true });
            } catch {
                target.focus();
            }
        }
        const net = getEffectiveExportRows().reduce((sum, row) => sum + (Number(row.monto) || 0), 0);
        window.showNotification?.(`Vista previa actualizada: neto ${formatCurrency(net)}`, 'info');
    });
}

export function setExportPreset(preset) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (scopedView?.enabled) {
        return setScopedPreset(preset);
    }
    const state = getState();
    clearPayrollAdjustmentPeriodRuntime();
    const today = new Date();
    let start, end = today;

    if (preset === 'thisMonth') {
        start = new Date(today.getFullYear(), today.getMonth(), 1);
    } else if (preset === 'lastMonth') {
        start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        end = new Date(today.getFullYear(), today.getMonth(), 0);
    } else if (preset === 'last15') {
        start = new Date();
        start.setDate(today.getDate() - 15);
    } else if (preset === 'sinceLastPay') {
        const lastPay = state.settings.globalLastPaymentDate ? new Date(state.settings.globalLastPaymentDate) : null;
        if (lastPay) {
            start = new Date(lastPay);
            start.setDate(start.getDate() + 1);
        } else {
            start = new Date(today.getFullYear(), today.getMonth(), 1);
        }
    } else if (preset === 'payPeriod') {
        const period = resolvePayrollPeriod(state.settings.payPeriod, today);
        stateManager.batchSetState(() => {
            state.exportConfig.periodStart = period.periodStart;
            state.exportConfig.periodEnd = period.periodEnd;
            state.exportConfig.activePreset = preset;
            state.exportConfig.periodSource = period.source;
            state.exportConfig.payrollLoanSelection = [];
            state.exportConfig.payrollLoanExpandedEmployees = [];
            state.exportConfig.payrollPreviewInclusion = getPayrollPreviewInclusion();
        });
        if (period.source === 'month-fallback' && window.showNotification) {
            window.showNotification('⚠️ El período configurado no es válido; se usó el mes actual.', 'warning');
        }
        context.render();
        return;
    }

    stateManager.batchSetState(() => {
        state.exportConfig.periodStart = getDateKey(start);
        state.exportConfig.periodEnd = getDateKey(end);
        state.exportConfig.activePreset = preset;
        state.exportConfig.payrollLoanSelection = [];
        state.exportConfig.payrollLoanExpandedEmployees = [];
        state.exportConfig.payrollPreviewInclusion = getPayrollPreviewInclusion();
    });
    context.render();
}

function getEffectiveExportRows() {
    const scopedView = getScopedPayrollView();
    const blocker = payrollPreviewBlocker(scopedView);
    if (blocker) {
        window.showNotification?.(blocker, 'warning');
        return null;
    }
    if (scopedView?.enabled) {
        return getScopedReviewRows(scopedView, getState());
    }
    return generateExportData();
}

function getSplitXExportData() {
    const previewRows = getEffectiveExportRows();
    if (!previewRows) return null;
    const invalidRows = getInvalidPayrollLoanRows(previewRows);
    if (invalidRows.length > 0) {
        if (window.showNotification) {
            window.showNotification(
                `❌ No se puede exportar: ${invalidRows.length} pago(s) quedan en cero o negativo por préstamos`,
                'error'
            );
        }
        return null;
    }
    const state = getState();
    const view = getScopedPayrollView();
    const projectId = view?.enabled ? view.projectId : null;
    const scope = projectId ? { ...captureEntityProjectScope(), enabled: true, projectId } : null;
    const scoped = collection => (collection || []).filter(item => !scope || entityInScope(item, scope));
    try {
        return buildSplitXExport(previewRows, {
            period: {
                start: view?.enabled ? view.period?.periodStart : state.exportConfig?.periodStart,
                end: view?.enabled ? view.period?.periodEnd : state.exportConfig?.periodEnd
            },
            currency: state.settings?.currency || 'DOP',
            payrollFilter: {
                leaderId: view?.enabled ? getScopedLeaderFilter(view, state) : String(state.exportConfig.leaderFilter || 'all'),
                mode: normalizeLeaderHoursScope(state.exportConfig.leaderHoursScope),
                partial: isPayrollReviewPartial(payrollReviewEmployeeSelection(view, state)),
                excludedEmployeeCount: payrollReviewEmployeeSelection(view, state).excludedIds.length
            },
            companyName: state.settings?.companyName,
            regularHoursPerDay: view?.enabled ? view.config?.regularHoursPerDay : state.settings?.regularHoursPerDay,
            projectId, projectName: view?.projectName,
            employees: scoped(state.employees), positions: scoped(state.positions), leaders: scoped(state.leaders)
        }).employees;
    } catch (error) {
        window.showNotification?.(`❌ No se puede exportar: ${error.message}`, 'error');
        return null;
    }
}

export function copyExportJSON() {
    const data = getSplitXExportData();
    if (!data) return;
    const json = JSON.stringify(data, null, 2);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(json).then(() => {
            if (window.showNotification) window.showNotification('✅ Datos para SplitX copiados', 'success');
        }).catch(() => {
            if (window.showNotification) window.showNotification('❌ No se pudo copiar al portapapeles', 'error');
        });
    } else if (window.showNotification) {
        window.showNotification('❌ No se pudo copiar al portapapeles', 'error');
    }
}

export function downloadExportJSON() {
    const data = getSplitXExportData();
    if (!data) return;
    const scopedView = getScopedPayrollView();
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateSuffix = scopedView?.enabled && scopedView?.period?.periodEnd
        ? scopedView.period.periodEnd
        : getDateKey(new Date());
    a.download = `nomina_${dateSuffix}.json`;
    a.click();
    URL.revokeObjectURL(url);
    if (window.showNotification) window.showNotification('✅ Archivo para SplitX descargado', 'success');
}

export async function exportPayrollPDF() {
    const previewRows = getEffectiveExportRows();
    if (!previewRows) return;
    const leaderAdjustments = payrollLeaderAdjustmentView(getScopedPayrollView());
    if (previewRows.length === 0 && leaderAdjustments.length === 0) {
        if (window.showNotification) {
            window.showNotification('❌ No hay datos para exportar', 'error');
        }
        return;
    }

    const invalidRows = getInvalidPayrollLoanRows(previewRows);
    if (invalidRows.length > 0) {
        if (window.showNotification) {
            window.showNotification(
                `❌ No se puede exportar: ${invalidRows.length} pago(s) quedan en cero o negativo por préstamos`,
                'error'
            );
        }
        return;
    }

    const state = getState();
    const scopedView = getScopedPayrollView();
    const companyName = scopedView?.enabled
        ? (scopedView.projectName || state?.settings?.companyName || 'Empresa')
        : (state?.settings?.companyName || 'Empresa');
    const periodStart = scopedView?.enabled
        ? (scopedView.period?.periodStart || state?.exportConfig?.periodStart || '')
        : (state?.exportConfig?.periodStart || '');
    const periodEnd = scopedView?.enabled
        ? (scopedView.period?.periodEnd || state?.exportConfig?.periodEnd || '')
        : (state?.exportConfig?.periodEnd || '');

    const grossAmount = previewRows.reduce((sum, item) => sum + (Number(item._brutoOriginal) || 0), 0);
    const bonusAmount = previewRows.reduce((sum, item) => sum + (Number(item._bonuses) || 0), 0);
    const deductionAmount = previewRows.reduce((sum, item) => sum + (Number(item._deductions) || 0), 0);
    const loanAmount = previewRows.reduce((sum, item) => sum + (Number(item._loans) || 0), 0);
    const totalAmount = previewRows.reduce((sum, item) => sum + (Number(item.monto) || 0), 0);

    const hasBonuses = bonusAmount > 0;
    const hasDeductions = deductionAmount > 0;
    const hasLoans = loanAmount > 0;

    if (window.showNotification) {
        window.showNotification('⏳ Generando PDF de nómina...', 'loading');
    }

    try {
        await ensureJsPDFLoaded();
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({
            orientation: 'portrait',
            unit: 'mm',
            format: 'a4'
        });

        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        let yPosition = 16;

        // ── Cabecera ──────────────────────────────────────
        doc.setFillColor(6, 182, 212); // Cyan #06b6d4
        doc.rect(0, 0, pageWidth, 4, 'F');

        doc.setFontSize(15);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text(companyName.toUpperCase(), 14, yPosition);

        yPosition += 6;
        doc.setFontSize(10.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(6, 182, 212);
        doc.text('REPORTE DE NÓMINA - VISTA PREVIA', 14, yPosition);

        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(100, 116, 139);
        const dateRangeText = `Período: ${formatDateShort(periodStart)} – ${formatDateShort(periodEnd)}`;
        doc.text(dateRangeText, pageWidth - 14, yPosition - 6, { align: 'right' });
        const emissionText = `Emisión: ${new Date().toLocaleDateString('es-DO')} ${new Date().toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' })}`;
        doc.text(emissionText, pageWidth - 14, yPosition, { align: 'right' });
        const pdfLeader = scopedView?.enabled && getScopedLeaderFilter(scopedView, state) !== 'all'
            ? getScopedPayrollLeaders(scopedView, state).find(leader => String(leader.id) === getScopedLeaderFilter(scopedView, state))
            : null;
        if (pdfLeader) {
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(15, 23, 42);
            const pdfHoursScope = normalizeLeaderHoursScope(state?.exportConfig?.leaderHoursScope) === LEADER_HOURS_SCOPES.LEADER
                ? ' · solo horas en sus puestos'
                : normalizeLeaderHoursScope(state?.exportConfig?.leaderHoursScope) === LEADER_HOURS_SCOPES.PAYROLL ? ' · en nómina' : ' · horas de todos los puestos';
            doc.text(`Líder: ${pdfLeader.name || ''}${pdfHoursScope}`, 14, yPosition + 5);
            doc.setFont('helvetica', 'normal');
            yPosition += 5;
        }
        if (isPayrollReviewPartial(payrollReviewEmployeeSelection(scopedView, state))) {
            doc.text(`Empleados seleccionados: ${previewRows.length}`, 14, yPosition + 5);
            yPosition += 5;
        }

        yPosition += 8;

        // ── Resumen de totales (KPI Summary Table) ─────────
        doc.autoTable({
            startY: yPosition,
            head: [['Empleados', 'Salario Bruto', 'Bonificaciones', 'Deducciones', 'Préstamos', 'Total Neto']],
            body: [[
                `${previewRows.length}`,
                formatCurrency(grossAmount),
                bonusAmount > 0 ? `+${formatCurrency(bonusAmount)}` : '$0.00',
                deductionAmount > 0 ? `-${formatCurrency(deductionAmount)}` : '$0.00',
                loanAmount > 0 ? `-${formatCurrency(loanAmount)}` : '$0.00',
                formatCurrency(totalAmount)
            ]],
            theme: 'grid',
            styles: {
                fontSize: 8,
                cellPadding: 3,
                halign: 'center',
                valign: 'middle'
            },
            headStyles: {
                fillColor: [30, 41, 59],
                textColor: 255,
                fontStyle: 'bold',
                fontSize: 8
            },
            columnStyles: {
                0: { fontStyle: 'bold' },
                1: { halign: 'right' },
                2: { halign: 'right', textColor: [16, 185, 129] },
                3: { halign: 'right', textColor: [239, 68, 68] },
                4: { halign: 'right', textColor: [245, 158, 11] },
                5: { halign: 'right', fontStyle: 'bold', textColor: [6, 182, 212] }
            },
            margin: { left: 14, right: 14 }
        });

        yPosition = doc.lastAutoTable.finalY + 7;

        // ── Tabla de Colaboradores ───────────────────────
        const tableHeaders = ['#', 'Colaborador', 'Bruto'];
        if (hasBonuses) tableHeaders.push('Bonif.');
        if (hasDeductions) tableHeaders.push('Deduc.');
        if (hasLoans) tableHeaders.push('Prést.');
        tableHeaders.push('Neto a Pagar');

        const tableBody = previewRows.map((emp) => {
            const row = [
                String(emp._number || emp.id || ''),
                emp._employeeName || 'Empleado',
                formatCurrency(emp._brutoOriginal)
            ];
            if (hasBonuses) row.push(emp._bonuses > 0 ? `+${formatCurrency(emp._bonuses)}` : '—');
            if (hasDeductions) row.push(emp._deductions > 0 ? `-${formatCurrency(emp._deductions)}` : '—');
            if (hasLoans) row.push(emp._loans > 0 ? `-${formatCurrency(emp._loans)}` : '—');
            row.push(formatCurrency(emp.monto));
            return row;
        });

        const totalsFooter = ['Total', `${previewRows.length} colaborador(es)`, formatCurrency(grossAmount)];
        if (hasBonuses) totalsFooter.push(`+${formatCurrency(bonusAmount)}`);
        if (hasDeductions) totalsFooter.push(`-${formatCurrency(deductionAmount)}`);
        if (hasLoans) totalsFooter.push(`-${formatCurrency(loanAmount)}`);
        totalsFooter.push(formatCurrency(totalAmount));

        const columnStyles = {
            0: { halign: 'center', cellWidth: 12 },
            1: { halign: 'left', fontStyle: 'bold' },
            2: { halign: 'right' }
        };
        let colIdx = 3;
        if (hasBonuses) {
            columnStyles[colIdx] = { halign: 'right', textColor: [16, 185, 129] };
            colIdx++;
        }
        if (hasDeductions) {
            columnStyles[colIdx] = { halign: 'right', textColor: [239, 68, 68] };
            colIdx++;
        }
        if (hasLoans) {
            columnStyles[colIdx] = { halign: 'right', textColor: [217, 119, 6] };
            colIdx++;
        }
        columnStyles[colIdx] = { halign: 'right', fontStyle: 'bold', textColor: [15, 23, 42] };

        doc.autoTable({
            startY: yPosition,
            head: [tableHeaders],
            body: tableBody,
            foot: [totalsFooter],
            theme: 'striped',
            styles: {
                fontSize: 8.5,
                cellPadding: 2.5,
                valign: 'middle'
            },
            headStyles: {
                fillColor: [6, 182, 212],
                textColor: 255,
                fontStyle: 'bold',
                fontSize: 8.5
            },
            footStyles: {
                fillColor: [241, 245, 249],
                textColor: [15, 23, 42],
                fontStyle: 'bold',
                fontSize: 8.5
            },
            alternateRowStyles: {
                fillColor: [248, 250, 252]
            },
            margin: { left: 14, right: 14 },
            didDrawPage: () => {
                const pageNumber = doc.internal.getNumberOfPages();
                doc.setFontSize(8);
                doc.setTextColor(148, 163, 184);
                doc.text(`Página ${pageNumber}`, pageWidth / 2, pageHeight - 8, { align: 'center' });
            }
        });

        if (leaderAdjustments.length) {
            doc.autoTable({ startY: (doc.lastAutoTable?.finalY || yPosition) + 8,
                head: (isPayrollReviewPartial(payrollReviewEmployeeSelection(scopedView, state)))
                    || normalizeLeaderHoursScope(state.exportConfig.leaderHoursScope) === LEADER_HOURS_SCOPES.LEADER
                    ? [['Líder (período completo)', 'Subtotal completo', 'Ajuste del período', 'Saldo completo']]
                    : [['Líder', 'Subtotal empleados', 'Ajuste personal', 'Saldo del líder']],
                body: leaderAdjustments.map(group => [group.leaderName, formatCurrency(group.subtotal),
                    `${group.enabled ? '−' : ''}${formatCurrency(group.enabled ? group.amount : 0)}`, formatCurrency(group.balance)]),
                theme: 'grid', styles: { fontSize: 8, cellPadding: 3 }, margin: { left: 14, right: 14 } });
        }
        const filename = `nomina_${getDateKey(periodStart || new Date())}_al_${getDateKey(periodEnd || new Date())}.pdf`;
        doc.save(filename);

        if (window.showNotification) {
            window.showNotification(`✅ Reporte PDF descargado: ${filename}`, 'success');
        }
    } catch (error) {
        console.error('Error generando PDF de nómina:', error);
        if (window.showNotification) {
            window.showNotification('❌ Error al generar archivo PDF', 'error');
        }
    }
}

/** Tiempos del envío a SplitX (exportados para las pruebas). */
export const SPLITX_HANDSHAKE = Object.freeze({
    pingIntervalMs: 800,
    pingWindowMs: 60000,       // cuánto se espera a que SplitX cargue y responda READY
    ackWindowMs: 10 * 60000,   // cuánto se espera la confirmación (el usuario puede tardar en decidir)
    resendMinGapMs: 3000       // un READY posterior a esto, sin confirmación, provoca reenvío
});

export function sendToSplitX(targetUrl) {
    const data = getSplitXExportData();
    if (!data || data.length === 0) return null;

    const state = getState();
    const resolvedTargetUrl = targetUrl || state?.settings?.splitxUrl || 'https://splitx.erlin.do';
    let targetOrigin;
    try {
        targetOrigin = new URL(resolvedTargetUrl).origin;
    } catch {
        targetOrigin = 'https://splitx.erlin.do';
    }

    const transferId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : `tx_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const payload = {
        type: 'SPLITX_IMPORT_PAYROLL',
        transferId,
        source: 'Sistema-de-Asistencia',
        version: '1.0',
        timestamp: new Date().toISOString(),
        ...data[0].exportContext,
        employees: data,
        data: data,
        payroll: data,
        items: data,
        rows: data
    };

    if (window.showNotification) {
        window.showNotification(`🚀 Abriendo SplitX (${resolvedTargetUrl})...`, 'info');
    }

    const targetWindow = window.open(resolvedTargetUrl, '_blank');
    if (!targetWindow) {
        if (window.showNotification) {
            window.showNotification('❌ El navegador bloqueó la ventana emergente de SplitX. Por favor permite ventanas emergentes.', 'error');
        }
        return null;
    }

    // Fase 1: PING cada 800 ms hasta READY (SplitX puede tardar en cargar con conexión lenta).
    // Fase 2: tras enviar, se espera la confirmación mientras el usuario decide en SplitX
    // (reemplazar / agregar). Si SplitX vuelve a pedir (recarga o "Pedir de nuevo") sin
    // haber confirmado, se reenvía la misma nómina con el mismo transferId (SplitX deduplica).
    const { pingIntervalMs, pingWindowMs, ackWindowMs, resendMinGapMs } = SPLITX_HANDSHAKE;
    let payloadSent = false;
    let lastSentAt = 0;
    let handshakeCompleted = false;
    let pingTimeoutId = null;
    let ackTimeoutId = null;
    let retryInterval = null;

    const stopPinging = () => {
        if (retryInterval) clearInterval(retryInterval);
        if (pingTimeoutId) clearTimeout(pingTimeoutId);
        retryInterval = null;
        pingTimeoutId = null;
    };

    const sendPayload = () => {
        if (handshakeCompleted) return false;
        const now = Date.now();
        // READY repetidos seguidos (respuesta al PING + aviso al cargar) no duplican el envío.
        if (payloadSent && now - lastSentAt < resendMinGapMs) return false;
        const isResend = payloadSent;
        payloadSent = true;
        lastSentAt = now;
        stopPinging();
        try {
            targetWindow.postMessage(payload, targetOrigin);
        } catch (err) {
            console.error('Error enviando payload a SplitX:', err);
        }
        if (!ackTimeoutId) ackTimeoutId = setTimeout(cleanup, ackWindowMs);
        if (window.showNotification) {
            window.showNotification(isResend ? '🔁 SplitX pidió la nómina de nuevo; reenviando...' : '🔄 Transfiriendo datos a SplitX...', 'info');
        }
        return true;
    };

    const sendPing = () => {
        if (payloadSent || handshakeCompleted) return;
        if (targetWindow.closed) {
            // El usuario cerró SplitX: no tiene sentido seguir ni avisar que "no cargó".
            cleanup();
            return;
        }
        try {
            targetWindow.postMessage({
                type: 'SPLITX_PING',
                transferId,
                source: 'Sistema-de-Asistencia',
                version: '1.0'
            }, targetOrigin);
        } catch (err) {
            console.error('Error enviando PING a SplitX:', err);
        }
    };

    const finish = (message, type) => {
        handshakeCompleted = true;
        cleanup();
        if (window.showNotification) window.showNotification(message, type);
    };

    const messageHandler = (event) => {
        // Validación estricta de origen y ventana de origen
        if (event.origin !== targetOrigin) return;
        if (event.source !== targetWindow) return;
        if (!event.data || typeof event.data !== 'object') return;

        if (event.data.type === 'SPLITX_READY') {
            sendPayload();
        } else if (event.data.type === 'SPLITX_IMPORT_SUCCESS') {
            if (event.data.transferId !== transferId) return;
            finish(`✅ ${event.data.count || data.length} colaboradores cargados en SplitX`, 'success');
        } else if (event.data.type === 'SPLITX_IMPORT_ERROR') {
            if (event.data.transferId !== transferId) return;
            finish(`❌ Error en SplitX: ${event.data.error || 'Desconocido'}`, 'error');
        } else if (event.data.type === 'SPLITX_IMPORT_CANCELLED') {
            if (event.data.transferId !== transferId) return;
            finish('ℹ️ Importación cancelada en SplitX', 'info');
        }
    };

    const cleanup = () => {
        stopPinging();
        if (ackTimeoutId) clearTimeout(ackTimeoutId);
        ackTimeoutId = null;
        window.removeEventListener('message', messageHandler);
    };

    window.addEventListener('message', messageHandler);

    // Enviar PING inicial y reintentar hasta recibir READY (sin enviar nómina a ciegas)
    sendPing();
    retryInterval = setInterval(sendPing, pingIntervalMs);

    pingTimeoutId = setTimeout(() => {
        if (!payloadSent && !handshakeCompleted) {
            cleanup();
            if (window.showNotification) {
                window.showNotification('⚠️ Si SplitX no cargó automáticamente, puedes usar el botón "Copiar JSON".', 'warning');
            }
        }
    }, pingWindowMs);

    return targetWindow;
}

export function toggleStep(stepId) {
    const state = getState();
    if (!state.exportConfig.collapsedSteps) state.exportConfig.collapsedSteps = [];
    
    if (state.exportConfig.collapsedSteps.includes(stepId)) {
        state.exportConfig.collapsedSteps = state.exportConfig.collapsedSteps.filter(id => id !== stepId);
    } else {
        state.exportConfig.collapsedSteps.push(stepId);
    }
    context.render();
}

function expandedPayrollLoanEmployeeIds() {
    if (typeof document === 'undefined') return [];
    return [...document.querySelectorAll('.payroll-loan-group[open]')]
        .map(group => group.dataset.employeeId)
        .filter(Boolean);
}

function updatePayrollLoanSelection(nextSelection) {
    stateManager.batchSetState(() => {
        const state = getState();
        state.exportConfig.payrollLoanSelection = nextSelection;
        state.exportConfig.payrollLoanExpandedEmployees = expandedPayrollLoanEmployeeIds();
    });
    context.render();
}

export function clearPayrollLoans() {
    payrollLoanAmountDrafts.clear();
    payrollLoanPercentageDrafts.clear();
    updatePayrollLoanSelection([]);
}

/** Apply one salary-limited selection to the current project/leader, with one render. */
export function setPayrollLoansSalaryBulk(kind) {
    if (!['available', 'recommended'].includes(kind)) return false;
    const state = getState();
    const view = getScopedPayrollView();
    if (isProjectsEnabled() && (!view?.enabled || view.status !== 'ready' || view.previewStale || !view.projectId)) {
        window.showNotification?.(STALE_PAYROLL_MESSAGE, 'warning');
        return false;
    }
    const period = view?.enabled ? view.period : state.exportConfig;
    if (!period?.periodStart || !period?.periodEnd || period.periodStart > period.periodEnd) return false;
    if (getActivePayrollRegistration(state.exportConfig.payrollRegistration, period.periodStart, period.periodEnd)) {
        window.showNotification?.('Este período ya está pagado; consulta los abonos registrados.', 'warning');
        return false;
    }
    if (!getPayrollPreviewInclusion(state.exportConfig.payrollPreviewInclusion).loans) {
        window.showNotification?.('Activa Préstamos en la vista previa para aplicar estos cobros.', 'warning');
        return false;
    }
    const rows = view?.enabled ? getScopedReviewRows(view, state, { withEmployeeSelection: false }) : generateExportData();
    let employees = view?.enabled ? getScopedProjectEmployees(view.projectId, state) : getLeaderFilteredEmployees(state);
    const leader = view?.enabled ? getScopedLeaderFilter(view, state) : state.exportConfig.leaderFilter;
    if (view?.enabled && leader && leader !== 'all') {
        employees = getPayrollEmployeesForPeriod({ ...state, employees,
            exportConfig: { ...state.exportConfig, leaderFilter: leader } }, period.periodStart, period.periodEnd);
    }
    const affectedIds = new Set(employees.map(employee => String(employee.id)));
    const selection = buildPayrollLoanSalarySelection(employees, rows, period.periodEnd, kind, period.periodStart);
    const preserved = (state.exportConfig.payrollLoanSelection || []).filter(item => !affectedIds.has(String(item.employeeId)));
    for (const id of affectedIds) {
        payrollLoanAmountDrafts.delete(id);
        payrollLoanPercentageDrafts.delete(id);
    }
    updatePayrollLoanSelection([...preserved, ...selection]);
    return true;
}

function getEffectivePayrollPeriodStart(state) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    return (isProjectsEnabled() && scopedView?.period?.periodStart)
        ? scopedView.period.periodStart
        : state.exportConfig.periodStart;
}

/** Préstamos que se marcan solos: los de esta nómina; si todos están programados para después, todos. */
function autoMarkPayrollLoans(employee, state) {
    const eligible = getEligiblePayrollLoans(employee, getEffectivePayrollPeriodEnd(state), getEffectivePayrollPeriodStart(state));
    const due = eligible.filter(loan => !loan.scheduledLater);
    return due.length > 0 ? due : eligible;
}

function getEffectivePayrollPeriodEnd(state) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    return (isProjectsEnabled() && scopedView?.period?.periodEnd)
        ? scopedView.period.periodEnd
        : state.exportConfig.periodEnd;
}

export function toggleEmployeePayrollLoans(employeeId) {
    const state = getState();
    const employee = state.employees.find(item => String(item.id) === String(employeeId));
    if (!employee) return;
    const eligibleLoans = autoMarkPayrollLoans(employee, state);
    const current = (state.exportConfig.payrollLoanSelection || [])
        .find(item => String(item.employeeId) === String(employee.id));
    const selectedCounts = new Map(
        (current?.loans || (current?.loanIds || []).map(loanId => ({ loanId, chargeCount: 1 })))
            .map(item => [String(item.loanId), Number(item.chargeCount) || 0])
    );
    const allSelected = eligibleLoans.length > 0 &&
        eligibleLoans.every(loan => (selectedCounts.get(String(loan.loanId)) || 0) > 0);
    // Casilla de 3 estados: completo (todo marcado y «Todo») → ninguno; parcial o ninguno → completo.
    const complete = allSelected &&
        getPayrollLoanMode(state.exportConfig.payrollLoanSelection || [], employee.id).mode === PAYROLL_LOAN_MODE.ALL;
    updatePayrollLoanSelection(setEmployeePayrollLoans(
        state.exportConfig.payrollLoanSelection || [],
        employee.id,
        complete ? [] : eligibleLoans.map(loan => ({
            loanId: loan.loanId,
            chargeCount: Math.max(1, Number(selectedCounts.get(String(loan.loanId))) || loan.defaultChargeCount || 1)
        })),
        { mode: PAYROLL_LOAN_MODE.ALL }
    ));
}

/**
 * «Cuánto descontar» del paso 4: Todo, Solo interés u Otro monto. Si el empleado
 * no tenía préstamos marcados, se marcan los de esta nómina.
 */
export function setPayrollLoanModeFor(employeeId, mode, amount = null) {
    payrollLoanAmountDrafts.delete(String(employeeId));
    payrollLoanPercentageDrafts.delete(String(employeeId));
    const state = getState();
    const employee = state.employees.find(item => String(item.id) === String(employeeId));
    if (!employee) return;
    let selection = state.exportConfig.payrollLoanSelection || [];
    const current = selection.find(item => String(item.employeeId) === String(employee.id));
    if (!current || !(current.loans || current.loanIds || []).length) {
        selection = setEmployeePayrollLoans(selection, employee.id, autoMarkPayrollLoans(employee, state)
            .map(loan => ({ loanId: loan.loanId, chargeCount: Math.max(1, loan.defaultChargeCount) })));
    }
    let next = setPayrollLoanMode(selection, employee.id, mode, amount);
    if (mode === PAYROLL_LOAN_MODE.CUSTOM) {
        const actual = resolvePayrollLoanSelection([employee], next, getEffectivePayrollPeriodEnd(state))[0]?.total || 0;
        next = setPayrollLoanMode(next, employee.id, mode, actual);
    }
    updatePayrollLoanSelection(next);
}

export function setPayrollLoanCustomAmount(employeeId, value) {
    const amount = parsePayrollLoanAmount(value);
    if (amount === null) {
        payrollLoanAmountDrafts.set(String(employeeId), {
            value: String(value ?? ''),
            error: 'Ingresa un monto mayor que cero, por ejemplo 900,50. Se conserva el descuento anterior.'
        });
        context?.render?.();
        return false;
    }
    setPayrollLoanModeFor(employeeId, PAYROLL_LOAN_MODE.CUSTOM, amount);
    return true;
}

/** Quick amounts are explicit choices, saved as a custom amount until the user chooses again. */
export function setPayrollLoanSalaryAmount(employeeId, kind, percentage = DEFAULT_PAYROLL_LOAN_PERCENTAGE) {
    if (!['available', 'percentage'].includes(kind)) return false;
    const state = getState();
    const view = getScopedPayrollView();
    if (view?.enabled && (view.status !== 'ready' || view.previewStale)) {
        window.showNotification?.(STALE_PAYROLL_MESSAGE, 'warning');
        return false;
    }
    const rows = view?.enabled ? getScopedReviewRows(view, state, { withEmployeeSelection: false }) : generateExportData();
    const row = rows.find(item => String(item._employeeId) === String(employeeId));
    const employee = state.employees.find(item => String(item.id) === String(employeeId));
    if (!employee) return false;
    const periodEnd = view?.enabled ? view.period?.periodEnd : state.exportConfig.periodEnd;
    let selection = state.exportConfig.payrollLoanSelection || [];
    const selected = selection.find(item => String(item.employeeId) === String(employeeId));
    if (!(selected?.loans || selected?.loanIds || []).length) {
        selection = setEmployeePayrollLoans(selection, employeeId, autoMarkPayrollLoans(employee, state)
            .map(loan => ({ loanId: loan.loanId, chargeCount: Math.max(1, loan.defaultChargeCount) })));
    }
    const debt = resolvePayrollLoanSelection([employee], selection, periodEnd)[0]?.fullTotal || 0;
    const amounts = getPayrollLoanSalaryAmounts(row, debt, kind === 'available' ? 100 : percentage);
    const amount = kind === 'available' ? amounts.available : amounts.suggested;
    if (kind === 'percentage' && amounts.validPercentage && (amounts.percentage === 0 || amount === 0 && amounts.salaryAvailable > 0 && debt > 0)) {
        payrollLoanPercentageDrafts.delete(String(employeeId));
        payrollLoanAmountDrafts.delete(String(employeeId));
        updatePayrollLoanSelection(removeEmployeePayrollLoansFromSelection(selection, employeeId));
        return true;
    }
    if (!amounts.validPercentage || amount <= 0) {
        if (!amounts.validPercentage && kind === 'percentage') {
            payrollLoanPercentageDrafts.set(String(employeeId), { value: String(percentage ?? ''), error: 'Indica un porcentaje entre 0 y 100.' });
        }
        window.showNotification?.(!amounts.validPercentage
            ? 'Indica un porcentaje entre 0 y 100.'
            : 'No hay sueldo disponible o cargos seleccionables en este período.', 'warning');
        return false;
    }

    payrollLoanAmountDrafts.delete(String(employeeId));
    payrollLoanPercentageDrafts.delete(String(employeeId));
    updatePayrollLoanSelection(setPayrollLoanMode(selection, employeeId, PAYROLL_LOAN_MODE.CUSTOM, amount));
    return true;
}

export function togglePayrollLoanSelection(employeeId, loanId) {
    const state = getState();
    const employee = state.employees.find(item => String(item.id) === String(employeeId));
    const periodEnd = getEffectivePayrollPeriodEnd(state);
    const loan = employee
        ? getEligiblePayrollLoans(employee, periodEnd)
            .find(item => String(item.loanId) === String(loanId))
        : null;
    if (!employee || !loan) return;
    const current = (state.exportConfig.payrollLoanSelection || [])
        .find(item => String(item.employeeId) === String(employee.id));
    const selected = (current?.loans || (current?.loanIds || []).map(id => ({ loanId: id, chargeCount: 1 })))
        .some(item => String(item.loanId) === String(loan.loanId) && Number(item.chargeCount) > 0);
    updatePayrollLoanSelection(togglePayrollLoan(
        state.exportConfig.payrollLoanSelection || [],
        employee.id,
        loan.loanId,
        !selected
    ));
}

export function adjustPayrollLoanChargeCount(employeeId, loanId, delta) {
    const state = getState();
    const employee = state.employees.find(item => String(item.id) === String(employeeId));
    const periodEnd = getEffectivePayrollPeriodEnd(state);
    const loan = employee
        ? getEligiblePayrollLoans(employee, periodEnd)
            .find(item => String(item.loanId) === String(loanId))
        : null;
    if (!employee || !loan) return;

    const current = (state.exportConfig.payrollLoanSelection || [])
        .find(item => String(item.employeeId) === String(employee.id));
    const currentLoan = (current?.loans || (current?.loanIds || []).map(id => ({ loanId: id, chargeCount: 1 })))
        .find(item => String(item.loanId) === String(loan.loanId));
    const currentCount = Number(currentLoan?.chargeCount) || 0;
    const nextCount = Math.max(0, Math.min(loan.maxChargeCount, currentCount + Number(delta || 0)));

    updatePayrollLoanSelection(setPayrollLoanChargeCount(
        state.exportConfig.payrollLoanSelection || [],
        employee.id,
        loan.loanId,
        nextCount
    ));
}

export function selectAllPayrollLoanCharges(employeeId, loanId) {
    const state = getState();
    const employee = state.employees.find(item => String(item.id) === String(employeeId));
    const periodEnd = getEffectivePayrollPeriodEnd(state);
    const loan = employee
        ? getEligiblePayrollLoans(employee, periodEnd)
            .find(item => String(item.loanId) === String(loanId))
        : null;
    if (!employee || !loan) return;

    updatePayrollLoanSelection(setPayrollLoanChargeCount(
        state.exportConfig.payrollLoanSelection || [],
        employee.id,
        loan.loanId,
        loan.maxChargeCount
    ));
}

function currentPayrollClosureState({ activeClosures = null, historyReady = null, ignoreInProgress = false } = {}) {
    const state = getState();
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(isProjectsEnabled() && scopedView?.enabled && scopedView.status === 'ready' && scopedView.projectId);
    const rows = isScoped ? getScopedReviewRows(scopedView, state, { byLeader: false }) : generateExportData({ byLeader: false });
    const leaderAdjustments = payrollLeaderAdjustmentView(scopedView, state, { all: true });
    const periodStart = isScoped
        ? (scopedView.period?.periodStart || state.exportConfig.periodStart)
        : state.exportConfig.periodStart;
    const periodEnd = isScoped
        ? (scopedView.period?.periodEnd || state.exportConfig.periodEnd)
        : state.exportConfig.periodEnd;
    const projectId = isScoped ? scopedView.projectId : null;

    const fingerprint = isScoped
        ? buildPayrollPreviewFingerprint({ projectId, periodStart, periodEnd, rows, leaderAdjustments })
        : buildPayrollPreviewFingerprint({ periodStart, periodEnd, rows, leaderAdjustments });
    const cache = activeClosures === null
        ? requestPayrollPeriodClosures(
            periodStart,
            periodEnd,
            { projectId }
        )
        : { items: activeClosures, ready: historyReady !== false, error: null };
    let gate = getPayrollClosureGate({
        rows,
        fingerprint,
        paidConfirmation: state.exportConfig.payrollPaidConfirmation,
        activeClosures: cache.items,
        correctionSupersedesId: state.exportConfig.payrollCorrectionSupersedesId,
        historyReady: historyReady ?? cache.ready,
        inProgress: ignoreInProgress ? false : payrollClosureInProgress
    });
    if (cache.error) gate = { ...gate, enabled: false, reason: 'history-error' };
    const blocker = payrollPreviewBlocker(scopedView);
    if (blocker) gate = { ...gate, enabled: false, reason: scopedView?.previewStale ? 'preview-stale' : 'invalid-loan-amount' };
    // La tabla muestra solo un líder, pero el cierre guarda la obra completa.
    if (isScoped && getScopedLeaderFilter(scopedView, state) !== 'all' || !isScoped && leaderAdjustments.length && state.exportConfig.leaderFilter && state.exportConfig.leaderFilter !== 'all') {
        gate = { ...gate, enabled: false, reason: 'leader-filtered' };
    }
    if (isPayrollReviewPartial(payrollReviewEmployeeSelection(scopedView, state))) {
        gate = { ...gate, enabled: false, reason: 'employee-filtered' };
    }
    if (scopedHistoricalPositionProblems(scopedView).length) gate = { ...gate, enabled: false, reason: 'unresolved-historical-position' };
    return { state, rows, leaderAdjustments, fingerprint, activeClosures: cache.items, gate, isScoped, projectId, periodStart, periodEnd };
}

async function loadCurrentPayrollClosureState({ ignoreInProgress = false, startingProjectId = null } = {}) {
    const state = getState();
    const scopedView = payrollRuntime?.getCurrentView?.();
    const isScoped = Boolean(isProjectsEnabled() && scopedView?.enabled && scopedView.status === 'ready' && scopedView.projectId);
    const periodStart = isScoped
        ? (scopedView.period?.periodStart || state.exportConfig.periodStart)
        : state.exportConfig.periodStart;
    const periodEnd = isScoped
        ? (scopedView.period?.periodEnd || state.exportConfig.periodEnd)
        : state.exportConfig.periodEnd;
    const projectId = isScoped ? scopedView.projectId : null;

    if (!canUsePayrollRemote()) {
        throw new Error('Conectate para verificar que este período no tenga un cierre remoto.');
    }
    await payrollClosureSync.pullPeriod(periodStart, periodEnd);
    if (isProjectsEnabled() && startingProjectId) {
        ensurePayrollScopeNotStale(startingProjectId);
    }
    const activeClosures = await payrollClosureStore.getByPeriod(
        periodStart,
        periodEnd
    );
    if (isProjectsEnabled() && startingProjectId) {
        ensurePayrollScopeNotStale(startingProjectId);
    }
    payrollPeriodClosureCache = {
        key: payrollPeriodKey(periodStart, periodEnd, projectId),
        items: activeClosures,
        ready: true,
        loading: false,
        error: null,
        availabilityKey: getPayrollRemoteAvailability().key
    };
    return currentPayrollClosureState({
        activeClosures,
        historyReady: true,
        ignoreInProgress
    });
}

export function togglePayrollPaidConfirmation(checked) {
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (isProjectsEnabled()) {
        if (!scopedView?.enabled || scopedView.status !== 'ready' || !scopedView.projectId) {
            assertTandaBBlockedWhenScoped('PayrollUI.togglePayrollPaidConfirmation');
        }
    }
    const current = currentPayrollClosureState();
    // En un registro de periodo ya pagado, la casilla «Revisé que coincide…»
    // es esta misma confirmación; se refleja en payrollRegistration.confirmed.
    const registrationConfirmed = value => (current.state.exportConfig?.payrollRegistration
        ? { payrollRegistration: { ...current.state.exportConfig.payrollRegistration, confirmed: value } }
        : {});
    if (!checked) {
        stateManager.setState({
            exportConfig: {
                ...current.state.exportConfig,
                payrollPaidConfirmation: null,
                ...registrationConfirmed(false)
            }
        });
        if (current.state?.exportConfig) {
            current.state.exportConfig.payrollPaidConfirmation = null;
        }
        context.render();
        return;
    }
    const blocker = payrollPreviewBlocker(scopedView);
    if (blocker) {
        window.showNotification?.(blocker, 'warning');
        context?.render?.();
        return;
    }
    if (current.gate.reason === 'employee-filtered') {
        window.showNotification?.(payrollClosureBlockerMessage(current.gate), 'warning');
        context?.render?.();
        return;
    }
    if (!current.gate.hasRows || current.gate.invalidCount > 0 ||
        !current.gate.payrollPaid && ['history-loading', 'history-error', 'in-progress', 'already-closed']
            .includes(current.gate.reason)) {
        if (window.showNotification) {
            window.showNotification('⚠️ Resolvé los saldos y verificá el historial antes de confirmar el pago.', 'warning');
        }
        context.render();
        return;
    }
    const confirmed = confirmPayrollPaid(current.fingerprint);
    stateManager.setState({
        exportConfig: {
            ...current.state.exportConfig,
            payrollPaidConfirmation: confirmed,
            ...registrationConfirmed(true)
        }
    });
    if (current.state?.exportConfig) {
        current.state.exportConfig.payrollPaidConfirmation = confirmed;
    }
    if (window.showNotification) {
        window.showNotification('✅ Nómina marcada como pagada para esta vista previa', 'success');
    }
    context.render();
}

function PayrollHistoryTab() {
    const historyScope = ensurePayrollHistoryContext();
    if (!historyScope.allowed) {
        return renderPayrollHistoryView({ error: localHistoryScopeNotice(), readOnly: true });
    }
    if (!payrollHistoryState.ready && !payrollHistoryState.loading) {
        queueMicrotask(() => loadPayrollHistory());
    }
    return renderPayrollHistoryView({
        ...payrollHistoryState,
        currentEmployees: getState().employees || [],
        readOnly: isTandaBBlocked() || isPayrollHistoryDetailReadOnly(payrollHistoryState.selectedClosure)
    });
}

/** Todos los cierres guardados en este dispositivo (la revisión no depende de la página). */
async function listAllLocalPayrollClosures() {
    return payrollClosureStore.listAll();
}

function payrollReviewContext() {
    const state = getState();
    const view = payrollRuntime?.getCurrentView?.();
    const scoped = Boolean(isProjectsEnabled() && view?.enabled && view.projectId);
    return {
        employees: scoped ? getScopedProjectEmployees(view.projectId, state) : (state.employees || []),
        payPeriod: (scoped ? view.config?.payPeriod : null) || state.settings?.payPeriod || null
    };
}

async function refreshPayrollClosureReview(isCurrent = () => true) {
    try {
        const closures = await listAllLocalPayrollClosures();
        const { employees, payPeriod } = payrollReviewContext();
        const review = buildClosureReview({
            closures,
            employees,
            payPeriod,
            today: getDateKey(new Date())
        });
        if (isCurrent()) payrollHistoryState = { ...payrollHistoryState, review };
    } catch (error) {
        if (isCurrent()) {
            console.warn('No se pudo revisar los cierres de nómina:', error);
            payrollHistoryState = { ...payrollHistoryState, review: null };
        }
    }
    return payrollHistoryState.review;
}

function confirmPayrollAction({ title, message, confirmText }) {
    if (typeof window.showConfirm !== 'function') return Promise.resolve(true);
    return new Promise(resolve => {
        window.showConfirm({
            title,
            message,
            confirmText,
            cancelText: 'Cancelar',
            type: 'warning',
            onConfirm: () => resolve(true),
            onCancel: () => resolve(false)
        });
    });
}

/**
 * Anula solo el registro de una copia repetida. No deshace su lote: los abonos
 * pertenecen a la copia que se conserva y lo que deben los empleados no cambia.
 */
export async function removeDuplicatePayrollClosure(closureId) {
    const id = String(closureId || '');
    if (!id || payrollClosureInProgress) return;
    if (isProjectsEnabled() && isTandaBBlocked()) {
        assertTandaBBlockedWhenScoped('PayrollUI.removeDuplicatePayrollClosure');
    }
    const confirmed = await confirmPayrollAction({
        title: '¿Quitar la copia repetida?',
        message: 'Se anula solo la copia. Los abonos y lo que deben los empleados no cambian.',
        confirmText: 'Quitar copia'
    });
    if (!confirmed || payrollClosureInProgress) return;
    payrollClosureInProgress = true;
    try {
        const state = getState();
        const closures = await listAllLocalPayrollClosures();
        const closure = closures.find(item => String(item.id) === id);
        if (!closure) throw new Error('No se encontró el cierre en el historial local.');
        const voided = voidDuplicatePayrollClosure(closure, {
            closures,
            employees: payrollReviewContext().employees,
            now: Date.now(),
            voidedBy: settlementOperatorId()
        });
        const savedClosure = await payrollClosureStore.saveWithEmployees(voided, [], {
            enqueueCloud: true,
            schemaVersion: state.settings?.schemaVersion
        });
        updatePayrollHistoryState(savedClosure);
        updatePayrollPeriodClosureCache(savedClosure);
        await refreshPayrollClosureReview();
        window.showNotification?.('Copia repetida anulada. Los abonos no cambiaron.', 'success');
    } catch (error) {
        await Modal.alert({
            title: 'No se quitó la copia',
            message: error?.message || 'No se pudo anular la copia repetida.'
        });
    } finally {
        payrollClosureInProgress = false;
        context?.render?.();
    }
}

function payrollHistorySummary(item = {}) {
    const summary = { ...item };
    delete summary.rows;
    delete summary.paymentRefs;
    delete summary.loanSettlementBatchId;
    delete summary.linkedPaymentRefs;
    return summary;
}

async function loadLocalHistoryPage(options, excludeIds, isCurrent) {
    if (!excludeIds.length) return payrollClosureStore.listPage(options);
    const excluded = new Set(excludeIds.map(String));
    const items = [];
    const visited = new Set();
    let cursor = options.cursor;
    let nextCursor = null;
    do {
        if (!isCurrent()) return { items: [], nextCursor: null };
        const token = JSON.stringify(cursor);
        if (visited.has(token)) throw new Error('La paginación local del historial no avanzó.');
        visited.add(token);
        const page = await payrollClosureStore.listPage({ ...options, cursor });
        for (const item of page.items || []) {
            const id = String(item.id);
            if (excluded.has(id)) continue;
            excluded.add(id);
            items.push(item);
        }
        nextCursor = page.nextCursor;
        cursor = nextCursor;
    } while (items.length < options.limit && nextCursor);
    const visible = items.slice(0, options.limit);
    const last = visible.at(-1);
    return { items: visible, nextCursor: last && (items.length > options.limit || nextCursor) ?
        { closedAt: Number(last.closedAt) || 0, id: String(last.id) } : null };
}

export async function loadPayrollHistory({ direction = 'current', force = false } = {}) {
    const historyScope = ensurePayrollHistoryContext();
    if (!historyScope.allowed) return;
    if (payrollHistoryState.loading && !force) return;
    if (direction === 'previous') {
        const previousIndex = payrollHistoryState.pageIndex - 1;
        const previous = payrollHistoryState.pages[previousIndex];
        if (!previous) return;
        payrollHistoryState = {
            ...payrollHistoryState,
            ...previous,
            pageIndex: previousIndex,
            page: previousIndex + 1,
            hasPrevious: previousIndex > 0,
            selectedClosure: null
        };
        context?.render?.();
        return;
    }
    if (direction === 'next') {
        const cachedIndex = payrollHistoryState.pageIndex + 1;
        const cached = payrollHistoryState.pages[cachedIndex];
        if (cached) {
            payrollHistoryState = {
                ...payrollHistoryState,
                ...cached,
                pageIndex: cachedIndex,
                page: cachedIndex + 1,
                hasPrevious: true,
                selectedClosure: null
            };
            context?.render?.();
            return;
        }
        if (!payrollHistoryState.nextCursor) return;
    }
    const token = ++payrollHistoryLoadToken;
    const isCurrent = () => token === payrollHistoryLoadToken && isPayrollHistoryContextCurrent(historyScope);
    const cursor = direction === 'next' ? payrollHistoryState.nextCursor : null;
    const targetIndex = direction === 'next' ? payrollHistoryState.pageIndex + 1 : 0;
    const excludeIds = direction === 'next'
        ? payrollHistoryState.pages.slice(0, targetIndex).flatMap(page => page.items.map(item => item.id))
        : [];
    payrollHistoryState = {
        ...payrollHistoryState,
        items: [],
        pages: force ? [] : payrollHistoryState.pages,
        nextCursor: null,
        selectedClosure: null,
        loading: true,
        error: null
    };
    context?.render?.();
    try {
        const onlyMissing = payrollHistoryState.filters.status === 'missing';
        const pageOptions = {
            limit: 10,
            status: onlyMissing ? null : (payrollHistoryState.filters.status || null),
            periodStart: payrollHistoryState.filters.periodStart || null,
            periodEnd: payrollHistoryState.filters.periodEnd || null,
            cursor
        };
        let remoteNotice = null;
        let page;
        let remoteVerified = false;
        if (direction !== 'next') await refreshPayrollClosureReview(isCurrent);
        if (!isCurrent()) return;
        if (onlyMissing) {
            page = { items: [], nextCursor: null };
        } else if (canUsePayrollRemote()) {
            try {
                page = await payrollClosureSync.pullHistoryPage({ ...pageOptions, excludeIds });
                remoteVerified = true;
            } catch (error) {
                if (!isCurrent()) return;
                if (error?.code === 'PAYROLL_CLOSURE_STALE_READ') throw error;
                // Cualquier fallo remoto (no solo índices/reglas) conserva lo
                // durable local y lo distingue de un cierre remoto confirmado.
                remoteNotice = ['PAYROLL_CLOSURE_INDEX_MISSING', 'PAYROLL_CLOSURE_CLAIM_UNAVAILABLE'].includes(error?.code)
                    ? error.message
                    : 'No se pudo consultar Firebase. Se muestran los cierres guardados en este dispositivo; su sincronización puede estar pendiente.';
                page = await loadLocalHistoryPage(pageOptions, excludeIds, isCurrent);
            }
        } else {
            page = await loadLocalHistoryPage(pageOptions, excludeIds, isCurrent);
        }
        if (!isCurrent()) return;
        const syncStates = remoteVerified || onlyMissing ? {} :
            await payrollClosureStore.getSyncStates(page.items.map(item => item.id));
        if (!isCurrent()) return;
        const alreadyShown = new Set(excludeIds.map(String));
        const items = page.items.filter(item => !alreadyShown.has(String(item.id))).slice(0, 10).map(item => {
            const localStatus = syncStates[item.id];
            return {
                ...payrollHistorySummary(item),
                syncStatus: remoteVerified ? item.syncStatus :
                    ['pending', 'dead'].includes(localStatus) ? localStatus : 'unknown'
            };
        });
        if (direction === 'next' && items.length === 0) {
            const currentIndex = payrollHistoryState.pageIndex;
            const currentPage = payrollHistoryState.pages[currentIndex] || { items: [] };
            const pages = [...payrollHistoryState.pages];
            pages[currentIndex] = { ...currentPage, nextCursor: null };
            payrollHistoryState = {
                ...payrollHistoryState,
                ...pages[currentIndex],
                pages,
                loading: false,
                ready: true,
                error: remoteNotice
            };
            context?.render?.();
            return;
        }
        const pageState = { items, nextCursor: page.nextCursor, error: remoteNotice };
        const pages = payrollHistoryState.pages.slice(0, targetIndex);
        pages[targetIndex] = pageState;
        payrollHistoryState = {
            ...payrollHistoryState,
            ...pageState,
            pages,
            pageIndex: targetIndex,
            page: targetIndex + 1,
            hasPrevious: targetIndex > 0,
            nextCursor: page.nextCursor,
            loading: false,
            ready: true,
            error: remoteNotice
        };
    } catch (error) {
        if (!isCurrent()) return;
        payrollHistoryState = {
            ...payrollHistoryState,
            loading: false,
            ready: true,
            error: error?.message || 'No se pudo cargar el historial local.'
        };
    }
    context?.render?.();
}

export function setPayrollHistoryFilter(name, value) {
    ensurePayrollHistoryContext();
    if (!['status', 'periodStart', 'periodEnd'].includes(name)) return;
    payrollHistoryState = {
        ...payrollHistoryState,
        filters: { ...payrollHistoryState.filters, [name]: String(value || '') },
        selectedClosure: null,
        pages: [],
        pageIndex: 0,
        page: 1,
        hasPrevious: false,
        nextCursor: null,
        ready: false
    };
    loadPayrollHistory({ force: true });
}

export function setPayrollHistoryDetailFilter(name, value) {
    const booleanFilters = ['includeBonuses', 'includeDeductions', 'includeLoans'];
    if (name !== 'leaderId' && !booleanFilters.includes(name)) return;
    payrollHistoryState = {
        ...payrollHistoryState,
        detailFilters: {
            ...payrollHistoryState.detailFilters,
            [name]: booleanFilters.includes(name) ? Boolean(value) : String(value || '')
        }
    };
    context?.render?.();
}

function focusPayrollHistoryControl(action, id = null) {
    queueMicrotask(() => {
        const controls = document.querySelectorAll(`[data-payroll-action="${action}"]`);
        const target = id === null
            ? controls[0]
            : [...controls].find(control => String(control.dataset.id) === String(id));
        if (target) {
            try {
                target.focus({ preventScroll: true });
            } catch {
                target.focus();
            }
        }
    });
}

export async function openPayrollHistoryDetail(closureId) {
    const historyScope = ensurePayrollHistoryContext();
    const id = String(closureId || '');
    if (!id || !historyScope.allowed) return;
    const token = ++payrollHistoryLoadToken;
    const isCurrent = () => token === payrollHistoryLoadToken && isPayrollHistoryContextCurrent(historyScope);
    stateManager.setState({ payrollViewMode: 'history' });
    const loaded = payrollHistoryState.items.find(item => String(item.id) === id);
    payrollHistoryState = {
        ...payrollHistoryState,
        loading: true,
        error: null,
        detailFilters: {
            leaderId: '',
            includeBonuses: true,
            includeDeductions: true,
            includeLoans: true
        }
    };
    context?.render?.();
    try {
        if (isProjectsEnabled() && payrollRuntime?.ensureCurrentConfig) {
            try {
                await payrollRuntime.ensureCurrentConfig();
            } catch (_) {
                // History detail can still be viewed in read-only mode when config is unavailable
            }
        }
        if (!isCurrent()) return;
        let closure;
        let remoteDetailUnavailable = false;
        if (canUsePayrollRemote() && loaded?.syncStatus === 'synced') {
            try {
                closure = await payrollClosureSync.pullDetail(id);
            } catch (error) {
                if (!isCurrent()) return;
                if (error?.code === 'PAYROLL_CLOSURE_STALE_READ') throw error;
                remoteDetailUnavailable = true;
            }
            if (!isCurrent()) return;
            if (!closure) {
                remoteDetailUnavailable = true;
                closure = await payrollClosureStore.getById(id);
            }
        } else {
            closure = await payrollClosureStore.getById(id);
        }
        if (!isCurrent()) return;
        if (!closure) throw new Error('No se encontró el cierre en el historial local.');
        const syncStates = await payrollClosureStore.getSyncStates([id]);
        if (!isCurrent()) return;
        const actualStatus = syncStates[id];
        const syncStatus = ['pending', 'dead'].includes(actualStatus) ? actualStatus :
            remoteDetailUnavailable ? 'unknown' :
            loaded?.syncStatus && loaded.syncStatus !== 'synced' ? loaded.syncStatus : actualStatus || 'synced';
        payrollHistoryState = {
            ...payrollHistoryState,
            selectedClosure: { ...closure, syncStatus },
            loading: false
        };
    } catch (error) {
        if (!isCurrent()) return;
        payrollHistoryState = {
            ...payrollHistoryState,
            loading: false,
            error: error?.message || 'No se pudo abrir el cierre.'
        };
    }
    context?.render?.();
    if (payrollHistoryState.selectedClosure) {
        focusPayrollHistoryControl('close-payroll-history-detail');
    }
}

export function printPayrollHistoryDetail() {
    if (!payrollHistoryState.selectedClosure || payrollHistoryState.loading || payrollHistoryState.error) {
        window.showNotification?.('Abre un cierre completo antes de imprimir.', 'warning');
        return null;
    }
    try {
        return printPayrollHistoryClosure(payrollHistoryState.selectedClosure, {
            leaderId: payrollHistoryState.detailFilters.leaderId
        });
    } catch (error) {
        window.showNotification?.(error.message || 'No se pudo preparar la impresión.', 'error');
        return null;
    }
}

export function closePayrollHistoryDetail() {
    const closedId = payrollHistoryState.selectedClosure?.id || null;
    payrollHistoryState = { ...payrollHistoryState, selectedClosure: null };
    context?.render?.();
    if (closedId) focusPayrollHistoryControl('open-payroll-history-detail', closedId);
}

function updatePayrollHistoryState(closure) {
    payrollHistoryState = {
        ...payrollHistoryState,
        items: payrollHistoryState.items.map(item => item.id === closure.id
            ? { ...closure, syncStatus: 'pending' }
            : item),
        selectedClosure: payrollHistoryState.selectedClosure?.id === closure.id
            ? { ...closure, syncStatus: 'pending' }
            : payrollHistoryState.selectedClosure
    };
}

function settlementOperatorId() {
    return globalThis.currentUser?.uid || globalThis.currentUser?.email || null;
}

export function preparePayrollCorrection(closureId) {
    const current = currentPayrollClosureState();
    const active = current.gate.activeClosure;
    if (!active || String(active.id) !== String(closureId)) return;
    stateManager.setState({
        exportConfig: {
            ...current.state.exportConfig,
            payrollCorrectionSupersedesId: active.id
        }
    });
    window.showNotification?.('Corrección preparada. El cierre anterior conservará su auditoría.', 'info');
    context.render();
}

export async function openPayrollClosure() {
    const scopedView = payrollRuntime?.getCurrentView?.();
    if (isProjectsEnabled()) {
        const activePid = (scopedView?.enabled && scopedView.status === 'ready' && scopedView.projectId)
            ? String(scopedView.projectId).trim()
            : null;
        if (!activePid || activePid.startsWith('legacy-unresolved:')) {
            assertTandaBBlockedWhenScoped('PayrollUI.openPayrollClosure');
        }
    }
    const blocker = payrollPreviewBlocker(scopedView);
    if (blocker) {
        window.showNotification?.(blocker, 'warning');
        context?.render?.();
        return;
    }
    if (isPayrollReviewPartial(payrollReviewEmployeeSelection(scopedView))) {
        window.showNotification?.(payrollClosureBlockerMessage({ reason: 'employee-filtered' }), 'warning');
        return;
    }
    const startingScope = captureEntityProjectScope();
    const startingProjectId = (isProjectsEnabled() && startingScope?.enabled && startingScope?.projectId)
        ? String(startingScope.projectId).trim()
        : null;
    if (payrollClosureInProgress) return;
    payrollClosureInProgress = true;
    try {
        const current = await loadCurrentPayrollClosureState({ ignoreInProgress: true, startingProjectId });
        if (isProjectsEnabled() && startingProjectId) {
            ensurePayrollScopeNotStale(startingProjectId);
        }
        if (!current.gate.enabled) {
            window.showNotification?.('⚠️ El cierre de nómina todavía no está habilitado.', 'warning');
            return;
        }
        const capturedProjectId = current.projectId || null;
        const capturedRequest = scopedView?.request || null;
        // Periodo ya pagado: la casilla «Revisé que coincide…» reemplaza al modal
        // y el cierre enlaza los abonos ya anotados en lugar de cobrarlos.
        const registration = getActivePayrollRegistration(
            current.state.exportConfig.payrollRegistration,
            current.periodStart,
            current.periodEnd
        );
        const draft = buildPayrollClosureDraft({
            employees: current.state.employees,
            rows: current.rows,
            leaderAdjustments: current.leaderAdjustments,
            periodStart: current.periodStart,
            periodEnd: current.periodEnd,
            periodSource: current.state.exportConfig.periodSource,
            closedAt: Date.now(),
            closedBy: settlementOperatorId(),
            bonuses: current.state.exportConfig.bonuses,
            deductions: current.state.exportConfig.deductions,
            supersedesId: current.gate.nextSupersedesId,
            registration: Boolean(registration),
            ...(capturedProjectId ? { projectId: capturedProjectId } : {})
        });
        const verified = registration ? true : await openPayrollClosureModal(draft);
        if (!verified) return;
        if (isProjectsEnabled() && startingProjectId) {
            ensurePayrollScopeNotStale(startingProjectId);
        }

        const latest = await loadCurrentPayrollClosureState({ ignoreInProgress: true, startingProjectId });
        if (isProjectsEnabled() && startingProjectId) {
            ensurePayrollScopeNotStale(startingProjectId);
        }
        if (!latest.gate.enabled || latest.fingerprint !== draft.closure.fingerprint) {
            throw new Error('La vista previa cambió mientras se verificaba el cierre. Revisala y confirmá la Nómina nuevamente.');
        }

        const closedAt = Date.now();
        const employeeCopies = JSON.parse(JSON.stringify(latest.state.employees || []));
        const finalized = buildPayrollClosureDraft({
            employees: employeeCopies,
            rows: latest.rows,
            leaderAdjustments: latest.leaderAdjustments,
            periodStart: latest.periodStart,
            periodEnd: latest.periodEnd,
            periodSource: latest.state.exportConfig.periodSource,
            closedAt,
            closedBy: settlementOperatorId(),
            bonuses: latest.state.exportConfig.bonuses,
            deductions: latest.state.exportConfig.deductions,
            supersedesId: latest.gate.nextSupersedesId,
            registration: Boolean(registration),
            ...(capturedProjectId ? { projectId: capturedProjectId } : {})
        });
        const effects = applyPayrollClosureEffects(employeeCopies, finalized, {
            now: closedAt,
            recordedBy: settlementOperatorId()
        });
        const affectedIds = new Set(effects.affectedEmployeeIds);
        const affectedEmployees = employeeCopies.filter(item => affectedIds.has(String(item.id)));
        const savedClosure = await payrollClosureStore.saveWithEmployees(
            finalized.closure,
            affectedEmployees,
            {
                enqueueCloud: true,
                queuedAt: closedAt,
                schemaVersion: latest.state.settings?.schemaVersion
            }
        );
        if (isProjectsEnabled() && startingProjectId) {
            ensurePayrollScopeNotStale(startingProjectId);
        }

        const isCurrent = !isProjectsEnabled() || (payrollRuntime?.isCurrent?.(capturedRequest) ?? true);
        const nextExportConfig = {
            ...consumePayrollClosureAdjustments(latest.state.exportConfig, savedClosure),
            payrollPaidConfirmation: null,
            payrollCorrectionSupersedesId: null,
            payrollLoanSelection: [],
            payrollPreviewInclusion: getPayrollPreviewInclusion(),
            ...(registration ? { payrollRegistration: null } : {})
        };
        if (isCurrent) {
            stateManager.setState(affectedEmployees.length > 0
                ? { employees: employeeCopies, exportConfig: nextExportConfig }
                : { exportConfig: nextExportConfig });
            if (context?.state) {
                if (affectedEmployees.length > 0) context.state.employees = employeeCopies;
                context.state.exportConfig = nextExportConfig;
            }
            updatePayrollHistoryState(savedClosure);
        } else if (affectedEmployees.length > 0) {
            stateManager.setState({ employees: employeeCopies });
            if (context?.state) context.state.employees = employeeCopies;
        }
        updatePayrollPeriodClosureCache(savedClosure);

        try {
            await Promise.resolve(context.saveToLocalStorage({
                immediate: true,
                announce: `Nómina cerrada: ${savedClosure.totals.net.toFixed(2)}`
            }));
        } catch (error) {
            console.warn('El cierre quedó guardado, pero el guardado general debe reintentarse:', error);
            window.showNotification?.('⚠️ El cierre quedó local; la sincronización general se reintentará.', 'warning');
        }
        if (isCurrent && registration) {
            const linked = effects.linkedPaymentCount || 0;
            window.showNotification?.(
                `Cierre registrado${linked ? ` · ${linked} abono${linked === 1 ? '' : 's'} enlazado${linked === 1 ? '' : 's'}` : ''}`,
                'success'
            );
            changePayrollViewMode('history');
            loadPayrollHistory({ force: true });
        } else if (isCurrent) {
            context.render();
        }
    } catch (error) {
        await Modal.alert({
            title: 'No se cerró la nómina',
            message: error?.message || 'La información cambió. Revisá la Nómina antes de intentarlo nuevamente.'
        });
        if (isProjectsEnabled()) {
            throw error;
        }
    } finally {
        payrollClosureInProgress = false;
        context?.render?.();
    }
}

export async function undoPayrollClosure(closureId) {
    if (isProjectsEnabled()) {
        const initialRequest = payrollRuntime?.beginRequest?.();
        const activePid = (initialRequest?.enabled && initialRequest.projectId)
            ? String(initialRequest.projectId).trim()
            : null;
        if (!activePid || activePid.startsWith('legacy-unresolved:') || isTandaBBlocked()) {
            assertTandaBBlockedWhenScoped('PayrollUI.undoPayrollClosure');
        }
    }
    const startingScope = captureEntityProjectScope();
    const startingPid = (isProjectsEnabled() && startingScope?.enabled && startingScope?.projectId)
        ? String(startingScope.projectId).trim()
        : null;
    const capturedRequest = (isProjectsEnabled() && payrollRuntime?.beginRequest)
        ? payrollRuntime.beginRequest()
        : null;
    if (payrollClosureInProgress) return;
    payrollClosureInProgress = true;
    try {
        if (isProjectsEnabled()) {
            try {
                await payrollRuntime.ensureCurrentConfig(capturedRequest);
            } catch (error) {
                if (error?.code === 'PAYROLL_CONFIG_UNAVAILABLE') {
                    throw error;
                }
                const unavailErr = new Error(error?.message || 'Payroll config unavailable');
                unavailErr.code = 'PAYROLL_CONFIG_UNAVAILABLE';
                unavailErr.cause = error;
                throw unavailErr;
            }
            ensurePayrollScopeNotStale(startingPid, capturedRequest);
            const readyView = payrollRuntime?.getCurrentView?.();
            if (!readyView?.enabled || readyView.status !== 'ready' || String(readyView.projectId || '').trim() !== startingPid) {
                const unavailErr = new Error('Payroll closure requires ready scoped runtime');
                unavailErr.code = 'PAYROLL_CONFIG_UNAVAILABLE';
                throw unavailErr;
            }
        }
        const state = getState();
        const closure = await payrollClosureStore.getById(closureId);
        if (isProjectsEnabled() && startingPid) {
            ensurePayrollScopeNotStale(startingPid, capturedRequest);
        }
        if (!closure) throw new Error('No se encontró el cierre de Nómina');
        if (isProjectsEnabled() && startingPid && String(closure.projectId || '') !== startingPid) {
            throw new Error('El cierre de Nómina no pertenece a la obra activa');
        }
        if (!canUsePayrollRemote()) {
            throw new Error('Conectate para verificar que este período no tenga una corrección remota.');
        }
        const refresh = await payrollClosureSync.pullPeriod(
            closure.periodStart,
            closure.periodEnd
        );
        if (isProjectsEnabled() && startingPid) {
            ensurePayrollScopeNotStale(startingPid, capturedRequest);
        }
        if (refresh.conflicts?.length) {
            throw new Error('No se pudo verificar el estado remoto de este cierre de Nómina.');
        }
        const activeClosures = await payrollClosureStore.getByPeriod(
            closure.periodStart,
            closure.periodEnd
        );
        if (isProjectsEnabled() && startingPid) {
            ensurePayrollScopeNotStale(startingPid, capturedRequest);
        }
        const restoredExportConfig = restorePayrollClosureAdjustments(state.exportConfig, closure);
        const employeeCopies = JSON.parse(JSON.stringify(state.employees || []));
        const result = undoPayrollClosureEffects(employeeCopies, closure, {
            now: Date.now(),
            voidedBy: settlementOperatorId(),
            activeClosures
        });
        const affectedIds = new Set(result.affectedEmployeeIds || []);
        const affectedEmployees = employeeCopies.filter(item => affectedIds.has(String(item.id)));
        const savedClosure = await payrollClosureStore.saveWithEmployees(
            result.closure,
            affectedEmployees,
            { enqueueCloud: true, schemaVersion: state.settings?.schemaVersion }
        );
        if (isProjectsEnabled() && startingPid) {
            ensurePayrollScopeNotStale(startingPid, capturedRequest);
        }

        const isCurrent = !isProjectsEnabled() || (payrollRuntime?.isCurrent?.(capturedRequest) ?? true);
        if (isCurrent) {
            stateManager.setState({
                employees: employeeCopies,
                exportConfig: {
                    ...restoredExportConfig,
                    payrollPaidConfirmation: null,
                    payrollCorrectionSupersedesId: null,
                    payrollLoanSelection: [],
                    payrollPreviewInclusion: getPayrollPreviewInclusion()
                }
            });
            if (context?.state) {
                context.state.employees = employeeCopies;
                context.state.exportConfig = {
                    ...restoredExportConfig,
                    payrollPaidConfirmation: null,
                    payrollCorrectionSupersedesId: null,
                    payrollLoanSelection: [],
                    payrollPreviewInclusion: getPayrollPreviewInclusion()
                };
            }
            updatePayrollHistoryState(savedClosure);
        } else if (!isProjectsEnabled() && affectedEmployees.length > 0) {
            stateManager.setState({ employees: employeeCopies });
            if (context?.state) {
                context.state.employees = employeeCopies;
            }
        }
        updatePayrollPeriodClosureCache(savedClosure);
        await Promise.resolve(context.saveToLocalStorage({
            immediate: true,
            announce: 'Cierre de nómina deshecho'
        }));
        if (isProjectsEnabled() && startingPid) {
            ensurePayrollScopeNotStale(startingPid, capturedRequest);
        }
        if (isCurrent) {
            window.showNotification?.(
                `↩️ Cierre anulado${result.voidedPaymentCount ? ` · ${result.voidedPaymentCount} pago(s) restaurado(s)` : ''}${result.unlinkedPaymentCount ? ` · ${result.unlinkedPaymentCount} abono(s) desenlazado(s)` : ''}${result.voidedBonusCount || result.voidedDeductionCount ? ' · ajustes restaurados' : ''}`,
                'info'
            );
            context.render();
        }
    } catch (error) {
        await Modal.alert({
            title: 'No se puede deshacer',
            message: error?.message || 'El cierre no se puede deshacer de forma segura.'
        });
        if (isProjectsEnabled()) {
            throw error;
        }
    } finally {
        payrollClosureInProgress = false;
        context?.render?.();
    }
}

// Compatibility aliases for extensions that still call the previous loan-only API.
export const openPayrollLoanSettlement = openPayrollClosure;
export const undoPayrollLoanSettlement = undoPayrollClosure;

/**
 * «Registrar cierre» desde el Historial: abre el generador con el periodo ya
 * pagado. Si el periodo tiene un cierre para revisar, el registro lo reemplaza
 * (corrección con supersedesId).
 */
export function startPayrollRegistration(periodValue, supersedesId = null) {
    const [periodStart, periodEnd] = String(periodValue || '').split('|');
    const known = (payrollHistoryState.review?.periodsWithoutClosure || [])
        .find(item => item.periodStart === periodStart && item.periodEnd === periodEnd) || null;
    const registration = normalizePayrollRegistration({
        periodStart,
        periodEnd,
        payDate: known?.payDate || null,
        supersedesId: supersedesId || known?.replaceableClosure?.id || null,
        loanMode: REGISTRATION_LOAN_MODE.LINK
    });
    if (!registration) return null;
    stateManager.batchSetState(() => {
        const state = getState();
        state.payrollViewMode = 'generator';
        state.exportConfig.periodStart = registration.periodStart;
        state.exportConfig.periodEnd = registration.periodEnd;
        state.exportConfig.periodSource = 'configured';
        state.exportConfig.activePreset = null;
        state.exportConfig.payrollRegistration = { ...registration, confirmed: false };
        state.exportConfig.payrollLoanSelection = [];
        state.exportConfig.payrollPaidConfirmation = null;
        state.exportConfig.payrollCorrectionSupersedesId = registration.supersedesId;
        state.exportConfig.payrollPreviewInclusion = getPayrollPreviewInclusion();
        state.exportConfig.payrollGuideStep = 'period';
        state.exportConfig.collapsedSteps = ['step2', 'step2b', 'step2c', 'step3'];
    });
    payrollHistoryState = { ...payrollHistoryState, selectedClosure: null };
    const view = payrollRuntime?.getCurrentView?.();
    if (isProjectsEnabled() && view?.enabled && view.status === 'ready') {
        refreshScopedPayrollPreview({ periodStart, periodEnd, preset: null }).catch(() => {});
    }
    context?.render?.();
    return registration;
}

export function cancelPayrollRegistration() {
    stateManager.batchSetState(() => {
        const state = getState();
        state.exportConfig.payrollRegistration = null;
        state.exportConfig.payrollPaidConfirmation = null;
        state.exportConfig.payrollCorrectionSupersedesId = null;
    });
    changePayrollViewMode('history');
}

export function setPayrollRegistrationLoanMode(mode) {
    if (!Object.values(REGISTRATION_LOAN_MODE).includes(mode)) return;
    stateManager.batchSetState(() => {
        const state = getState();
        const current = normalizePayrollRegistration(state.exportConfig.payrollRegistration);
        if (!current) return;
        // Cambiar los préstamos cambia la nómina: hay que volver a confirmarla.
        state.exportConfig.payrollRegistration = { ...current, loanMode: mode, confirmed: false };
        state.exportConfig.payrollPaidConfirmation = null;
    });
    context?.render?.();
}

export function setPayrollGuideStep(stepId) {
    const stepMap = {
        period: ['step2', 'step2b', 'step2c', 'step3'],
        deductions: ['step1', 'step2b', 'step2c', 'step3'],
        bonuses: ['step1', 'step2', 'step2c', 'step3'],
        loans: ['step1', 'step2', 'step2b', 'step3'],
        review: ['step1', 'step2', 'step2b', 'step2c']
    };
    if (!Object.hasOwn(stepMap, stepId)) return;

    stateManager.batchSetState(() => {
        const state = getState();
        state.exportConfig.payrollGuideStep = stepId;
        state.exportConfig.collapsedSteps = [...stepMap[stepId]];
    });
}

export function togglePayrollSummaryDetail(kind) {
    if (!['bonuses', 'deductions'].includes(kind)) return;
    stateManager.batchSetState(() => {
        const state = getState();
        const expanded = state.exportConfig.payrollSummaryExpanded || {};
        state.exportConfig.payrollSummaryExpanded = {
            ...expanded,
            [kind]: !expanded[kind]
        };
    });
}

export function togglePayrollMobileSummary() {
    stateManager.batchSetState(() => {
        const state = getState();
        state.exportConfig.payrollMobileSummaryExpanded =
            !state.exportConfig.payrollMobileSummaryExpanded;
    });
}
