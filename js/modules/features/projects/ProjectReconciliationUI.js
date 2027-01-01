import { needsPaymentRecovery } from './PayrollPaymentReview.js';
import { peekEntityScope } from './EntityProjectScope.js';
import { reviewFinancialPlanRepair } from './ProjectFinancialPlanRepair.js';
import { diagnoseExtendedProjectData } from './ProjectExtendedDiagnostics.js';
import { recoveredClosureSources } from './ProjectFinancialRecovery.js';
import { saveHistoricalClosureRecovery } from './ProjectHistoricalClosureRecovery.js';
import { findMissingClosuresFromBackup, importMissingClosuresOnly } from './ProjectMissingClosuresImport.js';
import {
    findDemoCleanupCandidates,
    findUnusedCatalogCandidates,
    applyCleanupSelection
} from './ProjectCleanupCandidates.js';
import { decodeBackupFileBytes } from '../../services/SnapshotCodec.js';
import { parsePortableBackup } from '../../services/PortableBackupCodec.js';
import indexedDBService from '../../services/IndexedDBService.js';
import { state, invalidateAllStats, buildAttendanceIndex } from '../../core/AppState.js';
import { eventBus } from '../../core/Events.js';
import { Modal } from '../../components/Modal.js';
import { escapeHTML } from '../../utils/Sanitize.js';
import { isProjectsEnabled } from '../../config/FeatureFlags.js';
import { projectSetupService } from './ProjectSetupService.js';
import { applyProjectConflictArchive, projectConflictArchiveStore } from './ProjectConflictArchive.js';
import { shareProjectDiagnosticLog, classifyProjectDiagnosticIssue } from './ProjectDiagnosticLog.js';
import { inspectPayrollConfigOrigin, describePayrollConfigOrigin } from './ProjectPayrollConfigOrigin.js';
import { Project, PROJECT_STATUS } from './Project.js';
import { analyzeProjectOwnership, CLASSIFICATION } from './ProjectOwnershipReconciliation.js';
import { projectNameKey } from './ProjectNames.js';
import { syncProjectCatalogWithin } from './ProjectCatalogSync.js';
import { findDuplicateCandidates, countAttendanceByEmployee } from './ProjectDuplicateCandidates.js';
import {
    applyOwnershipRepair,
    preflightDependencies,
    previewOwnershipRepair,
    REPAIR_ACTION,
    REPAIR_STATUS
} from './ProjectOwnershipRepairService.js';
import {
    getPendingFullImport,
    requestFullImportProjectChoice,
    cancelFullImportProjectChoice,
    closeImportFullModal,
    FULL_IMPORT_RECONCILIATION_EVENT
} from '../export/ExportController.js';
import {
    showImportFullEmbeddedStage,
    updateImportFullEmbeddedContent,
    isImportFullEmbeddedStageActive
} from '../export/ImportFullModal.js';
import { collectPositionDays } from '../../services/AttendancePositionAudit.js';
import { slugify, generateUUID } from '../../utils/Helpers.js';

const ACTIONABLE = new Set([CLASSIFICATION.LEGACY_UNSCOPED, CLASSIFICATION.EXPLICIT_ORPHAN, CLASSIFICATION.PENDING]);
let snapshot = emptySnapshot();
let activeModal = null;
let registered = false;
let refreshGeneration = 0;
let modalState = initialModalState();
let importModal = null;
let importEmbedded = false;
let importModalState = initialImportModalState();

function emptySnapshot() {
    return {
        enabled: false, projectPayrollConfigs: [], payrollClosures: [], projects: [], activeProjects: [], employeeRows: [],
        otherIssues: [], diagnosticIssues: [], diagnosticReadErrors: [], pettyCashRows: [], pettyCashProjects: [], pendingEmployeeCount: 0,
        orphanAttendanceKeys: [], totalPendingCount: 0, validEmployeeCount: 0, issueCount: 0,
        pendingCases: [], archivedCases: [], archivedCount: 0
    };
}
function initialModalState() {
    return {
        step: 0, recoverFinancial: false, configurationSource: '', financialReview: null, pettyCashIds: new Set(), leaderRemaps: {}, leaderCopies: {},
        selectedIds: new Set(), action: '', targetProjectId: '',
        createName: '', createProjectId: null,
        positionRemaps: {},
        positionCopies: {},
        entitySelectedIds: new Set(), entityTargetProjectId: '', entityBusy: false, entityMessage: '',
        includeOrphanAttendance: false,
        pendingMerge: null,
        showArchivePending: false, showArchiveHistory: false,
        configOriginResults: new Map(), configOriginLoading: '',
        busy: false, message: '', outcome: null, outcomeConfirm: null, deferredCaseIds: new Set()
    };
}
function initialImportModalState() {
    return {
        pending: null, chosenProjectId: '', busy: false, message: ''
    };
}

function numericEmployeeCompare(a, b) {
    const an = Number.parseInt(String(a?.number ?? ''), 10);
    const bn = Number.parseInt(String(b?.number ?? ''), 10);
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
    return String(a?.number ?? '').localeCompare(String(b?.number ?? ''), undefined, { numeric: true });
}

function actionable(issue) {
    return ACTIONABLE.has(issue?.status);
}

function signature(model) {
    return JSON.stringify({
        enabled: model.enabled,
        rows: model.employeeRows.map(row => [row.id, row.status, row.projectIds, row.attendanceIssueCount]),
        other: model.otherIssues.map(issue => [issue.collection, issue.recordKey, issue.status]),
        diagnostics: model.diagnosticIssues,
        cash: model.pettyCashRows.map(row => row.id),
        projects: model.projects.map(project => [project.id, project.name, project.status]),
        archived: model.archivedCases?.map(item => [item.id, item.reason]) || []
    });
}
export function buildLocalReconciliationViewModel(appState, projectState) {
    if (!projectState?.enabled) return emptySnapshot();
    const projects = Array.isArray(projectState.projects) ? projectState.projects : [];
    const defaultProjectId = projectState.defaultProjectId || null;
    const analysis = analyzeProjectOwnership(appState, projects, { enabled: true, defaultProjectId });
    const employeeById = new Map((appState?.employees || []).map(emp => [String(emp?.id || ''), emp]));
    const rowById = new Map();

    for (const issue of analysis.issues.filter(actionable)) {
        if (issue.collection !== 'employees') continue;
        const id = String(issue.employeeId || issue.record?.id || '');
        const employee = employeeById.get(id) || issue.record;
        if (!id || !employee) continue;
        rowById.set(id, {
            id, employee, employeeIssue: issue, attendanceIssues: [],
            projectIds: new Set(issue.projectId ? [issue.projectId] : [])
        });
    }

    for (const issue of analysis.issues.filter(actionable)) {
        if (issue.collection !== 'attendance') continue;
        const id = String(issue.employeeId || issue.record?.employeeId || '');
        const employee = employeeById.get(id);
        if (!id || !employee) continue;
        const row = rowById.get(id) || {
            id, employee, employeeIssue: null, attendanceIssues: [], projectIds: new Set()
        };
        row.attendanceIssues.push(issue);
        if (issue.projectId) row.projectIds.add(issue.projectId);
        rowById.set(id, row);
    }

    const employeeRows = [...rowById.values()].map(row => ({
        ...row,
        projectIds: [...row.projectIds],
        status: row.employeeIssue?.status || row.attendanceIssues[0]?.status || null,
        attendanceIssueCount: row.attendanceIssues.length
    })).sort((a, b) => numericEmployeeCompare(a.employee, b.employee));

    const rowIds = new Set(employeeRows.map(row => row.id));
    // Un pendiente puede ser una copia vieja de alguien que ya está en una obra
    // válida: se sugiere fusionarlo en vez de asignarlo como otra persona.
    const attendanceCounts = countAttendanceByEmployee(appState?.attendance);
    // Solo el empleado en sí puede estar pendiente; uno con obra válida al que
    // le falta obra solo en alguna asistencia sigue siendo un destino válido.
    const pendingEmployeeIds = new Set(employeeRows.filter(row => row.employeeIssue).map(row => row.id));
    const assignedEmployees = (appState?.employees || []).filter(employee => !pendingEmployeeIds.has(String(employee?.id ?? '')));
    for (const row of employeeRows) {
        row.duplicateCandidates = row.employeeIssue
            ? findDuplicateCandidates(row.employee, assignedEmployees, { attendanceCounts })
            : [];
    }
    const diagnosticIssues = diagnoseExtendedProjectData(appState, projects);
    const missingEmployeeIssue = issue => issue.collection === 'attendance' && !employeeById.has(String(issue.employeeId || ''));
    // Asistencia de empleados que ya no existen y sin obra válida: "Asignar todo
    // a esta obra" también la lleva a la obra destino.
    const orphanAttendanceKeys = analysis.issues.filter(issue => actionable(issue) && missingEmployeeIssue(issue))
        .map(issue => String(issue.recordKey || '')).filter(Boolean);
    const otherIssues = analysis.issues.filter(issue =>
        actionable(issue)
        && !missingEmployeeIssue(issue)
        && issue.collection !== 'employees'
        && !(issue.collection === 'attendance' && rowIds.has(String(issue.employeeId || '')))
    );
    const employeeAnalysis = analyzeProjectOwnership(
        { employees: appState?.employees || [] },
        projects,
        { enabled: true, defaultProjectId, collections: ['employees'] }
    );

    const projectIds = new Set(projects.map(project => String(project.id)));
    const pettyCashProjects = (Array.isArray(appState?.pettyCash?.projects) ? appState.pettyCash.projects : []).filter(record => record?.id);
    const pettyCashRows = pettyCashProjects.filter(record => !projectIds.has(String(record.officialProjectId || '').trim()));
    return {
        enabled: true,
        pettyCashRows, pettyCashProjects, diagnosticIssues, diagnosticReadErrors: [], payrollClosures: appState?.payrollClosures || [], projectPayrollConfigs: appState?.projectPayrollConfigs || [],
        projects,
        defaultProjectId,
        activeProjects: projects.filter(project => project?.status === PROJECT_STATUS.ACTIVE),
        employeeRows,
        otherIssues,
        pendingEmployeeCount: employeeRows.length,
        orphanAttendanceKeys,
        // Solo cuenta lo que se puede asignar desde aquí; lo informativo (p. ej. un
        // cierre que solo llega sincronizando) se ve en «Revisión especial».
        totalPendingCount: employeeRows.length + otherIssues.length + pettyCashRows.length
            + diagnosticIssues.filter(issue => !issue.informational).length,
        validEmployeeCount: employeeAnalysis.summary.counts[CLASSIFICATION.VALID] || 0,
        issueCount: analysis.summary.issueCount + pettyCashRows.length + diagnosticIssues.length - analysis.issues.filter(missingEmployeeIssue).length,
        analysis
    };
}

export async function refreshProjectReconciliationSnapshot() {
    const generation = ++refreshGeneration;
    let next = emptySnapshot();
    if (isProjectsEnabled()) {
        try {
            const setup = await projectSetupService.getState();
            await indexedDBService.init();
            const stores = ['pettyCashProjects', 'payrollClosures', 'projectPayrollConfigs', 'pettyCashPeriods', 'pettyCashMovements'];
            const reads = await Promise.allSettled(stores.map(store => indexedDBService.getAll(store)));
            const value = index => reads[index].status === 'fulfilled' ? reads[index].value : [];
            const cash = value(0);
            next = buildLocalReconciliationViewModel({ ...state, payrollClosures: value(1), projectPayrollConfigs: value(2),
                pettyCash: { ...(state.pettyCash || {}), projects: Array.isArray(cash) ? cash : (state.pettyCash?.projects || []), periods: value(3), movements: value(4) }
            }, setup);
            next.diagnosticReadErrors = stores.filter((store, index) => reads[index].status === 'rejected');
            try {
                const archived = await projectConflictArchiveStore.list();
                next = applyProjectConflictArchive(next, archived);
            } catch (error) {
                // If archive storage is unavailable, do not hide any records.
                next = applyProjectConflictArchive(next, []);
                if (error?.message && !/Inicia sesión/.test(error.message)) {
                    next.diagnosticReadErrors.push('conflictArchive');
                }
            }
        } catch (error) {
            console.warn('No se pudo actualizar Pendientes de asignación:', error);
        }
    }
    if (generation === refreshGeneration) {
        snapshot = next;
        // Remote checks are snapshots in time; a catalog refresh invalidates
        // their meaning. Never show a stale origin verdict after syncing.
        modalState.configOriginResults.clear();
    }
    return snapshot;
}
export function getProjectReconciliationSnapshot() {
    return snapshot;
}

export function renderProjectReconciliationBanner() {
    if (!snapshot.enabled || snapshot.totalPendingCount <= 0 && !snapshot.diagnosticReadErrors.length) return '';
    if (snapshot.diagnosticReadErrors.length && !snapshot.totalPendingCount) {
        return '<section class="r07-recon-banner" role="status"><span>No se pudo completar la revisión de datos.</span>'
            + '<button type="button" data-app-fn="openProjectReconciliation">Reintentar</button></section>';
    }
    const n = snapshot.totalPendingCount;
    const title = n === snapshot.pendingEmployeeCount ? (n === 1 ? 'Empleado pendiente de asignación' : 'Empleados pendientes de asignación') : 'Datos pendientes de asignación';
    const ariaLabel = n !== snapshot.pendingEmployeeCount ? n + ' datos pendientes de asignación' : n + ' ' + (n === 1 ? 'empleado pendiente de asignación' : 'empleados pendientes de asignación');
    return '<section class="r07-recon-banner" aria-label="' + escapeHTML(ariaLabel) + '">'
        + '<span class="r07-recon-banner-count" aria-hidden="true">' + n + '</span>'
        + '<span class="r07-recon-banner-copy"><strong>' + escapeHTML(title) + '</strong>'
        + '<span>Revisa la obra de los datos pendientes.</span></span>'
        + '<button type="button" class="r07-recon-banner-action" data-app-fn="openProjectReconciliation">Revisar ' + n + ' ' + (n === 1 ? 'problema' : 'problemas') + '</button>'
        + '</section>';
}

export function renderProjectReconciliationSettingsAction() {
    if (!snapshot.enabled) return '';
    let html = '';
    if (snapshot.diagnosticReadErrors.length && !snapshot.totalPendingCount) return renderProjectReconciliationBanner();
    if (snapshot.totalPendingCount <= 0 && !snapshot.diagnosticReadErrors.length) {
        html += '<div class="r07-recon-health-ok" role="status">'
            + '<span class="r07-recon-health-dot" aria-hidden="true"></span>'
            + '<span><strong>Asignación por obra al día</strong>'
            + '<small>No hay datos pendientes de asignación.</small></span></div>';
    } else {
        const n = snapshot.totalPendingCount;
        const title = n === snapshot.pendingEmployeeCount ? (n === 1 ? 'Revisar empleado pendiente de asignación' : 'Revisar empleados pendientes de asignación') : 'Revisar datos pendientes de asignación';
        html += '<button type="button" class="stg-action r07-recon-settings-action" data-settings-action="open-project-reconciliation" aria-label="' + n + ' ' + (n !== snapshot.pendingEmployeeCount ? 'datos pendientes de asignación' : (n === 1 ? 'empleado pendiente de asignación' : 'empleados pendientes de asignación')) + '">'
            + '<span class="r07-recon-settings-count" aria-hidden="true">' + n + '</span>'
            + '<span class="stg-action-copy"><strong>' + escapeHTML(title) + '</strong>'
            + '<small>Revisa la obra de los datos pendientes.</small></span></button>';
    }
    if (snapshot.archivedCount) {
        html += '<button type="button" class="stg-action r07-recon-settings-action"'
            + ' data-settings-action="open-project-reconciliation">'
            + '<span class="stg-action-copy"><strong>Conflictos archivados (' + snapshot.archivedCount + ')</strong>'
            + '<small>Consultar o restaurar incidencias sin modificar los datos originales.</small></span></button>';
    }
    return html;
}
function selectedEmployees() {
    return (state.employees || []).filter(emp => modalState.selectedIds.has(String(emp?.id || '')));
}

function selectedEmployeesNeedingOwnershipRepair() {
    const ownershipIds = new Set(
        selectedRows().filter(row => row.employeeIssue).map(row => String(row.id || ''))
    );
    return (state.employees || []).filter(emp => ownershipIds.has(String(emp?.id || '')));
}

function ensureCreateProjectId() {
    if (!modalState.createProjectId) {
        modalState.createProjectId = Project.create({ name: 'Borrador' }).id;
    }
    return modalState.createProjectId;
}

function selectedRows() {
    return snapshot.employeeRows.filter(row => modalState.selectedIds.has(row.id));
}

function normalizeProjectName(value) {
    return projectNameKey(value);
}

function duplicateCreateProject() {
    if (modalState.action !== 'create') return null;
    const target = normalizeProjectName(modalState.createName);
    if (!target) return null;
    return snapshot.projects.find(project => normalizeProjectName(project?.name) === target) || null;
}

function currentTargetProjectId() {
    if (modalState.action === 'map') return modalState.targetProjectId || '';
    if (modalState.action === 'create') return ensureCreateProjectId();
    return '';
}

const POSITION_DEPENDENCY_KINDS = new Set([
    'POSITION_PROJECT_CONFLICT',
    'SHARED_POSITION_CONFLICT',
    'UNRESOLVED_POSITION_OWNERSHIP',
    'MISSING_POSITION_DEFINITION',
    'POSITION_REMAP_TARGET_MISSING',
    'POSITION_REMAP_TARGET_WRONG_PROJECT',
    'POSITION_REMAP_INVALID',
    'POSITION_REMAP_SOURCE_NOT_ASSIGNED'
]);

function positionRemapKey(employeeId, fromPositionId) {
    return String(employeeId || '') + '::' + String(fromPositionId || '');
}

function currentPositionRemaps() {
    return Object.values(modalState.positionRemaps || {})
        .filter(item => item?.employeeId && modalState.selectedIds.has(String(item.employeeId))
            && item?.fromPositionId && item?.toPositionId)
        .map(item => ({
            employeeId: item.employeeId,
            fromPositionId: item.fromPositionId,
            toPositionId: item.toPositionId,
            migrateHistory: item.migrateHistory === true
        }));
}

function currentPositionCopies() {
    return Object.values(modalState.positionCopies || {})
        .filter(item => item?.fromPositionId && item?.newPositionId)
        .map(item => ({
            fromPositionId: item.fromPositionId,
            newPositionId: item.newPositionId,
            name: item.name || ''
        }));
}

function targetPositionsForProject(projectId) {
    const target = String(projectId || '');
    if (!target) return [];
    return (state.positions || [])
        .filter(position => position?.active !== false && String(position?.projectId || '') === target)
        .sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { numeric: true }));
}

// Auditoría de días por (empleado, puesto). Cada redibujado del asistente la
// pedía para cada empleado y puesto recorriendo TODA la asistencia (≈0,5 s por
// clic con ~3.000 registros). Se agrupa una vez por empleado y se memoriza
// mientras el mapa de asistencia sea el mismo; se reinicia al abrir y al aplicar.
let positionAuditCache = null;
function resetPositionAuditCache() {
    positionAuditCache = null;
    preflightCache = null;
}
function positionDaysAudit(employeeId, positionId) {
    // Objeto real bajo el proxy del estado: identidad estable y sin coste por acceso.
    const proxied = state.attendance || {};
    const attendance = proxied._rawTarget || proxied;
    if (!positionAuditCache || positionAuditCache.attendance !== attendance) {
        const byEmployee = new Map();
        for (const [key, record] of Object.entries(attendance)) {
            const owner = String(record?.employeeId ?? '').trim() || String(key).slice(0, -11);
            if (!byEmployee.has(owner)) byEmployee.set(owner, {});
            byEmployee.get(owner)[key] = record;
        }
        positionAuditCache = { attendance, byEmployee, audits: new Map() };
    }
    const cacheKey = String(employeeId) + '\u0000' + String(positionId);
    if (!positionAuditCache.audits.has(cacheKey)) {
        positionAuditCache.audits.set(cacheKey, collectPositionDays(
            positionAuditCache.byEmployee.get(String(employeeId)) || {},
            { employeeId, positionId }
        ));
    }
    return positionAuditCache.audits.get(cacheKey);
}

function selectedPositionRemapNeeds(includeAssigned = false) {
    if (!['map', 'create'].includes(modalState.action)) return [];
    const target = currentTargetProjectId();
    if (!target) return [];
    const needs = [];
    // Attendance-only rows keep the employee in its already-valid project;
    // their current position therefore does not need a destination remap.
    for (const row of selectedRows().filter(item => item.employeeIssue)) {
        const employee = row.employee || {};
        const ids = new Set([
            ...(Array.isArray(employee.positions) ? employee.positions : []),
            ...(employee.positionId ? [employee.positionId] : [])
        ].map(String).filter(Boolean));
        for (const fromPositionId of ids) {
            const position = (state.positions || []).find(item => String(item?.id || '') === fromPositionId);
            if (position && (String(position.projectId || '') === target
                || (!includeAssigned && modalState.entitySelectedIds.has('positions:' + fromPositionId)))) continue;
            needs.push({
                employeeId: row.id,
                employee,
                fromPositionId,
                fromPosition: position || null,
                audit: positionDaysAudit(row.id, fromPositionId)
            });
        }
    }
    return needs;
}

