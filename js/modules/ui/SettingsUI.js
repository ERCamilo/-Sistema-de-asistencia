import { openWhatsNew, checkAppUpdates, openInterfaceRepair } from './AppUpdates.js';
import { DateUtils } from '../utils/DateUtils.js';
import icons from './IconSystem.js';
import { state, stateManager } from '../core/AppState.js';
import { saveApplicationData } from '../services/PersistenceService.js';
import { APP_CONFIG } from '../config/Config.js';
import { syncBackToTop } from './BackToTop.js';
import { SettingsGeneralTab } from './settings/SettingsGeneralTab.js';
import {
    SETTINGS_DRAFT_FIELD_IDS,
    isSettingsDraftDirty,
    captureSettingsDraft,
    restoreSettingsDraft,
    refreshSettingsDraftBar,
    discardSettingsDraft,
    guardSettingsDraftOnLeave
} from './settings/SettingsDraftBar.js';
import { SettingsDataTab } from './settings/SettingsDataTab.js';
import { SettingsTabCalendar } from './settings/SettingsCalendarTab.js';
import { SettingsTestsTab } from './settings/SettingsTestsTab.js';
import { openNfcReadTest } from './settings/NfcReadTest.js';
import { createVersionTapper, isDeveloperMode, setDeveloperMode, versionTapMessage } from './settings/DeveloperMode.js';
import './onboarding/OnboardingPreview.js';
import { openSafeModalPreview } from './ModalPreviewGallery.js';
import { openSafeNotificationPreview } from './NotificationPreviewGallery.js';
import { translateError } from '../services/ErrorTranslator.js';
import { logError } from '../services/ErrorLog.js';
import {
    buildDefaultMiniAttendanceAliasScope,
    miniAttendanceAliasStore
} from '../services/MiniAttendanceAliasStore.js';
import { getLocalOwnerUid } from '../services/LocalDataOwner.js';
import { escapeAttr, escapeHTML } from '../utils/Sanitize.js';
import { DOMDiff } from '../utils/DOMDiff.js';
import { clearSettingsFormErrors, refreshSettingsFormErrors, showSettingsFormError } from './settings/SettingsFormFeedback.js';
import { StorageSummary, SyncCard, SyncSummary, getSettingsSyncStatus, attachSettingsDiagnostics, refreshDeviceSettingsDiagnostics } from './settings/SettingsDiagnostics.js';
import {
    DATA_SECTION_BY_ID,
    GENERAL_SECTION_BY_ID,
    TESTS_SECTION_BY_ID,
    buildDataSubtitles,
    buildGeneralSubtitles,
    buildTestsSubtitles,
    searchSettings,
    settingsIcon
} from './settings/SettingsNavigationModel.js';
export { SyncCard, refreshDeviceSettingsDiagnostics } from './settings/SettingsDiagnostics.js';

// ============================================
// NAVEGACIÓN ANDROID DEL MENÚ DE AJUSTES (estado local, no AppState)
// ============================================
const _nav = {
    lastTab: null,
    sections: { general: null, data: null, tests: null },
    searchQuery: '',
    pendingSection: null,
    pendingFocusId: null
};

function _hasDrilldownHub(tab) {
    return tab === 'general' || tab === 'data' || tab === 'tests';
}

const _PUSH_DURATION_MS = 280;
const _PUSH_EASING = 'cubic-bezier(0.2, 0, 0, 1)';
let _activePushCleanup = null;

function _prefersReducedMotion() {
    return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

function _cancelPushTransition() {
    if (typeof _activePushCleanup === 'function') {
        const fn = _activePushCleanup;
        _activePushCleanup = null;
        fn();
    }
}

function _stripGhostAttrs(root) {
    const ATTRS = ['id', 'for', 'name', 'data-settings-panel', 'data-settings-hub', 'data-history-layer', 'data-history-close', 'data-settings-action'];
    const queue = [root];
    while (queue.length) {
        const node = queue.shift();
        if (node?.removeAttribute) {
            for (const attr of ATTRS) node.removeAttribute(attr);
        }
        if (node?.children) queue.push(...node.children);
    }
}

function _resolveSurfaceBg(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        const bg = typeof window !== 'undefined' && window.getComputedStyle?.(cur)?.backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return bg;
        cur = cur.parentElement;
    }
    return '#000000';
}

export function _resetSettingsNavState() {
    _cancelPushTransition();
    _nav.lastTab = null;
    _nav.sections.general = null;
    _nav.sections.data = null;
    _nav.sections.tests = null;
    _nav.searchQuery = '';
    _nav.pendingSection = null;
    _nav.pendingFocusId = null;
}

function _currentSettingsTab(doc = document) {
    const screen = doc.getElementById('settings-screen');
    return screen?.dataset.settingsDraftTab || getState()?.settingsActiveTab || 'general';
}

function _syncSectionView(tab, sectionId, doc = document) {
    const screen = doc.getElementById('settings-screen');
    if (!screen) return;
    const activeSection = sectionId || null;
    const searching = Boolean(_nav.searchQuery.trim());

    screen.dataset.settingsView = activeSection ? 'section' : 'hub';
    screen.dataset.settingsActiveSection = activeSection || '';

    const hub = screen.querySelector(`[data-settings-hub="${tab}"]`);
    if (hub) hub.hidden = searching || Boolean(activeSection);

    for (const panel of screen.querySelectorAll('[data-settings-panel]')) {
        const isTarget = !searching && panel.dataset.settingsPanel === activeSection;
        panel.hidden = !isTarget;
        if (isTarget) panel.setAttribute('data-history-layer', 'on');
        else panel.removeAttribute('data-history-layer');
    }

    if (tab === 'data') {
        const status = doc.getElementById('settings-device-status');
        if (status) status.hidden = searching || Boolean(activeSection);
    }

    const appCard = screen.querySelector('[data-settings-app-card]');
    if (appCard) appCard.hidden = searching || Boolean(activeSection);
}

