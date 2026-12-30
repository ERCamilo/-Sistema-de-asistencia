// REQ-R4B-03: persistent reconciliation state and entry points without the modal.
import { createLazyModule, openLazyModule } from '../../utils/LazyModule.js';
import { ensureCss } from '../../utils/LazyCss.js';
import { escapeHTML } from '../../utils/Sanitize.js';
import { state } from '../../core/AppState.js';
import { eventBus } from '../../core/Events.js';
import indexedDBService from '../../services/IndexedDBService.js';
import { isProjectsEnabled } from '../../config/FeatureFlags.js';
import { projectSetupService } from './ProjectSetupService.js';
import { diagnoseExtendedProjectData } from './ProjectExtendedDiagnostics.js';
import { applyProjectConflictArchive, projectConflictArchiveStore } from './ProjectConflictArchive.js';
import { PROJECT_STATUS } from './Project.js';
import { analyzeProjectOwnership, CLASSIFICATION } from './ProjectOwnershipReconciliation.js';
import { findDuplicateCandidates, countAttendanceByEmployee } from './ProjectDuplicateCandidates.js';
import { FULL_IMPORT_RECONCILIATION_EVENT } from '../export/ExportController.js';

const modal = createLazyModule(() => import('./ProjectReconciliationUI.js'));
const ACTIONABLE = new Set([CLASSIFICATION.LEGACY_UNSCOPED, CLASSIFICATION.EXPLICIT_ORPHAN, CLASSIFICATION.PENDING]);
let snapshot = emptySnapshot();
export { snapshot as reconciliationSnapshot };
let refreshGeneration = 0;
let registered = false;

function emptySnapshot() {
    return {
        enabled: false, projectPayrollConfigs: [], payrollClosures: [], projects: [], activeProjects: [], employeeRows: [],
        otherIssues: [], diagnosticIssues: [], diagnosticReadErrors: [], pettyCashRows: [], pettyCashProjects: [], pendingEmployeeCount: 0,
        orphanAttendanceKeys: [], totalPendingCount: 0, validEmployeeCount: 0, issueCount: 0,
        pendingCases: [], archivedCases: [], archivedCount: 0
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

export function reconciliationSignature(model) {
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
function buildEmployeeRows(issues, employeeById) {
    const rowById = new Map();

    for (const issue of issues) {
        if (issue.collection !== 'employees') continue;
        const id = String(issue.employeeId || issue.record?.id || '');
        const employee = employeeById.get(id) || issue.record;
        if (!id || !employee) continue;
        rowById.set(id, {
            id, employee, employeeIssue: issue, attendanceIssues: [],
            projectIds: new Set(issue.projectId ? [issue.projectId] : [])
        });
    }

    for (const issue of issues) {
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

    return [...rowById.values()].map(row => ({
        ...row,
        projectIds: [...row.projectIds],
        status: row.employeeIssue?.status || row.attendanceIssues[0]?.status || null,
        attendanceIssueCount: row.attendanceIssues.length
    })).sort((a, b) => numericEmployeeCompare(a.employee, b.employee));
}

export function buildLocalReconciliationViewModel(appState, projectState) {
    if (!projectState?.enabled) return emptySnapshot();
    const projects = Array.isArray(projectState.projects) ? projectState.projects : [];
    const defaultProjectId = projectState.defaultProjectId || null;
    const analysis = analyzeProjectOwnership(appState, projects, { enabled: true, defaultProjectId });
    const employeeById = new Map((appState?.employees || []).map(emp => [String(emp?.id || ''), emp]));
    const employeeRows = buildEmployeeRows(analysis.issues.filter(actionable), employeeById);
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
        eventBus.emit('project-reconciliation:snapshot');
    }
    return snapshot;
}
export function getProjectReconciliationSnapshot() {
    return snapshot;
}

export function renderProjectReconciliationBanner() {
    if (!snapshot.enabled || snapshot.totalPendingCount <= 0 && !snapshot.diagnosticReadErrors.length) return '';
    ensureCss('projects-p2p');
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
    if (snapshot.diagnosticReadErrors.length && !snapshot.totalPendingCount) {
        return '<button type="button" class="stg-action r07-recon-settings-action" data-settings-action="open-project-reconciliation">Reintentar revisión de datos</button>';
    }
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
async function refreshAndRenderIfChanged() {
    const before = reconciliationSignature(snapshot);
    await refreshProjectReconciliationSnapshot();
    if (before !== reconciliationSignature(snapshot) && typeof window?.render === 'function') {
        window.render();
    }
}

function queueRefresh() {
    setTimeout(() => refreshAndRenderIfChanged(), 0);
}

export function openProjectReconciliation(options) {
    ensureCss('projects-p2p');
    return openLazyModule(modal, ui => ui.openProjectReconciliation(options), 'Reconciliación de obras');
}

export function openImportReconciliation() {
    ensureCss('projects-p2p');
    return openLazyModule(modal, ui => ui.openImportReconciliation(), 'Reconciliación de importación');
}

export function registerProjectReconciliationGlobals() {
    if (registered || typeof window === 'undefined') return;
    registered = true;
    window.openProjectReconciliation = openProjectReconciliation;
    window.closeProjectReconciliation = () => modal.peek()?.closeProjectReconciliation();
    window.refreshProjectReconciliation = refreshProjectReconciliationSnapshot;
    window.openImportReconciliation = openImportReconciliation;
    window.closeImportReconciliation = () => modal.peek()?.closeImportReconciliation();
    window.addEventListener('app:ready', queueRefresh);
    window.addEventListener('projects:setup-changed', queueRefresh);
    window.addEventListener('projects:created', queueRefresh);
    eventBus.on('data:saved', queueRefresh);
    window.addEventListener(FULL_IMPORT_RECONCILIATION_EVENT, openImportReconciliation);
}
