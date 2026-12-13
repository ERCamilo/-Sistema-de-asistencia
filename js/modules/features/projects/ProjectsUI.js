import { ensureCss } from '../../utils/LazyCss.js';
import { projectSetupService } from './ProjectSetupService.js';
import {
    mountProjectList,
    openProjectListModal,
    closeProjectListModal,
    renderProjectListHTML
} from './ProjectListUI.js';
import {
    mountProjectCreateForm,
    openProjectCreateModal,
    closeProjectCreateModal
} from './ProjectCreateUI.js';
import { mountProjectOnboarding } from './ProjectOnboarding.js';
import { attachProjectDialogA11y } from './ProjectDialogA11y.js';
import { openProjectReconciliation } from './ProjectReconciliationStatus.js';
import { isSettingsDraftDirty } from '../../ui/settings/SettingsDraftBar.js';
import { openProjectNameConflicts } from './ProjectNameConflictUI.js';
import { prepareStoredProjectNameConflicts, PROJECT_NAME_CONFLICT_EVENT } from './ProjectNameConflicts.js';
import { isProjectsEnabled, isProjectDuplicatesEnabled } from '../../config/FeatureFlags.js';
import { buildProjectPairReviews } from './ProjectDuplicateReview.js';
import { createLazyModule, openLazyModule } from '../../utils/LazyModule.js';
import { state as appState } from '../../core/AppState.js';

const projectDuplicates = createLazyModule(() => import('../../ui/ProjectDuplicatesScreenBoot.js'));
function openProjectDuplicatesScreen(options) {
    return openLazyModule(projectDuplicates, ui => ui.openProjectDuplicatesScreen(options), 'Obras repetidas');
}

const MODAL_ID = 'project-setup-modal';
let detachSetupDialogA11y = null;
const ICONS = Object.freeze({
    project: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V7l8-4 8 4v13"/><path d="M8 20v-5h8v5M8 9h.01M12 9h.01M16 9h.01"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'
});

function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[ch]));
}

function modal() { return document.getElementById(MODAL_ID); }
function body() { return modal()?.querySelector('[data-project-setup-body]'); }
function notify(message, type = 'info') { window.showNotification?.(message, type); }
function emitChanged(detail = {}) { window.dispatchEvent(new CustomEvent('projects:setup-changed', { detail })); }

function shell() {
    if (modal()) return;
    const el = document.createElement('div');
    el.id = MODAL_ID;
    el.className = 'project-shell-overlay';
    el.innerHTML = `
        <section class="project-shell" role="dialog" aria-modal="true" aria-labelledby="project-setup-title">
            <header class="project-shell-header">
                <div class="project-shell-identity">${ICONS.project}</div>
                <div class="project-shell-heading">
                    <h2 id="project-setup-title" class="project-shell-title">Configuración de proyectos</h2>
                    <div class="project-shell-subtitle">Administra el proyecto de trabajo activo y tus demás obras.</div>
                </div>
                <button type="button" class="project-icon-btn" data-project-setup-close aria-label="Cerrar">${ICONS.close}</button>
            </header>
            <div class="project-shell-body" data-project-setup-body></div>
        </section>`;
    el.querySelector('[data-project-setup-close]').addEventListener('click', closeProjectSetupModal);
    el.addEventListener('click', event => { if (event.target === el) closeProjectSetupModal(); });
    document.body.appendChild(el);
    detachSetupDialogA11y?.({ restoreFocus: false });
    detachSetupDialogA11y = attachProjectDialogA11y(el, { onEscape: closeProjectSetupModal });
}

function primary(label, attrs = '') {
    return `<button type="button" class="project-action is-primary" ${attrs}>${label}</button>`;
}

/** Pares de obras que parecen la misma. Nunca rompe el modal: ante un fallo, cero. */
function countRepeatedProjects(setup) {
    if (!isProjectDuplicatesEnabled()) return 0;
    try {
        return buildProjectPairReviews({
            projects: setup.projects || [],
            employees: appState.employees || [],
            attendance: appState.attendance || {},
            defaultProjectId: setup.defaultProjectId || ''
        }).length;
    } catch (error) {
        console.warn('Obras repetidas: no se pudo comparar:', error?.message || error);
        return 0;
    }
}