function financialEmployeeIds() {
    const pending = new Set(snapshot.employeeRows.map(row => row.id));
    const target = currentTargetProjectId();
    const known = new Set(snapshot.projects.map(project => String(project.id)));
    return (state.employees || []).filter(e =>
        (modalState.selectedIds.has(String(e.id)) && (!known.has(String(e.projectId || '')) || String(e.projectId) === target))
        || (!pending.has(String(e.id)) && String(e.projectId || '') === target)).map(e => String(e.id));
}
function hasFinancialRecoveryData() {
    const known = new Set(snapshot.projects.map(p => String(p.id)));
    return (state.employees || []).some(e => ['loans', 'advances', 'bonuses', 'deductions'].some(kind =>
        (e[kind] || []).some(r => r && (!known.has(String(r.projectId || ''))
            || (r.payments || []).some(p => needsPaymentRecovery(p, known))))))
        || snapshot.payrollClosures.some(c => !known.has(String(c.projectId || '')) && c.rows?.length
            && !recoveredClosureSources(snapshot.payrollClosures).has(String(c.id || '')))
        || snapshot.projectPayrollConfigs.some(c => !known.has(String(c.projectId || '')) && Object.keys(c).length > 1);
}
function financialRecoveryControls() {
    if (!hasFinancialRecoveryData()) return '';
    const known = new Set(snapshot.projects.map(p => String(p.id)));
    const configs = snapshot.projectPayrollConfigs.filter(c => !known.has(String(c.projectId || '')) && c.projectId);
    const hasDestinationConfig = snapshot.projectPayrollConfigs.some(c => c.projectId === currentTargetProjectId());
    return '<fieldset class="r07-recon-fieldset"><legend>Datos financieros relacionados</legend>'
        + '<label class="r07-recon-person"><input type="checkbox" data-r07-financial-recovery'
        + (modalState.recoverFinancial ? ' checked' : '') + '><span>Recuperar préstamos, abonos, planes y cierres sin obra válida</span></label>'
        + '<p class="r07-recon-hint">Incluye las personas seleccionadas y las ya asignadas al destino. Conserva importes, cuotas e historial. Los cierres originales quedan como respaldo. Si desmarcas esta opción, la recuperación financiera queda pendiente.</p>'
        + (configs.length ? '<label>Configuración de nómina<select data-r07-financial-config'
            + (hasDestinationConfig ? ' disabled' : '') + '><option value="">Conservar configuración actual</option>'
            + configs.map(c => '<option value="' + escapeHTML(c.projectId) + '"'
                + (modalState.configurationSource === c.projectId ? ' selected' : '') + '>Recuperar de ' + escapeHTML(c.projectId) + '</option>').join('')
            + '</select></label>'
            + '<p class="r07-recon-hint">Antes de aplicar una configuración huérfana, SA comprobará su obra original directamente con Firebase. Si existe o la consulta falla, no se realizará esa recuperación.</p>'
            + (hasDestinationConfig ? '<p>El destino ya tiene reglas de nómina; no se sobrescribirán.</p>' : '') : '')
        + '</fieldset>';
}

// La simulación completa (dependencias + previewOwnershipRepair) cuesta ~2 s
// con miles de registros y se pedía en cada redibujado. Se memoriza mientras no
// cambien las decisiones del asistente ni los datos (identidad de los mapas).
let preflightCache = null;
const rawOf = value => (value && value._rawTarget) || value;
function preflightCacheKey() {
    const sorted = set => [...(set || [])].sort();
    return JSON.stringify({
        action: modalState.action, target: modalState.targetProjectId, createName: modalState.createName,
        createProjectId: modalState.createProjectId, deep: modalState.step >= 3,
        selected: sorted(modalState.selectedIds), entities: sorted(modalState.entitySelectedIds),
        cash: sorted(modalState.pettyCashIds), leaderRemaps: modalState.leaderRemaps, leaderCopies: modalState.leaderCopies,
        positionRemaps: modalState.positionRemaps, positionCopies: modalState.positionCopies,
        recoverFinancial: modalState.recoverFinancial, configurationSource: modalState.configurationSource,
        orphanAttendance: modalState.includeOrphanAttendance
    });
}
function currentPreflight() {
    const key = preflightCacheKey();
    const sources = [rawOf(state.employees), rawOf(state.positions), rawOf(state.leaders), rawOf(state.attendance), snapshot];
    if (preflightCache && preflightCache.key === key && preflightCache.sources.every((source, index) => source === sources[index])) {
        return preflightCache.value;
    }
    const value = computePreflight();
    preflightCache = { key, sources, value };
    return value;
}
function computePreflight() {
    if (!['map', 'create'].includes(modalState.action)) return { ok: true, conflicts: [] };
    const targetProjectId = currentTargetProjectId();
    if (!targetProjectId) return { ok: false, conflicts: [] };
    const leaderMap = modalState.leaderRemaps || {};
    const dependency = preflightDependencies({
        // Target-project position/leader dependencies apply only to employees
        // whose own ownership is being repaired. Attendance-only rows repair
        // related records while the employee remains in its valid project.
        employees: selectedEmployeesNeedingOwnershipRepair().map(employee => ({ ...employee,
            leaderId: leaderMap[employee.leaderId]?.toLeaderId || employee.leaderId })),
        allEmployees: state.employees || [],
        positions: (state.positions || []).map(item => ({ ...item,
            projectId: modalState.entitySelectedIds.has('positions:' + item.id) ? targetProjectId : item.projectId,
            leaderId: leaderMap[item.leaderId]?.toLeaderId || item.leaderId })),
        leaders: [...(state.leaders || []).map(item => modalState.entitySelectedIds.has('leaders:' + item.id)
            ? { ...item, projectId: targetProjectId } : item),
            ...Object.values(modalState.leaderCopies).map(item => ({ id: item.newLeaderId, name: item.name, projectId: targetProjectId, active: true }))],
        targetProjectId,
        positionRemaps: currentPositionRemaps(),
        positionCopies: currentPositionCopies()
    });
    if (!dependency.ok || modalState.step < 3) return dependency;
    if (modalState.recoverFinancial && snapshot.diagnosticReadErrors.some(name => ['payrollClosures', 'projectPayrollConfigs'].includes(name))) {
        return { ...dependency, ok: false, reason: 'No se pudieron leer los datos financieros. Reintenta la revisión.' };
    }
    const planned = previewOwnershipRepair({
        action: modalState.action === 'create' ? REPAIR_ACTION.CREATE_PROJECT_AND_MAP : REPAIR_ACTION.MAP_TO_EXISTING,
        employees: selectedEmployees(), allEmployees: state.employees || [],
        attendance: state.attendance || {}, positions: state.positions || [], leaders: state.leaders || [],
        recoverFinancial: modalState.recoverFinancial, financialEmployeeIds: financialEmployeeIds(),
        configurationSource: modalState.configurationSource, payrollClosures: snapshot.payrollClosures, projectPayrollConfigs: snapshot.projectPayrollConfigs,
        pettyCashProjects: snapshot.pettyCashProjects, pettyCashIds: [...modalState.pettyCashIds],
        orphanAttendanceKeys: [...selectedOrphanAttendanceKeys()],
        assignAllOrphanAttendance: modalState.includeOrphanAttendance,
        catalog: snapshot.projects, targetProjectId, projectId: modalState.createProjectId,
        projectName: modalState.createName.trim(), positionIds: selectedCatalogIds('positions'),
        leaderIds: selectedCatalogIds('leaders'), leaderRemaps: Object.values(modalState.leaderRemaps),
        leaderCopies: Object.values(modalState.leaderCopies), positionRemaps: currentPositionRemaps(),
        positionCopies: currentPositionCopies(), assignUnpositionedHistory: true
    });
    if (![REPAIR_STATUS.OK, REPAIR_STATUS.NO_OP].includes(planned.status)) {
        return { ...dependency, ok: false, reason: planned.reason, conflicts: planned.conflicts || [] };
    }
    return { ...dependency, financialWarnings: planned.financialWarnings || [] };
}
function checkSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5 12 4 4 10-10"></path></svg>';
}

function choiceIcon(value) {
    const common = 'viewBox="0 0 24 24" aria-hidden="true" focusable="false"';
    if (value === 'create') {
        return '<svg ' + common + '><path d="M4 20V7l8-4 8 4v13"></path><path d="M12 9v6M9 12h6"></path></svg>';
    }
    if (value === 'later') {
        return '<svg ' + common + '><circle cx="12" cy="12" r="8"></circle><path d="M12 8v5l3 2"></path></svg>';
    }
    return '<svg ' + common + '><path d="M4 20V7l8-4 8 4v13"></path><path d="M8 20v-5h8v5"></path></svg>';
}


function duplicateLabel(candidate) {
    return '#' + (candidate.number || '—') + ' ' + (candidate.name || 'Empleado sin nombre');
}
function renderDuplicateHint(row) {
    const candidate = row.duplicateCandidates?.[0];
    if (!candidate) return '';
    const project = snapshot.projects.find(item => String(item.id) === String(candidate.projectId || ''));
    const more = row.duplicateCandidates.length > 1 ? ' (y ' + (row.duplicateCandidates.length - 1) + ' más)' : '';
    return '<span class="r07-recon-duplicate" role="note">'
        + '<span>' + (candidate.strength === 'exact' ? 'Posible duplicado de ' : 'Quizá es ') + '<strong>' + escapeHTML(duplicateLabel(candidate)) + '</strong>'
        + (project ? ' en ' + escapeHTML(project.name || project.id) : '') + escapeHTML(more)
        + ' · ' + escapeHTML(candidate.reason) + ' · ' + candidate.attendanceCount + ' asistencia(s)</span>'
        + '<button type="button" class="r07-recon-link-button" data-r07-action="merge-duplicate" data-employee-id="' + escapeHTML(row.id)
        + '" data-master-id="' + escapeHTML(candidate.id) + '">Fusionar con ' + escapeHTML('#' + (candidate.number || '—')) + '</button></span>';
}
function exactDuplicatePairs() {
    return snapshot.employeeRows
        .filter(row => row.duplicateCandidates?.length === 1 && row.duplicateCandidates[0].strength === 'exact')
        .map(row => ({ dupId: row.id, masterId: row.duplicateCandidates[0].id }));
}
function renderDuplicateTools() {
    const pending = modalState.pendingMerge;
    if (pending?.length) {
        const lines = pending.map(pair => {
            const row = snapshot.employeeRows.find(item => item.id === pair.dupId);
            const master = row?.duplicateCandidates?.find(candidate => candidate.id === pair.masterId);
            return '<li><strong>' + escapeHTML('#' + (row?.employee?.number || '—') + ' ' + (row?.employee?.name || '')) + '</strong> → '
                + escapeHTML(master ? duplicateLabel(master) : pair.masterId) + '</li>';
        }).join('');
        return '<div class="r07-recon-merge-confirm" role="alertdialog" aria-label="Confirmar fusión">'
            + '<p><strong>Fusionar ' + pending.length + ' empleado(s) duplicado(s)</strong></p>'
            + '<ul>' + lines + '</ul>'
            + '<p class="r07-recon-hint">La asistencia, los préstamos, los abonos y los puestos pasan al empleado que ya está en la obra; '
            + 'se conserva su ficha y la copia se elimina. Esto no se puede deshacer: descarga un respaldo antes si tienes dudas.</p>'
            + '<div class="r07-recon-merge-actions"><button type="button" class="btn-secondary" data-r07-action="cancel-merge">Cancelar</button>'
            + '<button type="button" class="btn-primary" data-r07-action="confirm-merge"' + (modalState.busy ? ' disabled' : '') + '>Confirmar fusión</button></div></div>';
    }
    const exact = exactDuplicatePairs();
    const total = snapshot.employeeRows.filter(row => row.duplicateCandidates?.length).length;
    if (!total) return '';
    return '<div class="r07-recon-duplicates-note"><p>' + total + ' empleado(s) pendiente(s) parecen duplicados de alguien que ya está en una obra. '
        + 'Revísalos antes de asignarlos para no tener la misma persona dos veces.</p>'
        + (exact.length ? '<button type="button" class="btn-secondary" data-r07-action="merge-all-duplicates">Fusionar ' + exact.length + ' con el mismo nombre</button>' : '')
        + '</div>';
}
async function applyDuplicateMerges() {
    const pairs = modalState.pendingMerge || [];
    if (!pairs.length || modalState.busy) return;
    const startedFromModal = activeModal;
    const originalModalState = modalState;
    modalState.busy = true;
    rerenderModal();
    let merged = 0;
    try {
        // Servicio único de duplicados: lápida con mergedIntoId en la nube y
        // limpieza de la copia en el dispositivo (no un borrado directo).
        const duplicates = await import('../employees/EmployeeDuplicateService.js');
        for (const { dupId, masterId } of pairs) {
            const hasBoth = state.employees.some(employee => employee.id === dupId) && state.employees.some(employee => employee.id === masterId);
            if (!hasBoth) continue;
            if (duplicates.mergeDuplicateEmployees({ masterId, duplicateIds: [dupId] }).merged) {
                modalState.selectedIds.delete(dupId);
                merged++;
            }
        }
        if (merged) await duplicates.persistDuplicateResolution();
        if (activeModal === startedFromModal) {
            modalState.message = merged ? merged + ' empleado(s) duplicado(s) fusionado(s).'
                : 'No se fusionó ningún empleado: los datos cambiaron. Revisa de nuevo.';
        }
    } catch (error) {
        console.error('Fusión de duplicados:', error);
        if (activeModal === startedFromModal) modalState.message = 'No se pudo completar la fusión. Revisa la lista antes de continuar.';
    } finally {
        originalModalState.busy = false;
        originalModalState.pendingMerge = null;
    }
    if (activeModal !== startedFromModal) {
        await refreshProjectReconciliationSnapshot();
        window.render?.();
        return;
    }
    resetPositionAuditCache();
    await refreshProjectReconciliationSnapshot();
    for (const id of [...modalState.selectedIds]) if (!snapshot.employeeRows.some(row => row.id === id)) modalState.selectedIds.delete(id);
    rerenderModal();
}

function renderPersonRows(preflight = { ok: false }) {
    if (!snapshot.employeeRows.length) {
        return '<div class="r07-recon-empty">No hay empleados pendientes de asignación.</div>';
    }
    return snapshot.employeeRows.map(row => {
        const employee = row.employee || {};
        const checked = modalState.selectedIds.has(row.id);
        const refs = row.status === CLASSIFICATION.LEGACY_UNSCOPED
            ? 'Sin obra asignada'
            : (row.status === CLASSIFICATION.PENDING
                ? 'Pendiente de asignación'
                : (row.employeeIssue
                    ? 'Obra de origen no disponible'
                    : 'Asistencia vinculada a una obra no disponible'));
        const targetProject = modalState.action === 'map'
            ? snapshot.projects.find(project => String(project?.id || '') === String(modalState.targetProjectId || ''))
            : null;
        const readyTarget = checked && preflight.ok && targetProject
            ? String(targetProject.name || targetProject.id)
            : '';
        const statusText = readyTarget
            ? 'Listo para asignar a ' + readyTarget
            : (row.status === CLASSIFICATION.PENDING || row.status === CLASSIFICATION.LEGACY_UNSCOPED
                ? 'Pendiente'
                : (row.employeeIssue ? 'Obra no disponible' : 'Asistencia pendiente'));
        const statusClass = readyTarget
            ? 'r07-recon-status is-ready'
            : (row.status === CLASSIFICATION.PENDING || row.status === CLASSIFICATION.LEGACY_UNSCOPED
                ? 'r07-recon-status is-pending'
                : (row.employeeIssue ? 'r07-recon-status is-orphan' : 'r07-recon-status'));
        return '<label class="r07-recon-person ' + (checked ? 'is-selected' : '') + '">'
            + '<input class="r07-recon-native-control" type="checkbox" data-r07-select="' + escapeHTML(row.id) + '"' + (checked ? ' checked' : '') + '>'
            + '<span class="r07-recon-check" aria-hidden="true">' + checkSvg() + '</span>'
            + '<span class="r07-recon-person-main"><span class="r07-recon-person-title">'
            + '<strong>' + escapeHTML(employee.number || '—') + '</strong>'
            + '<span>' + escapeHTML(employee.name || 'Empleado sin nombre') + '</span></span>'
            + '<span class="r07-recon-person-meta"><span class="' + statusClass + '">' + escapeHTML(statusText) + '</span>'
            + '<span class="r07-recon-project-ref">' + escapeHTML(refs) + '</span>'
            + (row.attendanceIssueCount ? '<span>' + row.attendanceIssueCount + ' asistencia(s) afectada(s)</span>' : '')
            + '</span>' + renderDuplicateHint(row) + '</span></label>';
    }).join('');
}

function renderChoice(value, title, detail) {
    const checked = modalState.action === value;
    return '<label class="r07-recon-choice ' + (checked ? 'is-selected' : '') + '">'
        + '<input class="r07-recon-native-control" type="radio" name="r07-recon-action" value="' + value + '"' + (checked ? ' checked' : '') + '>'
        + '<span class="r07-recon-choice-icon" aria-hidden="true">' + choiceIcon(value) + '</span>'
        + '<span class="r07-recon-choice-copy"><strong>' + escapeHTML(title) + '</strong><small>' + escapeHTML(detail) + '</small></span></label>';
}
function dependencyConflictText(conflict = {}) {
    const definition = [...(state.positions || []), ...(state.leaders || [])].find(item => item.id === conflict.entityId);
    const name = conflict.entityName || definition?.name || 'La relación';
    const linkedPosition = (state.positions || []).find(item => item.id === conflict.positionId);
    const linkedLeader = (state.leaders || []).find(item => item.id === conflict.leaderId);
    const linkedEmployee = (state.employees || []).find(item => item.id === conflict.employeeId);
    const positionName = linkedPosition?.name || conflict.positionId || 'sin identificar';
    const leaderName = linkedLeader?.name || conflict.leaderId || 'sin identificar';
    const employeeName = linkedEmployee
        ? [linkedEmployee.number, linkedEmployee.name].filter(Boolean).join(' · ')
        : conflict.employeeId || 'sin identificar';
    const messages = {
        CATALOG_POSITION_EMPLOYEE_PROJECT: 'El puesto "' + name + '" también lo usa "' + employeeName + '", fuera de esta selección. Inclúyelo si pertenece a esta obra o crea un puesto nuevo.',
        CATALOG_POSITION_ATTENDANCE_PROJECT: 'El puesto "' + name + '" tiene asistencia en otra obra. Usa un puesto de destino o crea uno nuevo.',
        CATALOG_POSITION_LEADER_PROJECT: 'El puesto "' + name + '" está relacionado con el líder "' + leaderName + '". Inclúyelo si está sin obra o elige otro líder.',
        CATALOG_LEADER_POSITION_PROJECT: 'El líder "' + name + '" también está relacionado con el puesto "' + positionName + '", fuera de esta asignación. Incluye ese puesto si está sin obra o elige otro líder.',
        CATALOG_LEADER_EMPLOYEE_PROJECT: 'El líder "' + name + '" también está relacionado con "' + employeeName + '", fuera de esta asignación. Inclúyelo si pertenece a esta obra o elige otro líder.',
        CATALOG_POSITION_STALE: 'El puesto "' + name + '" ya cambió de obra. Revisa su asignación.',
        CATALOG_LEADER_STALE: 'El líder "' + name + '" ya cambió de obra. Revisa su asignación.',
        POSITION_PROJECT_CONFLICT: 'El puesto "' + name + '" pertenece a otra obra.',
        SHARED_POSITION_CONFLICT: 'El puesto "' + name + '" también lo usan personas de otra obra y no puede moverse automáticamente.',
        UNRESOLVED_POSITION_OWNERSHIP: 'El puesto "' + name + '" todavía no tiene una obra válida asignada.',
        MISSING_POSITION_DEFINITION: 'No se encontró la definición del puesto "' + name + '".',
        POSITION_SPECIAL_SETTING_CONFLICT: 'Un empleado tiene sueldos o jornadas especiales distintos en puestos que intentas unir. Selecciona puestos destino distintos para conservar ambos valores.',
        LEADER_PROJECT_CONFLICT: 'El líder "' + name + '" pertenece a otra obra.',
        SHARED_LEADER_CONFLICT: 'El líder "' + name + '" también está relacionado con personas de otra obra y no puede moverse automáticamente.',
        UNRESOLVED_LEADER_OWNERSHIP: 'El líder "' + name + '" todavía no tiene una obra válida asignada.',
        MISSING_LEADER_DEFINITION: 'No se encontró la definición del líder "' + name + '".'
    };
    return messages[conflict.kind] || conflict.message || 'Revisa "' + name + '" antes de continuar.';
}

/** Only offer explicit inclusion of a pending relation; valid foreign ownership
 * remains protected by both this UI guard and the durable repair planner. */
