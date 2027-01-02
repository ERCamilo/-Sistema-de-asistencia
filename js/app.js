import {readCloudOperationRecovery,isCloudOperationEpochStale,isPrimaryEraseHeld} from './modules/services/CloudOperationRecovery.js';
import { APP_VERSION } from './modules/config/AppVersion.js';
import { openFirebaseDiagnostics } from './modules/features/diagnostics/FirebaseDiagnosticsPanel.js';
import { downloadFirestoreTracking, firestoreTracker } from './modules/services/diagnostics/FirestoreTracking.js';
import { startAppUpdates } from './modules/ui/AppUpdates.js';
import { readPayrollClosuresForBackup, payrollClosureRestoreOptions } from './modules/features/payroll/PayrollClosureBackup.js';
import { captureBackupDatasetRead, beginFullImportIsolation, endFullImportIsolation, resumeSuspendedSaveOptions, beginLocalDataWipe, isLocalDataWipeInProgress, stampDatasetEpochOptions } from './modules/services/PersistenceService.js';
import { installCrossTabDatasetGuard, readDatasetReplacement, isFencedReplacement, isFencedLocalWipe, isLocalWipeGenerationStale, isCloudDownloadFenced, isCloudDownloadStale, cloudDownloadFenceOwner, getPrimaryCommitStartupHold } from './modules/services/CrossTabDatasetGuard.js';
import FirebaseService from './modules/services/FirebaseService.js';
import { saveApplicationData, saveToIndexedDB, loadApplicationData, validateDataIntegrity, prepareDataForNewAccount, createAutoBackup, restoreAutoBackup, sanitizePositions, purgeMergedPositionsFromLocalStore, loadDemoDataIntoDB, drainMainSyncOutboxUntilEmpty, retryFailedCloudSync, ensureAttendanceRange } from './modules/services/PersistenceService.js';
import { hydrateApplicationAndInitializeWeather } from './modules/core/StartupOrchestrator.js';
import { attendanceSyncTracker } from './modules/services/AttendanceSyncTracker.js';
import { BatchedSaver, shouldReleaseApplyingFlag } from './modules/utils/BatchedSaver.js';
import { Header } from './modules/ui/Header.js';
import { syncBackToTop } from './modules/ui/BackToTop.js';
import { debug } from './modules/utils/Debug.js';

// debug está disponible globalmente (window.debug) — usar `debug.enable()` desde
// la consola del navegador para activar logs verbosos durante desarrollo.

// 📦 IMPORTACIÓN DEL ESTADO CENTRAL (Fase 4 - Modularización)
import {
    state, stateManager, renderOptimizer, calculateStats,
    invalidateEmployeeStats, buildAttendanceIndex, invalidateAllStats
} from './modules/core/AppState.js';

import {
    DayView, WeekView, StatsGrid, Legend, PositionFilters, SearchBar,
    EmployeeRow, EmployeeRowCompact, WeekRow, WeekViewTotalsRow, renderSkeleton,
    DateControls, DateControlsCompact, getDayHours, getCheckColor, getFilteredEmployeesForDay,
    shouldShowCompactDayControls,
    getEffectiveAttendanceDetailEmployeeId, usesAttendanceDetailPanel, AttendanceDetailAvatar, getPeriodViewDates
} from './modules/ui/AttendanceUI.js';
import { CalendarView } from './modules/ui/components/CalendarView.js';
import {
    AttendanceDetailCalendar,
    normalizeAttendanceDetailCalendarView
} from './modules/ui/components/AttendanceDetailCalendar.js';
import { RestoreUI } from './modules/ui/RestoreUI.js';
import { SnapshotDiffModal } from './modules/ui/SnapshotDiffModal.js';
import { loadAndMigrateEmployees } from './modules/services/EmployeeLoader.js';
import { TARGET_SCHEMA_VERSION } from './modules/services/SchemaMigration.js';
import { localStateIsEmpty, shouldAcceptRemote, mergeCloudWatermark, outgoingWatermarkCache, resetOutgoingWatermark } from './modules/services/SyncWatermark.js';
import {
    checkLocalOwnership,
    claimLocalOwnership,
    clearLocalOwnership,
    getLocalOwnerUid
} from './modules/services/LocalDataOwner.js';
import { recordNestedTombstone } from './modules/services/NestedTombstones.js';
import { PettyCashStore } from './modules/features/pettycash/PettyCashStore.js';
import { initProjectsInfrastructure } from './modules/features/projects/ProjectsBoot.js';
import { stopProjectCatalogLiveSync } from './modules/features/projects/ProjectCatalogSync.js';
import { getActivePayrollSettings, getActiveDayHours } from './modules/features/payroll/ActivePayrollSettings.js';
import { computeAttendanceDetailEarnings, resolveAttendanceDetailRange } from './modules/features/attendance/AttendanceDetailEarnings.js';
import { absorbIncomingMergeMarkers, persistIncomingDuplicateResolution } from './modules/features/employees/EmployeeDuplicateService.js';
import { resetEntityScope, getScopedSidebarCounters } from './modules/features/projects/EntityProjectScope.js';
import { canDrainOwner } from './modules/services/OutboxOwner.js';
import { reviewLegacy, recoverDay } from './modules/services/LegacyAttendanceRecovery.js';
import { legacySession } from './modules/services/LegacyAttendanceSession.js';
import { retryFeedback } from './modules/services/SaveOutcomeNotifier.js';
import { refreshQueueView } from './modules/services/SyncQueueView.js';
import { MainSyncStore } from './modules/services/MainSyncStore.js';
import { PayrollClosureLiveSync } from './modules/features/payroll/PayrollClosureLiveSync.js';
import { startPayrollLiveSyncAfterOutboxDrain } from './modules/features/payroll/PayrollClosureLiveSyncStartup.js';
import { createAuthStartupGuard, runAuthStartupAfterDrain } from './modules/services/AuthStartupGuard.js';
import { projectContext, peekEntityScope } from './modules/features/projects/ProjectContext.js';
import { projectStore } from './modules/features/projects/ProjectStore.js';
import { auth, onAuthStateChanged as subscribeVoiceSession } from './modules/data/firebase.js';
import { installSaProductionTurn } from './modules/features/p2p/SaProductionTurn.js';
import { VoiceNameEnrollmentUI } from './modules/features/voice/VoiceNameEnrollmentUI.js';
import { NfcIntegration } from './modules/features/nfc/NfcIntegration.js';
import { VoiceMvpUI } from './modules/features/voice/VoiceUI.js';
import { VoiceSettingsUI } from './modules/features/voice/VoiceSettingsUI.js';
import { captureVoiceRetentionUpgradeContext, createVoiceRetentionUpgradePrompt, defaultCanShowVoiceRetentionPrompt } from './modules/features/voice/VoiceRetentionUpgradePrompt.js';
import { allowsRevisionesCrossProject, isDeveloperMode } from './modules/ui/settings/DeveloperMode.js';
import { openVoiceAttendanceEmployee } from './modules/features/voice/VoiceAttendanceNavigation.js';
import { getTotalDue as voiceLoanTotal, generateInstallmentSchedule as voiceLoanSchedule, validateLoanInput as validateVoiceLoan, round2 as roundVoiceMoney } from './modules/features/loans/LoansService.js';
import { getAccountSummary as voiceAccountSummary } from './modules/features/loans/LoanAccount.js';
import { selectLoansEmployee as selectVoiceLoansEmployee } from './modules/features/loans/LoansController.js';
import { openVoiceAccountPaymentDraft, registerNewAccountLoan, laUseClassicView, laSetTab } from './modules/features/loans/LoanAccountController.js';
import { getAccountPayPeriods } from './modules/features/loans/LoanAccountView.js';
import { previousVoiceInterest } from './modules/features/voice/VoiceLoanDraft.js';
import { _payrollClosureRepositoryInternals } from './modules/features/payroll/PayrollClosureRepository.js';
import { sanitizePettyCashForSnapshot, preparePettyCashBackupForRestore, assertFilePettyCashShape } from './modules/services/SnapshotSanitizer.js';
import { sanitizeExportConfig } from './modules/services/ExportConfigSanitizer.js';
import { buildProjectBackupManifest, diagnoseProjectBackup } from './modules/services/ProjectBackupManifest.js';
import {
    buildUnifiedBackupSnapshot,
    registerBackupBlobGuard,
    formatUnifiedBackupFilename,
    createBackupBlob,
    evaluatePettyCashExportWarning,
    resolvePettyCashBackupChoice,
    prefersUncompressedBackup,
    prefersDeduplicatedBackup,
    BackupIncompleteError
} from './modules/services/UnifiedBackupBuilder.js';
import { decodeBackupFileBytes } from './modules/services/SnapshotCodec.js';
import { parsePortableBackup } from './modules/services/PortableBackupCodec.js';
import { EmployeesLiveSync } from './modules/services/EmployeesLiveSync.js';
import { handleRemoteSettings } from './modules/services/SettingsLiveSync.js';
import { mergeIncomingEmployees } from './modules/services/EmployeesIncomingMerge.js';
import { translateError } from './modules/services/ErrorTranslator.js';
import { logError, getAllErrors, formatErrorLogAsText } from './modules/services/ErrorLog.js';
import { recordSanitizeRound } from './modules/services/SanitizeLoopBreaker.js';
import { collectOrphanAttendanceKeys } from './modules/services/AttendanceCleanup.js';
import { purgeOrphanAttendance } from './modules/services/AttendanceCleanupRunner.js';
import { detectIncomingChanges } from './modules/services/IncomingChangeDetector.js';
import { IncomingChangeModal } from './modules/ui/IncomingChangeModal.js';
import { OutgoingConflictModal } from './modules/ui/OutgoingConflictModal.js';
import { pauseCloudUpload, resumeCloudUpload, isSyncPaused, SYNC_PAUSE_ENABLED, isDownloadPaused, pauseCloudDownload, resumeCloudDownload, markRestoreDownloadPause, clearRestoreDownloadPause, healOrphanedRestorePause } from './modules/services/SyncPauseService.js';
import { prepareRestoredState } from './modules/services/RestorePrepare.js';
import { mergeIncomingPositions, mergeIncomingLeaders } from './modules/services/CatalogIncomingMerge.js';
import { mergeMainDataFromCloud } from './modules/services/MainDataCloudMerge.js';
import { EmployeeRepository } from './modules/services/EmployeeRepository.js';
import { employeePhotoService } from './modules/services/EmployeePhotoService.js';
import { PositionRepository } from './modules/services/PositionRepository.js';
import { LeaderRepository } from './modules/services/LeaderRepository.js';
import { PositionsLiveSync } from './modules/services/PositionsLiveSync.js';
import { LeadersLiveSync } from './modules/services/LeadersLiveSync.js';
import { generateLoansReadonlySection } from './modules/features/profile/LoansReadonlySection.js';
import { renderSyncStatusBadge, attachLiveBadge } from './modules/ui/SyncStatusBadge.js';
import { SyncStatus } from './modules/services/SyncStatus.js';
import { LegacyMigrator } from './modules/utils/LegacyMigrator.js';
import { migrateLegacyPayrollClosures } from './modules/features/payroll/PayrollClosureMigration.js';

// ... (Resto de importaciones existentes)
import * as EmployeesUI from './modules/features/employees/EmployeesUI.js';
// ...

import { debounce, renderInChunks, perfMonitor } from './modules/utils/Performance.js';

// ============================================
// 🏗️ SISTEMA POO - CLASES Y OBJETOS REUTILIZABLES
// ============================================

// ============================================
// 📢 CLASE NOTIFICATION (POO - Profesional)
// ============================================
import { Notification, NotificationSystem } from './modules/components/Notification.js';
import { Modal } from './modules/components/Modal.js';
import { MiniAttendanceImportModal } from './modules/ui/modals/MiniAttendanceImportModal.js';
import { assertRevisionesWriteScope, assertRevisionesForcePayrollOpen, revisionesForceMatches } from './modules/features/attendance/RevisionesExcelImport.js';
import {
    buildDefaultMiniAttendanceAliasScope,
    miniAttendanceAliasStore
} from './modules/services/MiniAttendanceAliasStore.js';
import { AttendanceSubmissionInboxStore } from './modules/services/AttendanceSubmissionInboxStore.js';
import { miniAttendanceConsolidationStore } from './modules/services/MiniAttendanceConsolidationStore.js';
import { listLinkedMiniPeers, requestMiniAttendance } from './modules/features/p2p/P2PAttendanceBridge.js';
import { Employee } from './modules/features/employees/Employee.js';
import { Position } from './modules/features/employees/Position.js';
import { Leader } from './modules/features/employees/Leader.js';
import { Attendance } from './modules/features/attendance/Attendance.js';
import { stampAttendanceWrite as stampBaseAttendanceWrite, attendanceNoteFields, tombstoneAttendanceWrite as tombstoneBaseAttendanceWrite } from './modules/features/attendance/AttendanceRecordWriter.js';
import { configureSaAuditIdentity, stageSaAudit, clearSaAuditCandidates } from './modules/features/audit/SaMutationAudit.js';
import {
    buildBulkUndoPlan,
    buildClearVisibleAttendancePlan,
    buildMarkVisiblePresentPlan
} from './modules/features/attendance/AttendanceBulkActions.js';
import { mergeAttendanceRecords } from './modules/features/attendance/AttendanceMerge.js';
import { entityInScope, getEntityScope } from './modules/features/projects/ProjectContext.js';
import { isProjectsEnabled } from './modules/config/FeatureFlags.js';
import { assertTandaBBlockedWhenScoped } from './modules/config/TandaBGate.js';
import { UndoManager } from './modules/utils/UndoManager.js';
import { DateUtils, parseDate, getDateKey, isDayHoliday, formatDate, formatDateShort, formatMonthYear, formatDateRangeWithMonth, wasEmployeeActiveOnDate, wasEmployeeActiveInRange, getWeekRangeText as pillWeekRange } from './modules/utils/DateUtils.js';
import { normalizeRegularHoursPerDay, resolveDailyTargetHours } from './modules/utils/AttendanceHours.js';
import { escapeHTML as _escapeHTML_split } from './modules/utils/Sanitize.js';
// Local alias so the detail panel can use escapeHTML(...) without colliding
// with any other escapeHTML helper defined later in this file.
MainSyncStore.bindAuthOwner(() => auth.currentUser?.uid ?? null);
const escapeHTML = _escapeHTML_split;
import { formatCurrency } from './modules/utils/Formatters.js';

// 🛡️ SISTEMA DE REPORTE DE ERRORES: Manejado globalmente por index.html (Alpha Refactorizer)
import { IndexedDBService, indexedDBService } from './modules/services/IndexedDBService.js';
import { StorageService } from './modules/services/StorageService.js';
import { DataService } from './modules/services/DataService.js';
import { replaceLocalWithCloud, replaceCloudWithLocal, eraseCloudData, captureCloudOperationContext, acknowledgeReviewedCloudOperation, isCloudOperationContextCurrent, isIncomingCloudApplyCurrent, runIncomingCloudApply, runManualCloudSync, runSnapshotRestoreOperation } from './modules/services/DataOps.js';
import { DETACHED_RESTORE_LS_KEY, getDetachedRestore, markDetachedRestore, runDetachedRestoreLoginGate } from './modules/services/DetachedRestoreGuard.js';
import { askDetachedRestoreChoice } from './modules/ui/DetachedRestoreChoiceModal.js';
import { localWipeFailureMessage } from './modules/services/LocalWipeClientAdmission.js';
import { wipeLocalDataset, captureExplicitLocalWipeContext } from './modules/services/LocalWipeService.js';
import { confirmDataOperation } from './modules/ui/DataOpsModals.js';
import { ValidationService } from './modules/services/ValidationService.js';
import { ComponentBase } from './modules/components/ComponentBase.js';
import { AttendanceService } from './modules/features/attendance/AttendanceService.js';
import { HolidayService } from './modules/features/attendance/HolidayService.js';
import { PayrollService } from './modules/features/payroll/PayrollService.js';
import { ProjectPayrollUIRuntime } from './modules/features/payroll/ProjectPayrollUIRuntime.js';
import { getBalance, getPayrollDeductionOptions } from './modules/features/loans/LoansService.js';
import { ChartService } from './modules/features/analytics/ChartService.js';
// Importación de datos demo eliminada (ahora se usa DemoSeed.js mediante PersistenceService)
import { commitAutoSaveOption, commitAutoSaveSwitch, initSettingsUI, reconcileSettingsDraftBeforeSave, refreshDeviceSettingsDiagnostics, SettingsTab as SettingsTabUI, SyncCard as SyncCardUI } from './modules/ui/SettingsUI.js';
import { clearSettingsFormErrors, showSettingsFieldError, showSettingsFormError } from './modules/ui/settings/SettingsFormFeedback.js';
import { guardSettingsDraftOnLeave, guardSettingsDraftBeforeSave, isSettingsDraftDirty } from './modules/ui/settings/SettingsDraftBar.js';
import { createAppHistory, EXIT_HINT_MS } from './modules/core/AppHistory.js';
import { TabComponent } from './modules/components/TabComponent.js';
import './modules/ui/AttendanceHandlers.js';

import { TableComponent } from './modules/components/TableComponent.js';
import { FormComponent } from './modules/components/FormComponent.js';
import { CalendarPickerComponent } from './modules/components/CalendarPickerComponent.js';
import { StatCardComponent } from './modules/components/StatCardComponent.js';
import { SearchComponent } from './modules/components/SearchComponent.js';
import { BadgeComponent } from './modules/components/BadgeComponent.js';
import { TooltipComponent } from './modules/components/TooltipComponent.js';
import { COLOR_PALETTE } from './modules/utils/Constants.js';
import icons from './modules/ui/IconSystem.js';
import { DOMDiff } from './modules/utils/DOMDiff.js';
import {
    DateRangeManager,
    DashboardDateManager,
    DashboardDateManagerV2,
    EmployeeReportDateManager,
    EmployeeReportDateManagerV2,
    AttendanceDateManager
} from './modules/utils/DateManagers.js';
import { render, setRootComponent, saveScrollPosition, restoreScrollPosition, setupHeaderHeightObserver } from './modules/core/RenderManager.js';
import lazyLoader from './modules/utils/LazyLoader.js';
import offlineManager from './modules/services/OfflineManager.js';
import workerPool from './modules/utils/WebWorkerPool.js';

import { firebaseConfig, APP_CONFIG, getPersistentDeviceId, buildOriginInfo } from './modules/config/Config.js';
import { BUILD } from './modules/config/BuildInfo.js';
import { formatBuild } from './modules/utils/BuildVersion.js';
import * as AnalyticsUI from './modules/features/analytics/AnalyticsUI.js';
import * as PayrollUI from './modules/features/payroll/PayrollUI.js';
import {
    PettyCashTab, registerPettyCashGlobals, canCapturePettyCashReceipt,
    openReceiptCamera, pettyCashVoiceContext, prepareReceiptCapture,
    scanPettyCashDraftReceipt, savePettyCashMovementDraft,
    openPettyCashVoiceMovement, discardPettyCashVoiceDraft, uploadPendingReceipts, drainPendingReceiptDeletes
} from './modules/features/pettycash/PettyCashUI.js';
import { VoicePettyCashUI } from './modules/features/voice/VoicePettyCashUI.js';
import { initBottomNav, watchMicPermission } from './modules/ui/navigation/BottomNav.js';
import { chooseBottomNav } from './modules/ui/navigation/LegacyBottomNav.js';
import * as SyncUI from './modules/ui/SyncUI.js';
import { upsertNote, clearNote, openVoiceNoteDraft, NotesCenter, NoteEditorModal, registerLegacyGlobals as registerNotesGlobals } from './modules/features/notes/index.js';
import { ExportMenu, ImportFullModal, registerLegacyGlobals as registerExportGlobals } from './modules/features/export/index.js';
import {
    prepareRestoreProjectSurface,
    readRestoreProjectPointers,
    commitRestoredProjectSurface,
    handleRestoreProjectChoiceRequired
} from './modules/features/export/ExportController.js';
import { registerP2PRosterGlobals } from './modules/features/p2p/P2PRosterUI.js';
import { registerProjectSetupGlobals } from './modules/features/projects/ProjectsUI.js';
import { registerProjectReconciliationGlobals, renderProjectReconciliationBanner, refreshProjectReconciliationSnapshot, getProjectReconciliationSnapshot } from './modules/features/projects/ProjectReconciliationUI.js';
import { EmployeeProfileModal, syncProfileToMaster, registerLegacyGlobals as registerProfileGlobals } from './modules/features/profile/index.js';
import { migrateAllAdvances, registerLegacyGlobals as registerLoansGlobals } from './modules/features/loans/index.js';
import {
    WeatherChip,
    WeatherChipWithPanel,
    WeatherBar,
    registerLegacyGlobals as registerWeatherGlobals,
    registerAdapter as registerWeatherAdapter,
    initializeWeatherAfterHydration,
    updateWeatherApiKeyProvider
} from './modules/features/weather/index.js';
import { WeatherApiAdapter } from './modules/features/weather/adapters/WeatherApiAdapter.js';
import { monitorSWVersion } from './modules/utils/SWVersion.js';
import { ensureJsPDFLoaded, ensureHtml2CanvasLoaded } from './modules/utils/LazyCDN.js';

//agregado manualmente
import { eventBus } from './modules/core/Events.js';
import { launchOnboardingV2 } from './modules/ui/onboarding/OnboardingPreview.js';
import { ModalManager } from './modules/ui/ModalManager.js';
import { VirtualScrollComponent } from './modules/components/VirtualScroll.js';
import { ExportService } from './modules/services/ExportService.js';
import { MaintenanceUI } from './modules/ui/MaintenanceUI.js';
import { SystemAlertsManager } from './modules/components/SystemAlertsManager.js';

installSaProductionTurn(window, auth);

// Inicializar SystemAlertsManager globalmente
window._systemAlerts = new SystemAlertsManager();
window._maintenanceUI = new MaintenanceUI();

// 💾 BatchedSaver compartido para escrituras de IndexedDB desde Firebase
// Acumula dateKeys que llegan en ráfaga y los persiste con una sola escritura
// cuando el navegador está ocioso (o como máximo tras 1 segundo).
// Reduce de N escrituras (una por día) a 1 escritura completa.
window._attendanceBatchedSaver = new BatchedSaver({
    flush: async (dateKeys, _meta) => {
        try {
            await saveToIndexedDB({ skipValidation: true });
            if (window.debug?.log) {
                window.debug.log(`💾 IndexedDB: batch de ${dateKeys.length} día(s) guardado en una sola escritura`);
            }
        } finally {
            // Liberar el flag tras persistir (estaba bloqueando el ciclo de save)
            window._isApplyingRemoteData = false;
        }
    },
    maxWaitMs: 1000,
    onError: (err) => console.warn('⚠️ Error persistiendo batch de asistencia remota:', err)
});

// 🔧 Watchdog de _isApplyingRemoteData (R3)
// Si el flush del BatchedSaver nunca llega a correr (excepción entre poner el flag
// y add(), o la pestaña vuelve sin completar), el flag quedaría trabado en true y
// silenciaría TODOS los guardados siguientes de la sesión. Este watchdog libera el
// flag SÓLO cuando el saver está inactivo (sin flush programado ni en vuelo), para
// no cortar un apply legítimo a mitad de camino. Se re-arma en cada apply remoto.
const _APPLYING_FLAG_WATCHDOG_MS = 4000;
function armApplyingFlagWatchdog() {
    clearTimeout(window._applyingFlagWatchdogTimer);
    window._applyingFlagWatchdogTimer = setTimeout(() => {
        if (shouldReleaseApplyingFlag(window._isApplyingRemoteData, window._attendanceBatchedSaver)) {
            window._isApplyingRemoteData = false;
            console.warn('🔧 Watchdog: _isApplyingRemoteData estaba trabado; liberado para no perder guardados.');
        }
    }, _APPLYING_FLAG_WATCHDOG_MS);
}
window.armApplyingFlagWatchdog = armApplyingFlagWatchdog;

import { captureAttendancePositionAssignments } from './modules/features/employees/EmployeePositionAssignments.js';
import { notifyPayRateChange, payRateChanged } from './modules/features/payroll/PayRateChangeNotice.js';
configureSaAuditIdentity(() => auth.currentUser);
function tombstoneAttendanceWrite(record, now = Date.now()) {
    return stageSaAudit('attendance', tombstoneBaseAttendanceWrite(record, now));
}
function stampAttendanceWrite(record, now = Date.now()) {
    return stageSaAudit('attendance', stampBaseAttendanceWrite(captureAttendancePositionAssignments(record, {
        employees: state.employees, positions: state.positions, leaders: state.leaders, attendance: state.attendance,
        settings: getActivePayrollSettings(state)
    }, now), now));
}

// ============================================
// 🎯 EVENT DELEGATION MAESTRO (app.js)
// Resolver genérico: data-app-fn="fnName" + opcional data-arg / data-arg2
// Flags adicionales: data-app-stop="1" (stopPropagation), data-app-close-on-self
// ============================================
const _APP_SPECIAL_ACTIONS = {
    'close-employee-profile': () => window.closeEmployeeProfile?.(),
    'close-modal': () => window.closeModal?.(),
    'close-export-menu': () => window.closeExportMenu?.(),
    'close-import-full': () => window.closeImportFullModal?.(),
    'close-note-modal': () => window.closeNoteModal?.(),
    'close-notes-center': () => window.closeNotesCenter?.(),
    'close-start-picker': (_, _el, e) => { e?.stopPropagation(); if (state.employeeProfile) state.employeeProfile.showStartPicker = false; window.render?.(); },
    'close-end-picker': (_, _el, e) => { e?.stopPropagation(); if (state.employeeProfile) state.employeeProfile.showEndPicker = false; window.render?.(); },
    'toggle-profile-hire-date-picker': () => { state.showProfileHireDatePicker = !state.showProfileHireDatePicker; window.render?.(); },
    'pdf-soon': () => window.Notification?.info?.('📄 Generar PDF próximamente'),
    'wa-soon': () => window.Notification?.info?.('💬 Envío por WhatsApp próximamente'),
    'demo-reset': () => window.showConfirm?.({
        title: '🔄 Reiniciar Sistema',
        message: '¿Estás seguro de reiniciar el sistema? Podrás configurarlo desde cero.',
        confirmText: 'Sí, reiniciar',
        cancelText: 'Cancelar',
        type: 'warning',
        onConfirm: () => location.reload()
    })
};

function _coerceArg(s) {
    if (s === undefined || s === null) return s;
    // Si parece número (incluyendo negativos y decimales), convertir
    if (/^-?\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    return s;
}

function _appResolveAndCall(fnName, args, target, event) {
    if (!fnName) return;
    // Acción especial
    if (_APP_SPECIAL_ACTIONS[fnName]) {
        _APP_SPECIAL_ACTIONS[fnName](args[0], target, event);
        return;
    }
    // Función global
    const fn = window[fnName];
    if (typeof fn !== 'function') return;
    fn(...args.map(_coerceArg));
}

function _handleAppClick(e) {
    // 1. stopPropagation puro (sin handler asociado)
    const stopOnly = e.target.closest('[data-app-stop-only]');
    if (stopOnly) e.stopPropagation();

    // 2. Close-on-self: el clic debe haber sido directamente sobre este elemento
    const closeOnSelf = e.target.closest('[data-app-close-on-self]');
    if (closeOnSelf && e.target === closeOnSelf) {
        const fnName = closeOnSelf.dataset.appCloseOnSelf;
        _appResolveAndCall(fnName, [], closeOnSelf, e);
        return;
    }

    // 3. Botón normal con data-app-fn
    const target = e.target.closest('[data-app-fn]');
    if (!target) return;

    if (target.dataset.appStop === '1') e.stopPropagation();

    const fnName = target.dataset.appFn;
    const args = [];
    if (target.dataset.arg !== undefined) args.push(target.dataset.arg);
    if (target.dataset.arg2 !== undefined) args.push(target.dataset.arg2);

    _appResolveAndCall(fnName, args, target, e);
}

function _handleAppKeydown(e) {
    // Escape cierra cualquier modal abierto (antes solo se podía con la ×, que
    // en pantallas chicas podía quedar fuera de vista). Solo si hay un overlay
    // presente, para no interferir con otros usos de Escape.
    if (e.key === 'Escape') {
        // Component Modal owns its Escape/confirmation lifecycle. Removing
        // every overlay here would discard the employee draft underneath.
        if (e.defaultPrevented || document.querySelector('[data-modal-overlay], dialog[open]')) return;
        if (typeof document !== 'undefined' && document.querySelector('.modal-overlay')) {
            e.preventDefault();
            window.closeModal?.();
        }
        return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target.closest('[data-app-fn]');
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'A') return;
    if (target.getAttribute('role') !== 'button') return;
    e.preventDefault();
    _handleAppClick(e);
}

document.addEventListener('click', _handleAppClick);
document.addEventListener('keydown', _handleAppKeydown);
import { EmployeeStatsService } from './modules/features/stats/EmployeeStatsService.js';
import { EmployeeFloatingCard } from './modules/ui/components/EmployeeFloatingCard.js';
import { InstallPromptManager } from './modules/services/InstallPromptManager.js';
import './modules/ui/MaintenanceUI.js';
import './modules/ui/DuplicatesScreenBoot.js';


const ICON_SET_STORAGE_KEY = 'icon-set';

function resolveIconSet(preferred) {
    const available = (icons && typeof icons.getAvailableSets === 'function') ? icons.getAvailableSets() : ['unicode'];
    const saved = localStorage.getItem(ICON_SET_STORAGE_KEY);
    if (preferred && available.includes(preferred)) return preferred;
    if (saved && available.includes(saved)) return saved;
    return 'unicode';
}

function applyIconSet(preferred, { persist = true } = {}) {
    const setName = resolveIconSet(preferred);
    icons.setSet(setName);
    if (persist) localStorage.setItem(ICON_SET_STORAGE_KEY, setName);
    icons.refresh();
    return setName;
}

// Inicializar el sistema de iconos desde preferencia guardada (si existe)
const initialIconSet = resolveIconSet();
icons.init(initialIconSet);

// ============================================
// COMPATIBILIDAD CON CÓDIGO VIEJO (Global Bridges)
// ============================================
globalThis.lazyLoader = lazyLoader;
globalThis.offlineManager = offlineManager;
globalThis.workerPool = workerPool;
globalThis.renderManager = renderManager;
globalThis.renderZone = renderManager.renderZone.bind(renderManager);

// ⚡ Fase 4 Paso 5 (pieza 3): registrar la zona 'day-stats' para que renderZone la
// repinte selectivamente. StatsGrid() devuelve <div id="day-stats">…, así que renderZone
// la parchea EN EL LUGAR (patchSelf). Sin este registro renderZone es un no-op y el
// refresco de stats se apoya en el render completo del proxy.
renderManager.registerZone('day-stats', () => StatsGrid());
globalThis.Notification = Notification;
globalThis.Modal = Modal;
globalThis.eventBus = eventBus;
globalThis.perfMonitor = perfMonitor;
globalThis.IndexedDBService = IndexedDBService;
globalThis.indexedDBService = indexedDBService;

const p2pHeaderReviewInbox = new AttendanceSubmissionInboxStore({ db: indexedDBService });
globalThis.getSaP2PPendingReviewCount = async (peerId = null) => {
    try {
        const groups = await p2pHeaderReviewInbox.listVersionGroups();
        const pendingGroups = groups.filter(group => group?.current?.status === 'pending');
        if (peerId) {
            return pendingGroups.filter(g =>
                String(g?.deviceId || '') === String(peerId) ||
                String(g?.current?.metadata?.sourcePeerId || '') === String(peerId)
            ).length;
        }
        return pendingGroups.length;
    } catch (_) {
        return 0;
    }
};
globalThis.getSaP2PActionablePendingReviewGroups = async () => {
    try {
        const groups = await p2pHeaderReviewInbox.listVersionGroups();
        return groups.filter(group => group?.current?.status === 'pending');
    } catch (_) {
        return [];
    }
};
globalThis.Employee = Employee;
globalThis.Position = Position;
globalThis.Leader = Leader;
globalThis.Attendance = Attendance;

// ============================================
// COMPATIBILIDAD CON CÓDIGO VIEJO
// ============================================
// ============================================
// 📢 NOTIFICATIONSYSTEM (Importado)
// ============================================

function showNotification(message, type = 'info', duration) {
    if (type === 'loading') return Notification.loading(message);
    return Notification[type] ? Notification[type](message, duration) : Notification.info(message, duration);
}

// ============================================
// 🔄 SISTEMA UNDO — Botón "Deshacer"
// ============================================
// Movido a js/modules/utils/UndoManager.js
// Inicialización diferida para asegurar dependencias
document.addEventListener('DOMContentLoaded', async () => {
    try {
        UndoManager.init({
            saveFn: saveApplicationData,
            renderFn: render,
            showNotificationFn: showNotification
        });
    } catch (error) {
        console.error('❌ Error inicializando sistema:', error);
        logError(error, 'iniciar la aplicación');
        showNotification(`🚨 Fallo de arranque: ${translateError(error, { fallbackContext: 'iniciar la aplicación' })}`, 'error', 0);
    }
});

// ============================================
// Puentes globales consolidados arriba

// ============================================
// 🌐 NAMESPACE APP (Encapsulación de Globales)
// ============================================
window.App = {
    state,
    render,
    saveApplicationData,
    showNotification,
    applyIconSet,
    resolveIconSet,
    loginWithGoogle: () => FirebaseService.loginWithGoogle(),
    logoutFirebase: () => FirebaseService.logout()
};

// Aliases para compatibilidad con HTML legacy (se irán eliminando en Fase 3/4)
window.render = render;
window.saveToLocalStorage = saveApplicationData;
window.showNotification = showNotification;
window.applyIconSet = applyIconSet;
window.resolveIconSet = resolveIconSet;
window.loginWithGoogle = window.App.loginWithGoogle;
window.logoutFirebase = window.App.logoutFirebase;

// ============================================
// 📅 INICIALIZACIÓN DE GESTORES DE FECHA (POO)
// ============================================
const attendanceDateManager = new AttendanceDateManager(state, saveApplicationData);

// PUENTES GLOBALES PARA ASISTENCIA
window.toggleDatePicker = (target, force) => attendanceDateManager.togglePicker(target, force);
window.changeDate = (delta) => attendanceDateManager.changeDate(delta);
window.selectAttendanceDate = (date) => attendanceDateManager.selectDate(date);
window.goToToday = () => attendanceDateManager.setToday();

window.DatePicker = (target) => {
    if (!state.showDatePicker) return '';
    const activeTarget = state.datePickerTarget || 'full';
    if (target && activeTarget !== target) return '';

    // Preparar indicadores (por ejemplo, puntos si hay notas o feriados)
    const indicators = {};
    // Podríamos agregar lógica aquí para mostrar puntos en días con notas o cambios especiales

    const component = new CalendarPickerComponent({
        selectedDate: state.selectedDate,
        viewDate: state.datePickerMonth,
        currentView: state.datePickerView,
        holidays: getActivePayrollSettings(state).holidays || [],
        indicators: indicators,
        onDateSelect: 'window.selectAttendanceDate',
        onClose: () => attendanceDateManager.togglePicker(target, false)
    });
    return component.render();
};

// CERRAR CALENDARIO AL HACER CLIC FUERA
document.addEventListener('click', (e) => {
    if (state.showDatePicker) {
        // Si el elemento ya no está en el DOM, ignoramos el clic (probablemente fue un 
        // botón de navegación que disparó un re-render y se eliminó a sí mismo)
        if (!document.body.contains(e.target)) return;

        const isClickInside = e.target.closest('.calendar-picker') ||
            e.target.closest('.pill-display') ||
            e.target.closest('.calendar-picker-popup');
        if (!isClickInside) {
            attendanceDateManager.togglePicker(null, false);
        }
    }
});

// PUENTE A EMPLOYEES UI (Modales y Filtros reubicados)
Object.entries(EmployeesUI).forEach(([key, value]) => {
    if (typeof value === 'function') {
        window[key] = value;
    }
});

// NOTA: El listener de autenticación se ha consolidado en la función initializeApp() al final del archivo.

// ============================================
// ☁️ HANDLERS DE SINCRONIZACIÓN (Encapsulados en window.App.Sync)
// ============================================
async function reviewCloudRecoveryIfNeeded({allowLocalDownload=false,allowPrimaryRebuild=false,allowOutboundResume=false}={}) {
    if(getPrimaryCommitStartupHold()){showNotification('Hay una restauración local pendiente de verificar. Conserva los datos; la sincronización y el reemplazo seguirán pausados.','warning',12000);return true;}
    if(isCloudDownloadStale()&&!isCloudDownloadFenced()){showNotification('Los datos se reemplazaron en otra pestaña. Recarga SA antes de continuar.','warning',10000);return true;}
    if(!allowLocalDownload&&isCloudDownloadFenced()){showNotification('La descarga anterior quedó incompleta. Reintenta Descargar y Reemplazar antes de sincronizar o editar.','warning',10000);return true;}
    const context=captureCloudOperationContext();
    const pending=readCloudOperationRecovery(context.auth?.expectedUid);
    if(!pending){
        if(isCloudOperationEpochStale(context.auth?.expectedUid)){showNotification('Otra operación cambió la nube. Recarga SA antes de sincronizar.','warning',10000);return true;}
        if(isPrimaryEraseHeld(context.auth?.expectedUid)&&!allowPrimaryRebuild&&!allowOutboundResume){showNotification('La descarga está protegida tras el borrado. Reponer los datos desde este dispositivo con Subir y Reemplazar permite reactivarla sin perder registros locales.','warning',12000);return true;}
        return false;
    }
    if(pending.status!=='pending'){
        showNotification('No se pudo leer el registro de una operación de nube anterior. Conserva tus datos y respaldos; solicita ayuda antes de continuar.', 'error', 10000);
        return true;
    }
    const phase={
        purge:'Preparación de envíos pendientes',
        delete:'Borrado de datos en la nube',
        'upload-state':'Subida de empleados, cargos y ajustes',
        'upload-history':'Subida de asistencia',
        'delete-snapshots':'Borrado de respaldos'
    }[pending.stage];
    const accepted=await confirmDataOperation({
        title:'Operación de nube sin confirmar',
        flow:'device-to-cloud',
        bullets:[
            'La operación anterior quedó abierta. La sincronización normal de esta cuenta está pausada en este navegador para proteger tus datos.',
            'Última etapa: '+phase+'.',
            pending.snapshotId
                ? 'Respaldo protegido: '+pending.snapshotId+'. Puedes localizarlo en Gestión de versiones.'
                : 'No hay un respaldo nuevo identificado en este aviso. Comprueba los respaldos protegidos que ya tengas.',
            'Primero verifica tus datos y conserva una copia. Si necesitas recuperar información, revisa el respaldo en Gestión de versiones.',
            'Cerrar el aviso desbloquea la sincronización y las operaciones normales; NO significa que la información se haya recuperado automáticamente.'
        ],
        requireTyping:'REVISADO',
        confirmText:'He revisado, cerrar aviso',
        cancelText:'Mantener protección'
    });
    if(accepted!==null){
        const ok=await acknowledgeReviewedCloudOperation(context,pending);
        showNotification(ok?'Aviso cerrado. Recarga cuando estés listo para volver a sincronizar.':'La operación sigue activa o cambió la cuenta. Se mantuvo la protección.',ok?'info':'warning',10000);
        render();
    }
    return true;
}
window.reviewCloudOperationRecovery=reviewCloudRecoveryIfNeeded;

window.App.Sync = {
    syncNow: async () => {
        if(await reviewCloudRecoveryIfNeeded())return;
        if (!window.currentUser) {
            showNotification('⚠️ Debes iniciar sesión con Google primero para sincronizar', 'warning');
            return;
        }
        try {
            const coordinated=await runManualCloudSync(async assertCurrent=>{
            const expectedUid = window.currentUser.uid;
            const verifyOwner = () => {
                assertCurrent();
                if (!canDrainOwner() || auth.currentUser?.uid !== expectedUid) {
                    throw new Error('La cuenta cambió durante la sincronización');
                }
            };
            verifyOwner();
            SyncStatus.markSyncing();   // spinner del badge (dos flechas girando)
            state.syncStatus = 'syncing';
            render();

            // 1. PULL & MERGE: Traer datos de la nube y combinarlos deterministamente con los locales
            const mergeResult = await mergeMainDataFromCloud({
                state,
                fetchFullState: () => FirebaseService.getFullState(),
                loadEmployees: () => EmployeeRepository.loadAll(),
                loadPositions: () => PositionRepository.loadAll(),
                loadLeaders: () => LeaderRepository.loadAll(),
                fetchAllAttendance: () => FirebaseService.getAllAttendance(),
                mergeEmployees: mergeIncomingEmployees,
                mergePositions: mergeIncomingPositions,
                mergeLeaders: mergeIncomingLeaders,
                mergeAttendance: mergeAttendanceRecords
            });

            verifyOwner();
            if (mergeResult.ok && mergeResult.merged) {
                stateManager.batchSetState(() => {
                    state.employees = mergeResult.merged.employees.map(e => e instanceof Employee ? e : new Employee(e));
                    state.positions = mergeResult.merged.positions.map(p => p instanceof Position ? p : new Position(p));
                    state.leaders = mergeResult.merged.leaders.map(l => l instanceof Leader ? l : new Leader(l));
                    state.attendance = mergeResult.merged.attendance;
                    invalidateAllStats();
                    buildAttendanceIndex();
                });
                if(await saveToIndexedDB()===false)throw new Error('No se confirmó el guardado local');
            }

            // 2. PUSH: Subir el estado combinado resultante a Firebase
            verifyOwner();
            await FirebaseService.saveFullState(state);
            verifyOwner();
            if (state.settingsActiveTab === 'data') {
                state.snapshots = await FirebaseService.listSnapshots();
            }

            const totals = await MainSyncStore.summary();
            verifyOwner();
            if (totals.pending || totals.failed || totals.unassigned) {
                stateManager.batchSetState(() => {
                    state.syncStatus = 'idle';
                });
                SyncStatus.clearError();
                showNotification('Quedan cambios locales sin enviar. Revisa Sincronización.', 'warning');
                render();
                return;
            }
            state.syncStatus = 'synced';
            SyncStatus.markSynced();    // apaga el spinner → ✓ al día
            showNotification('✅ Sincronización completa (datos combinados y actualizados)', 'success');
            render();
            });
            if(!coordinated.ok){
                if(coordinated.error)throw coordinated.error;
                showNotification('Hay otra operación de datos activa o pendiente de revisión. Intenta de nuevo al terminar.','warning');
            }
        } catch (e) {
            console.error('Error en syncNow:', e);
            state.syncStatus = 'error';
            SyncStatus.markError(e);    // apaga el spinner → ✗ error
            showNotification('❌ Error al sincronizar con Firebase', 'error');
            render();
        }
    },

    syncHistory: async () => {
        if(await reviewCloudRecoveryIfNeeded())return;
        if (!window.currentUser) {
            showNotification('⚠️ Debes iniciar sesión con Google primero', 'warning');
            return;
        }
        try {
            const coordinated=await runManualCloudSync(async assertCurrent=>{
            state.syncStatus = 'syncing';
            render();
            showNotification('🚀 Iniciando sincronización masiva...', 'info');
            if(await FirebaseService.syncHistory(state.attendance)===false)throw new Error('No se confirmó el envío');
            assertCurrent();
            if (state.settingsActiveTab === 'data') state.snapshots = await FirebaseService.listSnapshots();
            assertCurrent();
            state.syncStatus = 'synced';
            showNotification('✅ Historial disponible sincronizado para el alcance seleccionado', 'success');
            render();
            });
            if(!coordinated.ok){
                if(coordinated.error)throw coordinated.error;
                showNotification('Hay otra operación de datos activa o pendiente de revisión. Intenta de nuevo al terminar.','warning');
            }
        } catch (e) {
            state.syncStatus = 'error';
            showNotification('❌ Error en sincronización de historial', 'error');
            render();
        }
    },

    createSnapshot: async (type = 'manual', reason = null) => {
        if(isCloudDownloadStale()){showNotification('La descarga local quedó incompleta. No se puede crear un respaldo certificado; termina la recuperación.','warning');return;}
        try {
            showNotification('📸 Creando snapshot...', 'info');
            await FirebaseService.createSnapshot(state, type, reason);
            if (state.settingsActiveTab === 'data') {
                state.isLoadingSnapshots = true; render();
                state.snapshots = await FirebaseService.listSnapshots();
                state.isLoadingSnapshots = false;
            }
            showNotification('✅ Snapshot guardado en la nube', 'success');
            render();
        } catch (e) {
            console.error('Error creando snapshot:', e);
            showNotification('❌ Error al crear snapshot', 'error');
            state.isLoadingSnapshots = false; render();
        }
    },

    // Fase 0.5 (U4): delega en DataOps.replaceLocalWithCloud — reemplazo REAL.
    // El flujo viejo no purgaba el outbox ni las colas de borrado (el drenado
    // del login siguiente subía datos PRE-descarga y pisaba la nube recién
    // adoptada), contaminaba el state con metadata del doc espejo, trataba un
    // fallo de lectura de entidades como lista vacía, y su saveApplicationData
    // + reload dejaba una carrera con el pagehide. Todo eso vive ahora en
    // DataOps con su propio contrato de tests (DataOpsReplaceLocalTests).
    downloadFromCloud: async () => {
        if(await reviewCloudRecoveryIfNeeded({allowLocalDownload:true}))return;
        const confirmedContext = captureCloudOperationContext();
        // Antes de reemplazar, se intenta subir lo pendiente: una fusión o un
        // cambio que aún no llegó a la nube se perdería con la descarga (caso
        // #004 Wilmer, 2026-09-29).
        let pendingUploads = 0;
        let uploading;
        try {
            const before = await MainSyncStore.summary({forReplacement:true});
            if (before.pending && !isCloudDownloadFenced()) {
                uploading = showNotification('Subiendo cambios antes de descargar…', 'loading');
                await drainMainSyncOutboxUntilEmpty();
            }
            const after = await MainSyncStore.summary({forReplacement:true});
            pendingUploads = after.pending + after.failed + after.unassigned;
            uploading?.update({
                message: pendingUploads ? 'Quedan cambios sin enviar.' : 'Cambios pendientes subidos.',
                type: pendingUploads ? 'warning' : 'success', closable: true, duration: 5000
            });
        } catch {
            const message = 'No se pudo comprobar la cola local. Se canceló el reemplazo para proteger tus cambios.';
            if (uploading) uploading.update({message, type:'error', closable:true});
            else showNotification(message, 'error');
            return;
        }
        if(!isCloudOperationContextCurrent(confirmedContext)){showNotification('La cuenta cambió. Vuelve a abrir el reemplazo.','warning');return;}
        const confirmed = await confirmDataOperation({
            title: '⚠️ Descargar y Reemplazar',
            flow: 'cloud-to-device',
            bullets: [
                'Se reemplazan empleados, cargos, líderes, asistencia y ajustes de este dispositivo.',
                pendingUploads > 0
                    ? `⚠️ ${pendingUploads} cambio(s) de este dispositivo todavía no llegaron a la nube y se perderán (por ejemplo, fusiones de duplicados). Mejor cancela, conéctate y espera a que se suban.`
                    : 'Se descartan las subidas pendientes que aún no llegaron a la nube.',
                'Los datos de la nube quedan como única fuente y la app se recarga.',
                'Caja Chica, comprobantes y cierres de nómina locales se conservan.',
                'Si la descarga falla, no se toca nada local.'
            ],
            confirmText: 'Sí, reemplazar lo local',
            cancelText: 'Cancelar'
        });
        if (confirmed === null) return;
        const loader = showNotification('📥 Descargando datos de la nube...', 'loading');
        const result = await replaceLocalWithCloud({confirmedContext});
        // Nota: en éxito nunca llegamos acá — replaceLocalWithCloud recarga la
        // página. Todo lo de abajo es manejo de fallo (sin tocar nada local).
        if (result.ok) return;
        // JD-F3: "tus datos locales quedaron intactos" sólo es verdad para los
        // fallos de la fase de FETCH (que abortan antes de tocar nada). Un
        // 'apply-failed' ocurre DESPUÉS del wipe — DataOps ya recargó la página
        // para re-adoptar la nube, así que este código casi nunca corre para
        // ese caso; si corre (reload bloqueado), el mensaje debe ser honesto.
        const msgByReason = {
            'account-changed': 'La cuenta o los datos cambiaron mientras confirmabas. No se reemplazó nada. Abre la operación de nuevo.',
            'account-changed-partial': '⚠️ Se interrumpió el reemplazo local después de iniciarlo. No continúes editando. Vuelve a la cuenta original y verifica el respaldo antes de reintentar.',
            'no-cloud-data': 'ℹ️ No se encontraron datos en la nube',
            'cloud-primary-identity-conflict': 'Hay registros contradictorios en la nube. Revisa los empleados, cargos, líderes o asistencias antes de reemplazar. No se inició el borrado local.',
            'dataset-lock-unavailable': 'Este navegador no pudo asegurar el reemplazo entre pestañas. Actualízalo o usa otro navegador; no se borró nada.',
            'local-download-recovery-required':'Hay una descarga anterior incompleta. Vuelve a Descargar y Reemplazar para recuperar los datos locales.',
            'primary-local-receipt-recovery-required':'Hay una restauración local pendiente de verificar. No reemplaces ni borres los datos; la sincronización se mantiene pausada.',
            'protected-financial-pending':'Hay movimientos financieros o cierres pendientes que deben conservarse. Completa o revisa esos envíos antes de reemplazar los datos. No se borró el conjunto principal.',
            'primary-erase-rebuild-required':'La descarga está protegida tras borrar los datos principales. Usa Subir y Reemplazar para reponerlos desde este equipo antes de volver a descargar.',
            'cloud-operation-reload-required':'Otra operación cambió la nube. Recarga SA antes de continuar.',
            'cloud-recovery-required': 'Hay una operación anterior sin revisar. Abre el Centro de sincronización para ver el aviso.',
            'recovery-record-failed': 'No se pudo confirmar el registro de protección. Revisa el estado antes de repetir la operación.',
            'sync-operation-busy': 'Hay cambios enviándose a la nube en este dispositivo. Espera a que terminen y vuelve a intentarlo.',
            'dataset-replacement-busy': 'Otra pestaña está reemplazando los datos. Espera a que termine y vuelve a intentarlo; no se borró nada.',
            'dataset-marker-failed': 'No se pudo asegurar el reemplazo entre pestañas. Libera espacio o cierra otras pestañas y vuelve a intentarlo; no se borró nada.',
            'apply-failed': '⚠️ Los datos locales se borraron pero el reemplazo no terminó. Recarga la página y reintenta Descargar y Reemplazar antes de crear un respaldo.',
            // R2-2: en wipe-failed el borrado parcial YA corrió (la clave
            // principal de localStorage puede estar borrada), pero el state en
            // memoria sigue intacto y el guardado quedó reactivado.
            'wipe-failed': '⚠️ La descarga quedó incompleta. No edites ni envíes estos datos. Reintenta Descargar y Reemplazar para recuperar el conjunto local.'
        };
        const msg = msgByReason[result.reason]
            || '❌ No se pudo descargar de la nube. Tus datos locales quedaron intactos.';
        loader.update({ message: msg, type: result.reason === 'no-cloud-data' ? 'info' : 'error', closable: true, duration: 10000 });

    },

    // Fase 0.5 (U5): delega en DataOps.replaceCloudWithLocal — reemplazo REAL.
    // El flujo viejo prometía "exactamente lo que tienes aquí" pero era un
    // merge (merge:true nunca borraba lo que sólo existía en la nube). Ahora:
    // snapshot de seguridad → purga de pendientes → borrado acotado del
    // dataset principal → subida completa. Caja chica no se toca (tiene su
    // propio sync). Ver DataOpsReplaceCloudTests.
    uploadToCloud: async () => {
        if(await reviewCloudRecoveryIfNeeded({allowPrimaryRebuild:true}))return;
        const confirmedContext = captureCloudOperationContext();
        const confirmed = await confirmDataOperation({
            title: '⚠️ Subir y Reemplazar',
            flow: 'device-to-cloud',
            bullets: [
                'Se borran los empleados, cargos, líderes y asistencia DE LA NUBE.',
                'Se reemplazan por lo que hay en este dispositivo, tal cual está.',
                'Antes se guarda un respaldo protegido de los datos principales que se reemplazarán.',
                'Los cierres de nómina y Caja Chica se conservan: no forman parte de esta sustitución.',
                'La caja chica no se toca (tiene su propia sincronización).'
            ],
            requireTyping: 'REEMPLAZAR NUBE',
            confirmText: 'Sí, reemplazar la nube',
            cancelText: 'Cancelar'
        });
        if (confirmed === null) return;
        const loader = showNotification('📤 Reemplazando datos en la nube...', 'loading');
        const result = await replaceCloudWithLocal({confirmedContext});
        if (result.ok) {
            loader.update({ message: '✅ Empleados, cargos, líderes, asistencia y ajustes reemplazados. Caja Chica y cierres se conservaron.', type: 'success', duration: 6000 });
            render();
            return;
        }
        const msgByReason = {
            'account-changed': 'La cuenta o los datos cambiaron. No se borró la nube. Abre la operación de nuevo.',
            'account-changed-partial': '⚠️ El reemplazo de la nube se interrumpió después de empezar. Vuelve a la cuenta original y verifica el respaldo protegido antes de reintentar. No se completó el reemplazo.',
            'local-download-recovery-required':'Hay una descarga anterior incompleta. Vuelve a Descargar y Reemplazar para recuperar los datos locales.',
            'protected-financial-pending':'Hay movimientos financieros o cierres pendientes que deben conservarse. Completa o revisa esos envíos antes de reemplazar los datos. No se borró el conjunto principal.',
            'primary-erase-rebuild-required':'La descarga está protegida tras borrar los datos principales. Usa Subir y Reemplazar para reponerlos desde este equipo antes de volver a descargar.',
            'cloud-operation-reload-required':'Otra operación cambió la nube. Recarga SA antes de continuar.',
            'cloud-recovery-required': 'Hay una operación anterior sin revisar. Abre el Centro de sincronización para ver el aviso.',
            'recovery-record-failed': 'No se pudo confirmar el registro de protección. Revisa el estado antes de repetir la operación.',
            'sync-operation-busy': 'Hay cambios enviándose a la nube en este dispositivo. Espera a que terminen y vuelve a intentarlo.',
            'dataset-replacement-busy': 'Hay otra operación de datos en curso. Espera a que termine.',
            'dataset-lock-unavailable': 'No se pudo proteger la operación entre pestañas. Actualiza el navegador.',
            'source-changed-partial': 'Los datos locales cambiaron durante el reemplazo. Se conservó el aviso y el respaldo; compara lo local y la nube antes de continuar.',
            'source-changed': 'Los datos locales cambiaron durante la preparación. No se inició un nuevo borrado de la nube; revisa el aviso antes de volver a intentarlo.',
            'freeze-failed': '❌ No se pudo preparar la copia de tus datos — no se tocó la nube. Reintenta; si persiste, exporta un backup.',
            'snapshot-failed': '❌ No se pudo crear el snapshot de seguridad — no se tocó la nube. Reintenta más tarde.',
            'purge-failed': '❌ No se pudieron purgar las subidas pendientes — no se tocó la nube.',
            'delete-failed': '⚠️ No se confirmó el borrado. Puede haber quedado incompleto. Revisa el aviso y el respaldo protegido en el Centro de sincronización.',
            'upload-failed': '⚠️ El reemplazo quedó incompleto. Revisa el aviso y el respaldo protegido antes de volver a intentarlo.'
        };
        loader.update({
            message: msgByReason[result.reason] || '❌ Error al reemplazar la nube. Tus datos locales están intactos.',
            type: 'error', closable: true, duration: 10000
        });
    },

    // Fase 0.5 (U6): delega en DataOps.eraseCloudData. El flujo viejo no
    // purgaba los pendientes (el drenado del próximo save/online re-creaba
    // datos en la nube recién borrada) y no avisaba que, con la subida
    // activa, el próximo guardado re-sube el estado local completo.
    deleteCloudData: async () => {
        if(await reviewCloudRecoveryIfNeeded())return;
        const confirmedContext = captureCloudOperationContext();
        const choice = await confirmDataOperation({
            title: '🚨 Borrar datos principales de la nube',
            flow: 'delete-cloud',
            bullets: [
                'Se eliminan empleados, cargos, líderes, asistencia y ajustes de la nube.',
                'Tus datos locales NO se tocan.',
                'Si la subida sigue activa, el próximo guardado volverá a subir lo de este dispositivo.',
                'Caja Chica, comprobantes, cierres de nómina y respaldos se conservan; esta opción no los borra.'
            ],
            checkboxes: [
                { id: 'pauseUpload', label: 'Pausar la subida de datos principales hasta que yo reanude', checked: false }
            ],
            requireTyping: 'BORRAR NUBE',
            confirmText: 'Borrar nube',
            cancelText: 'Cancelar'
        });
        if (choice === null) return;
        const { pauseUpload } = choice;

        const loader = showNotification('🗑️ Borrando datos remotos...', 'loading');
        const result = await eraseCloudData({ pauseUpload },{confirmedContext});
        if (result.ok) {
            loader.update({
                message: pauseUpload
                    ? '✅ Datos principales borrados. Subida en pausa y descarga protegida hasta que repongas tus datos.'
                    : '✅ Datos principales borrados. La descarga queda protegida hasta reponer tus datos desde este equipo.',
                type: 'success', duration: 8000
            });
            render();
            return;
        }
        const msgByReason = {
            'account-changed': 'La cuenta o los datos cambiaron. No se borró la nube. Abre la operación de nuevo.',
            'account-changed-partial': '⚠️ El borrado se interrumpió después de empezar. No se confirmó que haya terminado. Vuelve a la cuenta original para revisar sus datos.',
            'local-download-recovery-required':'Hay una descarga anterior incompleta. Vuelve a Descargar y Reemplazar para recuperar los datos locales.',
            'protected-financial-pending':'Hay movimientos financieros o cierres pendientes que deben conservarse. Completa o revisa esos envíos antes de reemplazar los datos. No se borró el conjunto principal.',
            'primary-erase-rebuild-required':'La descarga está protegida tras borrar los datos principales. Usa Subir y Reemplazar para reponerlos desde este equipo antes de volver a descargar.',
            'cloud-operation-reload-required':'Otra operación cambió la nube. Recarga SA antes de continuar.',
            'cloud-recovery-required': 'Hay una operación anterior sin revisar. Abre el Centro de sincronización para ver el aviso.',
            'recovery-record-failed': 'No se pudo confirmar el registro de protección. Revisa el estado antes de repetir la operación.',
            'sync-operation-busy': 'Hay cambios enviándose a la nube en este dispositivo. Espera a que terminen y vuelve a intentarlo.',
            'dataset-replacement-busy': 'Hay otra operación de datos en curso. Espera a que termine.',
            'dataset-lock-unavailable': 'No se pudo proteger la operación entre pestañas. Actualiza el navegador.',
            'pause-failed':'No se pudo confirmar la pausa de subida. No se inició el borrado de la nube.',
            'purge-failed': '❌ No se pudieron purgar las subidas pendientes — no se borró la nube.',
            'delete-failed': '⚠️ No se confirmó que el borrado terminara. Revisa el aviso en el Centro de sincronización.',
            'unsupported-snapshot-delete':'Gestiona los respaldos por separado; no se tocaron datos.'
        };
        loader.update({ message: msgByReason[result.reason] || '❌ Error al borrar datos', type: 'error', closable: true, duration: 10000 });
    }
};

// Aliases para compatibilidad (Legacy HTML calls)
window.syncFirebaseNow = window.App.Sync.syncNow;
window.syncHistoryNow = window.App.Sync.syncHistory;
window.createFirebaseSnapshot = window.App.Sync.createSnapshot;
window.downloadFromCloudNow = window.App.Sync.downloadFromCloud;
window.uploadToCloudNow = window.App.Sync.uploadToCloud;
window.deleteCloudDataNow = window.App.Sync.deleteCloudData;

/**
 * 🗑️ ELIMINACIÓN DE SNAPSHOTS (Gestión de historial)
 */
window.deleteSnapshotHandler = async (snapshotId) => {
    if (!window.currentUser) return;
    
    const isConfirmed = await Modal.confirm({
        title: '¿Eliminar versión?',
        message: '¿Estás seguro de que deseas eliminar permanentemente esta versión? Esta acción no se puede deshacer.',
        confirmText: 'Eliminar',
        cancelText: 'Cancelar',
        type: 'danger'
    });
    if (!isConfirmed) return;

    const loader = showNotification('🗑️ Eliminando versión...', 'loading');
    try {
        await FirebaseService.deleteSnapshot(snapshotId);
        // Actualizar lista local para refrescar UI inmediatamente
        if (state.snapshots) {
            state.snapshots = state.snapshots.filter(s => s.id !== snapshotId);
        }
        showNotification('✅ Versión eliminada', 'success');
        render();
    } catch (e) {
        console.error('Error al eliminar snapshot:', e);
        showNotification('❌ Error al eliminar la versión', 'error');
    } finally {
        if (loader && typeof loader.close === 'function') loader.close();
    }
};

window.bulkDeleteSnapshotsHandler = async (type) => {
    if (!window.currentUser) return;
    
    const typeLabel = type === 'auto' ? 'AUTOMÁTICAS' : 'MANUALES';
    const isConfirmed = await Modal.confirm({
        title: `¿Eliminar todas las versiones ${typeLabel}?`,
        message: `¿Estás seguro de que deseas eliminar TODAS las versiones ${typeLabel}? Esta acción es permanente.`,
        confirmText: 'Eliminar todas',
        cancelText: 'Cancelar',
        type: 'danger'
    });
    if (!isConfirmed) return;

    const loader = showNotification(`🗑️ Limpiando versiones ${typeLabel.toLowerCase()}...`, 'loading');
    try {
        const deletedCount = await FirebaseService.deleteSnapshotsByType(type);
        
        // Recargar la lista desde la nube para estar seguros
        state.isLoadingSnapshots = true;
        render();
        
        const freshSnapshots = await FirebaseService.listSnapshots(50);
        state.snapshots = freshSnapshots;
        state.isLoadingSnapshots = false;
        
        if (deletedCount > 0) {
            showNotification(`✅ Se eliminaron ${deletedCount} versiones`, 'success');
        } else {
            showNotification('ℹ️ No se encontraron versiones para eliminar', 'info');
        }
        render();
    } catch (e) {
        console.error('Error en limpieza masiva:', e);
        showNotification('❌ Error en limpieza masiva', 'error');
        state.isLoadingSnapshots = false;
        render();
    } finally {
        if (loader && typeof loader.close === 'function') loader.close();
    }
};


window.App.updateBackupFrequency = (value) => {
    state.settings.backupFrequency = value;
    saveApplicationData();
    showNotification(`⏰ Frecuencia de backup: ${value}`, 'info');
};

window.updateBackupFrequency = window.App.updateBackupFrequency;

window.App.updateMirrorCadence = (value) => {
    stateManager.batchSetState(() => {
        if (!state.settings) state.settings = {};
        state.settings.mirrorCadence = value;
    });
    saveApplicationData();
    const labels = {
        'instant': 'Instantáneo (Sin espera)',
        '1m': '1 minuto',
        '5m': '5 minutos (Recomendado)',
        '15m': '15 minutos',
        'manual': 'Solo al cerrar / Manual'
    };
    showNotification(`🔄 Respaldo Espejo: ${labels[value] || value}`, 'info');
};

window.updateMirrorCadence = window.App.updateMirrorCadence;

window.App.updatePayPeriod = (field, value) => {
    if (!state.settings.payPeriod) {
        state.settings.payPeriod = { periodStart: '', periodLength: 15, payDay: '' };
    }
    if (field === 'periodLength') {
        value = parseInt(value, 10);
        if (isNaN(value) || value < 1) value = 15;
    }
    state.settings.payPeriod[field] = value;
    saveApplicationData();
    render();
};

window.App.advancePayPeriod = () => {
    const pp = state.settings.payPeriod;
    if (!pp || !pp.periodStart || !pp.periodLength) {
        showNotification('⚠️ Configura el inicio y duración primero', 'warning');
        return;
    }
    const startDate = new Date(pp.periodStart + 'T00:00:00');
    startDate.setDate(startDate.getDate() + pp.periodLength);
    const newStart = getDateKey(startDate);

    pp.periodStart = newStart;

    // Si hay un payDay, también avanzarlo
    if (pp.payDay) {
        const pd = new Date(pp.payDay + 'T00:00:00');
        pd.setDate(pd.getDate() + pp.periodLength);
        pp.payDay = getDateKey(pd);
    }

    saveApplicationData();
    render();
    showNotification('⏭️ Período de pago avanzado', 'success');
};

window.updatePayPeriod = window.App.updatePayPeriod;
window.advancePayPeriod = window.App.advancePayPeriod;

// Getters/Setters para mantener las variables globales sincronizadas (Migrado a Firebase)
let _autoSyncEnabled = false;

Object.defineProperties(window, {
    isSyncing: {
        get: () => state.syncStatus === 'syncing',
        set: (v) => state.syncStatus = v ? 'syncing' : 'synced'
    },
    autoSyncEnabled: {
        get: () => _autoSyncEnabled,
        set: (v) => _autoSyncEnabled = v
    }
});

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        var r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

// Helper Functions
// Movido a js/modules/utils/DateUtils.js y js/modules/utils/Formatters.js
// - saveScrollPosition / restoreScrollPosition movidas a modules/core/RenderManager.js
//   (importadas arriba) — ahora soportan [data-preserve-scroll] genérico
// - formatCurrency -> Formatters.js
// - DateUtils y funciones de fecha -> DateUtils.js

// Obtener horas configuradas para un día específico
// getDayHours movido a AttendanceUI.js
window.setDayHours = window.App.setDayHours;

// ✅ NUEVO: Configurar horas rápidas para vista semanal
window.App.setQuickWeekHours = function (hours) {
    const h = parseFloat(hours);
    if (isNaN(h) || h < 0.5 || h > 24) { Notification.error('Las horas deben estar entre 0.5 y 24'); return; }
    state.quickWeekHours = h;
    saveApplicationData();
    render();
};
window.setQuickWeekHours = window.App.setQuickWeekHours;

// ✅ NUEVO: Configurar período de perfil
window.App.setProfilePeriod = function (periodType) {
    const today = new Date();
    let startDate, endDate;

    endDate = getDateKey(today);

    if (periodType === '7days') {
        const start = new Date(today);
        start.setDate(today.getDate() - 6);
        startDate = getDateKey(start);
    } else if (periodType === '15days') {
        const start = new Date(today);
        start.setDate(today.getDate() - 14);
        startDate = getDateKey(start);
    } else if (periodType === 'month') {
        const start = new Date(today.getFullYear(), today.getMonth(), 1);
        startDate = getDateKey(start);
    } else if (periodType === 'lastPayment') {
        // Usar período de pago unificado
        const pp = getActivePayrollSettings(state).payPeriod;
        if (pp?.periodStart) {
            startDate = pp.periodStart;
        } else {
            // Fallback a 15 días si no hay período configurado
            const start = new Date(today);
            start.setDate(today.getDate() - 15);
            startDate = getDateKey(start);
            NotificationSystem.info('ℹ️ No hay período configurado. Ve a Ajustes > Calendario para configurarlo.');
        }
    } else {
        return; // Tipo desconocido
    }

    state.employeeProfile.periodStart = startDate;
    state.employeeProfile.periodEnd = endDate;
    state.employeeProfile.activePeriod = periodType;

    // Actualizar pickers por si acaso
    state.employeeProfile.startPickerMonth = parseDate(startDate);
    state.employeeProfile.endPickerMonth = parseDate(endDate);

    render();
    NotificationSystem.success(`📅 Período actualizado: ${periodType === 'lastPayment' ? 'Desde último pago' : periodType}`);
};

// Toggle mostrar/ocultar filtros
window.toggleFilters = function () {
    window.openAttendanceFilterCatalog(state.attendanceFilterCatalog || 'positions');
};

window.openAttendanceFilterCatalog = function (mode) {
    const normalizedMode = mode === 'leaders' ? 'leaders' : 'positions';
    const shouldClose = state.showFilters && state.attendanceFilterCatalog === normalizedMode;
    stateManager.batchSetState(() => {
        state.attendanceFilterCatalog = normalizedMode;
        state.showFilters = !shouldClose;
    });
};

window.closeAttendanceFilterCatalog = function () {
    stateManager.batchSetState(() => {
        state.showFilters = false;
    });
};

// Establecer filtro de posición
window.setPositionFilter = function (positionId) {
    state.filters.position = positionId;
    render();
};

// ⚡ window.addAdvance / window.saveAdvance — moved to the canonical block
// below (~line 2096). Earlier duplicates were dead code (overwritten by the
// second definition). window.editAdvance lives there too now.

window.editAdvance = (index) => {
    if (!state.employeeProfile.editingAdvances) state.employeeProfile.editingAdvances = {};
    state.employeeProfile.editingAdvances[index] = true;
    render();
};

// Establecer filtro de líder
window.setLeaderFilter = function (leaderId) {
    state.filters.leaderId = leaderId;
    render();
};

// Abrir modal de distribución de horas multi-posición
window.openMultiPositionModal = function (employeeId) {
    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return;

    state.selectedEmployee = emp;
    state.modalType = 'multi-position';
    state.showModal = true;
    render();

    // Inicializar totales después de render
    setTimeout(updateTotalsDisplay, 100);
};

// Abrir modal multi-posición desde menú contextual (para vista semana)
// ============================================
// 🎯 CLASE MODALMANAGER (POO)
// ============================================
// ============================================
// 🎯 MODALMANAGER (Inyectado desde módulo)
// ============================================
const modalManager = new ModalManager(state, render, NotificationSystem);

// ============================================
// 💾 CLASE STORAGESERVICE (POO - Persistencia)
// ============================================
// ============================================
// 💾 CLASE STORAGESERVICE (POO - Persistencia)
// ============================================
// Movido a js/modules/services/StorageService.js

// Instancia global
const storageService = new StorageService();

// ============================================
// 📊 CLASE ATTENDANCESERVICE (POO - Lógica de Asistencia)
// ============================================
// Movido a js/modules/services/AttendanceService.js

// Instancia global
// Instancia global
const attendanceService = new AttendanceService(state);
const holidayService = new HolidayService(state);

// 💰 CLASE PAYROLLSERVICE
const payrollService = new PayrollService(state);
const payrollUIRuntime = new ProjectPayrollUIRuntime({ state });

// 📈 CLASE CHARTSERVICE
const chartService = new ChartService(state);
const employeeStatsService = new EmployeeStatsService(state, payrollService, chartService);
const employeeFloatingCard = new EmployeeFloatingCard(employeeStatsService);

// 🛠️ Inicializar SettingsUI
initSettingsUI({
    state,
    icons,
    holidayService,
    payrollRuntime: payrollUIRuntime,
    render,
    get currentUser() { return window.currentUser; },
    get autoSyncEnabled() { return autoSyncEnabled; }
});

// ============================================
// ✅ CLASE VALIDATIONSERVICE (POO - Validaciones)
// ============================================
// Movido a js/modules/services/ValidationService.js

// ============================================
// 🔄 CLASE DATASERVICE (POO - Operaciones de Datos)
// ============================================
// ============================================
// 🔄 CLASE DATASERVICE (POO - Operaciones de Datos)
// ============================================
// Movido a js/modules/services/DataService.js

// Instancia global
const dataService = new DataService(state, storageService, indexedDBService);

// ============================================
// 📅 CLASE DASHBOARDDATEMANAGER (POO - Manejo de fechas del dashboard)
// ============================================
// Movido a js/modules/utils/DateManagers.js

// Instancia global del manejador de fechas del dashboard (Legacy)
const dashboardDateManager = new DashboardDateManager(state, saveApplicationData);

// ============================================
// 🧩 FEATURE MODULES INITIALIZATION
// ============================================

const moduleContext = {
    state,
    services: {
        payroll: payrollService,
        payrollRuntime: payrollUIRuntime,
        attendance: attendanceService,
        storage: storageService,
        data: dataService,
        chart: chartService,
        ensureAttendanceRange
    },
    render,
    saveToLocalStorage: saveApplicationData,
    closeModal: () => {
        state.showModal = false;
        render();
    }
};

// Initialize Modules
EmployeesUI.init(moduleContext);
AnalyticsUI.init(moduleContext);
PayrollUI.init(moduleContext);
SyncUI.initSyncUI(moduleContext);

// Experimental NFC uses local data and a webhook, independently of sign-in.
new NfcIntegration({
    canProceed: () => !isLocalDataWipeInProgress(),
    getScope: () => peekEntityScope(),
    getEmployees: () => (state.employees || []).filter(employee => !employee.deletedAt && entityInScope(employee, peekEntityScope())),
    getCompanyName: () => state.settings?.companyName,
    subscribeScope: callback => projectContext.subscribe(callback),
    subscribeData: callback => eventBus.on('render:complete', callback),
    render: () => render(),
    notify: (message, type) => window.showNotification?.(message, type)
}).mount();
// Device-local voice MVP. Transports audio only; confirmed loans use the
// same registration path as the current account form.
let voicePettyCash;
let voiceReturnEpoch = 0, voiceReturnScope = '';
function invalidateVoiceReturns() {
    const key = JSON.stringify([auth.currentUser?.uid || null, peekEntityScope()]);
    if (key !== voiceReturnScope) { voiceReturnScope = key; voiceReturnEpoch++; window.appHistory?.clearReturns(); }
}
function reserveVoiceReturn(kind, summary = {}, restore = null) {
    invalidateVoiceReturns(); const epoch = voiceReturnEpoch;
    const uid = auth.currentUser?.uid, scope = JSON.stringify(peekEntityScope());
    const valid = () => epoch === voiceReturnEpoch && !!uid && auth.currentUser?.uid === uid && JSON.stringify(peekEntityScope()) === scope
        && !voiceMvp.wiped && !voiceMvp.recording && state.settings?.voiceMvpEnabled === true
        && (restore || !voiceMvp.record?.audio || voiceMvp.record.completedLoanId || voiceMvp.record.requestId === summary.requestId);
    return window.appHistory?.beginReturn({
        view: kind === 'cash' ? { tab: 'pettycash', sub: null } : { tab: 'export', sub: 'ledger' },
        isValid: valid,
        restore: async () => {
            if (!valid()) return;
            try { if (restore) await restore(); else voiceMvp.openReturnMenu({ ...summary, kind }); }
            catch (error) { if (valid()) window.showNotification?.(error.message, 'warning'); }
        }
    });
}
let voiceRetentionUpgradePrompt = null;
const voiceMvp = new VoiceMvpUI({
    beginReturn: reserveVoiceReturn,
    onSettings: initial => window.openVoiceSettings(initial),
    onPettyCash: (record, bridge) => { window.activatePettyCashSync?.(); return voicePettyCash.open(record, bridge); },
    getUser: () => auth.currentUser,
    isEnabled: () => state.settings?.voiceMvpEnabled === true,
    subscribeEnabled: callback => eventBus.on('render:complete', callback),
    getScope: () => peekEntityScope(),
    getEmployees: () => (state.employees || []).filter(employee => entityInScope(employee, peekEntityScope())),
    getPositions: () => (state.positions || []).filter(position => entityInScope(position, peekEntityScope())),
    getEndpoint: () => APP_CONFIG.VOICE_WEBHOOK_URL,
    getSettings: () => state.settings,
    setAudioRetention: days => {
        if (days) commitAutoSaveOption({ name: 'voiceAudioRetentionDays', value: String(days) });
        commitAutoSaveSwitch({ id: 'voiceKeepLoanAudio', checked: days > 0 });
        voiceRetentionUpgradePrompt?.markSeen();
    },
    notify: (message, type) => window.showNotification?.(message, type),
    getLoanDefaults: employee => ({ periods: getAccountPayPeriods(), previousRate: previousVoiceInterest({ loans: (employee?.loans || []).filter(loan => entityInScope(loan, peekEntityScope())) }), usePrevious: state.settings?.voiceUsePreviousInterest === true }),
    subscribeSession: callback => subscribeVoiceSession(auth, () => { invalidateVoiceReturns(); callback(); }),
    subscribeScope: callback => projectContext.subscribe(() => { invalidateVoiceReturns(); callback(); }),
    validateLoan: validateVoiceLoan,
    previewLoan: (employee, draft) => {
        const validation = validateVoiceLoan(draft);
        if (!validation.valid) throw new Error(validation.errors.join('. '));
        const total = voiceLoanTotal({ ...draft, version: 2, refinancings: [], payments: [] });
        const scope = peekEntityScope();
        const current = voiceAccountSummary(employee, scope.enabled ? { projectId: scope.projectId } : {}).balance;
        const installments = draft.installmentMode === 'installments' ? voiceLoanSchedule({ ...draft, count: draft.installmentCount, frequencyWeeks: draft.installmentFrequencyWeeks }) : [];
        return { total, current, projected: roundVoiceMoney(current + total), installments };
    },
    onProfile: employeeId => window.openEmployeeProfile(employeeId),
    onAttendance: employeeId => {
        const uid = auth.currentUser?.uid;
        const project = JSON.stringify(peekEntityScope());
        const proceed = () => openVoiceAttendanceEmployee(employeeId, {
            state, stateManager, render,
            isAllowed: employee => !!uid && auth.currentUser?.uid === uid && JSON.stringify(peekEntityScope()) === project && entityInScope(employee),
            isListed: employee => getFilteredEmployeesForDay().some(item => item.id === employee.id),
            openDetail: id => window.viewAttendanceEmployee(id),
            reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
            notify: (message, type) => window.showNotification?.(message, type)
        });
        if (state.activeTab === 'settings') guardSettingsDraftOnLeave({ onProceed: proceed });
        else proceed();
    },
    onNoteDraft: (employeeId, context) => openVoiceNoteDraft(employeeId, context),
    onPaymentDraft: (employeeId, context) => {
        if (state.loansLedger?.account?.modal || state.loansLedger?.showAddForm) throw Error('Cierra el formulario de préstamos abierto antes de revisar el abono de voz.');
        context.guard();
        selectVoiceLoansEmployee(employeeId); laUseClassicView(false); laSetTab('loans');
        window.openCuentasPorCobrar();
        openVoiceAccountPaymentDraft(employeeId, context);
    },
    onLoans: employeeId => { selectVoiceLoansEmployee(employeeId); window.openCuentasPorCobrar(); },
    onLoan: async (employeeId, draft, context) => {
        if ((state.loansLedger?.account?.modal || state.loansLedger?.showAddForm) && !await context.confirm('Hay otro formulario de préstamos abierto. ¿Registrar el préstamo de voz y cerrar ese formulario?')) return null;
        const loan = await registerNewAccountLoan(employeeId, draft, { period: draft.dueDate, voiceRequestId: context.requestId, canProceed: context.guard, confirmDuplicate: message => context.confirm(message) });
        if (loan) {
            selectVoiceLoansEmployee(employeeId); laUseClassicView(false);
            // Voice may register before the loans screen has initialized its account.
            laSetTab('loans');
            window.openCuentasPorCobrar();
        }
        return loan;
    }
}).mount();
const voiceNameEnrollment = new VoiceNameEnrollmentUI({ ...voiceMvp.adapter, getEndpoint: () => voiceMvp.endpoint() }, { store: voiceMvp.store }).mount();
const voiceSettings = new VoiceSettingsUI({
    ...voiceMvp.adapter,
    getProjectName: () => getHeaderActiveProjectName() || 'Obra actual',
    isDeveloper: () => isDeveloperMode(),
    setPreference: (key, value) => {
        const result = typeof value === 'boolean' ? commitAutoSaveSwitch({ id: key, checked: value }) : commitAutoSaveOption({ name: key, value });
        if (!result.committed) throw Error('La opción de voz no es válida.');
    },
    onTeachName: employeeId => voiceNameEnrollment.open(employeeId),
    onLocalDataChanged: () => voiceMvp.refreshStorageStatus({ force: true }),
    isProcessing: () => !!voiceMvp.processingFlight || !!voiceMvp.queueFlight,
    onResumePending: () => voiceMvp.resumePending(),
    onProcessRecording: async requestId => {
        const identity = voiceMvp.identity();
        const record = await voiceMvp.store.get(identity.uid, requestId);
        voiceMvp.guard(record);
        await voiceMvp.process({ record, background: true });
    },
    onReviewRecording: requestId => { voiceSettings.close(); return voiceMvp.openSaved(requestId); },
    onOpenLoan: employeeId => guardSettingsDraftOnLeave({
        showConfirm: options => voiceSettings.confirm(options.title, options.message, async generation => {
            voiceSettings.guard(generation); options.onConfirm();
        }, options.confirmText),
        onProceed: () => {
            const snapshot = { recordId: voiceSettings.recordId, recordFilter: voiceSettings.recordFilter };
            const navigation = reserveVoiceReturn('loans', {}, () => voiceSettings.resumeNavigation(snapshot));
            try { voiceSettings.close(); voiceMvp.adapter.onLoans(employeeId); navigation?.commit(); }
            catch (error) { navigation?.cancel(); throw error; }
        }
    })
}, { store: voiceMvp.store }).mount();
voiceNameEnrollment.dialog.addEventListener('close', () => { if (voiceSettings.dialog.open) voiceSettings.run(() => voiceSettings.refresh()); });
voicePettyCash = new VoicePettyCashUI({
    ...voiceMvp.adapter,
    getContext: pettyCashVoiceContext,
    preparePhoto: prepareReceiptCapture,
    scan: scanPettyCashDraftReceipt,
    discard: discardPettyCashVoiceDraft,
    save: (draft, context) => savePettyCashMovementDraft(draft, {
        amount: draft.amount, date: draft.date,
        description: [draft.concept, draft.note ? `Nota: ${draft.note}` : ''].filter(Boolean).join('\n'),
        paidTo: draft.paidTo, category: draft.category, hasReceipt: draft.hasReceipt
    }, { periodId: draft.periodId, voiceRequestId: context.requestId, canProceed: context.guard }),
    onSaved: openPettyCashVoiceMovement,
    onClose: () => { if (state.activeTab !== 'pettycash') window.schedulePettyCashIdleStop?.(); }
}).mount();

window.playVoiceLoanAudio = (employeeId, requestId) => voiceMvp.run(() => voiceMvp.playLoanAudio(employeeId, requestId));
window.openVoiceSettings = (initial = 'home') => voiceSettings.run(() => voiceSettings.open(typeof initial === 'string' ? initial : 'home'));
window.openVoiceAudioStorage = () => voiceSettings.run(() => voiceSettings.open('recordings'));

// Barra inferior de 5 posiciones (prueba): su botón central dicta con la misma Voz
// (mantener pulsado) y abre la captura rápida (foto de factura, buscar).
// Solo con la barra nueva activa (prueba en Configuración → Tests) un cambio
// de conexión o de permiso de micrófono cambia lo que se dibuja.
const renderIfNewBottomNav = () => { if (state.settings?.newBottomNav === true) render(); };
const isMicDenied = watchMicPermission({ onChange: renderIfNewBottomNav });
initBottomNav({
    getState: () => state,
    voice: voiceMvp,
    pettyCash: {
        canCapture: canCapturePettyCashReceipt,
        activateSync: () => window.activatePettyCashSync?.(),
        catalogStatus: () => window.getPettyCashCatalogState?.()?.status || 'empty',
        useInAppCamera: () => state.settings?.newReceiptCamera === true,
        openCamera: openReceiptCamera
    },
    notify: (message, type) => window.showNotification?.(message, type),
    refresh: renderIfNewBottomNav
});


// Expose Modules to Window (for HTML onclick handlers)
window.EmployeesUI = EmployeesUI;
window.AnalyticsUI = AnalyticsUI;
window.SyncUI = SyncUI;
window.PayrollUI = PayrollUI;

// Map Global Functions for Legacy Compatibility (Employees)
window.changeEmployeeViewMode = EmployeesUI.changeEmployeeViewMode;

// ═══ Handlers para Día Seleccionado (Festivos y Horas Base se manejan en AttendanceHandlers.js) ═══

window.setEmployeeStatusFilter = EmployeesUI.setEmployeeStatusFilter;
window.setEmployeeSearchFilter = EmployeesUI.setEmployeeSearchFilter;
window.setEmployeePositionFilter = EmployeesUI.setEmployeePositionFilter;
window.setEmployeeLeaderFilter = EmployeesUI.setEmployeeLeaderFilter;
window.toggleEmployeePositionFilter = EmployeesUI.toggleEmployeePositionFilter;
window.toggleEmployeeLeaderFilter = EmployeesUI.toggleEmployeeLeaderFilter;
window.filterEmployeeFilterOptions = EmployeesUI.filterEmployeeFilterOptions;
window.setEmployeeFilterMenuOpen = EmployeesUI.setEmployeeFilterMenuOpen;
window.resetEmployeeFilters = EmployeesUI.resetEmployeeFilters;
window.openEmployeeForm = EmployeesUI.openEmployeeForm;
window.openEmployeeEditor = EmployeesUI.openEmployeeEditor;
window.setEmployeeSalaryView = EmployeesUI.setEmployeeSalaryView;
window.openLeaderForm = EmployeesUI.openLeaderForm;
window.saveEmployee = EmployeesUI.saveEmployee;
window.saveLeader = EmployeesUI.saveLeader;
window.toggleEmployeeStatus = EmployeesUI.toggleEmployeeStatus;
window.deleteEmployeeHandler = EmployeesUI.deleteEmployeeHandler;
window.toggleLeaderStatus = EmployeesUI.toggleLeaderStatus;
window.toggleLeaderEmployees = EmployeesUI.toggleLeaderEmployees;
window.setLeaderSortBy = EmployeesUI.setLeaderSortBy;
window.setPositionStatusFilter = EmployeesUI.setPositionStatusFilter;
window.setPositionSearchFilter = EmployeesUI.setPositionSearchFilter;
window.setPositionLeaderFilter = EmployeesUI.setPositionLeaderFilter;
window.setPositionSortBy = EmployeesUI.setPositionSortBy;
window.openPositionForm = EmployeesUI.openPositionForm;
window.savePosition = EmployeesUI.savePosition;
window.togglePositionStatus = EmployeesUI.togglePositionStatus;
window.deletePosition = EmployeesUI.deletePosition;
window.deletePosition = EmployeesUI.deletePosition;
window.openEmployeeProfile = EmployeesUI.openEmployeeProfile;

// ============================================
// 📅 REFACTORIZACIÓN POO - Clase base para manejadores de fecha
// ============================================
// Movido a js/modules/utils/DateManagers.js

// ============================================
// 📅 Clases específicas heredando de DateRangeManager
// ============================================
// Movido a js/modules/utils/DateManagers.js

// ✅ Reemplazar instancias con versiones optimizadas
const dashboardDateManagerV2 = new DashboardDateManagerV2(state, saveApplicationData);
const employeeReportDateManagerV2 = new EmployeeReportDateManagerV2(state, saveApplicationData);

// ============================================
// 📅 CLASE EMPLOYEEREPORTDATEMANAGER (POO - Manejo de fechas del reporte de empleados)
// ============================================
// Movido a js/modules/utils/DateManagers.js

// Instancia global del manejador de fechas del reporte de empleados (Legacy)
const employeeReportDateManager = new EmployeeReportDateManager(state, saveApplicationData);



// Core State and Services moved to modules (AppState.js, FileService.js)

// ============================================
// 💾 CLASE CACHESERVICE (POO - Caché inteligente)
// ============================================
// Cache management moved to AppState.js / Services

// ============================================
// 💾 CLASE MEMOCACHE (POO - Caché de resultados para optimización)
// ============================================
// Movido a js/modules/utils/MemoCache.js

// Instancia global de cache (importada)









// ============================================
// 📜 VIRTUALSCROLLCOMPONENT (Importado)
// ============================================
// Clase manejada por el módulo js/modules/components/VirtualScroll.js

// ============================================
// 📱 INSTALLPROMPTMANAGER (Inyectado)
// ============================================
const installPrompt = new InstallPromptManager(eventBus, NotificationSystem, debug, render);

// ============================================
// 📤 EXPORTSERVICE (Inyectado)
// ============================================
const exportService = new ExportService(indexedDBService, NotificationSystem, debug);

// ============================================
// FUNCIONES DE COMPATIBILIDAD (usan el manager)
// ============================================
window.openMultiPositionModalFromContext = function () {
    modalManager.openFromContext();
};

// Agregar posición al modal
window.addPositionHours = function () {
    const emp = state.selectedEmployee;
    if (!emp) return;

    const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
    let att = state.attendance[key] || {};

    // Inicializar positionHours si no existe
    if (!att.positionHours) {
        att.positionHours = [];
    }

    // Encontrar posición no usada
    const usedPositions = att.positionHours.map(ph => ph.positionId);
    const availablePosition = emp.positions.find(pid => !usedPositions.includes(pid));

    if (availablePosition) {
        att.positionHours.push({
            positionId: availablePosition,
            hours: 0,
            overtimeHours: 0
        });

        // Fase 1 (U1b): estampado por el choke point en vez de mutar updatedAt a mano.
        state.attendance[key] = { ...stampAttendanceWrite(att), _isDirty: true };
        render();

        // Actualizar totales después de render
        setTimeout(updateTotalsDisplay, 100);
    }
};

// Remover posición del modal
// Actualizar horas de una posición específica
window.updatePositionHours = function (index, field, value) {
    const emp = state.selectedEmployee;
    if (!emp) return;

    const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
    const att = state.attendance[key];

    if (att && att.positionHours && att.positionHours[index]) {
        att.positionHours[index][field] = parseFloat(value) || 0;
        att._isDirty = true;
        att.updatedAt = Date.now();

        // Actualizar totales visuales
        updateTotalsDisplay();
    }
};

// Actualizar display de totales en tiempo real
window.updateTotalsDisplay = function () {
    const emp = state.selectedEmployee;
    if (!emp) return;

    const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
    const att = state.attendance[key];

    if (att && att.positionHours && att.positionHours.length > 0) {
        const totalH = att.positionHours.reduce((sum, ph) => sum + (parseFloat(ph.hours) || 0), 0);
        const totalO = att.positionHours.reduce((sum, ph) => sum + (parseFloat(ph.overtimeHours) || 0), 0);

        const displayH = document.getElementById('totalHoursDisplay');
        const displayO = document.getElementById('totalOvertimeDisplay');

        if (displayH) displayH.textContent = totalH + 'h';
        if (displayO) displayO.textContent = totalO + 'h';
    }
};

// Guardar distribución multi-posición
window.saveMultiPosition = function () {
    const emp = state.selectedEmployee;
    if (!emp) return;

    const dateKey = getDateKey(state.selectedDate);

    // ─── SNAPSHOT antes de mutar (para undo) ───
    const mpKey = `${emp.id}-${getDateKey(state.selectedDate)}`;
    const previousMpAtt = state.attendance[mpKey]
        ? { ...state.attendance[mpKey], positionHours: [...(state.attendance[mpKey].positionHours || [])] }
        : null;

    const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
    let att = state.attendance[key] || {
        employeeId: emp.id,
        date: getDateKey(state.selectedDate),
        present: true,
        multiPosition: false,
        positionHours: []
    };

    // Guardar notas
    att.notes = notesInput ? notesInput.value.trim() : '';

    // Si usa distribución multi-posición
    if (att.positionHours && att.positionHours.length > 0) {
        // Calcular totales
        const totalHours = att.positionHours.reduce((sum, ph) => sum + (parseFloat(ph.hours) || 0), 0);
        const totalOvertime = att.positionHours.reduce((sum, ph) => sum + (parseFloat(ph.overtimeHours) || 0), 0);

        if (totalHours === 0) {
            Notification.error('Debes asignar al menos 1 hora');
            return;
        }

        // Actualizar registro
        att.multiPosition = att.positionHours.length > 1;
        att.hoursWorked = totalHours;
        att.overtimeHours = totalOvertime;
        att.present = true; // ✅ Garantizar marcado como presente

        // Si solo hay una posición, usar selectedPosition
        if (att.positionHours.length === 1) {
            att.selectedPosition = att.positionHours[0].positionId;
            att.multiPosition = false;
        }
    } else {
        // Modo simple (sin distribución)
        const hours = parseFloat(simpleHoursInput?.value) || 0;
        const overtime = parseFloat(simpleOvertimeInput?.value) || 0;

        if (hours === 0) {
            Notification.error('Debes asignar al menos 1 hora');
            return;
        }

        att.hoursWorked = hours;
        att.overtimeHours = overtime;
        att.present = true; // ✅ FIX: Garantizar que esté presente en modo simple para que cuente en estadísticas
        att.multiPosition = false;
        att.selectedPosition = emp.positions?.[0] || null;
        att.positionHours = [];
    }

    // Guardar en state
    att.updatedAt = Date.now();
    // Spread {...att} → referencia nueva. Antes esto alcanzaba para que el Proxy
    // reconstruyera el índice; tras Paso 4 la coherencia es explícita (abajo).
    // NO se batchea a propósito (a diferencia de los otros handlers de Paso 5): este no
    // llama render() explícito → el set-trap del proxy ya colapsa a 1 repintado por dedup,
    // y la coherencia corre síncrona acá, antes del render diferido (rAF) → statsCache fresco.
    state.attendance[key] = stampAttendanceWrite(att); // U1b: choke point
    invalidateEmployeeStats(emp.id);
    buildAttendanceIndex(dateKey);

    // ─── Registrar Undo: restaurar estado previo de multi-posición ───
    UndoManager.push(
        previousMpAtt,
        `Multi-posición de ${emp.name}`,
        () => {
            if (previousMpAtt) {
                state.attendance[mpKey] = stampAttendanceWrite(previousMpAtt); // U1b: el undo es una mutación de ahora
            } else {
                state.attendance[mpKey] = tombstoneAttendanceWrite(state.attendance[mpKey]);
            }
            invalidateEmployeeStats(emp.id);
            buildAttendanceIndex(dateKey);
        }
    );

    // ✅ Sincronizar con la base de datos (Zonal Sync)
    saveApplicationData({ dateKey: getDateKey(state.selectedDate) });

    closeModal();
};

// Eliminar asistencia actual
window.deleteCurrentAttendance = function () {
    const emp = state.selectedEmployee;
    if (!emp) return;

    // dateKey capturado una vez: estable para la closure de undo (si el usuario
    // navega a otra fecha antes de deshacer, debe reconstruirse ESTE día, no el actual).
    const dateKey = getDateKey(state.selectedDate);
    const key = `${emp.id}-${dateKey}`;

    // ─── SNAPSHOT antes de eliminar ───
    const previousAtt = state.attendance[key]
        ? { ...state.attendance[key], positionHours: [...(state.attendance[key].positionHours || [])] }
        : null;

    // Eliminar directamente — sin confirm(). El botón Deshacer es el safety net.
    // ⚡ Fase 4 Paso 5: el delete + la coherencia van en un batch → 1 repintado (antes:
    // el del delete-trap + el manual del final). La coherencia (financiera) va DENTRO
    // del batch para que el repintado del cierre lea statsCache ya fresco.
    stateManager.batchSetState(() => {
        state.attendance[key] = tombstoneAttendanceWrite(state.attendance[key]);
        invalidateEmployeeStats(emp.id);
        buildAttendanceIndex(dateKey);
    });

    // ─── Registrar Undo (la restauración también mantiene coherencia) ───
    UndoManager.push(
        previousAtt,
        `Eliminación de ${emp.name}`,
        () => {
            if (previousAtt) state.attendance[key] = stampAttendanceWrite(previousAtt); // U1b
            invalidateEmployeeStats(emp.id);
            buildAttendanceIndex(dateKey);
        }
    );

    // El repintado lo agenda batchSetState al cerrar; se elimina la llamada manual
    // que duplicaba el repintado (concern de render, no de datos).
    saveApplicationData({ dateKey });
    closeModal();
};

// Remover posición del modal
window.removePositionHours = async function (index) {
    const emp = state.selectedEmployee;
    if (!emp) return;

    const dateKey = getDateKey(state.selectedDate);
    const key = `${emp.id}-${dateKey}`;
    const att = state.attendance[key];

    if (att && att.positionHours) {
        // Quitar una posición NO toca att.hoursWorked (las stats mensuales suman
        // hoursWorked, no positionHours) → sin coherencia salvo que se borre el registro.
        att.positionHours.splice(index, 1);

        // Si no quedan posiciones, eliminar toda la asistencia
        if (att.positionHours.length === 0) {
            const confirmDelete = await Modal.confirm({
                title: 'Eliminar asistencia',
                message: 'No quedan posiciones asignadas. ¿Eliminar la asistencia completa?',
                confirmText: 'Eliminar',
                cancelText: 'Cancelar',
                type: 'danger'
            });
            if (confirmDelete) {
                state.attendance[key] = tombstoneAttendanceWrite(att);
                invalidateEmployeeStats(emp.id);
                buildAttendanceIndex(dateKey);
                saveApplicationData({ dateKey }); // GAP encontrado en el mapeo: esta rama nunca guardaba (el commit normal pasa por saveMultiPosition, que acá no corre) — sin esto el tombstone no sube a la nube
                closeModal();
                render();
                return;
            }
        }

        render();

        // Actualizar totales
        setTimeout(updateTotalsDisplay, 100);
    }
};

// ========================================
// LOCALSTORAGE - PERSISTENCIA DE DATOS
// ========================================

// ⚡ SINCRONIZACIÓN DEBUNCED PARA FIREBASE (Mirror Sync) - MOVIDO A PersistenceService.js
/*
const syncFirebaseMirrorDebounced = (function() {
    let timeout;
    return function(state) {
        clearTimeout(timeout);
        timeout = setTimeout(async () => {
            if (window.currentUser && !window._isApplyingRemoteData) {
                try {
                    await FirebaseService.saveFullState(state);
                } catch (e) {
                    console.error('⚠️ Error en sincronización debounced:', e);
                }
            }
        }, 2000); // 2 segundos de espera
    };
})();
*/

// MOVIDO A PersistenceService.js
/*
async function saveToIndexedDB(options = {}) {
    try {
        await indexedDBService.saveState(state, options);
        debug.log('💾 Datos guardados en IndexedDB');
        return true;
    } catch (error) {
        debug.error('❌ Error guardando en IndexedDB:', error);
        throw error;
    }
}
*/

// MOVIDO A PersistenceService.js
/*
async function saveApplicationData(options = {}) {
    if (window._isSavingData) return;
    window._isSavingData = true;

    if (!state.isDataLoaded) {
        console.warn('⚠️ Intento de guardado ignorado: los datos aún no se han cargado completamente.');
        window._isSavingData = false;
        return;
    }
    debug.log('🔵 saveApplicationData() iniciado', options.dateKey ? `para fecha: ${options.dateKey}` : '');

    // ☁️ Sincronización con Firebase (Fase 3 - Granular & Mirror Sync)
    // 🛡️ GUARD: Si estamos aplicando datos remotos, NO re-subir a Firebase (evita loop infinito)
    if (window.currentUser && !window._isApplyingRemoteData) {
        // 1. Sincronización Granular (solo si se especifica una fecha)
        if (options.dateKey) {
            const dayRecords = {};
            const suffix = `-${options.dateKey}`;
            Object.entries(state.attendance).forEach(([key, record]) => {
                if (key.endsWith(suffix)) {
                    dayRecords[key] = record;
                }
            });
            FirebaseService.saveDailyAttendance(options.dateKey, dayRecords).catch(e => 
                console.error(`⚠️ Error en sync granular (${options.dateKey}):`, e)
            );
        }

        // 2. Sincronización Espejo (Full State) - DEBOUCED
        syncFirebaseMirrorDebounced(state);

        // Lógica de Backup Automático (Snapshots)
        const freq = state.settings.backupFrequency || 'none';
        if (freq !== 'none') {
            const now = Date.now();
            const lastBackup = state.settings.lastSnapshotTimestamp || 0;
            const intervals = {
                daily: 24 * 60 * 60 * 1000,
                weekly: 7 * 24 * 60 * 60 * 1000,
                monthly: 30 * 24 * 60 * 60 * 1000
            };

            if (now - lastBackup > (intervals[freq] || Infinity)) {
                FirebaseService.createSnapshot(state, 'auto', 'daily-auto').then(() => {
                    state.settings.lastSnapshotTimestamp = now;
                    // No llamamos a saveApplicationData aquí para evitar bucles,
                    // se guardará en el siguiente paso de IndexedDB.
                }).catch(e => console.error('Error en backup automático:', e));
            }
        }
    }

    if (state.useIndexedDB) {
        debug.log('💾 Guardando en IndexedDB...');
        try {
            await saveToIndexedDB(options);
        } catch (error) {
            console.error('❌ Error guardando en IndexedDB:', error);
            
            // 🛰️ Manejo de conflictos de sincronización (ConstraintError)
            if (error.name === 'ConstraintError' || error.message.includes('ConstraintError')) {
                console.warn('⚡ Conflicto de integridad detectado. Abriendo gestor de conflictos...');
                new SyncConflictModal({
                    error: error.message,
                    onResolved: (type) => {
                        debug.log(`✅ Conflicto resuelto via: ${type}`);
                        showNotification('✅ Sincronización re-establecida', 'success');
                        render();
                    }
                }).open();
            } else {
                // Fallback a localStorage si dataService existe
                if (typeof dataService !== 'undefined') {
                    dataService.saveAll();
                }
                showNotification('❌ Error al guardar datos localmente', 'error');
            }
        }
    } else {
        // ✅ Usar DataService POO (localStorage)
        if (typeof dataService !== 'undefined') {
            dataService.saveAll();
        }
    }

    // 🔄 Auto-backup para Canvas de Claude (localStorage no persiste)
    if (state.autoBackupEnabled) {
        createAutoBackup();
    }

    // ⚡ Invalidar caché al guardar datos
    if (typeof cacheService !== 'undefined') {
        cacheService.invalidate('.*');
    }

    // 📡 Emitir evento de guardado
    eventBus.emit('data:saved', {
        timestamp: Date.now()
    });

    window._isSavingData = false;
}
*/

/**
 * 🔄 REGENERACIÓN DE IDs PARA CLONADO
 * Genera nuevos UUIDs para todos los datos locales para poder 
 * subirlos a una cuenta nueva de Supabase sin conflictos de Primary Key.
 */
// MOVIDO A PersistenceService.js
/*
async function prepareDataForNewAccount() {
    ...
}
*/

// MOVIDO A PersistenceService.js
/*
function createAutoBackup() {
    ...
}
*/

// MOVIDO A PersistenceService.js
/*
function restoreAutoBackup() {
    ...
}
*/

// MOVIDO A PersistenceService.js
/*
async function loadFromIndexedDB() {
    ...
}
*/

// MOVIDO A PersistenceService.js
/*
async function loadApplicationData() {
    ...
}
*/

// MOVIDO A PersistenceService.js
/*
function validateDataIntegrity() {
    ...
}
*/

// Alias para compatibilidad - MOVIDO A PersistenceService.js
// window.loadFromLocalStorage = loadApplicationData;


function clearAllData() {
    // Usar el nuevo sistema robusto de DataService
    dataService.reset();
}

// Funciones globales de utilidad
window.clearData = clearAllData;


function getWeekOfMonth(date) {
    const d = new Date(date);
    const firstDayOfMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    const firstSunday = new Date(firstDayOfMonth);
    const dayOfWeek = firstDayOfMonth.getDay();
    firstSunday.setDate(firstDayOfMonth.getDate() - dayOfWeek);

    const weekDates = getWeekDates(d);
    const sunday = weekDates[0];

    const diffTime = sunday.getTime() - firstSunday.getTime();
    const diffWeeks = Math.floor(diffTime / (7 * 24 * 60 * 60 * 1000));
    const weekNumber = diffWeeks + 1;

    return weekNumber;
}

function getWeekRangeText(date) {
    const weekDates = getWeekDates(date);
    const firstDay = weekDates[0];
    const lastDay = weekDates[6];

    const monthNames = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

    const firstMonth = monthNames[firstDay.getMonth()];
    const lastMonth = monthNames[lastDay.getMonth()];
    const year = lastDay.getFullYear();

    // Si la semana está en el mismo mes
    if (firstDay.getMonth() === lastDay.getMonth()) {
        const weekNum = getWeekOfMonth(date);
        const weekText = weekNum === 1 ? 'Primera' :
            weekNum === 2 ? 'Segunda' :
                weekNum === 3 ? 'Tercera' :
                    weekNum === 4 ? 'Cuarta' :
                        weekNum === 5 ? 'Quinta' :
                            `${weekNum}ª`;
        return `${weekText} semana de ${firstMonth} ${year}`;
    } else {
        // Si la semana cruza meses
        return `${firstDay.getDate()} ${firstMonth} - ${lastDay.getDate()} ${lastMonth} ${year}`;
    }
}

// ========================================
// FUNCIONES DE CÁLCULO DE SUELDO
// ========================================


// getCheckColor ha sido migrado a AttendanceUI.js para mejor modularidad

function getWeekDates(date) {
    return DateUtils.getWeekDates(date);
}
// ⚡ Versión original (sin caché)
// Statistics calculation moved to AppState.js

// ⚡ NUEVO: Calcular nómina completa de un empleado en un período

// getDaysInMonth moved to js/modules/utils/DateUtils.js


// Event Handlers
window.changeTab = (tab) => {
    // Ajustes: los inputs validados son borrador del DOM (ver convención en
    // SettingsUI.js). Salir de la pestaña re-renderiza y pisa el draft — con
    // draft sucio se pregunta antes; la navegación queda diferida al confirm.
    if (state.activeTab === 'settings' && tab !== 'settings') {
        // Sin draft (o sin confirm disponible) onProceed navega en el acto;
        // con draft sucio la navegación queda diferida al onConfirm del modal.
        guardSettingsDraftOnLeave({ onProceed: () => _doChangeTab(tab) });
        return;
    }
    _doChangeTab(tab);
};

function _doChangeTab(tab) {
    window.showLoader?.(true);

    setTimeout(() => {
        const prevTab = state.activeTab;
        state.activeTab = tab;
        render();

        // Liberar bloqueo tras el renderizado inicial de pestaña
        window._isNavigating = false;
        window.hideLoader?.();

        if (tab === 'pettycash') {
            window.activatePettyCashSync?.();
        } else if (prevTab === 'pettycash') {
            window.schedulePettyCashIdleStop?.();
        }

        // Si se abre settings y está usando IndexedDB, actualizar estadísticas
        if (tab === 'settings' && state.useIndexedDB) {
            setTimeout(() => {
                updateIndexedDBStats();
            }, 100);
        }

        // Si se abre settings, actualizar estado del botón de instalación PWA
        if (tab === 'settings') {
            setTimeout(() => {
                updateInstallPWAButton();
            }, 100);
        }
    });
};

// ⚡ NUEVO: Cambiar pestaña de configuración (Asíncrono para Snapshots)
window.changeSettingsTab = async (tab) => {
    state.settingsActiveTab = tab;
    render();

    // Fase 4: Si entramos en la pestaña de datos, cargar snapshots de la nube
    if (tab === 'data' && window.currentUser) {
        try {
            state.isLoadingSnapshots = true;
            render();

            const snaps = await FirebaseService.listSnapshots();
            state.snapshots = snaps;

            state.isLoadingSnapshots = false;
            render();
        } catch (e) {
            console.error('Error cargando snapshots:', e);
            state.isLoadingSnapshots = false;
            render();
        }
    }
};

// ⚡ Restaurar Snapshot desde Firebase
// Flujo (Snapshot UX B):
//   1. Descargar el snapshot.
//   2. Mostrar modal de diff (qué cambia, qué se perdería).
//   3. Si confirma: crear snapshot "pre-restore" del estado actual (red de
//      seguridad) y luego aplicar.
window.restoreSnapshot = async (snapshotId) => {
    if (!window.currentUser) return;
    const confirmedContext=captureCloudOperationContext();
    if(!isCloudOperationContextCurrent(confirmedContext)||isCloudDownloadStale()){showNotification('Termina la descarga local y verifica tu cuenta antes de restaurar una versión.','warning');return;}

    let snapshot;
    try {
        Notification.info('⏳ Cargando snapshot para comparar...', 0);
        snapshot = await FirebaseService.getSnapshot(snapshotId);
        if(!isCloudOperationContextCurrent(confirmedContext))throw new Error('Cambió la cuenta durante la lectura');
        Notification.clearAll();
    } catch (e) {
        Notification.clearAll();
        console.error('Error descargando snapshot:', e);
        logError(e, 'cargar el snapshot');
        Notification.error('❌ No se pudo cargar el snapshot: ' + translateError(e, { fallbackContext: 'cargar el snapshot' }));
        return;
    }

    if (!snapshot || !snapshot.state) {
        Notification.error('❌ El snapshot está vacío o corrupto');
        return;
    }

    // Mostrar modal de comparación. La restauración real ocurre en onRestore.
    SnapshotDiffModal.show(snapshot.state, state, {
        snapshotMeta: snapshot.metadata || {},
        onRestore: async () => {
            const coordinated=await runSnapshotRestoreOperation(confirmedContext,snapshotId,async assertCurrent=>{
            // 🛡️ Pausar la DESCARGA durante toda la restauración (incidente
            // 2026-07-11): LiveSync reemplaza los catálogos ENTEROS con la
            // lista de la nube, y un eco a mitad de aplicación pisaría lo
            // restaurado. Se respeta una pausa manual previa del usuario.
            const _wasDownloadPaused = isDownloadPaused();
            if (!_wasDownloadPaused) {
                // Marcador ANTES de pausar: si la pestaña muere a mitad de la
                // restauración, healOrphanedRestorePause() reanuda al arrancar.
                markRestoreDownloadPause();
                pauseCloudDownload('restauración de snapshot en curso');
            }
            try {
                state.isLoadingSnapshots = true;
                render();
                Notification.info('🛟 Creando red de seguridad...', 0);

                // 1. Snapshot de seguridad ANTES de aplicar el cambio.
                try {
                    assertCurrent();
                    await FirebaseService.createSnapshot(state, 'pre-restore', 'pre-restore',{expectedIdentity:confirmedContext.auth});
                    assertCurrent();
                } catch (snapErr) {
                    // Honestidad (incidente 2026-07-11): esto fallaba en
                    // silencio mientras la UI decía "Creando red de
                    // seguridad..." — el usuario restauraba creyendo que
                    // tenía un punto de retorno que nunca existió (los
                    // estados >800KB van a Storage, que puede fallar por
                    // CORS/bucket). Se pregunta; abortar no pierde nada.
                    console.warn('⚠️ No se pudo crear el snapshot pre-restore:', snapErr);
                    Notification.clearAll();
                    assertCurrent();
                    const proceedWithoutNet = await Modal.confirm({
                        title: '⚠️ Sin red de seguridad',
                        message: 'No se pudo crear el punto de restauración previo (respaldo de seguridad). ' +
                            'Si continúas y el resultado no es el esperado, NO habrá copia del estado actual para volver atrás. ' +
                            '¿Restaurar de todas formas?',
                        confirmText: 'Restaurar sin respaldo',
                        cancelText: 'Cancelar',
                        type: 'danger'
                    });
                    assertCurrent();
                    if (!proceedWithoutNet) {
                        stateManager.batchSetState(() => {
                            state.isLoadingSnapshots = false;
                        });
                        render();
                        return;
                    }
                }

                Notification.clearAll();
                Notification.info('⏳ Restaurando sistema...', 0);

                // 2. Aplicar datos al estado global, RE-ESTAMPADOS con `now`
                // (incidente 2026-07-11): con el portero por-registro, un
                // snapshot aplicado con sus estampas viejas pierde todos los
                // merges contra la nube "más nueva", el watermark lo filtra y
                // nunca sube, y el limpiador de integridad termina vaciando
                // las posiciones de los empleados y propagando el borrado.
                // Restaurar significa "quiero ESTE estado": debe GANAR.
                // R2-3 (Judgment Day F0.5 ronda 2): también leaders — el único
                // flujo de restauración vivo nunca los leía. Y reinstanciar
                // las clases: los objetos planos del snapshot rompen los
                // métodos de Employee/Position/Leader en el resto de la app.
                assertCurrent();
                // H-05 A5: sanitize legacy snapshot ingress before prepare
                if (snapshot.state && typeof snapshot.state === 'object') sanitizeExportConfig(snapshot.state);
                const prepared = prepareRestoredState(snapshot.state);
                state.employees = prepared.employees.map(e => new Employee(e));
                state.positions = prepared.positions.map(p => new Position(p));
                state.leaders = prepared.leaders.map(l => new Leader(l));
                state.attendance = prepared.attendance;

                // Mezclar settings con precaución (mantener flags de sesión si existen)
                if (snapshot.state.settings) {
                    // Un backup viejo no debe DEGRADAR el esquema (Judgment
                    // Day, juez B): schemaVersion < 3 apaga la escritura
                    // per-doc de puestos/líderes (isMigratedGranular) y vuelca
                    // los catálogos inline al doc espejo, desincronizando a
                    // los dispositivos ya migrados. Gana el MAYOR.
                    const _liveSchemaVersion = Number(state.settings?.schemaVersion) || 0;
                    stateManager.batchSetState(() => {
                        state.settings = { ...state.settings, ...snapshot.state.settings };
                        const _maxSchemaVersion = Math.max(_liveSchemaVersion, Number(state.settings.schemaVersion) || 0);
                        if (_maxSchemaVersion > 0) state.settings.schemaVersion = _maxSchemaVersion;
                    });
                }

                // Reemplazo total del dataset → coherencia explícita antes del render().
                invalidateAllStats();
                buildAttendanceIndex();

                // 3. Persistencia: el roster completo debe RE-SUBIR. Olvidar
                // los watermarks de entidades (si no, filterChanged() filtra
                // el roster restaurado) y subir la asistencia por fechas
                // explícitas (el espejo la EXCLUYE — sin dateKeys no viaja).
                FirebaseService.resetEntityUploadTrackers();
                // awaitOutboxEnqueue: sin esto las encoladas son fire-and-forget
                // y el sondeo de abajo puede ver el outbox "vacío" antes de que
                // se escriban (Judgment Day: drenado en falso).
                const saved=await saveApplicationData({ immediate: true, dateKeys: prepared.dateKeys, awaitOutboxEnqueue: true });
                assertCurrent();
                if(!saved?.localOk)throw new Error('No se pudo confirmar el guardado local de la versión');

                // 4. Drenar el outbox HASTA VACIARLO antes de reanudar la
                // descarga, para que la nube ya tenga el estado restaurado
                // cuando LiveSync vuelva a aplicar sus listas. Un flush suelto
                // no alcanza: el mutex de MainSyncStore lo vuelve no-op si el
                // drenado interno del guardado está en vuelo. Si no se vacía
                // (offline/cuota), el outbox es durable y reintenta solo — se
                // AVISA en vez de mentir con un éxito pleno.
                const _drained = saved.cloudRequested&&!isSyncPaused()&&await drainMainSyncOutboxUntilEmpty({ maxAttempts: 24, delayMs: 500 });
                assertCurrent();

                Notification.clearAll();
                if (_drained && saved.queuedOffline!==false && !readCloudOperationRecovery(auth.currentUser?.uid)) {
                    Notification.success('✅ Sistema restaurado con éxito', 5000);
                } else if (SYNC_PAUSE_ENABLED && isSyncPaused()) {
                    // Con la subida pausada el flush no corre nunca: sin este
                    // aviso el usuario cree que la nube ya tiene la
                    // restauración y no es cierto (Judgment Day, juez A).
                    Notification.warning(
                        '⚠️ Sistema restaurado LOCALMENTE. La subida a la nube está PAUSADA en este dispositivo — reanudala en Ajustes para que la restauración llegue a la nube.',
                        10000
                    );
                } else {
                    Notification.warning(
                        '⚠️ Sistema restaurado LOCALMENTE. La subida a la nube quedó pendiente y se reintentará sola — no uses "Descargar de la nube" hasta que suba.',
                        10000
                    );
                }
                state.isLoadingSnapshots = false;
                render();
            } catch (e) {
                console.error('Error fatal en restauración:', e);
                logError(e, 'restaurar el sistema');
                Notification.clearAll();
                Notification.error('❌ Error al restaurar: ' + translateError(e, { fallbackContext: 'restaurar el sistema' }));
                state.isLoadingSnapshots = false;
                render();
            } finally {
                if (!_wasDownloadPaused && isCloudOperationContextCurrent(confirmedContext)) {
                    resumeCloudDownload();
                    clearRestoreDownloadPause();
                }
            }
            });
            if(!coordinated.ok)showNotification('No se pudo confirmar la restauración. Revisa la cuenta y las operaciones pendientes antes de repetirla.','warning',10000);
        }
    });
};


async function _ensureSelectedAttendanceRange() {
    const selected = getDateKey(state.selectedDate);
    const days = state.viewMode === 'week' ? getPeriodViewDates(selected).dates : [selected];
    const detailStart = usesAttendanceDetailPanel(window.innerWidth)
        ? resolveAttendanceDetailRange(getActivePayrollSettings(state).payPeriod, selected).periodStart
        : selected;
    const startDate = days[0] < detailStart ? days[0] : detailStart;
    const endDate = days[days.length - 1];
    const [cachedStart, cachedEnd] = String(state._currentSubRange || '').split('_');
    if (cachedStart && startDate >= cachedStart && endDate <= cachedEnd) return true;

    try {
        await ensureAttendanceRange(startDate, endDate);
        return true;
    } catch (error) {
        console.warn('No se pudo cargar el rango histórico solicitado:', error);
        showNotification('No se pudo cargar el período completo. Se muestran los datos disponibles en este dispositivo.', 'error');
        return false;
    }
}

window.changeDate = async (days) => {
    window.showLoader?.(true);

    // Delay de 50ms para asegurar que el navegador pinte el loader antes del bloqueo de JS
    setTimeout(async () => {
        let nextDate;
        // Si estamos en vista semanal/período, avanzar por el bloque correspondiente
        if (state.viewMode === 'week') {
            const periodInfo = typeof window.getPeriodViewDates === 'function' ? window.getPeriodViewDates(state.selectedDate) : null;
            if (periodInfo?.isPeriodSubdivision) {
                const currentIdx = periodInfo.subdivisionIndex || 0;
                const targetIdx = currentIdx + days;
                if (targetIdx >= 0 && targetIdx < periodInfo.totalSubdivisions) {
                    // Dentro del mismo período: saltar al inicio de la subdivisión destino
                    nextDate = DateUtils.addDays(periodInfo.cycleStart, targetIdx * 7);
                } else if (days > 0) {
                    // Fin del período: avanzar a la primera subdivisión del siguiente ciclo de nómina
                    nextDate = DateUtils.addDays(periodInfo.cycleStart, periodInfo.totalPeriodDays);
                } else {
                    // Inicio del período: retroceder a la última subdivisión del período anterior
                    const prevCycleLastDay = DateUtils.addDays(periodInfo.cycleStart, -1);
                    const prevInfo = typeof window.getPeriodViewDates === 'function' ? window.getPeriodViewDates(prevCycleLastDay) : null;
                    nextDate = prevInfo?.periodStart || prevCycleLastDay;
                }
            } else {
                const stepDays = periodInfo?.hasPagination ? 21 : (periodInfo?.dates?.length || 7);
                nextDate = DateUtils.addDays(state.selectedDate, days * stepDays);
            }
        } else {
            nextDate = DateUtils.addDays(state.selectedDate, days);
        }

        stateManager.batchSetState(() => {
            state.selectedDate = nextDate;
        });

        // ✅ Guardar cambios
        saveApplicationData();

        await _ensureSelectedAttendanceRange();
        // ⚡ OPTIMIZACIÓN ZONAL: Actualizar suscripción por rango
        window.updateAttendanceSubscription?.();

        render();
        
        // Liberar bloqueo tras el renderizado
        window._isNavigating = false;
        window.hideLoader?.();
    });
};

window.changePeriodPage = async (delta) => {
    window.showLoader?.(true);

    setTimeout(async () => {
        const isMobile = typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth < 1024;
        const jumpDays = (parseInt(delta, 10) || 0) * (isMobile ? 7 : 21);
        stateManager.batchSetState(() => {
            state.selectedDate = DateUtils.addDays(state.selectedDate, jumpDays);
        });

        saveApplicationData();
        await _ensureSelectedAttendanceRange();
        window.updateAttendanceSubscription?.();

        render();
        window._isNavigating = false;
        window.hideLoader?.();
    });
};

window.changeAttendanceWeekSpan = async (val) => {
    window.showLoader?.(true);
    setTimeout(async () => {
        stateManager.batchSetState(() => {
            state.attendanceWeekSpan = val;
        });
        saveApplicationData();
        await _ensureSelectedAttendanceRange();
        window.updateAttendanceSubscription?.();
        render();
        window._isNavigating = false;
        window.hideLoader?.();
    });
};

window.goToToday = () => {
    window.showLoader?.(true);

    setTimeout(async () => {
        state.selectedDate = DateUtils.today();
        state.today = DateUtils.today(); // Actualizar today también

        // ✅ Guardar cambios
        saveApplicationData();

        await _ensureSelectedAttendanceRange();
        // ⚡ OPTIMIZACIÓN ZONAL: Actualizar suscripción por rango
        window.updateAttendanceSubscription?.();

        render();
        
        // Liberar bloqueo tras el renderizado
        window._isNavigating = false;
        window.hideLoader?.();
    });
};

window.changeViewMode = (mode) => {
    window.showLoader?.(true);

    // Mayor delay para asegurar persistencia visual antes del bloqueo
    setTimeout(async () => {
        debug.log('⚡ Iniciando cambio de vista pesado...');
        state.viewMode = mode;
        state.isScrolled = false; // Resetear scroll al cambiar de vista

        // ✅ Guardar cambios
        saveApplicationData();

        await _ensureSelectedAttendanceRange();
        // ⚡ OPTIMIZACIÓN ZONAL: Actualizar suscripción por rango
        window.updateAttendanceSubscription?.();

        render();

        // Liberar bloqueo tras el renderizado final para que el loader pueda ocultarse
        window._isNavigating = false;
        window.hideLoader?.();
    }, 150);
};

window.showDatePicker = (target = 'full') => window.toggleDatePicker(target);
window.toggleDatePicker = (target = 'full') => {
    const currentTarget = state.datePickerTarget || 'full';
    if (state.showDatePicker && currentTarget === target) {
        state.showDatePicker = false;
        state.datePickerTarget = null;
    } else {
        state.showDatePicker = true;
        state.datePickerTarget = target;
        state.datePickerMonth = parseDate(state.selectedDate);
    }
    render();
};

// Eliminado el DatePicker duplicado y movido al inicio del archivo para consolidación.

window.changeDatePickerMonth = (delta) => {
    state.datePickerMonth.setMonth(state.datePickerMonth.getMonth() + delta);
    state.datePickerMonth = new Date(state.datePickerMonth);
    render();
};

window.selectDate = async (isoDate) => {
    // Convertir ISO string a YYYY-MM-DD
    const dateStr = isoDate.split('T')[0];
    state.selectedDate = dateStr;
    state.showDatePicker = false;
    state.datePickerTarget = null;

    // ✅ Guardar cambios
    saveApplicationData();

    await _ensureSelectedAttendanceRange();
    // ⚡ OPTIMIZACIÓN ZONAL: Actualizar suscripción por rango
    window.updateAttendanceSubscription?.();

    // Si estamos en vista semanal, mantener en esa vista
    // La fecha seleccionada se usará para mostrar su semana
    render();
};

// ⚡ NUEVO: Funciones para date picker de fecha de contratación
window.changeHireDatePickerMonth = (delta) => {
    if (!state.hireDatePickerMonth) {
        state.hireDatePickerMonth = new Date();
    }
    state.hireDatePickerMonth.setMonth(state.hireDatePickerMonth.getMonth() + delta);
    state.hireDatePickerMonth = new Date(state.hireDatePickerMonth);
    render();
};

window.selectHireDate = (dateKey) => {
    document.getElementById('empHireDate').value = dateKey;
    state.showHireDatePicker = false;
    render();
};

window.handleCheckboxClick = (event, empId) => {
    event.preventDefault();
    event.stopPropagation();

    const key = `${empId}-${getDateKey(state.selectedDate)}`;
    const att = state.attendance[key];
    const isChecked = att && att.present;

    if (!isChecked) {
        // Primera vez: activar el check con la posición seleccionada
        toggleAttendance(empId);
    } else {
        // Ya está checado: mostrar menú contextual
        const rect = event.target.closest('.check-container').getBoundingClientRect();
        state.contextMenu = {
            type: 'check-options',
            employeeId: empId,
            date: getDateKey(state.selectedDate),
            x: Math.min(rect.left, window.innerWidth - 200),
            y: rect.bottom + 5
        };
        render();
    }
};

// ⚡ OPTIMIZACIÓN: Render selectivo en toggleAttendance
window.toggleAttendance = (empId, date = state.selectedDate) => {
    perfMonitor.start('toggleAttendance');

    const key = `${empId}-${getDateKey(date)}`;
    const att = state.attendance[key];
    const emp = state.employees.find(e => e.id === empId);

    // ─── SNAPSHOT antes de mutar (para undo) ───
    const previousAtt = att
        ? { ...att, positionHours: att.positionHours ? [...att.positionHours] : [] }
        : null;

    if (att && att.present) {
        if (state.viewMode === 'week') return;
        state.attendance[key] = tombstoneAttendanceWrite(att);
        // Limpiar selección temporal
        if (state.tempPositionSelection) {
            delete state.tempPositionSelection[key];
        }

        // ─── Registrar Undo: restaurar el registro eliminado ───
        UndoManager.push(
            previousAtt,
            `Asistencia de ${emp.name}`,
            () => {
                state.attendance[key] = stampAttendanceWrite(previousAtt); // U1b
                invalidateEmployeeStats(empId);
                buildAttendanceIndex(getDateKey(date));
            }
        );

    } else {
        // Usar horas configuradas para este día específico
        const dayHours = getDayHours(date);

        // Obtener posición seleccionada temporalmente o usar la primera
        const selectedPos = state.tempPositionSelection?.[key] || emp.positions?.[0] || null;

        // Fase 1 (U1b): estampado por el choke point.
        state.attendance[key] = stampAttendanceWrite({
            employeeId: empId,
            date: getDateKey(date),
            present: true,
            hoursWorked: dayHours,
            overtimeHours: 0,
            isHoliday: isDayHoliday(date, getActivePayrollSettings(state).holidays),
            selectedPosition: selectedPos,
            multiPosition: false,
            positionHours: [],
            ...attendanceNoteFields(att)
        });

        // Limpiar selección temporal después de usarla
        if (state.tempPositionSelection) {
            delete state.tempPositionSelection[key];
        }

        // ─── Registrar Undo: eliminar el registro que se acaba de agregar ───
        UndoManager.push(
            null,
            `Asistencia de ${emp.name}`,
            () => {
                stateManager.batchSetState(() => {
                    if (previousAtt) {
                        state.attendance[key] = stampAttendanceWrite(previousAtt);
                    } else {
                        state.attendance[key] = tombstoneAttendanceWrite(state.attendance[key]);
                    }
                    invalidateEmployeeStats(empId);
                    buildAttendanceIndex(getDateKey(date));
                });
            }
        );
    }

    // Coherencia explícita tras la mutación (load-bearing tras Paso 4): cubre
    // ambas ramas (alta y baja). empId/date están en scope; granular por día.
    // NO se batchea a propósito: toggleAttendance tiene DOS caminos de render (día = tail
    // ultra-selectivo updateCheckboxOnly+renderZone; semana = render() completo) que no
    // colapsan limpio en un solo batch. La coherencia corre síncrona acá, antes del render
    // diferido (rAF), así que statsCache queda fresco igual.
    invalidateEmployeeStats(empId);
    buildAttendanceIndex(getDateKey(date));

    // ✅ Guardar cambios con dateKey para sync granular
    saveApplicationData({ dateKey: getDateKey(date) });

    // 📡 Feedback por ítem (patrón WhatsApp): anillo girando en el check
    // mientras el cambio sube a la nube; el espejo confirma por eventBus y
    // el tracker muestra UN solo contador ("N asistencias guardadas en la
    // nube"). Solo aplica con sesión — sin nube no hay nada que esperar.
    if (window.currentUser) {
        attendanceSyncTracker.markPending(empId);
    }

    // ⚡⚡⚡ ULTRA-SELECTIVO: Solo actualizar el checkbox, NO toda la fila
    if (state.viewMode === 'day') {
        // 1. Actualizar solo el checkbox
        updateCheckboxOnly(empId);

        // 2. Actualizar estadísticas (son independientes) — zona registrada en el boot,
        // renderZone usa el generador registrado y parchea #day-stats en el lugar.
        // Si la zona no existe (o no está registrada), devuelve false y el render
        // completo del proxy (ya agendado por la escritura) queda como red de seguridad.
        const statsElement = document.getElementById('day-stats');
        if (statsElement) {
            renderZone('day-stats');
        }

        perfMonitor.end('toggleAttendance');
        debug.log('⚡⚡⚡ Ultra-selective render: checkbox only');
    } else {
        // Fallback: Render completo (vista semana)
        perfMonitor.end('toggleAttendance');
        render();
    }
};

// ⚡⚡⚡ FUNCIÓN NUEVA: Actualizar solo el checkbox sin tocar el resto
function updateCheckboxOnly(empId) {
    const key = `${empId}-${getDateKey(state.selectedDate)}`;
    const att = state.attendance[key];
    const emp = state.employees.find(e => e.id === empId);
    const isChecked = att && att.present;
    const checkColor = getCheckColor(att, state.selectedDate);
    const isMultiPosition = att?.multiPosition || false;
    const hasMultiplePositions = emp.positions.length > 1;

    // Encontrar el checkbox específico
    const checkboxContainer = document.querySelector(`#emp-row-${empId} .check-container`);
    if (!checkboxContainer) {
        console.warn('Checkbox container not found, fallback to full render');
        render();
        return;
    }

    // Actualizar el input checked
    const checkInput = checkboxContainer.querySelector('.check-input');
    if (checkInput) {
        checkInput.checked = isChecked;
    }

    // Actualizar el check-box (visual)
    const checkBox = checkboxContainer.querySelector('.check-box');
    if (checkBox) {
        // Actualizar clase de color
        checkBox.className = `check-box ${checkColor}`;
        // Actualizar checkmark
        checkBox.textContent = isChecked ? '✓' : '';
    }

    // Actualizar/agregar/quitar hours-badge
    let hoursBadge = checkboxContainer.querySelector('.hours-badge');

    if (isChecked) {
        if (!hoursBadge) {
            // Crear badge si no existe
            hoursBadge = document.createElement('div');
            hoursBadge.className = 'hours-badge';
            checkboxContainer.appendChild(hoursBadge);
        }

        // Actualizar contenido del badge
        let badgeContent = `${att.hoursWorked}h${isMultiPosition ? ' 🔄' : ''}`;
        if (att.notes && att.notes.trim()) {
            badgeContent += `<span style="margin-left: 4px; display: inline-flex; vertical-align: middle;" aria-label="Tiene nota" title="${att.notes.replace(/"/g, '&quot;')}">${icons.get('file', { size: 12 })}</span>`;
        }
        hoursBadge.innerHTML = badgeContent;
    } else {
        // Quitar badge si existe
        if (hoursBadge) {
            hoursBadge.remove();
        }
    }

    // Actualizar botón [+] si es necesario
    const buttonContainer = checkboxContainer.parentElement;
    let addButton = buttonContainer.querySelector('button');
    let spacer = buttonContainer.querySelector('div[style*="width: 40px"]');

    if (isChecked && hasMultiplePositions) {
        // Debe mostrar botón [+]
        if (!addButton && spacer) {
            // Reemplazar spacer con botón
            spacer.outerHTML = `
                        <button type="button" data-app-fn="openAdvancedAttendance" data-arg="${empId}" data-app-stop="1"
                                style="width: 40px; height: 40px; border-radius: 8px; background: #1e293b; border: 2px solid #334155; color: #06b6d4; font-size: 1.25rem; font-weight: 700; cursor: pointer; transition: all 0.2s; display: flex; align-items: center; justify-content: center;"
                                onmouseover="this.style.borderColor='#06b6d4'; this.style.background='rgba(6, 182, 212, 0.1)'"
                                onmouseout="this.style.borderColor='#334155'; this.style.background='#1e293b'"
                                aria-label="Agregar otra posición o modificar horas">
                            +
                        </button>
                    `;
        }
    } else {
        // Debe mostrar spacer
        if (addButton && !spacer) {
            // Reemplazar botón con spacer
            addButton.outerHTML = `<div style="width: 40px; height: 40px;"></div>`;
        }
    }
}

function commitBulkAttendancePlan(changes, label, dateKey) {
    if (changes.length === 0) return 0;

    stateManager.batchSetState(() => {
        changes.forEach(change => {
            state.attendance[change.key] = stampAttendanceWrite(change.next);
            invalidateEmployeeStats(change.employeeId);
        });
        buildAttendanceIndex(dateKey);
    });

    UndoManager.push(
        changes,
        label,
        () => {
            const undoChanges = buildBulkUndoPlan(changes, state.attendance);
            stateManager.batchSetState(() => {
                undoChanges.forEach(change => {
                    state.attendance[change.key] = stampAttendanceWrite(change.next);
                    invalidateEmployeeStats(change.employeeId);
                });
                buildAttendanceIndex(dateKey);
            });

            if (window.currentUser) {
                undoChanges.forEach(change => attendanceSyncTracker.markPending(change.employeeId));
            }
        }
    );

    saveApplicationData({ dateKey });

    if (window.currentUser) {
        changes.forEach(change => attendanceSyncTracker.markPending(change.employeeId));
    }

    return changes.length;
}

window.markVisibleEmployeesPresent = () => {
    const selectedDate = parseDate(state.selectedDate);
    const dateKey = getDateKey(selectedDate);
    const employees = getFilteredEmployeesForDay();
    const changes = buildMarkVisiblePresentPlan({
        employees,
        attendance: state.attendance,
        dateKey,
        dayHours: getDayHours(selectedDate),
        isHoliday: isDayHoliday(selectedDate, getActivePayrollSettings(state).holidays)
    });

    if (changes.length === 0) {
        showNotification('Los empleados visibles ya están marcados como presentes.', 'info');
        return;
    }

    const changed = commitBulkAttendancePlan(
        changes,
        `${changes.length} asistencia${changes.length === 1 ? '' : 's'} marcada${changes.length === 1 ? '' : 's'}`,
        dateKey
    );
    showNotification(`${changed} empleado${changed === 1 ? '' : 's'} marcado${changed === 1 ? '' : 's'} como presente${changed === 1 ? '' : 's'}.`, 'success');
};

window.clearVisibleAttendance = async () => {
    const selectedDate = parseDate(state.selectedDate);
    const dateKey = getDateKey(selectedDate);
    const visibleEmployeeIds = getFilteredEmployeesForDay().map(employee => employee.id);
    const visibleEmployeeIdSet = new Set(visibleEmployeeIds);
    const visibleEmployees = state.employees.filter(employee => visibleEmployeeIdSet.has(employee.id));
    const currentPlan = buildClearVisibleAttendancePlan({
        employees: visibleEmployees,
        attendance: state.attendance,
        dateKey
    });

    if (currentPlan.length === 0) {
        showNotification('No hay asistencias visibles para limpiar.', 'info');
        return;
    }

    const confirmed = await Modal.confirm({
        title: 'Limpiar asistencias del día',
        message: `Se quitarán ${currentPlan.length} asistencia${currentPlan.length === 1 ? '' : 's'} del ${formatDateShort(selectedDate)}. Los filtros actuales definen el alcance.`,
        confirmText: `Limpiar ${currentPlan.length}`,
        cancelText: 'Cancelar',
        type: 'danger'
    });
    if (!confirmed) return;

    const employeesAtConfirmation = state.employees.filter(employee => visibleEmployeeIdSet.has(employee.id));
    const changes = buildClearVisibleAttendancePlan({
        employees: employeesAtConfirmation,
        attendance: state.attendance,
        dateKey
    });

    if (changes.length === 0) {
        showNotification('Las asistencias visibles ya estaban limpias.', 'info');
        return;
    }

    const changed = commitBulkAttendancePlan(
        changes,
        `${changes.length} asistencia${changes.length === 1 ? '' : 's'} limpiada${changes.length === 1 ? '' : 's'}`,
        dateKey
    );
    showNotification(`${changed} asistencia${changed === 1 ? '' : 's'} limpiada${changed === 1 ? '' : 's'}.`, 'success');
};

window.openCheckMenu = (event, empId) => {
    event.stopPropagation();
    const rect = event.target.closest('.check-container').getBoundingClientRect();
    state.contextMenu = {
        type: 'check',
        employeeId: empId,
        date: getDateKey(state.selectedDate),
        x: Math.min(rect.left, window.innerWidth - 220),
        y: Math.min(rect.bottom + 5, window.innerHeight - 150)
    };
    render();
};
window.togglePosition = (empId, posId) => {
    const key = `${empId}-${getDateKey(state.selectedDate)}`;
    const att = state.attendance[key];
    if (att && att.present) {
        // Cambiar a modo simple con una sola posición
        att.selectedPosition = posId;
        att.multiPosition = false;
        att.positionHours = [];

        const posName = state.positions.find(p => p.id === posId)?.name || 'N/A';
        att.updatedAt = Date.now();

        // ✅ Sincronizar con la base de datos (Zonal Sync) + toast honesto
        saveApplicationData({ dateKey: getDateKey(state.selectedDate), announce: `Cambiado a ${posName}` });
        
        render();
    }
};

window.selectTempPosition = (empId, posId) => {
    // Solo guardar la selección temporal (NO marcar asistencia todavía)
    const key = `${empId}-${getDateKey(state.selectedDate)}`;
    if (!state.tempPositionSelection) {
        state.tempPositionSelection = {};
    }
    state.tempPositionSelection[key] = posId;
    render(); // Re-renderizar para mostrar botón activo
};

window.selectPositionBeforeCheck = (empId, posId) => {
    // DEPRECADA: Mantener por compatibilidad pero usar selectTempPosition
    selectTempPosition(empId, posId);
};

window.toggleWeekPosition = (empId, posId, dateStr) => {
    saveScrollPosition();
    const key = `${empId}-${dateStr}`;
    const att = state.attendance[key];
    if (att && att.present && att.deletedAt == null) {
        stateManager.batchSetState(() => {
            // Like the daily selector, this chooses one position for the whole day.
            // Imported / multi-position records can retain an older allocation.
            Object.assign(att, stampAttendanceWrite({
                ...att,
                selectedPosition: posId,
                multiPosition: false,
                positionHours: []
            }));
            const emp = state.employees.find(e => e.id === empId);
            if (emp) emp.updatedAt = Date.now();
        });
        invalidateEmployeeStats(empId);
        buildAttendanceIndex(dateStr);
        if (typeof componentMemo !== 'undefined' && componentMemo.invalidate) {
            componentMemo.invalidate(`week-row-${empId}`);
        }
        saveApplicationData({ dateKey: dateStr, announce: 'Posición actualizada' });
        render();
    }
};
// Handlers de Tarjeta Flotante movidos a EmployeesUI.js y delegados a EmployeeFloatingCard.js
window.changeChartPeriod = (period) => { state.chartPeriod = period; render(); };

// ═══════════════════════════════════════════════════════════════
// EMPLOYEE PROFILE handlers — moved to js/modules/features/profile/ in Sprint 6.
// closeEmployeeProfile, changeProfileTab, toggle/select/change Start/End/HireDate
// pickers, setProfilePeriod, togglePositionBreakdown, markAsPaid and the
// syncProfileToMaster helper all live there now and are exposed on window.*
// via registerProfileGlobals() at the bottom of this file.
//
// The deduction/bonus/advance editing handlers below (addDeduction, etc.)
// stay in app.js for now — they edit payroll math, not modal state. They
// belong to a future PayrollUI extraction.
// ═══════════════════════════════════════════════════════════════


window.addDeduction = () => {
    assertTandaBBlockedWhenScoped('app.addDeduction');
    if (!state.employeeProfile.deductions) state.employeeProfile.deductions = [];

    const defaultPercentage = state.settings.defaultDeductionPercentage || 2;
    state.employeeProfile.deductions.push({
        id: `DED-${Date.now()}`,
        type: 'percentage',
        value: defaultPercentage
    });

    syncProfileToMaster(state.employeeProfile.employeeId);
    updatePayrollUI();
};

window.removeDeduction = (index) => {
    assertTandaBBlockedWhenScoped('app.removeDeduction');
    // 🪦 P1: registrar el tombstone ANTES del splice — sin esto, el merge
    // con la nube (unionById) resucitaba el item borrado.
    const _deleted = state.employeeProfile.deductions[index];
    if (_deleted?.id) recordNestedTombstone(state.employeeProfile, 'deductions', _deleted.id);
    state.employeeProfile.deductions.splice(index, 1);
    syncProfileToMaster(state.employeeProfile.employeeId);
    updatePayrollUI();
};

window.updateDeductionType = (index, type) => {
    assertTandaBBlockedWhenScoped('app.updateDeductionType');
    if (state.employeeProfile.deductions[index]) {
        state.employeeProfile.deductions[index].type = type;
        syncProfileToMaster(state.employeeProfile.employeeId);
        updatePayrollUI();
    }
};

window.updateDeductionValue = (index, value) => {
    assertTandaBBlockedWhenScoped('app.updateDeductionValue');
    if (state.employeeProfile.deductions[index]) {
        state.employeeProfile.deductions[index].value = parseFloat(value) || 0;
        syncProfileToMaster(state.employeeProfile.employeeId);
        updatePayrollUI();
    }
};

// 🎁 SISTEMA DE BONIFICACIONES / PAGOS
window.addBonus = () => {
    assertTandaBBlockedWhenScoped('app.addBonus');
    if (!state.employeeProfile.bonuses) state.employeeProfile.bonuses = [];

    state.employeeProfile.bonuses.push({
        id: `BON-${Date.now()}`,
        type: 'fixed',
        value: 0
    });

    syncProfileToMaster(state.employeeProfile.employeeId);
    updatePayrollUI();
};

window.removeBonus = (index) => {
    assertTandaBBlockedWhenScoped('app.removeBonus');
    // 🪦 P1: tombstone antes del splice (ver removeDeduction).
    const _deleted = state.employeeProfile.bonuses[index];
    if (_deleted?.id) recordNestedTombstone(state.employeeProfile, 'bonuses', _deleted.id);
    state.employeeProfile.bonuses.splice(index, 1);
    syncProfileToMaster(state.employeeProfile.employeeId);
    updatePayrollUI();
};

window.updateBonusType = (index, type) => {
    assertTandaBBlockedWhenScoped('app.updateBonusType');
    if (state.employeeProfile.bonuses[index]) {
        state.employeeProfile.bonuses[index].type = type;
        syncProfileToMaster(state.employeeProfile.employeeId);
        updatePayrollUI();
    }
};

window.updateBonusValue = (index, value) => {
    assertTandaBBlockedWhenScoped('app.updateBonusValue');
    if (state.employeeProfile.bonuses[index]) {
        state.employeeProfile.bonuses[index].value = parseFloat(value) || 0;
        syncProfileToMaster(state.employeeProfile.employeeId);
        updatePayrollUI();
    }
};

// 📡 Event Listener para actualización de nómina post-render
// 📡 Resultado del espejo a Firestore → anillos de asistencia + contador.
// El tracker ignora la señal cuando no hay cambios propios pendientes.
eventBus.on('sync:mirror-result', ({ ok } = {}) => {
    if (ok) attendanceSyncTracker.cloudConfirmed();
    else attendanceSyncTracker.cloudFailed();
});

// 🔄 Un render completo recrea las filas y borra las clases del anillo en el
// DOM — re-aplicarlas mantiene el amarillo visible mientras la nube responde.
eventBus.on('render:complete', () => {
    attendanceSyncTracker.reapplyPending();
});

eventBus.on('render:complete', () => {
    if (state.showEmployeeProfile && state.employeeProfile.activeTab === 'nomina') {
        updatePayrollSectionsTrigger();
    }
});

// 💵 SISTEMA DE ADELANTOS / PRÉSTAMOS
//
// Note: the new "loans" data model (js/modules/features/loans/LoansService.js)
// is the source of truth going forward. The legacy `state.employeeProfile.advances`
// path is preserved for backward compatibility — existing UI templates still
// read from it. A migration runs on each profile open to mirror legacy data
// into emp.loans[].
window.addAdvance = () => {
    assertTandaBBlockedWhenScoped('app.addAdvance');
    if (!state.employeeProfile.advances) state.employeeProfile.advances = [];

    const newIndex = state.employeeProfile.advances.length;
    state.employeeProfile.advances.push({
        id: `ADV-${Date.now()}`,
        amount: 0,
        date: getDateKey(new Date()),
        interest: 0,
        note: ''
    });

    // ⚡ FIX (Bug #2): Auto-open the new entry in edit mode so the user can
    // fill it in immediately (mirrors the UX of the old dead handler).
    if (!state.employeeProfile.editingAdvances) state.employeeProfile.editingAdvances = {};
    state.employeeProfile.editingAdvances[newIndex] = true;

    syncProfileToMaster(state.employeeProfile.employeeId);
    updatePayrollUI();
};

window.removeAdvance = (index) => {
    assertTandaBBlockedWhenScoped('app.removeAdvance');
    // 🪦 P1: tombstone antes del splice (ver removeDeduction).
    const _deleted = state.employeeProfile.advances[index];
    if (_deleted?.id) recordNestedTombstone(state.employeeProfile, 'advances', _deleted.id);
    state.employeeProfile.advances.splice(index, 1);
    syncProfileToMaster(state.employeeProfile.employeeId);
    updatePayrollUI();
};

window.updateAdvanceValue = (index, amount) => {
    assertTandaBBlockedWhenScoped('app.updateAdvanceValue');
    if (state.employeeProfile.advances[index]) {
        state.employeeProfile.advances[index].amount = parseFloat(amount) || 0;
        syncAdvancesAndSave(); // ⚡ Auto-save
        updatePayrollUI();
    }
};

window.updateAdvanceDate = (index, date) => {
    assertTandaBBlockedWhenScoped('app.updateAdvanceDate');
    if (state.employeeProfile.advances[index]) {
        state.employeeProfile.advances[index].date = date;
        syncAdvancesAndSave(); // ⚡ Auto-save
        updatePayrollUI();
    }
};

window.updateAdvanceInterest = (index, interest) => {
    assertTandaBBlockedWhenScoped('app.updateAdvanceInterest');
    if (state.employeeProfile.advances[index]) {
        state.employeeProfile.advances[index].interest = parseFloat(interest) || 0;
        syncAdvancesAndSave(); // ⚡ Auto-save
        updatePayrollUI();
    }
};

window.updateAdvanceNote = (index, note) => {
    assertTandaBBlockedWhenScoped('app.updateAdvanceNote');
    if (state.employeeProfile.advances[index]) {
        state.employeeProfile.advances[index].note = note;
        syncAdvancesAndSave(); // ⚡ Auto-save
        updatePayrollUI();
    }
};

window.saveAdvance = (index) => {
    assertTandaBBlockedWhenScoped('app.saveAdvance');
    // ⚡ FIX (Bug #2): Close edit mode for this row so the user sees the
    // saved summary (the dead-code version used to do this; the live
    // version didn't, leaving rows perpetually expanded).
    if (state.employeeProfile.editingAdvances) {
        state.employeeProfile.editingAdvances[index] = false;
    }
    syncAdvancesAndSave({ announce: 'Adelanto guardado' });
    updatePayrollUI();
    // El toast lo emite ahora el SaveOutcomeNotifier con el resultado REAL
    // (verde local+nube / amarillo solo-local / rojo si falló).
};

/**
 * ⚡ Sincroniza adelantos del perfil al empleado y guarda en DB
 */
function syncAdvancesAndSave(saveOptions = {}) {
    syncProfileToMaster(state.employeeProfile.employeeId, saveOptions);
}

// ⚡ NUEVO: Función principal para actualizar toda la interfaz de nómina
function updatePayrollUI(payrollOverride = null) {
    if (!state.showEmployeeProfile || state.employeeProfile.activeTab !== 'nomina') return;
    if (isProjectsEnabled()) return;
    
    const empId = state.employeeProfile.employeeId;
    const emp = state.employees.find(e => e.id === empId);
    if (!emp) return;

    // Usar payroll pasado o recalcular si es necesario
    const payroll = payrollOverride || payrollService.calculateEmployeePayroll(
        empId,
        state.employeeProfile.periodStart,
        state.employeeProfile.periodEnd
    );

    // 1. Actualizar contenedores HTML si existen
    const sections = {
        '#deductions-section': generateDeductionsHTML,
        '#bonuses-section': generateBonusesHTML,
        '#advances-section': generateAdvancesHTML
    };

    Object.entries(sections).forEach(([selector, generator]) => {
        const container = document.querySelector(selector);
        if (container) container.innerHTML = generator(payroll);
    });

    // 2. Actualizar tarjetas de resumen en el modal
    const summaryMap = {
        '.profile-gross-card .profile-earnings-val': formatCurrency(payroll.brutoOriginal),
        '.profile-bonus-card .profile-earnings-val': `+${formatCurrency(payroll.bonuses)}`,
        '.profile-deduction-card .profile-earnings-val': `-${formatCurrency(payroll.deductions)}`,
        '.profile-advance-card .profile-earnings-val': `-${formatCurrency(payroll.advances)}`,
        '.profile-net-card .profile-earnings-val': formatCurrency(payroll.neto)
    };

    Object.entries(summaryMap).forEach(([selector, value]) => {
        const el = document.querySelector(selector);
        if (el) el.innerHTML = value;
    });

    // Caso especial para el neto si el selector anterior falla
    const backupNet = document.querySelector('[style*="color: #10b981"][style*="font-size: 2.2rem"]');
    if (backupNet && !document.querySelector('.profile-net-card')) {
        backupNet.innerHTML = formatCurrency(payroll.neto);
    }
}
window.updatePayrollUI = updatePayrollUI;

// ⚠️ Mantener alias por compatibilidad temporal con eventos inline
window.updateDeductionsSection = updatePayrollUI;

function updatePayrollSectionsTrigger() {
    updatePayrollUI();
}
window.updatePayrollSectionsTrigger = updatePayrollSectionsTrigger;

// ⚡ NUEVO: Generar HTML de deducciones (separado para reusabilidad)
function generateDeductionsHTML(payroll) {
    return `
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                    <div style="font-size: 0.875rem; font-weight: 700; color: #06b6d4;">
                        💸 DEDUCCIONES
                    </div>
                    <button type="button" data-app-fn="addDeduction" 
                            style="background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; padding: 6px 14px; border-radius: 6px; font-size: 1.25rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                            onmouseover="this.style.transform='scale(1.05)'"
                            onmouseout="this.style.transform='scale(1)'">
                        +
                    </button>
                </div>
                
                ${payroll.deductionBreakdown && payroll.deductionBreakdown.length > 0 ? payroll.deductionBreakdown.map((ded, index) => `
                    <div style="background: #0f172a; padding: 12px; border-radius: 8px; border: 1px solid #334155; margin-bottom: 12px;">
                        <div style="display: flex; gap: 12px; align-items: start;">
                            <!-- Radio buttons de tipo -->
                            <div style="flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;">
                                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                                    <input type="radio" 
                                           name="deductionType_${index}" 
                                           value="fixed" 
                                           ${ded.type === 'fixed' ? 'checked' : ''} 
                                           onchange="updateDeductionType(${index}, 'fixed')" 
                                           style="accent-color: #06b6d4;">
                                    <span style="color: #f1f5f9;">Monto</span>
                                </label>
                                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                                    <input type="radio" 
                                           name="deductionType_${index}" 
                                           value="percentage" 
                                           ${ded.type === 'percentage' ? 'checked' : ''} 
                                           onchange="updateDeductionType(${index}, 'percentage')" 
                                           style="accent-color: #06b6d4;">
                                    <span style="color: #f1f5f9;">Porcentaje%</span>
                                </label>
                            </div>
                            
                            <!-- Input de valor -->
                            <div style="flex: 1;">
                                <input type="number" inputmode="decimal" autocomplete="off" 
                                       class="form-input" 
                                       value="${ded.value.toFixed(2)}" 
                                       onchange="updateDeductionValue(${index}, this.value)"
                                       placeholder="0.00"
                                       min="0"
                                       step="${ded.type === 'fixed' ? '0.01' : '0.1'}"
                                       style="width: 100%; font-size: 0.875rem; padding: 8px;">
                            </div>
                            
                            <!-- Botón eliminar (siempre visible ahora) -->
                            <button type="button" data-app-fn="removeDeduction" data-arg="${index}" aria-label="Eliminar deducción"
                                    style="background: #ef4444; color: white; border: none; padding: 8px 12px; border-radius: 6px; cursor: pointer; font-size: 0.75rem; transition: all 0.2s;"
                                    onmouseover="this.style.background='#dc2626'"
                                    onmouseout="this.style.background='#ef4444'">
                                🗑️
                            </button>
                        </div>
                        
                        <!-- Preview de esta deducción -->
                        <div style="margin-top: 8px; padding-top: 8px; border-top: 1px solid #334155; font-size: 0.75rem; color: #94a3b8;">
                            Descuento: <span style="color: #ec4899; font-weight: 600;">
                                ${ded.type === 'fixed'
            ? formatCurrency(ded.amount)
            : `${ded.value}% de ${formatCurrency(ded.appliedTo)} = ${formatCurrency(ded.amount)}`
        }
                            </span>
                            <br>
                            Restante: <span style="color: #10b981; font-weight: 600;">${formatCurrency(ded.appliedTo - ded.amount)}</span>
                        </div>
                    </div>
                `).join('') : '<div style="text-align: center; color: #64748b; padding: 20px;">No hay deducciones</div>'}
                
                <!-- Total de deducciones -->
                <div style="background: #0f172a; padding: 12px; border-radius: 8px; border: 1px solid #334155; margin-top: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="font-size: 0.875rem; color: #94a3b8;">Total deducciones:</span>
                        <span style="font-size: 1.125rem; font-weight: 700; color: #ec4899;">-${formatCurrency(payroll.deductions)}</span>
                    </div>
                </div>
            `;
}

// 🎁 SISTEMA DE BONIFICACIONES / PAGOS (AUX)
function generateBonusesHTML(payroll) {
    return `
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                    <div style="font-size: 0.875rem; font-weight: 700; color: #10b981; display: inline-flex; align-items: center; gap: 6px;">
                        ${icons.get('star', { size: 14 })} PAGOS / BONIFICACIONES
                    </div>
                    <button type="button" data-app-fn="addBonus"
                            style="background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; padding: 6px 14px; border-radius: 6px; font-size: 1.25rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                            onmouseover="this.style.transform='scale(1.05)'"
                            onmouseout="this.style.transform='scale(1)'">
                        +
                    </button>
                </div>
                
                ${payroll.bonusBreakdown && payroll.bonusBreakdown.length > 0 ? payroll.bonusBreakdown.map((bon, index) => `
                    <div style="background: #0f172a; padding: 12px; border-radius: 8px; border: 1px solid #334155; margin-bottom: 12px;">
                        <div style="display: flex; gap: 12px; align-items: start;">
                            <div style="flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;">
                                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                                    <input type="radio" name="bonusType_${index}" value="fixed" ${bon.type === 'fixed' ? 'checked' : ''} onchange="updateBonusType(${index}, 'fixed')" style="accent-color: #10b981;">
                                    <span style="color: #f1f5f9;">Monto</span>
                                </label>
                                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.75rem;">
                                    <input type="radio" name="bonusType_${index}" value="percentage" ${bon.type === 'percentage' ? 'checked' : ''} onchange="updateBonusType(${index}, 'percentage')" style="accent-color: #10b981;">
                                    <span style="color: #f1f5f9;">%</span>
                                </label>
                            </div>
                            <div style="flex: 1;">
                                <input type="number" inputmode="decimal" autocomplete="off" class="form-input" value="${parseFloat(bon.value).toFixed(2)}" onchange="updateBonusValue(${index}, this.value)" style="width: 100%; font-size: 0.875rem; padding: 8px;">
                            </div>
                            <button type="button" data-app-fn="removeBonus" data-arg="${index}" aria-label="Eliminar bono" style="background: #ef4444; color: white; border: none; padding: 8px 12px; border-radius: 6px; cursor: pointer;">${icons.get('delete', { size: 14 })}</button>
                        </div>
                    </div>
                `).join('') : '<div style="text-align: center; color: #64748b; padding: 20px;">No hay bonificaciones</div>'}
                
                <div style="background: #0f172a; padding: 12px; border-radius: 8px; border: 1px solid #334155; margin-top: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="font-size: 0.875rem; color: #94a3b8;">Total:</span>
                        <span style="font-size: 1.125rem; font-weight: 700; color: #10b981;">+${formatCurrency(payroll.bonuses)}</span>
                    </div>
                </div>
    `;
}

// 🔄 UNIFICACIÓN DE PRÉSTAMOS:
// La sección "Adelantos y Préstamos" del perfil ahora es de SOLO LECTURA.
// El único lugar para registrar/editar es Cuentas por Cobrar. La implementación
// vive en LoansReadonlySection.js para que sea testeable en aislamiento.
function generateAdvancesHTML(/* payroll (no longer used) */) {
    const emp = state.employees?.find(e => e.id === state.employeeProfile?.employeeId);
    if (!emp) return '';
    return generateLoansReadonlySection(emp);
}

// Implementación vieja eliminada en la unificación de préstamos. Si necesitas
// referencia histórica, ver git blame de este archivo en commits anteriores.
function _legacyGenerateAdvancesHTML_REMOVED(payroll) {
    const advances = state.employeeProfile.advances || [];
    const totalAdvancesAccumulated = advances.reduce((sum, adv) => {
        const amount = parseFloat(adv.amount) || 0;
        const interest = parseFloat(adv.interest) || 0;
        return sum + (amount + (amount * interest / 100));
    }, 0);

    return `
        <div class="advances-section-wrapper" style="background: #1e293b; padding: 24px; border-radius: 16px; border: 1px solid #334155;">
            <!-- Header Refinado -->
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px;">
                <div style="display: flex; align-items: center; gap: 12px;">
                    <div style="width: 40px; height: 40px; background: rgba(245, 158, 11, 0.1); border-radius: 10px; display: flex; align-items: center; justify-content: center; color: #f59e0b;">
                        ${icons.get('payroll', { size: 20 })}
                    </div>
                    <div>
                        <div style="font-size: 0.9rem; font-weight: 950; color: #f1f5f9; text-transform: uppercase; letter-spacing: 0.05em;">
                            Adelantos y Préstamos
                        </div>
                        <div style="font-size: 0.75rem; color: #64748b; font-weight: 500;">
                            ${advances.length} registros en este periodo
                        </div>
                    </div>
                </div>
                <button type="button" data-app-fn="addAdvance"
                        class="btn-add-advance"
                        style="background: #f59e0b; color: #0f172a; border: none; padding: 10px 18px; border-radius: 10px; font-weight: 900; font-size: 0.85rem; cursor: pointer; display: flex; align-items: center; gap: 8px; transition: all 0.2s;"
                        onmouseover="this.style.transform='translateY(-2px)'; this.style.boxShadow='0 4px 12px rgba(245, 158, 11, 0.3)'"
                        onmouseout="this.style.transform='translateY(0)'; this.style.boxShadow='none'">
                    ${icons.get('add', { size: 16 })} Nuevo Registro
                </button>
            </div>
            
            <div class="advances-container">
                ${advances.length > 0 ? advances.map((adv, index) => {
                    const isEditing = state.employeeProfile.editingAdvances && state.employeeProfile.editingAdvances[index];
                    const amount = parseFloat(adv.amount) || 0;
                    const interest = parseFloat(adv.interest) || 0;
                    const interestAmount = (amount * interest / 100);
                    const total = amount + interestAmount;

                    if (!isEditing) {
                        // 📏 VISTA REDUCIDA (Fila Dual-Layer)
                        const dateObj = new Date(adv.date + 'T00:00:00');
                        const day = dateObj.getDate();
                        const month = dateObj.toLocaleString('es-ES', { month: 'short' }).replace('.', '');
                        const dateLabel = `${day}-${month.charAt(0).toUpperCase() + month.slice(1)}`;

                        return `
                        <div class="advance-row-reduced" role="button" tabindex="0" data-app-fn="editAdvance" data-arg="${index}">
                            <div class="advance-reduced-main">
                                <div class="advance-reduced-data">
                                    <span class="advance-reduced-date">${dateLabel}</span>
                                    <span class="advance-reduced-amount">${formatCurrency(total)}</span>
                                    <span class="advance-reduced-interest">(${interest}%)</span>
                                </div>
                                <div class="advance-actions">
                                    <button type="button" data-app-fn="editAdvance" data-arg="${index}" data-app-stop="1" aria-label="Editar adelanto"
                                            class="btn-edit-advance" aria-label="Editar adelanto">
                                        ${icons.get('edit', { size: 14 })}
                                    </button>
                                    <button type="button" data-app-fn="removeAdvance" data-arg="${index}" data-app-stop="1" aria-label="Eliminar adelanto"
                                            class="btn-delete-advance" style="width: 28px; height: 28px;" aria-label="Eliminar adelanto">
                                        ${icons.get('delete', { size: 14 })}
                                    </button>
                                </div>
                            </div>
                            <div class="advance-reduced-note">
                                ${adv.note || 'Sin concepto'}
                            </div>
                        </div>
                        `;
                    }
                    
                    return `
                    <div class="advance-card">
                        <!-- Fila 1: Inputs Principales -->
                        <div class="advance-row-inputs">
                            <div class="advance-input-group">
                                <label>Monto Capital</label>
                                <input type="number" inputmode="decimal" autocomplete="off" value="${adv.amount}" 
                                       onchange="updateAdvanceValue(${index}, this.value)" 
                                       placeholder="0.00">
                            </div>
                            <div class="advance-input-group">
                                <label>Interés (%)</label>
                                <input type="number" inputmode="decimal" autocomplete="off" value="${adv.interest || 0}" 
                                       onchange="updateAdvanceInterest(${index}, this.value)" 
                                       placeholder="0%">
                            </div>
                            <div class="advance-input-group">
                                <label>Fecha</label>
                                <input type="date" value="${adv.date}" 
                                       onchange="updateAdvanceDate(${index}, this.value)">
                            </div>
                        </div>

                        <!-- Fila 2: Nota / Concepto -->
                        <div class="advance-row-note">
                            <input type="text" value="${adv.note || ''}" 
                                   placeholder="Añadir una nota o concepto del préstamo..." 
                                   onchange="updateAdvanceNote(${index}, this.value)">
                        </div>

                        <!-- Fila 3: Matemática Visual y Acción -->
                        <div class="advance-row-math">
                            <div class="advance-math-text">
                                <span>${formatCurrency(amount)}</span>
                                <span style="margin: 0 8px; opacity: 0.5;">+</span>
                                <span>${formatCurrency(interestAmount)} <small>(${interest}%)</small></span>
                                <span style="margin: 0 12px; font-weight: 900; color: #f59e0b;">=</span>
                                <strong class="advance-math-total">${formatCurrency(total)}</strong>
                            </div>
                            <div class="advance-actions">
                                <button type="button" data-app-fn="saveAdvance" data-arg="${index}" aria-label="Guardar adelanto"
                                        class="btn-save-advance"
                                        aria-label="Guardar cambios">
                                    ${icons.get('check', { size: 16 })}
                                </button>
                                <button type="button" data-app-fn="removeAdvance" data-arg="${index}" aria-label="Eliminar adelanto"
                                        class="btn-delete-advance"
                                        aria-label="Eliminar registro">
                                    ${icons.get('delete', { size: 16 })}
                                </button>
                            </div>
                        </div>
                    </div>
                `}).join('') : `
                    <div style="text-align: center; padding: 40px 20px; background: rgba(15, 23, 42, 0.3); border: 1px dashed #334155; border-radius: 14px;">
                        <div style="font-size: 2rem; margin-bottom: 12px; opacity: 0.5;">🏦</div>
                        <div style="color: #64748b; font-size: 0.9rem; font-weight: 500;">No hay adelantos o préstamos registrados</div>
                        <div style="color: #475569; font-size: 0.75rem; margin-top: 4px;">Usa el botón superior para crear uno nuevo</div>
                    </div>
                `}
            </div>

            <!-- Resumen de Sección -->
            <div style="margin-top: 24px; padding-top: 20px; border-top: 2px solid #334155; display: flex; justify-content: space-between; align-items: center;">
                <span style="font-size: 0.85rem; color: #94a3b8; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;">
                    Total Acumulado
                </span>
                <span style="font-size: 1.4rem; font-weight: 950; color: #f59e0b;">
                    ${formatCurrency(totalAdvancesAccumulated)}
                </span>
            </div>
        </div>
    `;
}

// ⚠️ DEPRECATED: Mantener para compatibilidad
window.setDeductionType = (type) => {
    state.employeeProfile.deductionType = type;
    render();
};

// ============================================
// FUNCIONES DE EXPORTACIÓN
// ============================================

window.updateExportPeriod = (field, value) => {
    if (field === 'start') {
        state.exportConfig.periodStart = value;
    } else {
        state.exportConfig.periodEnd = value;
    }
    render();
};

window.setExportPreset = (preset) => {
    const today = new Date();
    let start, end;

    switch (preset) {
        case 'thisMonth':
            start = new Date(today.getFullYear(), today.getMonth(), 1);
            end = today;
            break;
        case 'lastMonth':
            start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
            end = new Date(today.getFullYear(), today.getMonth(), 0);
            break;
        case 'last15':
            start = new Date(today);
            start.setDate(start.getDate() - 14);
            end = today;
            break;
    }

    state.exportConfig.periodStart = getDateKey(start);
    state.exportConfig.periodEnd = getDateKey(end);
    render();
};

window.addExportDeduction = () => {
    const defaultPercentage = state.settings.defaultDeductionPercentage || 2;
    state.exportConfig.deductions.push({
        id: `DED-${Date.now()}`,
        type: 'percentage',
        value: defaultPercentage,
        name: 'Deducción'
    });
    updateExportDeductionsSection();
};

window.removeExportDeduction = (index) => {
    if (state.exportConfig.deductions.length <= 1) {
        showNotification('❌ Debe haber al menos una deducción', 'error');
        return;
    }
    state.exportConfig.deductions.splice(index, 1);
    updateExportDeductionsSection();
};

window.updateExportDeductionType = (index, type) => {
    if (state.exportConfig.deductions[index]) {
        state.exportConfig.deductions[index].type = type;
        updateExportDeductionsSection();
    }
};

window.updateExportDeductionValue = (index, value) => {
    if (state.exportConfig.deductions[index]) {
        state.exportConfig.deductions[index].value = parseFloat(value) || 0;
        updateExportDeductionsSection();
    }
};

window.updateExportDeductionName = (index, name) => {
    if (state.exportConfig.deductions[index]) {
        state.exportConfig.deductions[index].name = name;
    }
};

function updateExportDeductionsSection() {
    const container = document.querySelector('#export-deductions-section');
    if (!container) {
        render(); // Fallback
        return;
    }

    // Actualizar solo la sección de deducciones
    const newHTML = `
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
                    <h3 style="margin: 0; font-size: 1.125rem; color: #06b6d4; font-weight: 700;">
                        💸 Paso 2: Deducciones Globales
                    </h3>
                    <button type="button" data-app-fn="addExportDeduction"
                            style="background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; padding: 6px 14px; border-radius: 6px; font-size: 1.25rem; font-weight: 700; cursor: pointer; transition: all 0.2s;"
                            onmouseover="this.style.transform='scale(1.05)'"
                            onmouseout="this.style.transform='scale(1)'">
                        +
                    </button>
                </div>
                
                <div style="font-size: 0.75rem; color: #94a3b8; margin-bottom: 16px;">
                    💡 Estas deducciones se aplicarán a todos los empleados de forma encadenada
                </div>
                
                ${generateExportDeductionsHTML()}
            `;

    container.innerHTML = newHTML;

    // Re-render para actualizar vista previa
    render();
}

window.copyExportJSON = () => {
    if (typeof PayrollUI?.copyExportJSON === 'function') {
        return PayrollUI.copyExportJSON();
    }
};

window.downloadExportJSON = () => {
    if (typeof PayrollUI?.downloadExportJSON === 'function') {
        return PayrollUI.downloadExportJSON();
    }
};

window.exportPayrollPDF = () => {
    if (typeof PayrollUI?.exportPayrollPDF === 'function') {
        return PayrollUI.exportPayrollPDF();
    }
};

window.sendToSplitX = (targetUrl) => {
    if (typeof PayrollUI?.sendToSplitX === 'function') {
        return PayrollUI.sendToSplitX(targetUrl);
    }
};


window.openQuickEdit = (empId, dateStr) => {
    state.selectedDate = parseDate(dateStr);
    modalManager.openAdvanced(empId, false);
};
window.openAdvancedModal = (empId) => {
    modalManager.openAdvanced(empId, false);
};

window.openAdvancedAttendance = (empId) => {
    modalManager.openAdvanced(empId, false);
};

window.openMiniAttendanceImport = async () => {
    const actorUid = window.currentUser?.uid || getLocalOwnerUid() || 'local-device';
    const aliasScope = buildDefaultMiniAttendanceAliasScope(actorUid);
    let aliases = [];
    try {
        aliases = await miniAttendanceAliasStore.list(aliasScope);
    } catch (error) {
        console.warn('⚠️ No se pudieron cargar las coincidencias de Mini:', error);
    }

    const entityScope = await getEntityScope();
    const saProjectId = entityScope?.projectId || await projectContext.getActiveProjectId();
    let linkedMinis = [];
    try {
        linkedMinis = await listLinkedMiniPeers();
    } catch (error) {
        console.warn('⚠️ No se pudieron listar los Minis vinculados:', error);
    }

    const inboxStore = new AttendanceSubmissionInboxStore({ db: indexedDBService });
    const excelAuthUid = auth.currentUser?.uid || null;
    const excelOwnerUid = getLocalOwnerUid() || null;

    return new MiniAttendanceImportModal({
        employees: state.employees,
        positions: state.positions,
        attendance: state.attendance,
        proposedDate: getDateKey(state.selectedDate),
        regularLimit: getDayHours(state.selectedDate),
        aliases,
        aliasScope,
        aliasStore: miniAttendanceAliasStore,
        actorUid,
        saProjectId,
        entityScope,
        linkedMinis,
        inboxStore,
        consolidationStore: miniAttendanceConsolidationStore,
        connectedReviewMode: state.settings?.miniConnectedReviewMode,
        getRevisionesAttendance: () => state.attendance,
        allowsRevisionesCrossProject,
        guardRevisionesExcel: entityScope?.enabled && saProjectId ? async ({ dates, load, plan, forceCandidate }) => {
            const check = async () => {
                const scope = await getEntityScope();
                if (!scope?.enabled || scope.projectId !== saProjectId || scope.defaultProjectId !== entityScope.defaultProjectId ||
                    (auth.currentUser?.uid || null) !== excelAuthUid || !state.isDataLoaded || getDetachedRestore() ||
                    (getLocalOwnerUid() || null) !== excelOwnerUid || (excelAuthUid && excelOwnerUid !== excelAuthUid)) {
                    throw new Error('La obra o la cuenta cambió. Vuelve a abrir el importador.');
                }
                return scope;
            };
            await check();
            if (load) await ensureAttendanceRange(dates[0], dates.at(-1));
            const closures = await indexedDBService.getAll('payrollClosures');
            const scope = await check();
            if (!Array.isArray(closures)) throw new Error('No se pudieron comprobar los cierres de nómina.');
            const closedDates = new Set();
            for (const closure of closures.filter(c => c.status === 'closed' && !c.deletedAt && entityInScope(c, scope))) {
                const from = closure.periodStart || closure.period_start, to = closure.periodEnd || closure.period_end;
                if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
                    throw new Error('Hay un cierre de nómina que no se pudo comprobar.');
                }
                const affected = dates.filter(date => date >= from && date <= to);
                if (affected.length && !load) {
                    throw new Error('El Excel incluye jornadas de un período de nómina cerrado. No se aplicaron horas de ese período.');
                }
                affected.forEach(date => closedDates.add(date));
            }
            const employees = state.employees.filter(employee => !employee.deletedAt && entityInScope(employee, scope));
            const positions = state.positions.filter(position => !position.deletedAt && entityInScope(position, scope));
            if (forceCandidate) {
                if (!revisionesForceMatches(forceCandidate, state.attendance[forceCandidate.key], scope, forceCandidate.key) ||
                    !employees.some(employee => employee.id === forceCandidate.employeeId && employee.active !== false)) {
                    throw new Error('La jornada o la ficha cambió. Vuelve a abrir el Excel.');
                }
                assertRevisionesForcePayrollOpen(forceCandidate, closures, scope);
            }
            for (const write of plan?.writes || []) {
                if (write.revisionesForce) {
                    assertRevisionesForcePayrollOpen(write.revisionesForce, closures, scope);
                    if (write.record.positionHours.some(part => !positions.some(position => position.id === part.positionId) ||
                        !employees.find(employee => employee.id === write.record.employeeId)?.positions?.includes(part.positionId))) {
                        throw new Error('El cargo seleccionado ya no pertenece al empleado y la obra abierta.');
                    }
                }
            }
            assertRevisionesWriteScope(plan, { employees: state.employees, attendance: state.attendance, scope });
            return { employees, positions, closedDates: [...closedDates] };
        } : null,
        onRequestSubmissions: async ({ miniId, targetMiniIds, date, rangeStart, rangeEnd, groupingMode, onProgress, signal }) => {
            const currentProjectId = await projectContext.getActiveProjectId();
            if (!currentProjectId) {
                throw new Error('Se requiere un proyecto activo para solicitar asistencia a Minis.');
            }
            if (currentProjectId !== saProjectId) {
                throw new Error('El proyecto activo cambió mientras el importador estaba abierto. Cierra y vuelve a abrir Importar desde Mini.');
            }
            return await requestMiniAttendance({
                miniId,
                targetMiniIds,
                date,
                rangeStart,
                rangeEnd,
                groupingMode,
                saProjectId: currentProjectId,
                inboxStore,
                onProgress,
                signal
            });
        }
    }).open();
};

window.openAdvancedAttendanceForFraction = (empId) => {
    modalManager.openAdvanced(empId, true); // Forzar modo fraccionado
};

window.openAdvancedModalFromContext = () => {
    modalManager.openFromContext();
};

window.closeModal = () => {
    modalManager.close();

    // Limpiar todos los modales de Supabase del DOM
    const overlays = document.querySelectorAll('.modal-overlay');
    overlays.forEach(overlay => overlay.remove());
};
// [REMOVED] saveAdvancedAttendance -> AdvancedAttendanceModal.js

// ============================================
// NUEVA FUNCIÓN: handleWeekCheck (Vista Semanal)
// ============================================
window.handleWeekCheck = (empId, dateStr, event, element) => {
    // Prevenir clicks múltiples rápidos
    if (state.isProcessingClick) return;

    state.isProcessingClick = true;
    saveScrollPosition();

    const key = `${empId}-${dateStr}`;
    const att = state.attendance[key];
    const isPresent = att && att.present;

    if (isPresent) {
        // Ya está marcado -> SOLO abrir menú contextual (NO desmarcar)
        // ⚡ Fase 4 Paso 5: batchear los writes de UI (contextMenu + isProcessingClick) y
        // soltar el repintado manual → 1 repintado. Rama UI: sin asistencia ni coherencia.
        stateManager.batchSetState(() => {
            // Si ya hay un menú abierto para este mismo checkbox, cerrarlo
            if (state.contextMenu &&
                state.contextMenu.employeeId === empId &&
                state.contextMenu.date === dateStr) {
                state.contextMenu = null;
            } else {
                // Abrir menú nuevo - Posición calculada directamente anclada al check clickeado
                const rect = element?.getBoundingClientRect() || event?.target?.closest('.week-check-wrapper')?.getBoundingClientRect();
                let menuX, menuY;

                if (rect) {
                    menuX = Math.max(10, Math.min(rect.left, window.innerWidth - 220));
                    menuY = Math.max(10, Math.min(rect.bottom + 6, window.innerHeight - 140));
                } else {
                    menuX = Math.max(20, Math.min(window.innerWidth - 240, window.innerWidth / 2 - 110));
                    menuY = Math.max(20, window.innerHeight / 2 - 70);
                }

                state.contextMenu = {
                    type: 'week',
                    employeeId: empId,
                    date: dateStr,
                    x: menuX,
                    y: menuY
                };
            }

            state.isProcessingClick = false;
        });

    } else {
        // No está marcado -> Marcar asistencia
        // ✅ FIX: Crear fecha correctamente sin problemas de zona horaria
        const date = parseDate(dateStr);

        const emp = state.employees.find(e => e.id === empId);

        if (!emp) {
            state.isProcessingClick = false;
            return;
        }

        debug.log('📝 Creando asistencia:', {
            dateStr,
            dateObject: date,
            isHoliday: isDayHoliday(date, getActivePayrollSettings(state).holidays)
        });

        // 🔥 Unificación: respetar incluso un override diario explícito de cero.
        const hours = resolveDailyTargetHours(
            dateStr,
            getActiveDayHours(state),
            getActivePayrollSettings(state).regularHoursPerDay
        );

        // Crear registro de asistencia
        const newAttendance = {
            employeeId: empId,
            date: dateStr,
            present: true,
            hoursWorked: hours,
            overtimeHours: 0,
            isHoliday: isDayHoliday(date, getActivePayrollSettings(state).holidays),
            useTempPosition: false,
            ...attendanceNoteFields(state.attendance[key]),
            multiPosition: emp.positions?.length > 1,
            positionHours: emp.positions?.length > 0 ?
                [{ positionId: emp.positions[0], hours: hours }] :
                [],
            selectedPosition: emp.positions?.[0] || null,
            updatedAt: Date.now()
        };

        debug.log('⚡ Asistencia creada con', hours, 'horas (vista semanal)');

        // ─── SNAPSHOT antes de mutar (para undo) ───
        const prevWeekAtt = state.attendance[key]
            ? { ...state.attendance[key], positionHours: [...(state.attendance[key].positionHours || [])] }
            : null;

        // ⚡ Fase 4 Paso 5: batchear el alta + la coherencia → 1 repintado. FINANCIERO:
        // hoursWorked/present alimentan stats, la coherencia va DENTRO del batch.
        stateManager.batchSetState(() => {
            state.attendance[key] = stampAttendanceWrite(newAttendance); // U1b: choke point
            invalidateEmployeeStats(empId);
            buildAttendanceIndex(dateStr);
        });

        // ─── Registrar Undo (ambas ramas re-mutan asistencia → coherencia adentro) ───
        UndoManager.push(
            prevWeekAtt,
            `Asistencia de ${emp.name} (${dateStr})`,
            () => {
                if (prevWeekAtt) {
                    state.attendance[key] = stampAttendanceWrite(prevWeekAtt); // U1b
                } else {
                    state.attendance[key] = stampAttendanceWrite({
                        employeeId: empId,
                        date: dateStr,
                        present: false,
                        _isDirty: true
                    });
                }
                invalidateEmployeeStats(empId);
                buildAttendanceIndex(dateStr);
            }
        );

        saveApplicationData({ dateKey: dateStr });

        // El repintado lo agenda batchSetState al cerrar; se elimina la llamada manual.
        state.isProcessingClick = false;
    }
};

// Mantener función antigua por compatibilidad (redirige a nueva)
window.handleWeekCheckClick = (empId, dateStr) => {
    handleWeekCheck(empId, dateStr);
};

window.removeAttendance = (empId, dateStr) => {
    const key = `${empId}-${dateStr}`;
    const emp = state.employees.find(e => e.id === empId);

    // ─── SNAPSHOT antes de eliminar ───
    const prevRemoveAtt = state.attendance[key]
        ? { ...state.attendance[key], positionHours: [...(state.attendance[key].positionHours || [])] }
        : null;

    // ⚡ Fase 4 Paso 5: batchear la baja in-place + la coherencia + el cierre
    // del contextMenu → 1 repintado (antes: uno por cada campo + el manual del final). La
    // coherencia (financiera: present:false cambia las stats) va DENTRO del
    // batch para que el repintado del cierre lea statsCache ya fresco.
    // Judgment Day Fase 1 R1: antes esto era una mutación in-place sin tombstone
    // (deletedAt nunca se seteaba) — mismo intento del usuario que toggleAttendance
    // (uncheck) y deleteCurrentAttendance, que SÍ tombstonean. Sin deletedAt, las
    // notas seguían visibles (NotesCenter/detalle del día filtran por deletedAt, no
    // por .present — U2c) y el registro nunca entraba a la compactación de 60 días
    // (U2d, que sólo mira deletedAt != null). tombstoneAttendanceWrite no zerea
    // hoursWorked/overtimeHours/positionHours a propósito — un registro tombstoneado
    // (present:false + deletedAt) ya se filtra como ausente en todos lados, igual
    // que el patrón existente en toggleAttendance (línea ~1932).
    stateManager.batchSetState(() => {
        if (state.attendance[key]) {
            state.attendance[key] = tombstoneAttendanceWrite(state.attendance[key]);
        }
        invalidateEmployeeStats(empId);
        buildAttendanceIndex(dateStr);
        state.contextMenu = null;
    });

    // ─── Registrar Undo (la restauración también mantiene coherencia) ───
    UndoManager.push(
        prevRemoveAtt,
        `Eliminación de ${emp?.name || empId} (${dateStr})`,
        () => {
            if (prevRemoveAtt) state.attendance[key] = stampAttendanceWrite(prevRemoveAtt); // U1b
            invalidateEmployeeStats(empId);
            buildAttendanceIndex(dateStr);
        }
    );

    // El repintado lo agenda batchSetState al cerrar; se elimina la llamada manual.
    saveApplicationData({ dateKey: dateStr });
};
// Redefinición de markDayAsHoliday eliminada


// ═══ Marcadores de fechas de pago ═══
window.toggleLegend = () => { state.showLegend = !state.showLegend; render(); };
window.setEmployeeFilter = (filter) => {
    // Si se hace click en el filtro ya activo, desactivarlo
    state.employeeFilter = state.employeeFilter === filter ? null : filter;
    render();
};

// ═══════════════════════════════════════════════════════════
// FUNCIONES DE NUBE (Firebase)
// ═══════════════════════════════════════════════════════════

window.uploadToCloud = async function () {
    if(await reviewCloudRecoveryIfNeeded())return;
    const loading = showNotification('📤 Sincronizando historial...', 'loading');
    try {
        const coordinated=await runManualCloudSync(async assertCurrent=>{
            assertCurrent();
            if(await FirebaseService.syncHistory(state.attendance)===false)throw new Error('No se confirmó el historial');
            assertCurrent();
            if(await FirebaseService.saveFullState(state)===false)throw new Error('No se confirmó el estado');
            assertCurrent();
        });
        if(!coordinated.ok){if(coordinated.error)throw coordinated.error;showNotification('Hay otra operación de datos activa o pendiente de revisión.','warning');return;}
        showNotification('✅ Historial y estado sincronizados', 'success');
    } catch (e) {
        console.error('Error al subir a la nube:', e);
        showNotification('❌ Error al sincronizar historial', 'error');
    } finally {
        loading.dismiss();
    }
};

window.downloadFromCloud = async function () {
    if(await reviewCloudRecoveryIfNeeded())return;
    const confirmedContext=captureCloudOperationContext();
    const confirm = await Modal.confirm({
        title: 'Descargar de la nube',
        message: '¿Descargar datos de la nube? Esto fusionará los datos remotos con los locales.',
        confirmText: 'Descargar',
        cancelText: 'Cancelar'
    });
    if (!confirm) return;

    const loading = showNotification('📥 Descargando datos...', 'loading');
    try {
        const coordinated=await runManualCloudSync(async assertCurrent=>{
        const remoteState = await FirebaseService.getFullState();
        assertCurrent();
        if (remoteState) {
            // Fusión simple de metadatos (evitar duplicados por ID)
            const dedup = (arr) => arr ? [...new Map(arr.map(item => [item.id, item])).values()] : [];

            // 🛡️ FIX: en el modelo migrado (schemaVersion>=2) los empleados/cargos/
            // líderes viven en subcolecciones per-doc, NO en data/current (que los
            // tiene vacíos). Leerlos de la fuente correcta; si no, caer al legacy.
            const sv = (typeof remoteState.settings?.schemaVersion === 'number')
                ? remoteState.settings.schemaVersion
                : (typeof remoteState.schemaVersion === 'number' ? remoteState.schemaVersion : 0);

            let remoteEmployees, remotePositions, remoteLeaders;
            if (sv >= 2) {
                // M1: en este camino de FUSIÓN (union con lo local), un fallo de
                // lectura (null) se trata como [] → no se fusiona nada remoto,
                // se conserva lo local. Nunca se blanquea.
                remoteEmployees = (await EmployeeRepository.loadAll()) ?? [];
                remotePositions = (sv >= 3) ? ((await PositionRepository.loadAll()) ?? []) : (remoteState.positions || []);
                remoteLeaders   = (sv >= 3) ? ((await LeaderRepository.loadAll())   ?? []) : (remoteState.leaders || []);

            } else {
                remoteEmployees = remoteState.employees || [];
                remotePositions = remoteState.positions || [];
                remoteLeaders   = remoteState.leaders || [];
            }

            const remoteAttendance = await FirebaseService.getAllAttendance();
            assertCurrent();
            if(sv>=2&&state.settings&&typeof state.settings==='object')state.settings.schemaVersion=sv;
            state.employees = dedup([...state.employees, ...remoteEmployees]);
            state.positions = dedup([...state.positions, ...remotePositions]);
            state.leaders = dedup([...state.leaders, ...remoteLeaders]);

            // Reinstanciar a clases (los repos devuelven objetos planos)
            if (typeof Employee !== 'undefined') state.employees = state.employees.map(e => e instanceof Employee ? e : new Employee(e));
            if (typeof Position !== 'undefined') state.positions = state.positions.map(p => p instanceof Position ? p : new Position(p));
            if (typeof Leader !== 'undefined') state.leaders = state.leaders.map(l => l instanceof Leader ? l : new Leader(l));

            // Cargar historial completo
            state.attendance = mergeAttendanceRecords(state.attendance, remoteAttendance); // U3: merge LWW por-registro
            // Merge de fechas/empleados arbitrarios → coherencia total antes del render().
            invalidateAllStats();
            buildAttendanceIndex();

            render();
            if(await saveToIndexedDB()===false)throw new Error('No se confirmó el guardado local');
            assertCurrent();
            saveApplicationData();
            showNotification('✅ Datos descargados y fusionados', 'success');
        } else {
            showNotification('ℹ️ No hay datos en la nube para descargar', 'info');
        }
        },{confirmedContext});
        if(!coordinated.ok){if(coordinated.error)throw coordinated.error;showNotification('Hay otra operación de datos activa o pendiente de revisión.','warning');}
    } catch (e) {
        console.error('Error al descargar de la nube:', e);
        showNotification('❌ Error al descargar datos', 'error');
    } finally {
        loading.dismiss();
    }
};

// Fase 0.5 (U6): la redefinición débil de window.deleteCloudDataNow que vivía
// acá PISABA al alias de App.Sync.deleteCloudData (definido arriba) — la doble
// confirmación con "BORRAR NUBE" tipeado era código muerto y el botón de
// Ajustes corría una versión de un solo confirm, sin purga de pendientes.
// Eliminada: el alias de la línea ~593 es la única fuente de verdad.

window.manualSync = window.uploadToCloud;
window.toggleAutoSync = () => {
    // Firebase usa tiempo real por defecto, no necesita toggle manual para on/off
    showNotification('💡 Firebase sincroniza automáticamente en tiempo real', 'info');
};

// ═══════════════════════════════════════════════════════════

window.changeEmployeeViewMode = (mode) => {
    state.employeeViewMode = mode;
    render();
};
window.changeReportViewMode = (mode) => {
    state.reportViewMode = mode;
    render();
};
window.setEmployeeStatusFilter = (filter) => {
    state.employeeStatusFilter = filter;
    if (!state.employeeFilters) {
        state.employeeFilters = { search: '', positionId: 'all', leaderId: 'all', status: 'active' };
    }
    state.employeeFilters.status = filter;
    render();
};
window.setEmployeeSearchFilter = (value) => {
    if (!state.employeeFilters) {
        state.employeeFilters = { search: '', positionId: 'all', leaderId: 'all', status: 'active' };
    }
    state.employeeFilters.search = value;
    render();
};
window.setEmployeePositionFilter = (positionId) => {
    if (!state.employeeFilters) {
        state.employeeFilters = { search: '', positionId: 'all', leaderId: 'all', status: 'active' };
    }
    state.employeeFilters.positionId = positionId;
    render();
};
window.setEmployeeLeaderFilter = (leaderId) => {
    if (!state.employeeFilters) {
        state.employeeFilters = { search: '', positionId: 'all', leaderId: 'all', status: 'active' };
    }
    state.employeeFilters.leaderId = leaderId;
    render();
};
// Mapeos de formularios movidos a EmployeesUI.js

// Redundant saveEmployee removed (moved to EmployeesUI.js)

// saveEmployeeData movida a EmployeesUI.js


// window.saveLeader movida a EmployeesUI.js


// Notes Center handlers moved to js/modules/features/notes/NotesController.js (Sprint 3).
// They are still exposed on window.* via registerNotesGlobals() below for
// compatibility with the legacy data-app-fn event delegation.
registerNotesGlobals();
registerExportGlobals();
registerProjectSetupGlobals();
registerProjectReconciliationGlobals();
registerP2PRosterGlobals();
registerProfileGlobals();
registerLoansGlobals();
registerPettyCashGlobals();

// 🌤️ Weather: chip + panel handlers, outside-click closer, initial refresh.
//    AttendanceUI reads window.WeatherChip / WeatherChipWithPanel lazily, so
//    we expose those here as well — keeps AttendanceUI free of the import.
window.WeatherChip = WeatherChip;
window.WeatherChipWithPanel = WeatherChipWithPanel;
window.WeatherBar = WeatherBar;
registerWeatherGlobals();

// Register the real adapter now. Provider selection and the initial refresh
// happen only after loadApplicationData() restores the saved settings below.
// That keeps startup nonblocking and avoids a duplicate pre-hydration fetch.
(function _wireWeatherAdapter() {
    try {
        registerWeatherAdapter('weatherapi', WeatherApiAdapter);
    } catch (err) {
        if (window.debug) window.debug.log(`Weather adapter registration: ${err.message}`);
    }
})();

// 🛡️ Surface the active Service Worker's CACHE_VERSION in state so the
//    Ajustes footer can show it next to the app version. Updates again
//    whenever a new SW activates (deploy / cache bump).
monitorSWVersion(state, render);

// Expose payroll-section HTML generators on window so the Profile module can
// call into them without circular imports. These generators stay in app.js
// because they're tightly coupled to ~30 deduction/bonus/advance handlers
// that aren't part of Sprint 6's scope.
window.generateDeductionsHTML = generateDeductionsHTML;
window.generateBonusesHTML = generateBonusesHTML;
window.generateAdvancesHTML = generateAdvancesHTML;


// Sistema de confirmación modal (reemplaza alert y confirm)
window.showConfirm = (options) => {
    Modal.confirm({
        title: options.title || '¿Estás seguro?',
        message: options.message || '',
        confirmText: options.confirmText || 'Confirmar',
        cancelText: options.cancelText || 'Cancelar',
        type: options.type || 'warning',
        onConfirm: options.onConfirm || (() => { }),
        onCancel: () => {
            if (options.onCancel) options.onCancel();
        }
    });
};

// Funciones obsoletas (compatibilidad)
window.closeConfirmDialog = () => { };
window.confirmAction = () => { };

// Función mejorada de notificación (ya existía pero la mejoramos)
window.showAlert = (message, type = 'info') => {
    showNotification(message, type);
};

// ✅ wasEmployeeActiveOnDate migrado a js/modules/utils/DateUtils.js

// ✅ wasEmployeeActiveInRange migrado a js/modules/utils/DateUtils.js

// Funciones de posiciones y estados movidas a EmployeesUI.js

// Funciones de posiciones y estados se manejan ahora íntegramente en EmployeesUI.js


document.addEventListener('click', (e) => {
    // Cerrar context menu si clic fuera, PERO no si el clic fue sobre el checkbox
    // que lo abre (el handler del checkbox necesita poder establecer state.contextMenu
    // sin que este listener lo cierre inmediatamente — antes del refactor a event
    // delegation, esto se evitaba con stopPropagation en el onclick inline).
    if (state.contextMenu
        && !e.target.closest('.context-menu')
        && !e.target.closest('.check-container')
        && !e.target.closest('.week-check-wrapper')) {
        state.contextMenu = null;
        render();
    }
    // 🛡️ NOTE: the date-picker outside-click handler lives at line ~351 and
    // uses the current `.pill-display` / `.calendar-picker` / `.calendar-picker-popup`
    // class names. A previous duplicate handler here referenced obsolete classes
    // (`.date-display`, `.date-picker-popup`) that no longer exist, so it
    // closed the picker on the same click that opened it. Removed in favor of
    // the single canonical handler.
});

// ============================================
// INDICADOR DE SINCRONIZACIÓN
// ============================================

function SyncIndicator() {
    return SyncUI.SyncIndicator();
}

// UI Components


function BottomNavigation() {
    return chooseBottomNav(state, {
        icons,
        voiceAvailable: voiceMvp.isAvailable(),
        online: typeof navigator === 'undefined' || navigator.onLine !== false,
        micDenied: isMicDenied()
    });
}

/**
 * 🏠 SIDEBAR NAVIGATION (desktop ≥1024px)
 *
 * Mirrors `BottomNavigation()` but rendered as a left-side rail. Uses the
 * same `data-app-fn="changeTab"` delegation, so every existing handler
 * (tab switching, scroll preservation, etc.) works without changes.
 *
 * Visibility is controlled entirely by CSS in `css/sidebar-shell.css`:
 *   - `body.has-sidebar` (already toggled by RenderManager)
 *   - hidden below 1024px
 *
 * Audit references: replaces the bottom-nav at desktop widths (audit
 * opportunity O1) and fixes the wasted horizontal space that the original
 * audit flagged on Asistencia.
 */
// Shortcut helpers that switch the main tab AND set the appropriate sub-tab
// in one go, so the sidebar can "deep link" into Cuentas por Cobrar /
// Calendario without the user needing two clicks.
window.openCuentasPorCobrar = () => {
    if (state) state.payrollViewMode = 'ledger';
    if (typeof window.changeTab === 'function') window.changeTab('export');
};

// 🟢 Badge de sincronización (Fase 3.2 + ajuste UX consolidado) —
// invocado desde el Header. Modo compacto: SOLO el icono, el texto va
// al tooltip (title). El estado se comunica enteramente por el icono y
// el color:
//   ✅ verde   = totalmente sincronizado.
//   🕒 ámbar  = aún sincronizando o desactualizado.
//   ❌ rojo   = error.
//   🔌 rojo   = sin conexión a Internet.
//   👤 gris   = sin sesión.
let badgeQueue;
let queueRequest = 0;
function readBadgeQueue() {
    return badgeQueue?.uid === window.currentUser?.uid && canDrainOwner()
        ? badgeQueue?.summary || {unknown:true} : {unknown:true};
}
async function updateBadgeQueue() {
    const request = ++queueRequest;
    const uid = window.currentUser?.uid;
    badgeQueue = null;
    if (!uid) return;
    const summary = await MainSyncStore.summary().catch(() => null);
    if (request !== queueRequest || uid !== window.currentUser?.uid) return;
    badgeQueue = {uid,summary};
    SyncStatus.refresh();
}
window.renderSyncStatusBadgeForHeader = () => {
    // Sin sesión el badge DESAPARECE: no hay nada que sincronizar y el login
    // se hace desde el botón "Iniciar sesión" (avatar). Ver AuthHeaderTests.
    if (!window.currentUser) return '';
    const badge = renderSyncStatusBadge({
        ...readBadgeQueue(),
        lastSyncedAt: SyncStatus.getLastSyncedAt(),
        hasError:     SyncStatus.hasError(),
        isSyncing:    SyncStatus.isSyncing(),
        isAuthenticated: true,
        isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
        compact: true
    });
    // Una sola función: tocar el badge = Sincronizar ahora (girar → ✓/✗).
    // NADA de abrir el CS acá (eso es el avatar) ni reanudar/reintentar en el
    // mismo clic (ese doble comportamiento era el problema).
    return `
        <button type="button"
                class="header-sync-center-btn"
                data-app-fn="syncFirebaseNow"
                aria-label="Sincronizar ahora"
                title="Sincronizar ahora">
            ${badge}
        </button>
    `;
};

// Conectar el live updater una sola vez al cargar app.js.
// Re-renderiza el badge cada 5s y en cada cambio de SyncStatus (sin trigger
// de render() global, que sería costoso).
if (typeof window !== 'undefined') {
    // El badge SOLO informa y hace live-refresh. NADA de handlers de clic acá:
    // tocar el badge = Sincronizar ahora (data-app-fn del wrapper, ver
    // renderSyncStatusBadgeForHeader). Reanudar la pausa y reintentar errores
    // se hacen desde el Centro de Sincronización (toggles + Sincronizar ahora),
    // al que se entra por el avatar. Esto elimina el doble comportamiento
    // (abrir modal Y ejecutar acción en el mismo clic) que confundía.
    attachLiveBadge({
        getQueue: readBadgeQueue,
        getAuth:          () => !!window.currentUser,
        getOnline:        () => typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
        getUploadPaused:  () => SYNC_PAUSE_ENABLED && isSyncPaused(),
        compact:          true  // El header usa modo icono-solo
    });
    // Cuando cambia el estado de conexión, refrescar inmediatamente.
    window.addEventListener('online', () => SyncStatus.refresh());
    window.addEventListener('offline', () => SyncStatus.refresh());
}
window.openCalendarioAjustes = () => {
    if (state) state.settingsActiveTab = 'calendar';
    if (typeof window.changeTab === 'function') window.changeTab('settings');
};

window.openDatosAjustes = () => {
    if (state) state.settingsActiveTab = 'data';
    if (typeof window.changeTab === 'function') {
        window.changeTab('settings');
    }
    // Si hay un usuario logueado en Firebase, cargar las snapshots de forma asíncrona
    if (window.currentUser && typeof FirebaseService !== 'undefined') {
        setTimeout(async () => {
            try {
                state.isLoadingSnapshots = true;
                if (typeof render === 'function') render();
                const snaps = await FirebaseService.listSnapshots();
                state.snapshots = snaps;
                state.isLoadingSnapshots = false;
                if (typeof render === 'function') render();
            } catch (e) {
                console.error('Error cargando snapshots en openDatosAjustes:', e);
                state.isLoadingSnapshots = false;
                if (typeof render === 'function') render();
            }
        }, 100);
    }
};

window.openNomina = () => {
    if (state) state.payrollViewMode = 'generator';
    if (typeof window.changeTab === 'function') window.changeTab('export');
};

window.openAjustesGenerales = () => {
    if (state) state.settingsActiveTab = 'general';
    if (typeof window.changeTab === 'function') window.changeTab('settings');
};

// Tests (solo con el modo desarrollador; sin él SettingsUI cae en General).
window.openTestsAjustes = () => {
    stateManager.batchSetState(() => {
        state.settingsActiveTab = 'tests';
    });
    if (typeof window.changeTab === 'function') window.changeTab('settings');
};

window.openEmpleadosPersonal = () => {
    if (state) state.employeeViewMode = 'employees';
    if (typeof window.changeTab === 'function') window.changeTab('employees');
};

window.openLideresPersonal = () => {
    if (state) state.employeeViewMode = 'leaders';
    if (typeof window.changeTab === 'function') window.changeTab('employees');
};

window.openPuestosPersonal = () => {
    if (state) state.employeeViewMode = 'positions';
    if (typeof window.changeTab === 'function') window.changeTab('employees');
};

window.openHistorialNomina = () => {
    if (state) state.payrollViewMode = 'history';
    if (typeof window.changeTab === 'function') window.changeTab('export');
};

window.toggleSidebarPersonal = () => {
    if (!state) return;
    if (state.activeTab !== 'employees' && state.activeTab !== 'positions') {
        stateManager.batchSetState(() => {
            state.sidebarPersonalOpen = true;
        });
        window.openEmpleadosPersonal();
    } else {
        stateManager.batchSetState(() => {
            state.sidebarPersonalOpen = !state.sidebarPersonalOpen;
        });
        if (typeof render === 'function') render();
    }
};

window.toggleSidebarFinancial = () => {
    if (!state) return;
    const isFinancialActive = state.activeTab === 'export' || state.activeTab === 'pettycash';
    if (!isFinancialActive) {
        stateManager.batchSetState(() => {
            state.sidebarFinancialOpen = true;
        });
        window.openNomina();
    } else {
        stateManager.batchSetState(() => {
            state.sidebarFinancialOpen = !state.sidebarFinancialOpen;
        });
        if (typeof render === 'function') render();
    }
};

function SidebarNavigation() {
    const t = state.activeTab;
    const cls = (...tabs) => tabs.includes(t) ? 'sidebar-item active' : 'sidebar-item';

    // Live counts for badges
    const { activeEmployees, activeLoans } = getScopedSidebarCounters(state, peekEntityScope());

    // Submenu persistence states
    if (state.sidebarPersonalOpen === undefined) {
        state.sidebarPersonalOpen = (state.activeTab === 'employees' || state.activeTab === 'positions');
    }
    if (state.sidebarFinancialOpen === undefined) {
        state.sidebarFinancialOpen = (state.activeTab === 'export' || state.activeTab === 'pettycash');
    }

    const isPersonalActive = state.activeTab === 'employees' || state.activeTab === 'positions';
    const isNomina = state.activeTab === 'export' && (!state.payrollViewMode || state.payrollViewMode === 'generator');
    const isCuentas = state.activeTab === 'export' && state.payrollViewMode === 'ledger';
    const isHistorial = state.activeTab === 'export' && state.payrollViewMode === 'history';
    const isPettyCash = state.activeTab === 'pettycash';
    const isFinancialActive = state.activeTab === 'export' || isPettyCash;

    // "Datos" is active when on Ajustes with the data sub-tab
    const isData = state.activeTab === 'settings' && state.settingsActiveTab === 'data';
    const dataCls = isData ? 'sidebar-item active' : 'sidebar-item';

    // "Calendario" is active when on Ajustes with the calendar sub-tab
    const isCal = state.activeTab === 'settings' && state.settingsActiveTab === 'calendar';
    const calCls = isCal ? 'sidebar-item active' : 'sidebar-item';

    // "Ajustes" (General) is active when on settings but not calendar or data
    const isAjustes = state.activeTab === 'settings' && !isCal && !isData;
    const ajustesCls = isAjustes ? 'sidebar-item active' : 'sidebar-item';

    const badge = (n) => n > 0 ? `<span class="sidebar-badge">${n}</span>` : '';

    const chevron = (isOpen) => `
        <svg class="sidebar-chevron ${isOpen ? 'is-open' : ''}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="13" height="13" aria-hidden="true">
            <path d="M6 12l4-4-4-4"/>
        </svg>`;

    return `<aside class="app-sidebar" aria-label="Navegación principal">
                <!-- Logo/Branding Box -->
                <div class="sidebar-brand-box">
                    <img src="feature_graphic (Custom) (1).jpeg" alt="Logo">
                </div>
                <button class="${cls('attendance')}" type="button" data-app-fn="changeTab" data-arg="attendance" aria-label="Asistencia" title="Asistencia">
                    <span class="sidebar-icon">${icons.get('attendance')}</span>
                    <span class="sidebar-label">Asistencia</span>
                    ${badge(activeEmployees)}
                </button>
                <button class="${isPersonalActive ? 'sidebar-item active' : 'sidebar-item'}" type="button" data-app-fn="toggleSidebarPersonal" aria-label="Personal" title="Personal (alternar submenú)">
                    <span class="sidebar-icon">${icons.get('personnel')}</span>
                    <span class="sidebar-label">Personal</span>
                    ${chevron(state.sidebarPersonalOpen)}
                </button>
                <div class="sidebar-subitems-wrapper ${state.sidebarPersonalOpen ? 'is-open' : ''}">
                    <div class="sidebar-subitems">
                        <button class="sidebar-item ${state.employeeViewMode === 'employees' || !state.employeeViewMode ? 'active' : ''}" type="button" data-app-fn="openEmpleadosPersonal" aria-label="Empleados" title="Empleados">
                            <span class="sidebar-icon" style="font-size: 14px;">👥</span>
                            <span class="sidebar-label">Empleados</span>
                        </button>
                        <button class="sidebar-item ${state.employeeViewMode === 'leaders' ? 'active' : ''}" type="button" data-app-fn="openLideresPersonal" aria-label="Líderes" title="Líderes">
                            <span class="sidebar-icon" style="font-size: 14px;">🔑</span>
                            <span class="sidebar-label">Líderes</span>
                        </button>
                        <button class="sidebar-item ${state.employeeViewMode === 'positions' ? 'active' : ''}" type="button" data-app-fn="openPuestosPersonal" aria-label="Puestos" title="Puestos">
                            <span class="sidebar-icon" style="font-size: 14px;">💼</span>
                            <span class="sidebar-label">Puestos</span>
                        </button>
                    </div>
                </div>
                <button class="${cls('employee-report','dashboard')}" type="button" data-app-fn="changeTab" data-arg="employee-report" aria-label="Reportes" title="Reportes">
                    <span class="sidebar-icon">${icons.get('reports')}</span>
                    <span class="sidebar-label">Reportes</span>
                </button>
                <button class="${isFinancialActive ? 'sidebar-item active' : 'sidebar-item'}" type="button" data-app-fn="toggleSidebarFinancial" aria-label="Financiero" title="Financiero (alternar submenú)">
                    <span class="sidebar-icon" style="font-size: 16px;">🧮</span>
                    <span class="sidebar-label">Financiero</span>
                    ${!state.sidebarFinancialOpen ? badge(activeLoans) : ''}
                    ${chevron(state.sidebarFinancialOpen)}
                </button>
                <div class="sidebar-subitems-wrapper ${state.sidebarFinancialOpen ? 'is-open' : ''}">
                    <div class="sidebar-subitems">
                        <button class="sidebar-item ${isNomina ? 'active' : ''}" type="button" data-app-fn="openNomina" aria-label="Nómina" title="Nómina">
                            <span class="sidebar-icon">${icons.get('payroll')}</span>
                            <span class="sidebar-label">Nómina</span>
                        </button>
                        <button class="sidebar-item ${isCuentas ? 'active' : ''}" type="button" data-app-fn="openCuentasPorCobrar" aria-label="Préstamos / Adelantos" title="Préstamos / Adelantos">
                            <span class="sidebar-icon">💳</span>
                            <span class="sidebar-label">Préstamos / Adelantos</span>
                            ${badge(activeLoans)}
                        </button>
                        <button class="sidebar-item ${isHistorial ? 'active' : ''}" type="button" data-app-fn="openHistorialNomina" aria-label="Historial de Nómina" title="Historial de Nómina">
                            <span class="sidebar-icon">📜</span>
                            <span class="sidebar-label">Historial</span>
                        </button>
                        <button class="sidebar-item ${isPettyCash ? 'active' : ''}" type="button" data-app-fn="changeTab" data-arg="pettycash" aria-label="Caja Chica" title="Caja Chica">
                            <span class="sidebar-icon">${icons.get('dollar')}</span>
                            <span class="sidebar-label">Caja Chica</span>
                        </button>
                    </div>
                </div>
                <div class="sidebar-divider"></div>
                <div class="sidebar-section">Sistema</div>
                <button class="${ajustesCls}" type="button" data-app-fn="openAjustesGenerales" aria-label="Ajustes" title="Ajustes">
                    <span class="sidebar-icon">${icons.get('settings')}</span>
                    <span class="sidebar-label">Ajustes</span>
                </button>
                <button class="${calCls}" type="button" data-app-fn="openCalendarioAjustes" aria-label="Calendario" title="Calendario">
                    <span class="sidebar-icon">📅</span>
                    <span class="sidebar-label">Calendario</span>
                </button>
                <button class="${dataCls}" type="button" data-app-fn="openDatosAjustes" aria-label="Datos" title="Datos">
                    <span class="sidebar-icon">${icons.get('save')}</span>
                    <span class="sidebar-label">Datos</span>
                </button>
                <div class="sidebar-foot">
                    <span class="sidebar-foot-dot"></span>
                    <div>
                        <div class="sidebar-foot-title">v${APP_CONFIG.VERSION}</div>
                        <div class="sidebar-foot-sub">build ${formatBuild(BUILD).display}</div>
                    </div>
                </div>
            </aside>`;
}

/**
 * 🧭 ATTENDANCE PAGE TITLE — compact contextual header above the day view.
 *
 * Renders the big "Asistencia diaria · <fecha>" h1 plus a sub-line showing
 * how many active employees there are and the default-hours setting. Hidden
 * on small screens via CSS to keep the mobile experience unchanged.
 */
function AttendancePageTitle() {
    // 📌 La fecha del título es una COPIA EXACTA de la que muestra la píldora de
    // navegación (DateControls): mismo formateador, misma lógica día/semana,
    // sin ningún cálculo de fecha propio. Antes hacía `new Date(state.selectedDate)`
    // que, con selectedDate como string, se parseaba en UTC y en zonas negativas
    // (UTC-4, RD) mostraba el día anterior. Reusar formatDateShort/getWeekRangeText
    // elimina cualquier divergencia posible con el resto de la pantalla.
    const dateLabel = state.viewMode === 'week'
        ? pillWeekRange(state.selectedDate)
        : formatDateShort(state.selectedDate);
    const activeCount = (state.employees || []).filter(e => e.active !== false).length;
    const defaultHours = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
    const modeLabel = state.viewMode === 'week' ? 'Semanal' : 'Diaria';
    return `<div class="page-title-row">
                <div>
                    <h1 class="page-title">Asistencia ${modeLabel.toLowerCase()} · <span class="page-title-accent">${escapeHTML(dateLabel)}</span></h1>
                    <div class="page-title-sub">${activeCount} trabajadores activos · Horas por defecto: <b>${defaultHours}h</b></div>
                </div>
            </div>`;
}

/**
 * 🪟 ATTENDANCE DETAIL PANEL (right column of the desktop split view)
 *
 * Phase-2 of the desktop redesign: renders a sticky right-side panel
 * with the currently-selected employee's at-a-glance info. Hidden on
 * <1024px via CSS. Used only on the Asistencia screen.
 *
 * Selection state lives in `state.selectedDetailEmployeeId`. If null
 * (first render), defaults to the first ACTIVE employee.
 */
function AttendanceDetailPanel() {
    try { return _AttendanceDetailPanelInner(); }
    catch (err) {
        // Defensive: if the detail panel throws, return an empty aside instead of
        // taking down the entire Asistencia render. The error is still logged so
        // the team can see it.
        console.error('❌ AttendanceDetailPanel falló:', err);
        return `<aside class="attendance-detail" data-error="1"></aside>`;
    }
}

function _AttendanceDetailPanelInner() {
    if (!state.employees || state.employees.length === 0) {
        return `<aside class="attendance-detail empty">
            <div class="detail-empty-state">
                <div class="detail-empty-icon">👥</div>
                <div class="detail-empty-title">Aún no hay empleados</div>
                <div class="detail-empty-sub">Crea uno desde la pestaña Personal para ver su detalle aquí.</div>
            </div>
        </aside>`;
    }

    // F1 R02: selects/fallbacks only in active scope, without destructive
    // global filtering (state.employees stays untouched for other views).
    // Flag OFF ⇒ entityInScope identidad (paridad legacy exacta).
    const scopedDetailEmployees = state.employees.filter(emp => entityInScope(emp));
    if (scopedDetailEmployees.length === 0) {
        return `<aside class="attendance-detail empty">
            <div class="detail-empty-state">
                <div class="detail-empty-icon">👥</div>
                <div class="detail-empty-title">Sin empleados en esta obra</div>
                <div class="detail-empty-sub">Crea uno desde la pestaña Personal para ver su detalle aquí.</div>
            </div>
        </aside>`;
    }

    // Resolve the selected employee — fall back to first active, then first (scoped only).
    const selId = getEffectiveAttendanceDetailEmployeeId();
    let emp = selId ? scopedDetailEmployees.find(e => e.id === selId) : null;
    if (!emp) emp = scopedDetailEmployees.find(e => e.active !== false) || scopedDetailEmployees[0];

    // Normalise positions array (older records may only have positionId)
    if (!emp.positions) emp.positions = emp.positionId ? [emp.positionId] : [];

    // F1 R02: posiciones del detalle limitadas a la obra activa
    // (OFF ⇒ entityInScope identidad ⇒ paridad legacy exacta).
    const scopedDetailPositions = (state.positions || []).filter(p => entityInScope(p));

    // ----- Build position chips -----
    const positionChips = (emp.positions || []).map(pid => {
        const pos = scopedDetailPositions.find(p => p.id === pid);
        if (!pos) return '';
        const color = pos.color || '#64748b';
        return `<span class="detail-pos-chip" style="color:${color};border-color:${color};">
            <span class="detail-pos-dot" style="background:${color};"></span>${escapeHTML(pos.name || 'Posición')}
        </span>`;
    }).join('');

    const today = parseDate(getDateKey(state.selectedDate));
    const { periodStart, periodEnd, cutoff, mode: rangeMode } = resolveAttendanceDetailRange(
        getActivePayrollSettings(state).payPeriod, today
    );
    const rangeStart = parseDate(periodStart);
    const rangeEnd = parseDate(periodEnd);
    const iterEnd = parseDate(cutoff);

    let periodHours = 0;
    let periodDays = 0;
    let overtimeHours = 0;
    const regularHours = normalizeRegularHoursPerDay(getActivePayrollSettings(state).regularHoursPerDay);
    try {
        for (let d = new Date(rangeStart); d <= iterEnd; d.setDate(d.getDate() + 1)) {
            const dk = getDateKey(new Date(d));
            // F1 R02: registro de asistencia fuera de la obra activa ⇒ vacío
            // (Flag OFF ⇒ entityInScope identidad ⇒ paridad legacy exacta).
            const attRaw = state.attendance[`${emp.id}-${dk}`];
            const att = (attRaw && entityInScope(attRaw)) ? attRaw : null;
            if (att?.present && att.deletedAt == null) {
                const workedHours = Number(att.hoursWorked) || 0;
                const dailyTargetHours = resolveDailyTargetHours(dk, getActiveDayHours(state), regularHours);
                periodDays++;
                periodHours += workedHours;
                if (workedHours > dailyTargetHours) overtimeHours += (workedHours - dailyTargetHours);
            }
        }
    } catch (e) { /* defensive */ }

    // ----- Visual summary cards: current week + period hours progress -----
    const holidays = getActivePayrollSettings(state).holidays || [];
    const firstWorkPosId = emp.positions?.[0];
    const firstWorkPos = scopedDetailPositions.find(p => p.id === firstWorkPosId);
    const employeeWorkingDays = (
        emp.customWorkingDays?.[firstWorkPosId]
        || firstWorkPos?.workingDays
        || [1, 2, 3, 4, 5, 6]
    );
    const worksOnDay = (date) => {
        if (!Array.isArray(employeeWorkingDays) || employeeWorkingDays.length === 0) return true;
        return employeeWorkingDays.includes(date.getDay());
    };
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7)); // Monday
    let weekPresentDays = 0;
    let weekWorkDays = 0;
    const weekLabels = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
    const weekDots = [];
    for (let i = 0; i < 7; i++) {
        const day = new Date(weekStart);
        day.setDate(weekStart.getDate() + i);
        const dk = getDateKey(day);
        const isWorkDay = worksOnDay(day) && !holidays.includes(dk);
        // F1 R02: registro fuera de la obra activa ⇒ día sin asistencia.
        const attRaw = state.attendance[`${emp.id}-${dk}`];
        const att = (attRaw && entityInScope(attRaw)) ? attRaw : null;
        const checkColor = getCheckColor(att, day);
        if (isWorkDay) weekWorkDays++;
        if (isWorkDay && att?.present) weekPresentDays++;
        weekDots.push(`
            <div class="detail-week-day ${att?.present ? `present ${checkColor}` : ''} ${!isWorkDay ? 'rest' : ''}">
                <span>${weekLabels[i]}</span>
                <i aria-hidden="true"></i>
            </div>
        `);
    }
    const weekAttendancePct = weekWorkDays > 0 ? Math.round((weekPresentDays / weekWorkDays) * 100) : 0;

    let periodTargetHours = 0;
    for (let d = new Date(rangeStart); d <= rangeEnd; d.setDate(d.getDate() + 1)) {
        const dk = getDateKey(new Date(d));
        if (worksOnDay(d) && !holidays.includes(dk)) {
            periodTargetHours += resolveDailyTargetHours(dk, getActiveDayHours(state), regularHours);
        }
    }
    const periodHoursPct = periodTargetHours > 0
        ? Math.min(100, Math.round((periodHours / periodTargetHours) * 100))
        : 0;

    // Sueldo del período con el mismo cálculo de Nómina (sueldo propio por
    // posición, por hora o por día, extra, feriados y días libres), hasta el
    // día seleccionado.
    const earnings = computeAttendanceDetailEarnings(state, emp.id, periodStart, cutoff);
    const salaryPositions = earnings.breakdown.filter(item => Number(item.subtotal) > 0);
    const salaryNote = !earnings.available
        ? 'No disponible'
        : salaryPositions.length > 1
            ? salaryPositions.map(item => `${item.positionName || 'Posición'} ${(Number(item.subtotal) || 0).toLocaleString('es-DO', { maximumFractionDigits: 0 })}`).join(' · ')
            : 'Bruto según Nómina';

    // Pending loan balance — use the canonical active refinance contract.
    let pendingLoanBalance = 0;
    let activeLoanCount = 0;
    let nextLoanDueDate = null;
    try {
        (emp.loans || []).forEach(loan => {
            if (loan.status !== 'active') return;
            activeLoanCount++;
            pendingLoanBalance += getBalance(loan);
            const nextCharge = getPayrollDeductionOptions(loan)[0];
            if (nextCharge?.dueDate && (!nextLoanDueDate || nextCharge.dueDate < nextLoanDueDate)) {
                nextLoanDueDate = nextCharge.dueDate;
            }
        });
        pendingLoanBalance = Math.round(pendingLoanBalance * 100) / 100;
    } catch (_) { pendingLoanBalance = 0; }
    const nextLoanDueLabel = nextLoanDueDate
        ? parseDate(nextLoanDueDate).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })
        : 'Sin cuota programada';

    // Format the range for display (e.g. "1 may – 21 may 2026")
    const rangeLabel = (() => {
        const optsShort = { day: 'numeric', month: 'short' };
        const optsFull = { day: 'numeric', month: 'short', year: 'numeric' };
        const sameYear = rangeStart.getFullYear() === rangeEnd.getFullYear();
        return `${rangeStart.toLocaleDateString('es', sameYear ? optsShort : optsFull)} – ${rangeEnd.toLocaleDateString('es', optsFull)}`;
    })();
    const rangeNote = rangeMode === 'period'
        ? `Período · ${escapeHTML(rangeLabel)} · acumulado al ${escapeHTML(formatDateShort(today))}`
        : `Mes consultado · ${escapeHTML(rangeLabel)} · acumulado al ${escapeHTML(formatDateShort(today))} <span style="color:#f59e0b;font-weight:600;">(configura el período en Ajustes → Calendario)</span>`;

    const detailInteractivePanel = renderAttendanceDetailWorkPanel(emp, today);

    // ----- Status pill -----
    const isActive = emp.active !== false;
    const statusPill = isActive
        ? `<span class="detail-status-pill ok"><span class="detail-status-dot"></span>Activo</span>`
        : `<span class="detail-status-pill off"><span class="detail-status-dot"></span>Inactivo</span>`;

    // ----- Format money -----
    const money = (n) => '$' + (Number(n) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    return `<aside class="attendance-detail" data-emp-id="${emp.id}">
        <div class="detail-card">
            <div class="detail-head">
                ${AttendanceDetailAvatar(emp)}
                <div class="detail-head-meta">
                    <div class="detail-name">${escapeHTML(emp.name || 'Sin nombre')}</div>
                    <div class="detail-sub">#${escapeHTML(String(emp.number || '—'))}${positionChips ? ' · ' + positionChips : ''}</div>
                </div>
                ${statusPill}
            </div>

            <div class="detail-stat-grid">
                <div class="detail-stat detail-week-stat">
                    <div class="detail-progress-title">Asistencia esta semana</div>
                    <div class="detail-week-days">
                        ${weekDots.join('')}
                    </div>
                    <div class="detail-progress-footer">
                        <span><strong>${weekPresentDays}</strong> / ${weekWorkDays} días asistidos</span>
                        <strong>${weekAttendancePct}%</strong>
                    </div>
                </div>
                <div class="detail-stat detail-hours-progress-stat">
                    <div class="detail-progress-head">
                        <div class="detail-progress-title">Horas del período</div>
                        <strong>${periodHoursPct}%</strong>
                    </div>
                    <div class="detail-hours-value">
                        <strong>${periodHours}h</strong>
                        <span>/ ${periodTargetHours}h</span>
                    </div>
                    <div class="detail-progress-track" aria-hidden="true">
                        <span style="width:${periodHoursPct}%;"></span>
                    </div>
                    <div class="detail-progress-note">Meta del período: ${periodTargetHours}h</div>
                </div>
                <div class="detail-stat detail-finance-stat salary">
                    <div class="detail-finance-icon salary" aria-hidden="true">$</div>
                    <div class="detail-finance-copy">
                    <div class="detail-stat-label">Salario (período)</div>
                    <div class="detail-stat-value ${earnings.available ? 'ok' : 'muted'}">${earnings.available ? money(earnings.gross) : '—'}</div>
                    <div class="detail-stat-sub">${escapeHTML(salaryNote)}</div>
                    </div>
                </div>
                <div class="detail-stat detail-finance-stat loan">
                    <div class="detail-finance-icon loan" aria-hidden="true"><span></span></div>
                    <div class="detail-finance-copy">
                    <div class="detail-stat-label">Préstamo pendiente${activeLoanCount > 1 ? ` (${activeLoanCount})` : ''}</div>
                    <div class="detail-stat-value ${pendingLoanBalance > 0 ? 'warn' : 'muted'}">${money(pendingLoanBalance)}</div>
                    <div class="detail-stat-sub">Próx. cuota: ${escapeHTML(nextLoanDueLabel)}</div>
                    </div>
                </div>
            </div>
            <div class="detail-range-note">${rangeNote}${overtimeHours > 0 ? ` · <span style="color:#f59e0b;">⚡ ${overtimeHours}h extras</span>` : ''}</div>

            ${detailInteractivePanel}

            <div class="detail-actions">
                <button class="detail-btn loan-shortcut" type="button" data-app-fn="openAttendanceEmployeeLoans" data-arg="${emp.id}">Préstamos</button>
                <button class="detail-btn ghost" type="button" data-app-fn="openEmployeeProfile" data-arg="${emp.id}">
                    📋 Ver perfil completo
                </button>
            </div>
        </div>
    </aside>`;
}

function getAttendanceDetailPositionHours(emp, att, positionIdsOverride) {
    // F1 R02: positionIdsOverride permite al detalle limitar las posiciones a
    // la obra activa (OFF ⇒ identidad ⇒ paridad legacy exacta).
    const positionIds = positionIdsOverride || ((emp.positions && emp.positions.length > 0)
        ? emp.positions
        : (emp.positionId ? [emp.positionId] : []));

    if (att?.positionHours?.length) {
        return positionIds.map(pid => {
            const ph = att.positionHours.find(item => item.positionId === pid);
            return {
                positionId: pid,
                hours: Number(ph?.hours || 0),
                overtimeHours: Number(ph?.overtimeHours || 0)
            };
        });
    }

    return positionIds.map((pid, idx) => ({
        positionId: pid,
        hours: idx === 0 ? Number(att?.hoursWorked || 0) : 0,
        overtimeHours: idx === 0 ? Number(att?.overtimeHours || 0) : 0
    }));
}

function renderAttendanceDetailWorkPanel(emp, selectedDate) {
    const activeTab = state.attendanceDetailPanelTab || 'calendar';
    const selectedDateKey = getDateKey(selectedDate);
    const calendarMonth = state.attendanceDetailCalendarMonth instanceof Date
        ? state.attendanceDetailCalendarMonth
        : new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
    // F1 R02: registro fuera de la obra activa ⇒ panel del día se ve vacío
    // (Flag OFF ⇒ entityInScope identidad ⇒ paridad legacy exacta).
    const attRaw = state.attendance[`${emp.id}-${selectedDateKey}`];
    const att = (attRaw && entityInScope(attRaw)) ? attRaw : {};
    // F1 R02: posiciones del panel del día limitadas a la obra activa
    // (mismo fallback legacy positions→positionId, luego filtro scoped).
    const scopedDetailPosIds = new Set((state.positions || []).filter(p => entityInScope(p)).map(p => p.id));
    const baseDetailPositionIds = (emp.positions && emp.positions.length > 0)
        ? emp.positions
        : (emp.positionId ? [emp.positionId] : []);
    const scopedDetailPositionIds = baseDetailPositionIds.filter(pid => scopedDetailPosIds.has(pid));
    const positionHours = getAttendanceDetailPositionHours(emp, att, scopedDetailPositionIds);
    const totalHours = positionHours.reduce((sum, ph) => sum + Number(ph.hours || 0), 0);
    const totalOvertime = positionHours.reduce((sum, ph) => sum + Number(ph.overtimeHours || 0), 0);
    const selectedLabel = selectedDate.toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' });

    const tabButton = (tab, label) => `
        <button type="button"
                class="detail-panel-tab ${activeTab === tab ? 'active' : ''}"
                data-app-fn="setAttendanceDetailPanelTab"
                data-arg="${tab}">
            ${label}
        </button>
    `;

    const calendarContent = AttendanceDetailCalendar({
        employee: emp,
        selectedDate,
        calendarMonth,
        activeView: state.attendanceDetailCalendarView,
        payPeriod: getActivePayrollSettings(state).payPeriod
    });

    const hoursContent = `
        <div class="detail-hours-editor" data-emp-id="${emp.id}">
            <div class="detail-hours-editor-head">
                <div>
                    <span>Fecha activa</span>
                    <strong>${escapeHTML(selectedLabel)}</strong>
                </div>
                <span class="detail-hours-state ${att.present ? 'present' : 'absent'}">
                    ${att.present ? 'Con asistencia' : 'Sin asistencia'}
                </span>
            </div>

            <div class="detail-position-hours-list">
                ${positionHours.length ? positionHours.map(ph => {
                    // F1 R02: posiciones del editor limitadas a la obra activa.
                    const pos = (state.positions || []).find(p => p.id === ph.positionId && entityInScope(p));
                    const color = pos?.color || '#06b6d4';
                    const positionSalary = pos?.salaryConfig?.amount ?? pos?.baseSalary ?? 0;
                    const config = pos?.salaryConfig || { amount: positionSalary, period: 'month', workDays: [] };
                    const display = payrollService.formatSalaryDisplay(config);
                    return `
                        <div class="detail-position-hours-card" style="--pos-color:${color};">
                            <div class="detail-position-hours-title">
                                <span class="detail-position-hours-dot"></span>
                                <strong>${escapeHTML(pos?.name || 'Posición')}</strong>
                                <small>${escapeHTML(display.full || '')}</small>
                            </div>
                            <div class="detail-position-hours-fields">
                                <label>
                                    <span>Horas</span>
                                    <input type="number" inputmode="decimal" min="0" max="24" step="0.5"
                                           data-detail-hours-input="hours"
                                           data-position-id="${ph.positionId}"
                                           value="${Number(ph.hours || 0)}"
                                           oninput="updateAttendanceDetailHoursTotal('${emp.id}')">
                                </label>
                                <label>
                                    <span>Extras</span>
                                    <input type="number" inputmode="decimal" min="0" max="12" step="0.5"
                                           data-detail-hours-input="overtime"
                                           data-position-id="${ph.positionId}"
                                           value="${Number(ph.overtimeHours || 0)}"
                                           oninput="updateAttendanceDetailHoursTotal('${emp.id}')">
                                </label>
                            </div>
                        </div>
                    `;
                }).join('') : `
                    <div class="detail-hours-empty">
                        Este empleado no tiene posiciones asignadas.
                    </div>
                `}
            </div>

            <div class="detail-hours-total-card">
                <div>
                    <span>Total de horas</span>
                    <strong id="detail-hours-total-${emp.id}">${totalHours.toFixed(1)}h</strong>
                </div>
                <div>
                    <span>Extras</span>
                    <strong id="detail-hours-overtime-${emp.id}">${totalOvertime.toFixed(1)}h</strong>
                </div>
            </div>

            <button class="detail-btn primary detail-hours-save" type="button"
                    data-app-fn="saveAttendanceDetailHours"
                    data-arg="${emp.id}">
                Guardar horas del día
            </button>
        </div>
    `;

    return `
        <div class="detail-tabbed-panel">
            <div class="detail-panel-tabs" role="tablist" aria-label="Detalle de asistencia">
                ${tabButton('calendar', 'Calendario')}
                ${tabButton('hours', 'Horas del día')}
            </div>
            <div class="detail-panel-body ${activeTab === 'calendar' ? 'is-calendar' : 'is-hours'}">
                ${activeTab === 'calendar' ? calendarContent : hoursContent}
            </div>
        </div>
    `;
}

window.setAttendanceDetailPanelTab = (tab) => {
    state.attendanceDetailPanelTab = tab === 'hours' ? 'hours' : 'calendar';
    if (typeof window.render === 'function') window.render();
};

window.setAttendanceDetailCalendarView = (view) => {
    state.attendanceDetailCalendarView = normalizeAttendanceDetailCalendarView(view);
    if (typeof window.render === 'function') window.render();
};

window.changeAttendanceDetailMonth = (delta) => {
    const base = state.attendanceDetailCalendarMonth instanceof Date
        ? new Date(state.attendanceDetailCalendarMonth)
        : new Date(state.selectedDate);
    base.setMonth(base.getMonth() + Number(delta || 0));
    state.attendanceDetailCalendarMonth = base;
    if (typeof window.render === 'function') window.render();
};

window.selectAttendanceDetailDate = async (dateKey) => {
    if (!dateKey) return;
    const selected = parseDate(dateKey);
    state.selectedDate = selected;
    state.attendanceDetailCalendarMonth = new Date(selected.getFullYear(), selected.getMonth(), 1);
    state.attendanceDetailPanelTab = 'hours';
    await _ensureSelectedAttendanceRange();
    if (typeof window.render === 'function') window.render();
};

window.updateAttendanceDetailHoursTotal = (empId) => {
    const root = document.querySelector(`.detail-hours-editor[data-emp-id="${empId}"]`);
    if (!root) return;
    let totalHours = 0;
    let totalOvertime = 0;
    root.querySelectorAll('[data-detail-hours-input="hours"]').forEach(input => {
        totalHours += Number.parseFloat(input.value) || 0;
    });
    root.querySelectorAll('[data-detail-hours-input="overtime"]').forEach(input => {
        totalOvertime += Number.parseFloat(input.value) || 0;
    });
    const totalEl = document.getElementById(`detail-hours-total-${empId}`);
    const overtimeEl = document.getElementById(`detail-hours-overtime-${empId}`);
    if (totalEl) totalEl.textContent = `${totalHours.toFixed(1)}h`;
    if (overtimeEl) overtimeEl.textContent = `${totalOvertime.toFixed(1)}h`;
};

window.saveAttendanceDetailHours = (empId) => {
    // F1 R02: fail closed — empleado fuera de la obra activa nunca se muta.
    const emp = state.employees.find(e => e.id === empId);
    const root = document.querySelector(`.detail-hours-editor[data-emp-id="${empId}"]`);
    if (!emp || !root) return;
    if (!entityInScope(emp)) return;

    const dateKey = getDateKey(state.selectedDate);
    const key = `${emp.id}-${dateKey}`;
    // F1 R02: registro existente de OTRA obra nunca se muta aquí.
    const existingRaw = state.attendance[key];
    if (existingRaw && !entityInScope(existingRaw)) return;
    const existing = existingRaw || {};
    const positionHours = [];
    let totalHours = 0;
    let totalOvertime = 0;

    // F1 R02: sólo posiciones de la obra activa alimentan el guardado.
    const scopedSavePosIds = new Set((state.positions || []).filter(p => entityInScope(p)).map(p => p.id));
    (emp.positions || []).filter(pid => scopedSavePosIds.has(pid)).forEach(pid => {
        const hoursInput = root.querySelector(`[data-detail-hours-input="hours"][data-position-id="${pid}"]`);
        const overtimeInput = root.querySelector(`[data-detail-hours-input="overtime"][data-position-id="${pid}"]`);
        const hours = Number.parseFloat(hoursInput?.value) || 0;
        const overtimeHours = Number.parseFloat(overtimeInput?.value) || 0;
        if (hours > 0 || overtimeHours > 0) {
            positionHours.push({ positionId: pid, hours, overtimeHours });
            totalHours += hours;
            totalOvertime += overtimeHours;
        }
    });

    // ⚡ Fase 4 Paso 5: batchear el write + la coherencia → 1 repintado (antes: el del
    // set-trap + el manual del final). FINANCIERO: hoursWorked/present alimentan stats,
    // la coherencia va DENTRO del batch para que el repintado del cierre lea statsCache fresco.
    stateManager.batchSetState(() => {
        state.attendance[key] = stampAttendanceWrite({
            ...existing,
            employeeId: emp.id,
            date: dateKey,
            present: totalHours > 0 || totalOvertime > 0,
            hoursWorked: totalHours,
            overtimeHours: totalOvertime,
            positionHours,
            multiPosition: positionHours.length > 1,
            // F1 R02: fallback de posición dentro de la obra activa.
            selectedPosition: positionHours[0]?.positionId
                || (emp.positions || []).find(pid => scopedSavePosIds.has(pid))
                || null,
            isHoliday: isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays),
            notes: existing.notes || '',
            lastAccessed: Date.now(),
            _isDirty: true
        });
        invalidateEmployeeStats(emp.id);
        buildAttendanceIndex(dateKey);
    });

    // El repintado lo agenda batchSetState al cerrar; se elimina la llamada manual.
    if (typeof saveApplicationData === 'function') saveApplicationData({ dateKey });
    if (window.showNotification) window.showNotification('Horas del día guardadas', 'success');
};

// Save handler for the quick-note textarea inside the AttendanceDetailPanel.
// Reads the textarea by id, upserts the note onto the attendance record for
// the currently-selected date, and persists. Reuses the existing notes
// data model so the note shows up in the rest of the app (Notes Center,
// employee profile, etc.) without any extra wiring.
window.saveQuickNoteFromDetail = (empId) => {
    if (!empId || !state) return;
    const ta = document.getElementById(`detail-quick-note-${empId}`);
    if (!ta) return;
    const text = (ta.value || '').trim();
    const dateKey = getDateKey(state.selectedDate);
    const key = `${empId}-${dateKey}`;
    const emp = state.employees.find(e => e.id === empId);
    if (!emp) return;
    // F1 R02: fail closed — empleado/registro de otra obra nunca se mutan.
    if (!entityInScope(emp)) return;
    if (state.attendance[key] && (!entityInScope(state.attendance[key]) || state.attendance[key].deletedAt != null)) return;

    // ⚡ Fase 4 Paso 5: el upsert/clear + la coherencia van en batchSetState → 1 repintado
    // (antes: el del set-trap + el manual del final). Notas NO son financieras, pero la
    // coherencia se mantiene uniforme (un upsert puede CREAR el registro → debe indexarse).
    stateManager.batchSetState(() => {
        if (text) upsertNote(state, empId, dateKey, text);
        else clearNote(state, empId, dateKey);
        invalidateEmployeeStats(empId);
        buildAttendanceIndex(dateKey);
    });

    // El repintado lo agenda batchSetState al cerrar; se suelta la llamada manual.
    // Toast honesto con el resultado real del guardado (local/nube).
    const _noteLabel = text ? 'Nota guardada' : 'Nota eliminada';
    if (typeof saveApplicationData === 'function') saveApplicationData({ dateKey, announce: _noteLabel });
};

// Click delegation and responsive employee-detail routing live below.
// ⚡ Los componentes UI (StatsGrid, Legend, PositionFilters, EmployeeRow, DateControls, DateControlsCompact, DayView, WeekView, etc.)
// han sido movidos a ./modules/ui/AttendanceUI.js para mejor mantenimiento.

window.openAttendanceEmployeeLoans = employeeId => {
    const employee = state.employees.find(item => item.id === employeeId);
    if (!employee || !entityInScope(employee)) return;
    selectVoiceLoansEmployee(employeeId);
    EmployeesUI.closeFloatingCard();
    window.openCuentasPorCobrar();
};

window.viewAttendanceEmployee = function (employeeId) {
    const target = state.employees.find(employee => employee.id === employeeId);
    if (!target) return;
    // F1 R02: stale cross-project selection fails closed (no destructive filtering).
    if (!entityInScope(target)) return;

    if (!usesAttendanceDetailPanel(window.innerWidth)) {
        EmployeesUI.openEmployeeFloating(employeeId);
        return;
    }

    if (state.selectedDetailEmployeeId === employeeId) return;
    stateManager.batchSetState(() => {
        state.selectedDetailEmployeeId = employeeId;
    });
};

// Click delegation keeps the non-interactive body of each card useful. Named
// controls (checkbox, positions, +) retain their own action and never select by
// accident. The responsive handler decides whether to update the desktop panel
// or open the mobile floating detail.
if (!window._detailSelectionDelegationAttached) {
    document.addEventListener('click', (e) => {
        if (e.target.closest('button, input, a, select, textarea, [data-att-action], [data-app-fn], [data-app-action]')) return;
        const row = e.target.closest('.employee-row');
        if (!row) return;
        const m = row.id && row.id.match(/^emp-row-(.+)$/);
        if (!m) return;
        window.viewAttendanceEmployee(m[1]);
    });
    window._detailSelectionDelegationAttached = true;
}

// ============================================
// 📊 REPORTES Y ESTADÍSTICAS — (Refactorizados)
// ============================================

// ============================================
// LEGACY EMPLOYEES UI — Removed (now in EmployeesUI.js)
// ============================================

// [LEGACY REMOVED] EmployeesTab, EmployeeCard, LeaderCard, PositionsTab, PositionCard -> EmployeesUI.js

/**
 * 📏 Fila de Empleado para Vista Semanal
 */
// ⚡ WeekRow movido a AttendanceUI.js

/**
 * ⚡ OPTIMIZACIÓN ZONAL: Actualizar solo una fila de empleado en DayView
 */
window.updateEmployeeRow = function (employeeId) {
    const rowEl = document.getElementById(`emp-row-${employeeId}`);
    if (!rowEl) return;

    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return;

    // Generar el HTML de la fila (respetando el modo de visualización)
    const newHTML = state.listDisplayMode === 'compact' ? EmployeeRowCompact(emp) : EmployeeRow(emp);

    // Usar DOMDiff para actualizar solo lo necesario del DOM real
    if (DOMDiff && typeof DOMDiff.patchSelf === 'function') {
        DOMDiff.patchSelf(rowEl, newHTML);
    } else {
        rowEl.outerHTML = newHTML;
    }
};

/**
 * ⚡ OPTIMIZACIÓN ZONAL: Actualizar solo una fila de empleado en WeekView
 */
window.updateWeekRow = function (employeeId) {
    const rowEl = document.getElementById(`week-row-${employeeId}`);
    if (!rowEl) return;

    const emp = state.employees.find(e => e.id === employeeId);
    if (!emp) return;

    const week = getWeekDates(new Date(state.selectedDate));
    const newHTML = WeekRow(emp, week);

    if (DOMDiff && typeof DOMDiff.patchSelf === 'function') {
        DOMDiff.patchSelf(rowEl, newHTML);
    } else {
        rowEl.outerHTML = newHTML;
    }

    // También actualizar totales si es necesario
    window.updateWeekTotals?.();
};

/**
 * ⚡ OPTIMIZACIÓN ZONAL: Actualizar fila de totales en WeekView
 */
window.updateWeekTotals = function () {
    const totalsEl = document.getElementById('week-totals-row');
    if (!totalsEl) return;

    const week = getWeekDates(new Date(state.selectedDate));
    const newHTML = `
        <tr id="week-totals-row" style="background: linear-gradient(135deg, rgba(6, 182, 212, 0.1), rgba(16, 185, 129, 0.1)); border-top: 2px solid #06b6d4;">
            <td style="padding: 12px 16px;">
                <div style="font-weight: 700; color: #06b6d4; font-size: 0.875rem;">TOTALES</div>
            </td>
            ${week.map(date => {
        const dKey = getDateKey(date);
        // ⚡ P3-OPT: Lookup O(1) en lugar de filter O(N)
        // F1.5: los totales zonales cuentan sólo registros del proyecto efectivo
        // (misma regla que WeekViewTotalsRow; paridad legacy con flag OFF).
        const dayAttendance = (state.attendanceByDate[dKey] || []).filter(a => a.present && entityInScope(a));
        const totalH = dayAttendance.reduce((sum, a) => sum + (a.hoursWorked || 0), 0);
        const count = dayAttendance.length;

        return `
                    <td style="text-align: center; padding: 12px 8px;">
                        <div style="color: #06b6d4; font-weight: 700; font-size: 1rem; margin-bottom: 4px;">${count}</div>
                        <div style="font-size: 0.7rem; color: #94a3b8;">${totalH.toFixed(1)}h</div>
                    </td>
                `;
    }).join('')}
        </tr>
    `;

    if (DOMDiff && typeof DOMDiff.patchSelf === 'function') {
        DOMDiff.patchSelf(totalsEl, newHTML);
    } else {
        totalsEl.outerHTML = newHTML;
    }
};
window.setSearchFilter = debounce((value) => {
    state.filters.search = value.trim().toLowerCase();

    // El sistema de RenderManager.render() ya se encarga de preservar el foco 
    // y usar DOMDiff para que el filtrado sea instantáneo y sin parpadeos.
    render();
}, 300);

window.toggleListDisplayMode = () => {
    state.listDisplayMode = state.listDisplayMode === 'relaxed' ? 'compact' : 'relaxed';
    render();
};

window.openAttendanceLayoutModal = () => {
    state.modalType = 'attendance-layout';
    state.showModal = true;
    render();
};

window.setAttendanceListColumns = (columns) => {
    const nextColumns = Number(columns) === 2 ? 2 : 1;
    state.attendanceListColumns = nextColumns;
    state.showModal = false;
    state.modalType = null;
    render();
};

window.setAttendanceCardSize = (mode) => {
    state.listDisplayMode = mode === 'compact' ? 'compact' : 'relaxed';
    state.showModal = false;
    state.modalType = null;
    render();
};

window.openSyncCenterModal = () => {
    state.modalType = 'sync-center';
    state.showModal = true;
    render();
};

// 🔑 Modal de login explicativo (sin sesión). Abre desde el botón "Iniciar
// sesión" del header. Explica POR QUÉ conviene la nube antes de loguear.
window.openLoginModal = () => {
    stateManager.batchSetState(() => {
        state.modalType = 'login';
        state.showModal = true;
    });
    render();
};

function buildLoginModalHTML() {
    return `
        <div class="modal-overlay sync-center-overlay" data-app-close-on-self="close-modal">
            <div class="sync-center-modal" role="dialog" aria-modal="true" aria-labelledby="login-modal-title">
                <div class="sync-center-header">
                    <div>
                        <h2 id="login-modal-title">Iniciar sesión</h2>
                        <p>Conectá tu cuenta para respaldar y sincronizar tus datos.</p>
                    </div>
                    <button type="button" class="sync-center-close" data-app-fn="close-modal" aria-label="Cerrar">×</button>
                </div>

                <ul class="login-benefits">
                    <li><strong>☁️ Respaldo automático</strong><span>Tus datos quedan a salvo en la nube, no solo en este equipo.</span></li>
                    <li><strong>🔄 Sincronización</strong><span>Trabajá desde varios dispositivos con la misma información.</span></li>
                    <li><strong>🕘 Historial</strong><span>Puntos de restauración para volver atrás si algo sale mal.</span></li>
                </ul>

                <button type="button" class="google-signin-btn" data-app-fn="loginWithGoogle">
                    <span class="google-signin-icon" aria-hidden="true">
                        <svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg">
                            <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"/>
                            <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"/>
                            <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"/>
                            <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"/>
                        </svg>
                    </span>
                    <span class="google-signin-text">Iniciar sesión con Google</span>
                </button>

                <p class="login-local-note">Se abre una ventana segura de Google. Sin cuenta, la app sigue funcionando y guardando en este dispositivo.</p>
            </div>
        </div>
    `;
}

// 🚪 Cerrar sesión desde el Centro de Sincronización (acción rara → vive
// adentro del CS, no al frente). Cierra el modal y delega en FirebaseService.
window.syncCenterLogout = async () => {
    stateManager.batchSetState(() => {
        state.showModal = false;
        state.modalType = null;
    });
    render();
    try {
        await window.logoutFirebase?.();
    } catch (e) {
        console.error('Error al cerrar sesión:', e);
        showNotification('❌ No se pudo cerrar la sesión', 'error');
    }
};

// ⏸️ Toggle de pausa de subida a la nube desde el centro de sincronización.
// A diferencia del badge naranja (que solo reanuda), este switch activa Y
// desactiva la pausa, y deja el modal abierto para que el usuario vea el
// nuevo estado reflejado inmediatamente en el switch.
window.syncCenterTogglePause = async () => {
    if(await reviewCloudRecoveryIfNeeded({allowOutboundResume:true}))return;
    try {
        if (isSyncPaused()) {
            if(await resumeCloudUpload()===false){showNotification('No se pudo confirmar la reanudación. Revisa la protección de datos.','warning');return;}
            showNotification(isPrimaryEraseHeld(auth.currentUser?.uid)?'Subida reanudada. La descarga permanece protegida hasta reponer los datos principales.':'▶️ Subida a la nube reanudada. Sincronizando…','info');
        } else {
            await pauseCloudUpload('Usuario activó la pausa desde el centro de sincronización.');
            showNotification('⏸️ Subida a la nube pausada. Tus cambios quedan solo en este equipo.', 'info');
        }
    } catch (e) {
        console.error('Error al cambiar el estado de pausa:', e);
        showNotification('❌ No se pudo cambiar el estado de la pausa', 'error');
    }
    render();
};

window.syncCenterToggleDownloadPause = async () => {
    if(await reviewCloudRecoveryIfNeeded())return;
    try {
        if (isDownloadPaused()) {
            await resumeCloudDownload();
            showNotification('▶️ Descarga de la nube reanudada. Sincronizando…', 'success');
            // Forzar re-sync para traer los cambios que llegaron mientras estaba pausado.
            await window.syncFirebaseNow?.();
        } else {
            await pauseCloudDownload('Usuario activó la pausa desde el centro de sincronización.');
            showNotification('⏸️ Descarga pausada. Los cambios de la nube no se aplicarán en este equipo.', 'info');
        }
    } catch (e) {
        console.error('Error al cambiar el estado de pausa de descarga:', e);
        showNotification('❌ No se pudo cambiar el estado de la pausa de descarga', 'error');
    }
    render();
};

window.syncCenterSyncNow = async () => {
    state.showModal = false;
    state.modalType = null;
    render();
    await window.syncFirebaseNow?.();
};

window.syncCenterUploadToCloud = async () => {
    state.showModal = false;
    state.modalType = null;
    render();
    await window.uploadToCloud?.();
};

window.syncCenterDownloadFromCloud = async () => {
    state.showModal = false;
    state.modalType = null;
    render();
    await window.downloadFromCloud?.();
};

window.syncCenterCreateSnapshot = async () => {
    state.showModal = false;
    state.modalType = null;
    render();
    await window.createFirebaseSnapshot?.('manual');
};

window.syncCenterOpenBackups = () => {
    state.showModal = false;
    state.modalType = null;
    window.openDatosAjustes?.();
};

window.syncCenterOpenFirebaseDiagnostics = () => openFirebaseDiagnostics({
    readReport: () => firestoreTracker.report(),
    readAccountReport: async () => {
        const token = firestoreTracker.captureAccountContext(auth?.currentUser?.uid ?? null);
        if (!token) return { authenticated: false };
        const result = await firestoreTracker.accountReport();
        return firestoreTracker.sameAccountContext(token, firestoreTracker.captureAccountContext(auth?.currentUser?.uid ?? null))
            ? result : { authenticated: false };
    },
    subscribeAccountContext: callback => firestoreTracker.subscribeAccountContext(callback),
    exportReport: downloadFirestoreTracking, version: APP_VERSION
});

window.syncCenterExportFirebaseTracking = async () => {
    try { await downloadFirestoreTracking(); }
    catch (_) { window.showNotification?.('No se pudo exportar el diagnóstico local.', 'error'); }
};
window.addEventListener('online', () => firestoreTracker.record({module:'sync',operation:'network',outcome:'ok',reason:'online'}));
window.addEventListener('offline', () => firestoreTracker.record({module:'sync',operation:'network',outcome:'ok',reason:'offline'}));
window.addEventListener('pagehide', () => { void firestoreTracker.flush(); });

window.syncCenterOpenNotes = () => {
    stateManager.batchSetState(() => {
        state.showModal = false;
        state.modalType = null;
    });
    window.openNotesCenter?.();
};

window.syncCenterResolveConflicts = () => {
    state.showModal = false;
    state.modalType = null;
    render();
    window.startMaintenanceWizard?.();
};

window.syncCenterOpenSettings = () => {
    state.showModal = false;
    state.modalType = null;
    if (state) state.settingsActiveTab = 'data';
    window.changeTab?.('settings');
};

function DisplayModeFloatingToggle() {
    if (state.activeTab !== 'attendance') return '';

    return `
        <div class="floating-display-toggle glass-effect"
             role="button" tabindex="0"
             data-app-fn="toggleListDisplayMode"
             aria-label="Cambiar densidad de lista (${state.listDisplayMode === 'compact' ? 'Relajada' : 'Compacta'})">
            ${state.listDisplayMode === 'compact' ? '▤' : '⬛'}
        </div>
    `;
}

function AttendanceLayoutModal() {
    const currentColumns = Number(state.attendanceListColumns) === 2 ? 2 : 1;
    const currentCardSize = state.listDisplayMode === 'compact' ? 'compact' : 'relaxed';
    const columnOption = (columns, title, description, icon) => `
        <button type="button"
                class="attendance-layout-option ${currentColumns === columns ? 'active' : ''}"
                data-app-fn="setAttendanceListColumns"
                data-arg="${columns}">
            <span class="attendance-layout-option-icon">${icon}</span>
            <span class="attendance-layout-option-text">
                <strong>${title}</strong>
                <small>${description}</small>
            </span>
            <span class="attendance-layout-option-check">${currentColumns === columns ? '✓' : ''}</span>
        </button>
    `;
    const sizeOption = (mode, title, description, icon) => `
        <button type="button"
                class="attendance-layout-option ${currentCardSize === mode ? 'active' : ''}"
                data-app-fn="setAttendanceCardSize"
                data-arg="${mode}">
            <span class="attendance-layout-option-icon">${icon}</span>
            <span class="attendance-layout-option-text">
                <strong>${title}</strong>
                <small>${description}</small>
            </span>
            <span class="attendance-layout-option-check">${currentCardSize === mode ? '✓' : ''}</span>
        </button>
    `;

    return `
        <div class="modal-overlay attendance-layout-overlay" data-app-close-on-self="close-modal">
            <div class="attendance-layout-modal" role="dialog" aria-modal="true" aria-labelledby="attendance-layout-title">
                <div class="attendance-layout-header">
                    <div>
                        <h2 id="attendance-layout-title">Vista de empleados</h2>
                        <p>Elige la distribución y el tamaño de las tarjetas.</p>
                    </div>
                    <button type="button" class="attendance-layout-close" data-app-fn="close-modal" aria-label="Cerrar">×</button>
                </div>
                <div class="attendance-layout-section-title">Distribución</div>
                <div class="attendance-layout-options">
                    ${columnOption(1, 'Una columna', 'Formato actual, cómodo para revisar detalles.', '▤')}
                    ${columnOption(2, 'Dos columnas', 'Muestra más empleados a la vez en pantallas anchas.', '⊞')}
                </div>
                <div class="attendance-layout-section-title">Tamaño de tarjeta</div>
                <div class="attendance-layout-options">
                    ${sizeOption('relaxed', 'Normal', 'Tarjetas amplias con posiciones, notas y más contexto.', '▣')}
                    ${sizeOption('compact', 'Reducida', 'Filas más pequeñas para ver más personal sin desplazarte tanto.', '≡')}
                </div>
            </div>
        </div>
    `;
}

let reviewingLegacy = false;
window.syncCenterReviewLegacy = async () => {
    if (reviewingLegacy) return;
    reviewingLegacy = true;
    try {
        const api = legacySession(({day,count,projectId,account,voiceCount,verifyCount}) => confirmDataOperation({
            title:'Confirmar asistencia del '+day,
            flow:'device-to-cloud',
            bullets:[
                'Cuenta de destino: '+account+' · Obra: '+projectId,
                'La cola antigua no identifica al dueño. Confirma que estos '+count+' registros pertenecen a esta cuenta y obra.',
                ...(voiceCount ? ['Registros con notas dictadas: '+voiceCount+'. Si faltan, se enviarán el texto y sus referencias de voz. El audio queda fuera del envío.'] : []),
                ...(verifyCount ? ['Notas sin autor verificable: '+verifyCount+'. Deben existir idénticas en la nube para continuar.'] : []),
                'Se comprobarán los empleados y el día en la nube. Solo se agregarán registros ausentes. Una diferencia detiene el día completo.'
            ],
            requireTyping:voiceCount ? 'RECUPERAR CON NOTAS' : 'RECUPERAR',
            confirmText:'Comprobar y recuperar'
        }), () => SyncStatus.isSyncing());
        const {days} = await reviewLegacy(api);
        if (!days.length) {
            showNotification('Sin días aptos en la obra activa. Solo se revisa asistencia antigua con copia local idéntica y hasta 50 registros por día. Los pendientes se conservan.', 'warning');
            return;
        }
        const choice = await confirmDataOperation({
            title:'Revisar asistencia antigua',
            flow:'device-to-cloud',
            bullets:['Selecciona un solo día. Esta revisión local aún no envía datos.'],
            checkboxes:days.map((day,i)=>({id:'day'+i,label:day,checked:days.length === 1})),
            confirmText:'Continuar'
        });
        if (!choice) return;
        const selected = days.filter((_,i)=>choice['day'+i]);
        if (selected.length !== 1) return showNotification('Selecciona un solo día.', 'warning');
        const result = await recoverDay(api,selected[0]);
        if (result === 'cancelled') return;
        const messages = {
            unverified:'Una nota sin autor verificable falta en la nube. Se conserva el día completo en este dispositivo.',
            matched:'La nube ya tenía la misma asistencia. Se verificó el día sin volver a subirlo.',
            recovered:'Se completó la asistencia faltante del '+selected[0]+'.',
            conflict:'Hay diferencias en la nube. Se conserva el pendiente sin sobrescribir datos.',
            blocked:'No se pudo validar la cuenta, la obra o los registros. Se conserva el pendiente.',
            stale:'La sesión o los datos cambiaron. Vuelve a revisar el día para verificar su estado.'
        };
        showNotification(messages[result], ['matched','recovered'].includes(result) ? 'success' : 'warning');
    } catch {
        showNotification('No se pudo confirmar la recuperación. Revisa el día de nuevo al recuperar la conexión.', 'warning');
    } finally {
        reviewingLegacy = false;
        await updateQueueView();
    }
};

function updateQueueView() {
    return refreshQueueView(MainSyncStore, () => ({
        online: navigator.onLine !== false,
        signedIn: !!window.currentUser,
        verified: canDrainOwner(),
        paused: SYNC_PAUSE_ENABLED && isSyncPaused(),
        syncing: SyncStatus.isSyncing()
    }));
}
for (const event of ['sa:outbox-change', 'online', 'offline', 'focus']) {
    window.addEventListener(event, updateQueueView);
    window.addEventListener(event, updateBadgeQueue);
}
// Entre pestañas solo circula una invalidación, nunca datos de las cuentas.
if (typeof BroadcastChannel !== 'undefined') {
    const changes = new BroadcastChannel('sa-outbox-v1');
    window.addEventListener('sa:outbox-change', () => changes.postMessage('refresh'));
    changes.onmessage = () => { updateBadgeQueue(); updateQueueView(); };
}
updateBadgeQueue();
window.syncCenterRetryFailed = async () => {
    if (!canDrainOwner() || !window.currentUser || navigator.onLine === false || isSyncPaused()) return;
    const button = document.querySelector('[data-sync-outbox] button');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
        const session = MainSyncStore.captureSession();
        const channels = {...await PettyCashStore.retryAll(),receipts:0};
        if (!session()) return;
        const [,deletes] = await Promise.all([uploadPendingReceipts(channels),drainPendingReceiptDeletes()]);
        channels.receipts += deletes?.done || 0;
        if (!session()) return;
        const report = await retryFailedCloudSync();
        if (!session()) return;
        const {complete,message} = retryFeedback({...report,channels});
        showNotification(message, complete ? 'success' : 'warning');
    }
    catch { showNotification('No se pudo reintentar el envío. Revisa la conexión.', 'warning'); }
    finally { button.disabled = false; await updateQueueView(); await updateBadgeQueue(); }
};

function SyncCenterModal() {
    const lastSyncedAt = SyncStatus.getLastSyncedAt();
    const hasUser = !!window.currentUser;
    const userLabel = window.currentUser?.displayName || window.currentUser?.email || 'Sin sesión';
    const lastSyncLabel = lastSyncedAt
        ? new Date(lastSyncedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
        : 'Aún no sincronizado';
    requestAnimationFrame(updateQueueView);
    const isPaused = SYNC_PAUSE_ENABLED && isSyncPaused();
    const isDownloadPausedNow = isDownloadPaused();
    const notesIcon = `
        <svg viewBox="0 0 24 24">
            <path d="M6 3h9l3 3v15H6z"></path>
            <path d="M14 3v4h4"></path>
            <path d="M9 12h6"></path>
            <path d="M9 16h4"></path>
        </svg>
    `;

    const action = (fn, icon, title, description, extraClass = '') => `
        <button type="button" class="sync-center-action ${extraClass}" data-app-fn="${fn}">
            <span class="sync-center-action-icon" aria-hidden="true">${icon}</span>
            <span class="sync-center-action-copy">
                <strong>${title}</strong>
                <small>${description}</small>
            </span>
        </button>
    `;

    return `
        <div class="modal-overlay sync-center-overlay" data-app-close-on-self="close-modal">
            <div class="sync-center-modal" role="dialog" aria-modal="true" aria-labelledby="sync-center-title">
                <div class="sync-center-header">
                    <div>
                        <h2 id="sync-center-title">Sincronización</h2>
                        <p>Controla la nube, respaldos y conflictos desde un solo lugar.</p>
                    </div>
                    <button type="button" class="sync-center-close" data-app-fn="close-modal" aria-label="Cerrar">×</button>
                </div>

                <div class="sync-center-status-line" data-sync-outbox aria-live="polite">
                    <strong>Revisando envíos…</strong>
                    <span>${escapeHTML(userLabel)} · ${escapeHTML(lastSyncLabel)}</span>
                    <span data-counts></span>
                    <button type="button" hidden data-app-fn="syncCenterRetryFailed">Reintentar envíos fallidos</button>
                    <button type="button" hidden data-app-fn="syncCenterReviewLegacy">Revisar asistencia antigua</button>
                </div>

                ${isPrimaryEraseHeld(auth.currentUser?.uid)?`
                    <div class="sync-center-status-line" role="alert"><strong>Descarga protegida tras borrar la nube</strong><span>Los registros locales se conservan. Repón los datos principales para volver a descargar.</span><button type="button" data-app-fn="syncCenterUploadToCloud">Reponer en la nube</button></div>
                `:''}
                ${isCloudDownloadFenced()?`
                    <div class="sync-center-status-line" role="alert"><strong>Descarga local incompleta</strong><span>Reintenta la descarga antes de editar o sincronizar.</span><button type="button" data-app-fn="syncCenterDownloadFromCloud">Reintentar descarga</button></div>
                ` : ''}
                ${readCloudOperationRecovery(auth.currentUser?.uid)?`
                    <div class="sync-center-status-line" role="alert">
                        <strong>Operación de nube sin confirmar</strong>
                        <span>Revisa el aviso antes de volver a sincronizar.</span>
                        <button type="button" data-app-fn="reviewCloudOperationRecovery">Revisar operación</button>
                    </div>`:''}

                <div class="sync-pause-switches compact">
                    <button type="button"
                            class="sync-pause-row ${isPaused ? 'is-paused' : ''}"
                            role="switch"
                            aria-checked="${!isPaused}"
                            aria-label="Subida a la nube (activada = sincroniza con tus dispositivos)"
                            data-app-fn="syncCenterTogglePause">
                        <span class="sync-pause-copy">
                            <strong>${isPaused ? '⏸️ Subida pausada' : '☁️ Subida activa'}</strong>
                            <small>${isPaused
                                ? 'Tus cambios NO se envían a otros dispositivos.'
                                : 'Tus cambios se envían a la nube.'}</small>
                        </span>
                        <span class="sync-pause-switch" aria-hidden="true">
                            <span class="sync-pause-switch-handle"></span>
                        </span>
                    </button>

                    <button type="button"
                            class="sync-pause-row ${isDownloadPausedNow ? 'is-paused' : ''}"
                            role="switch"
                            aria-checked="${!isDownloadPausedNow}"
                            aria-label="Descarga de la nube (activada = recibe cambios de otros dispositivos)"
                            data-app-fn="syncCenterToggleDownloadPause">
                        <span class="sync-pause-copy">
                            <strong>${isDownloadPausedNow ? '⏸️ Descarga pausada' : '📥 Descarga activa'}</strong>
                            <small>${isDownloadPausedNow
                                ? 'Otros dispositivos NO te modifican este equipo.'
                                : 'Recibís los cambios de la nube.'}</small>
                        </span>
                        <span class="sync-pause-switch" aria-hidden="true">
                            <span class="sync-pause-switch-handle"></span>
                        </span>
                    </button>
                </div>

                <div class="sync-center-actions primary">
                    ${action('syncCenterSyncNow', '↻', 'Sincronizar ahora', 'Guarda y refresca los datos con la nube.')}
                    ${action('syncCenterOpenBackups', '◷', 'Respaldos y restauración', 'Crear copias y recuperar versiones anteriores.', 'secondary')}
                    ${action('syncCenterOpenNotes', notesIcon, 'Notas', 'Consulta y administra las notas del personal.', 'secondary')}
                    ${action('syncCenterOpenFirebaseDiagnostics', '<svg viewBox="0 0 24 24"><path d="M4 19V5m0 14h16M8 15v-4m5 4V7m5 8v-6"/></svg>', 'Diagnóstico Firebase', 'Gráficas y actividad de este navegador; exportar informe local.', 'secondary')}
                </div>

                <details class="sync-center-advanced">
                    <summary>Opciones avanzadas</summary>
                    <div class="sync-center-actions secondary">
                        ${action('syncCenterUploadToCloud', '↑', 'Subir a la nube', 'Usa este equipo como fuente principal (reemplaza la nube).', 'secondary')}
                        ${action('syncCenterDownloadFromCloud', '↓', 'Descargar de la nube', 'Trae la versión remota a este equipo (reemplaza lo local).', 'secondary')}
                        ${action('syncCenterResolveConflicts', '≋', 'Resolver conflictos', 'Revisar duplicados y datos inconsistentes.', 'secondary')}
                        ${action('syncCenterOpenSettings', '⚙', 'Configurar sincronización', 'Abrir los ajustes de datos y nube.', 'secondary')}
                        ${hasUser ? action('syncCenterLogout', '⏻', 'Cerrar sesión', `Salir de la cuenta ${escapeHTML(userLabel)}.`, 'secondary') : ''}
                    </div>
                </details>
            </div>
        </div>
    `;
}

function AttendanceTab() {
    return `
        ${DateControls()}
        ${DateControlsCompact()}
        ${state.viewMode === 'day' ? DayView() : WeekView()}
    `;
}

// ============================================
// 📅 MARCADORES DE FECHA — FloatingCard
// ============================================
function getDateMarker(emp, dateKey) {
    const markers = [];

    // 🎯 Fecha de contratación
    if (emp.hireDate === dateKey) {
        markers.push('🎯');
    }

    // 🔴/🟢 Última activación/desactivación
    if (emp.statusHistory && emp.statusHistory.length > 0) {
        const lastChange = emp.statusHistory[emp.statusHistory.length - 1];
        if (lastChange.date === dateKey) {
            markers.push(lastChange.active ? '🟢' : '🔴');
        }
    }

    // 💰 Día de pago del período actual
    const pp = getActivePayrollSettings(state).payPeriod;
    if (pp?.payDay === dateKey) {
        markers.push('💰');
    }

    if (markers.length === 0) return '';

    return `<div class="calendar-day-markers" style="position:absolute; bottom:2px; left:50%; transform:translateX(-50%); display:flex; gap:1px; font-size:0.6rem; line-height:1;">${markers.join('')}</div>`;
}

//fraficos de barras
/*const GraficosDeBarra = `            <div class="chart-compact">
                <div class="chart-compact-header">
                    <div class="chart-compact-title">📈 ${state.chartPeriod === 'all' ? 'Historial por Meses' : 'Asistencia y Horas'}</div>
                    <div class="chart-filter">
                        <button type="button" class="chart-filter-btn ${state.chartPeriod === 'week' ? 'active' : ''}" data-app-fn="changeChartPeriod" data-arg="week">7D</button>
                        <button type="button" class="chart-filter-btn ${state.chartPeriod === 'month' ? 'active' : ''}" data-app-fn="changeChartPeriod" data-arg="month">Mes</button>
                        <button type="button" class="chart-filter-btn ${state.chartPeriod === 'all' ? 'active' : ''}" data-app-fn="changeChartPeriod" data-arg="all">Todo</button>
                    </div>
                </div>
                <div class="chart-bars">
                    ${chartData.map(d => {
    const tot = (d.regular + d.overtime + d.holiday + d.absent) * scale;
    const rH = d.regular * scale;
    const oH = d.overtime * scale;
    const hH = d.holiday * scale;
    const aH = d.absent * scale;
    return `<div class="chart-bar-wrapper">
                            <div class="chart-bar" style="height:${Math.max(tot, 10)}px;">
                                ${d.absent > 0 ? `<div class="chart-segment absent" style="height:${aH}px;"></div>` : ''}
                                ${d.regular > 0 ? `<div class="chart-segment regular" style="height:${rH}px;"></div>` : ''}
                                ${d.overtime > 0 ? `<div class="chart-segment overtime" style="height:${oH}px;"></div>` : ''}
                                ${d.holiday > 0 ? `<div class="chart-segment holiday" style="height:${hH}px;"></div>` : ''}
                            </div>
                            <div class="chart-bar-label">${d.label || `${d.date.getDate()}/${d.date.getMonth() + 1}`}</div>
                        </div>`;
}).join('')}
                </div>
            </div>`;
*/

// La función FloatingCard() ha sido movida a js/modules/ui/components/EmployeeFloatingCard.js


// ============================================
// MODALS — Modularizados (Alpha Refactorizer)
// ============================================


// ============================================
// SETTINGS TAB — Delegado a SettingsUI.js
// ============================================

function SettingsTab() {
    return SettingsTabUI();
}

function SyncCard(status) {
    return SyncCardUI(status);
}



// Funciones para Settings
window.changeSettingsCalendarMonth = function (delta) {
    holidayService.changeCalendarMonth(delta);
    render();
};

// window.toggleHoliday eliminado (ahora en AttendanceHandlers.js)


// ═══ SISTEMA DE TOGGLE BUTTONS PARA CALENDARIO ═══
window.handleCalendarDayClick = function (dateKey) {
    if (isProjectsEnabled()) {
        payrollUIRuntime.updateConfig(config => {
            const next = { ...config, holidays: [...config.holidays], payPeriod: { ...config.payPeriod } };
            const mode = state.settingsCalendarMode || 'holiday';
            if (mode === 'holiday') {
                next.holidays = next.holidays.includes(dateKey)
                    ? next.holidays.filter(value => value !== dateKey)
                    : [...next.holidays, dateKey].sort();
            } else if (mode === 'periodStart') next.payPeriod.periodStart = dateKey;
            else if (mode === 'payDay') next.payPeriod.payDay = dateKey;
            return next;
        }).then(() => render()).catch(error => showNotification(`❌ ${error.message}`, 'error'));
        return;
    }
    holidayService.handleCalendarDayClick(dateKey, () => saveApplicationData());
    render();
};

// Cambiar modo de marcador activo en Calendario de Ajustes
window.changeSettingsCalendarMode = function (mode) {
    holidayService.state.settingsCalendarMode = mode;
    render();
};


// ============================================
// ============================================
// GESTIÓN DEL PERÍODO DE PAGO UNIFICADO
// ============================================

window.updatePayPeriod = function (field, value) {
    if (isProjectsEnabled()) {
        payrollUIRuntime.updateConfig(config => {
            const payPeriod = { ...config.payPeriod };
            if (field === 'periodLength') {
                const num = parseInt(value, 10);
                if (Number.isInteger(num) && num >= 1 && num <= 60) payPeriod.periodLength = num;
            } else if (field === 'periodStart' || field === 'payDay') payPeriod[field] = value || null;
            return { ...config, payPeriod };
        }).then(() => render()).catch(error => showNotification(`❌ ${error.message}`, 'error'));
        return;
    }
    if (!state.settings.payPeriod) {
        state.settings.payPeriod = { periodStart: null, periodLength: 21, payDay: null };
    }
    if (field === 'periodLength') {
        const num = parseInt(value);
        if (!isNaN(num) && num >= 1 && num <= 60) {
            state.settings.payPeriod.periodLength = num;
        }
    } else if (field === 'periodStart' || field === 'payDay') {
        state.settings.payPeriod[field] = value || null;
    }
    saveApplicationData();
    render();
};

window.advancePayPeriod = function () {
    if (isProjectsEnabled()) {
        const pp = payrollUIRuntime.getCurrentView().config?.payPeriod;
        if (!pp?.periodStart || !pp?.periodLength) {
            showNotification('❌ Configura el inicio y duración del período primero', 'error');
            return;
        }
        const start = new Date(`${pp.periodStart}T00:00:00`);
        start.setDate(start.getDate() + pp.periodLength);
        const payPeriod = { ...pp, periodStart: getDateKey(start) };
        if (pp.payDay) {
            const payDay = new Date(`${pp.payDay}T00:00:00`);
            payDay.setDate(payDay.getDate() + pp.periodLength);
            payPeriod.payDay = getDateKey(payDay);
        }
        payrollUIRuntime.updateConfig(config => ({ ...config, payPeriod }))
            .then(() => render())
            .catch(error => showNotification(`❌ ${error.message}`, 'error'));
        return;
    }
    const pp = state.settings.payPeriod;
    if (!pp?.periodStart || !pp?.periodLength) {
        showNotification('❌ Configura el inicio y duración del período primero', 'error');
        return;
    }
    // Calcular nuevo inicio = periodStart + periodLength
    const oldStart = new Date(pp.periodStart + 'T00:00:00');
    const newStart = new Date(oldStart);
    newStart.setDate(newStart.getDate() + pp.periodLength);

    // Calcular nuevo payDay = newStart + periodLength - 1 + offset (misma distancia que antes)
    let newPayDay = null;
    if (pp.payDay) {
        const oldPayDay = new Date(pp.payDay + 'T00:00:00');
        const dayOffset = Math.round((oldPayDay - oldStart) / (1000 * 60 * 60 * 24));
        const calculatedPayDay = new Date(newStart);
        calculatedPayDay.setDate(calculatedPayDay.getDate() + dayOffset);
        newPayDay = getDateKey(calculatedPayDay);
    }

    pp.periodStart = getDateKey(newStart);
    pp.payDay = newPayDay;

    saveApplicationData();
    showNotification(`✅ Período avanzado. Nuevo inicio: ${new Date(pp.periodStart + 'T00:00:00').toLocaleDateString('es-DO', { day: 'numeric', month: 'short', year: 'numeric' })}`, 'success');
    render();
};

// ============================================
// GESTIÓN DE TIPO DE ALMACENAMIENTO
// ============================================

window.handleStorageTypeChange = async function (storageType) {
    const wasUsingIndexedDB = state.useIndexedDB;
    const willUseIndexedDB = storageType === 'indexedDB';

    if (wasUsingIndexedDB === willUseIndexedDB) {
        return; // No hay cambio
    }

    try {
        if (willUseIndexedDB) {
            // Cambiar a IndexedDB
            Notification.info('⏳ Migrando datos a IndexedDB...');

            // Inicializar IndexedDB
            await indexedDBService.init();

            // Migrar datos desde localStorage
            const migrated = await indexedDBService.migrateFromLocalStorage();

            if (migrated) {
                state.useIndexedDB = true;
                Notification.success('✅ Migración completada - Ahora usando IndexedDB');

                // Mostrar estadísticas
                setTimeout(async () => {
                    await updateIndexedDBStats();
                }, 500);
            } else {
                // No había datos para migrar, solo activar
                state.useIndexedDB = true;
                Notification.success('✅ IndexedDB activado correctamente');
            }

        } else {
            // Cambiar a localStorage
            const confirmed = await Modal.confirm({
                title: '⚠️ Cambiar a localStorage',
                message: 'IndexedDB tiene más capacidad y es más persistente. localStorage tiene límite de 5-10MB. Los datos actuales se mantendrán en IndexedDB como backup. ¿Continuar?',
                confirmText: 'Cambiar',
                cancelText: 'Cancelar',
                type: 'danger'
            });

            if (confirmed) {
                state.useIndexedDB = false;

                // Guardar en localStorage inmediatamente
                saveApplicationData();

                Notification.success('✅ Cambiado a localStorage');
            } else {
                // Cancelar cambio, volver a IndexedDB
                document.querySelector('input[value="indexedDB"]').checked = true;
                return;
            }
        }

        // Guardar preferencia
        saveApplicationData();
        render();

    } catch (error) {
        debug.error('❌ Error al cambiar tipo de almacenamiento:', error);
        Notification.error('❌ Error al cambiar tipo de almacenamiento');

        // Revertir cambio
        state.useIndexedDB = wasUsingIndexedDB;
        render();
    }
};

// Actualizar estadísticas de IndexedDB
window.updateIndexedDBStats = async function () {
    await refreshDeviceSettingsDiagnostics();
};

// ============================================
// INSTALACIÓN PWA
// ============================================

window.handleInstallPWA = async function () {
    const button = document.getElementById('install-pwa-button');
    const status = document.getElementById('install-pwa-status');

    if (!installPrompt.canInstall()) {
        // Verificar si ya está instalada
        if (window.matchMedia('(display-mode: standalone)').matches) {
            status.innerHTML = `
                        <div style="padding: 12px; background: #10b981; color: white; border-radius: 8px; margin-bottom: 12px; text-align: center;">
                            ✅ La app ya está instalada
                        </div>
                    `;
            button.style.display = 'none';
        } else {
            status.innerHTML = `
                        <div style="padding: 12px; background: #f59e0b; color: white; border-radius: 8px; margin-bottom: 12px; font-size: 0.875rem;">
                            ℹ️ Instalación no disponible en este momento<br>
                            <span style="font-size: 0.75rem; opacity: 0.9;">
                                Usa las instrucciones manuales abajo ↓
                            </span>
                        </div>
                    `;
            button.disabled = true;
            button.style.opacity = '0.5';
            button.style.cursor = 'not-allowed';
        }
        return;
    }

    // Instalar
    const installed = await installPrompt.install();

    if (installed) {
        status.innerHTML = `
                    <div style="padding: 12px; background: #10b981; color: white; border-radius: 8px; margin-bottom: 12px; text-align: center;">
                        ✅ ¡App instalada correctamente!
                    </div>
                `;
        button.style.display = 'none';
    }
};

// Actualizar estado del botón de instalación al abrir settings
window.updateInstallPWAButton = function () {
    const button = document.getElementById('install-pwa-button');
    const status = document.getElementById('install-pwa-status');

    if (!button || !status) return;

    // Verificar si ya está instalada
    if (window.matchMedia('(display-mode: standalone)').matches) {
        status.innerHTML = `
                    <div style="padding: 12px; background: #10b981; color: white; border-radius: 8px; margin-bottom: 12px; text-align: center;">
                        ✅ App instalada - Estás usando la versión instalada
                    </div>
                `;
        button.style.display = 'none';
        return;
    }

    // Verificar si puede instalar
    if (!installPrompt.canInstall()) {
        status.innerHTML = `
                    <div style="padding: 12px; background: #f59e0b; color: white; border-radius: 8px; margin-bottom: 12px; font-size: 0.875rem;">
                        ℹ️ Instalación automática no disponible<br>
                        <span style="font-size: 0.75rem; opacity: 0.9;">
                            Usa las instrucciones manuales abajo ↓
                        </span>
                    </div>
                `;
        button.disabled = true;
        button.style.opacity = '0.5';
        button.style.cursor = 'not-allowed';
    } else {
        status.innerHTML = `
                    <div style="padding: 12px; background: #0891b2; color: white; border-radius: 8px; margin-bottom: 12px; text-align: center;">
                        ✨ ¡Instalación disponible!
                    </div>
                `;
        button.disabled = false;
        button.style.opacity = '1';
        button.style.cursor = 'pointer';
    }
};

// ============================================
// FUNCIONES DE BACKUP MANUAL (CANVAS DE CLAUDE)
// ============================================

window.downloadBackupNow = async function (options = {}) {
    try {
        const assertCurrent = captureBackupDatasetRead();
        assertCurrent();
        const buildSnapshot = () => buildUnifiedBackupSnapshot({
            state,
            assertCurrent,
            readAttendanceRecords: () => indexedDBService.getAll('attendance'),
            readMemoryState: () => state,
            readPayrollClosures: () => readPayrollClosuresForBackup(indexedDBService),
            readPettyCash: () => PettyCashStore.loadLocal({ strict: true }),
            readPettyCashCoverage: readPettyCashBackupCoverage,
            sanitizePettyCash: sanitizePettyCashForSnapshot,
            attachPettyCashCoverage: attachPettyCashBackupCoverage,
            attachProjectBackup: maybeAttachProjectBackup,
            allowPartial: false,
            source: 'downloadBackupNow',
            deviceId: getPersistentDeviceId(),
            appVersion: APP_VERSION,
            exportedBy: buildOriginInfo({ user: auth?.currentUser || null })
        });
        const resolved = await resolvePettyCashBeforeBackup(await buildSnapshot(), buildSnapshot, {
            skipCoverageConfirm: Boolean(options?.skipCoverageConfirm),
            partialLabel: 'Descargar copia parcial',
            notify: (msg, type) => {
                if (type === 'error') Notification.error?.(msg);
                else Notification.info?.(msg);
            }
        });
        assertCurrent();
        if (!resolved.ok) return;

        const shouldCompress = typeof options?.compress === 'boolean'
            ? options.compress
            : !prefersUncompressedBackup();
        const { blob, compressed, deduplicated } = await createBackupBlob(resolved.exportData, {
            compress: shouldCompress,
            deduplicateFingerprints: prefersDeduplicatedBackup()
        });
        assertCurrent();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');

        const filename = formatUnifiedBackupFilename({
            companyName: state.settings.companyName,
            exportedAt: resolved.exportData.exportDate,
            mode: resolved.mode,
            prefix: 'asistencia-backup',
            compressed,
            deduplicated
        });
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        Notification.success(`✅ Backup descargado: ${filename}`);
        debug.log('💾 Backup manual creado');
    } catch (error) {
        debug.error('❌ Error creando backup:', error);
        const message = error instanceof BackupIncompleteError || error?.code === 'BACKUP_DATASET_CHANGED'
            ? `❌ ${error.message}`
            : '❌ Error al crear backup';
        Notification.error(message);
    }
};

window.toggleAutoBackup = function (enabled) {
    state.autoBackupEnabled = enabled;
    saveApplicationData();

    if (enabled) {
        Notification.success('✅ Auto-backup activado');
        createAutoBackup();
    } else {
        Notification.info('ℹ️ Auto-backup desactivado');
    }
};

// ============================================
// Dashboard de Configuración - Funciones de Cálculo
// ============================================

/**
 * Obtiene el estado de sincronización con Supabase
 */
async function getSupabaseSyncStatus() {
    return await supabaseService.getSyncStatus();
}

/**
 * Formatea tiempo transcurrido (ej: "Hace 5 minutos")
 */
function getTimeAgo(date) {
    const now = new Date();
    const diff = now - date;
    const seconds = Math.floor(diff / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (seconds < 60) return 'Hace un momento';
    if (minutes < 60) return `Hace ${minutes} minuto${minutes > 1 ? 's' : ''}`;
    if (hours < 24) return `Hace ${hours} hora${hours > 1 ? 's' : ''}`;
    return `Hace ${days} día${days > 1 ? 's' : ''}`;
}


// Ajustes: el select de iconos es un control AUTO-COMMIT (familia 1 de la
// convención en SettingsUI.js). Aplicar el registry YA es la "vista previa",
// así que el commit honesto es aplicarlo Y guardarlo — el antiguo "preview"
// del select mutaba state sin estampar ni guardar, dejando el cambio
// comprometido en memoria (salir "era lo mismo que guardar") e invisible
// para Descartar y para el LWW de sincronización.
window.commitIconSet = function (value) {
    stateManager.batchSetState(() => {
        state.settings.iconSet = applyIconSet(value);
        state.settings.updatedAt = Date.now();
        state.settings._isDirty = true;
    });
    saveApplicationData();
};
window.saveSettings = function () {
    reconcileSettingsDraftBeforeSave();
    clearSettingsFormErrors();
    const settingsSaveScope = document.getElementById('settings-screen')?.dataset.settingsDraftScope ?? null;
    const projectsEnabled = isProjectsEnabled();
    const projectView = projectsEnabled ? payrollUIRuntime.getCurrentView() : null;
    const projectSettings = projectsEnabled
        ? projectView.config
        : state.settings;
    if (projectsEnabled && !projectSettings) {
        showSettingsFormError('No se pudo cargar la configuración del proyecto. Espera a que termine la carga o vuelve a abrir Calendario.');
        return;
    }
    if (guardSettingsDraftBeforeSave({
        onProceed: () => window.saveSettings(),
        getRevision: () => JSON.stringify([
            state.settings.localUpdatedAt, state.settings.updatedAt,
            projectsEnabled ? payrollUIRuntime.getCurrentView().config?.updatedAt : null
        ])
    }).blocked) return;
    // Leer valores del formulario
    const companyNameElement = document.getElementById('companyName');
    const companyName = companyNameElement ? companyNameElement.value.trim() : state.settings.companyName;

    const regularHoursPerDayElement = document.getElementById('regularHoursPerDay');
    const regularHoursPerDay = regularHoursPerDayElement ? parseFloat(regularHoursPerDayElement.value) : projectSettings.regularHoursPerDay;

    const overtimeFactorElement = document.getElementById('overtimeFactor');
    const overtimeFactor = overtimeFactorElement ? parseFloat(overtimeFactorElement.value) : projectSettings.overtimeFactor;

    const holidayFactorElement = document.getElementById('holidayFactor');
    const holidayFactor = holidayFactorElement ? parseFloat(holidayFactorElement.value) : projectSettings.holidayFactor;
    const restDayFactorElement = document.getElementById('restDayFactor');
    const restDayFactor = restDayFactorElement ? parseFloat(restDayFactorElement.value) : (state.settings.restDayFactor ?? 1.5);

    // ⚡ Leer configuración de nómina
    const defaultDeductionPercentageElement = document.getElementById('defaultDeductionPercentage');
    const defaultDeductionPercentage = defaultDeductionPercentageElement ? parseFloat(defaultDeductionPercentageElement.value) : (projectSettings.defaultDeductionPercentage ?? 2);
    // iconSet NO se lee del DOM: es un control auto-commit (window.commitIconSet).

    const scrollbarMode = document.getElementById('scrollbarMode')?.value || state.settings.scrollbarMode;
    const attendanceDeficitUnitElement = document.getElementById('attendanceDeficitUnit');
    const attendanceDeficitUnit = attendanceDeficitUnitElement
        ? (attendanceDeficitUnitElement.value === 'hours' ? 'hours' : 'days')
        : (state.settings.attendanceDeficitUnit === 'hours' ? 'hours' : 'days');
    const showAttendanceCardDeficitElement = document.getElementById('showAttendanceCardDeficit');
    const showAttendanceCardDeficit = showAttendanceCardDeficitElement
        ? showAttendanceCardDeficitElement.checked
        : state.settings.showAttendanceCardDeficit === true;
    // legacyNavigation, hideDuplicateAlerts, weatherEnabled y
    // attendancePositionWatermarks son switches
    // auto-save: ya están comprometidos en state (commitAutoSaveSwitch, ver
    // convención en SettingsUI.js). attendanceWatermarkVisibility y
    // attendanceWatermarkContent también son opciones auto-save. NO se leen
    // del DOM como borrador acá.
    const weatherEnabled = state.settings.weatherEnabled === true;
    const weatherApiKeyElement = document.getElementById('weatherApiKey');
    const weatherApiKey = weatherApiKeyElement ? weatherApiKeyElement.value.trim() : (state.settings.weatherApiKey || '');
    const weatherLocationInputElement = document.getElementById('weatherLocationInput');
    const weatherLocationRaw = weatherLocationInputElement ? weatherLocationInputElement.value.trim() : (state.settings.weatherLocationRaw || '');

    // Validaciones
    if (!companyName) {
        showSettingsFieldError('companyName', 'El nombre de la empresa es requerido');
        return;
    }

    if (!Number.isFinite(regularHoursPerDay) || regularHoursPerDay < 1 || regularHoursPerDay > 24) {
        showSettingsFieldError('regularHoursPerDay', 'Las horas regulares deben estar entre 1 y 24');
        return;
    }

    if (!Number.isFinite(overtimeFactor) || overtimeFactor < 1 || overtimeFactor > 5) {
        showSettingsFieldError('overtimeFactor', 'El factor de horas extras debe estar entre 1 y 5');
        return;
    }

    if (!Number.isFinite(holidayFactor) || holidayFactor < 1 || holidayFactor > 5) {
        showSettingsFieldError('holidayFactor', 'El factor festivo debe estar entre 1 y 5');
        return;
    }

    if (!Number.isFinite(restDayFactor) || restDayFactor < 1 || restDayFactor > 5) {
        showSettingsFieldError('restDayFactor', 'El factor de día no laborable debe estar entre 1 y 5');
        return;
    }

    if (!Number.isFinite(defaultDeductionPercentage) || defaultDeductionPercentage < 0 || defaultDeductionPercentage > 100) {
        showSettingsFieldError('defaultDeductionPercentage', 'El porcentaje de deducción debe estar entre 0 y 100');
        return;
    }

    let weatherLocation = null;
    if (weatherEnabled && weatherLocationRaw) {
        const cleanLoc = weatherLocationRaw.replace(/^@/, '');
        const match = cleanLoc.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
        if (match) {
            const lat = parseFloat(match[1]);
            const lon = parseFloat(match[2]);
            if (Number.isFinite(lat) && Number.isFinite(lon)) {
                if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
                    showSettingsFieldError('weatherLocationInput', 'Coordenadas fuera de rango (Latitud: -90 a 90, Longitud: -180 a 180)');
                    return;
                }
                weatherLocation = { lat, lon, name: 'Ubicación Personalizada' };
            }
        }
        if (!weatherLocation) {
            showSettingsFieldError('weatherLocationInput', 'Formato de coordenadas inválido. Debe ser: Latitud, Longitud (ej: 18.47, -69.89)');
            return;
        }
    }

    // Guardar configuración
    // Keep the draft's live values in the same canonical form we commit.
    // Otherwise trimming text or normalizing "9.00" to 9 looks like a remote conflict.
    for (const [element, value] of [
        [companyNameElement, companyName], [regularHoursPerDayElement, regularHoursPerDay],
        [overtimeFactorElement, overtimeFactor], [holidayFactorElement, holidayFactor],
        [restDayFactorElement, restDayFactor], [defaultDeductionPercentageElement, defaultDeductionPercentage],
        [weatherApiKeyElement, weatherApiKey], [weatherLocationInputElement, weatherLocationRaw]
    ]) {
        if (element) element.value = String(value);
    }
    // Un factor nuevo alcanza los días ya registrados del período abierto: se avisa al guardar.
    const payInForce = getActivePayrollSettings(state);
    const payFactorsChanged = payRateChanged(payInForce.overtimeFactor, overtimeFactor)
        || payRateChanged(payInForce.holidayFactor, holidayFactor)
        || payRateChanged(state.settings.restDayFactor, restDayFactor);
    const scopedConfigSave = projectsEnabled
        ? payrollUIRuntime.updateConfig(config => ({
            ...config,
            regularHoursPerDay,
            overtimeFactor,
            holidayFactor,
            defaultDeductionPercentage
        }))
        : null;
    stateManager.batchSetState(() => {
        state.settings.companyName = companyName;
        if (!projectsEnabled) {
            state.settings.regularHoursPerDay = regularHoursPerDay;
            state.settings.overtimeFactor = overtimeFactor;
            state.settings.holidayFactor = holidayFactor;
        }
        state.settings.restDayFactor = restDayFactor;
        if (!projectsEnabled) state.settings.defaultDeductionPercentage = defaultDeductionPercentage;
        state.settings.scrollbarMode = scrollbarMode;
        state.settings.showAttendanceCardDeficit = showAttendanceCardDeficit;
        state.settings.attendanceDeficitUnit = attendanceDeficitUnit;
    });
    // legacyNavigation, hideDuplicateAlerts, weatherEnabled y
    // attendancePositionWatermarks NO se reasignan
    // acá: ya están comprometidos en state por commitAutoSaveSwitch. Tampoco
    // las opciones attendanceWatermarkVisibility / attendanceWatermarkContent,
    // comprometidas por commitAutoSaveOption.

    // Guardar ubicación y limpiar caché si cambia
    const prevLocRaw = state.settings.weatherLocationRaw || '';
    state.settings.weatherLocationRaw = weatherLocationRaw;
    state.settings.weatherLocation = weatherLocation;

    if (weatherLocationRaw !== prevLocRaw) {
        if (state.weather?.cache) {
            state.weather.cache.current = null;
            state.weather.cache.forecast = null;
            state.weather.cache.hourly = null;
            state.weather.cache.alerts = null;
        }
    }

    // Weather API key: switch the canonical provider immediately. The
    // WeatherService owns current/forecast/hourly cache invalidation.
    updateWeatherApiKeyProvider({ currentState: state, weatherApiKey });
    state.settings.updatedAt = Date.now();
    state.settings._isDirty = true;

    if (scopedConfigSave) {
        return scopedConfigSave.then(() => {
            saveApplicationData({ announce: 'Configuración guardada' });
            render();
            if (payFactorsChanged) notifyPayRateChange(state, { subject: 'Factores de pago' });
        }).catch(error => {
            logError(error, 'guardar configuración del proyecto');
            showSettingsFormError('No se pudieron guardar los ajustes del proyecto. Revisa los campos pendientes y vuelve a guardar.', document, settingsSaveScope);
        });
    }
    // Toast honesto: verde solo si de verdad se guardó (local + nube).
    saveApplicationData({ announce: 'Configuración guardada' });
    render();
    if (payFactorsChanged) notifyPayRateChange(state, { subject: 'Factores de pago' });
};

// ============================================
// GESTIÓN DE DATOS: EXPORTAR, IMPORTAR, ELIMINAR
// ============================================

/**
 * F1.9 S1: adjunta superficie project-aware al payload de export FILE.
 * Aditiva y solo ON: OFF retorna sin tocar nada (sin claves extra ni
 * llamadas a APIs de proyecto). ON lee via IndexedDB existente + helper
 * puro; nunca incluye cierres. No muta `state`, solo el objeto export.
 */
async function maybeAttachProjectBackup(exportData) {
    if (!isProjectsEnabled()) return;
    const [projectsForBackup, configsForBackup] = await Promise.all([
        indexedDBService.getAll('projects'),
        indexedDBService.getAll('projectPayrollConfigs')
    ]);
    if (!Array.isArray(projectsForBackup)) {
        throw new Error('No se pudo leer el catálogo de obras (projects).');
    }
    if (!Array.isArray(configsForBackup)) {
        throw new Error('No se pudo leer la configuración de nómina por obra (projectPayrollConfigs).');
    }
    let defaultId = null;
    let activeId = null;
    try { defaultId = localStorage.getItem('asistencia_default_project_id'); } catch (_) { /* stay null */ }
    try { activeId = localStorage.getItem('asistencia_active_project_id'); } catch (_) { /* stay null */ }
    const manifest = buildProjectBackupManifest({
        employees: exportData.data.employees,
        positions: exportData.data.positions,
        leaders: exportData.data.leaders,
        attendance: exportData.data.attendance,
        projects: projectsForBackup,
        projectPayrollConfigs: configsForBackup,
        defaultProjectId: defaultId,
        activeProjectId: activeId,
        exportedAt: exportData.exportDate
    });
    exportData.data.projects = projectsForBackup;
    exportData.data.projectPayrollConfigs = configsForBackup;
    exportData.data.projectBackup = manifest;
}

function attachPettyCashBackupCoverage(exportData, pettyCashBackup, coverage) {
    if (!pettyCashBackup || !coverage) return;
    exportData.data.pettyCashCoverage = coverage;
    if (auth?.currentUser && coverage.mode === 'partial-remote') {
        showNotification(`⚠️ Respaldo parcial de Caja Chica: faltan movimientos de ${coverage.missingPeriodCount} periodo(s) no abiertos.`, 'warning');
    } else if (auth?.currentUser && coverage.mode !== 'verified-complete') {
        showNotification('⚠️ Respaldo con copia local de Caja Chica (abre Caja Chica para verificar la nube).', 'warning');
    }
}

function readPettyCashBackupCoverage() {
    return typeof window.getPettyCashBackupCoverage === 'function'
        ? window.getPettyCashBackupCoverage()
        : { mode: 'local-only', uid: auth?.currentUser?.uid || null };
}

function showPettyCashBackupChoiceModal(warning, { canSync = false } = {}, partialLabel = 'Exportar copia parcial') {
    if (!canSync) {
        if (typeof Modal?.confirm !== 'function') return Promise.resolve('partial');
        return Modal.confirm({
            title: warning.title,
            message: warning.message,
            confirmText: partialLabel,
            cancelText: 'Cancelar'
        }).then((ok) => (ok ? 'partial' : 'cancel'));
    }
    if (typeof document === 'undefined') return Promise.resolve('cancel');

    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'pc-backup-choice-title');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:16px;z-index:10050;';

        const card = document.createElement('div');
        card.style.cssText = 'background:var(--bg-card,#1e293b);color:var(--text,#f8fafc);border:1px solid var(--border,rgba(148,163,184,.25));border-radius:14px;max-width:440px;width:100%;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.4);';
        card.innerHTML = `
            <h3 id="pc-backup-choice-title" style="margin:0 0 8px;font-size:1.05rem;">${escapeHTML(warning.title)}</h3>
            <p style="margin:0 0 18px;font-size:.9rem;line-height:1.45;color:var(--text-dim,#cbd5e1);">${escapeHTML(warning.message)}</p>
            <div style="display:flex;flex-direction:column;gap:8px;">
                <button type="button" data-choice="sync" class="btn-primary" style="width:100%;justify-content:center;padding:10px 14px;border-radius:8px;">Cargar faltantes y respaldar</button>
                <button type="button" data-choice="partial" class="btn-secondary" style="width:100%;justify-content:center;padding:10px 14px;border-radius:8px;">${escapeHTML(partialLabel)}</button>
                <button type="button" data-choice="cancel" class="btn-secondary" style="width:100%;justify-content:center;padding:10px 14px;border-radius:8px;opacity:.85;">Cancelar</button>
            </div>
        `;

        const cleanup = (choice) => {
            document.removeEventListener('keydown', onKeyDown);
            overlay.remove();
            resolve(choice);
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') cleanup('cancel');
        };
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup('cancel');
        });
        card.querySelectorAll('button[data-choice]').forEach((btn) => {
            btn.addEventListener('click', () => cleanup(btn.getAttribute('data-choice')));
        });
        document.addEventListener('keydown', onKeyDown);
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        card.querySelector('button[data-choice="sync"]')?.focus();
    });
}

async function resolvePettyCashBeforeBackup(initialSnapshot, buildSnapshot, {
    skipCoverageConfirm = false,
    partialLabel = 'Exportar copia parcial',
    notify = showNotification
} = {}) {
    if (skipCoverageConfirm) {
        return { ok: true, exportData: initialSnapshot.exportData, mode: initialSnapshot.mode };
    }
    const decision = await resolvePettyCashBackupChoice({
        snapshot: initialSnapshot,
        hasSession: Boolean(auth?.currentUser),
        canSync: typeof window.syncAllPettyCashForBackup === 'function' && navigator.onLine !== false,
        promptChoice: (warning, ctx) => showPettyCashBackupChoiceModal(warning, ctx, partialLabel),
        syncMissing: () => {
            notify?.('Cargando periodos faltantes de Caja Chica...', 'info');
            return window.syncAllPettyCashForBackup({
                onProgress: ({ current, total }) => {
                    notify?.(`Cargando Caja Chica (${current}/${total})...`, 'info');
                }
            });
        },
        rebuildSnapshot: buildSnapshot
    });
    if (decision.action === 'cancel') return { ok: false };
    if (decision.action === 'sync-failed') {
        const msg = decision.syncResult?.reason === 'offline'
            ? 'Sin conexión: no se pudieron cargar los periodos faltantes de Caja Chica.'
            : decision.syncResult?.reason === 'detached-restore-blocked'
                ? 'Hay una restauración pendiente: decide qué hacer antes de sincronizar Caja Chica.'
                : 'No se pudieron verificar todos los periodos de Caja Chica. Intenta nuevamente o descarga una copia parcial.';
        notify?.(`❌ ${msg}`, 'error');
        return { ok: false };
    }
    return { ok: true, exportData: decision.exportData, mode: decision.mode };
}

window.exportData = async function (options = {}) {
    try {
        const assertCurrent = captureBackupDatasetRead();
        assertCurrent();
        const buildSnapshot = () => buildUnifiedBackupSnapshot({
            // Contrato base: settings: state.settings, pettyCash y delega superficie Multiobra al helper.
            assertCurrent,
            readAttendanceRecords: () => indexedDBService.getAll('attendance'),
            readMemoryState: () => state,
            readPayrollClosures: () => readPayrollClosuresForBackup(indexedDBService),
            // 💵 M3: lee la verdad durable de pettyCash desde PettyCashStore (no de state.pettyCash)
            readPettyCash: () => PettyCashStore.loadLocal({ strict: true }),
            readPettyCashCoverage: readPettyCashBackupCoverage,
            sanitizePettyCash: sanitizePettyCashForSnapshot,
            attachPettyCashCoverage: attachPettyCashBackupCoverage,
            // F1.9 S1: superficie project-aware aditiva, solo ON (helper retorna sin claves si OFF).
            attachProjectBackup: maybeAttachProjectBackup,
            allowPartial: false,
            source: 'exportData',
            deviceId: getPersistentDeviceId(),
            appVersion: APP_VERSION,
            exportedBy: buildOriginInfo({ user: auth?.currentUser || null })
        });
        const resolved = await resolvePettyCashBeforeBackup(await buildSnapshot(), buildSnapshot, {
            skipCoverageConfirm: Boolean(options?.skipCoverageConfirm),
            partialLabel: 'Exportar copia parcial',
            notify: showNotification
        });
        assertCurrent();
        if (!resolved.ok) return;

        // Crear blob (.json.gz por defecto, o .json si el switch de compatibilidad está activo)
        const shouldCompress = typeof options?.compress === 'boolean'
            ? options.compress
            : !prefersUncompressedBackup();
        const { blob, compressed, deduplicated } = await createBackupBlob(resolved.exportData, {
            compress: shouldCompress,
            deduplicateFingerprints: prefersDeduplicatedBackup()
        });
        assertCurrent();

        // Generar nombre de archivo
        const filename = formatUnifiedBackupFilename({
            companyName: state.settings.companyName,
            exportedAt: resolved.exportData.exportDate,
            mode: resolved.mode,
            prefix: 'backup',
            compressed,
            deduplicated
        });

        registerBackupBlobGuard(blob, assertCurrent);
        // Mostrar menú de exportar
        showExportMenu({
            filename: filename,
            blob: blob,
            title: `Backup - ${state.settings.companyName}`,
            text: `Respaldo de datos del ${new Date().toLocaleDateString('es-DO')}`
        });

    } catch (error) {
        console.error('Error exportando datos:', error);
        const message = error instanceof BackupIncompleteError || error?.code === 'BACKUP_DATASET_CHANGED'
            ? `❌ ${error.message}`
            : '❌ Error al exportar datos';
        showNotification(message, 'error');
    }
};

/**
 * 📸 Creador de Snapshots accesible globalmente para RestoreUI
 */
window.createFirebaseSnapshot = async function (type = 'auto', reason = null) {
    if (!window.currentUser) return null;
    try {
        const id = await FirebaseService.createSnapshot(state, type, reason);
        return id;
    } catch (error) {
        console.error('Error creando snapshot:', error);
        throw error;
    }
};

/**
 * 🛠️ Aplica los datos de un backup al estado actual y guarda localmente
 */
async function applyBackupData(importedData, { pettyCashCloud = 'none', onProjectChoiceRetry = null } = {}) {
    let previous = null, suspendedSaveOptions = null, isolationActive = false, durableCommitted = false, pettyCashRestore = null;
    try {
        const data = importedData.data;
        const closureOptions = payrollClosureRestoreOptions(data);
        const hasPettyCash = Object.prototype.hasOwnProperty.call(data, 'pettyCash');
        if (hasPettyCash) assertFilePettyCashShape(data.pettyCash);
        const preparedPettyCash = hasPettyCash ? preparePettyCashBackupForRestore(data.pettyCash) : null;
        const coverageMode = data.pettyCashCoverage?.mode || null;
        const partialCoverage = Boolean(coverageMode && coverageMode !== 'verified-complete');
        const restoreEpoch = stampDatasetEpochOptions({});
        pettyCashRestore = preparedPettyCash
            ? PettyCashStore.prepareLocalRestore(preparedPettyCash.pettyCash, {
                retainLocal: partialCoverage,
                cloudMode: pettyCashCloud,
                isDatasetCurrent: () => !isLocalDataWipeInProgress() && restoreEpoch.__datasetEpochRef.value === restoreEpoch.__datasetEpoch
            }) : null;
        const assertRestoreCurrent = () => {
            if (pettyCashRestore && !pettyCashRestore.isCurrent()) {
                throw new Error('Cambió la cuenta o los datos antes de restaurar Caja Chica');
            }
        };
        // Obras: mismo preflight que FULL, antes de tocar nada. Adopta el
        // catálogo y la config de nómina del respaldo y asigna los datos sin
        // obra; sin esto la config se perdía y los projectId del respaldo
        // quedaban huérfanos en un dispositivo que no conocía la obra.
        const previousProjectPointers = readRestoreProjectPointers();
        const projects = await prepareRestoreProjectSurface(data);
        assertRestoreCurrent();
        suspendedSaveOptions = beginFullImportIsolation();
        isolationActive = true;
        previous = { settings: state.settings, employees: state.employees, positions: state.positions,
            leaders: state.leaders, attendance: state.attendance, tempAssignments: state.tempAssignments,
            dayHoursConfig: state.dayHoursConfig };
        // H-05 A5: ingress legacy backup/snapshot — sanear exportConfig transitorio antes de aplicar
        if (data && typeof data === 'object') sanitizeExportConfig(data);
        if (importedData && typeof importedData === 'object') sanitizeExportConfig(importedData);
        // Also sanitize .state if snapshot shape { state: {...} }
        if (data && data.state && typeof data.state === 'object') sanitizeExportConfig(data.state);

        // Sobrescribir estado (Atomicity local)
        state.settings = data.settings || { ...state.settings };
        state.positions = data.positions || [];
        state.employees = data.employees || [];
        state.leaders = data.leaders || [];
        state.attendance = data.attendance || {};
        state.tempAssignments = data.tempAssignments || [];
        state.dayHoursConfig = data.dayHoursConfig || {};

        // Sincronizar timestamps locales
        const now = Date.now();
        if (!state.settings.updatedAt) state.settings.updatedAt = now;
        state.employees.forEach(e => { if (!e.updatedAt) e.updatedAt = now; });
        state.positions.forEach(p => { if (!p.updatedAt) p.updatedAt = now; });
        Object.values(state.attendance).forEach(a => { if (!a.updatedAt) a.updatedAt = now; });

        // 🧹 Sanitización preventiva antes de guardar
        if (typeof sanitizePositions === 'function') {
            sanitizePositions(state);
        }

        // Reemplazo total del dataset (+ normalización + sanitización ya aplicadas) →
        // coherencia explícita antes de persistir/render. invalidateAllStats() subsume
        // la invalidación que pediría sanitizePositions (limpia TODO el statsCache).
        invalidateAllStats();
        buildAttendanceIndex();

        // Guardar en IndexedDB
        const saveOptions = projects
            ? { clearFirst: true, ...closureOptions, projectSurface: projects, entityScope: projects.incomingScope }
            : { clearFirst: true, ...closureOptions };
        // Explicitly exclude any stale UI cache when the backup has no cash surface.
        assertRestoreCurrent();
        if (!await saveToIndexedDB({ ...saveOptions, pettyCash: null, pettyCashRestore })) {
            throw new Error('No se pudo restaurar el respaldo; se conservaron los datos anteriores.');
        }
        durableCommitted = true;
        if (projects) commitRestoredProjectSurface(projects, previousProjectPointers);
        endFullImportIsolation({ commit: true });
        isolationActive = false;

        // 💵 M3: restaurar la caja chica si el backup la trae (formato nuevo).
        // Backups viejos sin pettyCash: los stores locales quedan intactos
        // (clearFirst ya no los toca) — no se destruye lo que el archivo no
        // puede restaurar.
        let pettyCashRestoreWarning = null;
        if (preparedPettyCash) {
            try {
                // FILE local cash and requested verified-owner queue committed
                // together. Detached mode never queues. Only drain after commit;
                // a failed network attempt leaves the real durable queue intact.
                await pettyCashRestore.flushCommittedQueue();
                if (pettyCashCloud === 'replace' && partialCoverage) {
                    pettyCashRestoreWarning = 'Respaldo parcial de Caja Chica: se aplicó en modo fusión para proteger periodos no incluidos.';
                } else if (preparedPettyCash.unrecoverableReceiptCount > 0) {
                    pettyCashRestoreWarning = `${preparedPettyCash.unrecoverableReceiptCount} comprobante(s) solo local(es) no se pueden recuperar desde este backup.`;
                }
                console.log('💵 Caja chica restaurada desde el backup');
            } catch (e) {
                console.warn('⚠️ No se pudo restaurar la caja chica del backup:', e);
                pettyCashRestoreWarning = 'Caja Chica y su cola se guardaron localmente; no pudo iniciarse la sincronización.';
            }
        }

        showNotification(
            pettyCashRestoreWarning ? `⚠️ Datos principales restaurados. ${pettyCashRestoreWarning}` : '✅ Datos restaurados localmente',
            pettyCashRestoreWarning ? 'warning' : 'success'
        );
        render(); // Refrescar UI

        return true;
    } catch (error) {
        const stillCurrent = !pettyCashRestore || pettyCashRestore.isLocalDatasetCurrent();
        if (!durableCommitted && previous && !stillCurrent) {
            // The prior memory may belong to a different dataset now.
            // Block implicit saves before releasing the isolation, including
            // the pagehide flush during reload. An already-active wipe or
            // inter-tab replacement owns its own reload/completion.
            if (!isLocalDataWipeInProgress()) reloadStaleTab('Los datos o la cuenta cambiaron durante la restauración. Recargando los datos guardados…');
        }
        if (!durableCommitted && previous && stillCurrent) {
            stateManager.batchSetState(() => Object.assign(stateManager.getState(), previous));
            invalidateAllStats();
            buildAttendanceIndex();
            render();
        }
        if (isolationActive) endFullImportIsolation({ commit: false });
        if (!durableCommitted && stillCurrent) resumeSuspendedSaveOptions(suspendedSaveOptions);
        if (handleRestoreProjectChoiceRequired(error, onProjectChoiceRetry)) {
            showNotification('Hay datos sin obra asignada. Elige una obra para continuar la restauración.', 'warning');
            return false;
        }
        console.error("Error aplicando backup:", error);
        logError(error, 'aplicar el backup local');
        showNotification('❌ Error al aplicar backup local: ' + translateError(error, { fallbackContext: 'aplicar el backup local' }), 'error');
        return false;
    }
}

// Reanudar después de elegir obra conserva la acción de restauración original
// (incluidos el aislamiento local y el hook de éxito del onboarding).
async function restoreBackupWithProjectChoice(importedData, options, onRestored) {
    const ok = await applyBackupData(importedData, {
        ...options,
        onProjectChoiceRetry: data => restoreBackupWithProjectChoice({ ...importedData, data }, options, onRestored)
    });
    if (!ok) return false;
    await onRestored();
    return true;
}

/**
 * M2: deja la marca de «restauración solo en este dispositivo». Sin ella, el
 * siguiente inicio de sesión aplicaría la nube sobre lo restaurado.
 */
function markDetachedRestoreAfterApply(importedData, previousUid) {
    const data = importedData?.data || importedData || {};
    const marked = markDetachedRestore({
        previousUid,
        hasPettyCash: Boolean(data.pettyCash && typeof data.pettyCash === 'object')
    });
    if (!marked) {
        showNotification('⚠️ No se pudo recordar la restauración. Antes de iniciar sesión, guarda tu archivo de respaldo: la nube podría reemplazar lo restaurado.', 'warning');
    }
}

/**
 * M2: «Subir lo restaurado a esta cuenta». Mismo contrato que la restauración de
 * snapshot: re-estampar para que lo restaurado gane el LWW por registro, olvidar
 * los watermarks de subida y subir la asistencia por fechas (el espejo la
 * excluye). Lo que solo existe en la nube no se borra. Caja Chica: modo
 * 'replace' de enqueueRestored (gana lo restaurado; no borra documentos).
 */
async function uploadDetachedRestoreToAccount() {
    const prepared = prepareRestoredState({
        employees: state.employees, positions: state.positions,
        leaders: state.leaders, attendance: state.attendance
    });
    stateManager.batchSetState(() => {
        state.employees = prepared.employees.map(e => new Employee(e));
        state.positions = prepared.positions.map(p => new Position(p));
        state.leaders = prepared.leaders.map(l => new Leader(l));
        state.attendance = prepared.attendance;
    });
    invalidateAllStats();
    buildAttendanceIndex();
    FirebaseService.resetEntityUploadTrackers();
    await saveApplicationData({ immediate: true, force: true, dateKeys: prepared.dateKeys, awaitOutboxEnqueue: true });
    const pettyCash = await PettyCashStore.loadLocal();
    await PettyCashStore.enqueueRestored(pettyCash, { mode: 'replace', awaitFlush: true });
    return { ok: true };
}

/**
 * M2: una restauración hecha sin sesión («Desconectar y restaurar» o «Restaurar
 * local» sin cuenta) decide ANTES de cualquier sincronización. Mientras la marca
 * exista no sube nada (PersistenceService / PettyCashStore) y el login no
 * arranca la descarga. Otra cuenta ya quedó frenada por el guardián de dueño.
 * @returns {Promise<{proceed: boolean, prepared: boolean}>} proceed: el arranque
 *   normal puede seguir; prepared: la subida ya reclamó el dueño local e
 *   inicializó Proyectos (no repetirlo).
 */
let _detachedDecisionPending = false;

// M2 (dos pestañas): si otra pestaña reemplazó el dataset o ya resolvió la
// restauración desconectada, esta pestaña tiene en memoria datos anteriores.
// Se bloquean los guardados implícitos (también el pagehide) y se recarga.
let _staleTabReloadTimer = null;
let _staleTabReloading = false;
function reloadStaleTab(message) {
    beginLocalDataWipe();
    // Storage events are asynchronous; the shared fence can already exist
    // before onReplacing arrives, or change after this timer was scheduled.
    const replacementBlocksReload = () => {
        const raw = readDatasetReplacement();
        return raw === undefined || isFencedReplacement(raw);
    };
    const waitForReplacement = () => {
        if (_staleTabReloadTimer !== null) clearTimeout(_staleTabReloadTimer);
        _staleTabReloadTimer = null;
        try { showNotification('Se están reemplazando los datos en otra pestaña. Espera a que termine o reintenta allí si falló.', 'info'); } catch (_) { /* noop */ }
    };
    if (replacementBlocksReload()) {
        waitForReplacement();
        return;
    }
    if (_staleTabReloadTimer !== null || _staleTabReloading) return;
    try { showNotification(message, 'info'); } catch (_) { /* noop */ }
    _staleTabReloadTimer = setTimeout(() => {
        _staleTabReloadTimer = null;
        if (replacementBlocksReload()) {
            waitForReplacement();
            return;
        }
        _staleTabReloading = true;
        location.reload();
    }, 50);
}
if (typeof window !== 'undefined') {
    installCrossTabDatasetGuard({
        onReplaced: () => reloadStaleTab('Los datos se restauraron en otra pestaña. Recargando esta…'),
        // The callback may itself be late: re-read the current marker and
        // cancel any scheduled reload while shared replacement is fenced.
        onReplacing: () => reloadStaleTab('Los datos se restauraron en otra pestaña. Recargando esta…'),
        detachedKey: DETACHED_RESTORE_LS_KEY,
        isDetachedDecisionPending: () => _detachedDecisionPending,
        onDetachedDecidedElsewhere: () => reloadStaleTab('La restauración ya se resolvió en otra pestaña. Recargando esta…')
    });
}

async function prepareOutboxSession(uid, isCurrent) {
    const unassigned = await MainSyncStore.unassignedCount().catch(() => null);
    if (!isCurrent()) return false;
    if (unassigned === null || !MainSyncStore.resumeForOwner(uid)) {
        MainSyncStore.pauseForAuthChange();
        state.syncStatus = 'error';
        showNotification(unassigned === null
            ? 'No se pudo leer la cola local. Sincronización en pausa.'
            : 'No se pudo verificar la cuenta local. Sincronización en pausa.', 'error');
        return false;
    }
    updateBadgeQueue();
    if (unassigned) showNotification(
        'Hay cambios locales sin cuenta verificada. Se conservarán sin enviar hasta revisarlos.', 'warning'
    );
    return true;
}

async function passDetachedRestoreGate(user, isCurrent) {
    const marker = getDetachedRestore();
    if (!marker) return { proceed: true, prepared: false };
    let prepared = false;
    const confirmedContext = captureCloudOperationContext();
    const gate = await runDetachedRestoreLoginGate({
        user,
        marker,
        isCurrent,
        ask: async () => {
            _detachedDecisionPending = true;
            try {
                return await askDetachedRestoreChoice({ email: user.email || user.uid, marker });
            } finally {
                _detachedDecisionPending = false;
            }
        },
        upload: async () => {
            // Mismo orden que el login normal: dueño local y Proyectos antes de guardar.
            claimLocalOwnership(user.uid);
            try { await initProjectsInfrastructure({ uid: user.uid }); } catch (_) { /* igual que el login */ }
            prepared = true;
            if (!isCurrent()) return { ok: false };
            if (!MainSyncStore.resumeForOwner(user.uid)) return { ok: false };
            return uploadDetachedRestoreToAccount();
        },
        useCloud: () => replaceLocalWithCloud({confirmedContext,allowUnclaimedOwner:true}),
        logout: async () => {
            await FirebaseService.logout();
            window.currentUser = null;
            showNotification('Sesión cerrada. Lo restaurado sigue solo en este teléfono.', 'info');
            render();
        }
    });
    return { proceed: gate.proceed && isCurrent(), prepared };
}

/**
 * 📁 Punto de entrada principal para importación de archivos
 */
window.importData = function (event) {
    const file = event.target.files[0];
    if (!file) return;
    window.loadBackupFromFile(file);
    event.target.value = ''; // Resetear input
};

/**
 * 📂 PROCESAR ARCHIVO DE BACKUP (Global para PWA y Onboarding)
 * `hooks` (opcional): { onSuccess, onError } para integraciones como el
 * onboarding v2. Los callers existentes (1 argumento) no cambian de conducta.
 */
window.loadBackupFromFile = function (file, hooks = {}) {
    if (!file) return;
    const onSuccess = typeof hooks.onSuccess === 'function' ? hooks.onSuccess : null;
    const onError = typeof hooks.onError === 'function' ? hooks.onError : null;

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const { text: backupText } = await decodeBackupFileBytes(e.target.result);
            let importedData = parsePortableBackup(backupText);

            // F1.9 S1: preserve project surface across LegacyMigrator (which only
            // knows legacy tables). Re-attach verbatim if the migrator drops it —
            // no rewrite, no adoption; diagnostics still see the original keys.
            // Unknown/new metadata never breaks the legacy path.
            const __preContainer = (importedData && typeof importedData === 'object' && importedData.data && typeof importedData.data === 'object')
                ? importedData.data
                : (importedData && typeof importedData === 'object' ? importedData : null);
            const __hasClosures = __preContainer && Object.prototype.hasOwnProperty.call(__preContainer, 'payrollClosures');
            const __preClosures = __hasClosures ? __preContainer.payrollClosures : undefined;
            const __preProjects = __preContainer && Array.isArray(__preContainer.projects) ? __preContainer.projects : null;
            const __preConfigs = __preContainer && Array.isArray(__preContainer.projectPayrollConfigs) ? __preContainer.projectPayrollConfigs : null;
            const __preManifest = __preContainer && __preContainer.projectBackup && typeof __preContainer.projectBackup === 'object' ? __preContainer.projectBackup : null;

            // 🚛 Filtro de Migración Legacy
            if (LegacyMigrator.needsMigration(importedData)) {
                importedData = LegacyMigrator.migrate(importedData);
                try {
                    const __postContainer = importedData && importedData.data && typeof importedData.data === 'object' ? importedData.data : null;
                    if (__postContainer) {
                        if (__hasClosures) __postContainer.payrollClosures = __preClosures;
                        if (__preProjects && !Array.isArray(__postContainer.projects)) __postContainer.projects = __preProjects;
                        if (__preConfigs && !Array.isArray(__postContainer.projectPayrollConfigs)) __postContainer.projectPayrollConfigs = __preConfigs;
                        if (__preManifest && typeof __postContainer.projectBackup !== 'object') __postContainer.projectBackup = __preManifest;
                    }
                } catch (_) { /* preserve-only, never break legacy path */ }
            }

            if (!importedData.data) throw new Error('Formato de archivo inválido');

            // F1.9 S1: pure preflight diagnostics (helper has no IO; local reads
            // only here, read-only, no pointer/registry writes, no clearFirst change).
            // OFF: empty local context — no project API calls, legacy warning only.
            // ON: best-effort local snapshot for foreign/closure/petty diagnosis.
            let projectDiagnostics = null;
            try {
                if (!isProjectsEnabled()) {
                    projectDiagnostics = diagnoseProjectBackup(importedData, {
                        localProjects: [],
                        localProjectIds: [],
                        defaultProjectId: null,
                        activeProjectId: null,
                        canonicalProjectId: null,
                        localClosures: [],
                        localPayrollConfigs: [],
                        localPettyCash: null
                    });
                } else {
                    let localProjectsForDiag = [];
                    let localConfigsForDiag = [];
                    let localClosuresForDiag = [];
                    let localPettyForDiag = null;
                    try { localProjectsForDiag = await indexedDBService.getAll('projects').catch(() => []); } catch (_) { localProjectsForDiag = []; }
                    try { localConfigsForDiag = await indexedDBService.getAll('projectPayrollConfigs').catch(() => []); } catch (_) { localConfigsForDiag = []; }
                    try { localClosuresForDiag = await indexedDBService.getAll('payrollClosures').catch(() => []); } catch (_) { localClosuresForDiag = []; }
                    try { localPettyForDiag = await PettyCashStore.loadLocal().catch(() => null); } catch (_) { localPettyForDiag = null; }
                    let localDefaultForDiag = null;
                    let localActiveForDiag = null;
                    try { localDefaultForDiag = localStorage.getItem('asistencia_default_project_id'); } catch (_) { /* null */ }
                    try { localActiveForDiag = localStorage.getItem('asistencia_active_project_id'); } catch (_) { /* null */ }
                    projectDiagnostics = diagnoseProjectBackup(importedData, {
                        localProjects: localProjectsForDiag || [],
                        defaultProjectId: localDefaultForDiag,
                        activeProjectId: localActiveForDiag,
                        canonicalProjectId: null,
                        localClosures: localClosuresForDiag || [],
                        localPayrollConfigs: localConfigsForDiag || [],
                        localPettyCash: localPettyForDiag
                    });
                }
            } catch (e) {
                console.warn('⚠️ loadBackupFromFile: diagnóstico de proyecto no disponible:', e);
                projectDiagnostics = null;
            }

            RestoreUI.showComparisonModal(importedData, state, {
                // Opción 1: Restaurar Local (Offline)
                onLocalRestore: async () => {
                    // M2: sin sesión no hay cuenta a la que subir. Nada se encola y
                    // el próximo inicio de sesión pide decidir (DetachedRestoreGuard).
                    const detached = !window.currentUser;
                    await restoreBackupWithProjectChoice(importedData, detached ? {} : { pettyCashCloud: 'merge' }, async () => {
                        if (detached) markDetachedRestoreAfterApply(importedData, null);
                        if (onSuccess) onSuccess();
                        setTimeout(() => location.reload(), 1200);
                    });
                },

                // Opción 2: Desconectar y Restaurar (Evitar impacto en nube antigua)
                onDisconnectRestore: async () => {
                    const previousUid = window.currentUser?.uid || null;
                    await FirebaseService.logout();
                    window.currentUser = null;
                    await restoreBackupWithProjectChoice(importedData, {}, async () => {
                        // M2: al volver a iniciar sesión se pregunta antes de sincronizar.
                        markDetachedRestoreAfterApply(importedData, previousUid);
                        if (onSuccess) onSuccess();
                        showNotification('🚶 Sesión cerrada y backup restaurado localmente', 'info');
                        setTimeout(() => location.reload(), 1200);
                    });
                },

                // Opción 3: Reemplazo Total de la Nube
                onReplaceCloudRestore: async () => {
                    // 1. Aplicar localmente primero
                    await restoreBackupWithProjectChoice(importedData, { pettyCashCloud: 'replace' }, async () => {
                        // Datos ya restaurados en el dispositivo aunque la nube falle después.
                        if (onSuccess) onSuccess();

                        // 2. Bloquear UI para proceso crítico
                        const syncLoader = document.createElement('div');
                        syncLoader.innerHTML = `
                            <div style="position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(15, 23, 42, 0.98); display:flex; flex-direction:column; align-items:center; justify-content:center; z-index:10050; color:white; font-family:sans-serif; gap:25px;">
                                <div class="sync-spinner" style="width:60px; height:60px; border:6px solid rgba(255,255,255,0.05); border-top:6px solid #ef4444; border-radius:50%; animation: spin 1s linear infinite;"></div>
                                <div style="text-align:center;">
                                    <div style="font-weight:800; font-size:1.4rem; color:#f1f5f9; margin-bottom:8px;">🔥 REEMPLAZANDO NUBE...</div>
                                    <div style="color:#94a3b8; font-size:0.95rem; max-width:300px; line-height:1.5;">Estamos borrando los datos antiguos y subiendo tu backup. No cierres esta ventana.</div>
                                </div>
                                <style>@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }</style>
                            </div>`;
                        document.body.appendChild(syncLoader);

                        // 3. Reemplazo del dataset principal (Modo Espejo). DataOps congela el
                        // estado antes de borrar (los listeners vaciaban state.employees),
                        // crea el snapshot de seguridad, purga pendientes y borra SOLO las
                        // colecciones principales. Caja Chica ya quedó encolada arriba:
                        // antes se borraba en la nube y nunca se volvía a subir.
                        let result;
                        try {
                            debug.log('☁️ Iniciando limpieza espejo en la nube...');
                            result = await replaceCloudWithLocal();
                        } catch (err) {
                            result = { ok: false, reason: 'unexpected', error: err };
                        }
                        if (result?.ok) {
                            showNotification('🚀 Nube actualizada con éxito', 'success');
                            // 🔄 Refrescar tras éxito
                            setTimeout(() => location.reload(), 1000);
                        } else {
                            console.error('Error sincronizando nube tras backup:', result?.reason, result?.error);
                            showNotification('⚠️ Error al actualizar nube, pero los datos locales están guardados.', 'warning');
                            if (syncLoader) syncLoader.remove();
                            render();
                        }
                    });
                }
            }, { projectDiagnostics });

        } catch (err) {
            logError(err, 'leer el backup');
            showNotification('❌ Error al leer el backup: ' + translateError(err, { fallbackContext: 'leer el backup' }), 'error');
            if (onError) onError(err);
        }
    };
    reader.readAsArrayBuffer(file);
};

window.deleteAllData = function () {
    // Usar el nuevo sistema robusto de DataService (Borrado Local)
    dataService.reset();
};

/**
 * 🧹 Ajustes/Datos → "Eliminar historial de empleados borrados": tombstonea
 * la asistencia HUÉRFANA (de empleados que ya no existen). Robusto: el
 * borrado se propaga (no revive). Pide confirmación (destructivo).
 */
window.purgeOrphanAttendanceHandler = function () {
    // 🛡️ Guardia anti-borrado-masivo: si los empleados no cargaron todavía (o
    // su carga falló), liveIds queda vacío y TODA la asistencia se vería como
    // "huérfana". No se puede distinguir con certeza "no cargó" de "no hay
    // empleados", así que ante lista vacía se aborta — el costo de un falso
    // positivo es el borrado de todo el historial.
    if (!state.isDataLoaded || !Array.isArray(state.employees) || state.employees.length === 0) {
        showNotification('No se puede limpiar ahora: la lista de empleados no está disponible. Recargá e intentá de nuevo.', 'warning');
        return;
    }
    const liveIds = new Set(state.employees.map(e => String(e.id)));
    const orphanCount = collectOrphanAttendanceKeys(state.attendance, liveIds).length;
    if (orphanCount === 0) {
        showNotification('No hay historial de empleados borrados para limpiar.', 'info');
        return;
    }
    if (!window.showConfirm) return;
    window.showConfirm({
        title: '🧹 Eliminar historial de empleados borrados',
        message: `Se eliminarán <strong>${orphanCount}</strong> registro(s) de asistencia que pertenecían a empleados ya borrados.<br><br>` +
            `No afecta a ningún empleado actual. El borrado se propaga a tus otros dispositivos. ¿Continuar?`,
        confirmText: 'Sí, eliminar',
        cancelText: 'Cancelar',
        type: 'danger',
        onConfirm: () => {
            const removed = purgeOrphanAttendance();
            showNotification(`🧹 ${removed} registro(s) de asistencia huérfana eliminados.`, 'success');
            render();
        }
    });
};

/**
 * 📋 Exporta el registro local de errores técnicos (ErrorLog.js) como un
 * archivo .txt descargable/compartible — para que el usuario pueda mandarlo
 * a soporte sin copiar pantallazos de la consola del navegador.
 */
window.exportErrorLog = function () {
    const entries = getAllErrors();
    if (entries.length === 0) {
        showNotification('No hay errores registrados para exportar.', 'info');
        return;
    }
    const text = formatErrorLogAsText(entries);
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `log-errores-${dateStr}.txt`;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8;' });
    showExportMenu({
        filename,
        blob,
        title: 'Log de errores',
        text: `Registro de errores técnicos exportado el ${new Date().toLocaleDateString('es-DO')}`
    });
};


function MultiPositionModal() {
    const emp = state.selectedEmployee;
    if (!emp) return '';

    const key = `${emp.id}-${getDateKey(state.selectedDate)}`;
    let att = state.attendance[key] || {
        employeeId: emp.id,
        date: getDateKey(state.selectedDate),
        present: true,
        hoursWorked: 0,
        overtimeHours: 0,
        isHoliday: isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays),
        multiPosition: false,
        positionHours: [],
        notes: ''
    };

    // Inicializar positionHours si no existe
    if (!att.positionHours) {
        att.positionHours = [];
    }

    // Si no tiene positionHours pero tiene selectedPosition, inicializar
    if (att.positionHours.length === 0 && att.selectedPosition) {
        att.positionHours = [{
            positionId: att.selectedPosition,
            hours: att.hoursWorked || 0,
            overtimeHours: att.overtimeHours || 0
        }];
    }

    // Calcular totales
    const totalHours = att.positionHours.reduce((sum, ph) => sum + ph.hours, 0);
    const totalOvertime = att.positionHours.reduce((sum, ph) => sum + ph.overtimeHours, 0);

    // Posiciones usadas
    const usedPositions = att.positionHours.map(ph => ph.positionId);
    const availablePositions = emp.positions.filter(pid => !usedPositions.includes(pid));

    return `<div class="modal-overlay" data-app-close-on-self="close-modal">
                <div class="modal-content" style="max-width: 600px;">
                    <div class="modal-header">
                        <h2 class="modal-title">⚙️ Detalles de Asistencia</h2>
                        <button type="button" class="modal-close" data-app-fn="close-modal" aria-label="Cerrar">✕</button>
                    </div>
                    <div class="modal-body" style="max-height: 70vh; overflow-y: auto;">
                        <!-- Información del empleado -->
                        <div style="background: #1e293b; padding: 12px; border-radius: 8px; margin-bottom: 16px; border: 1px solid #334155;">
                            <div style="display: flex; align-items: center; gap: 12px;">
                                <div class="employee-number">${emp.number}</div>
                                <div style="flex: 1;">
                                    <div style="font-weight: 600; color: #f1f5f9;">${emp.name}</div>
                                    <div style="font-size: 0.75rem; color: #94a3b8;">${formatDate(state.selectedDate)}</div>
                                </div>
                                ${isDayHoliday(state.selectedDate, getActivePayrollSettings(state).holidays) ? '<div style="font-size: 1.5rem;">☀️</div>' : ''}
                            </div>
                        </div>
                        
                        <!-- Distribución de horas por posición -->
                        ${emp.positions.length > 1 ? `
                            <div style="margin-bottom: 20px;">
                                <div style="font-size: 0.875rem; font-weight: 600; color: #f1f5f9; margin-bottom: 12px; display: flex; align-items: center; gap: 8px;">
                                    <span>🔄 Distribución por Posición</span>
                                    <span style="font-size: 0.75rem; color: #64748b; font-weight: 400;">(Opcional para empleados con múltiples posiciones)</span>
                                </div>
                                
                                <div style="display: flex; flex-direction: column; gap: 12px;">
                                    ${att.positionHours.length === 0 ? `
                                        <div style="text-align: center; padding: 30px 20px; background: #1e293b; border-radius: 8px; border: 2px dashed #334155;">
                                            <div style="font-size: 2rem; margin-bottom: 8px; opacity: 0.3;">🎯</div>
                                            <div style="font-size: 0.875rem; color: #94a3b8;">Sin distribución específica</div>
                                            <div style="font-size: 0.75rem; color: #64748b; margin-top: 4px;">Las horas se registrarán en la posición principal</div>
                                        </div>
                                    ` : att.positionHours.map((ph, idx) => {
        const pos = state.positions.find(p => p.id === ph.positionId);
        return `
                                            <div style="background: #1e293b; padding: 12px; border-radius: 8px; border: 2px solid ${pos?.color || '#334155'};">
                                                <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 12px;">
                                                    <div style="width: 16px; height: 16px; border-radius: 50%; background: ${pos?.color || '#64748b'};"></div>
                                                    <div style="flex: 1; font-weight: 600; color: #f1f5f9;">${pos?.name || 'Posición desconocida'}</div>
                                                    <button type="button" data-app-fn="removePositionHours" data-arg="${idx}" aria-label="Quitar posición"
                                                            style="background: transparent; border: 1px solid #ef4444; color: #ef4444; padding: 4px 8px; border-radius: 6px; font-size: 0.75rem; cursor: pointer; transition: all 0.2s;"
                                                            onmouseover="this.style.background='#ef4444'; this.style.color='#fff'"
                                                            onmouseout="this.style.background='transparent'; this.style.color='#ef4444'">
                                                        🗑️
                                                    </button>
                                                </div>
                                                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                                                    <div>
                                                        <label style="font-size: 0.75rem; color: #94a3b8; display: block; margin-bottom: 4px;">⏱️ Horas Regulares</label>
                                                        <input type="number" inputmode="decimal" autocomplete="off" value="${ph.hours}" min="0" max="24" step="0.5"
                                                               oninput="updatePositionHours(${idx}, 'hours', this.value)"
                                                               style="width: 100%; background: #0f172a; border: 1px solid #334155; color: #f1f5f9; padding: 8px; border-radius: 6px; font-size: 1rem;">
                                                    </div>
                                                    <div>
                                                        <label style="font-size: 0.75rem; color: #94a3b8; display: block; margin-bottom: 4px;">⚡ Horas Extras</label>
                                                        <input type="number" inputmode="decimal" autocomplete="off" value="${ph.overtimeHours}" min="0" max="12" step="0.5"
                                                               oninput="updatePositionHours(${idx}, 'overtimeHours', this.value)"
                                                               style="width: 100%; background: #0f172a; border: 1px solid #334155; color: #f1f5f9; padding: 8px; border-radius: 6px; font-size: 1rem;">
                                                    </div>
                                                </div>
                                            </div>
                                        `;
    }).join('')}
                                </div>
                                
                                ${availablePositions.length > 0 ? `
                                    <button type="button" data-app-fn="addPositionHours"
                                            style="width: 100%; background: #1e293b; border: 2px dashed #334155; color: #06b6d4; padding: 12px; border-radius: 8px; font-weight: 600; cursor: pointer; transition: all 0.2s;"
                                            onmouseover="this.style.borderColor='#06b6d4'; this.style.background='rgba(6, 182, 212, 0.1)'" 
                                            onmouseout="this.style.borderColor='#334155'; this.style.background='#1e293b'">
                                        ➕ Agregar Otra Posición
                                    </button>
                                ` : ''}
                            </div>
                        ` : ''}
                        
                        <!-- Campos de horas (si no usa distribución) -->
                        ${att.positionHours.length === 0 ? `
                            <div style="margin-bottom: 20px;">
                                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                                    <div class="form-group">
                                        <label class="form-label">⏱️ Horas Trabajadas</label>
                                        <input type="number" inputmode="decimal" autocomplete="off" id="simpleHours" class="form-input" 
                                               value="${att.hoursWorked || getDayHours(state.selectedDate)}" 
                                               min="0" max="24" step="0.5">
                                    </div>
                                    <div class="form-group">
                                        <label class="form-label">⚡ Horas Extras</label>
                                        <input type="number" inputmode="decimal" autocomplete="off" id="simpleOvertimeHours" class="form-input" 
                                               value="${att.overtimeHours || 0}" 
                                               min="0" max="12" step="0.5">
                                    </div>
                                </div>
                            </div>
                        ` : ''}
                        
                        <!-- Resumen de totales -->
                        <div style="background: linear-gradient(135deg, #0f172a, #1e293b); padding: 16px; border-radius: 8px; border: 1px solid #334155; margin-bottom: 20px;">
                            <div style="font-size: 0.875rem; color: #94a3b8; margin-bottom: 12px;">📊 Total del Día:</div>
                            <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px;">
                                <div>
                                    <div style="font-size: 0.75rem; color: #64748b;">Horas Regulares</div>
                                    <div style="font-size: 1.75rem; font-weight: 700; color: #10b981;" id="totalHoursDisplay">${totalHours}h</div>
                                </div>
                                <div>
                                    <div style="font-size: 0.75rem; color: #64748b;">Horas Extras</div>
                                    <div style="font-size: 1.75rem; font-weight: 700; color: #3b82f6;" id="totalOvertimeDisplay">${totalOvertime}h</div>
                                </div>
                            </div>
                        </div>
                        
                        <!-- Notas -->
                        <div class="form-group">
                            <label class="form-label" style="display: flex; align-items: center; gap: 8px;">
                                <span>📝 Notas</span>
                                <span style="font-size: 0.75rem; color: #64748b; font-weight: 400;">(Opcional)</span>
                            </label>
                            <textarea id="attendanceNotes" class="form-textarea" 
                                      placeholder="Ej: Salió temprano por cita médica, trabajó en proyecto especial..."
                                      style="min-height: 80px;">${att.notes || ''}</textarea>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-app-fn="close-modal">Cancelar</button>
                        <button type="button" data-app-fn="deleteCurrentAttendance"
                                style="background: transparent; border: 2px solid #ef4444; color: #ef4444; padding: 10px 20px; border-radius: 8px; font-weight: 600; cursor: pointer; transition: all 0.2s;"
                                onmouseover="this.style.background='#ef4444'; this.style.color='#fff'"
                                onmouseout="this.style.background='transparent'; this.style.color='#ef4444'">
                            🗑️ Eliminar Asistencia
                        </button>
                        <button type="button" class="btn btn-primary" data-app-fn="saveMultiPosition">${icons.get('save', { size: 14 }) || ''} Guardar</button>
                    </div>
                </div>
            </div>`;
}

function ContextMenu() {
    if (!state.contextMenu) return '';

    const { type, employeeId, date, x, y } = state.contextMenu;

    // ✅ Menú para vista semanal
    if (type === 'week') {
        return `<div class="context-menu" style="left:${x}px;top:${y}px;">
                    <div class="context-menu-item" role="button" tabindex="0" data-app-fn="openMultiPositionModalFromContext">
                        <span class="context-menu-icon">⚙️</span>
                        <span>Ver Detalles</span>
                    </div>
                    <div class="context-menu-item danger" role="button" tabindex="0" data-app-fn="removeAttendance" data-arg="${employeeId}" data-arg2="${date}">
                        <span class="context-menu-icon">🗑️</span>
                        <span>Eliminar Check</span>
                    </div>
                </div>`;
    }

    // Globo contextual para check activo (Vista Día)
    if (type === 'check-options') {
        return `<div class="context-menu" style="left:${x}px;top:${y}px;">
                    <div class="context-menu-item" role="button" tabindex="0" data-app-fn="openMultiPositionModalFromContext">
                        <span class="context-menu-icon">⚙️</span>
                        <span>Ver Detalles</span>
                    </div>
                    <div class="context-menu-item danger" role="button" tabindex="0" data-app-fn="removeAttendance" data-arg="${employeeId}" data-arg2="${date}">
                        <span class="context-menu-icon">🗑️</span>
                        <span>Eliminar</span>
                    </div>
                </div>`;
    }

    if (type === 'check') {
        return `<div class="context-menu" style="left:${x}px;top:${y}px;">
                    <div class="context-menu-item" role="button" tabindex="0" data-app-fn="openQuickEdit" data-arg="${employeeId}" data-arg2="${date}">
                        <span class="context-menu-icon">⏱️</span>
                        <span>Editar Horas</span>
                    </div>
                    <div class="context-menu-item danger" role="button" tabindex="0" data-app-fn="removeAttendance" data-arg="${employeeId}" data-arg2="${date}">
                        <span class="context-menu-icon">🗑️</span>
                        <span>Eliminar Check</span>
                    </div>
                </div>`;
    }

    // Default: menú genérico
    return `<div class="context-menu" style="left:${x}px;top:${y}px;">
                <div class="context-menu-item" role="button" tabindex="0" data-app-fn="openAdvancedModalFromContext">
                    <span class="context-menu-icon">⚙️</span>
                    <span>Ver Detalles</span>
                </div>
                <div class="context-menu-item danger" role="button" tabindex="0" data-app-fn="removeAttendance" data-arg="${employeeId}" data-arg2="${date}">
                    <span class="context-menu-icon">🗑️</span>
                    <span>Eliminar Check</span>
                </div>
            </div>`;
}

// ============================================
// DASHBOARD TAB
// ============================================

// [LEGACY REMOVED] DashboardTab, DashboardContent, Charts -> AnalyticsUI.js

// Funciones de exportación (placeholder)
// ============================================
// FUNCIONES DE EXPORTACIÓN
// ============================================

window.exportExcel = async function () {
    try {
        const startDate = state.dashboardStartDate;
        const endDate = state.dashboardEndDate;
        await ensureAttendanceRange(getDateKey(startDate), getDateKey(endDate));
        const reportData = calculateReportData(startDate, endDate);

        // Crear libro de Excel
        const wb = XLSX.utils.book_new();

        // HOJA 1: Resumen General
        const summaryData = [
            ['REPORTE DE ASISTENCIA Y HORAS'],
            ['Empresa:', state.settings.companyName],
            ['Período:', `${formatDateShort(startDate)} - ${formatDateShort(endDate)}`],
            ['Generado:', new Date().toLocaleString()],
            [],
            ['RESUMEN GENERAL'],
            ['Total Empleados', reportData.totalEmployees],
            ['Días Laborables', reportData.workDays],
            ['% Asistencia Promedio', reportData.avgAttendance + '%'],
            ['Total Horas', reportData.totalHours + 'h'],
            ['Horas Extras', reportData.overtimeHours + 'h'],
            ['Costo Total Aproximado', '$' + reportData.totalCost.toLocaleString()]
        ];

        const ws1 = XLSX.utils.aoa_to_sheet(summaryData);
        ws1['!cols'] = [{ wch: 30 }, { wch: 20 }];
        XLSX.utils.book_append_sheet(wb, ws1, 'Resumen');

        // HOJA 2: Por Posición
        const positionData = [
            ['RESUMEN POR POSICIÓN'],
            [],
            ['Posición', 'Empleados', '% Asistencia', 'Total Horas', 'Monto Aproximado']
        ];

        reportData.byPosition.forEach(pos => {
            positionData.push([
                pos.name,
                pos.count,
                pos.attendance + '%',
                pos.totalHours + 'h',
                '$' + pos.approxCost.toLocaleString()
            ]);
        });

        positionData.push([]);
        positionData.push([
            'TOTAL',
            reportData.totalEmployees,
            reportData.avgAttendance + '%',
            reportData.totalHours + 'h',
            '$' + reportData.totalCost.toLocaleString()
        ]);

        const ws2 = XLSX.utils.aoa_to_sheet(positionData);
        ws2['!cols'] = [{ wch: 20 }, { wch: 12 }, { wch: 15 }, { wch: 15 }, { wch: 20 }];
        XLSX.utils.book_append_sheet(wb, ws2, 'Por Posición');

        // HOJA 3: Detalle Diario
        const dailyData = [
            ['DETALLE DIARIO DE ASISTENCIA'],
            [],
            ['Fecha', 'Empleados Presentes', 'Empleados Ausentes', 'Total Horas', 'Horas Extras']
        ];

        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            const dateKey = getDateKey(new Date(d));
            const activeEmployees = state.employees.filter(e => e.active);

            let presentCount = 0;
            let totalHours = 0;
            let totalOvertime = 0;

            activeEmployees.forEach(emp => {
                const key = `${emp.id}-${dateKey}`;
                const att = state.attendance[key];
                if (att && att.present) {
                    presentCount++;
                    totalHours += att.hoursWorked || 0;
                    totalOvertime += att.overtimeHours || 0;
                }
            });

            dailyData.push([
                formatDateShort(new Date(d)),
                presentCount,
                activeEmployees.length - presentCount,
                totalHours + 'h',
                totalOvertime + 'h'
            ]);
        }

        const ws3 = XLSX.utils.aoa_to_sheet(dailyData);
        ws3['!cols'] = [{ wch: 15 }, { wch: 20 }, { wch: 20 }, { wch: 15 }, { wch: 15 }];
        XLSX.utils.book_append_sheet(wb, ws3, 'Detalle Diario');

        // Generar archivo
        const fileName = `Reporte_Asistencia_${getDateKey(startDate)}_${getDateKey(endDate)}.xlsx`;

        // Generar blob
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

        // Mostrar menú de exportar
        showExportMenu({
            filename: fileName,
            blob: blob,
            title: `Reporte de Asistencia - ${state.settings.companyName}`,
            text: `Reporte del ${formatDateShort(startDate)} al ${formatDateShort(endDate)}`
        });

    } catch (error) {
        console.error('Error exportando Excel:', error);
        showNotification('❌ Error al exportar Excel', 'error');
    }
};

window.exportPDF = async function () {
    try {
        // ⚡ Lazy-load jsPDF + auto-table plugin on first PDF export (Sprint 5).
        await ensureJsPDFLoaded();
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();

        const startDate = state.dashboardStartDate;
        const endDate = state.dashboardEndDate;
        await ensureAttendanceRange(getDateKey(startDate), getDateKey(endDate));
        const reportData = calculateReportData(startDate, endDate);

        // Configuración
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        let yPosition = 20;

        // Título principal
        doc.setFontSize(20);
        doc.setTextColor(6, 182, 212); // Cyan
        doc.text('REPORTE DE ASISTENCIA', pageWidth / 2, yPosition, { align: 'center' });

        yPosition += 10;
        doc.setFontSize(12);
        doc.setTextColor(100, 100, 100);
        doc.text(state.settings.companyName, pageWidth / 2, yPosition, { align: 'center' });

        yPosition += 7;
        doc.setFontSize(10);
        doc.text(`${formatDateShort(startDate)} - ${formatDateShort(endDate)}`, pageWidth / 2, yPosition, { align: 'center' });

        yPosition += 15;

        // Resumen General
        doc.setFontSize(14);
        doc.setTextColor(0, 0, 0);
        doc.text('📊 RESUMEN GENERAL', 14, yPosition);

        yPosition += 10;

        doc.autoTable({
            startY: yPosition,
            head: [['Métrica', 'Valor']],
            body: [
                ['Total Empleados', reportData.totalEmployees],
                ['Días Laborables', reportData.workDays],
                ['% Asistencia Promedio', reportData.avgAttendance + '%'],
                ['Total Horas', reportData.totalHours + 'h'],
                ['Horas Extras', reportData.overtimeHours + 'h'],
                ['Costo Total Aproximado', '$' + reportData.totalCost.toLocaleString()]
            ],
            theme: 'grid',
            styles: { fontSize: 10, cellPadding: 5 },
            headStyles: { fillColor: [6, 182, 212], textColor: 255, fontStyle: 'bold' },
            alternateRowStyles: { fillColor: [245, 245, 245] },
            margin: { left: 14, right: 14 }
        });

        yPosition = doc.lastAutoTable.finalY + 15;

        // Verificar si necesitamos nueva página
        if (yPosition > pageHeight - 80) {
            doc.addPage();
            yPosition = 20;
        }

        // Resumen por Posición
        doc.setFontSize(14);
        doc.setTextColor(0, 0, 0);
        doc.text('🎯 RESUMEN POR POSICIÓN', 14, yPosition);

        yPosition += 10;

        const positionTableData = reportData.byPosition.map(pos => [
            pos.name,
            pos.count,
            pos.attendance + '%',
            pos.totalHours + 'h',
            '$' + pos.approxCost.toLocaleString()
        ]);

        // Agregar fila de totales
        positionTableData.push([
            'TOTAL',
            reportData.totalEmployees,
            reportData.avgAttendance + '%',
            reportData.totalHours + 'h',
            '$' + reportData.totalCost.toLocaleString()
        ]);

        doc.autoTable({
            startY: yPosition,
            head: [['Posición', 'Empleados', '% Asist.', 'Horas', 'Monto Aprox.']],
            body: positionTableData,
            theme: 'grid',
            styles: { fontSize: 9, cellPadding: 4 },
            headStyles: { fillColor: [6, 182, 212], textColor: 255, fontStyle: 'bold' },
            alternateRowStyles: { fillColor: [245, 245, 245] },
            footStyles: { fillColor: [220, 220, 220], fontStyle: 'bold' },
            margin: { left: 14, right: 14 }
        });

        // Pie de página
        const totalPages = doc.internal.getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            doc.setFontSize(8);
            doc.setTextColor(150, 150, 150);
            doc.text(
                `Generado: ${new Date().toLocaleString()} - Página ${i} de ${totalPages}`,
                pageWidth / 2,
                pageHeight - 10,
                { align: 'center' }
            );
        }

        // Guardar PDF
        const fileName = `Reporte_Asistencia_${getDateKey(startDate)}_${getDateKey(endDate)}.pdf`;
        doc.save(fileName);

        showNotification('✅ PDF exportado correctamente', 'success');

    } catch (error) {
        console.error('Error exportando PDF:', error);
        showNotification('❌ Error al exportar PDF', 'error');
    }
};

window.exportCSV = async function () {
    try {
        const startDate = state.dashboardStartDate;
        const endDate = state.dashboardEndDate;
        await ensureAttendanceRange(getDateKey(startDate), getDateKey(endDate));
        const reportData = calculateReportData(startDate, endDate);

        // Crear CSV con múltiples secciones
        let csv = '';

        // Header
        csv += `REPORTE DE ASISTENCIA Y HORAS\n`;
        csv += `Empresa,${state.settings.companyName}\n`;
        csv += `Período,${formatDateShort(startDate)} - ${formatDateShort(endDate)}\n`;
        csv += `Generado,${new Date().toLocaleString()}\n`;
        csv += `\n`;

        // Resumen General
        csv += `RESUMEN GENERAL\n`;
        csv += `Métrica,Valor\n`;
        csv += `Total Empleados,${reportData.totalEmployees}\n`;
        csv += `Días Laborables,${reportData.workDays}\n`;
        csv += `% Asistencia Promedio,${reportData.avgAttendance}%\n`;
        csv += `Total Horas,${reportData.totalHours}h\n`;
        csv += `Horas Extras,${reportData.overtimeHours}h\n`;
        csv += `Costo Total Aproximado,$${reportData.totalCost.toLocaleString()}\n`;
        csv += `\n`;

        // Por Posición
        csv += `RESUMEN POR POSICIÓN\n`;
        csv += `Posición,Empleados,% Asistencia,Total Horas,Monto Aproximado\n`;

        reportData.byPosition.forEach(pos => {
            csv += `${pos.name},${pos.count},${pos.attendance}%,${pos.totalHours}h,$${pos.approxCost.toLocaleString()}\n`;
        });

        csv += `TOTAL,${reportData.totalEmployees},${reportData.avgAttendance}%,${reportData.totalHours}h,$${reportData.totalCost.toLocaleString()}\n`;
        csv += `\n`;

        // Detalle Diario
        csv += `DETALLE DIARIO\n`;
        csv += `Fecha,Presentes,Ausentes,Total Horas,Horas Extras\n`;

        const activeEmployees = state.employees.filter(e => e.active);

        for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
            const dateKey = getDateKey(new Date(d));

            let presentCount = 0;
            let totalHours = 0;
            let totalOvertime = 0;

            activeEmployees.forEach(emp => {
                const key = `${emp.id}-${dateKey}`;
                const att = state.attendance[key];
                if (att && att.present) {
                    presentCount++;
                    totalHours += att.hoursWorked || 0;
                    totalOvertime += att.overtimeHours || 0;
                }
            });

            csv += `${formatDateShort(new Date(d))},${presentCount},${activeEmployees.length - presentCount},${totalHours}h,${totalOvertime}h\n`;
        }

        // Crear blob y descargar
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);

        link.setAttribute('href', url);
        link.setAttribute('download', `Reporte_Asistencia_${getDateKey(startDate)}_${getDateKey(endDate)}.csv`);
        link.style.visibility = 'hidden';

        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        showNotification('✅ CSV exportado correctamente', 'success');

    } catch (error) {
        console.error('Error exportando CSV:', error);
        showNotification('❌ Error al exportar CSV', 'error');
    }
};

window.exportImage = async function () {
    try {
        // Buscar el contenedor del gráfico actual
        const chartContainer = document.querySelector('.dashboard-container');

        if (!chartContainer) {
            showNotification('❌ No hay contenido para exportar', 'error');
            return;
        }

        showNotification('📸 Generando imagen...', 'info');

        // ⚡ Lazy-load html2canvas on first image export (Sprint 5).
        await ensureHtml2CanvasLoaded();
        window.html2canvas(chartContainer, {
            backgroundColor: '#0f172a',
            scale: 2, // Mayor calidad
            logging: false,
            useCORS: true
        }).then(canvas => {
            // Convertir canvas a blob
            canvas.toBlob(function (blob) {
                // Crear link de descarga
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                const startDate = state.dashboardStartDate;
                const endDate = state.dashboardEndDate;

                link.download = `Grafico_${state.dashboardChart}_${getDateKey(startDate)}_${getDateKey(endDate)}.png`;
                link.href = url;
                link.click();

                URL.revokeObjectURL(url);

                showNotification('✅ Imagen exportada correctamente', 'success');
            });
        }).catch(error => {
            console.error('Error exportando imagen:', error);
            showNotification('❌ Error al exportar imagen', 'error');
        });

    } catch (error) {
        console.error('Error exportando imagen:', error);
        showNotification('❌ Error al exportar imagen', 'error');
    }
};

// Función auxiliar para mostrar notificaciones (ya definida arriba - línea 1073)



// ConfirmDialog eliminado - ahora usamos Modal.confirm()

/**
 * 🦴 Renderiza esqueletos de carga para una mejor percepción de velocidad.
 * @param {number} count - Número de elementos a mostrar.
 */
// ⚡ renderSkeleton movido a AttendanceUI.js

// ─── F1 R02: compact persistent active-project indicator (Header) ───
// Sync cache for the Header obra pill. Reuses ProjectContext APIs.
// Flag OFF ⇒ empty (legacy header identical). Updates after project switch
// via projectContext.subscribe + projects:setup-changed (rename/activate).
let _headerActiveProjectName = '';
let _headerActiveProjectId = null;

function getHeaderActiveProjectName() {
    try {
        if (!isProjectsEnabled()) return '';
    } catch (_) { return ''; }
    return _headerActiveProjectName || '';
}

// F1 R02: el cache del Header JAMÁS muestra el nombre de la obra PREVIA.
// Reglas:
// 1. Cambio de obra ⇒ el nombre se vacía SINCRÓNICAMENTE (id distinto), y
//    sólo se rellena cuando el read del store confirma que sigue vigente.
// 2. Un fetch obsoleto (obra ya no activa al resolverse) se descarta: la
//    escritura verifica que el id activo no haya cambiado durante el await.
// 3. projects:setup-changed fuerza re-lectura aunque el id sea el mismo
//    (rename de la misma obra) y dispara re-render si el nombre cambió.
function applyHeaderProjectIdentity(activeId, name) {
    const changed = (activeId || null) !== _headerActiveProjectId || (name || '') !== _headerActiveProjectName;
    _headerActiveProjectId = activeId || null;
    _headerActiveProjectName = name || '';
    if (changed) { try { window.render?.(); } catch (_) {} }
}

async function refreshHeaderActiveProjectName({ force = false } = {}) {
    try {
        if (!isProjectsEnabled()) {
            applyHeaderProjectIdentity(null, '');
            return '';
        }
        const activeId = peekEntityScope()?.projectId || null;
        if (!activeId) {
            applyHeaderProjectIdentity(null, '');
            return '';
        }
        // Switch de obra: vaciar de inmediato (sincrónico, antes de cualquier await)
        // para que ningún render muestre el nombre de la obra previa.
        if (activeId !== _headerActiveProjectId) {
            applyHeaderProjectIdentity(activeId, '');
        }
        if (force || !_headerActiveProjectName) {
            const snapshotId = activeId;
            (async () => {
                try {
                    const proj = await projectStore.get(snapshotId);
                    // Fetch obsoleto: la obra activa cambió durante el read ⇒ ignorar.
                    if (_headerActiveProjectId !== snapshotId) return;
                    const name = proj?.name ? String(proj.name).trim() : '';
                    if (name !== _headerActiveProjectName) {
                        _headerActiveProjectName = name;
                        try { window.render?.(); } catch (_) {}
                    }
                } catch (_) { /* conservar lo visible; el próximo evento reintenta */ }
            })();
        }
        return _headerActiveProjectName;
    } catch (_) { return _headerActiveProjectName || ''; }
}

try {
    projectContext.subscribe((payload) => {
        const nextId = payload?.projectId ?? peekEntityScope()?.projectId ?? null;
        if (nextId && nextId !== _headerActiveProjectId) {
            applyHeaderProjectIdentity(nextId, '');
        }
        refreshHeaderActiveProjectName();
        try { render(); } catch (_) { window.render?.(); }
    });
} catch (_) {}
try {
    window.addEventListener('projects:setup-changed', () => {
        // force: re-lee el store aunque el id no cambie (rename de la misma obra).
        refreshHeaderActiveProjectName({ force: true });
    });
} catch (_) {}

function App() {
    // Banner de modo demo si está activo
    const demoBanner = state.usingDemoData ? `
                <div style="background: linear-gradient(90deg, #f59e0b, #fbbf24); color: #000; padding: 12px 20px; text-align: center; font-weight: 700; font-size: 0.875rem; position: sticky; top: 0; z-index: 999; display: flex; align-items: center; justify-content: center; gap: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                    <span>⚠️ MODO DEMO ACTIVO</span>
                    <span style="opacity: 0.8;">Los cambios NO se guardarán</span>
                    <button type="button" data-app-fn="demo-reset" style="background: rgba(0,0,0,0.2); border: none; padding: 6px 16px; border-radius: 6px; color: white; cursor: pointer; font-weight: 700; transition: all 0.2s;" onmouseover="this.style.background='rgba(0,0,0,0.4)'" onmouseout="this.style.background='rgba(0,0,0,0.2)'">
                        🔄 Reiniciar
                    </button>
                </div>
            ` : '';

    // ⚡ OPTIMIZACIÓN: Lazy loading con mapeo de tabs
    // ⚡ OPTIMIZACIÓN: Lazy loading con mapeo de tabs
    const tabMap = {
        'attendance': () => {
            // Split view (day view only — week view already uses full width).
            // CSS in sidebar-shell.css makes this a 6fr/4fr grid at ≥1024px
            // and stacks vertically (with the detail panel hidden) below.
            const pageHeader = AttendancePageTitle();
            if (state.viewMode === 'week') return `${pageHeader}${AttendanceTab()}`;
            return `${pageHeader}<div class="attendance-split"><div class="attendance-main">${AttendanceTab()}</div>${usesAttendanceDetailPanel(window.innerWidth) ? AttendanceDetailPanel() : ''}</div>`;
        },
        'employees': () => EmployeesUI.EmployeesTab(),
        'positions': () => {
            state.employeeViewMode = 'positions';
            return EmployeesUI.EmployeesTab();
        },
        'employee-report': () => AnalyticsUI.ReportsTab(),
        'dashboard': () => {
            state.reportViewMode = 'dashboard';
            return AnalyticsUI.ReportsTab();
        },
        'export': () => PayrollUI.PayrollTab(),  // ⚡ NUEVO
        'pettycash': () => PettyCashTab(),
        'settings': () => SettingsTab()
    };

    // ✅ Solo renderiza el tab activo
    const content = tabMap[state.activeTab]
        ? tabMap[state.activeTab]()
        : '<div style="text-align:center;padding:60px 20px;color:#64748b;"><div style="font-size:4rem;margin-bottom:16px;opacity:0.3;">🚧</div><div style="font-size:1.125rem;">En desarrollo</div></div>';

    // ⚡ OPTIMIZACIÓN: Lazy loading de modales (Vía DOM, no inyectados en HTML)
    const modalMap = {
        'advanced': () => '',
        'employee-form': () => '',
        'leader-form': () => '',
        'position-form': () => '',
        'multi-position': () => '',
        'attendance-layout': () => AttendanceLayoutModal(),
        'sync-center': () => SyncCenterModal(),
        'login': () => buildLoginModalHTML()
    };

    const modal = state.showModal && modalMap[state.modalType]
        ? modalMap[state.modalType]()
        : '';

    return `${demoBanner}${Header({
        companyName: state.settings.companyName,
        activeProjectName: getHeaderActiveProjectName(),
        SyncIndicator: SyncUI.SyncIndicator,
        openNotesCenter: () => window.openNotesCenter(),
        exportData: () => window.exportExcel(),
        activeTab: state.activeTab,
        changeTab: (tab) => window.changeTab(tab),
        legacyNavigation: state.settings.legacyNavigation
    })}${state.settings.legacyNavigation ? '' : SidebarNavigation()}<main class="main-content" ${state.settings.legacyNavigation ? 'style="padding-bottom: 24px;"' : ''}>${renderProjectReconciliationBanner()}<div class="container">${content}</div></main>${state.settings.legacyNavigation ? '' : BottomNavigation()}${!state.settings.legacyNavigation ? '<button type="button" class="landscape-toggle-btn" data-app-fn="toggleBottomNav" aria-label="Mostrar/Ocultar Menú">☰</button>' : ''}${employeeFloatingCard.render()}${EmployeeProfileModal()}${modal}${ContextMenu()}${ExportMenu()}${ImportFullModal()}${NotesCenter()}${NoteEditorModal()}`;
}

// 🎯 Registrar el componente raíz para el motor modular
setRootComponent(App);

// ⚡ Header height tracking: read once + listen to resize (debounced) instead
// of reading offsetHeight on every render. Old approach caused ~1.9s of forced
// reflow during initial load (Sprint 5 profiling).
setupHeaderHeightObserver();

// 🔙 Atrás/Adelante como app nativa (AppHistory). La vista es la pestaña más su
// subvista (Personal, Nómina, Ajustes); los diálogos se detectan en el DOM.
function currentHistoryView() {
    const tab = state.activeTab || null;
    let sub = null;
    if (tab === 'settings') sub = state.settingsActiveTab || 'general';
    else if (tab === 'export') sub = state.payrollViewMode || 'generator';
    else if (tab === 'employees' || tab === 'positions') sub = state.employeeViewMode || 'employees';
    return { tab, sub };
}

function applyHistoryView(view) {
    if (!view?.tab) return true;
    const leavingDirtySettings = state.activeTab === 'settings' && view.tab !== 'settings'
        && isSettingsDraftDirty(document);
    stateManager.batchSetState(() => {
        if (view.tab === 'settings' && view.sub) state.settingsActiveTab = view.sub;
        else if (view.tab === 'export' && view.sub) state.payrollViewMode = view.sub;
        else if ((view.tab === 'employees' || view.tab === 'positions') && view.sub) state.employeeViewMode = view.sub;
    });
    if (leavingDirtySettings) {
        // Mismo diálogo de «Cambios sin guardar»; si acepta, navega como un toque.
        window.changeTab(view.tab);
        return false;
    }
    if (state.activeTab !== view.tab) _doChangeTab(view.tab);
    else if (view.tab === 'settings') window.changeSettingsTab(view.sub || 'general');
    else render();
    return true;
}

function isStandaloneDisplay() {
    try {
        return window.navigator?.standalone === true
            || ['standalone', 'fullscreen'].some(mode => window.matchMedia?.(`(display-mode: ${mode})`)?.matches);
    } catch (_) {
        return false;
    }
}

const appHistory = createAppHistory({
    getView: currentHistoryView,
    applyView: applyHistoryView,
    isStandalone: isStandaloneDisplay,
    onExitHint: () => Notification.info('Pulsa Atrás otra vez para salir', EXIT_HINT_MS)
});
window.appHistory = appHistory;
eventBus.once('render:complete', () => appHistory.start());
eventBus.on('render:complete', () => appHistory.scheduleSync());

// El renderizado ahora se gestiona a través de modules/core/RenderManager.js
// No es necesario definir render(), debouncedRender o throttledRender aquí.

// Event listener global para cerrar menú contextual y calendarios
document.addEventListener('click', function (e) {
    // Cerrar menú contextual
    if (state.contextMenu && !e.target.closest('.context-menu') && !e.target.closest('.check-container') && !e.target.closest('.week-check-wrapper')) {
        state.contextMenu = null;
        render();
    }

    // Cerrar calendarios del dashboard
    if ((state.showStartDatePicker || state.showEndDatePicker) &&
        !e.target.closest('.date-picker') &&
        !e.target.closest('.date-display')) {
        state.showStartDatePicker = false;
        state.showEndDatePicker = false;
        render();
    }

    // Cerrar calendarios del reporte de empleados
    if ((state.showEmployeeReportStartPicker || state.showEmployeeReportEndPicker) &&
        !e.target.closest('.date-picker') &&
        !e.target.closest('.date-display')) {
        state.showEmployeeReportStartPicker = false;
        state.showEmployeeReportEndPicker = false;
        render();
    }
});

// ⚡ The window.resize listener for header offset is now installed by
// setupHeaderHeightObserver() above (debounced, observes the header element
// directly via ResizeObserver). Removed the unthrottled duplicate that used
// to live here.

// ⚡ NUEVO: Listener de scroll para controles flotantes
let lastScrollTime = 0;
window.addEventListener('scroll', () => {
    const scrollY = window.scrollY;
    const passedScrollThreshold = scrollY > 200;
    const onAttendance = state.activeTab === 'attendance';
    let shouldShowCompactControls = passedScrollThreshold;

    if (onAttendance && state.viewMode === 'day') {
        const compactControls = document.querySelector('.date-controls-compact');
        const protectedElements = [
            document.querySelector('.attendance-bulk-bar'),
            document.querySelector('#day-view-list .employee-row')
        ].filter(Boolean);
        const protectedBottom = protectedElements.length
            ? Math.max(...protectedElements.map(element => element.getBoundingClientRect().bottom))
            : Number.NEGATIVE_INFINITY;
        const safeTop = compactControls
            ? parseFloat(getComputedStyle(compactControls).top) || 0
            : 0;

        shouldShowCompactControls = shouldShowCompactDayControls({
            scrollY,
            activationScrollY: 200,
            safeTop,
            protectedBottom
        });
    }

    // 🚀 Control del botón "Ir Arriba"
    syncBackToTop(document, { enabled: state.settings?.scrollTopButton === true, scrollY });

    if (shouldShowCompactControls !== state.isScrolled) {
        const now = Date.now();
        if (now - lastScrollTime > 50) { // Throttle de 50ms
            // state.isScrolled solo lo consume la vista de Asistencia (sus
            // controles compactos). Escribirlo vía el proxy dispara un render,
            // y ese render restaura el scroll (window.scrollTo) peleando con el
            // dedo del usuario en pantallas táctiles → la pantalla "rebota"
            // hacia arriba (bug visible en Préstamos al hacer scroll). Por eso:
            //   - en Asistencia: escritura por proxy (necesita re-render);
            //   - en el resto: escritura en crudo (valor correcto, sin render).
            if (onAttendance) {
                state.isScrolled = shouldShowCompactControls;
            } else {
                stateManager.getState().isScrolled = shouldShowCompactControls;
            }
            const compactControls = document.querySelector('.date-controls-compact');
            if (compactControls) {
                if (shouldShowCompactControls && onAttendance) {
                    compactControls.classList.add('visible');
                } else {
                    compactControls.classList.remove('visible');
                }
            }
            lastScrollTime = now;
        }
    }
});

// [LEGACY ONBOARDING REMOVED — v2 live: ver modules/ui/onboarding/OnboardingPreview.js]

// ============================================
// 🛡️ PROMPT POST-SANEAMIENTO
// ============================================

/**
 * Muestra un Modal.confirm si loadApplicationData encontró y corrigió
 * referencias huérfanas o IDs faltantes en los datos locales.
 *
 * Debe llamarse DESPUÉS de que el primer sync de Firebase se complete
 * (isInitialLoad = false) para que el usuario tome la decisión con los
 * datos ya mergeados y la UI lista.
 *
 * Si no hay usuario autenticado, limpia el flag silenciosamente.
 */
async function _checkSanitizationCloudSyncPrompt() {
    if (!state._pendingSanitizationCloudSync) return;

    const count = state._pendingSanitizationCloudSync;
    delete state._pendingSanitizationCloudSync;

    if (!globalThis.currentUser) {
        // No hay sesión → no se puede subir a la nube. Flag ya limpiado.
        return;
    }

    const confirmed = await Modal.confirm({
        title: '🛡️ Saneamiento de datos completado',
        message:
            `Al cargar, se encontraron y corrigieron <strong>${count}</strong> elemento(s) en ` +
            `tus datos locales (IDs faltantes, referencias huérfanas).<br><br>` +
            `¿Deseas subir estas correcciones a la nube ahora?`,
        confirmText: '☁️ Subir a la nube',
        cancelText: 'Solo mantener local'
    });

    if (confirmed) {
        saveApplicationData({ force: true });
        showNotification('☁️ Correcciones de integridad subidas a la nube', 'success');
    }
}

// ============================================
// ⚠️ OUTGOING CONFLICT GUARD
// ============================================

/**
 * Registra el listener de conflictos salientes (cloud más reciente que local).
 *
 * PersistenceService emite 'sync:outgoing-conflict' cuando detecta que la
 * nube tiene un timestamp más reciente que el estado local y se está
 * intentando subir datos.  Este listener pregunta al usuario qué hacer.
 *
 * Llamado UNA sola vez desde initializeApp, después de que loadApplicationData
 * termina (para que showNotification / Modal estén disponibles).
 */
function _initOutgoingConflictGuard() {
    eventBus.on('sync:outgoing-conflict', ({ localTime, cloudTime }) => {
        const cloudDate = cloudTime
            ? new Date(cloudTime).toLocaleString()
            : 'desconocida';

        const finishReview = () => { state._outgoingConflictReviewPending = false; };
        const confirmedContext = captureCloudOperationContext();
        const conflictDialog = OutgoingConflictModal.show({
            detail: `La nube tiene datos más nuevos que este dispositivo (última actualización: ${cloudDate}).`,
            syncControls: { isSyncPaused, isDownloadPaused, pauseCloudUpload, pauseCloudDownload, resumeCloudUpload, resumeCloudDownload },
            onCancel: finishReview,
            onUseCloud: async () => {
                try {
                    const result = await replaceLocalWithCloud({ confirmedContext });
                    if (!result.ok) {
                        showNotification('❌ No se pudieron usar los datos de la nube. La sincronización sigue pausada. Pulsa el botón de tu cuenta, arriba a la derecha, para reanudarla.', 'error');
                        return false;
                    }
                    return true;
                } catch (error) {
                    showNotification('❌ No se pudieron usar los datos de la nube. La sincronización sigue pausada. Pulsa el botón de tu cuenta, arriba a la derecha, para reanudarla.', 'error');
                    return false;
                } finally { finishReview(); }
            },
            onCombine: async () => {
                try {
                    const coordinated=await runManualCloudSync(async assertCurrent=>{
                    const result = await mergeMainDataFromCloud({
                        state,
                        fetchFullState: () => FirebaseService.getFullState(),
                        loadEmployees: () => EmployeeRepository.loadAll(),
                        loadPositions: () => PositionRepository.loadAll(),
                        loadLeaders: () => LeaderRepository.loadAll(),
                        fetchAllAttendance: () => FirebaseService.getAllAttendance(),
                        mergeEmployees: mergeIncomingEmployees,
                        mergePositions: mergeIncomingPositions,
                        mergeLeaders: mergeIncomingLeaders,
                        mergeAttendance: mergeAttendanceRecords
                    });
                    assertCurrent();
                    if (!result.ok) {
                        showNotification('❌ No se pudieron combinar los datos. La sincronización sigue pausada. Pulsa el botón de tu cuenta, arriba a la derecha, para reanudarla.', 'error');
                        return false;
                    }
                    stateManager.batchSetState(() => {
                        state.employees = result.merged.employees.map(e => e instanceof Employee ? e : new Employee(e));
                        state.positions = result.merged.positions.map(p => p instanceof Position ? p : new Position(p));
                        state.leaders = result.merged.leaders.map(l => l instanceof Leader ? l : new Leader(l));
                        state.attendance = result.merged.attendance;
                        invalidateAllStats();
                        buildAttendanceIndex();
                    });
                    if(await saveToIndexedDB()===false)throw new Error('No se confirmó el guardado local');
                    assertCurrent();
                    saveApplicationData({ force: true });
                    render();
                    showNotification('✅ Los datos se combinaron. Caja Chica y cierres de nómina no cambiaron.', 'success');
                    return true;
                    },{confirmedContext});
                    if(!coordinated.ok){if(coordinated.error)throw coordinated.error;showNotification('Hay otra operación de datos activa o pendiente de revisión.','warning');return false;}
                    return coordinated.value===true;
                } catch (error) {
                    showNotification('❌ No se pudieron combinar los datos. La sincronización sigue pausada. Pulsa el botón de tu cuenta, arriba a la derecha, para reanudarla.', 'error');
                    return false;
                } finally { finishReview(); }
            },
            onUseDevice: async () => {
                // resetOutgoingWatermark() limpia ambos watermarks antes del
                // reemplazo explícito para que no resurja el conflicto resuelto.
                resetOutgoingWatermark(state, outgoingWatermarkCache, state.settings?.localUpdatedAt || 0);
                try {
                    const result = await replaceCloudWithLocal({confirmedContext});
                    showNotification(
                        result.ok
                            ? '✅ Los datos de este dispositivo ahora reemplazan los de la nube.'
                            : '❌ No se pudieron usar los datos de este dispositivo. La sincronización sigue pausada. Pulsa el botón de tu cuenta, arriba a la derecha, para reanudarla.',
                        result.ok ? 'success' : 'error'
                    );
                    return result.ok;
                } catch (error) {
                    showNotification('❌ No se pudieron usar los datos de este dispositivo. La sincronización sigue pausada. Pulsa el botón de tu cuenta, arriba a la derecha, para reanudarla.', 'error');
                    return false;
                } finally { finishReview(); }
            }
        });
        // Another real conflict modal owns the pending flag. Any other busy
        // result must release this event so the next save can surface it again.
        if (!conflictDialog && !document.querySelector('.outgoing-conflict-modal')) finishReview();
    });
}

// ============================================
// 🚀 INICIALIZACIÓN DE LA APLICACIÓN
// ============================================

(async function initializeApp() {
    // Banner de versión solo en debug mode (window.debug.enable() para activar)
    debug.log('🚀 ========================================');
    debug.log('🚀 SISTEMA DE CONTROL DE ASISTENCIA');
    debug.log('🚀 Versión: 6.6 (Sync Optimized)');
    debug.log('🚀 ========================================');

    // 🩹 Si una restauración anterior murió a mitad (pestaña cerrada/crash),
    // la descarga de la nube quedó pausada en silencio — curar al arrancar.
    // Una pausa MANUAL del usuario (sin marcador de restauración) no se toca.
    healOrphanedRestorePause();

    // A0.5 G2–G5: trackers for uid isolation and listener cleanup (SA-only)
    let _lastAuthUid = null;
    let _mirrorUnsub = null;
    let _settingsUnsub = null;
    const _authStartupGuard = createAuthStartupGuard({
        getCurrentUid: () => auth.currentUser?.uid ?? null
    });

    // This flag coordinates the first cloud snapshot only. The boot loader has
    // its own lifecycle in boot-loader.js and is controlled through app events.
    let isInitialLoad = true;

    function _canStartPayrollLiveSync() {
        if (!auth?.currentUser) return false;
        if (!isProjectsEnabled()) return false;
        try { _payrollClosureRepositoryInternals.captureScopedScope(); return true; } catch (_) { return false; }
    }
    function _attemptPayrollLiveSync() {
        if (_canStartPayrollLiveSync()) {
            try { PayrollClosureLiveSync.start({ onApply: () => window.render?.(), onError: e => console.error('Payroll closure live sync failed:', e) }); } catch (e) { console.warn('Payroll LiveSync start failed:', e); }
        } else { PayrollClosureLiveSync.stop(); }
    }
    try {
        projectContext.subscribe(({ previousProjectId, projectId }) => {
            const changed = String(previousProjectId || '') !== String(projectId || '');
            if (!changed && PayrollClosureLiveSync.isActive()) return;
            PayrollClosureLiveSync.stop();
            if (_canStartPayrollLiveSync()) {
                try { PayrollClosureLiveSync.start({ onApply: () => window.render?.(), onError: e => console.error('Payroll closure live sync failed:', e) }); } catch (_) {}
            }
        });
    } catch (_) {}

    // 💾 Diálogo de recuperación cuando el almacenamiento local (IndexedDB) no
    // pudo abrirse en el arranque. Recibe el nombre del error tipado que produjo
    // IndexedDBService.init() y elige el copy correspondiente: bloqueado por otra
    // ventana vs timeout del almacenamiento. Sin este diálogo el caso moría en
    // silencio (ahora el controlador de arranque conserva una salida recuperable).
    async function showStorageFailureRecoveryDialog(errorName) {
        const isBlocked = errorName === 'IndexedDBOpenBlockedError';
        const shouldReload = await Modal.confirm({
            title: '💾 No se pudo abrir el almacenamiento local',
            message: isBlocked
                ? 'Hay otra ventana o pestaña de la aplicación abierta que está bloqueando la actualización del almacenamiento local. Cerrá todas las ventanas de la app y volvé a abrir.'
                : 'El almacenamiento local tardó demasiado en responder. Recargá la página; si el problema continúa, cerrá otras ventanas de la app.',
            confirmText: 'Recargar ahora',
            cancelText: 'Continuar sin datos locales',
            type: 'danger'
        });
        if (shouldReload) {
            window.location.reload();
        }
    }

    try {
        // 1. Cargar datos de forma asíncrona (AWAIT CRÍTICO) y, solo después,
        // iniciar el clima sin bloquear el resto de la secuencia de arranque.
        debug.log('📂 Cargando datos...');
        if(isLocalWipeGenerationStale())beginLocalDataWipe();
        await hydrateApplicationAndInitializeWeather({
            loadApplicationData,
            initializeWeatherAfterHydration,
            onWeatherStartupError: err => {
                if (window.debug) window.debug.log(`Weather startup: ${err.message}`);
            }
        });

        // A protective hold is not a successful read. Make it visible even
        // when there is no authenticated user to trigger the sync guard yet.
        if(getPrimaryCommitStartupHold()){
            stateManager.silentSetState({syncStatus:'error'});
            showNotification('No se pudo verificar la información local. La sincronización está pausada. No borres los datos; recarga SA para volver a comprobarlos.','warning',0);
        }

        // F1.4 (E): infraestructura de proyectos, flag-guarded. INERTE con flag
        // OFF y NUNCA lanza hacia afuera: ProjectsBoot traga sus propios errores
        // (console.warn + { null, null }), así que este await no puede romper el
        // arranque. Se elige AWAIT (no fire-and-forget) para orden determinista:
        // el default existe antes de que cualquier código post-hydrate pregunte
        // por el proyecto activo.
        if(!isCloudDownloadStale())await initProjectsInfrastructure();
        const voiceRetentionUpgradeContext = captureVoiceRetentionUpgradeContext();
        startAppUpdates();
        voiceRetentionUpgradePrompt = createVoiceRetentionUpgradePrompt({
            getSettings: () => state.settings,
            setAudioRetention: days => voiceMvp.adapter.setAudioRetention(days),
            onApplied: () => voiceMvp.refreshStorageStatus({ force: true }),
            canShow: () => defaultCanShowVoiceRetentionPrompt(document) && !isSettingsDraftDirty(document),
            subscribeSettings: callback => eventBus.on('render:complete', callback),
            upgradedFromVersion: voiceRetentionUpgradeContext.upgradedFromVersion,
            notify: (message, type) => window.showNotification?.(message, type)
        });
        voiceRetentionUpgradePrompt.start();
        // La cuenta existente ya tiene roster local: mostrar su asignación
        // pendiente antes del primer render, aunque M2 tenga un marker viejo.
        await refreshProjectReconciliationSnapshot();
        // F1 R02: prime Header obra pill (never-throw, async refresh re-renders).
        try { refreshHeaderActiveProjectName(); } catch (_) {}

        // 1.0 Activar el guard de conflictos salientes (cloud más reciente que local).
        // Se registra AQUÍ (post-load) para que Modal y showNotification ya estén listos.
        _initOutgoingConflictGuard();

        // 1.0.b Si la app arranca con la pausa activa (flag por-dispositivo en
        // localStorage), avisar al usuario de forma visible — el badge naranja
        // puede pasar desapercibido y la pausa puede venir de una sesión anterior
        // en ESTE mismo dispositivo (nunca de la nube ni de otro equipo).
        if (SYNC_PAUSE_ENABLED && isSyncPaused()) {
            // Pequeño delay para que la notificación no se pierda en el barullo de carga.
            setTimeout(() => {
                showNotification(
                    '⏸️ La subida a la nube está pausada. Haz clic en el badge naranja del header para reanudar.',
                    'warning',
                    10000
                );
            }, 1500);
        }

        // 1.1 Unificar puestos y limpiar IDs (Migración Opción A)
        if (sanitizePositions(state)) {
            // Remapeo de positionId in-place afecta positionSalaries (claves de pago por
            // puesto) → invalidar stats. Sin buildAttendanceIndex (no cambian claves/fechas).
            invalidateAllStats();
            debug.log('💾 Guardando cambios de sanitización inicial...');
            await saveApplicationData({ force: true });
            await purgeMergedPositionsFromLocalStore().catch(() => 0);
            render();
        }

        // 1.2 Migrar emp.advances[] (legacy) → emp.loans[] (Sprint loans, 2026-05-20).
        // Idempotent. Only writes back to DB if at least one record was migrated.
        // Projects ON keeps legacy Tanda B advances immutable; the controller
        // also guards direct callers, while boot skips this legacy migration.
        if (!isProjectsEnabled()) migrateAllAdvances();
        // Los pagos de nómina antiguos (sin cierre) se convierten en cierres.
        // Con obras activas, un cierre necesita su obra y el almacén rechaza
        // uno sin ella (ProjectScopedGateError en cada arranque): esos lotes
        // los recupera «Datos pendientes de asignación» → «Recuperar préstamos,
        // abonos, planes y cierres sin obra válida», eligiendo la obra.
        if (!isProjectsEnabled()) {
            try {
                await migrateLegacyPayrollClosures(state.employees, {
                    schemaVersion: state.settings?.schemaVersion
                });
            } catch (error) {
                console.warn('No se pudo completar la migración local del historial de nómina:', error?.name || 'Error');
            }
        }

        // 2. Aplicar configuraciones de interfaz
        state.settings.iconSet = applyIconSet(state.settings.iconSet);

        // 3. Intentar restaurar auto-backup (solo si la carga falló completamente)
        if (state.employees.length === 0) {
            debug.log('🔄 Intentando restaurar auto-backup...');
            restoreAutoBackup();
        }

        // 🔐 C2: Resolución de conflicto de dueño de datos locales.
        // Se invoca cuando inicia sesión una cuenta distinta a la que generó
        // los datos locales de este dispositivo. Dos salidas seguras:
        //   - Borrar lo local y recargar (la nube de ESTA cuenta será la verdad).
        //   - Cerrar sesión y dejar lo local intacto.
        async function handleLocalOwnerMismatch(user, isCurrent = () => true) {
            console.warn('🔐 Datos locales pertenecen a otra cuenta. Sincronización bloqueada hasta resolver.');
            const wipeContext=captureExplicitLocalWipeContext();
            const wipeAndContinue = await Modal.confirm({
                title: '🔐 Este dispositivo tiene datos de otra cuenta',
                message:
                    `Iniciaste sesión como <b>${escapeHTML(user.email || user.uid)}</b>, pero los datos guardados ` +
                    `en este dispositivo pertenecen a otra cuenta.<br><br>` +
                    `Para proteger ambos lados, la sincronización está pausada.<br><br>` +
                    `<b>Borrar datos locales:</b> se eliminan los datos del dispositivo y se cargan ` +
                    `los de tu cuenta desde la nube (los datos de la otra cuenta NO se tocan en su nube).<br>` +
                    `<b>Cerrar sesión:</b> todo queda como estaba.`,
                confirmText: 'Borrar datos locales y continuar',
                cancelText: 'Cerrar sesión',
                type: 'danger'
            });

            if (!isCurrent()) return false;

            if (wipeAndContinue) {
                // JD-F6 (ALTO, hallazgo mutuo de ambos jueces): la limpieza
                // manual vieja (3 claves sueltas + clearAll) no purgaba el
                // outbox durable — un mirror pendiente de la cuenta VIEJA
                // podía drenarse después y subirse al data/current de la
                // cuenta NUEVA. Tampoco levantaba el guard anti-pagehide: el
                // reload podía disparar flushPendingSave y escribir guardados
                // de la cuenta vieja con auth.currentUser ya apuntando a la
                // nueva. wipeAllLocalTraces cubre ambas cosas + el manifiesto
                // completo (la pausa de subida heredada, caché de caja chica…).
                const wipeResult = await wipeLocalDataset({context:wipeContext});
                if (!isCurrent()) return false;
                if (!wipeResult.ok) {
                    console.warn('⚠️ Wipe de cambio de cuenta incompleto:', wipeResult.errors);
                    showNotification(localWipeFailureMessage(wipeResult), 'error');
                    return false;
                }
                // The new dataset belongs to the next freshly loaded session.
                // This page has the old wipe revision and must not claim it.
                showNotification('🧹 Datos locales borrados. Cargando los datos de tu cuenta...', 'info');
                setTimeout(() => location.reload(), 900);
            } else {
                await FirebaseService.logout();
                if (!isCurrent()) return false;
                window.currentUser = null;
                showNotification('🔒 Sesión cerrada. Los datos locales quedaron intactos.', 'info');
                render();
            }
        }

        // 4. Inicializar Auth y Sincronización (Tiempo Real)
        FirebaseService.onAuthStateChanged(async (user) => {
            MainSyncStore.pauseForAuthChange();
            const _authCallback = _authStartupGuard.begin(user);
            const _isCurrentAuthCallback = _authCallback.isCurrent;

            // Estandarización de Scope Global
            window.currentUser = user;
            if (window.App) window.App.currentUser = user;

            // Al loguearse con el modal de login abierto: cerralo y volvé a la
            // app (el login con Google es un popup async, así que el cierre se
            // hace acá cuando el estado de auth confirma la sesión).
            if (user && state.modalType === 'login') {
                stateManager.batchSetState(() => {
                    state.showModal = false;
                    state.modalType = null;
                });
            }
            // A0.5 G2–G5: aislamiento por uid — detener envíos y limpiar scope/listeners al cambiar de cuenta o cerrar sesión
            { const _prevUid=_lastAuthUid; const _nextUid=user?String(user.uid):null; const _isSwitch=!!(_prevUid&&_nextUid&&_prevUid!==_nextUid); const _isLogout=!!(_prevUid&&!_nextUid); if(_isSwitch||_isLogout){ clearSaAuditCandidates(); try{PayrollClosureLiveSync.stop()}catch(_){} try{resetEntityScope()}catch(_){}  if(!_isCurrentAuthCallback())return; try{if(typeof _mirrorUnsub==='function')_mirrorUnsub()}catch(_){} try{if(typeof _settingsUnsub==='function')_settingsUnsub()}catch(_){} try{if(typeof window._attendanceUnsubscribe==='function')window._attendanceUnsubscribe()}catch(_){} try{if(typeof EmployeesLiveSync.stop==='function')EmployeesLiveSync.stop()}catch(_){} try{if(typeof PositionsLiveSync.stop==='function')PositionsLiveSync.stop()}catch(_){} try{if(typeof LeadersLiveSync.stop==='function')LeadersLiveSync.stop()}catch(_){} try{stopProjectCatalogLiveSync()}catch(_){} try{await window.stopPettyCashSync?.()}catch(_){} if(!_isCurrentAuthCallback())return; _mirrorUnsub=null;_settingsUnsub=null; if(typeof window._attendanceUnsubscribe!=='undefined')window._attendanceUnsubscribe=null; if(typeof window._currentSubRange!=='undefined')window._currentSubRange=null; if(_isSwitch){ try{localStorage.removeItem('asistencia_default_project_id')}catch(_){} try{localStorage.removeItem('asistencia_active_project_id')}catch(_){} try{localStorage.removeItem('migration.projectAdoption.v1')}catch(_){} } } _lastAuthUid=_nextUid; if(!user) try{PayrollClosureLiveSync.stop()}catch(_){} }
            state.syncStatus = 'idle';
            render(); // Actualización inmediata de UI (Perfil/SyncStatus)

            if (user) {
                // 🛡️ Judgment Day Fase 2B JD Ronda 2 (fix F2), endurecido en
                // Ronda 3: resetear en CADA transición de auth (login,
                // re-login, cambio de cuenta en la misma pestaña), antes de
                // recablear los listeners del espejo/settings más abajo, TANTO
                // el cache compartido de watermarks como
                // state._lastKnownCloudUpdatedAt (vía resetOutgoingWatermark).
                // ANTES de la promoción a singleton (fix A1) estos dos valores
                // eran `let` de closure DENTRO de este mismo callback, así que
                // se reseteaban implícitamente en cada transición; al promoverlos
                // a outgoingWatermarkCache (módulo compartido) ese reset implícito
                // se perdió — el cache sobrevivía a un logout sin reload (p.ej.
                // window.syncCenterLogout) y arrastraba los timestamps de la
                // cuenta anterior a la sesión de la cuenta nueva, generando
                // prompts de conflicto saliente espurios con timestamps ajenos.
                // Ronda 3: el fix F2 original solo reseteaba el cache y se
                // olvidaba de state._lastKnownCloudUpdatedAt — que es lo que
                // PersistenceService realmente lee como piso del gate — así que
                // el bug cross-cuenta seguía reproducible. Resetear a 0 acá es
                // seguro: el primer snapshot legítimo de la sesión nueva vuelve
                // a poblar el cache vía setMirrorTs/setSettingsDocTs más abajo
                // (mismo comportamiento que el reset pre-fix).
                resetOutgoingWatermark(state, outgoingWatermarkCache, 0);

                showNotification(`✅ Sesión iniciada como ${user.email}`, 'success');

                // A reset interrupted by a close/reload must not authorize
                // a different account to adopt a partially cleared dataset.
                if(isLocalWipeGenerationStale()){
                    beginLocalDataWipe();
                    stateManager.batchSetState(() => {
                        state.syncStatus = 'error';
                    });
                    const message=isFencedLocalWipe(readDatasetReplacement())
                        ? 'El borrado local quedó incompleto. En Ajustes, vuelve a usar Borrar Información Local. La sincronización está pausada.'
                        : 'Los datos locales se borraron en otra pestaña. Recarga para trabajar con tu cuenta.';
                    showNotification(message, 'error',10000);
                    return;
                }

                if(getPrimaryCommitStartupHold()){
                    stateManager.batchSetState(() => {
                        state.syncStatus = 'error';
                    });
                    showNotification('No se pudo comprobar la última restauración local. Conserva los datos; la sincronización está pausada hasta revisar la recuperación.','warning',12000);
                    return;
                }
                if(isCloudDownloadStale()&&!isCloudDownloadFenced()){
                    showNotification('Los datos se reemplazaron en otra pestaña. Recarga antes de sincronizar.','warning',10000);return;
                }
                if(isCloudDownloadFenced()){
                    stateManager.batchSetState(() => {
                        state.syncStatus = 'error';
                    });
                    const owner=cloudDownloadFenceOwner();
                    if(owner!==user.uid){
                        showNotification('La descarga incompleta pertenece a otra cuenta. Inicia sesión con la cuenta que la comenzó.','warning',12000);
                        await FirebaseService.logout();
                        return;
                    }
                    showNotification('La descarga anterior quedó incompleta. Reintenta Descargar y Reemplazar desde el Centro de sincronización.','warning',12000);
                    render();
                    return;
                }

                // 🔐 C2 (Auditoría 2026-06-09): guard de propiedad de los datos
                // locales. Si este dispositivo tiene datos de OTRA cuenta, NO
                // arrancar ninguna sincronización: la "migración inicial" de
                // abajo subiría la nómina del dueño anterior a esta cuenta.
                const _ownership = checkLocalOwnership(user.uid, {
                    localHasData: !localStateIsEmpty(state)
                });
                if (_ownership === 'mismatch') {
                    await handleLocalOwnerMismatch(user, _isCurrentAuthCallback);
                    if (!_isCurrentAuthCallback()) return;
                    return; // El flujo continúa tras el wipe+reload o el logout.
                }
                if(readCloudOperationRecovery(user.uid)){
                    stateManager.batchSetState(() => {
                        state.syncStatus = 'error';
                    });
                    showNotification('Hay una operación de nube sin confirmar. La sincronización de esta cuenta sigue pausada; abre el Centro de sincronización para revisarla.','warning',12000);
                    render();
                    return;
                }
                // M2: restauración sin sesión pendiente → decidir antes de sincronizar.
                const _restoreGate = await passDetachedRestoreGate(user, _isCurrentAuthCallback);
                if (!_restoreGate.proceed) return;
                if (!_restoreGate.prepared) { claimLocalOwnership(user.uid);try{await initProjectsInfrastructure({uid:user.uid})}catch(_){} }
                if (!_isCurrentAuthCallback()) return;
                // Verificar dueño y drenar antes de iniciar LiveSync.
                if (!await prepareOutboxSession(user.uid, _isCurrentAuthCallback)) return;
                await runAuthStartupAfterDrain({
                    isCurrent: _isCurrentAuthCallback,
                    startAfterDrain: () => startPayrollLiveSyncAfterOutboxDrain({
                        drainOutbox: () => drainMainSyncOutboxUntilEmpty(),
                        attemptLiveSync: _attemptPayrollLiveSync,
                        isCurrent: _isCurrentAuthCallback
                    }),
                    continueStartup: async ({ isCurrent }) => {
                        if (!isCurrent()) return;

                        // 💵 Caja chica: cargar de Firestore + arrancar live sync (idempotente).
                        window.startPettyCashSync?.();
                        if (!isCurrent()) return;

                        // --- LÓGICA DE MIGRACIÓN INICIAL (Fase 2 - no bloqueante) ---
                        if (state.isDataLoaded && isCurrent()) {
                            (async () => {
                                try {
                                    if (!isCurrent()) return;
                                    await runManualCloudSync(async assertCurrent=>{
                                    const cloudData = await FirebaseService.getFullState();
                                    assertCurrent();if (!isCurrent()) return;
                                    // Si no hay datos en la nube pero sí locales, migramos de inmediato
                                    if (!cloudData && (state.employees.length > 0 || state.positions.length > 0)) {
                                        debug.log('🚀 Migrando datos locales a la nube (Primera vez)...');
                                        if(await FirebaseService.saveFullState(state)===false)throw new Error('No se confirmó la migración');
                                        assertCurrent();if (!isCurrent()) return;
                                        if (Object.keys(state.attendance).length > 0) {
                                            if(await FirebaseService.syncHistory(state.attendance)===false)throw new Error('No se confirmó la asistencia');
                                            assertCurrent();if (!isCurrent()) return;
                                        }
                                        showNotification('✅ Datos migrados a la nube', 'success');
                                    }
                                    });
                                } catch (e) {
                                    if (isCurrent()) console.error('Error en migración inicial:', e);
                                }
                            })();
                        }
                        if (!isCurrent()) return;

                        // 📡 Fase 2B U2: watermark combinado — cada feed (espejo y doc
                        // per-registro de settings) recuerda su ÚLTIMO ts conocido;
                // mergeCloudWatermark los combina por MAX cada vez que
                // CUALQUIERA de los dos dispara, para que ninguno "atrase" al
                // otro (la cadencia del espejo se reduce en Change B).
                // 🛡️ Judgment Day Fase 2B (fix A1): estos dos valores viven en
                // outgoingWatermarkCache (SyncWatermark.js), NO como `let` de
                // closure locales — así _initOutgoingConflictGuard (definida
                // en otro scope) puede resetearlos atómicamente junto con
                // state._lastKnownCloudUpdatedAt cuando el usuario elige
                // "local wins" en el conflicto saliente.

                // A0.5 G4: limpiar listener previo antes de re-suscribir (evita fugas cross-cuenta)
                if (typeof _mirrorUnsub === 'function') { try { _mirrorUnsub(); } catch (_) {} }
                // Suscribirse a cambios en el estado (Mirror Sync)
                _mirrorUnsub = FirebaseService.subscribeToChanges(async (remoteData) => {
                    const incomingContext=captureCloudOperationContext();
                    const canApplyIncoming=()=>_isCurrentAuthCallback()&&isIncomingCloudApplyCurrent(incomingContext);
                    if (!canApplyIncoming()) return;
                    debug.log('📡 Cambio detectado en la nube...');

                    // 🛡️ Guardar el timestamp de la nube para que _executeSave pueda
                    // detectar conflictos salientes (local más viejo que la nube).
                    // Se actualiza siempre, incluso si los datos se descartan más abajo.
                    outgoingWatermarkCache.setMirrorTs(
                        remoteData?.settings?.localUpdatedAt || outgoingWatermarkCache.get().mirrorTs || 0
                    );
                    state._lastKnownCloudUpdatedAt = mergeCloudWatermark(
                        state._lastKnownCloudUpdatedAt,
                        outgoingWatermarkCache.get().settingsDocTs,
                        outgoingWatermarkCache.get().mirrorTs
                    );

                    // 🛡️ FIX: Si la nube tiene datos más viejos que nuestro estado local, ignorar (y re-sincronizar).
                    // Esto previene que la caché offline de Firebase (O un guardado fallido) revierta los datos al pulsar F5.
                    const remoteTime = remoteData.settings?.localUpdatedAt || 0;
                    const localTime = state.settings?.localUpdatedAt || 0;
                    // 🛡️ FIX: si el estado local está VACÍO (navegador fresco), no hay
                    // nada que proteger → aceptar la nube aunque un guardado prematuro
                    // haya estampado un localUpdatedAt más reciente. Sin esto, los
                    // empleados/cargos/líderes nunca cargaban de la subcolección.
                    const localEmpty = localStateIsEmpty(state);

                    if (!shouldAcceptRemote({ localTime, remoteTime, localEmpty })) {
                        debug.log(`🛡️ Persistencia: Nube (${remoteTime}) es más antigua que Estado Local (${localTime}). Redirigiendo...`);
                        // 🕒 H4: NO re-subimos con un saveFullState CRUDO. Ese camino
                        // salta el chequeo de conflictos salientes de _executeSave y,
                        // bajo desfase de reloj entre dispositivos, podía pisar en
                        // silencio cambios REALES del otro dispositivo (reloj lento →
                        // timestamp "viejo"). En su lugar encolamos un guardado NORMAL:
                        //   - si lo local es genuinamente más nuevo (p.ej. un save que
                        //     F5 interrumpió) → sube como siempre;
                        //   - si hay conflicto saliente real → _executeSave emite
                        //     sync:outgoing-conflict y el usuario decide (no se
                        //     sobrescribe a ciegas por reloj).
                        if (!window._forceSyncTimer) {
                            window._forceSyncTimer = setTimeout(() => {
                                window._forceSyncTimer = null;
                                if(canApplyIncoming())saveApplicationData();
                            }, 1000);
                        }
                        return; // Ignorar estos datos obsoletos para no destruir el state local
                    }

                    // ⏸️ Pausa de descarga (device-local): ignorar datos entrantes si el usuario la activó.
                    if (isDownloadPaused()) {
                        debug.log('⏸️ Descarga pausada — cambio de la nube ignorado (dispositivo local).');
                        return;
                    }

                    // 🛡️ TRACK 2: Pre-apply hook. Si NO es la carga inicial y los
                    // cambios entrantes son significant (borrados, divergencias
                    // de campos críticos, caída de préstamos, schemaVersion
                    // bajando), pausar y pedir confirmación al usuario en lugar
                    // de aplicar a ciegas. Si los cambios son triviales (nuevos
                    // empleados, email diff, schemaVersion subiendo) → aplica
                    // silencioso como antes.
                    if (!isInitialLoad
                        && !window._isApplyingRemoteData
                        && !window._pendingIncomingReview
                    ) {
                        try {
                            const changes = detectIncomingChanges(state, remoteData);
                            const hasSignificant = changes.some(c => c.severity === 'significant');
                            if (hasSignificant) {
                                window._pendingIncomingReview = true;
                                IncomingChangeModal.show(changes, {
                                    onApply: async () => {
                                        window._pendingIncomingReview = false;
                                        try { await applyRemoteData(); }
                                        catch (e) { console.error('Error aplicando cambios entrantes:', e); }
                                    },
                                    onRejectAndPause: () => {
                                        window._pendingIncomingReview = false;
                                        if(!canApplyIncoming())return;
                                        debug.log('⏸️ Cambios remotos rechazados. Subida a la nube pausada hasta que el usuario reanude.');
                                        pauseCloudUpload('Se rechazaron cambios entrantes significativos de la nube.');
                                    },
                                    onRejectAndReupload: () => {
                                        window._pendingIncomingReview = false;
                                        if(!canApplyIncoming())return;
                                        debug.log('🔄 Cambios remotos rechazados. Re-subiendo estado local a la nube.');
                                        if (typeof saveApplicationData === 'function') {
                                            saveApplicationData({ force: true });
                                        }
                                    },
                                    // Escape / × close: safe dismissal — no action taken.
                                    // Clear the flag so the modal can reappear on the next
                                    // sync cycle if changes are still significant.
                                    onDismiss: () => {
                                        window._pendingIncomingReview = false;
                                        debug.log('🙈 Modal de cambios entrantes dismissed sin acción. Reaparecerá en el próximo sync si los cambios siguen siendo significativos.');
                                    }
                                });
                                return;
                            }
                        } catch (e) {
                            // Si la detección falla por cualquier razón, NO bloquear
                            // la aplicación de cambios — caer al flujo legacy.
                            console.warn('⚠️ Pre-apply hook falló, aplicando sin revisar:', e);
                        }
                    }

                    // Sin cambios significativos (o es initial load) → aplicar
                    // directo como siempre.
                    await applyRemoteData();
                    if (!_isCurrentAuthCallback()) return;

                    // Cuerpo del apply real, extraído como función local para que
                    // tanto el flujo silencioso como el modal puedan invocarlo.
                    async function applyRemoteData() {
                    if(!canApplyIncoming())return;
                    return runIncomingCloudApply(incomingContext,async()=>{
                    if(!canApplyIncoming())return;

                    // H-05 A5: ingress mirror — sanear exportConfig transitorio legacy antes de aplicar
                    if (remoteData && typeof remoteData === 'object') sanitizeExportConfig(remoteData);

                    // 🛡️ GUARD: Evitar loop infinito de sincronización
                    // Sin este flag: cloud change → state update → render → save → firebase sync → cloud change → ∞
                    window._isApplyingRemoteData = true;
                    // JD#1: NO armar el watchdog acá. Este path (mirror/applyRemoteData)
                    // NO usa el BatchedSaver y hace lecturas async de migración que en
                    // conexión lenta superan los 4s; como saver.isActive sería false,
                    // el watchdog liberaría el flag a mitad de un apply legítimo →
                    // loop/sobrescritura. El mirror se libera solo vía su setTimeout.
                    window._pendingRemoteSave = true; // Marcar que hay datos remotos para persistir
                    const _applyOwner = _authCallback.generation;
                    // JD2#3: envolver el apply en try/catch. Si una lectura de
                    // migración u otra operación async rechaza, el flag debe
                    // liberarse igual; si no, queda trabado toda la sesión (el
                    // watchdog del mirror se quitó en JD#1) y silencia los guardados.
                    // JD3-A: el timer post-apply se declara fuera del try para poder
                    // cancelarlo en el catch (no correr validate+save sobre estado parcial).
                    let _applyMirrorTimer = null;
                    try {
                    // Fusionar datos (con deduplicación por ID)
                    const dedup = (arr) => arr ? [...new Map(arr.map(item => [item.id, item])).values()] : [];

                    // ⚡ FASE 4.1: Migrar al modelo doc-por-empleado si aplica, y
                    // cargar empleados desde la fuente correcta (subcolección si
                    // ya migró, arreglo legacy si todavía no).
                    const loaderResult = await loadAndMigrateEmployees({
                        remoteData,
                        isDemo: !!state.usingDemoData,
                        migrate: (rd, opts) => FirebaseService.migrateIfNeeded(rd, opts),
                        loadEmployees: (rd) => FirebaseService.loadEmployeesIfMigrated(rd),
                        loadPositions: (rd) => FirebaseService.loadPositionsIfMigrated(rd),
                        loadLeaders: (rd) => FirebaseService.loadLeadersIfMigrated(rd)
                    });
                    if (!canApplyIncoming()) {
                        if (_applyOwner === _authStartupGuard.getGeneration()) {
                            window._isApplyingRemoteData = false;
                            window._pendingRemoteSave = false;
                            if (_applyMirrorTimer) clearTimeout(_applyMirrorTimer);
                        }
                        return;
                    }
                    if (loaderResult.migrated) {
                        debug.log(`✅ Migración v2 completada: ${loaderResult.count} empleado(s)`);
                    }
                    if (loaderResult.error) {
                        console.warn('⚠️ Migración/carga con error, usando fallback legacy:', loaderResult.error);
                    }

                    // ⚡ FIX: Asegurar instancias correctas de clase
                    let newEmployees = dedup(loaderResult.employees || state.employees);
                    if (typeof Employee !== 'undefined') {
                        newEmployees = newEmployees.map(e => e instanceof Employee ? e : new Employee(e));
                    }

                    const _prevIconSetMirror = state.settings?.iconSet;
                    state.settings = { ...state.settings, ...remoteData.settings };
                    // Mismo motivo que el listener de settings per-doc: el
                    // registry de iconos vive fuera de state y no se entera
                    // solo del merge (field test 2026-07-19).
                    if (state.settings?.iconSet && state.settings.iconSet !== _prevIconSetMirror) {
                        applyIconSet(state.settings.iconSet);
                    }
                    // Propagar schemaVersion al state local para que las escrituras
                    // (saveFullState) sepan tomar el camino granular.
                    const effectiveSchemaVersion = loaderResult.migrated
                        ? TARGET_SCHEMA_VERSION
                        : (typeof remoteData.schemaVersion === 'number' ? remoteData.schemaVersion : state.settings.schemaVersion);
                    if (typeof effectiveSchemaVersion === 'number') {
                        state.settings.schemaVersion = effectiveSchemaVersion;
                    }
                    state.employees = newEmployees;
                    // ⚡ Schema v3: cargos y líderes vienen de su fuente granular
                    // (subcolección si schemaVersion>=3, arreglo legacy si no),
                    // resuelta por el loader. NO leer de remoteData directamente:
                    // a partir de v3 el parent doc ya no recibe estos arreglos.
                    state.positions = dedup(loaderResult.positions || remoteData.positions || state.positions);
                    state.leaders = dedup(loaderResult.leaders || remoteData.leaders || state.leaders);

                    // ⚡ FASE 2.1: si ya migramos al modelo per-doc, abrir el
                    // listener en tiempo real sobre la subcolección de empleados
                    // para que los cambios remotos lleguen sin recargar. La
                    // suscripción es idempotente — el guard de schemaVersion + el
                    // singleton interno garantizan una sola conexión activa.
                    if (state.settings.schemaVersion >= 2) {
                        EmployeesLiveSync.start({
                            subscribe: (cb) => EmployeeRepository.subscribe(cb),
                            captureContext: captureCloudOperationContext,
                            canApply: context => _isCurrentAuthCallback()&&isIncomingCloudApplyCurrent(context),
                            onConflict: error => showNotification(error.message, 'error', 12000),
                            onApply: (emps,context) => runIncomingCloudApply(context,async()=>{
                                if (!_isCurrentAuthCallback()||!isIncomingCloudApplyCurrent(context))return;
                                // Fase 2 U2: fusión por-registro en vez de reemplazo mayorista —
                                // un cambio remoto a OTRO empleado ya no pisa ediciones locales
                                // (préstamos, adelantos, etc.) todavía no subidas. Ver
                                // EmployeesIncomingMerge.js para las reglas de LWW + detección
                                // de borrado remoto.
                                // Copias ya fusionadas (lápida con mergedIntoId o registro
                                // local): se unen a su empleado en vez de volver como nuevas.
                                const resolution = absorbIncomingMergeMarkers(emps || []);
                                const { incoming, absorbed } = resolution;
                                try {
                                    const merged = mergeIncomingEmployees(state.employees, incoming);
                                    state.employees = (typeof Employee !== 'undefined')
                                        ? merged.map(e => e instanceof Employee ? e : new Employee(e))
                                        : merged;
                                } catch (error) {
                                    resolution.onPersistenceFailure?.();
                                    throw error;
                                }
                                // Apply the final employee list before its
                                // local-only commit; LiveSync serializes this
                                // promise against subsequent snapshots.
                                const durableFusion = absorbed > 0 ? persistIncomingDuplicateResolution(resolution) : null;
                                const finish = () => {
                                    debug.log(`📡 LiveSync: aplicada lista de ${state.employees.length} empleado(s) desde la nube (merge por-registro)`);
                                    if (typeof render === 'function') render();
                                    void employeePhotoService.reconcileEmployeePhotoSignals(state.employees)
                                        .then(results => {
                                            const changed = results.some(result =>
                                                result.status === 'fulfilled'
                                                && ['updated', 'deleted'].includes(result.value?.status)
                                            );
                                            if (changed && typeof render === 'function') render();
                                        });
                                };
                                if (durableFusion) await durableFusion;
                                if(_isCurrentAuthCallback()&&isIncomingCloudApplyCurrent(context))finish();
                            },{propagate:true})
                        });
                    }

                    // ⚡ Schema v3: listeners en tiempo real para cargos y líderes
                    // sobre sus subcolecciones. Idempotentes (singletons internos).
                    if (state.settings.schemaVersion >= 3) {
                        PositionsLiveSync.start({
                            subscribe: (cb) => PositionRepository.subscribe(cb),
                            onApply: (positions) => {
                                if (isDownloadPaused()) { debug.log('⏸️ Descarga pausada — LiveSync cargos ignorado.'); return; }
                                // Incidente 2026-07-11: el reemplazo mayorista
                                // (state.positions = lista de la nube) dejaba que
                                // una nube envenenada/parcial pisara el catálogo
                                // local sano. Fusión por registro con LWW + línea
                                // de base (ver CatalogIncomingMerge.js).
                                const merged = dedup(mergeIncomingPositions(state.positions, positions || []));
                                state.positions = (typeof Position !== 'undefined')
                                    ? merged.map(p => p instanceof Position ? p : new Position(p))
                                    : merged;
                                debug.log(`📡 LiveSync: aplicada lista de ${state.positions.length} cargo(s) desde la nube (merge por-registro)`);
                                if (typeof render === 'function') render();
                            }
                        });
                        LeadersLiveSync.start({
                            subscribe: (cb) => LeaderRepository.subscribe(cb),
                            onApply: (leaders) => {
                                if (isDownloadPaused()) { debug.log('⏸️ Descarga pausada — LiveSync líderes ignorado.'); return; }
                                const merged = dedup(mergeIncomingLeaders(state.leaders, leaders || []));
                                state.leaders = (typeof Leader !== 'undefined')
                                    ? merged.map(l => l instanceof Leader ? l : new Leader(l))
                                    : merged;
                                debug.log(`📡 LiveSync: aplicada lista de ${state.leaders.length} líder(es) desde la nube (merge por-registro)`);
                                if (typeof render === 'function') render();
                            }
                        });
                    }

                    if (remoteData.attendance) {
                        debug.log('⚠️ Ignorando attendance de Mirror Sync (gestionado por Zonal Sync)');
                    }

                    // 🛡️ Sanitización post-sincronización (Evita que la nube traiga basura vieja)
                    if (sanitizePositions(state)) {
                        invalidateAllStats(); // positionId remap → stats stale (sin rebuild de índice)
                        debug.log('🧹 Datos de la nube sanitizados localmente.');
                    }

                    _applyMirrorTimer = setTimeout(async () => {
                        if (_applyOwner !== _authStartupGuard.getGeneration()) return;
                        window._isApplyingRemoteData = false;
                        if(!canApplyIncoming()){
                            window._pendingRemoteSave=false;
                            return;
                        }
                        try{await runIncomingCloudApply(incomingContext,async()=>{
                        if(!canApplyIncoming())return;
                        if (window._pendingRemoteSave) {
                            window._pendingRemoteSave = false;
                            if(await saveToIndexedDB()!==false&&canApplyIncoming())await purgeMergedPositionsFromLocalStore();
                        }
                        if(!canApplyIncoming())return;

                        // 🛡️ POST-SYNC INTEGRITY GUARD (2026-05-20)
                        // The cloud copy may contain orphans (refs to deleted positions/leaders)
                        // from before today's cleanup. Without this, every mirror-sync would
                        // re-introduce the same orphans we just cleaned, causing the same 51
                        // entries to be "corrected" repeatedly. Now we validate AFTER applying
                        // remote data and push the cleaned state back up — within a few sync
                        // cycles, both local and cloud converge to a clean state.
                        // 🔌 Fix del bucle de sanitización (test de campo 2026-07-06):
                        // recordSanitizeRound corta la re-subida si este guard corrige
                        // sin converger demasiadas rondas seguidas (episodio registrado
                        // en el ErrorLog). Una ronda con 0 correcciones lo resetea.
                        const remoteFixes = await validateDataIntegrity('post-mirror');
                        if (canApplyIncoming()&&recordSanitizeRound(remoteFixes)) {
                            debug.log(`🛡️ Mirror sync: ${remoteFixes} orphan(s) sanitized after remote apply`);
                            saveApplicationData({ force: true, diagnosticReason: 'post-integrity' });
                        }
                        });}catch(e){console.warn('⚠️ Error persistiendo datos remotos localmente:',e);}
                    }, 500);

                    // El roster cloud puede llegar después del boot local.
                    // Recalcular sin persistencia y actualizar la vista si cambió
                    // el conjunto de empleados pendientes en una sync posterior.
                    const beforePending = getProjectReconciliationSnapshot().employeeRows
                        .map(row => row.id + ':' + row.status).join('|');
                    await refreshProjectReconciliationSnapshot();
                    if(!canApplyIncoming())return;
                    const afterPending = getProjectReconciliationSnapshot().employeeRows
                        .map(row => row.id + ':' + row.status).join('|');
                    if (!isInitialLoad && beforePending !== afterPending) render();
                    if (isInitialLoad) {
                        isInitialLoad = false;
                        // Forzar render inicial con datos de la nube
                        render();
                        // 🛡️ Post-load sanitization prompt:
                        // Primera sync completada → datos mergeados → buen momento para preguntar.
                        _checkSanitizationCloudSyncPrompt();
                    }
                    } catch (err) {
                        // JD2#3: el apply falló (lectura de migración rechazada,
                        // timeout de red, etc.). Liberar el flag para no trabar los
                        // guardados de la sesión. El happy-path lo libera vía su
                        // setTimeout; acá cubrimos la rama de error que antes quedaba
                        // sin red tras quitar el watchdog del mirror (JD#1).
                        console.warn('⚠️ applyRemoteData falló; liberando _isApplyingRemoteData:', err);
                        if (_applyMirrorTimer) clearTimeout(_applyMirrorTimer);
                        if (_applyOwner === _authStartupGuard.getGeneration()) {
                            window._isApplyingRemoteData = false;
                            window._pendingRemoteSave = false;
                        }
                        // JD3-B: si falló durante la carga inicial, renderizar el
                        // estado local disponible. El controlador de arranque se
                        // completa únicamente mediante el evento app:ready.
                        // JD4: try/catch propio — este bloque corre DENTRO del catch de
                        // applyRemoteData, y el call site (Firebase onSnapshot, ~L6716)
                        // no tiene try/catch envolvente. Si render() tirara sobre estado
                        // parcial, escalaría a un unhandled rejection sin este guard.
                        if (isInitialLoad) {
                            try {
                                isInitialLoad = false;
                                render();
                            } catch (renderErr) {
                                console.warn('⚠️ applyRemoteData catch: render() falló recuperando el arranque:', renderErr);
                            }
                        }
                    }
                    });
                    } // ← cierra applyRemoteData()
                });

                // A0.5 G4: idem settings
                if (typeof _settingsUnsub === 'function') { try { _settingsUnsub(); } catch (_) {} }
                // 📡 Fase 2B U2: suscripción en vivo al doc per-registro de
                // settings (users/{uid}/data/settings) — DESACOPLADA del
                // espejo. El filtro de eco (lastChangedBy === deviceId) ya
                // ocurre DENTRO de FirebaseService.subscribeToSettings, mismo
                // criterio que subscribeToChanges.
                _settingsUnsub = FirebaseService.subscribeToSettings((settingsDoc) => {
                    if(isDownloadPaused())return;
                    if (!_isCurrentAuthCallback()) return;
                    if (!settingsDoc) return;
                    debug.log('📡 Cambio detectado en settings (doc per-registro)...');

                    // Fase 2B U2 (fix cobertura): la decisión accept/reject +
                    // el merge whole-object viven en SettingsLiveSync.js,
                    // testeados de forma aislada (SettingsLiveSyncTests.js).
                    const _prevIconSet = state.settings?.iconSet;
                    const result = handleRemoteSettings({
                        remoteDoc: settingsDoc,
                        state,
                        lastKnownMirrorTs: outgoingWatermarkCache.get().mirrorTs,
                        batchSetState: (cb) => stateManager.batchSetState(cb),
                        deps: { debugLog: debug.log }
                    });

                    outgoingWatermarkCache.setSettingsDocTs(result.settingsDocTs);

                    // El registry de iconos vive FUERA de state (IconSystem +
                    // localStorage): el merge remoto solo escribe
                    // state.settings.iconSet y el receptor seguiría dibujando
                    // el set viejo hasta el próximo reload (field test
                    // 2026-07-19). Sin asignar el retorno: normalizar acá
                    // sería una escritura directa a state fuera de batch.
                    if (result.accepted && state.settings?.iconSet && state.settings.iconSet !== _prevIconSet) {
                        applyIconSet(state.settings.iconSet);
                    }
                });

                // ⚡ OPTIMIZACIÓN ZONAL & FASE 3: Suscripción Dinámica por Rango
                window.updateAttendanceSubscription = function () {
                    if (!_isCurrentAuthCallback()) return;
                    if (window._attendanceUnsubscribe) {
                        window._attendanceUnsubscribe();
                    }

                    // Calcular rango: Mes actual +- 1 mes para suavidad
                    const date = new Date(state.selectedDate);
                    const startOfMonth = new Date(date.getFullYear(), date.getMonth() - 1, 1);
                    const endOfMonth = new Date(date.getFullYear(), date.getMonth() + 2, 0);

                    const startDate = getDateKey(startOfMonth);
                    const endDate = getDateKey(endOfMonth);

                    // Evitar suscripciones redundantes si el rango no ha cambiado significativamente
                    if (state._currentSubRange === `${startDate}_${endDate}`) return;
                    state._currentSubRange = `${startDate}_${endDate}`;

                    window._attendanceUnsubscribe = FirebaseService.subscribeToAttendanceZonal({
                        startDate,
                        endDate,
                        // Judgment Day Fase 1 R1: validateDataIntegrity() es ahora async
                        // (U2d consulta el outbox antes de compactar tombstones) — este
                        // callback pasa a async/await. subscribeToAttendanceZonal invoca
                        // onInitialLoad(allAttendance) fire-and-forget (no espera su retorno).
                        onInitialLoad: async (allAttendance) => {
                            const zonalContext=captureCloudOperationContext();
                            const canApplyZonal=()=>_isCurrentAuthCallback()&&isIncomingCloudApplyCurrent(zonalContext);
                            if (!canApplyZonal()) {
                                debug.log('⏸️ Descarga pausada — carga inicial de asistencia ignorada.');
                                return;
                            }
                            return runIncomingCloudApply(zonalContext,async()=>{
                            if(!canApplyZonal())return;
                            window._isApplyingRemoteData = true;
                            armApplyingFlagWatchdog(); // R3: red de seguridad si el flush no corre

                            // 🛡️ LIMPIEZA DE ESTADO: Eliminar claves "cortas" (solo id) o inconsistentes
                            // Deben quedar claves con formato: employeeId-dateKey
                            const entries = Object.entries(allAttendance);
                            entries.forEach(([key, record]) => {
                                const shortKey = record.employeeId;
                                if (state.attendance[shortKey]) {
                                    delete state.attendance[shortKey];
                                }
                            });

                            state.attendance = mergeAttendanceRecords(state.attendance, allAttendance); // U3: merge LWW por-registro
                            // ⚡ Persistir asistencia remota usando BatchedSaver
                            // (acumula con onModified si llegan también en ráfaga)
                            Object.keys(allAttendance).forEach(key => {
                                const dateKey = key.split('-').slice(-3).join('-'); // YYYY-MM-DD
                                window._attendanceBatchedSaver.add(dateKey);
                            });

                            // 🛡️ POST-SYNC INTEGRITY GUARD (2026-05-20)
                            // Attendance records may carry orphan positionHours / selectedPosition
                            // from before the position was deleted. Clean them here so the next
                            // mirror-sync save uploads a sanitized version to the cloud.
                            //
                            // Judgment Day Fase 1 R3: re-armar el watchdog ANTES de la
                            // suspensión. Su timer de 4s arrancó al inicio del handler y el
                            // trabajo síncrono previo (limpieza shortKey + merge LWW + loop
                            // del BatchedSaver) ya consumió parte del presupuesto — si el
                            // await de abajo (lectura de IndexedDB del outbox, U2d) tardara
                            // más que el resto, el watchdog liberaría _isApplyingRemoteData
                            // a MITAD de la sección crítica, reabriendo la ventana que el
                            // fix R2 cerró. Re-armar acá le da presupuesto completo.
                            armApplyingFlagWatchdog();
                            const attendanceFixes = await validateDataIntegrity('zonal-initial');
                            if (!canApplyZonal()) {
                                window._isApplyingRemoteData = false;
                                return;
                            }
                            if (attendanceFixes > 0) {
                                debug.log(`🛡️ Zonal initial load: ${attendanceFixes} orphan(s) sanitized in attendance`);
                                // Use a one-tick delay so the flag clears first via BatchedSaver
                                setTimeout(() => {
                                    if (canApplyZonal()&&!window._isApplyingRemoteData) {
                                        saveApplicationData({ force: true, diagnosticReason: 'post-integrity' });
                                    }
                                }, 600);
                            }

                            // Carga inicial = reemplazo de muchas fechas → coherencia TOTAL,
                            // sincrónica antes del render y DESPUÉS de validateDataIntegrity
                            // (que muta hoursWorked in-place). Nunca diferir a BatchedSaver.
                            invalidateAllStats();
                            buildAttendanceIndex();

                            // Judgment Day Fase 1 Ronda 2: reubicado desde justo después del
                            // BatchedSaver.add loop (antes del `await validateDataIntegrity()`
                            // de arriba). validateDataIntegrity() es async y suspende acá de
                            // verdad — bajar el flag ANTES de ese await dejaba una ventana real
                            // (sin necesitar timing adversarial) donde otro código podía leer
                            // `_isApplyingRemoteData === false` y asumir "seguro leer" mientras
                            // state.attendance ya tenía los registros zonales fusionados pero
                            // state.attendanceByDate / los caches de stats todavía eran viejos
                            // (invalidateAllStats/buildAttendanceIndex corren recién acá abajo).
                            // Si onInitialLoad no añadió nada (sin records), liberar flag manualmente
                            // JD2#1: isActive (no hasScheduledFlush) — también cubre
                            // un flush EN VUELO (_isFlushing). hasScheduledFlush sólo
                            // mira _idleHandle y daría false apenas arranca _doFlush,
                            // liberando el flag mientras la escritura sigue en curso.
                            if (!window._attendanceBatchedSaver.isActive) {
                                window._isApplyingRemoteData = false;
                            }

                            if (!isInitialLoad) render();
                            });
                        },
                        onModified: (dateKey, records) => {
                            if (!_isCurrentAuthCallback()) return;
                            if (isDownloadPaused()) {
                                debug.log(`⏸️ Descarga pausada — modificación de asistencia [${dateKey}] ignorada.`);
                                return;
                            }
                            window._isApplyingRemoteData = true;
                            armApplyingFlagWatchdog(); // R3: red de seguridad si el flush no corre

                            // 🛡️ LIMPIEZA DE ESTADO: Evitar duplicidad si Firebase envía claves incoherentes
                            Object.values(records).forEach(record => {
                                const shortKey = record.employeeId;
                                if (state.attendance[shortKey]) {
                                    delete state.attendance[shortKey];
                                }
                            });

                            state.attendance = mergeAttendanceRecords(state.attendance, records); // U3: merge LWW por-registro
                            // Una sola fecha (hot path por tick) → coherencia GRANULAR:
                            // invalidar solo los empleados tocados (por employeeId, NO split de clave)
                            // y reconstruir el bucket de ESTE día. NUNCA invalidateAllStats acá.
                            Object.values(records).forEach(r => { if (r.employeeId) invalidateEmployeeStats(r.employeeId); });
                            buildAttendanceIndex(dateKey);
                            // ⚡ Persistir vía BatchedSaver: si llegan N dateKeys en ráfaga
                            // (típico al arrancar), todos se persisten con una sola escritura.
                            window._attendanceBatchedSaver.add(dateKey);

                            // Actualización Zonal
                            const selectedDateKey = getDateKey(state.selectedDate);
                            const recordList = Object.values(records);

                            if (dateKey === selectedDateKey && state.activeTab === 'attendance' && state.viewMode === 'day') {
                                recordList.forEach(record => {
                                    if (record.employeeId) window.updateEmployeeRow?.(record.employeeId);
                                });
                            } else if (state.activeTab === 'attendance' && state.viewMode === 'week') {
                                const week = getWeekDates(new Date(state.selectedDate));
                                if (week.some(d => getDateKey(d) === dateKey)) {
                                    recordList.forEach(record => {
                                        if (record.employeeId) window.updateWeekRow?.(record.employeeId);
                                    });
                                    window.updateWeekTotals?.();
                                }
                            } else {
                                render();
                            }
                        }
                    });
                };

                // Iniciar primera suscripción
                window.updateAttendanceSubscription();
                    }
                });
                if (!_isCurrentAuthCallback()) return;
            } else {
                await window.stopPettyCashSync?.();
                if (!_isCurrentAuthCallback()) return;
                // 🛡️ Judgment Day Fase 2B JD Ronda 2 (fix F2), endurecido en
                // Ronda 3: resetear TANTO el cache compartido de watermarks
                // como state._lastKnownCloudUpdatedAt (vía
                // resetOutgoingWatermark) también al CERRAR sesión
                // (user===null), no solo al iniciarla — cubre
                // window.syncCenterLogout (que llama a FirebaseService.logout()
                // sin reload de página) para que la próxima cuenta que inicie
                // sesión en esta misma pestaña no herede timestamps de la
                // cuenta anterior.
                resetOutgoingWatermark(state, outgoingWatermarkCache, 0);

                // Si no hay usuario, el render local completa el arranque sin
                // esperar una sincronización de nube.
                isInitialLoad = false;
                render(); // Asegurar que la UI de settings/auth se limpie
                // No hay sesión → no se puede subir a la nube, limpiar flag.
                delete state._pendingSanitizationCloudSync;
            }
        });

        // 5. Preparar UI
        // Onboarding v2 como arranque real (overlay autocontenido, sin render gate):
        // mismo gate que el wizard legacy — fuera de modo demo y sin flujo completado.
        if (!state.usingDemoData && !localStorage.getItem('onboardingCompleted')) {
            launchOnboardingV2({ mode: 'live' });
        }
        initBackToTop();

        // ⚡ Refactorización Alpha: Exponer manejadores de EmployeesUI al scope global
        // Compat legacy: expone funciones globales para templates antiguos
        window.openEmployeeForm = EmployeesUI.openEmployeeForm;
        window.openLeaderForm = EmployeesUI.openLeaderForm;
        window.openPositionForm = EmployeesUI.openPositionForm;
        window.changeEmployeeViewMode = EmployeesUI.changeEmployeeViewMode;
        window.toggleEmployeeStatus = EmployeesUI.toggleEmployeeStatus;
        window.deleteEmployeeHandler = EmployeesUI.deleteEmployeeHandler;
        window.toggleLeaderStatus = EmployeesUI.toggleLeaderStatus;
        window.togglePositionStatus = EmployeesUI.togglePositionStatus;
        window.setEmployeeSearchFilter = EmployeesUI.setEmployeeSearchFilter;
        window.setEmployeePositionFilter = EmployeesUI.setEmployeePositionFilter;
        window.setEmployeeLeaderFilter = EmployeesUI.setEmployeeLeaderFilter;
        window.toggleEmployeePositionFilter = EmployeesUI.toggleEmployeePositionFilter;
        window.toggleEmployeeLeaderFilter = EmployeesUI.toggleEmployeeLeaderFilter;
        window.filterEmployeeFilterOptions = EmployeesUI.filterEmployeeFilterOptions;
        window.setEmployeeFilterMenuOpen = EmployeesUI.setEmployeeFilterMenuOpen;
        window.setEmployeeStatusFilter = EmployeesUI.setEmployeeStatusFilter;
        window.openEmployeeEditor = EmployeesUI.openEmployeeEditor;
        window.setEmployeeSalaryView = EmployeesUI.setEmployeeSalaryView;
        window.resetEmployeeFilters = EmployeesUI.resetEmployeeFilters;
        window.setPositionSearchFilter = EmployeesUI.setPositionSearchFilter;
        window.setPositionLeaderFilter = EmployeesUI.setPositionLeaderFilter;
        window.setPositionStatusFilter = EmployeesUI.setPositionStatusFilter;
        window.setPositionSortBy = EmployeesUI.setPositionSortBy;
        window.setLeaderSortBy = EmployeesUI.setLeaderSortBy;
        window.toggleLeaderEmployees = EmployeesUI.toggleLeaderEmployees;
        window.togglePositionEmployees = EmployeesUI.togglePositionEmployees;
        window.openEmployeeProfile = EmployeesUI.openEmployeeProfile;
        window.openEmployeeFloating = EmployeesUI.openEmployeeFloating;
        window.toggleBottomNav = () => { state.bottomNavHidden = !state.bottomNavHidden; };

        // 6. Renderizado Inicial
        debug.log('🎨 Renderizando interfaz...');
        let hasDispatchedReady = false;
        const dispatchReady = () => {
            if (hasDispatchedReady) return;
            hasDispatchedReady = true;
            window.dispatchEvent(new CustomEvent('app:ready', {
                detail: { source: 'initial-render' }
            }));
        };
        eventBus.once('render:complete', dispatchReady);
        render();
        setTimeout(dispatchReady, 250);

        debug.log('✅ Aplicación iniciada correctamente');
        isInitialLoad = false;
    } catch (error) {
        console.error('❌ Error fatal durante la inicialización:', error);
        isInitialLoad = false;
        window.dispatchEvent(new CustomEvent('app:error', {
            detail: { reason: 'initialization-failed' }
        }));
        // 💾 Almacenamiento local inaccesible en el arranque (upgrade bloqueado
        // por otra ventana u open colgado): ofrecer una salida accionable en
        // lugar del silencio. Fire-and-forget: el render de error sigue igual.
        if (error?.name === 'IndexedDBOpenBlockedError' || error?.name === 'IndexedDBOpenTimeoutError') {
            showStorageFailureRecoveryDialog(error.name).catch((dialogError) => {
                console.error('❌ No se pudo mostrar el diálogo de recuperación del almacenamiento:', dialogError);
            });
        }
        // Intentar renderizar aunque sea un estado de error
        render();
    }

    // 📂 PWA FILE HANDLING (API launchQueue)
    // Permite que la app sea sugerida para abrir archivos .json (backups)
    if ('launchQueue' in window) {
        debug.log('📬 Launch Queue detectado. Esperando archivos...');
        window.launchQueue.setConsumer(async (launchParams) => {
            if (launchParams.files && launchParams.files.length > 0) {
                debug.log('📂 Archivo recibido vía PWA Launch Handler');
                for (const fileHandle of launchParams.files) {
                    const file = await fileHandle.getFile();
                    if (file.name.toLowerCase().endsWith('.json')) {
                        // Esperar un momento a que la UI esté lista
                        setTimeout(() => {
                            window.loadBackupFromFile(file);
                        }, 500);
                        break; // Solo procesar el primero
                    }
                }
            }
        });
    }
})();

/**
 * 🚀 Inicializa el botón flotante 'Ir Arriba' con efecto Glassmorphism
 */
function initBackToTop() {
    if (document.getElementById('backToTop')) return;

    const btn = document.createElement('div');
    btn.className = 'back-to-top';
    btn.id = 'backToTop';
    btn.innerHTML = icons.get('chevron-up', { size: 22 });
    btn.title = 'Ir arriba';
    btn.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    document.body.appendChild(btn);
    // Oculto salvo que el ajuste `scrollTopButton` esté activo.
    syncBackToTop(document, { enabled: state.settings?.scrollTopButton === true, scrollY: window.scrollY });
}
