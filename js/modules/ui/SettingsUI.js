import { openWhatsNew, checkAppUpdates, openInterfaceRepair } from './AppUpdates.js';
import { DateUtils } from '../utils/DateUtils.js';
import icons from './IconSystem.js';
import { state, stateManager } from '../core/AppState.js';
import { saveApplicationData } from '../services/PersistenceService.js';
import { APP_CONFIG } from '../config/Config.js';
import { auth, db, doc, getDocFromServer } from '../data/firebase.js';
import { setEmployeeFingerprintPackingEnabled } from '../services/EmployeeFingerprintCodec.js';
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
import { prefersAccountInitials, setAccountInitialsPreference } from './AccountProfile.js';
import { prefersUncompressedBackup, setUncompressedBackupPreference, prefersDeduplicatedBackup, setDeduplicatedBackupPreference } from '../services/UnifiedBackupBuilder.js';
import { SettingsTabCalendar } from './settings/SettingsCalendarTab.js';
import { SettingsTestsTab } from './settings/SettingsTestsTab.js';
import { openNfcReadTest } from './settings/NfcReadTest.js';
import { createVersionTapper, isDeveloperMode, setDeveloperMode, setRevisionesCrossProject, versionTapMessage } from './settings/DeveloperMode.js';
import './onboarding/OnboardingPreview.js';
import { openSafeModalPreview } from './ModalPreviewGallery.js';
import { openSafeNotificationPreview } from './NotificationPreviewGallery.js';
import { Modal } from '../components/Modal.js';
import { html } from '../utils/SafeHtml.js';
import { CAMERA_PRESETS, cameraProfile, estimateCameraStorage } from '../features/pettycash/PettyCashCameraProfile.js';
import { translateError } from '../services/ErrorTranslator.js';
import { logError } from '../services/ErrorLog.js';
import {
    buildDefaultMiniAttendanceAliasScope,
    miniAttendanceAliasStore
} from '../services/MiniAttendanceAliasStore.js';
import { getLocalOwnerUid } from '../services/LocalDataOwner.js';
import { escapeAttr, escapeHTML } from '../utils/Sanitize.js';
import { cancelPushTransition as _cancelPushTransition, transitionSectionPush, prefersReducedMotion as _prefersReducedMotion, isSplitLayout, SPLIT_LAYOUT_QUERY } from './settings/SettingsTransitions.js';
import { searchResultsMarkup } from './settings/SettingsSearch.js';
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

function _defaultSection(tab) {
    const map = tab === 'general' ? GENERAL_SECTION_BY_ID
        : tab === 'data' ? DATA_SECTION_BY_ID
            : tab === 'tests' ? TESTS_SECTION_BY_ID
                : null;
    if (!map) return null;
    for (const id of map.keys()) {
        if (tab === 'data' && !context.currentUser && (id === 'cloud' || id === 'snapshots')) continue;
        return id;
    }
    return null;
}