function linkedConflictChoice(conflict = {}) {
    const kinds = {
        CATALOG_LEADER_POSITION_PROJECT: ['positions', conflict.positionId, 'puesto'],
        CATALOG_POSITION_LEADER_PROJECT: ['leaders', conflict.leaderId, 'líder'],
        CATALOG_POSITION_EMPLOYEE_PROJECT: ['employees', conflict.employeeId, 'empleado'],
        CATALOG_LEADER_EMPLOYEE_PROJECT: ['employees', conflict.employeeId, 'empleado']
    };
    const choice = kinds[conflict.kind];
    if (!choice) return null;
    const [collection, rawId, label] = choice;
    const id = String(rawId ?? '').trim();
    const record = id && (state[collection] || []).find(item => String(item?.id ?? '').trim() === id);
    // Same trimmed ownership rule as the analysis and the durable planner.
    const owner = String(record?.projectId ?? '').trim();
    if (!record || snapshot.projects.some(project => String(project?.id ?? '').trim() === owner)) return null;
    if (collection === 'employees') {
        // Only rows whose own ownership is pending are sent as repairable employees.
        if (!snapshot.employeeRows.some(row => row.id === id && row.employeeIssue) || modalState.selectedIds.has(id)) return null;
    } else {
        // Offer only definitions that the final apply will actually send.
        const key = collection + ':' + id;
        if (modalState.entitySelectedIds.has(key) || !catalogIssues().some(issue => catalogIssueKey(issue) === key)) return null;
    }
    return { collection, id, label, name: record.name || id };
}

function renderLinkedConflictChoice(conflict) {
    const choice = linkedConflictChoice(conflict);
    if (!choice) return '';
    return '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="include-linked-relation"'
        + ' data-conflict-kind="' + escapeHTML(conflict.kind) + '" data-related-id="' + escapeHTML(choice.id) + '">'
        + escapeHTML('Incluir ' + choice.label + ' "' + choice.name + '"') + '</button>';
}

function repairFailureText(result) {
    return result.conflicts?.length
        ? result.conflicts.map(dependencyConflictText).join(' ')
        : result.reason || 'No se pudo completar la asignación.';
}

/** F5: accurate non-blocking per-kind label for a detached leader. */
function leaderDetachLabel(d = {}) {
    const name = d.entityName || d.entityId || 'Líder';
    switch (d.kind) {
        case 'MISSING_LEADER_DEFINITION': return name + ' (líder no disponible)';
        case 'UNRESOLVED_LEADER_OWNERSHIP': return name + ' (líder sin obra asignada)';
        case 'INACTIVE_LEADER': return name + ' (líder inactivo)';
        case 'LEADER_PROJECT_CONFLICT':
        default: return name + ' (líder de otra obra)';
    }
}

function renderFinancialWarnings(preflight) {
    const warnings = preflight.financialWarnings || [];
    if (!warnings.length) return '';
    return '<div class="r07-recon-hint" data-r07-financial-warnings role="status">'
        + '<strong>Se conservarán referencias a cierres no disponibles</strong>'
        + '<ul>' + warnings.map(warning => '<li>' + escapeHTML(warning.message) + '</li>').join('') + '</ul></div>';
}

function renderDependencyBlocker(preflight) {
    if (preflight.ok) return '';
    const conflicts = preflight.conflicts?.length ? preflight.conflicts : (preflight.reason ? [{ message: preflight.reason }] : []);
    if (!conflicts.length) return '';
    const rows = conflicts.slice(0, 6).map(conflict =>
        '<li>' + escapeHTML(dependencyConflictText(conflict)) + renderLinkedConflictChoice(conflict) + '</li>'
    ).join('');
    return '<div class="r07-recon-blocker" role="alert">'
        + '<strong>Hay relaciones que deben revisarse antes de mover estas personas.</strong>'
        + '<ul>' + rows + '</ul>'
        + (conflicts.length > 6
            ? '<span>Y ' + (conflicts.length - 6) + ' conflicto(s) adicional(es).</span>'
            : '')
        + '</div>';
}


function findEquivalentDestinationPosition(sourceName, targetPositions) {
    const needle = slugify(sourceName);
    if (!needle) return null;
    return targetPositions.find(position => slugify(position?.name) === needle) || null;
}

/**
 * F6: reuse an already-queued "similar position" copy for the same source
 * position + target + normalized name, so a batch of selected employees creates
 * the destination position exactly once.
 */
function findQueuedSimilarCopy(fromPositionId, name) {
    const normalized = slugify(name);
    if (!normalized) return null;
    for (const item of Object.values(modalState.positionCopies || {})) {
        if (String(item?.fromPositionId || '') !== String(fromPositionId)) continue;
        if (slugify(String(item?.name || '')) !== normalized) continue;
        return item;
    }
    return null;
}

function renderPositionRemapControls(preflight) {
    if (!['map', 'create'].includes(modalState.action)) return renderDependencyBlocker(preflight);
    const targetProjectId = currentTargetProjectId();
    if (!targetProjectId) return renderDependencyBlocker(preflight);
    const needs = selectedPositionRemapNeeds(true);
    if (!needs.length) return renderDependencyBlocker(preflight);
    const targetPositions = targetPositionsForProject(targetProjectId);
    const targetProject = snapshot.projects.find(p => String(p?.id || '') === String(targetProjectId));
    const targetName = targetProject?.name || (modalState.action === 'create' ? modalState.createName.trim() : targetProjectId);
    const remainingConflicts = (preflight.conflicts || []).filter(conflict => !POSITION_DEPENDENCY_KINDS.has(conflict.kind));
    const groups = new Map();
    for (const need of needs) {
        const key = String(need.fromPositionId);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(need);
    }
    let html = '<section class="r07-position-remap" aria-labelledby="r07-position-remap-title">'
        + '<div class="r07-position-remap-head"><div><strong id="r07-position-remap-title">Resuelve los puestos</strong>'
        + '<span>Una decisión por puesto se aplicará a todas las personas seleccionadas que lo usan.</span></div>'
        + '<span class="r07-position-remap-project">' + escapeHTML(targetName) + '</span></div>';
    html += [...groups].map(([fromPositionId, members], index) => {
        const first = members[0];
        const selected = modalState.positionRemaps[positionRemapKey(first.employeeId, fromPositionId)] || {};
        const copyEntry = modalState.positionCopies[positionRemapKey(first.employeeId, fromPositionId)] || null;
        const assigned = modalState.entitySelectedIds.has('positions:' + fromPositionId);
        const sourceUnscoped = first.fromPosition && !snapshot.projects.some(project => project.id === first.fromPosition.projectId);
        const sourceName = first.fromPosition?.name || 'Puesto no disponible';
        const equivalent = findEquivalentDestinationPosition(sourceName, targetPositions);
        const options = targetPositions.map(position =>
            '<option value="' + escapeHTML(position.id) + '"'
            + (String(selected.toPositionId || '') === String(position.id) ? ' selected' : '') + '>'
            + escapeHTML(position.name || position.id) + '</option>'
        ).join('');
        const totalDays = members.reduce((sum, item) => sum + (item.audit?.count || 0), 0);
        const totalHours = members.reduce((sum, item) => sum + (item.audit?.totalHours || 0), 0);
        const impact = totalDays ? totalDays + ' días · ' + totalHours + 'h' : 'Sin días registrados con este puesto';
        const selectId = 'r07-remap-target-' + index;
        let similarAction = '';
        if (copyEntry) {
            similarAction = '<span class="r07-position-similar-note is-queued">Se creará el puesto "'
                + escapeHTML(copyEntry.name || copyEntry.newPositionId) + '" en esta obra.</span>';
        } else if (equivalent) {
            similarAction = '<span class="r07-position-similar-note">Ya existe un puesto equivalente: <strong>'
                + escapeHTML(equivalent.name || equivalent.id) + '</strong>.</span>'
                + '<button type="button" class="btn-secondary r07-recon-note-action"'
                + ' data-r07-action="use-equivalent-position" data-from-position-id="' + escapeHTML(fromPositionId) + '"'
                + ' data-to-position-id="' + escapeHTML(equivalent.id) + '">Usar este puesto</button>';
        } else {
            similarAction = '<button type="button" class="btn-secondary r07-recon-note-action"'
                + ' data-r07-action="create-similar-position" data-from-position-id="' + escapeHTML(fromPositionId)
                + '">Crear puesto</button>';
        }
        if (equivalent && !copyEntry) {
            similarAction += '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="create-similar-position" data-from-position-id="'
                + escapeHTML(fromPositionId) + '">Crear puesto</button>';
        }
        if (copyEntry) {
            similarAction += '<div class="r07-recon-control"><label for="r07-copy-name-' + index + '">Nombre del nuevo puesto</label>'
                + '<input id="r07-copy-name-' + index + '" type="text" maxlength="100" data-r07-position-name="' + escapeHTML(fromPositionId)
                + '" value="' + escapeHTML(copyEntry.name) + '"></div>';
        }
        return '<div class="r07-position-remap-card">'
            + '<div class="r07-position-remap-person"><strong>' + escapeHTML(sourceName) + '</strong>'
            + '<span>' + members.length + (members.length === 1 ? ' empleado' : ' empleados') + '</span>'
            + ((assigned || selected.toPositionId) ? '<span class="r07-wizard-resolved" role="img" aria-label="Resuelto">' + checkSvg() + '</span>' : '') + '</div>'
            + (sourceUnscoped ? '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="assign-source-position" data-from-position-id="' + escapeHTML(fromPositionId) + '" aria-pressed="' + assigned + '">' + (assigned ? 'Asignado a esta obra' : 'Asignar a esta obra') + '</button>' : '')
            + '<div class="r07-recon-control"><label for="' + selectId + '">Puesto en la obra destino</label>'
            + '<select id="' + selectId + '" data-r07-position-target data-from-position-id="' + escapeHTML(fromPositionId) + '"'
            + (targetPositions.length ? '' : ' disabled') + '>'
            + '<option value="">Selecciona un puesto</option>' + options + '</select></div>'
            + '<div class="r07-position-remap-similar">' + similarAction + '</div>'
            + '<div class="r07-position-remap-impact is-preserved"><strong>Asistencia</strong><span>' + escapeHTML(impact) + '</span>'
            + '<small>Se conservan horas y sueldos especiales de cada empleado.</small></div>'
            + '</div>';
    }).join('');
    html += '</section>';
    if (remainingConflicts.length) html += renderDependencyBlocker({ ok: false, conflicts: remainingConflicts });
    return html;
}

function renderPreflightSummary(preflight) {
    const hasTarget = modalState.action === 'map'
        ? !!modalState.targetProjectId
        : (modalState.action === 'create' && !!modalState.createName.trim());
    if (!['map', 'create'].includes(modalState.action) || !hasTarget) return '';

    const targetProjectId = currentTargetProjectId();
    const targetProject = snapshot.projects.find(p => String(p?.id || '') === String(targetProjectId));
    const targetName = targetProject?.name
        || (modalState.action === 'create' ? modalState.createName.trim() : targetProjectId);

    // Chosen (existing destination) or created (similar) positions.
    const copies = currentPositionCopies();
    const remaps = currentPositionRemaps();
    const positionById = new Map((state.positions || []).map(p => [String(p?.id), p]));
    const positionLines = [];
    const seenCopyIds = new Set();
    for (const copy of copies) {
        // F6: same destination id reused across employees is reported once.
        if (seenCopyIds.has(copy.newPositionId)) continue;
        seenCopyIds.add(copy.newPositionId);
        positionLines.push('Se creará "' + (copy.name || copy.newPositionId) + '"');
    }
    for (const remap of remaps) {
        const isCopy = copies.some(c => c.newPositionId === remap.toPositionId);
        if (isCopy) continue;
        const existing = positionById.get(String(remap.toPositionId));
        positionLines.push(existing?.name || remap.toPositionId);
    }

    const selected = selectedRows();
    const employeeOwnershipRows = selected.filter(row => row.employeeIssue);
    const orphanAttendance = selected.flatMap(row => row.attendanceIssues || []);
    const catalogProjectNames = new Map(snapshot.projects.map(project => [
        String(project?.id || ''),
        project?.name || project?.id || 'obra sin nombre'
    ]));
    const selectedIds = new Set(selected.map(row => String(row.id || '')));
    const attendanceEntries = Array.isArray(state.attendance)
        ? state.attendance.map((record, index) => [record?.key || `index:${index}`, record])
        : Object.entries(state.attendance || {});
    const preservedValidOtherProjectAttendance = attendanceEntries
        .filter(([, record]) => {
            const employeeId = String(record?.employeeId || '');
            const projectId = String(record?.projectId || '').trim();
            return selectedIds.has(employeeId)
                && projectId
                && projectId !== String(targetProjectId)
                && catalogProjectNames.has(projectId);
        })
        .map(([recordKey, record]) => ({ recordKey, record }));

    const detached = (preflight?.dependencySummary?.detachedLeaders) || [];

    const updateItems = [];
    if (employeeOwnershipRows.length) {
        updateItems.push(
            employeeOwnershipRows.length + ' empleado' + (employeeOwnershipRows.length === 1 ? '' : 's')
            + ' sin obra válida se asociará' + (employeeOwnershipRows.length === 1 ? '' : 'n')
            + ' a ' + targetName + '.'
        );
    }
    if (orphanAttendance.length) {
        updateItems.push(
            orphanAttendance.length + ' asistencia' + (orphanAttendance.length === 1 ? '' : 's')
            + ' huérfana' + (orphanAttendance.length === 1 ? '' : 's')
            + ' se asociará' + (orphanAttendance.length === 1 ? '' : 'n') + ' a ' + targetName + '.'
        );
    }
    if (positionLines.length) {
        updateItems.push('Puesto: ' + [...new Set(positionLines)].join(', ') + '.');
    }
    for (const collection of ['leaders', 'positions']) {
        const names = (state[collection] || []).filter(item => modalState.entitySelectedIds.has(collection + ':' + item.id))
            .map(item => item.name || 'Sin nombre');
        if (names.length) updateItems.push((collection === 'leaders' ? 'Líderes' : 'Puestos') + ' que se asignarán: ' + names.join(', ') + '.');
    }
    for (const remap of Object.values(modalState.leaderRemaps)) {
        const source = (state.leaders || []).find(item => item.id === remap.fromLeaderId);
        const target = (state.leaders || []).find(item => item.id === remap.toLeaderId);
        const copy = modalState.leaderCopies[remap.fromLeaderId];
        updateItems.push('Líder: ' + (source?.name || 'Sin nombre') + ' → ' + (copy?.name || target?.name || 'Sin nombre') + (copy ? ' (nuevo).' : '.'));
    }
    const unpositionedDays = attendanceEntries.filter(([, record]) =>
        employeeOwnershipRows.some(row => String(row.id) === String(record?.employeeId))
        && record?.present === true && record?.deletedAt == null && !record?.selectedPosition
        && (!record?.projectId || !catalogProjectNames.has(String(record.projectId))
            || String(record.projectId) === String(targetProjectId))
    ).length;
    if (unpositionedDays) {
        updateItems.push(unpositionedDays + ' día(s) sin puesto explícito se asignarán al primer puesto resultante de cada empleado; se conservarán sus horas.');
    }
    const keepItems = [
        'Identidad y datos propios de cada empleado (número, nombre y salarios).',
        'Los préstamos se conservan intactos.'
    ];
    if (preservedValidOtherProjectAttendance.length) {
        keepItems.push(
            preservedValidOtherProjectAttendance.length + ' asistencia'
            + (preservedValidOtherProjectAttendance.length === 1 ? '' : 's')
            + ' válida' + (preservedValidOtherProjectAttendance.length === 1 ? '' : 's')
            + ' en otras obras se conservará' + (preservedValidOtherProjectAttendance.length === 1 ? '' : 'n') + '.'
        );
    }

    let html = '<section class="r07-preflight-summary" aria-label="Resumen antes de confirmar">'
        + '<strong>Resumen antes de confirmar</strong>'
        + '<div class="r07-preflight-destiny"><span>Obra destino</span><strong>' + escapeHTML(targetName) + '</strong></div>'
        + '<div class="r07-preflight-section"><span class="r07-preflight-tag is-update">Se actualizará</span>'
        + '<ul>' + updateItems.map(item => '<li>' + escapeHTML(item) + '</li>').join('') + '</ul></div>'
        + '<div class="r07-preflight-section"><span class="r07-preflight-tag is-keep">Se conservará</span>'
        + '<ul>' + keepItems.map(item => '<li>' + escapeHTML(item) + '</li>').join('') + '</ul></div>';
    if (detached.length) {
        const detachItems = detached.map(leaderDetachLabel);
        html += '<div class="r07-preflight-section"><span class="r07-preflight-tag is-detach">Se desvinculará</span>'
            + '<ul>' + detachItems.map(item => '<li>' + escapeHTML(item) + '</li>').join('') + '</ul></div>';
    }
    html += '</section>';
    return html;
}

function selectedOrphanAttendanceKeys() {
    return modalState.includeOrphanAttendance ? snapshot.orphanAttendanceKeys : [];
}

function canApply(preflight) {
    if (modalState.busy || (!modalState.selectedIds.size && !modalState.entitySelectedIds.size && !modalState.pettyCashIds.size && !modalState.recoverFinancial && !selectedOrphanAttendanceKeys().length) || !modalState.action) return false;
    if (modalState.action === 'map' && !modalState.targetProjectId) return false;
    if (modalState.action === 'create' && !modalState.createName.trim()) return false;
    if (modalState.action === 'create' && duplicateCreateProject()) return false;
    if (['map', 'create'].includes(modalState.action) && !preflight.ok) return false;
    if (modalState.action === 'later' && selectedRows().some(row => !row.employeeIssue)) return false;
    return true;
}

function resolutionHint(preflight) {
    if (modalState.busy) return 'Guardando cambios…';
    if (modalState.selectedIds.size === 0) return 'Selecciona al menos una persona.';
    if (!modalState.action) return 'Elige cómo resolver la selección.';
    if (modalState.action === 'map' && !modalState.targetProjectId) return 'Selecciona una obra de destino.';
    if (modalState.action === 'create' && !modalState.createName.trim()) return 'Escribe un nombre para la nueva obra.';
    const duplicate = duplicateCreateProject();
    if (modalState.action === 'create' && duplicate) return 'Ya existe una obra con ese nombre. Elige otro nombre o asígnala a la obra existente.';
    if (['map', 'create'].includes(modalState.action) && !preflight.ok) return 'Revisa las relaciones indicadas antes de aplicar.';
    if (modalState.action === 'later' && selectedRows().some(row => !row.employeeIssue)) {
        return 'Desmarca las incidencias que solo afectan asistencia.';
    }
    return '';
}

function primaryActionLabel() {
    if (modalState.busy) return 'Aplicando…';
    if (modalState.action === 'map') return 'Asignar a obra';
    if (modalState.action === 'create') return 'Crear y asignar';
    if (modalState.action === 'later') return 'Dejar pendiente';
    return 'Aplicar selección';
}

function renderActionControl(preflight) {
    if (modalState.action === 'map') {
        const options = snapshot.activeProjects.map(project =>
            '<option value="' + escapeHTML(project.id) + '"'
            + (project.id === modalState.targetProjectId ? ' selected' : '') + '>'
            + escapeHTML(project.name || project.id) + '</option>'
        ).join('');
        return '<div class="r07-recon-control"><label for="r07-target-project">Obra de destino</label>'
            + '<select id="r07-target-project" data-r07-control="target-project">'
            + '<option value="">Selecciona una obra activa</option>' + options + '</select></div>'
            ;
    }
    if (modalState.action === 'create') {
        const duplicate = duplicateCreateProject();
        const errorText = duplicate
            ? 'Ya existe una obra llamada "' + (duplicate.name || 'sin nombre') + '". Elige otro nombre o usa la obra existente.'
            : '';
        return '<div class="r07-recon-control"><label for="r07-create-project-name">Nombre de la nueva obra</label>'
            + '<input id="r07-create-project-name" type="text" data-r07-control="create-name" maxlength="80" autocomplete="off"'
            + ' aria-describedby="r07-create-project-help r07-create-project-error"'
            + (duplicate ? ' aria-invalid="true"' : '')
            + ' value="' + escapeHTML(modalState.createName) + '" placeholder="Ej. Torre Norte">'
            + '<small id="r07-create-project-help">Se creará una única obra nueva, sin duplicados.</small>'
            + '<small id="r07-create-project-error" class="r07-recon-inline-error" role="status"'
            + (duplicate ? '' : ' hidden') + '>' + escapeHTML(errorText) + '</small></div>'
            ;
    }
    if (modalState.action === 'later' && selectedRows().some(row => !row.employeeIssue)) {
        return '<div class="r07-recon-blocker" role="alert">'
            + '<strong>Esta selección contiene una persona cuya obra ya es válida.</strong>'
            + '<span>Solo su asistencia necesita revisión. Elige una obra o desmarca esa persona para evitar pausarla.</span>'
            + '</div>';
    }
    return '';
}

function renderPersonnelManagementLink() {
    const rows = selectedRows();
    if (rows.length !== 1) return '';
    const employee = rows[0]?.employee || {};
    return '<aside class="r07-recon-personnel-link">'
        + '<span><strong>¿Necesitas desactivar o eliminar a ' + escapeHTML(employee.name || 'esta persona') + '?</strong>'
        + '<small>Hazlo desde Personal. SA conservará allí las salvaguardas de historial, antigüedad y préstamos antes de permitir un borrado.</small></span>'
        + '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="manage-person">Gestionar en Personal</button>'
        + '</aside>';
}

