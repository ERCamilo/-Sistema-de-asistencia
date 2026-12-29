import './SettingsDomActions.js';
/**
 * SettingsDataTab.js - Componente de la pestaña Datos, Sincronización y Backups
 * Arquitectura: Hub agrupado estilo Android (Material 3) + subpantallas enfocadas.
 */
import { escapeHTML } from '../../utils/Sanitize.js';
import { getAccountProfile, prefersAccountInitials, renderAccountAvatar } from '../AccountProfile.js';
import { DateUtils } from '../../utils/DateUtils.js';
import { getReasonInfo } from '../../services/SnapshotReasons.js';
import { renderProjectReconciliationSettingsAction } from '../../features/projects/ProjectReconciliationStatus.js';
import { StorageCard, StorageRecords } from './SettingsDiagnostics.js';
import {
    DATA_SECTION_GROUPS,
    buildDataSubtitles,
    settingsIcon
} from './SettingsNavigationModel.js';

function renderDataSubpageHeader(section) {
    return `
        <header class="stg-subpage-header">
            <button type="button"
                    class="stg-back-btn"
                    data-settings-action="settings-back"
                    data-history-close
                    aria-label="Volver a Datos">
                ${settingsIcon('arrowLeft', { size: 20 })}
            </button>
            <div class="stg-subpage-heading">
                <h4 id="stg-title-${section.id}">${escapeHTML(section.title)}</h4>
                <p>${escapeHTML(section.desc)}</p>
            </div>
        </header>
    `;
}

function renderDataSubpage(section, activeSection, body, split = false) {
    const isActive = activeSection === section.id;
    const panelAttr = isActive ? (split ? '' : 'data-history-layer="on"') : 'hidden';
    return `
        <section class="stg-subpage"
                 data-settings-panel="${section.id}"
                 aria-labelledby="stg-title-${section.id}"
                 ${panelAttr}>
            ${renderDataSubpageHeader(section)}
            <div class="stg-subpage-body">
                ${body}
            </div>
        </section>
    `;
}
import { prefersUncompressedBackup, prefersDeduplicatedBackup } from '../../services/UnifiedBackupBuilder.js';