function _transitionSectionPush(tab, targetSection, direction, doc = document, { onSettled } = {}) {
    _cancelPushTransition();
    const screen = doc.getElementById('settings-screen');
    const tabBody = screen?.querySelector('[data-settings-tab-body]');
    const outgoingEl = direction === 'forward'
        ? screen?.querySelector(`[data-settings-hub="${tab}"]`)
        : [...(screen?.querySelectorAll('[data-settings-panel]') || [])].find(el => !el.hidden);

    const canAnimate = Boolean(
        !_prefersReducedMotion()
        && tabBody
        && outgoingEl
        && !outgoingEl.hidden
        && typeof outgoingEl.animate === 'function'
        && (outgoingEl.getBoundingClientRect?.().height || 0) > 0
    );

    if (!canAnimate) {
        _syncSectionView(tab, targetSection, doc);
        onSettled?.();
        return;
    }

    const outH = outgoingEl.getBoundingClientRect().height;
    const beforeTop = tabBody.getBoundingClientRect().top;
    if ((screen.getBoundingClientRect?.().top ?? 0) < 0) {
        screen.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    }
    const afterTop = tabBody.getBoundingClientRect().top;
    const offsetY = Math.min(0, beforeTop - afterTop);

    const isForward = direction === 'forward';
    const ghost = doc.createElement('div');
    ghost.className = `stg-push-ghost ${isForward ? 'is-under' : 'is-over'}`;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.top = `${offsetY}px`;
    const clone = outgoingEl.cloneNode(true);
    _stripGhostAttrs(clone);
    ghost.appendChild(clone);
    tabBody.appendChild(ghost);

    _syncSectionView(tab, targetSection, doc);

    const incomingEl = isForward
        ? [...(screen?.querySelectorAll('[data-settings-panel]') || [])].find(el => el.dataset.settingsPanel === targetSection)
        : screen?.querySelector(`[data-settings-hub="${tab}"]`);

    if (!incomingEl || typeof incomingEl.animate !== 'function') {
        ghost.remove();
        onSettled?.();
        return;
    }

    const inH = incomingEl.getBoundingClientRect?.().height || 0;
    const visibleOutH = Math.max(0, outH + offsetY);
    const stageH = Math.ceil(Math.max(visibleOutH, inH));
    const surfaceBg = _resolveSurfaceBg(screen);

    tabBody.classList.add('is-pushing');
    if (stageH > 0) tabBody.style.minHeight = `${stageH}px`;
    incomingEl.classList.add('stg-push-active', isForward ? 'is-over' : 'is-under');

    if (isForward) {
        if (stageH > 0) incomingEl.style.minHeight = `${stageH}px`;
        incomingEl.style.background = surfaceBg;
    } else {
        ghost.style.minHeight = `${Math.ceil(Math.max(outH, stageH - offsetY))}px`;
        ghost.style.background = surfaceBg;
    }

    const ghostFrames = isForward
        ? [{ transform: 'translateX(0%)', opacity: 1 }, { transform: 'translateX(-26%)', opacity: 0.45 }]
        : [{ transform: 'translateX(0%)' }, { transform: 'translateX(100%)' }];
    const incomingFrames = isForward
        ? [{ transform: 'translateX(100%)' }, { transform: 'translateX(0%)' }]
        : [{ transform: 'translateX(-26%)', opacity: 0.45 }, { transform: 'translateX(0%)', opacity: 1 }];

    const timing = { duration: _PUSH_DURATION_MS, easing: _PUSH_EASING, fill: 'both' };
    const animGhost = ghost.animate(ghostFrames, timing);
    const animIncoming = incomingEl.animate(incomingFrames, timing);

    let cleaned = false;
    const cleanup = (fromCancel = false) => {
        if (cleaned) return;
        cleaned = true;
        if (_activePushCleanup === cleanup) _activePushCleanup = null;
        try { animGhost.cancel(); } catch (_) { /* ignore */ }
        try { animIncoming.cancel(); } catch (_) { /* ignore */ }
        ghost.remove();
        tabBody.classList.remove('is-pushing');
        tabBody.style.minHeight = '';
        incomingEl.classList.remove('stg-push-active', 'is-over', 'is-under');
        incomingEl.style.minHeight = '';
        incomingEl.style.background = '';
        if (!fromCancel) onSettled?.();
    };
    _activePushCleanup = cleanup;
    Promise.allSettled([animGhost.finished, animIncoming.finished]).then(() => cleanup(false));
}

function _refreshHubSubtitles(tab, doc = document) {
    const screen = doc.getElementById('settings-screen');
    if (!screen) return;
    const st = getState();
    if (!st) return;
    const subtitles = tab === 'general'
        ? buildGeneralSubtitles(st, APP_CONFIG.VERSION)
        : tab === 'data'
            ? buildDataSubtitles(st, context.currentUser)
            : tab === 'tests'
                ? buildTestsSubtitles(st)
                : null;
    if (!subtitles) return;
    for (const row of screen.querySelectorAll(`[data-settings-hub="${tab}"] [data-settings-action="open-settings-section"]`)) {
        const sub = subtitles[row.dataset.value];
        const label = row.querySelector('.stg-m3-copy small');
        if (sub && label) label.textContent = sub;
    }
}

function _focusAndHighlight(id, doc = document) {
    if (!id) return;
    const target = doc.getElementById(id);
    if (!target) return;
    target.scrollIntoView?.({ block: 'center', behavior: 'auto' });
    const focusable = target.matches?.('input, select, textarea, button, a[href]')
        ? target
        : target.querySelector?.('input, select, textarea, button') || target;
    focusable.focus?.({ preventScroll: true });
    const highlightTarget = target.closest('.stg-m3-group, .stg-switch-row, .form-group, .stg-panel, .stg-app-card') || target;
    highlightTarget.classList?.remove('stg-search-highlight');
    void highlightTarget.offsetWidth;
    highlightTarget.classList?.add('stg-search-highlight');
    setTimeout(() => highlightTarget.classList?.remove('stg-search-highlight'), 1400);
}

function _searchResultsMarkup(query) {
    const developerMode = isDeveloperMode();
    const signedIn = Boolean(context.currentUser);
    const results = searchSettings(query, { developerMode, signedIn });
    if (!results.length) {
        return `
            <div class="stg-search-empty" role="status">
                No se encontraron ajustes para «${escapeHTML(query.trim())}».
            </div>
        `;
    }
    return `
        <div class="stg-m3-section-title">Resultados (${results.length})</div>
        <div class="stg-m3-group">
            ${results.map(item => `
                <button type="button"
                        class="stg-m3-row stg-search-result-row"
                        data-settings-action="jump-settings-result"
                        data-tab="${item.tab}"
                        data-section="${item.section || ''}"
                        data-focus-id="${item.focusId || ''}"
                        data-target-action="${item.action || ''}">
                    <span class="stg-m3-icon is-cyan">${settingsIcon(item.icon, { size: 20 })}</span>
                    <span class="stg-m3-copy">
                        <strong>${escapeHTML(item.title)}</strong>
                        <small>${escapeHTML(item.category)} · ${escapeHTML(item.subtitle)}</small>
                    </span>
                    <span class="stg-m3-chevron">${settingsIcon('chevronRight', { size: 18 })}</span>
                </button>
            `).join('')}
        </div>
    `;
}