function _syncSectionView(tab, sectionId, doc = document) {
    const screen = doc.getElementById('settings-screen');
    if (!screen) return;
    const split = isSplitLayout() && _hasDrilldownHub(tab);
    const activeSection = sectionId || (split ? _defaultSection(tab) : null);
    const searching = Boolean(_nav.searchQuery.trim());
    screen.dataset.settingsLayout = split ? 'split' : 'stack';

    screen.dataset.settingsView = activeSection ? 'section' : 'hub';
    screen.dataset.settingsActiveSection = activeSection || '';

    const hub = screen.querySelector(`[data-settings-hub="${tab}"]`);
    if (hub) {
        hub.hidden = searching || (!split && Boolean(activeSection));
        for (const row of hub.querySelectorAll('[data-settings-action="open-settings-section"]')) {
            if (split && row.dataset.value === activeSection) row.setAttribute('aria-current', 'true');
            else row.removeAttribute('aria-current');
        }
    }

    for (const panel of screen.querySelectorAll('[data-settings-panel]')) {
        const isTarget = !searching && panel.dataset.settingsPanel === activeSection;
        panel.hidden = !isTarget;
        if (isTarget && !split) panel.setAttribute('data-history-layer', 'on');
        else panel.removeAttribute('data-history-layer');
    }

    if (tab === 'data') {
        const status = doc.getElementById('settings-device-status');
        if (status) status.hidden = searching || (!split && Boolean(activeSection));
    }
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
        resultsHost.innerHTML = searching ? searchResultsMarkup(query, { developerMode: isDeveloperMode(), signedIn: Boolean(context.currentUser) }) : '';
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
    'camera-preset': (presetId) => {
        if (typeof presetId !== 'string' || !Object.hasOwn(CAMERA_PRESETS, presetId)) return;
        const preset = CAMERA_PRESETS[presetId];
        commitAutoSaveSettings({
            receiptCameraPreset: preset.id,
            receiptCameraQuality: preset.quality,
            receiptCameraCropMargin: preset.paperMargin,
            receiptCameraMaxLongSide: preset.maxLongSide
        });
        window.render?.();
    },
    'camera-quality-help': () => {
        const rows = Object.values(CAMERA_PRESETS).map((p) => {
            const est = estimateCameraStorage({ quality: p.quality, maxLongSide: p.maxLongSide, paperMargin: p.paperMargin });
            return html`<tr>
                <td style="padding:7px 6px;border-bottom:1px solid #2a3a56;"><b>${p.label}</b><div style="font-size:.7rem;color:#94a3b8;">${p.desc}</div></td>
                <td style="padding:7px 6px;border-bottom:1px solid #2a3a56;text-align:right;white-space:nowrap;">~${est.kbPerPhoto} KB</td>
                <td style="padding:7px 6px;border-bottom:1px solid #2a3a56;text-align:right;white-space:nowrap;">~${est.photosPer100Mb}</td>
                <td style="padding:7px 6px;border-bottom:1px solid #2a3a56;text-align:right;white-space:nowrap;">~${est.monthsIn1Gb} m</td>
            </tr>`;
        });
        Modal.alert({
            title: 'Calidad y espacio de fotos',
            message: html`<div style="display:grid;gap:10px;text-align:left;font-size:.78rem;">
                <p style="margin:0;color:#cbd5e1;">Estimación aproximada en WebP tomando tu ritmo actual (~55 fotos/mes):</p>
                <div style="overflow-x:auto;">
                    <table style="width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;">
                        <thead><tr style="color:#94a3b8;font-size:.7rem;">
                            <th style="text-align:left;padding:4px 6px;border-bottom:1px solid #334155;">Preset</th>
                            <th style="text-align:right;padding:4px 6px;border-bottom:1px solid #334155;">Peso/foto</th>
                            <th style="text-align:right;padding:4px 6px;border-bottom:1px solid #334155;">En 100 MB</th>
                            <th style="text-align:right;padding:4px 6px;border-bottom:1px solid #334155;">En 1 GB</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
                <p style="margin:0;font-size:.72rem;color:#94a3b8;">El recorte elimina el fondo innecesario (mesa/piso). Mantén un margen ≥ 2% para no cortar dígitos del NCF o RNC.</p>
            </div>`
        });
    },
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
        transitionSectionPush(tab, _nav.sections[tab], 'forward', document, {
            syncSectionView: _syncSectionView,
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
        transitionSectionPush(tab, null, 'backward', document, {
            syncSectionView: _syncSectionView,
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
    'use-account-initials': () => {
        if (!context.currentUser) return;
        setAccountInitialsPreference(!prefersAccountInitials());
        context.render?.();
    },
    'login-with-google': () => window.loginWithGoogle?.(),
    'logout-firebase': () => window.logoutFirebase?.(),
    'sync-firebase-now': () => window.syncFirebaseNow?.(),
    'sync-history-now': () => window.syncHistoryNow?.(),
    'create-firebase-snapshot': () => window.createFirebaseSnapshot?.(),
    'start-maintenance-wizard': () => window.startMaintenanceWizard?.(),
    'open-project-reconciliation': () => window.openProjectReconciliation?.(),
    'private-backups': () => window.openPrivateBackups?.(),
    'export-data': () => window.exportData?.(),
    'toggle-uncompressed-backup': () => {
        setUncompressedBackupPreference(!prefersUncompressedBackup());
        context.render?.();
    },
    'toggle-deduplicated-backup': () => {
        setDeduplicatedBackupPreference(!prefersDeduplicatedBackup());
        context.render?.();
    },
    'open-project-setup': () => guardSettingsDraftOnLeave({
        onProceed: () => window.openProjectSetupModal?.()
    }),
    'open-mini-operators': () => window.openMiniOperatorsModal?.(),
    'open-import-input': () => document.getElementById('import-file-input')?.click(),
    'receive-confirmed-days': () => window.openRevisionesAttendanceImport?.(),
    'open-supabase-publication': () => window.openSupabasePublicationModal?.(),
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
    'hideDuplicateAlerts',
    'weatherEnabled',
    'scrollTopButton',
    'voiceMvpEnabled',
    'voiceUsePreviousInterest',
    'voiceKeepLoanAudio',
    'voiceFeedback',
    'voiceReviewBeforeSend',
    'newReceiptCamera',
    'receiptCamera21',
    'receiptCameraConfirm',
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

function commitAutoSaveSettings(values, deps = {}) {
    const {
        state: st = state,
        batchSetState = (cb) => stateManager.batchSetState(cb),
        save = saveApplicationData,
        now = Date.now
    } = deps;
    const entries = Object.entries(values || {});
    if (!entries.length) return { committed: false };
    batchSetState(() => {
        if (!st.settings) st.settings = {};
        for (const [k, v] of entries) st.settings[k] = v;
        st.settings.updatedAt = now();
        st.settings._isDirty = true;
    });
    save();
    return { committed: true, keys: entries.map(([k]) => k) };
}

function commitAutoSaveSetting({ key, value, deps = {} } = {}) {
    commitAutoSaveSettings({ [key]: value }, deps);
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
    if (configPanel) configPanel.hidden = !visible;
}

function _toggleAttendanceWatermarkPanel(visible) {
    const configPanel = document.getElementById('attendanceWatermarkConfigPanel');
    if (configPanel) configPanel.hidden = !visible;
}

function _toggleAttendanceDeficitPanel(visible) {
    const configPanel = document.getElementById('attendanceDeficitConfigPanel');
    if (configPanel) configPanel.hidden = !visible;
}

async function _handleEmployeeFingerprintPackingSwitch(target, row) {
    const uid = auth.currentUser?.uid;
    const requested = target.checked;
    target.disabled = true;
    let enabled = false;
    try {
        if (requested && uid && window.confirm('Actualiza todos los dispositivos de esta cuenta antes de activar. Las versiones antiguas no pueden interpretar empleados compactados. ¿Activar la compactación?')) {
            // Server-only capability check: rules deployed first. A stale
            // cached permission or a successful local toggle is not enough.
            await getDocFromServer(doc(db, 'users', uid, 'employeePackingGuards', 'v2'));
            if (auth.currentUser?.uid === uid) enabled = setEmployeeFingerprintPackingEnabled(uid, true);
        } else if (!requested) {
            setEmployeeFingerprintPackingEnabled(uid, false);
        }
    } catch (_) {
        setEmployeeFingerprintPackingEnabled(uid, false);
        window.showNotification?.('La protección de Firebase aún no está disponible. Compactación desactivada.', 'warning');
    } finally {
        target.disabled = false;
        target.checked = enabled;
        row.classList.toggle('is-active', enabled);
        row.setAttribute('aria-checked', enabled ? 'true' : 'false');
    }
}

function _handleSettingsSwitch(target) {
    const row = target.closest('.stg-switch-row');
    if (!row) return;
    if (target.id === 'employeeFingerprintPackingTest') return _handleEmployeeFingerprintPackingSwitch(target, row);
    if (target.id === 'revisionesCrossProjectTest') {
        const requested = target.checked;
        target.checked = setRevisionesCrossProject(requested);
        if (target.checked !== requested) window.showNotification?.('No se pudo cambiar la opción de prueba.', 'warning');
    }
    row.classList.toggle('is-active', target.checked);
    row.setAttribute('aria-checked', String(target.checked));
    commitAutoSaveSwitch({ id: target.id, checked: target.checked });
    if (target.id === 'weatherEnabled') _toggleWeatherPanel(target.checked);
    if (target.id === 'scrollTopButton') {
        syncBackToTop(document, { enabled: target.checked, scrollY: window.scrollY });
    }
    if (target.id === 'attendancePositionWatermarks') {
        _toggleAttendanceWatermarkPanel(target.checked);
    }
    if (target.id === 'showAttendanceCardDeficit') {
        _toggleAttendanceDeficitPanel(target.checked);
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

function _refreshCameraQualityReadout() {
    const qEl = document.getElementById('receiptCameraQuality');
    const mEl = document.getElementById('receiptCameraCropMargin');
    if (!qEl && !mEl) return;
    const profile = cameraProfile(state.settings);
    const rawQ = qEl ? Number(qEl.value) : NaN;
    const rawM = mEl ? Number(mEl.value) : NaN;
    const qualityPct = qEl && String(qEl.value).trim() !== '' && Number.isFinite(rawQ)
        ? Math.min(96, Math.max(50, Math.round(rawQ)))
        : Math.round((profile.photo?.quality ?? 0.86) * 100);
    const marginPct = mEl && String(mEl.value).trim() !== '' && Number.isFinite(rawM)
        ? Math.min(10, Math.max(1, Math.round(rawM)))
        : Math.round((profile.paperMargin ?? 0.04) * 100);
    const qLabel = document.getElementById('camera-quality-pct');
    const mLabel = document.getElementById('camera-crop-pct');
    if (qLabel) qLabel.textContent = `${qualityPct}%`;
    if (mLabel) mLabel.textContent = `${marginPct}%`;
    const estBox = document.getElementById('camera-quality-estimate');
    if (estBox) {
        const est = estimateCameraStorage({
            quality: qualityPct / 100,
            maxLongSide: profile.photo?.maxLongSide ?? 2600,
            paperMargin: marginPct / 100
        });
        const warn = marginPct < 2
            ? '<div style="color:#fbbf24;margin-top:4px;font-weight:600;">Aviso: con menos de 2% de margen puedes recortar dígitos del NCF/RNC.</div>'
            : '';
        estBox.innerHTML = `Estimado: <b>~${est.kbPerPhoto} KB/foto</b> · <b>~${est.photosPer100Mb} fotos</b> en 100 MB · <b>~${est.monthsInQuota} meses</b> en 100 MB (a ${est.photosPerMonth}/mes) · <b>~${est.monthsIn1Gb} meses</b> en 1 GB.${warn}`;
    }
}

function _clearCameraPresetButtonsInPlace() {
    document.querySelectorAll('[data-settings-action="camera-preset"]').forEach((btn) => {
        btn.setAttribute('aria-pressed', 'false');
        btn.style.borderColor = '#334155';
        btn.style.background = '#0f172a';
        btn.style.color = '#e2e8f0';
        btn.style.fontWeight = '500';
    });
}

function _hasActivePresetOrSideCap() {
    const presetKey = state.settings?.receiptCameraPreset;
    return (typeof presetKey === 'string' && Object.hasOwn(CAMERA_PRESETS, state.settings.receiptCameraPreset))
        || state.settings?.receiptCameraMaxLongSide != null;
}

function _handleSettingsChange(e) {
    const target = e.target;
    if (target?.matches('select[data-settings-action]')) {
        _SETTINGS_ACTION_MAP[target.dataset.settingsAction]?.(null, target, e);
    }
    if (target?.type === 'checkbox') _handleSettingsSwitch(target);
    if (target?.type === 'radio') _handleSettingsOption(target);
    if (target?.id === 'receiptCameraQuality') {
        const rawQ = Number(target.value);
        if (!Number.isFinite(rawQ) || String(target.value).trim() === '') return;
        const quality = Math.min(0.96, Math.max(0.5, Math.round(rawQ) / 100));
        const patch = { receiptCameraQuality: quality, receiptCameraPreset: null };
        if (_hasActivePresetOrSideCap()) {
            patch.receiptCameraMaxLongSide = cameraProfile(state.settings).photo.maxLongSide;
        }
        commitAutoSaveSettings(patch);
        _clearCameraPresetButtonsInPlace();
        _refreshCameraQualityReadout();
        return;
    }
    if (target?.id === 'receiptCameraCropMargin') {
        const rawM = Number(target.value);
        if (!Number.isFinite(rawM) || String(target.value).trim() === '') return;
        const margin = Math.min(0.1, Math.max(0.01, Math.round(rawM) / 100));
        const patch = { receiptCameraCropMargin: margin, receiptCameraPreset: null };
        if (_hasActivePresetOrSideCap()) {
            patch.receiptCameraMaxLongSide = cameraProfile(state.settings).photo.maxLongSide;
        }
        commitAutoSaveSettings(patch);
        _clearCameraPresetButtonsInPlace();
        _refreshCameraQualityReadout();
        return;
    }
    // Selects del formulario disparan 'change' (no siempre 'input'): refrescar
    // la barra de draft si el control editado es un campo borrador.
    if (_isDraftField(target)) refreshSettingsDraftBar(document);
}

// Detección de draft sucio: cualquier tipeo en un campo borrador del
// formulario de Ajustes recalcula y muestra/oculta la barra pegajosa.
function _handleSettingsInput(e) {
    if (e.target?.id === 'receiptCameraQuality' || e.target?.id === 'receiptCameraCropMargin') {
        _refreshCameraQualityReadout();
        return;
    }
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

    const splitView = isSplitLayout() && _hasDrilldownHub(activeTab);
    const activeSection = _hasDrilldownHub(activeTab)
        ? (_nav.sections[activeTab] || (splitView ? _defaultSection(activeTab) : null))
        : null;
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
    const deviceStatusHTML = activeTab === 'data' ? SettingsDashboard({ hidden: searching || (!splitView && Boolean(activeSection)) }) : '';

    return addSettingsSaveModes(`
                <div id="settings-screen"
                     data-settings-draft-tab="${activeTab}"
                     data-settings-draft-scope="${escapeAttr(JSON.stringify([activeTab, activeTab === 'calendar' ? calendarContext.payrollProjectId || 'global' : 'global']))}"
                     data-settings-view="${activeSection ? 'section' : 'hub'}"
                     data-settings-layout="${splitView ? 'split' : 'stack'}"
                     data-settings-active-section="${escapeAttr(activeSection || '')}"
                     data-settings-theme="${visualTheme}">
                    <div class="stg-shell-top">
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
                        ${searching ? searchResultsMarkup(_nav.searchQuery, { developerMode, signedIn: Boolean(context.currentUser) }) : ''}
                    </div>

                    <!-- Contenido de las Pestañas -->
                    <div data-settings-tab-body${searching ? ' hidden' : ''}>
                        ${activeTab === 'calendar' ? '<p class="settings-save-guide">Automático: se guarda al cambiar. Al guardar: confirma los cambios en la barra inferior.</p>' : ''}
                        ${activeTab === 'general' ? SettingsGeneralTab({ ...context, activeSection, split: splitView, developerMode }) : ''}
                        ${activeTab === 'data' ? SettingsDataTab({ ...context, activeSection, split: splitView, deviceStatusHTML }) : ''}
                        ${activeTab === 'calendar' ? SettingsTabCalendar(calendarContext) : ''}
                        ${activeTab === 'tests' ? SettingsTestsTab({ ...context, activeSection, split: splitView }) : ''}
                    </div>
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
                    <div class="stg-status-sub">
                        empleados (${activeEmployees} activos)
                    </div>
                    <div class="stg-status-chip">
                        <span class="stg-status-chip-label">Posiciones:</span>
                        <span class="stg-status-chip-value">${activePositions}</span>
                    </div>
                </div>
            `;
}
