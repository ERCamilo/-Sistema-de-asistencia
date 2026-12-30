import { ensureCss } from '../../utils/LazyCss.js';
/**
 * OnboardingPreview.js — arnés/host del onboarding v2. Monta un overlay fijo con
 * renderOnboarding/handleAction sobre un estado restaurado de localStorage
 * ('onboarding-pos'). Dos modos de apertura:
 *   - mode 'preview' (default): desde Ajustes → Tests, con badge "VISTA PREVIA".
 *   - mode 'live': arranque real de la app vía launchOnboardingV2, sin badge.
 * El RENDER de la app queda aislado (nunca llama al RenderManager global), pero las
 * cuatro opciones de elección ejecutan acciones REALES vía OnboardingActions con
 * deps por defecto. El progreso se persiste vía OnboardingCore (saveProgress), así
 * que cerrar a mitad de flujo permite retomarlo después.
 *
 * Reopen safety: al abrir se snapshottea el valor previo de 'onboardingCompleted';
 * si el cierre NO proviene de completar el flujo en esta sesión (choice action /
 * applySetup / skip → notifyCompleted), el snapshot se restaura al cerrar, para que
 * cerrar a mitad no marque al usuario como "ya onboarded" ni resucite la guía en
 * cada recarga cuando ya la había completado antes.
 */
import { defaultState, saveProgress, restoreProgress, clearProgress, navNext, navBack, canAdvance, SETUP_TOTAL } from './OnboardingCore.js';
import { renderOnboarding, handleAction } from './OnboardingView.js';
import { executeChoiceAction, markCompleted, COMPLETED_KEY } from './OnboardingActions.js';
import { applySetup } from './OnboardingApply.js';
import { projectSetupService } from '../../features/projects/ProjectSetupService.js';

let overlayEl = null;
let st = null;
let escHandler = null;
let running = false;
let prevFocus = null;
let hostMode = 'preview';
let completedSnapshot = null;
let justCompleted = false;