export function SettingsDataTab(context) {
    const state = context.state;
    const currentUser = context.currentUser;
    const activeSection = context.activeSection || null;
    const deviceStatusHTML = context.deviceStatusHTML || '';
    const profile = currentUser ? getAccountProfile(currentUser) : null;
    const initialsActive = !!profile?.photoURL && prefersAccountInitials();
    const uncompressedBackup = prefersUncompressedBackup();
    const deduplicatedBackup = prefersDeduplicatedBackup();

    const subtitles = buildDataSubtitles(state, currentUser);
    const sectionsById = new Map();
    for (const group of DATA_SECTION_GROUPS) {
        for (const item of group.items) sectionsById.set(item.id, item);
    }

    const accountHeroHTML = !currentUser ? `
        <div class="stg-panel stg-account-hero">
            <div class="stg-header">
                <div>
                    <h3>Sincronización en la Nube</h3>
                    <p>Conecta tu cuenta de Google para respaldar tus datos y acceder desde cualquier dispositivo.</p>
                </div>
            </div>
            <button type="button" data-settings-action="login-with-google" class="stg-login-cta">
                <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" width="20" height="20" alt="">
                Continuar con Google
            </button>
        </div>
    ` : `
        <div class="stg-user-card">
            ${renderAccountAvatar(currentUser, profile, 'stg-account-avatar')}
            <div class="stg-user-card-info">
                <div class="stg-user-card-name">${escapeHTML(profile.displayName)}</div>
                <div class="stg-user-card-email">${escapeHTML(profile.email)}</div>
            </div>
            <button type="button" data-settings-action="logout-firebase" class="stg-logout-btn">
                Salir
            </button>
        </div>
        ${profile.photoURL ? `
            <button type="button" class="stg-switch-row ${initialsActive ? 'is-active' : ''}" role="switch" aria-checked="${initialsActive}"
                data-settings-action="use-account-initials">
                <span class="stg-switch-copy">
                    <strong>Usar iniciales</strong>
                    <small>Oculta la foto de Google en este dispositivo.</small>
                </span>
                <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
            </button>
        ` : ''}
    `;

    const hubHTML = `
        <div class="stg-hub" data-settings-hub="data" ${activeSection && !context?.split ? 'hidden' : ''}>
            ${deviceStatusHTML}
            ${accountHeroHTML}
            ${DATA_SECTION_GROUPS.map(group => {
                const visibleItems = group.items.filter(item => !item.requiresAuth || !!currentUser);
                if (!visibleItems.length) return '';
                const groupTitle = !currentUser && group.guestTitle ? group.guestTitle : group.title;
                return `
                    <section class="stg-m3-section" aria-label="${escapeAttr(groupTitle)}">
                        <div class="stg-m3-section-title">${escapeHTML(groupTitle)}</div>
                        <div class="stg-m3-group">
                            ${visibleItems.map(item => `
                                <button type="button"
                                        class="stg-m3-row"
                                        data-settings-action="open-settings-section"
                                        data-value="${item.id}"${context?.split && activeSection === item.id ? ' aria-current="true"' : ''}>
                                    <span class="stg-m3-icon is-${item.tone}">${settingsIcon(item.icon, { size: 20 })}</span>
                                    <span class="stg-m3-copy">
                                        <strong>${escapeHTML(item.title)}</strong>
                                        <small>${escapeHTML(subtitles[item.id] || item.desc)}</small>
                                    </span>
                                    <span class="stg-m3-chevron">${settingsIcon('chevronRight', { size: 18 })}</span>
                                </button>
                            `).join('')}
                        </div>
                    </section>
                `;
            }).join('')}
        </div>
    `;

    const split = Boolean(context?.split);
    const page = (id, body) => renderDataSubpage(sectionsById.get(id), activeSection, body, split);
    const cloudPanel = currentUser ? page('cloud', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Respaldos en la nube</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="stg-actions-grid">
                    <button type="button" data-settings-action="sync-firebase-now" class="stg-action">
                        <span class="stg-action-icon blue">${settingsIcon('cloud', { size: 20 })}</span>
                        <span class="stg-action-copy">
                            <strong>Sincronizar datos</strong>
                            <small>Sincronizar estado actual con la nube.</small>
                        </span>
                    </button>
                    <button type="button" data-settings-action="sync-history-now" class="stg-action">
                        <span class="stg-action-icon cyan">${settingsIcon('calendar', { size: 20 })}</span>
                        <span class="stg-action-copy">
                            <strong>Sincronizar historial</strong>
                            <small>Sincronizar historial completo.</small>
                        </span>
                    </button>
                    <button type="button" data-settings-action="create-firebase-snapshot" class="stg-action span-2">
                        <span class="stg-action-icon green">${settingsIcon('history', { size: 20 })}</span>
                        <span class="stg-action-copy">
                            <strong>Crear copia de respaldo</strong>
                            <small>Guarda una copia manual del estado actual.</small>
                        </span>
                    </button>
                </div>

                <hr class="stg-divider">

                <div class="stg-data-select-grid">
                    <div class="form-group stg-fg-flush">
                        <label class="form-label" for="backupFrequency">Copias automáticas</label>
                        <select id="backupFrequency" data-ui-change="updateBackupFrequency" class="form-input">
                            <option value="none" ${state.settings?.backupFrequency === 'none' ? 'selected' : ''}>Desactivado</option>
                            <option value="daily" ${state.settings?.backupFrequency === 'daily' ? 'selected' : ''}>Diario</option>
                            <option value="weekly" ${state.settings?.backupFrequency === 'weekly' ? 'selected' : ''}>Semanal</option>
                            <option value="monthly" ${state.settings?.backupFrequency === 'monthly' ? 'selected' : ''}>Mensual</option>
                        </select>
                    </div>
                    <div class="form-group stg-fg-flush">
                        <label class="form-label" for="mirrorCadence">Frecuencia de actualización</label>
                        <select id="mirrorCadence" data-ui-change="updateMirrorCadence" class="form-input">
                            <option value="instant" ${state.settings?.mirrorCadence === 'instant' ? 'selected' : ''}>Instantáneo (Sin espera)</option>
                            <option value="1m" ${state.settings?.mirrorCadence === '1m' ? 'selected' : ''}>1 min (Rápido)</option>
                            <option value="5m" ${(state.settings?.mirrorCadence === '5m' || !state.settings?.mirrorCadence) ? 'selected' : ''}>5 min (Recomendado)</option>
                            <option value="15m" ${state.settings?.mirrorCadence === '15m' ? 'selected' : ''}>15 min (Ahorro)</option>
                            <option value="manual" ${state.settings?.mirrorCadence === 'manual' ? 'selected' : ''}>Solo al cerrar / Manual</option>
                        </select>
                    </div>
                </div>
            </div>
        </div>
    `) : '';

    const snapshotsPanel = currentUser ? page('snapshots', `
        <div id="settings-snapshots-panel">
            ${SnapshotHistory(context)}
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Limpieza de Historial (Snapshots)</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="stg-snapshot-bulk-grid">
                    <button type="button" data-settings-action="bulk-delete-snapshots" data-value="auto" class="btn btn-secondary">
                        Borrar Todos los Autos
                    </button>
                    <button type="button" data-settings-action="bulk-delete-snapshots" data-value="manual" class="btn btn-secondary">
                        Borrar Todos los Manuales
                    </button>
                </div>
                <p class="stg-field-hint stg-hint-flush">
                    * Las versiones marcadas como 'Protegidas' (p. ej. pre-restauración) no se borrarán.
                </p>
            </div>
        </div>
    `) : '';

    const storagePanel = page('storage', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Datos Locales (Este dispositivo)</div>
            <div class="stg-m3-group stg-m3-group--padded" data-settings-storage-section>
                <h5 class="stg-card-title">Almacenamiento de este dispositivo</h5>
                ${StorageCard()}
                <div class="stg-card-title stg-card-title--spaced">Dónde guardar los datos principales</div>
                <div class="stg-storage-engine-grid">
                    <label class="stg-storage-engine-opt ${!state.useIndexedDB ? 'is-selected' : ''}">
                        <input type="radio"
                               name="storageTypeData"
                               value="localStorage"
                               aria-label="Guardar en LocalStorage"
                               ${!state.useIndexedDB ? 'checked' : ''}
                               data-ui-change="handleStorageTypeChange">
                        <span>Local</span>
                    </label>
                    <label class="stg-storage-engine-opt ${state.useIndexedDB ? 'is-selected' : ''}">
                        <input type="radio"
                               name="storageTypeData"
                               value="indexedDB"
                               aria-label="Guardar en IndexedDB"
                               ${state.useIndexedDB ? 'checked' : ''}
                               data-ui-change="handleStorageTypeChange">
                        <span>IndexedDB</span>
                    </label>
                </div>
                ${StorageRecords(state.useIndexedDB)}
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Archivo de respaldo (${uncompressedBackup ? '.json' : '.json.gz'})</div>
            <div class="stg-m3-group stg-m3-group--padded stg-json-backup-stack">
                <button type="button" class="stg-switch-row ${uncompressedBackup ? 'is-active' : ''}" role="switch" aria-checked="${uncompressedBackup}"
                    data-settings-action="toggle-uncompressed-backup">
                    <span class="stg-switch-copy"><strong>Sin comprimir (.json)</strong><small>Compatible con versiones antiguas de SA y herramientas externas.</small></span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </button>
                ${!uncompressedBackup ? `<button type="button" class="stg-switch-row ${deduplicatedBackup ? 'is-active' : ''}" role="switch" aria-checked="${deduplicatedBackup}"
                    data-settings-action="toggle-deduplicated-backup">
                    <span class="stg-switch-copy"><strong>Respaldo compacto</strong><small>Reduce huellas de nómina repetidas sin pérdida de datos. Solo se restaura en SA actualizado.</small></span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </button>` : ''}
                <button type="button" id="settings-export-json-btn" data-settings-action="export-data" class="btn btn-secondary stg-full-btn">
                    Descargar respaldo ${uncompressedBackup ? '(.json)' : '(.json.gz)'}
                </button>
                <button type="button" data-settings-action="open-import-input" class="btn btn-secondary stg-full-btn">
                    Cargar respaldo
                </button>
                <button type="button" id="settings-private-backups-btn" data-settings-action="private-backups" class="btn btn-secondary stg-full-btn">
                    Mis copias privadas en Supabase
                </button>
                <small>Guarda o recupera el respaldo (.json o .json.gz) de todas tus obras. Solo tu cuenta puede abrirlo desde SA.</small>
                <input type="file" id="import-file-input" class="stg-visually-hidden-file" accept=".json,.gz,.json.gz,application/gzip,application/json" aria-label="Seleccionar archivo de respaldo" data-ui-change="importData">
            </div>
        </div>
    `);

    const healthPanel = page('health', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Salud de los Datos</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <p class="stg-sub-desc">
                    Busca y resuelve inconsistencias, como empleados con números de ficha duplicados.
                </p>
                <button type="button" id="settings-duplicates-btn" data-settings-action="start-maintenance-wizard" class="stg-action stg-full-btn">
                    <span class="stg-action-icon cyan">${settingsIcon('shield', { size: 20 })}</span>
                    <span class="stg-action-copy">
                        <strong>Duplicados</strong>
                        <small>Une copias de un mismo empleado y corrige fichas repetidas.</small>
                    </span>
                </button>
                ${renderProjectReconciliationSettingsAction()}
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Limpieza de datos</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="settings-inline-action">
                    <span>
                        Elimina el historial de asistencia de empleados que ya <strong>fueron borrados</strong> y cuyos registros quedaron sueltos. No afecta a los empleados actuales.
                    </span>
                    <button type="button" id="settings-purge-orphan-btn" data-settings-action="purge-orphan-attendance" class="btn btn-secondary stg-danger-outline-btn">
                        Eliminar historial de empleados borrados
                    </button>
                </div>
            </div>
        </div>
    `);

    const dangerPanel = page('danger', `
        ${currentUser ? `
            <div class="stg-m3-section">
                <div class="stg-m3-section-title">Gestión de Nube (Google Account)</div>
                <div class="stg-m3-group stg-m3-group--padded">
                    <div class="stg-actions-grid">
                        <button type="button" data-settings-action="download-from-cloud" class="stg-action">
                            <span class="stg-action-icon blue">${settingsIcon('cloud', { size: 20 })}</span>
                            <span class="stg-action-copy">
                                <strong>Descargar y Reemplazar</strong>
                                <small>Borra lo de este equipo y deja la nube como única fuente.</small>
                            </span>
                        </button>
                        <button type="button" data-settings-action="upload-to-cloud" class="stg-action">
                            <span class="stg-action-icon green">${settingsIcon('cloud', { size: 20 })}</span>
                            <span class="stg-action-copy">
                                <strong>Subir y Reemplazar</strong>
                                <small>Borra lo de la nube y la deja igual a este equipo (con snapshot previo).</small>
                            </span>
                        </button>
                    </div>

                    <div class="stg-danger-zone">
                        <div class="stg-danger-zone-copy">
                            <div class="stg-danger-zone-title">ELIMINAR DATOS DE LA NUBE</div>
                            <div class="stg-danger-zone-desc">Borra permanentemente tu respaldo en Google/Firebase. El teléfono no se verá afectado.</div>
                        </div>
                        <button type="button" data-settings-action="delete-cloud-data" class="btn btn-danger stg-danger-outline-btn">
                            Borrar Nube
                        </button>
                    </div>
                </div>
            </div>
        ` : ''}

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Dispositivo local</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="stg-danger-zone stg-danger-zone--flush">
                    <div class="stg-danger-zone-copy">
                        <div class="stg-danger-zone-title">BORRADO LOCAL TOTAL</div>
                        <div class="stg-danger-zone-desc">Limpia este teléfono por completo. Los datos en la nube NO se borrarán.</div>
                    </div>
                    <button type="button" id="settings-delete-local-btn" data-settings-action="delete-all-data" class="btn btn-danger">
                        Borrar Local
                    </button>
                </div>
            </div>
        </div>
    `);

    return `
        ${hubHTML}
        ${cloudPanel}
        ${snapshotsPanel}
        ${storagePanel}
        ${healthPanel}
        ${dangerPanel}
    `;
}

function SnapshotHistory(context) {
    const state = context.state;
    const icons = context.icons;
    const snapshots = state.snapshots || [];
    const isLoading = state.isLoadingSnapshots;

    return `
        <div class="stg-panel">
            ${isLoading ? `
                <div class="stg-snap-state">
                    <div class="spinner stg-snap-spinner"></div>
                    Cargando versiones desde la nube...
                </div>
            ` : snapshots.length === 0 ? `
                <div class="stg-snap-state is-empty">
                    No hay snapshots disponibles en esta cuenta.
                </div>
            ` : `
                <div class="stg-snap-list">
                    ${snapshots.map(snap => {
                        const info = getReasonInfo(snap.reason, snap.type);
                        const isProtected = snap.type === 'pre-restore';
                        const badgeLabel = isProtected
                            ? 'PROTEGIDO'
                            : (snap.type === 'auto' ? 'AUTO' : 'MANUAL');
                        return `
                        <div class="stg-snapshot">
                            <div class="stg-snap-info">
                                <div class="stg-snap-head">
                                    <span class="stg-snap-badge ${isProtected ? 'is-protected' : ''}">
                                        ${badgeLabel}
                                    </span>
                                    <span class="stg-snap-date">
                                        ${DateUtils.formatDateTime(snap.createdAt)}
                                    </span>
                                </div>
                                <div class="stg-snap-reason">
                                    <span>${info.icon || ''}</span>
                                    <span class="stg-snap-reason-label">${escapeHTML(info.label)}</span>
                                </div>
                                ${snap.userNote ? `
                                    <div class="stg-snap-note">
                                        "${escapeHTML(snap.userNote)}"
                                    </div>
                                ` : ''}
                                <div class="stg-snap-counts">
                                    ${icons.get('personnel', { size: 12 })} ${snap.employeeCount} empleados <span class="stg-snap-sep">|</span> ${icons.get('file', { size: 12 })} ${snap.attendanceCount} registros
                                </div>
                            </div>
                            <div class="stg-snapshot-actions">
                                <button type="button" data-settings-action="delete-snapshot" data-id="${escapeAttr(snap.id)}" aria-label="Eliminar snapshot"
                                        class="btn btn-danger stg-snapshot-delete-btn"
                                        title="Eliminar permanentemente">
                                    ${settingsIcon('close', { size: 16 })}
                                </button>
                                <button type="button" data-settings-action="restore-snapshot" data-id="${escapeAttr(snap.id)}" aria-label="Restaurar snapshot"
                                        class="btn btn-secondary stg-snapshot-restore-btn">
                                    Restaurar
                                </button>
                            </div>
                        </div>
                    `;
                    }).join('')}
                </div>
            `}

            <p class="stg-snap-footnote">
                <strong>Nota:</strong> Al restaurar una versión, se sobrescribirán los datos actuales. Asegúrate de crear un snapshot nuevo antes si no estás seguro.
            </p>
        </div>
    `;
}
