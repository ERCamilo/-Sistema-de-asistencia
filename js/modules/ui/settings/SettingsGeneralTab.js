import './SettingsDomActions.js';
/**
 * SettingsGeneralTab.js - Componente de la pestaña General
 * Estilo visual: SyncCenter (stg-* classes)
 */
import { normalizeHelpMode } from '../../components/HelpController.js';
import { escapeAttr, escapeHTML } from '../../utils/Sanitize.js';
import { SettingsVoiceCard } from './SettingsVoiceCard.js';


export function SettingsGeneralTab(context) {
    const state = context.state;
    const icons = context.icons;
    const helpMode = normalizeHelpMode(state.settings.helpMode);
    let currentAddress = 'No disponible';
    let currentOrigin = 'No disponible';
    try {
        const pageUrl = new URL(globalThis.location.href);
        pageUrl.username = '';
        pageUrl.password = '';
        pageUrl.search = '';
        pageUrl.hash = '';
        currentAddress = pageUrl.href;
        const origin = globalThis.location.origin;
        currentOrigin = origin === 'null' ? 'Sin origen web (null)' : origin || 'No disponible';
    } catch (_) { /* Some app containers do not expose a usable page location. */ }
    const iconSetOptions = icons.getAvailableSets()
        .map(set => `<option value="${set}" ${state.settings.iconSet === set ? 'selected' : ''}>${set}</option>`)
        .join('');

    return (renderSettingsCompanyAndProjects(state, currentAddress, currentOrigin) +
        renderSettingsNavigation(state) +
        renderSettingsAttendanceDisplay(state) +
        renderSettingsHeaderOptions(state) +
        renderSettingsWeather(state) +
        renderSettingsWeatherSearchAndFilters(state, icons) +
        renderSettingsLoanMetrics(icons, state) +
        renderSettingsIconOptions(iconSetOptions, context, helpMode) +
        renderSettingsInteractionControls(state));
}

function renderSettingsCompanyAndProjects(state, currentAddress, currentOrigin) {
    return `
                <!-- Información de la Empresa -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>Información de la Empresa</h3>
                        </div>
                    </div>
                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="companyName">Nombre de la Empresa</label>
                        <input type="text" 
                               id="companyName" 
                               value="${escapeAttr(state.settings.companyName)}"
                               class="form-input"
                               placeholder="Ej: Constructora El Progreso">
                    </div>
                </div>

                <section class="stg-panel stg-access-address" aria-labelledby="settings-access-title">
                    <div class="stg-header">
                        <div><h3 id="settings-access-title">Dirección de SA</h3></div>
                    </div>
                    <dl>
                        <div><dt>Página actual</dt><dd><code data-settings-current-address>${escapeHTML(currentAddress)}</code></dd></div>
                        <div><dt>Origen de conexión</dt><dd><code data-settings-current-origin>${escapeHTML(currentOrigin)}</code></dd></div>
                    </dl>
                </section>

                <!-- Proyectos -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>Configuración de proyectos</h3>
                        </div>
                    </div>
                    <p style="font-size:0.82rem;color:var(--stg-text-secondary);line-height:1.55;margin:0 0 12px;">
                        Elige el proyecto de trabajo para organizar su personal y compartir información con Mini.
                    </p>
                    <button type="button" data-settings-action="open-project-setup" class="btn-secondary" style="width:100%;justify-content:center;padding:10px;border-radius:8px;">
                        Configurar proyecto
                    </button>
                </div>

`;
}