async function renderState() {
    shell();
    const state = await projectSetupService.getState();
    if (!state.enabled) {
        body().innerHTML = `
            <div class="project-notice is-warning">
                <strong>Proyectos está desactivado</strong>
                <p>Al activarlo, SA creará o recuperará el proyecto inicial y asociará de forma aditiva los datos actuales a ese proyecto. La migración intenta crear un respaldo previo cuando hay sesión disponible y puede reanudarse sin duplicar el proceso.</p>
            </div>
            <p class="project-help">No se creará un identificador a partir del nombre de la empresa. Después podrás crear otras obras y cambiar entre ellas.</p>
            <div class="project-actions is-stacked" style="margin-top:14px">${primary('Activar Proyectos y preparar el proyecto actual', 'data-project-activate')}</div>
            <div class="project-status-line" data-project-setup-status aria-live="polite"></div>`;
        body().querySelector('[data-project-activate]').addEventListener('click', activateProjects);
        return;
    }

    if (!state.ready || !state.activeProject) {
        body().innerHTML = `
            <div class="project-notice is-danger">
                <strong>No se pudo resolver un proyecto activo</strong>
                <p>La aplicación permanecerá bloqueada para transferencias hasta recuperar un contexto de proyecto válido.</p>
            </div>
            <div class="project-actions is-stacked" style="margin-top:14px">${primary('Reintentar inicialización', 'data-project-retry')}</div>
            <div class="project-status-line" data-project-setup-status aria-live="polite"></div>`;
        body().querySelector('[data-project-retry]').addEventListener('click', activateProjects);
        return;
    }

    const project = state.activeProject;
    const pendingNames = state.projects.filter(row => row.metadata?.nameConflict).length;
    const repeated = countRepeatedProjects(state);
    body().innerHTML = `
        ${repeated ? `<div class="project-notice is-warning" data-project-duplicates><strong>${repeated} posible${repeated === 1 ? '' : 's'} obra${repeated === 1 ? '' : 's'} repetida${repeated === 1 ? '' : 's'}</strong><p>Hay obras con casi el mismo personal. Revísalas antes de que se acumulen datos en las dos.</p><div class="project-actions" style="margin-top:10px">${primary('Revisar obras repetidas', 'data-project-duplicates-open')}</div></div>` : ''}
        ${pendingNames ? `<div class="project-notice is-warning"><strong>${pendingNames} nombre${pendingNames === 1 ? '' : 's'} pendiente${pendingNames === 1 ? '' : 's'}</strong><div class="project-actions" style="margin-top:10px">${primary('Resolver nombres', 'data-project-resolve-names')}</div></div>` : ''}
        <div class="project-active-card">
            <div class="project-kicker">Proyecto activo</div>
            <div class="project-active-name">${esc(project.name)}</div>
            ${state.defaultProjectId === project.id ? '<div class="project-meta">Proyecto inicial / predeterminado</div>' : ''}
            <details class="project-tech-details"><summary>Detalles técnicos</summary><code>${esc(project.id)}</code></details>
        </div>
        <div class="project-field">
            <label for="project-active-name-input">Nombre del proyecto</label>
            <input id="project-active-name-input" data-project-name maxlength="80" value="${esc(project.name)}" autocomplete="off">
        </div>
        <div class="project-actions is-stacked" style="margin-top:10px">${primary('Guardar nombre', 'data-project-rename')}</div>
        <div class="project-status-line" data-project-setup-status aria-live="polite"></div>
        <section class="project-section" data-project-list-section>
            <div class="project-section-head">
                <h3 class="project-section-title">Tus proyectos</h3>
                <button type="button" class="project-action is-secondary" data-project-create-open>${ICONS.plus}<span>Nuevo proyecto</span></button>
            </div>
            <div data-project-create-slot style="display:none;margin-bottom:14px"></div>
            <div data-project-list-container></div>
        </section>
        <section class="project-section" aria-label="Asignaciones de obra">
            <div class="project-section-head"><h3 class="project-section-title">Asignaciones de obra</h3></div>
            <p class="project-help">Comprueba si hay empleados sin obra o relaciones que requieren revisión.</p>
            <div class="project-actions is-stacked">${primary('Revisar asignaciones', 'data-project-review-assignments')}</div>
        </section>`;
    body().querySelector('[data-project-duplicates-open]')?.addEventListener('click', () => {
        closeProjectSetupModal();
        openProjectDuplicatesScreen({ onClose: () => setTimeout(openProjectSetupModal, 320) })
            .catch(error => notify(`No se pudieron revisar las obras: ${error.message || error}`, 'error'));
    });
    body().querySelector('[data-project-resolve-names]')?.addEventListener('click', () => {
        closeProjectSetupModal();
        openProjectNameConflicts().catch(error => notify(error.message, 'error'));
    });
    body().querySelector('[data-project-review-assignments]').addEventListener('click', async event => {
        const button = event.currentTarget;
        if (button.disabled) return;
        button.disabled = true;
        closeProjectSetupModal();
        try {
            await openProjectReconciliation({
                onClose: () => setTimeout(openProjectSetupModal, 320)
            });
        } catch (error) {
            notify(`No se pudieron revisar las asignaciones: ${error.message || error}`, 'error');
            await openProjectSetupModal();
        }
    });
    body().querySelector('[data-project-rename]').addEventListener('click', renameProject);
    const listContainer = body()?.querySelector('[data-project-list-container]');
    const createSlot = body()?.querySelector('[data-project-create-slot]');
    const createBtn = body()?.querySelector('[data-project-create-open]');

    let listHandle = null;
    if (listContainer) {
        listHandle = mountProjectList(listContainer, {
            projects: state.projects,
            activeProjectId: state.activeProjectId,
            defaultProjectId: state.defaultProjectId,
            allowSwitch: true,
            setupService: projectSetupService,
            onSwitchProject: async (targetId, button) => {
                const status = body()?.querySelector('[data-project-setup-status]');
                if (typeof isSettingsDraftDirty === 'function' && isSettingsDraftDirty()) {
                    const msg = 'Hay cambios sin guardar en la configuración. Guarda o cancela los cambios manualmente antes de cambiar de proyecto.';
                    if (status) { status.textContent = msg; status.className = 'project-status-line is-error'; }
                    notify(msg, 'warning');
                    return;
                }
                if (button) { button.disabled = true; button.textContent = 'Cambiando…'; }
                if (status) { status.textContent = 'Cambiando de proyecto…'; status.className = 'project-status-line'; }
                try {
                    const result = await projectSetupService.switchActiveProject(targetId);
                    if (result?.stale) return;
                    emitChanged({ projectId: result.activeProjectId, switched: true });
                    notify(`Proyecto activo: ${result.activeProject?.name || result.activeProjectId}`, 'success');
                    window.render?.();
                    await renderState();
                } catch (error) {
                    if (status) { status.textContent = `Error: ${error.message || error}`; status.className = 'project-status-line is-error'; }
                    notify(String(error.message || error), 'error');
                } finally {
                    if (button) button.disabled = false;
                }
            }
        });
    }

    let isCreateOpen = false;
    const closeCreate = () => {
        isCreateOpen = false;
        if (createSlot) { createSlot.style.display = 'none'; createSlot.innerHTML = ''; }
    };
    const openCreate = () => {
        isCreateOpen = true;
        if (!createSlot) return;
        createSlot.style.display = 'block';
        // R07 UX: todas las entradas visibles de “Nuevo proyecto” deben
        // pasar por el mismo onboarding. El formulario plano se conserva sólo
        // como API de compatibilidad, pero no puede crear una obra y dejar al
        // usuario operando silenciosamente en la obra anterior.
        mountProjectOnboarding(createSlot, {
            setupService: projectSetupService,
            onSuccess: async (createdProject, nextState) => {
                closeCreate();
                const freshState = nextState || await projectSetupService.getState();
                listHandle?.update({
                    projects: freshState.projects,
                    activeProjectId: freshState.activeProjectId,
                    defaultProjectId: freshState.defaultProjectId
                });
                emitChanged({ projectId: freshState.activeProjectId, createdProject: createdProject.id });
                notify(`Proyecto activo: ${freshState.activeProject?.name || freshState.activeProjectId}`, 'success');
                window.render?.();
                await renderState();
            },
            onCancel: closeCreate
        });
    };
    createBtn?.addEventListener('click', () => { if (isCreateOpen) closeCreate(); else openCreate(); });
}