function _renderSearchResults(doc = document) {
    _cancelPushTransition();
    const screen = doc.getElementById('settings-screen');
    if (!screen) return;
    const query = _nav.searchQuery;
    const searching = Boolean(query.trim());
    const clearBtn = screen.querySelector('[data-settings-action="clear-settings-search"]');
    if (clearBtn) clearBtn.hidden = !searching;

    const resultsHost = screen.querySelector('[data-settings-search-results]');
    if (resultsHost) {
        resultsHost.hidden = !searching;
        resultsHost.innerHTML = searching ? _searchResultsMarkup(query) : '';
    }

    const tab = _currentSettingsTab(doc);
    _syncSectionView(tab, _hasDrilldownHub(tab) ? _nav.sections[tab] : null, doc);
    const tabContent = screen.querySelector('[data-settings-tab-body]');
    if (tabContent) tabContent.hidden = searching;
}

function _revealPanelForField(panelId, doc = document) {
    if (!panelId) return;
    const tab = _currentSettingsTab(doc);
    if (tab === 'general' && GENERAL_SECTION_BY_ID.has(panelId)) {
        _nav.sections.general = panelId;
    } else if (tab === 'data' && DATA_SECTION_BY_ID.has(panelId)) {
        _nav.sections.data = panelId;
    } else if (tab === 'tests' && TESTS_SECTION_BY_ID.has(panelId)) {
        _nav.sections.tests = panelId;
    } else {
        return;
    }
    _nav.searchQuery = '';
    const input = doc.getElementById('settingsSearchInput');
    if (input) input.value = '';
    _renderSearchResults(doc);
    _syncSectionView(tab, panelId, doc);
}

// ============================================
// EVENT DELEGATION (data-settings-action)
// ============================================
const versionTapper = createVersionTapper();

function requestInterfaceRepair() {
    if (isSettingsDraftDirty()) {
        showSettingsFormError('Guarda o descarta los cambios pendientes antes de reparar la interfaz.');
        return;
    }
    openInterfaceRepair();
}