function renderSettingsNavigation(state) {
    return `                <!-- Interfaz -->
                <div class="stg-panel">
                    <div class="stg-header" style="margin-bottom: 14px;">
                        <div>
                            <h3>Interfaz de Navegación</h3>
                        </div>
                    </div>
                    
                    <label class="stg-switch-row ${state.settings.legacyNavigation ? 'is-active' : ''}" 
                           role="switch" aria-checked="${!!state.settings.legacyNavigation}">
                        <input type="checkbox" id="legacyNavigation" ${state.settings.legacyNavigation ? 'checked' : ''}>
                        <span class="stg-switch-copy">
                            <strong>Usar Menú Superior Clásico</strong>
                            <small>Si se activa, el menú se mostrará como pestañas en la parte superior en lugar de la barra flotante inferior.</small>
                        </span>
                        <span class="stg-switch-track" aria-hidden="true">
                            <span class="stg-switch-handle"></span>
                        </span>
                    </label>

                    <label class="stg-switch-row ${state.settings.hideDuplicateAlerts ? 'is-active' : ''}"
                           role="switch" aria-checked="${!!state.settings.hideDuplicateAlerts}">
                        <input type="checkbox" id="hideDuplicateAlerts" ${state.settings.hideDuplicateAlerts ? 'checked' : ''}>
                        <span class="stg-switch-copy">
                            <strong>Ocultar Alertas de Duplicados</strong>
                            <small>Si se activa, el triángulo no se mostrará en el menú principal aunque existan conflictos.</small>
                        </span>
                        <span class="stg-switch-track" aria-hidden="true">
                            <span class="stg-switch-handle"></span>
                        </span>
                    </label>

                    <label class="stg-switch-row ${state.settings.weatherEnabled === true ? 'is-active' : ''}"
                           role="switch" aria-checked="${state.settings.weatherEnabled === true}">
                        <input type="checkbox" id="weatherEnabled" ${state.settings.weatherEnabled === true ? 'checked' : ''}>
                        <span class="stg-switch-copy">
                            <strong>Mostrar Barra de Clima</strong>
                            <small>Muestra una barra con el pronostico del clima encima de la lista de asistencia. Desactivado por defecto.</small>
                        </span>
                        <span class="stg-switch-track" aria-hidden="true">
                            <span class="stg-switch-handle"></span>
                        </span>
                    </label>

`;
}

function renderSettingsAttendanceDisplay(state) {
    return `                    <label class="stg-switch-row ${state.settings.scrollTopButton === true ? 'is-active' : ''}"
                           role="switch" aria-checked="${state.settings.scrollTopButton === true}">
                        <input type="checkbox" id="scrollTopButton" ${state.settings.scrollTopButton === true ? 'checked' : ''}>
                        <span class="stg-switch-copy">
                            <strong>Botón para subir rápido</strong>
                            <small>Muestra un botón flotante para volver al inicio de la pantalla. Oculto por defecto porque tapa parte de la pantalla.</small>
                        </span>
                        <span class="stg-switch-track" aria-hidden="true">
                            <span class="stg-switch-handle"></span>
                        </span>
                    </label>

                    <label class="stg-switch-row ${state.settings.attendancePositionWatermarks !== false ? 'is-active' : ''}"
                           role="switch" aria-checked="${state.settings.attendancePositionWatermarks !== false}">
                        <input type="checkbox"
                               id="attendancePositionWatermarks"
                               ${state.settings.attendancePositionWatermarks !== false ? 'checked' : ''}>
                        <span class="stg-switch-copy">
                            <strong>Mostrar Marca de Agua en Asistencia</strong>
                            <small>Identifica visualmente cada tarjeta mediante el número del empleado o el icono del puesto.</small>
                        </span>
                        <span class="stg-switch-track" aria-hidden="true">
                            <span class="stg-switch-handle"></span>
                        </span>
                    </label>

                    <div id="attendanceWatermarkConfigPanel"
                         class="stg-card stg-watermark-config"
                         style="display: ${state.settings.attendancePositionWatermarks !== false ? 'grid' : 'none'};">
                        <fieldset class="stg-choice-fieldset">
                            <legend>Cuándo mostrarla</legend>
                            <div class="stg-choice-group">
                                <label class="stg-choice-option ${state.settings.attendanceWatermarkVisibility === 'always' ? 'is-selected' : ''}">
                                    <input type="radio"
                                           name="attendanceWatermarkVisibility"
                                           value="always"
                                           ${state.settings.attendanceWatermarkVisibility === 'always' ? 'checked' : ''}>
                                    <span>Siempre visible</span>
                                </label>
                                <label class="stg-choice-option ${state.settings.attendanceWatermarkVisibility !== 'always' ? 'is-selected' : ''}">
                                    <input type="radio"
                                           name="attendanceWatermarkVisibility"
                                           value="present"
                                           ${state.settings.attendanceWatermarkVisibility !== 'always' ? 'checked' : ''}>
                                    <span>Solo si está presente</span>
                                </label>
                            </div>
                        </fieldset>

`;
}