async function activateProjects() {
    const status = body()?.querySelector('[data-project-setup-status]');
    const button = body()?.querySelector('[data-project-activate], [data-project-retry]');
    if (button) { button.disabled = true; button.textContent = 'Preparando proyecto…'; }
    if (status) { status.textContent = 'Inicializando infraestructura y verificando el contexto…'; status.className = 'project-status-line'; }
    try {
        const state = await projectSetupService.activate({ uid: window.currentUser?.uid || null });
        emitChanged({ projectId: state.activeProjectId, enabled: true });
        notify(`Proyecto activo: ${state.activeProject?.name || state.activeProjectId}`, 'success');
        window.render?.();
        await renderState();
    } catch (error) {
        if (status) { status.textContent = `Error: ${error.message || error}`; status.className = 'project-status-line is-error'; }
        if (button) { button.disabled = false; button.textContent = 'Reintentar'; }
    }
}

async function renameProject() {
    const input = body()?.querySelector('[data-project-name]');
    const status = body()?.querySelector('[data-project-setup-status]');
    try {
        const state = await projectSetupService.renameActiveProject(input?.value || '');
        emitChanged({ projectId: state.activeProjectId, renamed: true });
        notify(`Proyecto actualizado: ${state.activeProject?.name}`, 'success');
        window.render?.();
        await renderState();
    } catch (error) {
        if (status) { status.textContent = `Error: ${error.message || error}`; status.className = 'project-status-line is-error'; }
    }
}