const _SETTINGS_ACTION_MAP = {
    'test-nfc-read': () => openNfcReadTest(),
    'whats-new': () => openWhatsNew(),
    'check-app-updates': () => checkAppUpdates(),
    'version-tap': () => {
        const result = versionTapper.tap();
        const message = versionTapMessage(result);
        if (message) window.showNotification?.(message.text, message.type);
        if (result.state !== 'counting') applyDeveloperMode(result.state === 'on');
    },
    'exit-developer-mode': () => {
        setDeveloperMode(false);
        const message = versionTapMessage({ state: 'off' });
        window.showNotification?.(message.text, message.type);
        applyDeveloperMode(false);
    },
    'refresh-device-diagnostics': () => refreshDeviceSettingsDiagnostics(),
    'manage-voice-audio': () => window.openVoiceAudioStorage?.(),
    'open-voice-settings': () => window.openVoiceSettings?.(),
    'open-settings-section': (sectionId) => {
        const tab = _currentSettingsTab();
        if (!_hasDrilldownHub(tab)) return;
        _nav.sections[tab] = sectionId || null;
        _transitionSectionPush(tab, _nav.sections[tab], 'forward', document, {
            onSettled: () => {
                const panel = [...document.querySelectorAll('[data-settings-panel]')]
                    .find(el => el.dataset.settingsPanel === sectionId);
                panel?.querySelector('[data-settings-action="settings-back"]')?.focus({ preventScroll: true });
            }
        });
    },
    'settings-back': () => {
        const tab = _currentSettingsTab();
        if (!_hasDrilldownHub(tab)) return;
        const prev = _nav.sections[tab];
        _nav.sections[tab] = null;
        _refreshHubSubtitles(tab, document);
        _transitionSectionPush(tab, null, 'backward', document, {
            onSettled: () => {
                if (!prev) return;
                const hubRow = [...document.querySelectorAll(`[data-settings-hub="${tab}"] [data-settings-action="open-settings-section"]`)]
                    .find(el => el.dataset.value === prev);
                hubRow?.focus({ preventScroll: true });
            }
        });
    },
    'clear-settings-search': () => {
        _nav.searchQuery = '';
        const input = document.getElementById('settingsSearchInput');
        if (input) {
            input.value = '';
            input.focus();
        }
        _renderSearchResults(document);
    },
    'jump-settings-result': (_arg, el) => {
        const targetTab = el?.dataset.tab || 'general';
        const targetSection = el?.dataset.section || null;
        const focusId = el?.dataset.focusId || null;
        const targetAction = el?.dataset.targetAction || '';

        _nav.searchQuery = '';
        const input = document.getElementById('settingsSearchInput');
        if (input) input.value = '';
        _renderSearchResults(document);

        if (targetAction && _SETTINGS_ACTION_MAP[targetAction]) {
            _SETTINGS_ACTION_MAP[targetAction]();
            return;
        }

        const currentTab = _currentSettingsTab();
        if (targetTab !== currentTab) {
            guardSettingsDraftOnLeave({
                onProceed: () => {
                    _nav.pendingSection = { tab: targetTab, section: targetSection };
                    _nav.pendingFocusId = focusId;
                    window.changeSettingsTab?.(targetTab);
                }
            });
            return;
        }

        if (_hasDrilldownHub(targetTab)) {
            _nav.sections[targetTab] = targetSection;
            _syncSectionView(targetTab, targetSection, document);
        }
        if (focusId) _focusAndHighlight(focusId, document);
    },
    // Cambiar de sub-pestaña re-renderiza el formulario desde state y pisa el
    // draft: con draft sucio se pregunta antes (guardSettingsDraftOnLeave).
    'change-settings-tab': (tab) => guardSettingsDraftOnLeave({
        onProceed: () => window.changeSettingsTab?.(tab)
    }),
    // Tras guardar, render() reconstruye el formulario desde state y emite
    // 'render:complete' (async — ver RenderManager.js); SettingsDraftBar.js
    // está suscrito a ese evento y refresca la barra ahí, así que acá no hace
    // falta (ni sirve: el DOM todavía está viejo en este mismo tick). Si la
    // validación falla no hay render, y la barra correctamente queda visible.
    'save-settings': () => window.saveSettings?.(),
    'discard-settings-draft': () => { clearSettingsFormErrors(); discardSettingsDraft({}); },
    'login-with-google': () => window.loginWithGoogle?.(),
    'logout-firebase': () => window.logoutFirebase?.(),
    'sync-firebase-now': () => window.syncFirebaseNow?.(),
    'sync-history-now': () => window.syncHistoryNow?.(),
    'create-firebase-snapshot': () => window.createFirebaseSnapshot?.(),
    'start-maintenance-wizard': () => window.startMaintenanceWizard?.(),
    'open-project-reconciliation': () => window.openProjectReconciliation?.(),
    'export-data': () => window.exportData?.(),
    'open-project-setup': () => guardSettingsDraftOnLeave({
        onProceed: () => window.openProjectSetupModal?.()
    }),
    'open-import-input': () => document.getElementById('import-file-input')?.click(),
    'delete-all-data': () => window.deleteAllData?.(),
    'download-from-cloud': () => window.downloadFromCloudNow?.(),
    'upload-to-cloud': () => window.uploadToCloudNow?.(),
    'delete-cloud-data': () => window.deleteCloudDataNow?.(),
    'bulk-delete-snapshots': (type) => window.bulkDeleteSnapshotsHandler?.(type),
    'advance-pay-period': () => window.advancePayPeriod?.(),
    'install-pwa': () => {
        if (typeof window.handleInstallPWA === 'function') {
            return window.handleInstallPWA();
        }
        const manual = document.getElementById('settings-install-manual');
        if (manual) manual.open = !manual.open;
    },
    'delete-snapshot': (id) => window.deleteSnapshotHandler?.(id),
    'restore-snapshot': (id) => window.restoreSnapshot?.(id),
    // Ayuda contextual
    'set-help-mode': (_, el) => {
        const newMode = el.value;
        if (window.helpController) {
            window.helpController.setMode(newMode);
            const labels = { always: 'Mostrar siempre', 'first-time': 'Mostrar una vez', off: 'Ayuda automática desactivada' };
            window.showNotification?.(`Ayuda: ${labels[newMode] || 'Configuración actualizada'}`, 'info');
        }
    },
    'reset-help-seen': () => {
        if (window.helpController) {
            window.helpController.resetAllSeen();
            window.showNotification?.('Tooltips restablecidos. Aparecerán de nuevo al usar la app.', 'success');
        }
    },
    'run-browser-tests': () => window.runBrowserTests?.(),
    'open-onboarding-preview': () => window.showOnboardingPreview?.(),
    'reset-onboarding-preview': () => window.resetOnboardingPreview?.(),
    'start-boot-loader-test': () => {
        const delayInput = document.getElementById('bootLoaderTestDelaySeconds');
        const errorInput = document.getElementById('bootLoaderTestErrorSeconds');
        const reloadInput = document.getElementById('bootLoaderTestReloadEnabled');
        const delaySeconds = Number(delayInput?.value);
        const errorSeconds = Number(errorInput?.value);

        if (!Number.isFinite(delaySeconds) || delaySeconds <= 0
            || !Number.isFinite(errorSeconds) || errorSeconds <= delaySeconds) {
            window.showNotification?.(
                'El tiempo de error debe ser mayor que el aviso de demora, y ambos deben ser positivos.',
                'warning'
            );
            return;
        }

        const started = window.appBootLoader?.startSimulation?.({
            slowDelayMs: Math.round(delaySeconds * 1000),
            failureDelayMs: Math.round(errorSeconds * 1000),
            reloadEnabled: reloadInput?.checked === true
        });

        if (!started) {
            window.showNotification?.(
                'No se pudo iniciar la simulación mientras hay otra carga activa.',
                'warning'
            );
        }
    },
    'open-modal-preview': (kind) => openSafeModalPreview(kind),
    'open-notification-preview': (kind) => openSafeNotificationPreview(kind),
    'export-error-log': () => window.exportErrorLog?.(),
    'purge-orphan-attendance': () => window.purgeOrphanAttendanceHandler?.(),
    'save-splitx-url': () => {
        const input = document.getElementById('splitxCustomUrl');
        let val = input ? input.value.trim() : '';
        if (val) {
            if (!/^https?:\/\//i.test(val)) {
                val = val.startsWith('splitx.erlin.do') ? 'https://' + val : 'http://' + val;
            }
            try {
                const parsed = new URL(val);
                const isSplitXProd = parsed.hostname === 'splitx.erlin.do';
                const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';

                if (isSplitXProd && parsed.protocol !== 'https:') {
                    window.showNotification?.(
                        '❌ Para producción se requiere obligatoriamente HTTPS (https://splitx.erlin.do)',
                        'error'
                    );
                    return;
                }

                if (!isSplitXProd && !isLocal) {
                    window.showNotification?.(
                        '❌ Por seguridad solo se permite https://splitx.erlin.do o entornos locales (localhost / 127.0.0.1)',
                        'error'
                    );
                    return;
                }
            } catch (e) {
                window.showNotification?.('❌ URL inválida. Debe ser un formato como http://127.0.0.1:8081', 'error');
                return;
            }
        }
        stateManager.batchSetState(() => {
            state.settings.splitxUrl = val;
            state.settings.updatedAt = Date.now();
            state.settings._isDirty = true;
        });
        saveApplicationData();
        window.showNotification?.(
            val ? `✅ URL de SplitX configurada: ${val}` : '✅ URL de SplitX restablecida a https://splitx.erlin.do',
            'success'
        );
        context?.render?.();
    },
    'reset-splitx-url': () => {
        stateManager.batchSetState(() => {
            state.settings.splitxUrl = '';
            state.settings.updatedAt = Date.now();
            state.settings._isDirty = true;
        });
        saveApplicationData();
        window.showNotification?.('✅ URL de SplitX restablecida a https://splitx.erlin.do', 'success');
        context?.render?.();
    },
    // Legacy entry points now use the same nondestructive repair flow.
    'clear-cache': () => requestInterfaceRepair(),
    'repair-app-interface': () => requestInterfaceRepair(),
    'clear-mini-attendance-aliases': () => {
        const doClear = async () => {
            try {
                const ownerUid = window.currentUser?.uid || getLocalOwnerUid() || 'local-device';
                const scope = buildDefaultMiniAttendanceAliasScope(ownerUid);
                const { forgottenCount } = await miniAttendanceAliasStore.forgetAll(scope, {
                    actorUid: ownerUid
                });
                window.showNotification?.(
                    forgottenCount
                        ? `${forgottenCount} coincidencia(s) de Mini eliminada(s).`
                        : 'No había coincidencias de Mini guardadas.',
                    'success'
                );
            } catch (err) {
                console.error('❌ Error borrando coincidencias de Mini:', err);
                logError(err, 'borrar coincidencias de Mini');
                window.showNotification?.(
                    `No se pudieron borrar las coincidencias: ` +
                    `${translateError(err, { fallbackContext: 'borrar coincidencias de Mini' })}`,
                    'error'
                );
            }
        };
        if (window.showConfirm) {
            window.showConfirm({
                title: 'Borrar coincidencias de Mini',
                message: 'Se olvidarán todas las relaciones guardadas entre personal de Mini y SA. ' +
                    'No se borrarán empleados ni asistencias.',
                confirmText: 'Sí, borrar coincidencias',
                cancelText: 'Cancelar',
                type: 'warning',
                onConfirm: doClear
            });
        } else {
            doClear();
        }
    }
};