function renderSettingsHeaderOptions(state) {
    return `                        <fieldset class="stg-choice-fieldset">
                            <legend>Qué mostrar</legend>
                            <div class="stg-choice-group">
                                <label class="stg-choice-option ${state.settings.attendanceWatermarkContent === 'number' ? 'is-selected' : ''}">
                                    <input type="radio"
                                           name="attendanceWatermarkContent"
                                           value="number"
                                           ${state.settings.attendanceWatermarkContent === 'number' ? 'checked' : ''}>
                                    <span>Número del empleado</span>
                                </label>
                                <label class="stg-choice-option ${state.settings.attendanceWatermarkContent !== 'number' ? 'is-selected' : ''}">
                                    <input type="radio"
                                           name="attendanceWatermarkContent"
                                           value="position"
                                           ${state.settings.attendanceWatermarkContent !== 'number' ? 'checked' : ''}>
                                    <span>Icono del trabajo</span>
                                </label>
                            </div>
                        </fieldset>
                    </div>

                    <label class="stg-switch-row ${state.settings.showAttendanceCardDeficit === true ? 'is-active' : ''}"
                           role="switch" aria-checked="${state.settings.showAttendanceCardDeficit === true}">
                        <input type="checkbox"
                               id="showAttendanceCardDeficit"
                               ${state.settings.showAttendanceCardDeficit === true ? 'checked' : ''}>
                        <span class="stg-switch-copy">
                            <strong>Mostrar déficit en las tarjetas</strong>
                            <small>Agrega el faltante al resumen compacto de cada trabajador.</small>
                        </span>
                        <span class="stg-switch-track" aria-hidden="true">
                            <span class="stg-switch-handle"></span>
                        </span>
                    </label>

                    <div class="form-group" style="margin-top: 16px; margin-bottom: 16px;">
                        <label class="form-label" for="attendanceDeficitUnit">Mostrar déficit de asistencia en</label>
                        <select id="attendanceDeficitUnit" class="form-input">
                            <option value="days" ${state.settings.attendanceDeficitUnit !== 'hours' ? 'selected' : ''}>Días</option>
                            <option value="hours" ${state.settings.attendanceDeficitUnit === 'hours' ? 'selected' : ''}>Horas</option>
                        </select>
                        <div style="font-size: 0.73rem; color: var(--stg-text-secondary); margin-top: 8px; line-height: 1.5;">
                            Cambia la unidad compacta del déficit en las tarjetas de asistencia.
                        </div>
                    </div>

`;
}