function otherIssueLabel(issue = {}) {
    const record = issue.record || {};
    const name = record.name || record.number || 'Registro sin nombre';
    const type = issue.collection === 'positions'
        ? 'Puesto'
        : (issue.collection === 'leaders'
            ? 'Líder'
            : (issue.collection === 'attendance' ? 'Asistencia' : 'Registro'));
    return type + ': ' + name;
}

function renderOtherIssuesNote() {
    const remainingIssues = snapshot.otherIssues.filter(issue => !['positions', 'leaders'].includes(issue.collection));
    if (!remainingIssues.length) return '';
    const rows = remainingIssues.slice(0, 4).map(issue =>
        '<li>' + escapeHTML(otherIssueLabel(issue)) + '</li>'
    ).join('');
    const remaining = remainingIssues.length - Math.min(remainingIssues.length, 4);
    return '<section class="r07-recon-note r07-recon-other-issues">'
        + '<strong>' + remainingIssues.length + ' ' + (remainingIssues.length === 1 ? 'registro adicional requiere revisión' : 'registros adicionales requieren revisión') + '</strong>'
        + '<span>No se modificarán automáticamente. Revisa su obra antes de continuar con esos registros.</span>'
        + '<ul class="r07-recon-note-list">' + rows
        + (remaining > 0 ? '<li>Y ' + remaining + ' más</li>' : '') + '</ul>'
        + '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="review-other-issues">Revisar</button>'
        + '</section>';
}

function catalogIssues() {
    return snapshot.otherIssues.filter(issue => ['positions', 'leaders'].includes(issue.collection));
}

function catalogIssueKey(issue) {
    return issue.collection + ':' + String(issue.record?.id || issue.recordKey || '');
}

function renderCatalogIssues(collection = 'positions') {
    const used = new Set(selectedPositionRemapNeeds(true).map(item => item.fromPositionId));
    const issues = catalogIssues().filter(issue => issue.collection === collection
        && !(collection === 'positions' && used.has(String(issue.record?.id))));
    if (!issues.length) return '';
    return '<section class="r07-recon-section"><h3>Otros puestos sin obra</h3>'
        + '<p class="r07-recon-hint">Puedes incluirlos en esta asignación.</p>'
        + issues.map(issue => {
            const key = catalogIssueKey(issue);
            const checked = modalState.entitySelectedIds.has(key);
            return '<label class="r07-recon-choice ' + (checked ? 'is-selected' : '') + '">'
                + '<input type="checkbox" data-r07-entity-select="' + escapeHTML(key) + '"' + (checked ? ' checked' : '') + '>'
                + '<span class="r07-recon-choice-copy"><strong>' + escapeHTML(otherIssueLabel(issue)) + '</strong>'
                + '<small>' + (checked ? 'Se asignará a esta obra' : 'Sin obra válida') + '</small></span></label>';
        }).join('') + '</section>';
}

function leaderNeeds() {
    const ids = new Set();
    for (const employee of selectedEmployeesNeedingOwnershipRepair()) {
        if (employee.leaderId) ids.add(String(employee.leaderId));
        for (const id of [...(employee.positions || []), employee.positionId].filter(Boolean)) {
            const position = (state.positions || []).find(item => String(item.id) === String(id));
            if (position?.leaderId) ids.add(String(position.leaderId));
        }
    }
    const target = currentTargetProjectId();
    return (state.leaders || []).filter(leader => String(leader.projectId || '') !== target
        && (ids.has(String(leader.id)) || catalogIssues().some(issue => issue.collection === 'leaders'
            && String(issue.record?.id) === String(leader.id))))
        .map(leader => ({ leader, required: ids.has(String(leader.id)) }));
}

function pruneUnusedLeaderChoices() {
    const needed = new Set(leaderNeeds().filter(item => item.required).map(item => String(item.leader.id)));
    const positions = new Set([...selectedCatalogIds('positions'), ...currentPositionCopies().map(copy => copy.fromPositionId)]);
    for (const position of state.positions || []) {
        if (positions.has(String(position.id)) && position.leaderId) needed.add(String(position.leaderId));
    }
    for (const id of Object.keys(modalState.leaderRemaps)) {
        if (!needed.has(id)) {
            delete modalState.leaderRemaps[id];
            delete modalState.leaderCopies[id];
        }
    }
}

function leaderResolved(id) {
    return modalState.entitySelectedIds.has('leaders:' + id) || !!modalState.leaderRemaps[id]?.toLeaderId;
}

function hasUnresolvedRequiredLeaders() {
    return leaderNeeds().some(({ leader, required }) => required && !leaderResolved(leader.id));
}

function renderLeaderChoices() {
    const needs = leaderNeeds();
    if (!needs.length) return '<div class="r07-recon-empty">Los líderes ya están listos.</div>';
    const destinations = (state.leaders || []).filter(leader => leader.active !== false
        && String(leader.projectId || '') === currentTargetProjectId());
    return needs.map(({ leader, required }, index) => {
        const assigned = modalState.entitySelectedIds.has('leaders:' + leader.id);
        const chosen = modalState.leaderRemaps[leader.id]?.toLeaderId || '';
        const copy = modalState.leaderCopies[leader.id];
        const unscoped = !snapshot.projects.some(project => project.id === leader.projectId);
        return '<section class="r07-position-remap-card">'
            + '<div class="r07-position-remap-person"><strong>' + escapeHTML(leader.name || 'Líder sin nombre') + '</strong>'
            + '<span>' + (required ? 'Relacionado con los empleados seleccionados' : 'Sin obra · inclusión opcional') + '</span>'
            + (leaderResolved(leader.id) ? '<span class="r07-wizard-resolved" role="img" aria-label="Resuelto">' + checkSvg() + '</span>' : '') + '</div>'
            + (unscoped ? '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="assign-source-leader" data-leader-id="' + escapeHTML(leader.id)
                + '" aria-pressed="' + assigned + '">' + (assigned ? 'Asignado a esta obra' : 'Asignar a esta obra') + '</button>' : '')
            + '<div class="r07-recon-control"><label for="r07-leader-' + index + '">Usar un líder de esta obra</label>'
            + '<select id="r07-leader-' + index + '" data-r07-leader-target="' + escapeHTML(leader.id) + '"><option value="">Selecciona un líder</option>'
            + destinations.map(item => '<option value="' + escapeHTML(item.id) + '"' + (chosen === item.id ? ' selected' : '') + '>' + escapeHTML(item.name) + '</option>').join('')
            + '</select></div>'
            + (copy ? '<div class="r07-recon-control"><label for="r07-new-leader-' + index + '">Nombre del nuevo líder</label><input id="r07-new-leader-' + index
                + '" type="text" maxlength="100" data-r07-leader-name="' + escapeHTML(leader.id) + '" value="' + escapeHTML(copy.name) + '"></div>'
                : '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="create-leader" data-leader-id="' + escapeHTML(leader.id) + '">Crear líder</button>')
            + '</section>';
    }).join('');
}

const WIZARD_STEPS = ['Obra', 'Datos', 'Líderes', 'Puestos', 'Resumen'];

function wizardHint(preflight) {
    if (modalState.busy) return 'Guardando cambios…';
    if (modalState.step === 0) {
        if (!modalState.action) return 'Elige una obra existente o crea una nueva.';
        if (modalState.action === 'map' && !modalState.targetProjectId) return 'Selecciona una obra.';
        if (modalState.action === 'create' && !modalState.createName.trim()) return 'Escribe el nombre de la obra.';
        if (modalState.action === 'create' && duplicateCreateProject()) return 'Ya existe una obra con ese nombre.';
        return '';
    }

    // Later steps can add people (explicit linked inclusion), so keep the gate after step 2.
    if (modalState.step >= 2 && hasUnresolvedRequiredLeaders()) return 'Resuelve los líderes relacionados para continuar.';
    if (Object.values(modalState.leaderCopies).some(copy => !copy.name.trim())) return 'Escribe el nombre del nuevo líder.';
    if (modalState.step >= 3 && currentPositionCopies().some(copy => !copy.name.trim())) return 'Escribe el nombre del nuevo puesto.';
    if (modalState.step >= 3 && !preflight.ok) return preflight.conflicts?.length
        ? 'Revisa las relaciones indicadas para continuar.'
        : preflight.reason || 'Revisa las relaciones pendientes para continuar.';
    if (modalState.step === 4 && !canApply(preflight)) return 'Selecciona personas, puestos, líderes o cajas para asignar.';
    return '';
}

function quickAssignAll() {
    if (modalState.busy || modalState.step !== 0 || wizardHint(currentPreflight())) return;
    modalState.selectedIds = new Set(snapshot.employeeRows.map(row => row.id));
    modalState.entitySelectedIds = new Set(catalogIssues().map(catalogIssueKey));
    modalState.pettyCashIds = new Set(snapshot.pettyCashRows.map(record => record.id));
    modalState.recoverFinancial = hasFinancialRecoveryData();
    modalState.includeOrphanAttendance = snapshot.orphanAttendanceKeys.length > 0;
    modalState.positionRemaps = {};
    modalState.positionCopies = {};
    modalState.leaderRemaps = {};
    modalState.leaderCopies = {};
    // Preview every relationship before allowing the final confirmation.
    modalState.step = 4;
    const preflight = currentPreflight();
    const unresolvedLeaders = leaderNeeds().some(({ leader, required }) => required && !leaderResolved(leader.id));
    if (!preflight.ok || unresolvedLeaders) {
        modalState.step = unresolvedLeaders ? 2 : 3;
        modalState.message = 'Hay relaciones que necesitan una elección. Revisa las indicadas para continuar.';
    } else {
        modalState.message = '';
    }
    rerenderModal();
    activeModal?.element?.querySelector('#r07-wizard-title')?.focus();
}

