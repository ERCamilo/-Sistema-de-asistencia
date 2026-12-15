// Tarjeta de aplicación (versión, instalar, actualizar, reparar). Extraído de SettingsUI.js.
import { APP_CONFIG } from '../../config/Config.js';
import { escapeAttr, escapeHTML } from '../../utils/Sanitize.js';
import { settingsIcon } from './SettingsNavigationModel.js';

export function SettingsAppCard({ developerMode = false, hidden = false, state = null } = {}) {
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