function renderSettingsWeather(state) {
    return `                    <div id="weatherConfigPanel" class="stg-card" style="margin-top: 4px; margin-left: 0; display: ${state.settings.weatherEnabled === true ? 'block' : 'none'};">
                        <div class="stg-card-title">Configuración del Clima</div>
                        <div class="form-group" style="margin-bottom: 16px;">
                            <label class="form-label" for="weatherApiKey" style="font-size: 0.85rem; color: #94a3b8;">
                                API Key de WeatherAPI.com
                            </label>
                            <div style="display: flex; gap: 8px; align-items: center;">
                                <input type="password"
                                       id="weatherApiKey"
                                       value="${escapeAttr(state.settings.weatherApiKey || '')}"
                                       placeholder="Pega tu API key aqui"
                                       class="form-input"
                                       style="flex: 1; font-family: monospace; font-size: 0.85rem;"
                                       autocomplete="off">
                                <button type="button"
                                        data-ui-click="toggleWeatherApiKey"
                                        style="background: var(--stg-card-bg); border: 1px solid var(--stg-border-card); color: var(--stg-text-primary); padding: 8px 10px; border-radius: 6px; cursor: pointer; font-size: 0.8rem; white-space: nowrap;">
                                    Ver/Ocultar
                                </button>
                            </div>
                            <div style="font-size: 0.72rem; color: var(--stg-text-secondary); margin-top: 8px; line-height: 1.5;">
                                Sin API key se muestran datos de ejemplo (mock). Registrate gratis en
                                <a href="https://www.weatherapi.com/signup.aspx" target="_blank" rel="noopener" style="color: #06b6d4; text-decoration: underline;">weatherapi.com</a>
                                para obtener datos reales (1M llamadas/mes gratis, sin tarjeta).
                            </div>
                        </div>

                        <hr class="stg-divider">

                        <div class="form-group" style="margin-bottom: 0;">
                            <label class="form-label" for="weatherLocationInput" style="font-size: 0.85rem; color: #94a3b8;">
                                Ubicación de Referencia (Coordenadas de Google Maps)
                            </label>
                            <input type="text"
                                   id="weatherLocationInput"
                                   value="${escapeAttr(state.settings.weatherLocationRaw || '')}"
                                   placeholder="Ej: 18.4716, -69.8927 o @18.4716,-69.8927"
                                   class="form-input"
                                   style="width: 100%; font-size: 0.85rem; box-sizing: border-box;"
                                   autocomplete="off">
                            <div style="font-size: 0.72rem; color: var(--stg-text-secondary); margin-top: 8px; line-height: 1.5;">
                                Puedes copiar y pegar coordenadas de Google Maps directamente haciendo clic derecho en el mapa o copiando el fragmento con <code>@</code> de la barra de direcciones. Por defecto usa Santo Domingo, RD.
                            </div>
                        </div>
                        ${state.settings.weatherApiKey ? `
                            <div style="font-size: 0.72rem; color: #10b981; border-top: 1px solid #243044; padding-top: 8px; margin-top: 12px;">
                                Provider activo: ${state.settings.weatherProvider || 'weatherapi'}
                            </div>
                        ` : ''}
                    </div>

`;
}

function renderSettingsWeatherSearchAndFilters(state, icons) {
    return `                    <hr class="stg-divider">

                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="scrollbarMode" style="margin-bottom: 8px; display: block;">Visibilidad del Mini-mapa (Barra Lateral)</label>
                        <select id="scrollbarMode" class="form-input">
                            <option value="always" ${state.settings.scrollbarMode === 'always' ? 'selected' : ''}>Siempre Visible</option>
                            <option value="on-scroll" ${state.settings.scrollbarMode === 'on-scroll' ? 'selected' : ''}>Solo al hacer scroll (Interactivo)</option>
                            <option value="hidden" ${state.settings.scrollbarMode === 'hidden' ? 'selected' : ''}>Ocultar Mini-mapa</option>
                        </select>
                        <div style="font-size: 0.73rem; color: #94a3b8; margin-top: 8px; line-height: 1.5;">
                            El mini-mapa muestra puntos de color para ausencias (rojo) y extras (azul) en toda la lista.
                        </div>
                    </div>
                </div>

                <!-- Préstamos y Capacidad -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>
                                <span>${icons.get('dollar', { size: 18 }) || '💰'}</span>
                                <span>Capacidad de Préstamos</span>
                            </h3>
                        </div>
                    </div>
                    <div style="font-size: 0.8rem; color: #94a3b8; margin-bottom: 12px; line-height: 1.5;">
                        Selecciona el estilo del indicador de salud financiera y retención en nómina:
                    </div>
                    <div class="stg-choice-group">
                        <label class="stg-choice-option ${(state.settings.loansCapacityStyle || 'gauge') === 'gauge' ? 'is-selected' : ''}">
                            <input type="radio"
                                   name="loansCapacityStyle"
                                   value="gauge"
                                   ${(state.settings.loansCapacityStyle || 'gauge') === 'gauge' ? 'checked' : ''}>
                            <span class="stg-choice-copy">
                                <strong>Gauge Analítico (Medidor Circular)</strong>
                                <small>Velocímetro financiero de 180° con balance contable (Bruto, Retención y Neto disponible).</small>
                            </span>
                        </label>
                        <label class="stg-choice-option ${state.settings.loansCapacityStyle === 'stacked' ? 'is-selected' : ''}">
                            <input type="radio"
                                   name="loansCapacityStyle"
                                   value="stacked"
                                   ${state.settings.loansCapacityStyle === 'stacked' ? 'checked' : ''}>
                            <span class="stg-choice-copy">
                                <strong>Barra Multicapa con Asistencia Activa</strong>
                                <small>Barra segmentada a 3 colores con leyendas y sugerencia de cuotas seguras en un clic.</small>
                            </span>
                        </label>
                    </div>
                </div>

`;
}

