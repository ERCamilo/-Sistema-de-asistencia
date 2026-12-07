/**
 * SettingsDataTab.js - Componente de la pestaña Datos (menú estilo Android)
 * Estilo visual: Material 3 / Android Settings sobre tokens de design.md
 */
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import { DateUtils } from '../../utils/DateUtils.js';
import { getReasonInfo } from '../../services/SnapshotReasons.js';
import { renderProjectReconciliationSettingsAction } from '../../features/projects/ProjectReconciliationUI.js';
import { StorageCard, StorageRecords } from './SettingsDiagnostics.js';
import {
    DATA_SECTION_GROUPS,
    buildDataSubtitles,
    settingsIcon
} from './SettingsNavigationModel.js';

function dataSubpageHeader(section) {
    return `
        <div class="stg-subpage-header">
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
        </div>
    `;
}

function renderDataSubpage(section, activeSection, body) {
    const isActive = activeSection === section.id;
    return `
        <section class="stg-subpage"
                 data-settings-panel="${section.id}"
                 aria-labelledby="stg-title-${section.id}"
                 ${isActive ? 'data-history-layer="on"' : 'hidden'}>
            ${dataSubpageHeader(section)}
            <div class="stg-subpage-body">
                ${body}
            </div>
        </section>
    `;
}

