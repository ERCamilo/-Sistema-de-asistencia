import { getEntityScope, peekEntityScope, entityInScope, subscribeActiveProject } from '../features/projects/ProjectContext.js';
import { projectStore } from '../features/projects/ProjectStore.js';
import { getActivePayrollSettings, getActiveDayHours, ACTIVE_PAYROLL_SETTING_FIELDS } from '../features/payroll/ActivePayrollSettings.js';
import { getLocalOwnerUid } from './LocalDataOwner.js';
import { indexedDBService } from './IndexedDBService.js';
import { auth, onAuthStateChanged } from '../data/firebase.js';
import { isFullImportIsolationInProgress, isLocalDataWipeInProgress, isProjectRepairIsolationInProgress } from './PersistenceService.js';
import { saApiClient } from './SaApiClient.js';
import { requireConnection } from './SaLinkReview.js';

export function activeData(state, scope, project, config, allClosures) {
    if (!scope?.enabled || !scope.projectId || !scope.defaultProjectId || project?.id !== scope.projectId ||
        project.status !== 'active' || project.deletedAt != null || (config && config.projectId !== scope.projectId)) {
        throw new Error('Selecciona una obra activa y comprueba su configuración.');
    }
    if (!Array.isArray(allClosures)) throw new Error('No se pudieron comprobar los cierres de nómina.');
    const visible = rows => (rows || []).filter(item => item && item.deletedAt == null && entityInScope(item, scope));
    const settings = {};
    const effective = getActivePayrollSettings(state);
    for (const field of ACTIVE_PAYROLL_SETTING_FIELDS) settings[field] = config?.[field] ?? effective[field];
    const payrollClosures = visible(allClosures);
    return {
        saProjectId: scope.projectId, projectName: project.name, scope, settings,
        employees: visible(state.employees), positions: visible(state.positions), leaders: visible(state.leaders),
        dayHoursConfig: config?.dayHours ?? getActiveDayHours(state), payrollClosures,
        localClosures: payrollClosures.filter(row => row.status === 'closed'), attendance: state.attendance
    };
}

export async function activeConnection({ state, detached, needDestination = false }) {
    const user = auth.currentUser;
    if (!user?.uid || user.isAnonymous) return { problem: {
        message: 'Inicia sesión con tu cuenta de Google para ver las obras a las que tienes acceso.',
        label: 'Iniciar sesión con Google', action: () => window.loginWithGoogle?.()
    } };
    const scope = await getEntityScope();
    const origin = scope?.projectId;
    if (!scope?.enabled || !origin || !scope.defaultProjectId) return { problem: {
        message: 'Selecciona la obra de SA que quieres conectar.', label: 'Configurar proyecto',
        action: () => window.openProjectSetupModal?.()
    } };
    const current = () => auth.currentUser?.uid === user.uid && !auth.currentUser.isAnonymous && state.isDataLoaded &&
        getLocalOwnerUid() === user.uid && !detached() && peekEntityScope().projectId === origin &&
        !isFullImportIsolationInProgress() && !isLocalDataWipeInProgress() && !isProjectRepairIsolationInProgress();
    const assertCurrent = () => {
        if (!current()) throw new Error('Comprueba que la obra y los datos cargados corresponden a tu cuenta. Vuelve a abrir Conexiones.');
    };
    const readCurrent = async () => {
        assertCurrent();
        const [next, project, config, closures] = await Promise.all([
            getEntityScope(), projectStore.get(origin), indexedDBService.get('projectPayrollConfigs', origin),
            indexedDBService.getAll('payrollClosures')
        ]);
        assertCurrent();
        if (next.projectId !== origin || next.defaultProjectId !== scope.defaultProjectId) throw new Error('La obra activa cambió.');
        return activeData(state, next, project, config, closures);
    };
    const observe = close => {
        const check = () => { if (!current()) close(); };
        const stopAuth = onAuthStateChanged(auth, check);
        const stopProject = subscribeActiveProject(check);
        return () => { stopAuth?.(); stopProject?.(); };
    };
    const destination = needDestination ? await requireConnection(saApiClient, origin) : null;
    return { ...await readCurrent(), readCurrent, observe, assertCurrent, destination };
}