function renderSettingsLoanMetrics(icons, state) {
    return `                <!-- Métricas Rápidas de Préstamos -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>
                                <span>${icons.get('analytics', { size: 18 }) || '📊'}</span>
                                <span>Métricas Rápidas de Préstamos</span>
                            </h3>
                        </div>
                    </div>
                    <div style="font-size: 0.8rem; color: #94a3b8; margin-bottom: 12px; line-height: 1.5;">
                        Controla la densidad y cantidad de tarjetas resumen mostradas en el detalle de cuenta del empleado:
                    </div>
                    <div class="stg-choice-group">
                        <label class="stg-choice-option ${(state.settings.loansKpiDensity || 'full') === 'full' ? 'is-selected' : ''}">
                            <input type="radio"
                                   name="loansKpiDensity"
                                   value="full"
                                   ${(state.settings.loansKpiDensity || 'full') === 'full' ? 'checked' : ''}>
                            <span class="stg-choice-copy">
                                <strong>Vista Completa (4 tarjetas)</strong>
                                <small>Saldo pendiente, Total abonado, Próximo descuento e Historial completo de préstamos.</small>
                            </span>
                        </label>
                        <label class="stg-choice-option ${state.settings.loansKpiDensity === 'compact' ? 'is-selected' : ''}">
                            <input type="radio"
                                   name="loansKpiDensity"
                                   value="compact"
                                   ${state.settings.loansKpiDensity === 'compact' ? 'checked' : ''}>
                            <span class="stg-choice-copy">
                                <strong>Vista Minimalista (2 tarjetas clave)</strong>
                                <small>Únicamente Saldo pendiente y Próximo descuento a retener, reduciendo la saturación en pantalla.</small>
                            </span>
                        </label>
                    </div>
                </div>

                <!-- Iconos -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>
                                <span>${icons.get('palette')}</span>
                                <span>Iconos</span>
                            </h3>
                        </div>
                    </div>
`;
}

function renderSettingsIconOptions(iconSetOptions, context, helpMode) {
    return `                    <div class="form-group" style="margin-bottom: 0;">
                        <label class="form-label" for="iconSet">Estilo de iconos</label>
                        <select id="iconSet" class="form-input" data-ui-change="commitIconSet">
                            ${iconSetOptions}
                        </select>
                        <div style="font-size: 0.73rem; color: var(--stg-text-secondary); margin-top: 8px; line-height: 1.6;">
                            Se aplica a toda la aplicación y queda guardado como preferencia.
                        </div>
                    </div>
                </div>

                ${SettingsVoiceCard(context)}

                <!-- Ayuda contextual -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>Ayuda Contextual (Tooltips)</h3>
                        </div>
                    </div>
                    <div class="form-group" style="margin-bottom: 16px;">
                        <label class="form-label" for="helpModeSelect">Modo de Visualización de Ayuda</label>
                        <select id="helpModeSelect" class="form-input" data-settings-action="set-help-mode">
                            <option value="always" ${helpMode === 'always' ? 'selected' : ''}>Mostrar Siempre</option>
                            <option value="first-time" ${helpMode === 'first-time' ? 'selected' : ''}>Ocultar tras ver una vez</option>
                            <option value="off" ${helpMode === 'off' ? 'selected' : ''}>Desactivar ayuda automática</option>
                        </select>
                        <div style="font-size: 0.73rem; color: #94a3b8; margin-top: 8px; line-height: 1.5;">
                            Controla si aparecen globos informativos de ayuda al pasar el cursor o hacer clic sobre etiquetas con el icono.
                        </div>
                    </div>
                    <hr class="stg-divider">
                    <div class="settings-inline-action" style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="font-size: 0.8rem; color: #94a3b8;">¿Viste algunos tooltips y quieres que vuelvan a aparecer?</span>
                        <button type="button" data-settings-action="reset-help-seen" class="btn btn-secondary" style="padding: 8px 16px; font-size: 0.8rem;">
                            Restablecer Vistos
                        </button>
                    </div>
                </div>

                <!-- Mantenimiento -->
                <div class="stg-panel">
                    <div class="stg-header">
                        <div>
                            <h3>Mantenimiento</h3>
                        </div>
                    </div>
`;
}

