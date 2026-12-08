// REQ-R4C-01 / REQ-R4C-02: the app shell keeps synchronous tab entry points.
import { createLazyModule, createLazyView, openLazyModule } from '../utils/LazyModule.js';
import { ensureCss } from '../utils/LazyCss.js';

function deferredTab({ load, namespace, tab, title, retry, methods, css }) {
    let context;
    const lazy = createLazyModule(async () => {
        const ui = await load();
        ui.init(context);
        window[namespace] = ui;
        return ui;
    });
    const view = createLazyView({
        lazy, view: ui => ui[tab](), rerender: () => context?.render(), title, retry
    });
    const actions = Object.fromEntries(methods.map(method => [method, (...args) => {
        const ui = lazy.peek();
        return ui ? ui[method](...args) : openLazyModule(lazy, loaded => loaded[method](...args), title);
    }]));
    return {
        init(ctx) { context = ctx; },
        [tab]() {
            if (css) ensureCss(css);
            return view();
        },
        ...actions
    };
}

export const AnalyticsUI = deferredTab({
    load: () => import('./analytics/AnalyticsUI.js'),
    namespace: 'AnalyticsUI', tab: 'ReportsTab', title: 'Reportes', retry: 'retryReportsTab',
    methods: [
        'setDashboardChart', 'toggleStartDatePicker', 'toggleEndDatePicker', 'changeStartDatePickerMonth',
        'changeEndDatePickerMonth', 'selectStartDate', 'selectEndDate', 'setDashboardThisWeek',
        'setDashboardThisMonth', 'setDashboardLast30Days', 'setDashboardPayPeriod', 'changeReportViewMode',
        'toggleEmployeeReportStartPicker', 'toggleEmployeeReportEndPicker', 'changeEmployeeReportStartPickerMonth', 'changeEmployeeReportEndPickerMonth',
        'selectEmployeeReportStartDate', 'selectEmployeeReportEndDate', 'setEmployeeReportThisWeek', 'setEmployeeReportThisMonth',
        'setEmployeeReportLast30Days', 'setEmployeeReportPayPeriod', 'togglePositionCollapse', 'exportEmployeeReportExcel',
        'openExportExcelModal', 'closeExportExcelModal', 'setLoanPositionLayout', 'toggleExportOption',
        'confirmExportExcel', 'openPastPeriodsModal', 'closePastPeriodsModal', 'selectPastPeriodRange'
    ]
});

export const PayrollUI = deferredTab({
    load: () => import('./payroll/PayrollUI.js'),
    namespace: 'PayrollUI', tab: 'PayrollTab', title: 'Nómina', retry: 'retryPayrollTab', css: 'payroll',
    methods: [
        'addDesktopAdjustment', 'addEmployeeBonusFromForm', 'addEmployeeBonusesToExport', 'addEmployeeDeductionFromForm',
        'addEmployeeDeductionsToExport', 'addExportBonus', 'addExportDeduction', 'addPayrollLoansToExport',
        'adjustPayrollLoanChargeCount', 'archiveScheduledAdjustment', 'cancelPayrollRegistration', 'changePayrollViewMode',
        'clearPayrollLoans', 'closePayrollHistoryDetail', 'copyExportJSON', 'downloadExportJSON',
        'exportPayrollPDF', 'loadPayrollHistory', 'openAdjustmentEmployeePicker', 'openPayrollClosure',
        'openPayrollHistoryDetail', 'openPayrollLoanSettlement', 'openPayrollReviewEmployees', 'openPayrollShare',
        'preparePayrollCorrection', 'printPayrollHistoryDetail', 'refreshScopedPayrollPreview', 'removeAdjustmentEmployee',
        'removeDesktopAdjustment', 'removeDuplicatePayrollClosure', 'removeEmployeePayrollLoans', 'removeExportBonus',
        'removeExportDeduction', 'removeScheduledAdjustment', 'resetPayrollReviewExclusions', 'saveScheduledAdjustmentEdit',
        'selectAllPayrollLoanCharges', 'sendToSplitX', 'setExportPreset', 'setLeaderFilter',
        'setLeaderHoursScope', 'setPayrollGuideStep', 'setPayrollHistoryDetailFilter', 'setPayrollHistoryFilter',
        'setPayrollLoanCustomAmount', 'setPayrollLoanModeFor', 'setPayrollLoanSalaryAmount', 'setPayrollLoansSalaryBulk',
        'setPayrollRegistrationLoanMode', 'setScheduledAdjustmentGroupPeriodSelection', 'setScheduledAdjustmentPaused', 'setScheduledAdjustmentPeriodSelection',
        'setScopedPreset', 'startPayrollRegistration', 'toggleEmployeePayrollLoans', 'togglePayrollLeaderAdjustment',
        'togglePayrollLoanSelection', 'togglePayrollMobileSummary', 'togglePayrollPaidConfirmation', 'togglePayrollPreviewCategory',
        'togglePayrollReviewDetail', 'togglePayrollReviewEmployee', 'togglePayrollReviewEmployeeFilter', 'togglePayrollReviewFilters',
        'togglePayrollSummaryDetail', 'toggleRememberGlobalAdjustment', 'toggleStep', 'undoPayrollClosure',
        'undoPayrollLoanSettlement', 'updateDesktopAdjustment', 'updateExportBonusName', 'updateExportBonusType',
        'updateExportBonusValue', 'updateExportDeductionName', 'updateExportDeductionType', 'updateExportDeductionValue',
        'updateExportPeriod', 'updateScopedPeriod'
    ]
});