/* Accesibilidad del diálogo: foco atrapado dentro del overlay mientras está abierto. */
const FOCUSABLE_SEL = 'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])';
export function getOverlayFocusable(root) {
    return Array.from(root.querySelectorAll(FOCUSABLE_SEL));
}
export function trapTabKey(e, root) {
    const items = getOverlayFocusable(root);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (!root.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
    }
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

const CHOICE_SOURCES = ['demo', 'scratch', 'backup', 'google'];
const STATUS_OK = 'Ejecutando…';

const PREVIEW_BADGE = '<span style="display:inline-flex;align-items:center;height:26px;padding:0 11px;border-radius:20px;background:#334155;border:1px solid #475569;color:#e2e8f0;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap;">VISTA PREVIA · las acciones modifican datos reales</span>';

/* Chrome del overlay: estado async + botón de cierre siempre; el badge de vista
 * previa SOLO en modo preview (el arranque live es el onboarding de verdad). */
function buildChrome() {
    return '<div data-od-preview-chrome class="odv-topbar-chrome" style="display:flex;align-items:center;gap:10px;min-width:0;">'
        + '<span data-od-preview-status style="display:none;align-items:center;height:26px;padding:0 11px;border-radius:20px;background:#334155;border:1px solid #475569;color:#06b6d4;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap;"></span>'
        + (hostMode === 'preview' ? PREVIEW_BADGE : '')
        + '<button type="button" data-act="closePreview" aria-label="Cerrar guía" title="Cerrar guía" style="width:44px;height:44px;min-width:44px;min-height:44px;border-radius:10px;border:1px solid #475569;background:#1e293b;color:#94a3b8;cursor:pointer;display:flex;align-items:center;justify-content:center;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>'
        + '</div>';
}

function readCompletedFlag() {
    try { return localStorage.getItem(COMPLETED_KEY); } catch (e) { return null; }
}

function restoreCompletedFlag() {
    try {
        if (completedSnapshot === null) localStorage.removeItem(COMPLETED_KEY);
        else localStorage.setItem(COMPLETED_KEY, completedSnapshot);
    } catch (e) { /* storage no disponible */ }
}

/* Marca la finalización DENTRO de la sesión abierta (choice actions, applySetup o
 * skip): fija el flag en storage Y evita que el cierre posterior restaure el
 * snapshot anterior sobre lo recién completado. */
export function notifyCompleted(storage = localStorage) {
    justCompleted = true;
    markCompleted(storage);
}

function showStatus(text) {
    if (!overlayEl) return;
    const el = overlayEl.querySelector('[data-od-preview-status]');
    if (!el) return;
    el.textContent = text;
    el.style.display = 'inline-flex';
}

function setButtonsDisabled(disabled) {
    if (!overlayEl) return;
    overlayEl.querySelectorAll('button').forEach(b => {
        b.disabled = disabled;
        b.style.pointerEvents = disabled ? 'none' : '';
    });
}

async function resolveRecoveredProjectContext() {
    let state = await projectSetupService.getState();
    if (!state.ready) {
        const uid = typeof window !== 'undefined' ? (window.currentUser?.uid || null) : null;
        state = await projectSetupService.activate({ uid });
    }
    return state;
}

async function prepareRecoveredProjectStep(result) {
    st.readySummary = result?.summary || null;
    const projectState = await resolveRecoveredProjectContext();
    st.recoveredProjects = (projectState.projects || []).map(project => ({ id: project.id, name: project.name }));
    const suggestedName = String(projectState?.activeProject?.name || '').trim();
    st.projectName = suggestedName || String(st.readySummary?.company || '').trim() || 'Mi obra';
    st._projectError = null;
    st.phase = 'project';
    saveProgress(localStorage, st);
}

async function runProjectConfirm() {
    if (running || !st || !overlayEl || st.phase !== 'project') return;
    running = true;
    st._projectError = null;
    st._busy = true;
    renderPreview();
    showStatus(STATUS_OK);
    setButtonsDisabled(true);
    try {
        const projectState = await resolveRecoveredProjectContext();
        const desiredName = st.projectName.trim();
        if (!desiredName) throw new Error('Escribe el nombre del proyecto.');
        let finalState = projectState;
        if (String(projectState?.activeProject?.name || '').trim() !== desiredName) {
            finalState = await projectSetupService.renameActiveProject(desiredName);
        }
        st.readySummary = {
            ...(st.readySummary || {}),
            projectName: finalState?.activeProject?.name || desiredName
        };
        notifyCompleted();
        st.phase = 'ready';
        saveProgress(localStorage, st);
    } catch (err) {
        st._projectError = String((err && err.message) || err);
    } finally {
        running = false;
        if (!overlayEl || !st) return;
        st._busy = false;
        renderPreview();
    }
}

/* Ejecuta una opción de elección con sus deps REALES. Mientras corre: botones
 * deshabilitados + texto de estado; al completar se cierra el arnés; en error
 * se muestra la línea inline del choice (state._choiceError). */
async function runChoice(value) {
    if (running || !st || !overlayEl) return;
    running = true;
    st._choiceError = null;
    st._busy = true;
    renderPreview();
    showStatus(STATUS_OK);
    setButtonsDisabled(true);
    let result;
    try {
        result = await executeChoiceAction(value, st);
    } catch (err) {
        result = { completed: false, error: String((err && err.message) || err) };
    }
    running = false;
    if (!overlayEl || !st) return; // cerrado a mitad (Escape): nada más que tocar
    st._busy = false;
    if (result && result.completed) {
        // Backup/Google/demo marcan completado al terminar su acción. El host lo
        // difiere hasta confirmar Proyecto para que un reload no pueda saltar
        // esta nueva etapa obligatoria del onboarding.
        restoreCompletedFlag();
        try {
            await prepareRecoveredProjectStep(result);
            renderPreview();
            return;
        } catch (err) {
            st._choiceError = String((err && err.message) || err);
            renderPreview();
            return;
        }
    }
    st._choiceError = (result && result.error) || 'No se pudo completar la acción.';
    renderPreview();
}

/* "Finalizar" del setup: commit REAL vía applySetup (deps por defecto). Con
 * éxito avanza a 'listo' y re-renderiza SIN cerrar (el cierre queda para
 * "Entrar a la app"); en fallo muestra el error inline y se queda en setup. */
async function runFinish() {
    if (running || !st || !overlayEl) return;
    running = true;
    st._setupError = null;
    st._busy = true;
    renderPreview();
    showStatus(STATUS_OK);
    setButtonsDisabled(true);
    let result;
    try {
        result = await applySetup(st);
    } catch (err) {
        result = { applied: false, error: String((err && err.message) || err) };
    }
    running = false;
    if (!overlayEl || !st) return; // cerrado a mitad (Escape): nada más que tocar
    st._busy = false;
    if (result && result.applied) {
        notifyCompleted();
        navNext(st);
        saveProgress(localStorage, st);
        renderPreview();
        return;
    }
    st._setupError = (result && result.error) || 'No se pudo guardar la configuración.';
    renderPreview();
}

function renderPreview() {
    if (!overlayEl || !st) return;
    overlayEl.innerHTML = renderOnboarding(st, buildChrome());
}

function onOverlayClick(e) {
    if (!overlayEl || !st) return;
    const el = e.target.closest('[data-act]');
    if (!el || !overlayEl.contains(el)) return;
    const act = el.dataset.act;
    if (act === 'closePreview') { closeOnboardingPreview(); return; }
    /* "Saltar por ahora": completa sin elegir origen y cierra; en modo live el
     * cierre devuelve a la app normal. Limpia el progreso a mitad para que una
     * relanzación manual empiece de nuevo desde la bienvenida. */
    if (act === 'skipOnboarding') {
        clearProgress(localStorage);
        notifyCompleted(localStorage);
        closeOnboardingPreview();
        return;
    }
    /* En fase 'listo', "Entrar a la app" cierra el arnés (el core ya limpió storage). */
    if (act === 'next' && st.phase === 'ready') { closeOnboardingPreview(); return; }

    /* En fase 'choice': al presionar Continuar (act === 'next'):
     * Si eligió 'scratch': navNext pasa al paso 1 de setup (Configuración 1 / 7).
     * Si eligió demo / backup / google: ejecuta la acción async real y pasa a listo. */
    if (act === 'next' && st.phase === 'choice') {
        if (st.source && st.source !== 'scratch') {
            runChoice(st.source);
            return;
        }
    }

    /* Confirmación de proyecto tras restaurar backup/Google/demo. */
    if (act === 'next' && st.phase === 'project') { runProjectConfirm(); return; }

    /* Último paso del setup ("Finalizar"): commit real antes de pasar a 'listo'. */
    if (act === 'next' && st.phase === 'setup' && st.setupStep === SETUP_TOTAL) { runFinish(); return; }

    handleAction(act, el, st);
    saveProgress(localStorage, st);
    renderPreview();
}

function syncInputMirrors(inputEl, s) {
    if (!overlayEl || !inputEl || !s) return;
    const field = inputEl.dataset.field;
    const val = inputEl.value;
    handleAction('input', inputEl, s);
    saveProgress(localStorage, s);

    if (field === 'company') {
        const mirror = overlayEl.querySelector('[data-mirror="company"]');
        if (mirror) mirror.textContent = val.trim() || 'Constructora Horizon';
    } else if (field === 'posName') {
        const mirror = overlayEl.querySelector('[data-mirror="posName"]');
        if (mirror) mirror.textContent = val.trim() || 'Ayudante';
    } else if (field === 'posRate') {
        const mirror = overlayEl.querySelector('[data-mirror="dayRate"]');
        if (mirror) mirror.textContent = '$' + Math.round((parseFloat(val) || 0) * s.hours).toLocaleString('es-DO');
    }

    const hintMap = { 1: 'Escribe el nombre de la empresa', 2: 'Escribe el nombre del proyecto', 3: 'Selecciona al menos un día', 4: '', 5: 'Ponle nombre a la posición', 6: 'Agrega al menos un empleado', 7: '' };
    const hint = s.phase === 'setup' && !canAdvance(s) ? (hintMap[s.setupStep] || '')
        : (s.phase === 'choice' && !canAdvance(s) ? 'Elige una opción para continuar' : '');
    const hintEl = overlayEl.querySelector('[data-od-hint]');
    if (hintEl) hintEl.textContent = hint;

    const nextBtn = overlayEl.querySelector('[data-act="next"]');
    if (nextBtn) {
        const ok = canAdvance(s);
        nextBtn.style.opacity = ok ? '' : '.4';
        nextBtn.style.pointerEvents = ok ? '' : 'none';
        nextBtn.setAttribute('aria-disabled', ok ? 'false' : 'true');
    }
}

function onOverlayInput(e) {
    if (!overlayEl || !st) return;
    const el = e.target.closest('input[data-field]');
    if (!el || !overlayEl.contains(el)) return;
    syncInputMirrors(el, st);
}

/* Teclado del diálogo: Escape cierra, Tab cicla dentro del overlay y las flechas
 * navegan la guía solo cuando el foco no está en un control interactivo. */
function onOverlayKeydown(e) {
    if (!overlayEl || !st) return;
    if (e.key === 'Escape') {
        if (running) return;
        closeOnboardingPreview();
        return;
    }
    if (e.key === 'Tab') { trapTabKey(e, overlayEl); return; }
    const tag = e.target && e.target.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (e.key === 'Enter' && isInput) {
        e.preventDefault();
        if (st.phase === 'setup' && st.setupStep === 6 && st.newEmpName.trim()) {
            handleAction('addEmp', null, st);
            saveProgress(localStorage, st);
            renderPreview();
            const nameEl = overlayEl.querySelector('#f-empname');
            if (nameEl) nameEl.focus();
        } else if (canAdvance(st)) {
            if (st.phase === 'choice' && st.source && st.source !== 'scratch') {
                runChoice(st.source);
            } else if (st.phase === 'project') {
                runProjectConfirm();
            } else if (st.phase === 'setup' && st.setupStep === SETUP_TOTAL) {
                runFinish();
            } else {
                navNext(st);
                saveProgress(localStorage, st);
                renderPreview();
            }
        }
        return;
    }
    if (isInput || tag === 'BUTTON') return;
    if ((e.key === 'ArrowRight' || e.key === 'ArrowDown') && canAdvance(st)) {
        if (st.phase === 'choice' && st.source && st.source !== 'scratch') {
            runChoice(st.source);
        } else if (st.phase === 'setup' && st.setupStep === SETUP_TOTAL) {
            runFinish();
        } else {
            navNext(st);
            saveProgress(localStorage, st);
            renderPreview();
        }
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        navBack(st);
        saveProgress(localStorage, st);
        renderPreview();
    }
}

function mountOverlay() {
    overlayEl = document.createElement('div');
    overlayEl.id = 'onboarding-preview-overlay';
    overlayEl.setAttribute('role', 'dialog');
    overlayEl.setAttribute('aria-modal', 'true');
    overlayEl.setAttribute('aria-label', 'Configuración inicial de la aplicación');
    overlayEl.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(2,6,23,.86);overflow:auto;';
    document.body.appendChild(overlayEl);
    prevFocus = document.activeElement;
    overlayEl.addEventListener('click', onOverlayClick);
    overlayEl.addEventListener('input', onOverlayInput);
    // Atrás del sistema (AppHistory): paso anterior mientras exista; en el
    // primero se cierra como con Escape. Durante una acción en curso no hace nada.
    overlayEl.saHistoryBack = () => {
        if (!st) return false;
        if (running) return true;
        const position = s => `${s.phase}|${s.step}|${s.setupStep}`;
        const before = position(st);
        navBack(st);
        if (position(st) === before) return false;
        saveProgress(localStorage, st);
        renderPreview();
        return true;
    };
    escHandler = onOverlayKeydown;
    document.addEventListener('keydown', escHandler);
}

function unmountOverlay() {
    if (!overlayEl) return;
    running = false;
    overlayEl.removeEventListener('click', onOverlayClick);
    overlayEl.removeEventListener('input', onOverlayInput);
    overlayEl.remove();
    overlayEl = null;
    if (escHandler) {
        document.removeEventListener('keydown', escHandler);
        escHandler = null;
    }
}

function focusInitial() {
    const first = overlayEl && getOverlayFocusable(overlayEl)[0];
    if (first) first.focus();
}

export function showOnboardingPreview({ mode = 'preview' } = {}) {
    ensureCss('onboarding');
    if (overlayEl) { renderPreview(); return; }
    hostMode = mode === 'live' ? 'live' : 'preview';
    completedSnapshot = readCompletedFlag();
    justCompleted = false;
    st = restoreProgress(localStorage, defaultState());
    mountOverlay();
    renderPreview();
    focusInitial();
}

/* Arranque real desde app.js: mismo arnés, sin badge de vista previa. */
export const launchOnboardingV2 = showOnboardingPreview;

/* Cerrar a mitad de flujo conserva 'onboarding-pos': reabrir retoma desde ahí.
 * El flag 'onboardingCompleted' solo sobrevive al cierre si la sesión recién
 * completó el flujo (notifyCompleted); si no, se restaura el snapshot previo. */
export function closeOnboardingPreview() {
    const wasOpen = !!overlayEl;
    const finished = justCompleted;
    const back = prevFocus && typeof prevFocus.focus === 'function' ? prevFocus : null;
    unmountOverlay();
    prevFocus = null;
    st = null;
    if (wasOpen) {
        if (!finished) restoreCompletedFlag();
        justCompleted = false;
    }
    if (back && back.isConnected) back.focus();
}

export function resetOnboardingPreview() {
    clearProgress(localStorage);
    if (overlayEl) { st = defaultState(); renderPreview(); return; }
    showOnboardingPreview();
}

window.showOnboardingPreview = showOnboardingPreview;
window.closeOnboardingPreview = closeOnboardingPreview;
window.resetOnboardingPreview = resetOnboardingPreview;
window.launchOnboardingV2 = launchOnboardingV2;