function renderSettingsInteractionControls(state) {
    return `                    <div class="settings-inline-action" style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
                        <span style="font-size: 0.8rem; color: #94a3b8; flex: 1; min-width: 200px; line-height: 1.5;">
                            ¿La interfaz se ve incompleta? Renueva los archivos de la aplicación.
                            <strong style="color: #cbd5e1;">Conserva tus datos, fotos y comprobantes.</strong>
                        </span>
                        <button type="button" data-settings-action="clear-cache" class="btn btn-secondary" style="padding: 8px 16px; font-size: 0.8rem; white-space: nowrap;">
                            Reparar interfaz
                        </button>
                    </div>
                    <div class="settings-inline-action" style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 12px;">
                        <span style="font-size: 0.8rem; color: #94a3b8; flex: 1; min-width: 200px; line-height: 1.5;">
                            Si algo falló, exportá el registro de errores técnicos para compartirlo con soporte.
                        </span>
                        <button type="button" data-settings-action="export-error-log" class="btn btn-secondary" style="padding: 8px 16px; font-size: 0.8rem; white-space: nowrap;">
                            Exportar log de errores
                        </button>
                    </div>
                    <fieldset class="stg-choice-fieldset" style="margin-top: 12px;">
                        <legend>Revisión de asistencia de Mini</legend>
                        <p class="settings-help">Se aplica al texto pegado y a los Mini conectados.</p>
                        <div class="stg-choice-group">
                            <label class="stg-choice-option ${state.settings.miniConnectedReviewMode !== 'compare' ? 'is-selected' : ''}">
                                <input type="radio"
                                       name="miniConnectedReviewMode"
                                       value="daily"
                                       ${state.settings.miniConnectedReviewMode !== 'compare' ? 'checked' : ''}>
                                <span>Revisión guiada por empleado</span>
                            </label>
                            <label class="stg-choice-option ${state.settings.miniConnectedReviewMode === 'compare' ? 'is-selected' : ''}">
                                <input type="radio"
                                       name="miniConnectedReviewMode"
                                       value="compare"
                                       ${state.settings.miniConnectedReviewMode === 'compare' ? 'checked' : ''}>
                                <span>Comparar con SA en una lista</span>
                            </label>
                        </div>
                    </fieldset>
                    <div class="settings-inline-action" style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 12px;">
                        <span style="font-size: 0.8rem; color: #94a3b8; flex: 1; min-width: 200px; line-height: 1.5;">
                            Olvida las relaciones guardadas entre nombres o números de Mini y empleados de SA.
                            <strong style="color: #cbd5e1;">No se borran empleados ni asistencias.</strong>
                        </span>
                        <button type="button" data-settings-action="clear-mini-attendance-aliases" class="btn btn-secondary" style="padding: 8px 16px; font-size: 0.8rem; white-space: nowrap;">
                            Borrar coincidencias de Mini
                        </button>
                    </div>
                </div>
    `;
}