// Al activar se abre Tests; al desactivar se sale de Tests o, si se está en
// otra pestaña, solo se quita su botón (sin re-render que pise el borrador).
function applyDeveloperMode(on) {
    if (on) { _SETTINGS_ACTION_MAP['change-settings-tab']('tests'); return; }
    if (state.settingsActiveTab === 'tests') _SETTINGS_ACTION_MAP['change-settings-tab']('general');
    else document.querySelector('[data-settings-action="change-settings-tab"][data-value="tests"]')?.remove();
}

function _handleSettingsClick(e) {
    const target = e.target.closest('[data-settings-action]');
    if (!target) return;
    if (target.tagName === 'SELECT') return;
    const action = target.dataset.settingsAction;
    const handler = _SETTINGS_ACTION_MAP[action];
    if (!handler) return;
    const arg = target.dataset.id ?? target.dataset.value ?? null;
    handler(arg, target, e);
}

function _handleSettingsKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target.closest('[data-settings-action]');
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'A') return;
    if (target.getAttribute('role') !== 'button') return;
    e.preventDefault();
    _handleSettingsClick(e);
}

// ============================================
// CONVENCIÓN DE CONTROLES DE AJUSTES (leer antes de agregar/modificar uno)
// ============================================
// Hay DOS familias de controles en la pantalla de Ajustes, con tratamiento
// distinto. Si agregás un control nuevo, decidí a cuál pertenece:
//
// 1. CONTROLES AUTO-COMMIT (sin validación, efecto inmediato): se comprometen
//    SOLOS al cambiar. Los switches (checkboxes toggle) se registran en
//    AUTO_SAVE_SWITCH_IDS y los comete commitAutoSaveSwitch; las opciones
//    cerradas (radios) se registran en AUTO_SAVE_OPTION_VALUES y las comete
//    commitAutoSaveOption. Los selects de efecto inmediato tienen su propio
//    commit (iconSet → window.commitIconSet en app.js, modo de ayuda → acción
//    set-help-mode). El commit muta state vía batchSetState, estampa
//    updatedAt/_isDirty y dispara saveApplicationData, así el cambio persiste
//    en IndexedDB y viaja en vivo a los demás dispositivos (Fase 2B: doc
//    per-registro de settings). NO los leas en window.saveSettings desde el
//    DOM como si fueran borrador: ya están comprometidos en state.
//
// 2. INPUTS VALIDADOS (texto/número/selects del formulario: companyName,
//    factores, horas, clima, etc. — la lista viva es
//    SETTINGS_DRAFT_FIELD_IDS en SettingsDraftBar.js): son BORRADOR en el
//    DOM hasta que el usuario confirma con "Guardar Configuración"
//    (window.saveSettings los lee, valida y comete todos juntos). No los
//    mutes en el listener de change — romperías la validación y el camino
//    de "Descartar".
//
// Gap que motivó esto (field test Fase 2B): un switch que solo muta memoria
// se ve aplicado localmente pero se pierde en F5 y nunca sincroniza.
const AUTO_SAVE_SWITCH_IDS = new Set([
    'legacyNavigation',
    'hideDuplicateAlerts',
    'weatherEnabled',
    'scrollTopButton',
    'voiceMvpEnabled',
    'voiceUsePreviousInterest',
    'voiceKeepLoanAudio',
    'newBottomNav',
    'voiceFeedback',
    'voiceReviewBeforeSend',
    'newReceiptCamera',
    'receiptCamera21',
    'receiptAutoCrop',
    'receiptStraighten',
    'newPettyCashScreen',
    'pettyCashReadConfidence',
    'attendancePositionWatermarks'
]);
const AUTO_SAVE_OPTION_VALUES = new Map([
    ['voiceAudioRetentionDays', new Set(['1', '5', '7', '15', '31'])],
    ['voiceAmbiguousAction', new Set(['loan', 'cash', 'ask'])],
    ['voiceMatchPrecision', new Set(['precise', 'high', 'medium', 'low'])],
    ['attendanceWatermarkVisibility', new Set(['always', 'present'])],
    ['attendanceWatermarkContent', new Set(['number', 'position'])],
    ['loansCapacityStyle', new Set(['gauge', 'stacked'])],
    ['loansKpiDensity', new Set(['full', 'compact'])],
    ['miniConnectedReviewMode', new Set(['daily', 'compare'])],
    ['navCenterMode', new Set(['auto', 'plus', 'mic'])],
    ['navStyle', new Set(['subbar', 'menu', 'twotap'])],
    ['settingsVisualTheme', new Set(['m3-dark', 'high-contrast'])]
]);

function commitAutoSaveSetting({ key, value, deps = {} } = {}) {
    const {
        state: st = state,
        batchSetState = (cb) => stateManager.batchSetState(cb),
        save = saveApplicationData,
        now = Date.now
    } = deps;

    batchSetState(() => {
        st.settings[key] = value;
        st.settings.updatedAt = now();
        st.settings._isDirty = true;
    });
    save();
    return { committed: true, key };
}

/**
 * Comete un switch auto-save: escribe el valor en state.settings (dentro de
 * batchSetState — escritura administrada, sin deuda del ratchet de
 * check-state-writes), estampa updatedAt/_isDirty (mismo contrato que
 * window.saveSettings) y dispara el guardado (debounced) para que persista
 * y sincronice.
 *
 * @param {object} args
 * @param {string} args.id id del checkbox (debe estar en AUTO_SAVE_SWITCH_IDS)
 * @param {boolean} args.checked valor nuevo del switch
 * @param {object} [args.deps] Overrides para test: state, batchSetState, save, now.
 * @returns {{committed: boolean, key?: string}}
 */
export function commitAutoSaveSwitch({ id, checked, deps = {} } = {}) {
    if (!id || !AUTO_SAVE_SWITCH_IDS.has(id)) return { committed: false };
    return commitAutoSaveSetting({ key: id, value: checked, deps });
}

/**
 * Comete una elección cerrada de Ajustes y rechaza valores fuera de su
 * dominio para evitar configuraciones imposibles por DOM manipulado.
 */
export function commitAutoSaveOption({ name, value, deps = {} } = {}) {
    const allowedValues = AUTO_SAVE_OPTION_VALUES.get(name);
    if (!allowedValues?.has(value)) return { committed: false };
    return commitAutoSaveSetting({ key: name, value, deps });
}