export function SettingsDataTab(context) {
    const state = context.state;
    const activeSection = context.activeSection || null;
    const currentUser = context.currentUser;
    const deviceStatusHTML = context.deviceStatusHTML || '';
    const initials = (currentUser?.displayName || 'Usuario')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(part => part[0] || '')
        .join('')
        .toUpperCase();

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
                <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="" width="20" height="20">
                Continuar con Google
            </button>
        </div>
    ` : `
        <div class="stg-user-card">
            <span class="stg-account-avatar" aria-hidden="true" data-memo-f="${escapeAttr(JSON.stringify(['account-avatar', currentUser.uid || currentUser.email, currentUser.displayName, currentUser.photoURL]))}">
                <span>${escapeHTML(initials)}</span>
                ${currentUser.photoURL ? `<img src="${escapeAttr(currentUser.photoURL)}" alt="" onerror="this.remove()">` : ''}
            </span>
            <div class="stg-user-card-info">
                <div class="stg-user-card-name">${escapeHTML(currentUser.displayName || 'Usuario')}</div>
                <div class="stg-user-card-email">${escapeHTML(currentUser.email || '')}</div>
            </div>
            <button type="button" data-settings-action="logout-firebase" class="stg-logout-btn">
                Salir
            </button>
        </div>
    `;

    const hubHTML = `
        <div class="stg-hub" data-settings-hub="data" ${activeSection ? 'hidden' : ''}>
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
                                        data-value="${item.id}">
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

    const cloudPanel = currentUser ? renderDataSubpage(sectionsById.get('cloud'), activeSection, `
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
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="backupFrequency">Copias automáticas</label>
                        <select id="backupFrequency" onchange="updateBackupFrequency(this.value)" class="form-input">
                            <option value="none" ${state.settings?.backupFrequency === 'none' ? 'selected' : ''}>Desactivado</option>
                            <option value="daily" ${state.settings?.backupFrequency === 'daily' ? 'selected' : ''}>Diario</option>
                            <option value="weekly" ${state.settings?.backupFrequency === 'weekly' ? 'selected' : ''}>Semanal</option>
                            <option value="monthly" ${state.settings?.backupFrequency === 'monthly' ? 'selected' : ''}>Mensual</option>
                        </select>
                    </div>
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="mirrorCadence">Frecuencia de actualización</label>
                        <select id="mirrorCadence" onchange="updateMirrorCadence(this.value)" class="form-input">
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

    const snapshotsPanel = currentUser ? renderDataSubpage(sectionsById.get('snapshots'), activeSection, `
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
                <p class="stg-field-hint" style="margin-bottom: 0;">
                    * Las versiones marcadas como 'Protegidas' (p. ej. pre-restauración) no se borrarán.
                </p>
            </div>
        </div>
    `) : '';

    const storagePanel = renderDataSubpage(sectionsById.get('storage'), activeSection, `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Datos Locales (Este dispositivo)</div>
            <div class="stg-m3-group stg-m3-group--padded" data-settings-storage-section>
                <h5 class="stg-card-title">Almacenamiento de este dispositivo</h5>
                ${StorageCard()}
                <div class="stg-card-title" style="margin-top: 14px;">Dónde guardar los datos principales</div>
                <div class="stg-storage-engine-grid">
                    <label class="stg-storage-engine-opt ${!state.useIndexedDB ? 'is-selected' : ''}">
                        <input type="radio"
                               name="storageTypeData"
                               value="localStorage"
                               aria-label="Guardar en LocalStorage"
                               ${!state.useIndexedDB ? 'checked' : ''}
                               onchange="handleStorageTypeChange(this.value)">
                        <span>Local</span>
                    </label>
                    <label class="stg-storage-engine-opt ${state.useIndexedDB ? 'is-selected' : ''}">
                        <input type="radio"
                               name="storageTypeData"
                               value="indexedDB"
                               aria-label="Guardar en IndexedDB"
                               ${state.useIndexedDB ? 'checked' : ''}
                               onchange="handleStorageTypeChange(this.value)">
                        <span>IndexedDB</span>
                    </label>
                </div>
                ${StorageRecords(state.useIndexedDB)}
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Archivo de respaldo (.json)</div>
            <div class="stg-m3-group stg-m3-group--padded stg-json-backup-stack">
                <button type="button" id="settings-export-json-btn" data-settings-action="export-data" class="btn btn-secondary stg-full-btn">
                    Descargar respaldo
                </button>
                <button type="button" data-settings-action="open-import-input" class="btn btn-secondary stg-full-btn">
                    Cargar respaldo
                </button>
                <input type="file" id="import-file-input" accept=".json" aria-label="Seleccionar archivo de respaldo JSON" style="display: none;" onchange="importData(event)">
            </div>
        </div>
    `);

    const healthPanel = renderDataSubpage(sectionsById.get('health'), activeSection, `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Salud de los Datos</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <p class="stg-sub-desc">
                    Busca y resuelve inconsistencias, como empleados con números de ficha duplicados.
                </p>
                <button type="button" id="settings-duplicates-btn" data-settings-action="start-maintenance-wizard" class="stg-action" style="width: 100%;">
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

    const dangerPanel = renderDataSubpage(sectionsById.get('danger'), activeSection, `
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
                <div class="stg-danger-zone" style="margin-top: 0;">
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
            <div class="stg-header">
                <div>
                    <h3>Versiones de respaldo</h3>
                </div>
            </div>

            ${isLoading ? `
                <div style="padding: 20px; text-align: center; color: var(--stg-text-secondary);">
                    <div class="spinner" style="margin: 0 auto 10px;"></div>
                    Cargando versiones desde la nube...
                </div>
            ` : snapshots.length === 0 ? `
                <div style="padding: 20px; text-align: center; color: var(--stg-text-secondary); font-style: italic;">
                    No hay snapshots disponibles en esta cuenta.
                </div>
            ` : `
                <div style="display: flex; flex-direction: column; gap: 8px;">
                    ${snapshots.map(snap => {
                        const info = getReasonInfo(snap.reason, snap.type);
                        const badgeLabel = snap.type === 'pre-restore'
                            ? 'PROTEGIDO'
                            : (snap.type === 'auto' ? 'AUTO' : 'MANUAL');
                        const badgeColor = 'var(--on-accent)';
                        const badgeBg = snap.type === 'pre-restore' ? 'var(--good)' : 'var(--accent)';
                        return `
                        <div class="stg-snapshot">
                            <div style="flex: 1; min-width: 0;">
                                <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px; flex-wrap: wrap;">
                                    <span style="font-size: 0.75rem; padding: 2px 6px; border-radius: 4px; background: ${badgeBg}; color: ${badgeColor}; border: 1px solid ${badgeColor}; font-weight: ${snap.type === 'pre-restore' ? '700' : '600'};">
                                        ${badgeLabel}
                                    </span>
                                    <span style="color: var(--stg-text-primary); font-weight: 600; font-size: 0.9rem;">
                                        ${DateUtils.formatDateTime(snap.createdAt)}
                                    </span>
                                </div>
                                <div style="color: var(--text-dim); font-size: 0.8rem; font-weight: 500; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                                    <span>${info.icon || ''}</span>
                                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHTML(info.label)}</span>
                                </div>
                                ${snap.userNote ? `
                                    <div style="color: var(--stg-text-secondary); font-size: 0.75rem; font-style: italic; margin-bottom: 4px; padding-left: 6px; border-left: 2px solid var(--border);">
                                        "${escapeHTML(snap.userNote)}"
                                    </div>
                                ` : ''}
                                <div style="color: var(--stg-text-secondary); font-size: 0.75rem; display: flex; align-items: center; gap: 4px;">
                                    ${icons.get('personnel', { size: 12 })} ${snap.employeeCount} empleados <span style="opacity: 0.4;">|</span> ${icons.get('file', { size: 12 })} ${snap.attendanceCount} registros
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

            <p style="margin: 16px 0 0 0; font-size: 0.74rem; color: var(--stg-text-secondary); line-height: 1.45;">
                <strong>Nota:</strong> Al restaurar una versión, se sobrescribirán los datos actuales. Asegúrate de crear un snapshot nuevo antes si no estás seguro.
            </p>
        </div>
    `;
}