export function closeProjectSetupModal() {
    detachSetupDialogA11y?.();
    detachSetupDialogA11y = null;
    modal()?.remove();
}
export async function openProjectSetupModal() {
    ensureCss('projects-p2p');
    try { shell(); await renderState(); }
    catch (error) { notify(String(error.message || error), 'error'); }
}

export function registerProjectSetupGlobals() {
    window.getProjectSetupState = () => projectSetupService.getState();
    window.openProjectSetupModal = openProjectSetupModal;
    window.closeProjectSetupModal = closeProjectSetupModal;
    window.openProjectListModal = options => {
        ensureCss('projects-p2p');
        return openProjectListModal(options);
    };
    window.closeProjectListModal = closeProjectListModal;
    window.mountProjectList = mountProjectList;
    window.renderProjectList = mountProjectList;
    window.openProjectCreateModal = openProjectCreateModal;
    window.closeProjectCreateModal = closeProjectCreateModal;
    window.mountProjectCreateForm = mountProjectCreateForm;
    window.switchActiveProject = (id) => projectSetupService.switchActiveProject(id);
    window.openProjectNameConflicts = openProjectNameConflicts;
    window.openProjectDuplicatesScreen = openProjectDuplicatesScreen;
    // No resolver/crear un default antes de hidratar la app. Aquí solo se
    // distinguen nombres de las obras que ya existen en el dispositivo.
    if (isProjectsEnabled()) {
        prepareStoredProjectNameConflicts().then(rows => {
            if (rows.length) window.dispatchEvent(new CustomEvent(PROJECT_NAME_CONFLICT_EVENT));
        }).catch(() => {});
    }
}

export const switchActiveProject = (id) => projectSetupService.switchActiveProject(id);
export { openProjectListModal, closeProjectListModal, mountProjectList, renderProjectListHTML, openProjectCreateModal, closeProjectCreateModal, mountProjectCreateForm };
export default { openProjectSetupModal, closeProjectSetupModal, openProjectListModal, closeProjectListModal, mountProjectList, renderProjectListHTML, openProjectCreateModal, closeProjectCreateModal, mountProjectCreateForm, switchActiveProject, registerProjectSetupGlobals };