function _isDraftField(target) {
    return !!target?.id && SETTINGS_DRAFT_FIELD_IDS.includes(target.id);
}

// Caso especial: Mostrar/ocultar configuración del clima en tiempo real
function _toggleWeatherPanel(visible) {
    const configPanel = document.getElementById('weatherConfigPanel');
    if (configPanel) configPanel.style.display = visible ? 'block' : 'none';
}

function _toggleAttendanceWatermarkPanel(visible) {
    const configPanel = document.getElementById('attendanceWatermarkConfigPanel');
    if (configPanel) configPanel.style.display = visible ? 'grid' : 'none';
}

function _handleSettingsSwitch(target) {
    const row = target.closest('.stg-switch-row');
    if (!row) return;
    row.classList.toggle('is-active', target.checked);
    row.setAttribute('aria-checked', target.checked ? 'true' : 'false');
    commitAutoSaveSwitch({ id: target.id, checked: target.checked });
    if (target.id === 'weatherEnabled') _toggleWeatherPanel(target.checked);
    if (target.id === 'scrollTopButton') {
        syncBackToTop(document, { enabled: target.checked, scrollY: window.scrollY });
    }
    if (target.id === 'attendancePositionWatermarks') {
        _toggleAttendanceWatermarkPanel(target.checked);
    }
}

function _handleSettingsOption(target) {
    const result = commitAutoSaveOption({ name: target.name, value: target.value });
    if (!result.committed) return;

    target.closest('.stg-choice-group')
        ?.querySelectorAll('.stg-choice-option')
        .forEach(option => option.classList.toggle(
            'is-selected',
            option.querySelector('input')?.checked === true
        ));

    target.closest('.stg-theme-grid')
        ?.querySelectorAll('.stg-theme-option')
        .forEach(option => option.classList.toggle(
            'is-selected',
            option.querySelector('input')?.checked === true
        ));

    if (target.name === 'settingsVisualTheme') {
        document.getElementById('settings-screen')?.setAttribute('data-settings-theme', target.value);
    }
}

function _handleSettingsChange(e) {
    const target = e.target;
    if (target?.matches('select[data-settings-action]')) {
        _SETTINGS_ACTION_MAP[target.dataset.settingsAction]?.(null, target, e);
    }
    if (target?.type === 'checkbox') _handleSettingsSwitch(target);
    if (target?.type === 'radio') _handleSettingsOption(target);
    // Selects del formulario disparan 'change' (no siempre 'input'): refrescar
    // la barra de draft si el control editado es un campo borrador.
    if (_isDraftField(target)) refreshSettingsDraftBar(document);
}

// Detección de draft sucio: cualquier tipeo en un campo borrador del
// formulario de Ajustes recalcula y muestra/oculta la barra pegajosa.
function _handleSettingsInput(e) {
    if (_isDraftField(e.target)) refreshSettingsDraftBar(document);
    if (e.target?.id === 'settingsSearchInput') {
        _nav.searchQuery = e.target.value;
        _renderSearchResults(document);
    }
}

function _handleSettingsPointerDown(e) {
    if (_prefersReducedMotion()) return;
    if (e.button && e.button !== 0) return;
    const target = e.target?.closest?.('#settings-screen .stg-m3-row, #settings-screen .stg-back-btn, #settings-screen .stg-m3-tabs .nav-tab, #settings-screen .stg-theme-option:not(.is-coming-soon)');
    if (!target) return;
    const rect = target.getBoundingClientRect?.() || { width: 0, height: 0, left: 0, top: 0 };
    const size = Math.max(rect.width, rect.height, 44) * 1.15;
    const cx = Number.isFinite(e.clientX) ? e.clientX - rect.left : rect.width / 2;
    const cy = Number.isFinite(e.clientY) ? e.clientY - rect.top : rect.height / 2;
    const doc = target.ownerDocument || document;
    const wave = doc.createElement('span');
    wave.className = 'stg-ripple-wave';
    wave.setAttribute('aria-hidden', 'true');
    wave.style.width = `${size}px`;
    wave.style.height = `${size}px`;
    wave.style.left = `${cx - size / 2}px`;
    wave.style.top = `${cy - size / 2}px`;
    target.appendChild(wave);
    const remove = () => wave.remove();
    wave.addEventListener?.('animationend', remove, { once: true });
    const timer = setTimeout(remove, 550);
    timer.unref?.();
}

let _settingsDelegationAttached = false;
function _attachSettingsDelegation() {
    if (_settingsDelegationAttached) return;
    document.addEventListener('click', _handleSettingsClick);
    document.addEventListener('keydown', _handleSettingsKeydown);
    document.addEventListener('change', _handleSettingsChange);
    document.addEventListener('input', _handleSettingsInput);
    document.addEventListener('pointerdown', _handleSettingsPointerDown);
    document.addEventListener('sa:settings-reveal-panel', (e) => _revealPanelForField(e.detail?.panel, document));
    _settingsDelegationAttached = true;
}
_attachSettingsDelegation();

let context = {};
let detachDiagnostics = null;

export function initSettingsUI(dependencies) {
    detachDiagnostics?.();
    _resetSettingsNavState();
    context = dependencies;
    detachDiagnostics = attachSettingsDiagnostics(context);
}

function getState() { return context.state; }
function getIcons() { return context.icons; }

/** Apply pending state updates before reading the form, preserving edited fields. */
export function reconcileSettingsDraftBeforeSave(doc = document) {
    _cancelPushTransition();
    const screen = doc.getElementById('settings-screen');
    if (!screen) return;
    const snapshot = captureSettingsDraft(doc);
    DOMDiff.patchSelf(screen, SettingsTab());
    restoreSettingsDraft(snapshot, doc);
    refreshSettingsFormErrors(doc);
    refreshSettingsDraftBar(doc);
}

// The badge describes the persistence contract, not a completed save.
function addSettingsSaveModes(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    for (const control of template.content.querySelectorAll('input, select')) {
        const pending = SETTINGS_DRAFT_FIELD_IDS.includes(control.id);
        const automatic = AUTO_SAVE_SWITCH_IDS.has(control.id)
            || AUTO_SAVE_OPTION_VALUES.has(control.name)
            || ['iconSet', 'helpModeSelect', 'backupFrequency', 'mirrorCadence',
                'settingsPeriodStart', 'settingsPeriodLength', 'settingsPayDay'].includes(control.id);
        if (!pending && !automatic) continue;
        let label = control.closest('.stg-switch-row')?.querySelector('.stg-switch-copy strong')
            || (control.id && template.content.querySelector(`label[for="${control.id}"]`));
        if (!label && control.tagName === 'SELECT') {
            label = control.closest('.form-group')?.querySelector('label');
            label?.setAttribute('for', control.id);
        }
        if (!label && control.type === 'radio') {
            label = control.closest('fieldset')?.querySelector('legend') || control.closest('.stg-choice-group');
        }
        if (!label || label.querySelector('.settings-save-mode')) continue;
        const badge = document.createElement('span');
        badge.className = 'settings-save-mode';
        badge.textContent = pending ? 'Al guardar' : 'Automático';
        if (label.classList.contains('stg-choice-group')) badge.style.gridColumn = '1 / -1';
        label.append(badge);
    }
    return template.innerHTML;
}