function changeWizardStep(direction) {
    if (modalState.busy || (direction > 0 && wizardHint(currentPreflight()))) return;
    let next = modalState.step + direction;
    while (next > 0 && next < 4 && (
        (next === 1 && !snapshot.employeeRows.length && !snapshot.pettyCashRows.length && !hasFinancialRecoveryData())
        || (next === 2 && !leaderNeeds().length)
        || (next === 3 && !selectedPositionRemapNeeds(true).length
            && !catalogIssues().some(issue => issue.collection === 'positions'))
    )) next += direction;
    modalState.step = Math.max(0, Math.min(4, next));
    modalState.message = '';
    const shell = activeModal?.element?.querySelector('.modal-container');
    const from = shell?.getBoundingClientRect();
    rerenderModal();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (shell?.animate && from && !reduced) {
        const to = shell.getBoundingClientRect();
        shell.animate([{ height: from.height + 'px' }, { height: to.height + 'px' }],
            { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    const body = activeModal?.element?.querySelector('.modal-body');
    const content = body?.querySelector('.r07-wizard-content');
    if (content) content.scrollTop = 0;
    activeModal?.element?.querySelector('#r07-wizard-title')?.focus();
}

function financialReviewFor(selection) {
    const employee = (state.employees || []).find(item => String(item.id) === selection?.employeeId);
    if (snapshot.diagnosticReadErrors.includes('payrollClosures')) return { employee, ok: false, reason: 'No se pudieron leer los cierres. Reintenta la revisión antes de asignar el plan.' };
    return { employee, ...reviewFinancialPlanRepair(employee, selection?.kind, selection?.planId, snapshot.projects, snapshot.payrollClosures) };
}
function paymentEmployee(row) {
    return (state.employees || []).find(e => row?.paymentEmployeeId && String(e.id) === row.paymentEmployeeId);
}

function renderPaymentReview(row) {
    const employee = paymentEmployee(row);
    if (!employee) return '';
    const project = snapshot.projects.find(p => p.id === employee.projectId);
    const batch = row.batchReview;
    const batchHint = batch ? '<p class="r07-recon-hint">Lote de nómina · ' + batch.count
        + (batch.expected == null ? '' : ' de ' + batch.expected) + ' abonos · Sin obra válida: ' + batch.unassigned
        + '. ' + escapeHTML(batch.problem || (batch.amountEvidence === 'loan'
            ? 'La cantidad y los importes por préstamo coinciden.'
            : batch.amountEvidence === 'employee'
                ? 'Los importes por empleado coinciden; el desglose por préstamo es limitado.'
                : 'El total coincide; no hay un desglose histórico suficiente para verificar importes individuales.'))
        + (batch.projectId && batch.projectId !== employee.projectId
            ? ' Hay referencias a una obra distinta de la ficha actual. Revisa el cierre original.' : '')
        + '</p>' : '';
    const canOpen = project && peekEntityScope().projectId === project.id && typeof window.openAttendanceEmployeeLoans === 'function';
    return '<p class="r07-recon-hint">Abono ' + escapeHTML(row.paymentAmount || 'sin importe')
        + (row.paymentPeriod ? ' · ' + escapeHTML(row.paymentPeriod) : '')
        + (row.paymentClosureMissing ? ' · Cierre sin verificar en este dispositivo.' : '')
        + ' Compara el abono con la nómina original. No vuelvas a registrarlo.</p>'
        + batchHint
        + (canOpen ? '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="inspect-payment" data-payment-key="'
            + escapeHTML(row.key) + '">Ver préstamos del empleado</button>'
            : '<p>Consulta la ficha en ' + escapeHTML(project?.name || 'la obra del empleado') + ' → Préstamos.</p>');
}

function renderAttendanceReview(preflight) {
    const rows = snapshot.employeeRows.filter(row => row.attendanceIssueCount);
    if (!rows.length) return '';
    const count = rows.reduce((n, row) => n + row.attendanceIssueCount, 0);
    return '<details class="r07-wizard-details" data-r07-attendance-guide><summary>' + count
        + ' asistencias con obra pendiente</summary><p>Elige arriba la obra de destino. Revisa cada persona antes de guardar. Si los días corresponden a obras distintas, deja el caso pendiente.</p>'
        + rows.map(row => '<div class="r07-recon-fieldset"><strong>'
            + escapeHTML([row.employee.number, row.employee.name].filter(Boolean).join(' · ')) + '</strong>'
            + (row.employeeIssue ? '<p>También se revisará la asignación del empleado.</p>' : '')
            + '<ul>' + row.attendanceIssues.map(({record}) => '<li>'
                + escapeHTML(String(record?.date || 'Fecha sin verificar'))
                + (Number.isFinite(record?.hoursWorked) ? ' · ' + record.hoursWorked + ' h' : '')
                + (Number.isFinite(record?.overtimeHours) && record.overtimeHours > 0 ? ' + ' + record.overtimeHours + ' h extra' : '')
                + '</li>').join('') + '</ul>'
            + '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="review-person" data-person-id="'
            + escapeHTML(row.id) + '"' + (wizardHint(preflight) ? ' disabled' : '') + '>Revisar solo esta persona</button></div>').join('')
        + '</details>';
}

function renderFinancialReviewAction(row) {
    if (row.kind === 'payments') return renderPaymentReview(row);
    if (row.disputed?.length) {
        return '<details class="r07-wizard-details"><summary>Comparar con el cierre anulado</summary>'
            + row.disputed.map(item => '<p>' + escapeHTML(item.period || 'Período sin verificar')
                + ' · Cuota aplicada: ' + escapeHTML(item.amount || 'sin importe')
                + ' · En el cierre: ' + escapeHTML(item.recorded || 'sin coincidencia única') + '</p>').join('')
            + '<p>Comprueba el recibo de nómina. El cierre anulado no demuestra que se cobró la cuota. Evita repetir el cobro o devolver dinero sin verificarlo.</p></details>';
    }
    if (!row.planSelection) return '';
    const review = financialReviewFor(row.planSelection);
    if (review.noOp) return '';
    if (!review.ok) return '<p class="r07-recon-hint">' + escapeHTML(review.reason || 'El vínculo ya está actualizado.') + '</p>';
    return '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="review-plan" data-plan-key="'
        + escapeHTML(row.key) + '">Revisar asignación</button>';
}
function renderFinancialConfirmation() {
    const proposal = modalState.financialReview;
    const review = financialReviewFor(proposal);
    return '<div class="r07-recon-shell r07-wizard" aria-busy="' + modalState.busy + '"><div class="r07-wizard-content">'
        + '<h2 id="r07-wizard-title" tabindex="-1">Asignar plan sin pagos</h2>'
        + '<p>' + escapeHTML(review.employee?.name || 'Empleado') + ' · ' + escapeHTML(review.plan?.name || 'Plan') + '</p>'
        + '<p>Obra destino: <strong>' + escapeHTML(review.target?.name || '') + '</strong></p>'
        + (review.ok ? '<p>' + review.plan.installments.length + ' cuotas · Total ' + escapeHTML(String(review.plan.totalAmount))
            + '</p><p>Se conservan los importes, las fechas y las cuotas. Solo cambia la obra del plan.</p>'
            : '<p role="alert">' + escapeHTML(review.reason) + '</p>')
        + (modalState.message ? '<p role="status">' + escapeHTML(modalState.message) + '</p>' : '')
        + '</div><div class="r07-recon-footer"><button type="button" class="btn-secondary r07-recon-footer-btn" data-r07-action="cancel-plan"'
        + (modalState.busy ? ' disabled' : '') + '>Atrás</button>'
        + '<button type="button" class="btn-secondary r07-recon-footer-btn"'
        + ' data-r07-action="close">Salir por ahora</button>'
        + diagnosticReportButton()
        + '<button type="button" class="btn-primary r07-recon-footer-btn" data-r07-action="apply-plan"'
        + (modalState.busy || !review.ok ? ' disabled' : '') + '>' + (modalState.busy ? 'Guardando…' : 'Confirmar asignación') + '</button></div></div>';
}
async function applyFinancialPlanResolution() {
    if (modalState.busy || !modalState.financialReview) return;
    const financialPlan = { ...modalState.financialReview };
    const startedFromModal = activeModal;
    const originalModalState = modalState;
    modalState.busy = true;
    modalState.message = '';
    rerenderModal();
    try {
        const result = await applyOwnershipRepair({ action: REPAIR_ACTION.MAP_FINANCIAL_PLAN,
            employees: [{ id: financialPlan.employeeId }], financialPlan });
        if (activeModal !== startedFromModal) {
            await refreshProjectReconciliationSnapshot();
            window.render?.();
            window.showNotification?.('La asignación terminó después de salir. Revisa el resultado antes de repetirla.', 'warning');
            return;
        }
        if (![REPAIR_STATUS.OK, REPAIR_STATUS.NO_OP].includes(result.status)) throw new Error(result.reason || 'No se pudo asignar el plan.');
        await refreshProjectReconciliationSnapshot();
        modalState.financialReview = null;
        invalidateAllStats();
        resetPositionAuditCache();
        window.render?.();
        window.showNotification?.(result.cloudQueued === false
            ? 'Plan guardado localmente. Sincronización pendiente.' : 'Obra del plan actualizada.',
            result.cloudQueued === false ? 'warning' : 'success');
    } catch (error) {
        if (activeModal === startedFromModal) modalState.message = error.message || 'No se pudo guardar. Revisa el plan nuevamente.';
    } finally {
        originalModalState.busy = false;
        if (activeModal === startedFromModal) rerenderModal();
    }
}

function diagnosticReportButton() {
    return '<button type="button" class="btn-secondary r07-recon-footer-btn"'
        + ' data-r07-action="share-diagnostics"'
        + ' title="Genera un .log sin nombres, sueldos ni números de empleado">'
        + 'Compartir diagnóstico (.log)</button>';
}

async function shareReconciliationDiagnostic() {
    try {
        // Share only the verified status codes, never the projectId or
        // the source configuration's financial fields.
        const configOriginStatuses = [...modalState.configOriginResults.values()]
            .map(item => item.status);
        const result = await shareProjectDiagnosticLog({ ...snapshot, configOriginStatuses });
        if (result.action === 'downloaded') {
            window.showNotification?.('Diagnóstico .log descargado. Puedes revisarlo y enviarlo a soporte.', 'success');
        } else if (result.action === 'shared') {
            window.showNotification?.('Diagnóstico entregado a la opción de compartir elegida.', 'success');
        }
    } catch (_) {
        window.showNotification?.('No se pudo generar el archivo .log.', 'error');
    }
}

function renderArchiveCasePanel() {
    const pending = snapshot.pendingCases || [];
    const archived = snapshot.archivedCases || [];
    if (!pending.length && !archived.length) return '';
    const items = (rows, action, text) => rows.map(row =>
        '<li class="r07-recon-archive-row"><span><strong>' + escapeHTML(row.label)
        + '</strong><small>' + escapeHTML(row.reason) + '</small></span>'
        + '<button type="button" class="btn-secondary r07-recon-note-action"'
        + ' data-r07-action="' + action + '" data-r07-case-id="' + escapeHTML(row.id) + '">'
        + escapeHTML(text) + '</button></li>').join('');
    // Keep the archive panels independent from <details> used by diagnostics:
    // the financial drill-down structure must remain unchanged.
    return '<section class="r07-wizard-diagnostics" data-r07-conflict-archive>'
        + '<button type="button" class="btn-secondary r07-recon-note-action"'
        + ' data-r07-action="toggle-archive-pending" aria-expanded="' + modalState.showArchivePending + '">'
        + 'Conflictos que puedes archivar (' + pending.length + ')</button>'
        + (modalState.showArchivePending ? '<p>Archivar solo oculta el aviso en este dispositivo y cuenta. '
            + 'No borra cierres, pagos, préstamos ni empleados.</p>'
            + '<ul class="r07-recon-archive-list">' + items(pending, 'archive-case', 'Archivar conflicto')
            + '</ul>' : '')
        + (archived.length ? '<button type="button" class="btn-secondary r07-recon-note-action"'
            + ' data-r07-action="toggle-archive-history" aria-expanded="' + modalState.showArchiveHistory + '">'
            + 'Conflictos archivados (' + archived.length + ')</button>'
            + (modalState.showArchiveHistory ? '<ul class="r07-recon-archive-list">'
                + items(archived, 'restore-case', 'Restaurar') + '</ul>' : '') : '')
        + '</section>';
}

async function changeArchiveCase(caseId, archived) {
    if (modalState.busy) return;
    const cases = archived ? snapshot.pendingCases : snapshot.archivedCases;
    const item = (cases || []).find(row => row.id === caseId);
    if (!item) return;
    modalState.busy = true;
    try {
        await projectConflictArchiveStore.setCase(item, { archived });
        await refreshProjectReconciliationSnapshot();
        modalState.message = archived
            ? 'Conflicto archivado. Los datos originales permanecen intactos.'
            : 'Conflicto restaurado a los pendientes.';
        const ids = new Set(snapshot.employeeRows.map(row => row.id));
        for (const id of [...modalState.selectedIds]) if (!ids.has(id)) modalState.selectedIds.delete(id);
        window.render?.();
    } catch (error) {
        modalState.message = error?.message || 'No se pudo actualizar el archivo.';
    } finally {
        modalState.busy = false;
        rerenderModal();
    }
}

function recoverableHistoricalClosures() {
    const known = new Set(snapshot.projects.map(project => String(project.id)));
    const employees = new Set((state.employees || []).map(person => String(person.id)));
    const recovered = recoveredClosureSources(snapshot.payrollClosures);
    return snapshot.payrollClosures.filter(source => source?.id
        && !known.has(String(source.projectId || ''))
        && source.rows?.length && !recovered.has(String(source.id))
        && source.rows.some(record => record.employeeId && !employees.has(String(record.employeeId))));
}

function hasFinancialRecoveryOutsideHistoricalClosures() {
    const known = new Set(snapshot.projects.map(project => String(project.id)));
    const historical = new Set(recoverableHistoricalClosures().map(item => String(item.id)));
    const recovered = recoveredClosureSources(snapshot.payrollClosures);
    const employeesFinancial = (state.employees || []).some(person =>
        ['loans', 'advances', 'bonuses', 'deductions'].some(kind => (person[kind] || []).some(record =>
            record && (!known.has(String(record.projectId || ''))
                || (record.payments || []).some(payment =>
                    needsPaymentRecovery(payment, known))))));
    const configs = snapshot.projectPayrollConfigs.some(row =>
        !known.has(String(row.projectId || '')) && Object.keys(row).length > 1);
    const closures = snapshot.payrollClosures.some(row =>
        !known.has(String(row.projectId || '')) && row.rows?.length
        && !recovered.has(String(row.id)) && !historical.has(String(row.id)));
    return employeesFinancial || configs || closures;
}

function renderHistoricalTargetSelector() {
    if (!recoverableHistoricalClosures().length || !snapshot.activeProjects.length) return '';
    return '<fieldset class="r07-recon-fieldset" data-r07-historical-recovery-target>'
        + '<legend>Recuperación de cierres con empleados eliminados</legend>'
        + '<label for="r07-historical-target">Obra activa para guardar una copia histórica</label>'
        + '<select id="r07-historical-target" data-r07-control="historical-target-project">'
        + '<option value="">Selecciona una obra</option>'
        + snapshot.activeProjects.map(project =>
            '<option value="' + escapeHTML(project.id) + '"'
            + (modalState.targetProjectId === project.id ? ' selected' : '') + '>'
            + escapeHTML(project.name || project.id) + '</option>').join('')
        + '</select><p>Los cierres originales y sus importes permanecerán intactos. '
        + 'Se solicitará confirmación antes de guardar una copia.</p></fieldset>';
}

function renderHistoricalClosureAction(row) {
    if (row?.kind !== 'closures') return '';
    const source = snapshot.payrollClosures.find(closure => String(closure.id) === String(row.key));
    if (!source?.rows?.length || recoveredClosureSources(snapshot.payrollClosures).has(String(source.id))) return '';
    const known = new Set(snapshot.projects.map(project => String(project.id)));
    if (known.has(String(source.projectId || ''))) return '';
    const currentEmployees = new Set((state.employees || []).map(person => String(person.id)));
    if (!source.rows.some(record => record.employeeId && !currentEmployees.has(String(record.employeeId)))) return '';
    const target = modalState.action === 'map' ? modalState.targetProjectId : '';
    const permitted = !!target && snapshot.activeProjects.some(project => project.id === target);
    return '<button type="button" class="btn-secondary r07-recon-note-action"'
        + ' data-r07-action="recover-historical-closure" data-r07-closure-id="' + escapeHTML(source.id) + '"'
        + (permitted ? '' : ' disabled')
        + '>Recuperar copia histórica en obra seleccionada</button>'
        + (permitted ? '' : '<small>Elige primero una obra activa de destino.</small>');
}

async function recoverHistoricalClosure(closureId) {
    if (modalState.busy || modalState.action !== 'map' || !modalState.targetProjectId) return;
    const target = modalState.targetProjectId;
    const source = snapshot.payrollClosures.find(item => String(item.id) === String(closureId));
    if (!source || !snapshot.activeProjects.some(item => item.id === target)) return;
    const targetName = snapshot.projects.find(item => item.id === target)?.name || target;
    const confirmed = typeof window?.confirm === 'function' && window.confirm(
        'Se guardará una COPIA histórica del cierre en «' + targetName + '». '
        + 'El original, sus importes y sus pagos no se modificarán. '
        + 'No se recrearán empleados eliminados. ¿Continuar?'
    );
    if (!confirmed) return;
    const startedFromModal = activeModal;
    modalState.busy = true;
    modalState.message = '';
    rerenderModal();
    try {
        const result = await saveHistoricalClosureRecovery({ sourceId: closureId, targetProjectId: target });
        await refreshProjectReconciliationSnapshot();
        window.render?.();
        window.showNotification?.(result.created
            ? 'Copia histórica guardada localmente. La sincronización quedó pendiente.'
            : 'Este cierre ya estaba recuperado en esa obra.', result.created ? 'warning' : 'success');
        if (activeModal === startedFromModal) {
            modalState.message = 'Los importes y el cierre original se conservaron. La recuperación histórica no genera nuevos pagos.';
        }
    } catch (error) {
        if (activeModal === startedFromModal) modalState.message = error?.message || 'No se pudo recuperar el cierre histórico.';
        else window.showNotification?.(error?.message || 'Falló la recuperación del cierre histórico.', 'error');
    } finally {
        if (activeModal === startedFromModal) {
            modalState.busy = false;
            rerenderModal();
        }
    }
}

function renderConfigOriginAction(row) {
    if (row.kind !== 'configs') return '';
    // A forged DOM id must never be enough to inspect another record.
    const projectId = String(row.projectId || '');
    const matching = snapshot.projectPayrollConfigs.some(item =>
        String(item?.projectId || '') === projectId);
    if (!projectId || !matching) return '<p class="r07-recon-hint">No existe un identificador válido para consultar en Firebase.</p>';
    const current = modalState.configOriginResults.get(projectId);
    const checking = modalState.configOriginLoading === projectId;
    return '<div class="r07-recon-config-origin" data-r07-config-origin>'
        + '<p class="r07-recon-hint">Referencia local de esta configuración: '
        + '<code style="overflow-wrap:anywhere">' + escapeHTML(projectId) + '</code></p>'
        + '<button type="button" class="btn-secondary r07-recon-note-action"'
        + ' data-r07-action="verify-config-origin"'
        + ' data-r07-config-origin-id="' + escapeHTML(projectId) + '"'
        + (checking ? ' disabled' : '') + '>'
        + (checking ? 'Comprobando Firebase…' : 'Verificar obra original en Firebase')
        + '</button>'
        + (current ? '<p role="status" class="r07-recon-hint">'
            + escapeHTML(describePayrollConfigOrigin(current)) + '</p>' : '')
        + '<small>Esta verificación es de solo lectura: no reasigna, modifica ni elimina configuraciones.</small>'
        + '</div>';
}

async function verifyConfigOrigin(projectId) {
    if (modalState.busy || modalState.configOriginLoading) return;
    const row = snapshot.diagnosticIssues.find(item =>
        item.kind === 'configs' && String(item.projectId || '') === projectId);
    if (!row || !snapshot.projectPayrollConfigs.some(item =>
        String(item?.projectId || '') === projectId)) return;
    const startedFromModal = activeModal, startedFromState = modalState, startedFromSnapshot = snapshot;
    modalState.configOriginLoading = projectId;
    rerenderModal();
    try {
        const verification = await inspectPayrollConfigOrigin({
            projectId, localProjects: snapshot.projects
        });
        // When the wizard is closed/reopened or a catalog refresh arrives,
        // never display a stale result as the currently verified identity.
        if (activeModal !== startedFromModal || modalState !== startedFromState
            || snapshot !== startedFromSnapshot) return;
        modalState.configOriginResults.set(projectId, verification);
    } catch (_) {
        if (activeModal === startedFromModal && modalState === startedFromState) {
            modalState.configOriginResults.set(projectId, { status: 'unverified', readOnly: true });
        }
    } finally {
        startedFromState.configOriginLoading = '';
        if (activeModal === startedFromModal && modalState === startedFromState) rerenderModal();
    }
}

async function importMissingClosuresFromFile() {
    if (modalState.busy) return;
    if (typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.gz,.json.gz,application/gzip,application/json';
    input.style.display = 'none';
    document.body.appendChild(input);

    input.addEventListener('change', async () => {
        const file = input.files?.[0];
        input.remove();
        if (!file) return;
        const startedFromModal = activeModal;
        const startedFromState = modalState;
        startedFromState.busy = true;
        rerenderModal();
        try {
            const buffer = await file.arrayBuffer();
            const { text } = await decodeBackupFileBytes(buffer);
            const backupData = parsePortableBackup(text);
            const { missingClosures, skippedCount, totalInBackup } = findMissingClosuresFromBackup({
                backupData,
                existingClosures: snapshot.payrollClosures || []
            });
            if (!totalInBackup) {
                await Modal.alert({
                    title: 'Sin cierres en el respaldo',
                    message: 'El archivo seleccionado no contiene cierres de nómina.'
                });
                return;
            }
            if (!missingClosures.length) {
                await Modal.alert({
                    title: 'Sin cierres faltantes',
                    message: `Todos los cierres del respaldo (${skippedCount}) ya existen en este dispositivo.`
                });
                return;
            }
            const summaryLines = missingClosures.slice(0, 8).map((c) =>
                `• ${c.id} (${c.projectId || 'sin obra'} · ${c.periodStart} → ${c.periodEnd} · ${c.status})`
            );
            if (missingClosures.length > 8) {
                summaryLines.push(`… y ${missingClosures.length - 8} cierre(s) más.`);
            }
            const proceed = await Modal.confirm({
                title: `Importar ${missingClosures.length} cierre(s) faltante(s)`,
                message: `${summaryLines.join('\n')}\n\nSe omitirán ${skippedCount} cierre(s) que ya existen. No se modificarán empleados, asistencias ni Caja Chica.`,
                confirmText: 'Importar cierres',
                cancelText: 'Cancelar'
            });
            if (!proceed) return;

            const result = await importMissingClosuresOnly({
                db: indexedDBService,
                closuresToImport: missingClosures
            });
            await refreshProjectReconciliationSnapshot();
            if (activeModal === startedFromModal && modalState === startedFromState) {
                modalState.message = `✅ Se importaron ${result.importedCount} cierre(s) faltante(s). Se omitieron ${result.skippedCount + skippedCount} existente(s).`;
            }
        } catch (error) {
            await Modal.alert({
                title: 'No se pudieron importar cierres',
                message: error?.message || 'Error al leer el respaldo seleccionado.'
            });
        } finally {
            startedFromState.busy = false;
            if (activeModal === startedFromModal && modalState === startedFromState) rerenderModal();
        }
    });
    input.click();
}

async function cleanupDemoData() {
    if (modalState.busy) return;
    const startedFromModal = activeModal;
    const startedFromState = modalState;
    startedFromState.busy = true;
    rerenderModal();
    try {
        await indexedDBService.init?.();
        const [employees, positions, leaders, attendanceList, payrollClosures] = await Promise.all([
            indexedDBService.getAll('employees'),
            indexedDBService.getAll('positions'),
            indexedDBService.getAll('leaders'),
            indexedDBService.getAll('attendance'),
            indexedDBService.getAll('payrollClosures')
        ]);
        const attendance = {};
        for (const rec of (Array.isArray(attendanceList) ? attendanceList : [])) {
            const key = rec?.id || (rec?.employeeId && rec?.date ? `${rec.employeeId}-${rec.date}` : null);
            if (key) attendance[key] = rec;
        }
        const candidates = findDemoCleanupCandidates({ employees, positions, leaders, attendance, payrollClosures });
        if (!candidates.totalCount) {
            await Modal.alert({
                title: 'Sin datos de prueba para limpiar',
                message: candidates.protectedCount > 0
                    ? `No hay datos de prueba eliminables. ${candidates.protectedCount} registro(s) están protegidos porque tienen referencias en cierres de nómina o empleados reales.`
                    : 'No se encontraron empleados, puestos ni líderes del seed de demo.'
            });
            return;
        }
        const summary = [
            `• Empleados demo: ${candidates.employees.length}`,
            `• Asistencias de empleados demo: ${candidates.attendanceKeys.length}`,
            `• Puestos demo sin uso real: ${candidates.positions.length}`,
            `• Líderes demo sin uso real: ${candidates.leaders.length}`
        ];
        if (candidates.protectedCount > 0) {
            summary.push(`• Protegidos (en cierres o empleados reales): ${candidates.protectedCount}`);
        }
        const proceed = await Modal.confirm({
            title: 'Eliminar datos de prueba (demo)',
            message: `${summary.join('\n')}\n\nNo se tocarán cierres de nómina, obras ni Caja Chica. Esta acción borra localmente los registros listados.`,
            confirmText: 'Eliminar datos demo',
            cancelText: 'Cancelar',
            type: 'danger'
        });
        if (!proceed) return;

        const deleted = await applyCleanupSelection({
            db: indexedDBService,
            employeeIds: candidates.employees.map((e) => e.id),
            positionIds: candidates.positions.map((p) => p.id),
            leaderIds: candidates.leaders.map((l) => l.id),
            attendanceKeys: candidates.attendanceKeys
        });
        invalidateAllStats?.();
        await window.loadApplicationData?.();
        await refreshProjectReconciliationSnapshot();
        window.render?.();
        if (activeModal === startedFromModal && modalState === startedFromState) {
            modalState.message = `✅ Limpieza demo completada: ${deleted.employees} empleado(s), ${deleted.attendance} asistencia(s), ${deleted.positions} puesto(s) y ${deleted.leaders} líder(es).`;
        }
    } catch (error) {
        await Modal.alert({
            title: 'No se pudo limpiar datos de prueba',
            message: error?.message || 'Error al eliminar registros demo.'
        });
    } finally {
        startedFromState.busy = false;
        if (activeModal === startedFromModal && modalState === startedFromState) rerenderModal();
    }
}

async function cleanupUnusedCatalog() {
    if (modalState.busy) return;
    const startedFromModal = activeModal;
    const startedFromState = modalState;
    startedFromState.busy = true;
    rerenderModal();
    try {
        await indexedDBService.init?.();
        const [employees, positions, leaders, attendanceList, payrollClosures] = await Promise.all([
            indexedDBService.getAll('employees'),
            indexedDBService.getAll('positions'),
            indexedDBService.getAll('leaders'),
            indexedDBService.getAll('attendance'),
            indexedDBService.getAll('payrollClosures')
        ]);
        const attendance = {};
        for (const rec of (Array.isArray(attendanceList) ? attendanceList : [])) {
            const key = rec?.id || (rec?.employeeId && rec?.date ? `${rec.employeeId}-${rec.date}` : null);
            if (key) attendance[key] = rec;
        }
        const candidates = findUnusedCatalogCandidates({ employees, positions, leaders, attendance, payrollClosures });
        if (!candidates.totalCount) {
            await Modal.alert({
                title: 'Catálogo limpio',
                message: 'No hay puestos ni líderes sin empleados, asistencias ni cierres asociados.'
            });
            return;
        }
        const posNames = candidates.unusedPositions.slice(0, 8).map((p) => p.name || p.id).join(', ');
        const leadNames = candidates.unusedLeaders.slice(0, 8).map((l) => l.name || l.id).join(', ');
        const lines = [];
        if (candidates.unusedPositions.length) {
            lines.push(`• Puestos sin uso (${candidates.unusedPositions.length}): ${posNames}${candidates.unusedPositions.length > 8 ? '…' : ''}`);
        }
        if (candidates.unusedLeaders.length) {
            lines.push(`• Líderes sin uso (${candidates.unusedLeaders.length}): ${leadNames}${candidates.unusedLeaders.length > 8 ? '…' : ''}`);
        }
        const proceed = await Modal.confirm({
            title: 'Eliminar puestos y líderes sin uso',
            message: `${lines.join('\n')}\n\nEstos elementos no tienen empleados, asistencias, cierres ni relaciones asociadas. No se tocarán datos reales.`,
            confirmText: 'Eliminar sin uso',
            cancelText: 'Cancelar',
            type: 'danger'
        });
        if (!proceed) return;

        const deleted = await applyCleanupSelection({
            db: indexedDBService,
            positionIds: candidates.unusedPositions.map((p) => p.id),
            leaderIds: candidates.unusedLeaders.map((l) => l.id)
        });
        invalidateAllStats?.();
        await window.loadApplicationData?.();
        await refreshProjectReconciliationSnapshot();
        window.render?.();
        if (activeModal === startedFromModal && modalState === startedFromState) {
            modalState.message = `✅ Catálogo limpiado: ${deleted.positions} puesto(s) y ${deleted.leaders} líder(es) sin uso eliminados.`;
        }
    } catch (error) {
        await Modal.alert({
            title: 'No se pudo limpiar el catálogo',
            message: error?.message || 'Error al eliminar elementos sin uso.'
        });
    } finally {
        startedFromState.busy = false;
        if (activeModal === startedFromModal && modalState === startedFromState) rerenderModal();
    }
}

function renderExtendedDiagnostics() {
    const groups = [
        ['payments', 'Pagos de préstamos', 'Conserva los importes y abonos. Comprueba la obra original y el cierre antes de modificar cualquier vínculo.'],
        ['cashLinks', 'Relaciones de caja chica', 'Verifica la caja y el período de origen. Un registro no disponible localmente puede requerir sincronización; no lo recrees ni lo borres sin comprobarlo.'],
        ['closures', 'Cierres de nómina', 'Conserva el cierre original. La recuperación conserva el original y vincula una copia al destino.'],
        ['configs', 'Configuraciones de nómina', 'Revisa las reglas de origen y destino antes de recuperar una configuración.'],
        ['plans', 'Planes de ajustes', 'Revisa el empleado, la obra y las cuotas aplicadas antes de resolver el plan.'],
        ['attendance', 'Asistencias sin empleado', 'Recupera o identifica al empleado antes de asignar estas asistencias.']
    ];
    const warning = snapshot.diagnosticReadErrors.length
        ? '<p role="status">Revisión incompleta: no se pudieron leer algunas colecciones. Cierra y vuelve a abrir para reintentar.</p>' : '';
    const cleanupBar = '<div class="r07-cleanup-bar" role="group" aria-label="Acciones de limpieza segura">'
        + '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="cleanup-demo-data">Eliminar datos de prueba (demo)</button>'
        + '<button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="cleanup-unused-catalog">Eliminar puestos y líderes sin uso</button>'
        + '</div>';
    if (!snapshot.diagnosticIssues.length && !warning) {
        return '<section class="r07-wizard-diagnostics" aria-label="Herramientas de limpieza">'
            + '<h4 class="r07-wizard-diagnostics-title">Limpieza segura</h4><p>Elimina únicamente registros de prueba o elementos de catálogo sin referencias, con vista previa y confirmación.</p>'
            + cleanupBar + '</section>';
    }
    return '<section class="r07-wizard-diagnostics" aria-label="Pendientes de revisión especial">'
        + '<h4 class="r07-wizard-diagnostics-title">Revisión especial</h4><p>Los datos sin obra válida pueden recuperarse juntos. Las relaciones incompletas o de otra obra requieren revisión.</p>'
        + cleanupBar
        + warning + groups.map(([kind, title, hint]) => {
            const rows = snapshot.diagnosticIssues.filter(issue => issue.kind === kind);
            if (!rows.length) return '';
            return '<details class="r07-wizard-details" data-r07-diagnostic-group="' + escapeHTML(kind) + '"><summary>' + rows.length + ' · ' + title + '</summary>'
                + '<p>' + hint + '</p>'
                + (kind === 'closures'
                    ? '<div class="r07-closure-import-row" role="group" aria-label="Recuperar cierres de nómina"><button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="import-missing-closures">Importar cierres faltantes desde respaldo (.json / .json.gz)</button></div>'
                    : '')
                + '<ul>' + rows.map(row => '<li data-r07-diagnostic-key="'
                    + escapeHTML(row.key) + '"><strong>' + escapeHTML(row.label)
                    + '</strong> · <span data-r07-diagnostic-status="' + escapeHTML(classifyProjectDiagnosticIssue(row).status) + '">'
                    + escapeHTML(classifyProjectDiagnosticIssue(row).label) + '</span> · '
                    + escapeHTML(row.reason) + renderFinancialReviewAction(row)
                    + renderHistoricalClosureAction(row)
                    + renderConfigOriginAction(row) + '</li>').join('') + '</ul></details>';
        }).join('') + '</section>';
}

function renderCashChoices() {
    if (!snapshot.pettyCashRows.length) return '';
    return '<fieldset class="r07-recon-fieldset"><legend>Caja chica sin obra</legend>'
        + '<p class="r07-recon-hint">Cada caja conserva sus períodos, movimientos y comprobantes.</p>'
        + snapshot.pettyCashRows.map(record => '<label class="r07-recon-person">'
            + '<input type="checkbox" id="r07-cash-' + escapeHTML(record.id) + '" data-r07-cash-id="' + escapeHTML(record.id) + '"'
            + (modalState.pettyCashIds.has(record.id) ? ' checked' : '') + '>'
            + '<span><strong>' + escapeHTML(record.name || 'Caja sin nombre') + '</strong></span></label>').join('')
        + '</fieldset>';
}

// Results are derived from the newest locally inspected snapshot, never from
// the pre-commit selection. Severity is conservative guidance, not an assertion
// that a related record has been verified on Firestore.
export function buildReconciliationOutcomeCases(model = {}) {
    const cases = [];
    const knownArchives = new Map((model.pendingCases || []).map(row => [String(row.id), row]));
    const add = ({ id, kind, title, reason, recommendation, risk = 'medium', action = 'review',
        actionLabel = 'Revisar ahora', canArchive = true, archived = false }) => {
        if (!id || cases.some(row => row.id === id)) return;
        cases.push({ id, kind, title, reason, recommendation, risk, action, actionLabel,
            canArchive: canArchive && ['low', 'medium'].includes(risk) && knownArchives.has(id), archived });
    };
    for (const row of model.employeeRows || []) {
        const title = 'Empleado ' + (row.employee?.number || 'sin número');
        const reason = row.employeeIssue ? 'El empleado no tiene una obra válida.'
            : 'Una o varias asistencias no tienen una obra válida.';
        add({ id: 'employee:' + row.id, kind: 'employee', title, reason,
            recommendation: 'Revisar el empleado y seleccionar la obra correcta.',
            action: 'employee', actionLabel: 'Revisar empleado' });
    }
    for (const row of model.otherIssues || []) {
        const collection = row.collection || 'registro';
        add({ id: collection + ':' + row.recordKey, kind: 'entity',
            title: collection === 'positions' ? 'Puesto sin obra válida'
                : collection === 'leaders' ? 'Líder sin obra válida' : 'Registro sin obra válida',
            reason: 'La relación con la obra necesita revisión.',
            recommendation: 'Comprobar la obra y sus relaciones antes de reasignar.',
            action: collection === 'positions' ? 'position'
                : collection === 'leaders' ? 'leader' : 'review',
            actionLabel: 'Revisar relación' });
    }
    for (const row of model.pettyCashRows || []) {
        add({ id: 'pettyCash:' + row.id, kind: 'pettyCash', title: 'Caja chica sin obra válida',
            reason: 'No se reconoce la obra relacionada con esta caja.',
            recommendation: 'Revisar caja, períodos y movimientos antes de cambiar relaciones.',
            risk: 'high', action: 'pettyCash', actionLabel: 'Revisar caja', canArchive: false });
    }
    for (const row of model.diagnosticIssues || []) {
        if (row.informational) continue; // Historical notes are not unresolved work.
        const classified = classifyProjectDiagnosticIssue(row);
        const financial = ['payments', 'plans', 'closures'].includes(row.kind);
        const risk = financial ? 'critical' : row.kind === 'cashLinks' ? 'high'
            : classified.status === 'SYNC_REVIEW' ? 'high' : 'medium';
        add({ id: 'diagnostic-' + row.kind + ':' + row.key, kind: 'diagnostic',
            title: row.label || 'Revisión especial', reason: row.reason || classified.label,
            recommendation: financial ? 'Revisar los vínculos financieros y conservar el historial antes de modificar datos.'
                : classified.status === 'SYNC_REVIEW' ? 'Comprobar la descarga y el respaldo antes de reasignar.'
                : classified.label,
            risk, action: classified.status === 'SYNC_REVIEW' ? 'retry-read' : 'review',
            actionLabel: classified.status === 'SYNC_REVIEW' ? 'Revisar datos locales' : 'Revisar problema',
            canArchive: !financial });
    }
    for (const key of model.orphanAttendanceKeys || []) {
        add({ id: 'orphanAttendance:' + key, kind: 'attendance',
            title: 'Asistencia sin empleado', reason: 'No se encuentra el empleado original.',
            recommendation: 'Identificar al empleado antes de reasignar la asistencia.',
            risk: 'high', action: 'attendance', actionLabel: 'Revisar asistencia', canArchive: false });
    }
    for (const store of model.diagnosticReadErrors || []) {
        add({ id: 'read-error:' + store, kind: 'read-error', title: 'Error al revisar datos',
            reason: 'No fue posible leer una colección necesaria; no significa que se hayan perdido los registros.',
            recommendation: 'Reintentar la lectura antes de concluir que falta información.',
            risk: 'high', action: 'retry-read', actionLabel: 'Reintentar revisión',
            canArchive: false });
    }
    // Previous archival actions are reversible and cannot be mistaken for fixed data.
    for (const row of model.archivedCases || []) {
        cases.push({ id: row.id, kind: row.kind, title: row.label,
            reason: row.reason, recommendation: 'Conservado como archivo reversible; restaurar para revisarlo.',
            risk: 'medium', action: 'review', actionLabel: 'Revisar archivo',
            canArchive: false, archived: true });
    }
    const levels = { critical: 0, high: 1, medium: 2, low: 3 };
    return cases.sort((a,b) => levels[a.risk] - levels[b.risk]);
}

const OUTCOME_RISK = {
    low: ['Bajo', 'circle-check'],
    medium: ['Medio', 'alert-triangle'],
    high: ['Alto', 'shield-alert'],
    critical: ['Crítico', 'shield-x']
};
function outcomeIcon(name) {
    const path = {
        'circle-check': '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
        'alert-triangle': '<path d="M10.3 3.9 2.1 18.1a2 2 0 0 0 1.7 3h16.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 4h.01"/>',
        'shield-alert': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M12 8v5m0 4h.01"/>',
        'shield-x': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 9 6 6m0-6-6 6"/>'
    }[name] || '';
    return '<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
}
function outcomeCaseById(id) {
    return buildReconciliationOutcomeCases(snapshot).find(item => item.id === id) || null;
}
function outcomeConfirmMarkup() {
    const confirm = modalState.outcomeConfirm;
    if (!confirm) return '';
    const row = outcomeCaseById(confirm.id);
    if (!row) return '';
    const archive = confirm.action === 'archive';
    const riskWarning = row.risk === 'critical'
        ? 'Riesgo crítico: podría afectar pagos, préstamos o cierres; evita realizar operaciones dependientes sin revisar los vínculos.'
        : row.risk === 'high'
            ? 'Riesgo alto: podría dejar datos incompletos o impedir una recuperación segura.'
            : 'Esta relación seguirá pendiente de revisión.';
    const warning = archive
        ? 'Archivar solo oculta el aviso en esta cuenta y dispositivo; no resuelve el problema, no borra datos y puede impedir que veas nuevas advertencias hasta restaurarlo.'
        : 'El problema permanece pendiente y puede afectar operaciones posteriores. No se modificarán ni borrarán datos. ' + riskWarning;
    return '<section class="r07-outcome-confirm" role="group" aria-live="assertive"'
        + ' aria-labelledby="r07-outcome-confirm-title" data-r07-outcome-confirm>'
        + '<h3 id="r07-outcome-confirm-title">' + (archive ? '¿Archivar este problema?' : '¿Dejar para luego?') + '</h3>'
        + '<p><strong>' + escapeHTML(row.title) + '</strong></p>'
        + '<p>' + warning + '</p>'
        + '<div class="r07-outcome-actions">'
        + '<button type="button" class="btn-secondary" data-r07-action="result-confirm-cancel">Cancelar</button>'
        + '<button type="button" class="btn-primary" data-r07-action="result-confirm-' + (archive ? 'archive' : 'defer') + '">Confirmar</button>'
        + '</div></section>';
}
function renderOutcomeCases() {
    const rows = buildReconciliationOutcomeCases(snapshot).filter(row => !row.archived);
    if (!rows.length) return '';
    return '<section class="r07-outcome-cases" aria-label="Problemas pendientes">'
        + '<h3>Problemas que requieren atención (' + rows.length + ')</h3>'
        + rows.map(row => {
            const [riskLabel, icon] = OUTCOME_RISK[row.risk];
            const deferred = modalState.deferredCaseIds.has(row.id);
            return '<article class="r07-outcome-case r07-outcome-risk-' + row.risk + '"'
                + ' data-r07-result-case="' + escapeHTML(row.id) + '">'
                + '<div class="r07-outcome-case-header"><span data-r07-case-risk="' + row.risk + '"'
                + ' class="r07-outcome-risk">' + outcomeIcon(icon) + escapeHTML(riskLabel) + '</span>'
                + '<strong>' + escapeHTML(row.title) + '</strong></div>'
                + '<p><strong>Motivo:</strong> ' + escapeHTML(row.reason) + '</p>'
                + '<p><strong>Recomendación:</strong> ' + escapeHTML(row.recommendation) + '</p>'
                + (deferred ? '<p class="r07-recon-hint">Dejado para luego; permanece pendiente.</p>' : '')
                + '<div class="r07-outcome-actions">'
                + '<button type="button" class="btn-primary" data-r07-action="result-review-case"'
                + ' data-r07-case-id="' + escapeHTML(row.id) + '">' + escapeHTML(row.actionLabel) + '</button>'
                + '<button type="button" class="btn-secondary" data-r07-action="result-defer-case"'
                + ' data-r07-case-id="' + escapeHTML(row.id) + '">Dejar para luego</button>'
                + (row.canArchive ? '<button type="button" class="btn-secondary"'
                    + ' data-r07-action="result-archive-case" data-r07-case-id="'
                    + escapeHTML(row.id) + '">Archivar</button>' : '')
                + '</div></article>';
        }).join('') + '</section>';
}

function renderReconciliationOutcome() {
    const outcome = modalState.outcome;
    if (!outcome) return '';
    const completed = outcome.status === 'completed';
    const pending = outcome.status === 'pending';
    const title = completed ? 'Completado' : pending ? 'Completado con pendientes' : 'Falló la operación';
    const cloudMessage = outcome.cloudQueued === false
        ? 'Guardado localmente; la sincronización en la nube está pendiente.'
        : completed || pending ? 'La operación local terminó. Comprueba la sincronización en los otros dispositivos.' : '';
    return '<div class="r07-recon-shell r07-wizard" data-r07-result data-r07-result-status="' + escapeHTML(outcome.status) + '">'
        + '<div class="r07-wizard-content" role="status" aria-live="polite">'
        + '<div class="r07-wizard-heading"><h2 id="r07-wizard-title" tabindex="-1">' + title + '</h2></div>'
        + '<div class="r07-recon-message">' + escapeHTML(outcome.message || '') + '</div>'
        + '<p>' + (outcome.beforeCount ?? 0) + ' incidencias iniciales · '
        + (outcome.pendingCount ?? 0) + ' pendientes tras la revisión.</p>'
        + (cloudMessage ? '<p>' + escapeHTML(cloudMessage) + '</p>' : '')
        + (outcome.pendingCount ? '<p>Las incidencias restantes no se han descartado ni borrado.</p>' : '')
        + (snapshot.archivedCount ? '<p>' + snapshot.archivedCount
            + ' incidencias archivadas: sus datos siguen sin corregir.</p>' : '')
        + renderOutcomeCases() + outcomeConfirmMarkup()
        + '</div><div class="r07-recon-footer">'
        + diagnosticReportButton()
        + ((pending || !completed) ? '<button type="button" class="btn-primary r07-recon-footer-btn" data-r07-action="result-continue">Continuar con pendientes</button>' : '')
        + '<button type="button" class="btn-secondary r07-recon-footer-btn" data-r07-action="result-exit">'
        + (completed ? 'Volver a Proyectos' : 'Salir') + '</button></div></div>';
}

function modalContent() {
    if (modalState.outcome) return renderReconciliationOutcome();
    if (modalState.financialReview) return renderFinancialConfirmation();
    const preflight = currentPreflight();
    if (!snapshot.employeeRows.length && !catalogIssues().length && !snapshot.pettyCashRows.length
        && !snapshot.orphanAttendanceKeys.length
        && (!hasFinancialRecoveryData() || !hasFinancialRecoveryOutsideHistoricalClosures())
        && (snapshot.diagnosticIssues.length || snapshot.diagnosticReadErrors.length)) {
        return '<div class="r07-recon-shell r07-wizard"><div class="r07-wizard-content">'
            + renderHistoricalTargetSelector() + renderExtendedDiagnostics() + renderArchiveCasePanel()
            + '</div><div class="r07-recon-footer">'
            + diagnosticReportButton()
            + '<button type="button" class="btn-primary r07-recon-footer-btn" data-r07-action="close">Cerrar</button></div></div>';
    }
    const step = modalState.step;
    const allSelected = snapshot.employeeRows.length > 0 && snapshot.employeeRows.every(row => modalState.selectedIds.has(row.id));
    const selectedCatalog = selectedCatalogIds('positions').length + selectedCatalogIds('leaders').length;
    const stages = [
        renderExtendedDiagnostics() + renderArchiveCasePanel() + '<fieldset class="r07-recon-fieldset"><legend>Elige la obra de destino</legend><div class="r07-recon-choices">'
            + renderChoice('map', 'Usar una obra existente', 'Asigna los datos a una obra activa.')
            + renderChoice('create', 'Crear una obra', 'Define el nombre de la nueva obra.')
            + '</div>' + renderActionControl(preflight) + '</fieldset>'
            + renderAttendanceReview(preflight)
            + '<div class="r07-wizard-quick"><button type="button" class="btn-secondary r07-recon-note-action" data-r07-action="quick-assign"'
            + (wizardHint(preflight) ? ' disabled' : '') + '>Asignar todo a esta obra</button>'
            + '<small>Incluye los datos pendientes y revisa el resumen antes de guardar.</small></div>'
            + (snapshot.employeeRows.some(row => row.duplicateCandidates?.length)
                ? '<p class="r07-recon-hint">Hay empleados pendientes que parecen duplicados. En el paso «Datos» puedes fusionarlos antes de asignar.</p>' : ''),
        '<div class="r07-recon-section-head"><p>' + modalState.selectedIds.size + ' empleados seleccionados</p>'
            + '<button type="button" class="r07-recon-link-button" data-r07-action="toggle-all">' + (allSelected ? 'Deseleccionar todos' : 'Seleccionar todos')
            + '</button></div>' + renderDuplicateTools() + '<div class="r07-recon-people">' + renderPersonRows(preflight) + '</div>' + renderPersonnelManagementLink() + renderCashChoices() + financialRecoveryControls(),
        renderLeaderChoices(),
        renderPositionRemapControls(preflight) + renderCatalogIssues('positions') + financialRecoveryControls(),
        '<div class="r07-recon-summary"><div><strong>' + modalState.selectedIds.size + '</strong><span>empleados</span></div>'
            + '<div><strong>' + selectedCatalog + '</strong><span>puestos y líderes asignados</span></div>'
            + '<div><strong>' + (new Set(currentPositionCopies().map(copy => copy.newPositionId)).size + Object.keys(modalState.leaderCopies).length) + '</strong><span>registros nuevos</span></div></div>'
            + '<div class="r07-preflight-destiny"><span>Obra destino</span><strong>' + escapeHTML(snapshot.projects.find(project => project.id === currentTargetProjectId())?.name || modalState.createName.trim()) + '</strong></div>'
            + '<details class="r07-wizard-details"><summary>Ver decisiones y datos conservados</summary>' + renderPreflightSummary(preflight) + '</details>'
            + renderDependencyBlocker(preflight) + renderFinancialWarnings(preflight) + financialRecoveryControls() + renderOtherIssuesNote() + renderExtendedDiagnostics()
            + (modalState.pettyCashIds.size ? '<p class="r07-recon-hint">' + modalState.pettyCashIds.size + ' cajas seleccionadas. Se conservan períodos, movimientos y comprobantes.</p>' : '')
            + (selectedOrphanAttendanceKeys().length ? '<p class="r07-recon-hint">' + selectedOrphanAttendanceKeys().length + ' registros de asistencia de empleados que ya no existen también quedarán en esta obra.</p>' : '')
            + '<p class="r07-recon-hint">Se guardarán todas las decisiones juntas. Se conservan los sueldos especiales, las horas y los préstamos.</p>'
    ];
    const hints = ['Elige dónde quedarán los datos.', 'Selecciona personas y cajas de esta obra.',
        'Resuelve cada líder una sola vez.', 'Una decisión por puesto para todos sus empleados.', 'Revisa las decisiones antes de guardar.'];
    const hint = wizardHint(preflight);
    return '<div class="r07-recon-shell r07-wizard" aria-busy="' + modalState.busy + '">'
        + '<div class="r07-wizard-content"><nav aria-label="Progreso de asignación"><ol class="r07-wizard-steps">'
        + WIZARD_STEPS.map((name, index) => '<li' + (index === step ? ' aria-current="step"' : '')
            + ' class="' + (index < step ? 'is-complete' : '') + '"><span>' + (index + 1) + '</span><small>' + name + '</small></li>').join('')
        + '</ol><progress max="5" value="' + (step + 1) + '" aria-label="Paso ' + (step + 1) + ' de 5"></progress></nav>'
        + '<div class="r07-wizard-heading"><span class="r07-recon-kicker">PASO ' + (step + 1) + ' DE 5</span>'
        + '<h2 id="r07-wizard-title" tabindex="-1">' + WIZARD_STEPS[step] + '</h2><p>' + hints[step] + '</p></div>'
        + stages.map((content, index) => '<section data-r07-step="' + index + '"' + (index !== step ? ' hidden' : '') + '>' + content + '</section>').join('')
        + (modalState.message ? '<div class="r07-recon-message" role="status">' + escapeHTML(modalState.message) + '</div>' : '')
        + '</div><div class="r07-recon-footer">'
        + '<button type="button" class="btn-secondary r07-recon-footer-btn" data-r07-action="' + (step ? 'wizard-back' : 'close') + '"' + (modalState.busy ? ' disabled' : '') + '>' + (step ? 'Atrás' : 'Cancelar') + '</button>'
        + '<div class="r07-recon-footer-hint" aria-live="polite">' + escapeHTML(hint) + '</div>'
        + '<button type="button" class="btn-secondary r07-recon-footer-btn"'
        + ' data-r07-action="close">Salir por ahora</button>'
        + diagnosticReportButton()
        + '<button type="button" class="btn-primary r07-recon-footer-btn" data-r07-action="wizard-next"' + (step === 4 ? ' hidden' : '') + (hint || modalState.busy ? ' disabled' : '') + '>Continuar</button>'
        + '<button type="button" class="btn-primary r07-recon-footer-btn" data-r07-action="apply"' + (step !== 4 ? ' hidden' : '') + (!canApply(preflight) || hint || modalState.busy ? ' disabled' : '') + '>' + (modalState.busy ? 'Aplicando…' : 'Aplicar todo') + '</button>'
        + '</div></div>';
}
function cssEscape(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return String(value ?? '').replace(/["\\]/g, '\\$&');
}

function rerenderModal() {
    if (!activeModal?.element) return;
    const body = activeModal.element.querySelector('.modal-body');
    if (!body) return;
    // Preserve focus across the innerHTML swap (design.md §7 keyboard flow):
    // remember the focused control and restore the equivalent node afterwards.
    const active = document.activeElement;
    const scrollTop = body.querySelector('.r07-wizard-content')?.scrollTop || 0;
    const focusId = active?.id;
    const genericAction = active?.getAttribute?.('data-r07-action');
    const selection = active?.tagName === 'INPUT' ? [active.selectionStart, active.selectionEnd] : null;
    let focusTarget = null;
    if (active && body.contains(active)) {
        if (active.dataset?.r07Select !== undefined) {
            focusTarget = () => body.querySelector('[data-r07-select="' + cssEscape(active.dataset.r07Select) + '"]');
        } else if (active.name === 'r07-recon-action') {
            focusTarget = () => body.querySelector('input[name="r07-recon-action"][value="' + cssEscape(active.value) + '"]');
        } else if (active.dataset?.r07Control === 'target-project') {
            focusTarget = () => body.querySelector('[data-r07-control="target-project"]');
        } else if (active.dataset?.r07Control === 'create-name') {
            focusTarget = () => body.querySelector('[data-r07-control="create-name"]');
        } else if (active.dataset?.r07PositionTarget !== undefined) {
            const emp = active.dataset.employeeId || '';
            const from = active.dataset.fromPositionId || '';
            focusTarget = () => body.querySelector('[data-r07-position-target][data-from-position-id="' + cssEscape(from) + '"]');
        } else if (active.dataset?.r07Action === 'toggle-all') {
            focusTarget = () => body.querySelector('[data-r07-action="toggle-all"]');
        } else if (active.dataset?.r07Action === 'create-similar-position'
            || active.dataset?.r07Action === 'use-equivalent-position') {
            const employeeId = active.dataset.employeeId || '';
            const fromPositionId = active.dataset.fromPositionId || '';
            focusTarget = () => {
                const positionTarget = body.querySelector(
                    '[data-r07-position-target][data-from-position-id="' + cssEscape(fromPositionId) + '"]'
                );
                if (positionTarget && !positionTarget.disabled) return positionTarget;
                return body.querySelector('[data-r07-action="apply"]:not([disabled])')
                    || body.querySelector('[data-r07-action="close"]');
            };
        }
    }
    body.innerHTML = modalContent();
    const el = focusTarget?.() || (focusId ? body.querySelector('#' + cssEscape(focusId)) : null)
        || (genericAction ? body.querySelector('[data-r07-action="' + cssEscape(genericAction) + '"]:not([hidden])') : null);
    el?.focus();
    if (selection && el?.setSelectionRange && selection[0] !== null) {
        try { el.setSelectionRange(...selection); } catch (_) {}
    }
    const scrollArea = body.querySelector('.r07-wizard-content');
    if (scrollArea) scrollArea.scrollTop = scrollTop;
}

export async function openProjectReconciliation({ onClose } = {}) {
    resetPositionAuditCache();
    // Primero se traen las obras creadas en otros dispositivos: sus datos no
    // son huérfanos y no deben ofrecerse para reasignar.
    await syncProjectCatalogWithin(4000);
    await refreshProjectReconciliationSnapshot();
    modalState = initialModalState();
    modalState.selectedIds = new Set(snapshot.employeeRows.map(row => row.id));
    if (activeModal?.isOpen) activeModal.close();
    const hasEmployeeFlow = snapshot.employeeRows.length > 0;
    activeModal = new Modal({
        title: 'Asignar datos a una obra',
        subtitle: 'Organiza los datos pendientes de tu obra.',
        size: 'large',
        content: modalContent(),
        buttons: null,
        onClose() {
            if (!this._previouslyFocused?.isConnected) {
                const fallback = currentReconciliationFocusFallback(this);
                if (fallback) this._previouslyFocused = fallback;
            }
            activeModal = null;
            onClose?.();
        }
    });
    activeModal.open();
    activeModal.element.querySelector('.modal-container')?.classList.add('r07-wizard-modal');
    activeModal.element.addEventListener('keydown', event => {
        if (modalState.busy) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeProjectReconciliation();
                window.showNotification?.('La operación iniciada continúa. Revisa el resultado antes de repetirla.', 'warning');
            }
            return;
        }
        if (event.key === 'Escape' && modalState.step > 0) {
            event.preventDefault();
            event.stopPropagation();
            changeWizardStep(-1);
        } else if (!['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(event.target.tagName)) {
            if (event.key === 'ArrowRight' && modalState.step < 4) {
                event.preventDefault();
                changeWizardStep(1);
            } else if (event.key === 'ArrowLeft' && modalState.step > 0) {
                event.preventDefault();
                changeWizardStep(-1);
            }
        }
    });
    return activeModal;
}

function currentReconciliationFocusFallback(modal) {
    const selectors = [
        '[data-app-fn="openProjectReconciliation"]',
        '[data-settings-action="open-project-reconciliation"]'
    ];
    for (const selector of selectors) {
        const candidate = document.querySelector(selector);
        if (candidate?.isConnected && !modal?.element?.contains(candidate)) return candidate;
    }
    return null;
}

export function closeProjectReconciliation() {
    const modal = activeModal;
    if (modal && !modal._previouslyFocused?.isConnected) {
        const fallback = currentReconciliationFocusFallback(modal);
        if (fallback) modal._previouslyFocused = fallback;
    }
    modal?.close();
    activeModal = null;
}

async function applyLocalResolution() {
    if (modalState.busy) return;
    const employees = selectedEmployees();
    if ((!employees.length && !modalState.entitySelectedIds.size && !modalState.pettyCashIds.size && !modalState.recoverFinancial && !selectedOrphanAttendanceKeys().length) || !modalState.action) return;
    const preflight = currentPreflight();
    if (['map', 'create'].includes(modalState.action) && !preflight.ok) {
        modalState.message = 'Hay relaciones de puesto o líder que deben revisarse antes de aplicar este cambio.';
        rerenderModal();
        return;
    }
    if (['map', 'create'].includes(modalState.action) && hasUnresolvedRequiredLeaders()) {
        modalState.message = 'Resuelve los líderes relacionados antes de aplicar este cambio.';
        rerenderModal();
        return;
    }
    if (modalState.action === 'later' && selectedRows().some(row => !row.employeeIssue)) {
        modalState.message = 'Desmarca las personas cuya única incidencia está en asistencia antes de dejarlas pendientes.';
        rerenderModal();
        return;
    }

    // R07 Direction (addendum): "Resolver más tarde" es un no-op real. Sin
    // llamada al servicio, sin escrituras en IndexedDB y sin cambios en la
    // detección de pendientes. Se conserva la notificación de éxito.
    if (modalState.action === 'later') {
        window.showNotification?.('La selección se mantuvo pendiente para revisarla después.', 'success');
        closeProjectReconciliation();
        return;
    }

    modalState.busy = true;
    modalState.message = '';
    const beforePendingCount = snapshot.totalPendingCount;
    rerenderModal();
    const startedFromModal = activeModal;
    const appliedAction = modalState.action;
    try {
        const base = {
            employees,
            allEmployees: state.employees || [],
            attendance: state.attendance || {},
            positions: state.positions || [],
            leaders: state.leaders || [],
            catalog: snapshot.projects,
            recoverFinancial: modalState.recoverFinancial, financialEmployeeIds: financialEmployeeIds(),
            configurationSource: modalState.configurationSource,
            pettyCashIds: [...modalState.pettyCashIds],
            orphanAttendanceKeys: [...selectedOrphanAttendanceKeys()],
            assignAllOrphanAttendance: modalState.includeOrphanAttendance,
            leaderRemaps: Object.values(modalState.leaderRemaps),
            leaderCopies: Object.values(modalState.leaderCopies)
        };
        let params;
        if (appliedAction === 'map') {
            params = {
                ...base,
                action: REPAIR_ACTION.MAP_TO_EXISTING,
                targetProjectId: modalState.targetProjectId,
                positionRemaps: currentPositionRemaps(),
                positionCopies: currentPositionCopies(),
                assignUnpositionedHistory: true,
                positionIds: selectedCatalogIds('positions'), leaderIds: selectedCatalogIds('leaders')
            };
        } else if (appliedAction === 'create') {
            params = {
                ...base,
                action: REPAIR_ACTION.CREATE_PROJECT_AND_MAP,
                projectId: ensureCreateProjectId(),
                projectName: modalState.createName.trim(),
                positionRemaps: currentPositionRemaps(),
                positionCopies: currentPositionCopies(),
                assignUnpositionedHistory: true,
                positionIds: selectedCatalogIds('positions'), leaderIds: selectedCatalogIds('leaders')
            };
        } else {
            params = { ...base, action: REPAIR_ACTION.QUARANTINE };
        }

        if (base.recoverFinancial && base.configurationSource) {
            // Revalidate *at apply time*, even if the user previously checked
            // the origin. Never copy payroll settings from an obsolete local
            // catalog when the original project is still in Firebase.
            const origin = await inspectPayrollConfigOrigin({
                projectId: base.configurationSource, localProjects: snapshot.projects
            });
            if (activeModal !== startedFromModal) return;
            modalState.configOriginResults.set(base.configurationSource, origin);
            if (origin.status !== 'not-found-remotely') {
                throw new Error('No se puede recuperar esta configuración de nómina: '
                    + describePayrollConfigOrigin(origin));
            }
            if (base.configurationSource !== modalState.configurationSource) {
                throw new Error('Cambió la configuración seleccionada; vuelve a revisar.');
            }
        }
        const result = await applyOwnershipRepair(params);
        if (activeModal !== startedFromModal) {
            // The user exited while the transaction ran. Do not mutate a newly
            // opened wizard or present a stale success to its decisions.
            await refreshProjectReconciliationSnapshot();
            window.render?.();
            window.showNotification?.('La operación terminó. Revisa los pendientes antes de repetirla.', 'warning');
            return;
        }
        if (![REPAIR_STATUS.OK, REPAIR_STATUS.NO_OP].includes(result.status)) {
            modalState.busy = false;
            modalState.outcome = {
                status: 'failed', message: repairFailureText(result), beforeCount: beforePendingCount,
                pendingCount: snapshot.totalPendingCount
            };
            rerenderModal();
            return;
        }

        invalidateAllStats();
        resetPositionAuditCache();
        buildAttendanceIndex();
        const createdProject = result.createdProject || null;
        const before = signature(snapshot);
        await refreshProjectReconciliationSnapshot();
        const changed = before !== signature(snapshot);
        if (changed && typeof window?.render === 'function') window.render();
        if (result.cloudQueued === false) {
            window.showNotification?.('Asignación guardada localmente. La sincronización quedó pendiente.', 'warning');
        } else if (appliedAction === 'later') {
            window.showNotification?.('La selección se mantuvo pendiente para revisarla después.', 'success');
        } else {
            window.showNotification?.('Asignación actualizada correctamente.', 'success');
        }

        modalState.busy = false;
        modalState.message = '';
        modalState.step = 0;
        modalState.leaderRemaps = {};
        modalState.leaderCopies = {};
        modalState.action = '';
        modalState.targetProjectId = '';
        modalState.createName = '';
        modalState.createProjectId = null;
        modalState.positionRemaps = {};
        modalState.positionCopies = {};
        modalState.entitySelectedIds = new Set();
        modalState.includeOrphanAttendance = false;
        modalState.selectedIds = new Set(snapshot.employeeRows.map(row => row.id));

        modalState.outcome = {
            status: snapshot.totalPendingCount === 0 ? 'completed' : 'pending',
            beforeCount: beforePendingCount,
            pendingCount: snapshot.totalPendingCount,
            cloudQueued: result.cloudQueued,
            message: snapshot.totalPendingCount === 0
                ? 'La revisión terminó sin incidencias de asignación pendientes.'
                : 'La revisión terminó, pero todavía quedan incidencias por resolver.'
        };
        rerenderModal();
        activeModal?.element?.querySelector('#r07-wizard-title')?.focus();

        // Emit only after this modal has consumed the post-commit snapshot.
        // Otherwise the projects:created listener starts a competing async
        // refresh that can make this refresh stale and leave an old modal open
        // even though the durable repair already reached zero pending.
        if (createdProject && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('projects:created', { detail: { project: createdProject } }));
        }
    } catch (error) {
        console.error('Error en Pendientes de asignación:', error);
        if (activeModal !== startedFromModal) {
            window.showNotification?.('La operación terminó con error después de salir. Revisa los pendientes.', 'error');
            return;
        }
        modalState.busy = false;
        modalState.outcome = {
            status: 'failed',
            message: error?.message || 'No se pudo aplicar la asignación.',
            beforeCount: beforePendingCount,
            pendingCount: snapshot.totalPendingCount
        };
        rerenderModal();
        activeModal?.element?.querySelector('#r07-wizard-title')?.focus();
    }
}

function setGroupPosition(fromPositionId, toPositionId, copy = null) {
    if (!fromPositionId || modalState.busy) return;
    modalState.entitySelectedIds.delete('positions:' + fromPositionId);
    for (const need of selectedPositionRemapNeeds().filter(item => item.fromPositionId === fromPositionId)) {
        const key = positionRemapKey(need.employeeId, fromPositionId);
        if (copy) modalState.positionCopies[key] = { ...copy };
        else delete modalState.positionCopies[key];
        if (toPositionId) {
            modalState.positionRemaps[key] = {
                employeeId: String(need.employeeId), fromPositionId: String(fromPositionId),
                toPositionId: String(toPositionId), migrateHistory: true
            };
        } else delete modalState.positionRemaps[key];
    }
    rerenderModal();
}

function selectedCatalogIds(collection) {
    return catalogIssues().filter(issue => issue.collection === collection
        && modalState.entitySelectedIds.has(catalogIssueKey(issue)))
        .map(issue => issue.record?.id).filter(Boolean);
}

async function applyCatalogResolution() {
    if (modalState.entityBusy || !modalState.entityTargetProjectId || !modalState.entitySelectedIds.size) return;
    const startedFromModal = activeModal;
    const originalModalState = modalState;
    const selected = catalogIssues().filter(issue => modalState.entitySelectedIds.has(catalogIssueKey(issue)));
    modalState.entityBusy = true;
    modalState.entityMessage = '';
    rerenderModal();
    try {
        const targetProjectId = originalModalState.entityTargetProjectId;
        const result = await applyOwnershipRepair({
            action: REPAIR_ACTION.MAP_CATALOG_ENTITIES,
            employees: [], targetProjectId,
            positionIds: selected.filter(issue => issue.collection === 'positions').map(issue => issue.record?.id),
            leaderIds: selected.filter(issue => issue.collection === 'leaders').map(issue => issue.record?.id)
        });
        if (activeModal !== startedFromModal) {
            await refreshProjectReconciliationSnapshot();
            window.render?.();
            return;
        }
        if (result.status !== REPAIR_STATUS.OK) {
            modalState.entityMessage = repairFailureText(result);
        } else {
            invalidateAllStats();
            resetPositionAuditCache();
            await refreshProjectReconciliationSnapshot();
            modalState.entitySelectedIds = new Set();
            window.render?.();
            window.showNotification?.('Puestos y líderes asignados a la obra.', 'success');
        }
    } catch (error) {
        if (activeModal === startedFromModal) modalState.entityMessage = error?.message || 'No se pudo guardar la asignación.';
    } finally {
        originalModalState.entityBusy = false;
        if (activeModal === startedFromModal && activeModal?.isOpen) rerenderModal();
    }
}

function createSimilarPosition(_employeeId, fromPositionId) {
    if (!fromPositionId || modalState.busy) return;
    const source = (state.positions || []).find(p => String(p?.id || '') === String(fromPositionId));
    const sourceName = source?.name || fromPositionId;
    const queued = findQueuedSimilarCopy(fromPositionId, sourceName);
    const newPositionId = queued ? queued.newPositionId : generateUUID();
    setGroupPosition(fromPositionId, newPositionId, {
        fromPositionId: String(fromPositionId), newPositionId, name: sourceName
    });
}

function useEquivalentPosition(_employeeId, fromPositionId, toPositionId) {
    setGroupPosition(fromPositionId, toPositionId);
}

async function retryOutcomeRead() {
    if (modalState.busy) return;
    modalState.busy = true;
    try {
        await refreshProjectReconciliationSnapshot(); // local stores only: do not claim a cloud check
        if (modalState.outcome) {
            modalState.outcome.pendingCount = snapshot.totalPendingCount;
            modalState.outcome.message = 'Revisión local actualizada. Si falta información remota, comprueba la sincronización desde la aplicación.';
        }
    } finally {
        modalState.busy = false;
        rerenderModal();
    }
}
async function archiveOutcomeCase() {
    if (modalState.busy || modalState.outcomeConfirm?.action !== 'archive') return;
    const row = outcomeCaseById(modalState.outcomeConfirm.id);
    if (!row?.canArchive) return;
    // The archive store accepts its stable case metadata; it must not change
    // original employees, hours or financial rows.
    const stored = (snapshot.pendingCases || []).find(item => item.id === row.id);
    if (!stored) return;
    modalState.busy = true;
    try {
        await projectConflictArchiveStore.setCase(stored, { archived: true });
        await refreshProjectReconciliationSnapshot();
        modalState.outcome.pendingCount = snapshot.totalPendingCount;
        modalState.outcome.message = 'El aviso se archivó de forma reversible. Los datos no se han corregido ni borrado.';
        modalState.outcomeConfirm = null;
    } catch (error) {
        modalState.outcomeConfirm = null;
        modalState.outcome.message = error?.message || 'No fue posible archivar; el problema sigue pendiente.';
    } finally {
        modalState.busy = false;
        rerenderModal();
    }
}

function handleClick(event) {
    const importTarget = event.target.closest?.('[data-r07-import-action]');
    if (importTarget) {
        const action = importTarget.dataset.r07ImportAction;
        if (action === 'cancel') return cancelImportChoice();
        if (action === 'apply') return applyImportChoice();
        return;
    }
    const target = event.target.closest?.('[data-r07-action]');
    if (!target) return;
    const action = target.dataset.r07Action;
    if (modalState.busy && action !== 'close' && action !== 'share-diagnostics') return;
    if (action === 'share-diagnostics') return shareReconciliationDiagnostic();
    if (action === 'verify-config-origin') return verifyConfigOrigin(target.dataset.r07ConfigOriginId);
    if (action === 'import-missing-closures') return importMissingClosuresFromFile();
    if (action === 'cleanup-demo-data') return cleanupDemoData();
    if (action === 'cleanup-unused-catalog') return cleanupUnusedCatalog();
    if (action === 'result-exit') return closeProjectReconciliation();
    if (action === 'result-confirm-cancel') {
        modalState.outcomeConfirm = null;
        rerenderModal();
        return;
    }
    if (modalState.outcome && action === 'result-review-case') {
        const row = outcomeCaseById(target.dataset.r07CaseId);
        if (!row) return;
        if (row.action === 'retry-read') return retryOutcomeRead();
        modalState.outcome = null;
        modalState.outcomeConfirm = null;
        modalState.step = row.kind === 'employee' || row.action === 'pettyCash' ? 1
            : row.action === 'leader' ? 2
            : row.action === 'position' ? 3
            : row.action === 'attendance' ? 4 : 0;
        if (row.kind === 'employee') modalState.selectedIds = new Set([row.id.slice('employee:'.length)]);
        rerenderModal();
        if (row.kind === 'diagnostic') {
            const group = row.id.split(':')[0].slice('diagnostic-'.length);
            const panel = [...(activeModal?.element?.querySelectorAll('[data-r07-diagnostic-group]') || [])]
                .find(item => item.dataset.r07DiagnosticGroup === group && !item.closest('[hidden]'));
            if (panel) {
                panel.open = true;
                const selected = [...panel.querySelectorAll('[data-r07-diagnostic-key]')]
                    .find(item => item.dataset.r07DiagnosticKey === row.id.split(':').slice(1).join(':'));
                selected?.setAttribute('tabindex', '-1');
                (selected || panel.querySelector('summary'))?.focus();
                return;
            }
        }
        activeModal?.element?.querySelector('#r07-wizard-title')?.focus();
        return;
    }
    if (modalState.outcome && ['result-defer-case', 'result-archive-case'].includes(action)) {
        const row = outcomeCaseById(target.dataset.r07CaseId);
        if (!row || (action === 'result-archive-case' && !row.canArchive)) return;
        modalState.outcomeConfirm = { id: row.id,
            action: action === 'result-archive-case' ? 'archive' : 'defer' };
        rerenderModal();
        activeModal?.element?.querySelector('#r07-outcome-confirm-title')?.focus();
        return;
    }
    if (modalState.outcome && action === 'result-confirm-defer') {
        if (!modalState.outcomeConfirm || modalState.outcomeConfirm.action !== 'defer') return;
        modalState.deferredCaseIds.add(modalState.outcomeConfirm.id);
        modalState.outcomeConfirm = null;
        rerenderModal();
        return;
    }
    if (modalState.outcome && action === 'result-confirm-archive') return archiveOutcomeCase();
    if (action === 'result-continue') {
        modalState.outcome = null;
        modalState.step = 0;
        modalState.message = '';
        rerenderModal();
        activeModal?.element?.querySelector('#r07-wizard-title')?.focus();
        return;
    }
    if (modalState.outcome) return;
    if (action === 'review-person' && modalState.step === 0 && !wizardHint(currentPreflight())) {
        const row = snapshot.employeeRows.find(item => item.id === target.dataset.personId && item.attendanceIssueCount);
        if (!row) return;
        modalState.selectedIds = new Set([row.id]);
        modalState.entitySelectedIds.clear();
        modalState.pettyCashIds.clear();
        modalState.includeOrphanAttendance = false;
        modalState.recoverFinancial = false;
        modalState.configurationSource = '';
        modalState.positionRemaps = {};
        modalState.positionCopies = {};
        modalState.leaderRemaps = {};
        modalState.leaderCopies = {};
        changeWizardStep(1);
        return;
    }
    if (action === 'inspect-payment') {
        const row = snapshot.diagnosticIssues.find(item => item.kind === 'payments' && item.key === target.dataset.paymentKey);
        const employee = paymentEmployee(row);
        if (!employee?.projectId || peekEntityScope().projectId !== employee.projectId
            || typeof window.openAttendanceEmployeeLoans !== 'function') return;
        closeProjectReconciliation();
        window.openAttendanceEmployeeLoans(employee.id);
        return;
    }
    if (action === 'review-plan') {
        const row = snapshot.diagnosticIssues.find(item => item.key === target.dataset.planKey);
        const review = financialReviewFor(row?.planSelection);
        if (!row?.planSelection || !review.ok || review.noOp) return;
        modalState.financialReview = { ...row.planSelection, expectedProjectId: review.plan.projectId || '',
            targetProjectId: review.target.id, expectedUpdatedAt: review.plan.updatedAt };
        modalState.message = '';
        rerenderModal();
        activeModal?.element?.querySelector('#r07-wizard-title')?.focus();
        return;
    }
    if (action === 'cancel-plan') {
        modalState.financialReview = null;
        modalState.message = '';
        rerenderModal();
        return;
    }
    if (action === 'apply-plan') return applyFinancialPlanResolution();
    if (action === 'toggle-archive-pending') {
        modalState.showArchivePending = !modalState.showArchivePending;
        rerenderModal();
        return;
    }
    if (action === 'toggle-archive-history') {
        modalState.showArchiveHistory = !modalState.showArchiveHistory;
        rerenderModal();
        return;
    }
    if (action === 'recover-historical-closure') return recoverHistoricalClosure(target.dataset.r07ClosureId);
    if (action === 'archive-case' || action === 'restore-case') {
        return changeArchiveCase(target.dataset.r07CaseId, action === 'archive-case');
    }
    if (action === 'include-linked-relation') {
        // Recompute the conflict instead of trusting a stale or forged DOM button.
        const conflict = (currentPreflight().conflicts || []).find(item => {
            const choice = linkedConflictChoice(item);
            return item.kind === target.dataset.conflictKind && choice?.id === target.dataset.relatedId;
        });
        const choice = linkedConflictChoice(conflict);
        if (!choice) return;
        if (choice.collection === 'employees') modalState.selectedIds.add(choice.id);
        else modalState.entitySelectedIds.add(choice.collection + ':' + choice.id);
        modalState.message = '';
        // A newly included person may bring a leader that still needs a decision;
        // otherwise the durable repair would silently detach it.
        if (hasUnresolvedRequiredLeaders()) {
            modalState.step = 2;
            modalState.message = 'Se incluyó "' + choice.name + '". Resuelve su líder antes de continuar.';
        }
        rerenderModal();
        return;
    }
    if (action === 'merge-duplicate') {
        event.preventDefault();
        modalState.pendingMerge = [{ dupId: target.dataset.employeeId, masterId: target.dataset.masterId }];
        modalState.message = '';
        rerenderModal();
        return;
    }
    if (action === 'merge-all-duplicates') {
        modalState.pendingMerge = exactDuplicatePairs();
        modalState.message = '';
        rerenderModal();
        return;
    }
    if (action === 'cancel-merge') {
        modalState.pendingMerge = null;
        rerenderModal();
        return;
    }
    if (action === 'confirm-merge') return applyDuplicateMerges();
    if (action === 'quick-assign') return quickAssignAll();
    if (action === 'wizard-next') return changeWizardStep(1);
    if (action === 'wizard-back') return changeWizardStep(-1);
    if (action === 'assign-source-position') {
        const id = target.dataset.fromPositionId;
        setGroupPosition(id, '');
        modalState.entitySelectedIds.add('positions:' + id);
        rerenderModal();
        return;
    }
    if (action === 'assign-source-leader' || action === 'create-leader') {
        const id = target.dataset.leaderId;
        delete modalState.leaderRemaps[id];
        delete modalState.leaderCopies[id];
        modalState.entitySelectedIds.delete('leaders:' + id);
        if (action === 'assign-source-leader') {
            modalState.entitySelectedIds.add('leaders:' + id);
        } else {
            const leader = (state.leaders || []).find(item => item.id === id);
            const newLeaderId = generateUUID();
            modalState.leaderCopies[id] = { fromLeaderId: id, newLeaderId, name: leader?.name || '' };
            modalState.leaderRemaps[id] = { fromLeaderId: id, toLeaderId: newLeaderId };
        }
        rerenderModal();
        return;
    }
    if (action === 'close') {
        const inProgress = modalState.busy;
        closeProjectReconciliation();
        if (inProgress) window.showNotification?.('La operación iniciada continúa. Revisa el resultado antes de repetirla.', 'warning');
        return;
    }
    if (action === 'apply') return applyLocalResolution();
    if (action === 'create-similar-position') {
        return createSimilarPosition(target.dataset.employeeId, target.dataset.fromPositionId);
    }
    if (action === 'use-equivalent-position') {
        return useEquivalentPosition(target.dataset.employeeId, target.dataset.fromPositionId, target.dataset.toPositionId);
    }
    if (action === 'catalog-toggle-all') {
        const issues = catalogIssues();
        const all = issues.every(issue => modalState.entitySelectedIds.has(catalogIssueKey(issue)));
        modalState.entitySelectedIds = all ? new Set() : new Set(issues.map(catalogIssueKey));
        rerenderModal();
        return;
    }
    if (action === 'catalog-apply') return applyCatalogResolution();
    if (action === 'review-other-issues') {
        const first = snapshot.otherIssues[0] || null;
        closeProjectReconciliation();
        if (first?.collection === 'positions') {
            window.openPuestosPersonal?.();
            requestAnimationFrame(() => requestAnimationFrame(() => {
                const id = first.record?.id || first.recordKey;
                if (id) window.openPositionForm?.(id);
            }));
        } else if (first?.collection === 'leaders') {
            window.openLideresPersonal?.();
            requestAnimationFrame(() => requestAnimationFrame(() => {
                const id = first.record?.id || first.recordKey;
                if (id) window.openLeaderForm?.(id);
            }));
        } else {
            window.changeTab?.('attendance');
        }
        return;
    }
    if (action === 'manage-person') {
        const row = selectedRows()[0] || null;
        if (!row?.id || selectedRows().length !== 1) return;
        closeProjectReconciliation();
        window.openEmpleadosPersonal?.();
        requestAnimationFrame(() => requestAnimationFrame(() => {
            window.openEmployeeEditor?.(row.id);
        }));
        return;
    }
    if (action === 'toggle-all') {
        const allSelected = snapshot.employeeRows.length > 0
            && snapshot.employeeRows.every(row => modalState.selectedIds.has(row.id));
        modalState.selectedIds = allSelected
            ? new Set()
            : new Set(snapshot.employeeRows.map(row => row.id));
        modalState.positionRemaps = {};
        modalState.positionCopies = {};
        pruneUnusedLeaderChoices();
        rerenderModal();
    }
}

function handleChange(event) {
    if (activeModal?.isOpen && modalState.busy) return;
    if (event.target?.matches?.('[data-r07-financial-recovery]')) {
        modalState.recoverFinancial = event.target.checked;
        if (!modalState.recoverFinancial) modalState.configurationSource = '';
        rerenderModal();
        return;
    }
    if (event.target?.matches?.('[data-r07-financial-config]')) {
        modalState.configurationSource = event.target.value;
        if (event.target.value) modalState.recoverFinancial = true;
        rerenderModal();
        return;
    }
    if (event.target?.dataset?.r07CashId) {
        if (modalState.busy) return;
        const id = event.target.dataset.r07CashId;
        if (event.target.checked) modalState.pettyCashIds.add(id);
        else modalState.pettyCashIds.delete(id);
        rerenderModal();
        return;
    }
    if (activeModal?.isOpen && modalState.busy) return;
    if (event.target?.dataset?.r07LeaderTarget !== undefined) {
        const id = event.target.dataset.r07LeaderTarget;
        modalState.entitySelectedIds.delete('leaders:' + id);
        delete modalState.leaderCopies[id];
        if (event.target.value) modalState.leaderRemaps[id] = { fromLeaderId: id, toLeaderId: event.target.value };
        else delete modalState.leaderRemaps[id];
        rerenderModal();
        return;
    }
    if (event.target?.name === 'r07-import-project') {
        importModalState.chosenProjectId = event.target.value;
        rerenderImportModal();
        return;
    }
    const entityKey = event.target?.dataset?.r07EntitySelect;
    if (entityKey !== undefined) {
        if (event.target.checked) modalState.entitySelectedIds.add(entityKey);
        else modalState.entitySelectedIds.delete(entityKey);
        rerenderModal();
        return;
    }
    if (event.target?.dataset?.r07CatalogProject !== undefined) {
        modalState.entityTargetProjectId = event.target.value;
        modalState.entityMessage = '';
        rerenderModal();
        return;
    }
    const selectId = event.target?.dataset?.r07Select;
    if (selectId !== undefined) {
        if (event.target.checked) {
            modalState.selectedIds.add(selectId);
        } else {
            modalState.selectedIds.delete(selectId);
            for (const key of Object.keys(modalState.positionRemaps || {})) {
                if (key.startsWith(String(selectId) + '::')) delete modalState.positionRemaps[key];
            }
            for (const key of Object.keys(modalState.positionCopies || {})) {
                if (key.startsWith(String(selectId) + '::')) delete modalState.positionCopies[key];
            }
        }
        pruneUnusedLeaderChoices();
        rerenderModal();
        return;
    }
    if (event.target?.name === 'r07-recon-action') {
        modalState.action = event.target.value;
        modalState.configurationSource = '';
        modalState.entitySelectedIds.clear();
        modalState.leaderRemaps = {};
        modalState.leaderCopies = {};
        modalState.positionRemaps = {};
        modalState.positionCopies = {};
        if (modalState.action === 'create') ensureCreateProjectId();
        rerenderModal();
        return;
    }
    if (event.target?.dataset?.r07Control === 'historical-target-project') {
        modalState.targetProjectId = event.target.value;
        modalState.action = modalState.targetProjectId ? 'map' : '';
        rerenderModal();
        return;
    }
    if (event.target?.dataset?.r07Control === 'target-project') {
        modalState.targetProjectId = event.target.value;
        modalState.configurationSource = '';
        modalState.entitySelectedIds.clear();
        modalState.leaderRemaps = {};
        modalState.leaderCopies = {};
        modalState.positionRemaps = {};
        modalState.positionCopies = {};
        rerenderModal();
        return;
    }
    if (event.target?.dataset?.r07PositionTarget !== undefined) {
        setGroupPosition(String(event.target.dataset.fromPositionId || ''), String(event.target.value || ''));
        return;
    }

}

function updateWizardFooter() {
    const preflight = currentPreflight();
    const hint = wizardHint(preflight);
    const body = activeModal?.element?.querySelector('.modal-body');
    const next = body?.querySelector('[data-r07-action="wizard-next"]');
    const apply = body?.querySelector('[data-r07-action="apply"]');
    if (next) next.disabled = !!hint || modalState.busy;
    const quick = body?.querySelector('[data-r07-action="quick-assign"]');
    if (quick) quick.disabled = !!hint || modalState.busy;
    if (apply) apply.disabled = !!hint || !canApply(preflight) || modalState.busy;
    const hintNode = body?.querySelector('.r07-recon-footer-hint');
    if (hintNode) hintNode.textContent = hint;
}

function handleInput(event) {
    if (event.target?.dataset?.r07PositionName !== undefined) {
        const fromId = event.target.dataset.r07PositionName;
        for (const copy of Object.values(modalState.positionCopies)) {
            if (copy.fromPositionId === fromId) copy.name = event.target.value;
        }
        updateWizardFooter();
        return;
    }
    if (event.target?.dataset?.r07LeaderName !== undefined) {
        const copy = modalState.leaderCopies[event.target.dataset.r07LeaderName];
        if (copy) copy.name = event.target.value;
        updateWizardFooter();
        return;
    }
    if (event.target?.dataset?.r07Control !== 'create-name') return;
    modalState.createName = event.target.value;
    const duplicate = duplicateCreateProject();
    const input = event.target;
    const body = activeModal?.element?.querySelector('.modal-body');
    const error = body?.querySelector('#r07-create-project-error');
    const button = body?.querySelector('[data-r07-action="apply"]');
    const hint = body?.querySelector('.r07-recon-footer-hint');

    if (duplicate) {
        input.setAttribute('aria-invalid', 'true');
        if (error) {
            error.hidden = false;
            error.textContent = 'Ya existe una obra llamada "' + (duplicate.name || 'sin nombre')
                + '". Elige otro nombre o usa la obra existente.';
        }
    } else {
        input.removeAttribute('aria-invalid');
        if (error) {
            error.hidden = true;
            error.textContent = '';
        }
    }

    const preflight = currentPreflight();
    if (button) button.disabled = !canApply(preflight);
    if (hint) hint.textContent = resolutionHint(preflight);
    updateWizardFooter();
}

async function refreshAndRenderIfChanged() {
    const before = signature(snapshot);
    await refreshProjectReconciliationSnapshot();
    if (before !== signature(snapshot) && typeof window?.render === 'function') {
        window.render();
    }
}

function queueRefresh() {
    setTimeout(() => refreshAndRenderIfChanged(), 0);
}

// ─── R07 Phase B — FULL import reconciliation (shared modal, import context) ──
// Note: create-project-in-import is deliberately NOT offered here. The FULL
// import operates on a pending clone of the backup; materializing a new project
// surface/manifest inside that clone risks projectBackup integrity. The safe,
// supported action is binding the LEGACY_UNSCOPED records to an existing valid
// imported project, or cancelling with zero mutation.
function importProjects() {
    return Array.isArray(importModalState.pending?.validProjects)
        ? importModalState.pending.validProjects
        : [];
}

function renderImportProjectChoices() {
    const projects = importProjects();
    if (!projects.length) {
        return '<div class="r07-recon-empty">El respaldo no declara obras válidas para elegir.</div>';
    }
    return projects.map(project => {
        const checked = importModalState.chosenProjectId === project.id;
        return '<label class="r07-recon-choice ' + (checked ? 'is-selected' : '') + '">'
            + '<input class="r07-recon-native-control" type="radio" name="r07-import-project" value="' + escapeHTML(project.id) + '"' + (checked ? ' checked' : '') + '>'
            + '<span class="r07-recon-choice-icon" aria-hidden="true">' + choiceIcon('map') + '</span>'
            + '<span class="r07-recon-choice-copy"><strong>' + escapeHTML(project.name || 'Obra sin nombre') + '</strong>'
            + '<small>' + escapeHTML(project.id) + '</small></span></label>';
    }).join('');
}

function importModalContent() {
    const pending = importModalState.pending || {};
    const count = pending.legacyUnscopedCount || 0;
    const projects = importProjects();
    const canApply = !importModalState.busy && projects.length > 0 && !!importModalState.chosenProjectId;
    const hint = importModalState.busy
        ? 'Importando datos…'
        : (!importModalState.chosenProjectId ? 'Selecciona una obra para continuar.' : '');
    return '<div class="r07-recon-shell">'
        + '<div class="r07-recon-kicker">IMPORTACIÓN FULL</div>'
        + '<div class="r07-recon-summary" aria-live="polite">'
        + '<div><strong>' + count + '</strong><span>registros sin obra</span></div>'
        + '<div><strong>' + projects.length + '</strong><span>obras válidas</span></div>'
        + '</div>'
        + '<fieldset class="r07-recon-section r07-recon-fieldset"><legend>Elige a qué obra pertenecen estos datos</legend>'
        + '<p class="r07-recon-hint">Solo se vincularán los registros sin obra asignada. El resto del respaldo se importa tal cual.</p>'
        + '<div class="r07-recon-choices">' + renderImportProjectChoices() + '</div></fieldset>'
        + (importModalState.message ? '<div class="r07-recon-message" role="status">' + escapeHTML(importModalState.message) + '</div>' : '')
        + '<div class="r07-recon-footer">'
        + '<button type="button" class="btn-secondary r07-recon-footer-btn r07-recon-footer-secondary" data-r07-import-action="cancel">Cancelar importación</button>'
        + '<div class="r07-recon-footer-hint" aria-live="polite">' + escapeHTML(hint) + '</div>'
        + '<button type="button" class="btn-primary r07-recon-footer-btn r07-recon-footer-primary" data-r07-import-action="apply"'
        + (canApply ? '' : ' disabled') + '>'
        + (importModalState.busy ? 'Importando…' : 'Asignar e importar')
        + '</button></div></div>';
}

export function buildImportReconciliationViewModel(pending) {
    if (!pending) return { available: false, legacyUnscopedCount: 0, validProjects: [] };
    return {
        available: true,
        legacyUnscopedCount: Number(pending.legacyUnscopedCount) || 0,
        validProjects: Array.isArray(pending.validProjects) ? pending.validProjects : [],
        defaultProjectId: pending.defaultProjectId || ''
    };
}

export function openImportReconciliation() {
    const pending = getPendingFullImport();
    if (!pending) return null;
    importModalState = initialImportModalState();
    importModalState.pending = pending;

    // Real FULL-import flow: keep the same overlay/shell and morph only its
    // content. Isolated tests without that shell retain the shared Modal path.
    if (typeof document !== 'undefined' && document.querySelector('.import-full-dialog')) {
        if (importModal?.isOpen) importModal.close();
        importModal = null;
        importEmbedded = true;
        showImportFullEmbeddedStage({
            title: 'Reconciliación de importación',
            subtitle: 'Asigna los datos sin obra antes de continuar.',
            content: importModalContent()
        });
        return { isOpen: true, embedded: true };
    }

    importEmbedded = false;
    if (importModal?.isOpen) importModal.close();
    importModal = new Modal({
        title: 'Reconciliación de importación',
        subtitle: 'Asigna los datos sin obra a una obra existente del respaldo antes de importar.',
        size: 'medium',
        content: importModalContent(),
        buttons: null,
        onClose() {
            importModal = null;
            cancelFullImportProjectChoice();
        }
    });
    importModal.open();
    return importModal;
}

export function closeImportReconciliation() {
    if (importEmbedded) {
        importEmbedded = false;
        closeImportFullModal();
        return;
    }
    importModal?.close();
    importModal = null;
}

function rerenderImportModal() {
    if (importEmbedded && isImportFullEmbeddedStageActive()) {
        const active = document.activeElement;
        const activeValue = active?.name === 'r07-import-project' ? active.value : null;
        updateImportFullEmbeddedContent(importModalContent());
        if (activeValue) {
            requestAnimationFrame(() => {
                document.querySelector(
                    '.import-full-dialog input[name="r07-import-project"][value="' + cssEscape(activeValue) + '"]'
                )?.focus?.();
            });
        }
        return;
    }

    if (!importModal?.element) return;
    const body = importModal.element.querySelector('.modal-body');
    if (!body) return;
    const active = document.activeElement;
    let focusTarget = null;
    if (active && body.contains(active) && active.name === 'r07-import-project') {
        focusTarget = () => body.querySelector('input[name="r07-import-project"][value="' + cssEscape(active.value) + '"]');
    }
    body.innerHTML = importModalContent();
    if (focusTarget) {
        const el = focusTarget();
        if (el) el.focus();
    }
}

async function applyImportChoice() {
    if (importModalState.busy || !importModalState.chosenProjectId) return;
    importModalState.busy = true;
    importModalState.message = '';
    rerenderImportModal();
    try {
        const result = await requestFullImportProjectChoice(importModalState.chosenProjectId);
        importModalState.busy = false;
        if (!result.ok) {
            importModalState.message = result.reason || 'No se pudo asignar la obra.';
            rerenderImportModal();
            return;
        }
        closeImportReconciliation();
    } catch (error) {
        console.error('Error en reconciliación de importación:', error);
        importModalState.busy = false;
        importModalState.message = error?.message || 'No se pudo completar la importación.';
        rerenderImportModal();
    }
}

function cancelImportChoice() {
    cancelFullImportProjectChoice();
    closeImportReconciliation();
}

export function registerProjectReconciliationGlobals() {
    if (registered || typeof window === 'undefined') return;
    registered = true;
    window.openProjectReconciliation = openProjectReconciliation;
    window.closeProjectReconciliation = closeProjectReconciliation;
    window.refreshProjectReconciliation = refreshProjectReconciliationSnapshot;
    window.openImportReconciliation = openImportReconciliation;
    window.closeImportReconciliation = closeImportReconciliation;
    document.addEventListener('click', handleClick);
    document.addEventListener('change', handleChange);
    document.addEventListener('input', handleInput);
    window.addEventListener('app:ready', queueRefresh);
    window.addEventListener('projects:setup-changed', queueRefresh);
    window.addEventListener('projects:created', queueRefresh);
    eventBus.on('data:saved', queueRefresh);
    window.addEventListener(FULL_IMPORT_RECONCILIATION_EVENT, () => openImportReconciliation());
}

export default {
    buildLocalReconciliationViewModel,
    refreshProjectReconciliationSnapshot,
    getProjectReconciliationSnapshot,
    renderProjectReconciliationBanner,
    renderProjectReconciliationSettingsAction,
    openProjectReconciliation,
    closeProjectReconciliation,
    buildImportReconciliationViewModel,
    openImportReconciliation,
    closeImportReconciliation,
    registerProjectReconciliationGlobals
};