// ============================================
// SETTINGS TAB (entry point)
// ============================================

function SettingsAppCard({ developerMode = false, hidden = false } = {}) {
    const state = getState();
    const manualOpen = typeof document !== 'undefined' && document.getElementById('settings-install-manual')?.open === true;
    const updateStatus = typeof document !== 'undefined'
        ? (document.getElementById('app-update-status')?.textContent || '')
        : '';

    return `
                <section id="settings-app-card"
                         class="stg-app-card"
                         data-settings-app-card
                         aria-labelledby="settings-app-card-title"${hidden ? ' hidden' : ''}>
                    <div class="stg-app-card-head">
                        <div class="stg-about-badge">${settingsIcon('smartphone', { size: 22 })}</div>
                        <div class="stg-app-card-copy">
                            <strong id="settings-app-card-title">Control de Asistencia</strong>
                            <div class="stg-about-meta">
                                <button type="button"
                                        id="settings-version-tap-btn"
                                        class="stg-version-tap"
                                        data-settings-action="version-tap"
                                        aria-label="Versión ${escapeAttr(APP_CONFIG.VERSION)}">
                                    <strong>Versión ${escapeHTML(APP_CONFIG.VERSION)}</strong>
                                </button>
                                <span class="stg-app-meta-detail">
                                    <span title="Versión del Service Worker (caché PWA)">SW <strong>${escapeHTML(state?.swVersion || '…')}</strong></span>
                                    <span aria-hidden="true">·</span>
                                    <span>Actualizado: ${escapeHTML(APP_CONFIG.LAST_UPDATED)}</span>
                                </span>
                            </div>
                            <small class="stg-app-dev-hint">${developerMode
                                ? 'Modo desarrollador activo · Toca 7 veces la versión para ocultar Pruebas.'
                                : 'Toca 7 veces la versión para abrir Pruebas (modo desarrollador).'}</small>
                        </div>
                    </div>

                    <div id="install-pwa-status" class="stg-pwa-status" aria-live="polite"></div>
                    <p id="app-update-status" class="stg-update-status" role="status" aria-live="polite">${escapeHTML(updateStatus)}</p>

                    <div class="stg-app-actions">
                        <button type="button" id="install-pwa-button" class="btn btn-secondary stg-app-btn" data-settings-action="install-pwa">
                            ${settingsIcon('download', { size: 17 })}
                            <span>Instalar app</span>
                        </button>
                        <button type="button" id="settings-check-updates-btn" class="btn btn-primary stg-app-btn" data-settings-action="check-app-updates">
                            ${settingsIcon('refresh', { size: 17 })}
                            <span>Buscar actualizaciones</span>
                        </button>
                        <button type="button" id="settings-repair-app-btn" class="btn btn-secondary stg-app-btn" data-settings-action="clear-cache">
                            ${settingsIcon('wrench', { size: 17 })}
                            <span>Reparar interfaz</span>
                        </button>
                        <button type="button" id="settings-whats-new-btn" class="btn btn-secondary stg-app-btn" data-settings-action="whats-new">
                            ${settingsIcon('info', { size: 17 })}
                            <span>Novedades</span>
                        </button>
                    </div>
                    <small class="stg-app-safety-note">Reparar interfaz renueva los archivos de la app. Conserva tus datos, fotos y comprobantes.</small>

                    <details id="settings-install-manual" class="stg-install-help"${manualOpen ? ' open' : ''}>
                        <summary><span>¿Cómo instalar manualmente?</span></summary>
                        <ul class="stg-install-steps">
                            <li><strong>Android (Chrome):</strong> menú ⋮ arriba a la derecha → «Instalar aplicación» o «Agregar a pantalla principal».</li>
                            <li><strong>iPhone / iPad (Safari):</strong> botón «Compartir» → «Agregar a inicio».</li>
                            <li><strong>PC (Chrome / Edge):</strong> icono de instalar en la barra de direcciones.</li>
                        </ul>
                    </details>
                </section>
            `;
}

export function SettingsTab() {
    _cancelPushTransition();
    const state = getState();

    // Fallback para pestaña activa si está indefinida. Tests solo existe en
    // modo desarrollador (tocar 7 veces la versión, ver DeveloperMode.js).
    const developerMode = isDeveloperMode();
    const requestedTab = state.settingsActiveTab || 'general';
    const activeTab = requestedTab === 'tests' && !developerMode ? 'general' : requestedTab;

    if (activeTab !== _nav.lastTab) {
        if (_nav.pendingSection && _nav.pendingSection.tab === activeTab) {
            if (_hasDrilldownHub(activeTab)) {
                _nav.sections[activeTab] = _nav.pendingSection.section || null;
            }
            _nav.pendingSection = null;
        } else if (_hasDrilldownHub(activeTab)) {
            _nav.sections[activeTab] = null;
        }
        _nav.searchQuery = '';
        _nav.lastTab = activeTab;
    }

    if (activeTab === 'data' && !context.currentUser && (_nav.sections.data === 'cloud' || _nav.sections.data === 'snapshots')) {
        _nav.sections.data = null;
    }

    const activeSection = _hasDrilldownHub(activeTab) ? (_nav.sections[activeTab] || null) : null;
    const searching = Boolean(_nav.searchQuery.trim());
    const focusAfterRender = _nav.pendingFocusId;
    _nav.pendingFocusId = null;
    if (focusAfterRender && typeof document !== 'undefined') {
        const schedule = (typeof window !== 'undefined' && window.requestAnimationFrame) || ((fn) => setTimeout(fn, 0));
        schedule(() => _focusAndHighlight(focusAfterRender, document));
    }

    if (typeof window !== 'undefined' && typeof window.updateInstallPWAButton === 'function') {
        const scheduleInstallSync = window.requestAnimationFrame || ((fn) => setTimeout(fn, 0));
        scheduleInstallSync(() => window.updateInstallPWAButton?.());
    }

    let calendarContext = context;
    if (activeTab === 'calendar' && context.payrollRuntime) {
        const payrollView = context.payrollRuntime.getCurrentView();
        if (payrollView.enabled) {
            if (payrollView.status === 'idle') {
                context.payrollRuntime.ensureCurrentConfig()
                    .catch(() => null)
                    .finally(() => context.render?.());
            }
            calendarContext = {
                ...context,
                payrollSettings: payrollView.settingsView,
                payrollConfigStatus: payrollView.status,
                payrollProjectId: payrollView.projectId
            };
        }
    }

    const visualTheme = state.settings?.settingsVisualTheme === 'high-contrast' ? 'high-contrast' : 'm3-dark';
    const deviceStatusHTML = activeTab === 'data' ? SettingsDashboard({ hidden: searching || Boolean(activeSection) }) : '';

    return addSettingsSaveModes(`
                <div id="settings-screen"
                     data-settings-draft-tab="${activeTab}"
                     data-settings-draft-scope="${escapeAttr(JSON.stringify([activeTab, activeTab === 'calendar' ? calendarContext.payrollProjectId || 'global' : 'global']))}"
                     data-settings-view="${activeSection ? 'section' : 'hub'}"
                     data-settings-active-section="${escapeAttr(activeSection || '')}"
                     data-settings-theme="${visualTheme}">
                    <div class="stg-header stg-shell-header">
                        <div>
                            <h3>
                                <span>${settingsIcon('settings', { size: 22 })}</span>
                                <span>Ajustes</span>
                            </h3>
                            <p>Preferencias, sincronización y configuración de tu obra.</p>
                        </div>
                    </div>

                    <div class="stg-search-wrap">
                        <div class="stg-search-bar">
                            <span class="stg-search-icon">${settingsIcon('search', { size: 18 })}</span>
                            <input type="search"
                                   id="settingsSearchInput"
                                   class="stg-search-input"
                                   value="${escapeAttr(_nav.searchQuery)}"
                                   placeholder="Buscar en ajustes…"
                                   aria-label="Buscar en ajustes"
                                   autocomplete="off">
                            <button type="button"
                                    class="stg-search-clear"
                                    data-settings-action="clear-settings-search"
                                    aria-label="Limpiar búsqueda"
                                    ${searching ? '' : 'hidden'}>
                                ${settingsIcon('close', { size: 16 })}
                            </button>
                        </div>
                    </div>

                    <!-- Navegación de Pestañas -->
                    <div class="nav-tabs stg-m3-tabs">

                        <button class="nav-tab ${activeTab === 'data' ? 'active' : ''}"
                                type="button" aria-label="Datos" data-settings-action="change-settings-tab" data-value="data" aria-pressed="${activeTab === 'data'}">
                            <span>${settingsIcon('database', { size: 17 })}</span><span class="tab-text"> Datos</span>
                        </button>

                        <button class="nav-tab ${activeTab === 'general' ? 'active' : ''}"
                                type="button" aria-label="General" data-settings-action="change-settings-tab" data-value="general" aria-pressed="${activeTab === 'general'}">
                            <span>${settingsIcon('settings', { size: 17 })}</span><span class="tab-text"> General</span>
                        </button>

                        <button class="nav-tab ${activeTab === 'calendar' ? 'active' : ''}"
                                type="button" aria-label="Calendario" data-settings-action="change-settings-tab" data-value="calendar" aria-pressed="${activeTab === 'calendar'}">
                            <span>${settingsIcon('calendar', { size: 17 })}</span><span class="tab-text"> Calendario</span>
                        </button>

                        ${developerMode ? `<button class="nav-tab ${activeTab === 'tests' ? 'active' : ''}"
                                type="button" aria-label="Pruebas" data-settings-action="change-settings-tab" data-value="tests" aria-pressed="${activeTab === 'tests'}">
                            <span>${settingsIcon('flask', { size: 17 })}</span><span class="tab-text"> Pruebas</span>
                        </button>` : ''}
                    </div>

                    <div class="stg-search-results" data-settings-search-results${searching ? '' : ' hidden'}>
                        ${searching ? _searchResultsMarkup(_nav.searchQuery) : ''}
                    </div>

                    <!-- Contenido de las Pestañas -->
                    <div data-settings-tab-body${searching ? ' hidden' : ''}>
                        ${activeTab === 'calendar' ? '<p class="settings-save-guide">Automático: se guarda al cambiar. Al guardar: confirma los cambios en la barra inferior.</p>' : ''}
                        ${activeTab === 'general' ? SettingsGeneralTab({ ...context, activeSection }) : ''}
                        ${activeTab === 'data' ? SettingsDataTab({ ...context, activeSection, deviceStatusHTML }) : ''}
                        ${activeTab === 'calendar' ? SettingsTabCalendar(calendarContext) : ''}
                        ${activeTab === 'tests' ? SettingsTestsTab({ ...context, activeSection }) : ''}
                    </div>

                    ${SettingsAppCard({ developerMode, hidden: searching || Boolean(activeSection) })}
                </div>
            `);
}

// ============================================
// DASHBOARD DE CONFIGURACIÓN
// ============================================

function SettingsDashboard({ hidden = false } = {}) {
    const open = document.getElementById('settings-device-status')?.open === true;
    return `
                <details id="settings-device-status" class="settings-tool-group settings-device-status" ${open ? 'open' : ''}${hidden ? ' hidden' : ''}>
                    <summary><span><strong>Estado de este dispositivo</strong>${SyncSummary(getSettingsSyncStatus(context))}</span></summary>
                    <div class="settings-tool-content stg-status-bar">
                        ${StorageSummary()}
                        ${SyncCard(getSettingsSyncStatus(context))}
                        ${DataSummaryCard()}
                    </div>
                </details>
            `;
}

function DataSummaryCard() {
    const state = getState();
    const activeEmployees = state.employees.filter(e => e.active).length;
    const totalEmployees = state.employees.length;
    const activePositions = state.positions.filter(p => p.active).length;

    return `
                <div class="stg-status-cell">
                    <span class="stg-label">Datos</span>
                    <span class="stg-value accent">${totalEmployees}</span>
                    <div style="font-size: 0.7rem; color: var(--stg-text-secondary); margin-top: 2px;">
                        empleados (${activeEmployees} activos)
                    </div>
                    <div style="display: flex; justify-content: space-between; font-size: 0.7rem; margin-top: 6px; background: rgba(17, 24, 39, 0.5); padding: 4px 6px; border-radius: 4px;">
                        <span style="color: #94a3b8;">Posiciones:</span>
                        <span style="color: #10b981; font-weight: 600;">${activePositions}</span>
                    </div>
                </div>
            `;
}
