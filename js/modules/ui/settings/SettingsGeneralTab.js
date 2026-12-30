import './SettingsDomActions.js';
/**
 * SettingsGeneralTab.js - Componente de la pestaña General de Ajustes
 * Arquitectura: Hub agrupado estilo Android (Material 3) + subpantallas enfocadas.
 * Todos los paneles permanecen montados en el DOM con [hidden] para preservar
 * borradores (SettingsDraftBar) y compatibilidad con DOMDiff.
 */
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import { APP_CONFIG } from '../../config/Config.js';
import { normalizeHelpMode } from '../../components/HelpController.js';
import { SettingsVoiceCard } from './SettingsVoiceCard.js';
import { SettingsAppCard } from './SettingsAppCard.js';
import {
    GENERAL_SECTION_GROUPS,
    buildGeneralSubtitles,
    settingsIcon
} from './SettingsNavigationModel.js';

function renderSubpageHeader(section) {
    return `
        <header class="stg-subpage-header">
            <button type="button"
                    class="stg-back-btn"
                    data-settings-action="settings-back"
                    data-history-close
                    aria-label="Volver a General">
                ${settingsIcon('arrowLeft', { size: 20 })}
            </button>
            <div class="stg-subpage-heading">
                <h4 id="stg-title-${section.id}">${escapeHTML(section.title)}</h4>
                <p>${escapeHTML(section.desc)}</p>
            </div>
        </header>
    `;
}

function renderSubpage(section, activeSection, body, split = false) {
    const isActive = activeSection === section.id;
    const panelAttr = isActive ? (split ? '' : 'data-history-layer="on"') : 'hidden';
    return `
        <section class="stg-subpage"
                 data-settings-panel="${section.id}"
                 aria-labelledby="stg-title-${section.id}"
                 ${panelAttr}>
            ${renderSubpageHeader(section)}
            <div class="stg-subpage-body">
                ${body}
            </div>
        </section>
    `;
}

function renderSwitchRow({ id, checked, title, desc }) {
    return `
        <label class="stg-switch-row ${checked ? 'is-active' : ''}">
            <input type="checkbox" role="switch" id="${id}" ${checked ? 'checked' : ''}>
            <span class="stg-switch-copy">
                <strong>${title}</strong>
                <small>${desc}</small>
            </span>
            <span class="stg-switch-track" aria-hidden="true">
                <span class="stg-switch-handle"></span>
            </span>
        </label>
    `;
}

export function SettingsGeneralTab(context) {
    const state = context.state;
    const icons = context.icons;
    const activeSection = context.activeSection || null;
    const helpMode = normalizeHelpMode(state.settings.helpMode);
    const visualTheme = state.settings.settingsVisualTheme === 'high-contrast' ? 'high-contrast' : 'm3-dark';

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

    const split = Boolean(context?.split);
    const subtitles = buildGeneralSubtitles(state, APP_CONFIG.VERSION);
    const sectionsById = new Map();
    for (const group of GENERAL_SECTION_GROUPS) {
        for (const item of group.items) sectionsById.set(item.id, item);
    }

    const hubHTML = `
        <div class="stg-hub" data-settings-hub="general" ${activeSection && !split ? 'hidden' : ''}>
            ${GENERAL_SECTION_GROUPS.map(group => `
                <section class="stg-m3-section" aria-label="${escapeAttr(group.title)}">
                    <div class="stg-m3-section-title">${escapeHTML(group.title)}</div>
                    <div class="stg-m3-group">
                        ${group.items.map(item => `
                            <button type="button"
                                    class="stg-m3-row"
                                    data-settings-action="open-settings-section"
                                    data-value="${item.id}"${split && activeSection === item.id ? ' aria-current="true"' : ''}>
                                <span class="stg-m3-icon is-${item.tone}">${settingsIcon(item.icon, { size: 20 })}</span>
                                <span class="stg-m3-copy">
                                    <strong>${escapeHTML(item.title)}</strong>
                                    <small>${escapeHTML(subtitles[item.id] || item.desc)}</small>
                                </span>
                                <span class="stg-m3-chevron">${settingsIcon('chevronRight', { size: 18 })}</span>
                            </button>
                            ${item.hasVoiceEntryAfter ? SettingsVoiceCard(context) : ''}
                        `).join('')}
                    </div>
                </section>
            `).join('')}
        </div>
    `;

    const page = (id, body) => renderSubpage(sectionsById.get(id), activeSection, body, split);

    const companyPanel = page('company', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Empresa</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="form-group stg-fg-flush">
                    <label class="form-label" for="companyName">Nombre de la Empresa</label>
                    <input type="text"
                           id="companyName"
                           value="${escapeAttr(state.settings.companyName || '')}"
                           class="form-input"
                           placeholder="Ej: Constructora El Progreso">
                </div>
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Proyecto de trabajo</div>
            <div class="stg-m3-group stg-m3-group--padded stg-action-stack">
                <p class="stg-sub-desc">
                    Elige el proyecto de trabajo para organizar su personal y compartir información con Mini.
                </p>
                <button type="button"
                        id="settings-project-setup-btn"
                        data-settings-action="open-project-setup"
                        class="btn btn-secondary stg-full-btn">
                    Configurar proyecto
                </button>
                <button type="button" id="settings-mini-operators-btn" data-settings-action="open-mini-operators" class="btn btn-secondary stg-full-btn">
                    Encargados de Mini
                </button>
            </div>
        </div>
    `);

    const connectionsPanel = page('connections', `
        <div class="stg-m3-section sa-connect-settings">
            <div class="stg-m3-group">
                <button type="button" class="stg-m3-row" id="settings-supabase-btn" data-settings-action="open-supabase-publication">
                    <span class="stg-m3-icon is-green">${settingsIcon('cloud', { size: 22 })}</span>
                    <span class="stg-m3-copy"><strong>Conectar con Supabase</strong><small>Vincula la obra activa o actualiza su personal, puestos, horarios y finanzas.</small></span>
                    ${settingsIcon('chevronRight', { size: 18 })}
                </button>
                <button type="button" class="stg-m3-row" id="settings-confirmed-days-btn" data-settings-action="receive-confirmed-days">
                    <span class="stg-m3-icon is-sky">${settingsIcon('clipboard', { size: 21 })}</span>
                    <span class="stg-m3-copy"><strong>Recibir asistencia revisada</strong><small>Compara con SA los días aprobados en Mini y Revisiones. Elige cómo resolver cada diferencia.</small></span>
                    ${settingsIcon('chevronRight', { size: 18 })}
                </button>
                <button type="button" class="stg-m3-row" data-settings-action="open-mini-operators">
                    <span class="stg-m3-icon is-sky">${settingsIcon('building', { size: 21 })}</span>
                    <span class="stg-m3-copy"><strong>Encargados de Mini</strong><small>Consulta quién puede registrar asistencia en la obra vinculada y gestiona su acceso.</small></span>
                    ${settingsIcon('chevronRight', { size: 18 })}
                </button>
            </div>
            <div class="stg-m3-section-title">Copia completa</div>
            <div class="stg-m3-group">
                <button type="button" class="stg-m3-row" data-settings-action="private-backups">
                    <span class="stg-m3-icon is-green">${settingsIcon('cloud', { size: 22 })}</span>
                    <span class="stg-m3-copy"><strong>Mis copias privadas</strong><small>Guarda o recupera el archivo JSON de todas tus obras en tu cuenta.</small></span>
                    ${settingsIcon('chevronRight', { size: 18 })}
                </button>
            </div>
        </div>
    `);

    const appearancePanel = page('appearance', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Tema de Ajustes</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <fieldset class="stg-choice-fieldset">
                    <legend>Contraste y paleta de la pantalla de Ajustes</legend>
                    <div class="stg-theme-grid">
                        <label class="stg-theme-option ${visualTheme === 'm3-dark' ? 'is-selected' : ''}">
                            <input type="radio"
                                   id="settingsVisualTheme-dark"
                                   name="settingsVisualTheme"
                                   value="m3-dark"
                                   ${visualTheme === 'm3-dark' ? 'checked' : ''}>
                            <span class="stg-theme-swatch is-m3-dark" aria-hidden="true"><i></i><i></i><i></i></span>
                            <span class="stg-theme-copy">
                                <strong>Material 3 Oscuro</strong>
                                <small>Oscuro obsidiana con acento cian (predeterminado).</small>
                            </span>
                            <span class="stg-theme-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>
                        </label>
                        <label class="stg-theme-option ${visualTheme === 'high-contrast' ? 'is-selected' : ''}">
                            <input type="radio"
                                   id="settingsVisualTheme-hc"
                                   name="settingsVisualTheme"
                                   value="high-contrast"
                                   ${visualTheme === 'high-contrast' ? 'checked' : ''}>
                            <span class="stg-theme-swatch is-high-contrast" aria-hidden="true"><i></i><i></i><i></i></span>
                            <span class="stg-theme-copy">
                                <strong>Alto contraste (Ajustes)</strong>
                                <small>Bordes marcados, blanco puro y acento ámbar para leer Ajustes con más luz.</small>
                            </span>
                            <span class="stg-theme-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>
                        </label>
                    </div>
                </fieldset>
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Navegación y alertas</div>
            <div class="stg-m3-group">
                ${renderSwitchRow({
                    id: 'legacyNavigation',
                    checked: !!state.settings.legacyNavigation,
                    title: 'Usar Menú Superior Clásico',
                    desc: 'Si se activa, el menú se mostrará como pestañas en la parte superior en lugar de la barra flotante inferior.'
                })}
                ${renderSwitchRow({
                    id: 'hideDuplicateAlerts',
                    checked: !!state.settings.hideDuplicateAlerts,
                    title: 'Ocultar Alertas de Duplicados',
                    desc: 'Si se activa, el triángulo no se mostrará en el menú principal aunque existan conflictos.'
                })}
                ${renderSwitchRow({
                    id: 'weatherEnabled',
                    checked: state.settings.weatherEnabled === true,
                    title: 'Mostrar Barra de Clima',
                    desc: 'Muestra una barra con el pronostico del clima encima de la lista de asistencia. Desactivado por defecto.'
                })}
                <div id="weatherConfigPanel"
                     class="stg-card stg-m3-nested-card"
                     ${state.settings.weatherEnabled === true ? '' : 'hidden'}>
                    <div class="stg-card-title">Configuración del Clima</div>
                    <div class="form-group stg-fg-md">
                        <label class="form-label" for="weatherApiKey">
                            API Key de WeatherAPI.com
                        </label>
                        <div class="stg-secret-row">
                            <input type="password"
                                   id="weatherApiKey"
                                   value="${escapeAttr(state.settings.weatherApiKey || '')}"
                                   placeholder="Pega tu API key aqui"
                                   class="form-input stg-mono-input"
                                   autocomplete="off">
                            <button type="button"
                                    class="btn btn-secondary stg-inline-toggle-btn"
                                    data-ui-click="toggleWeatherApiKey">
                                Ver/Ocultar
                            </button>
                        </div>
                        <div class="stg-field-hint">
                            Sin API key se muestran datos de ejemplo (mock). Registrate gratis en
                            <a href="https://www.weatherapi.com/signup.aspx" target="_blank" rel="noopener" class="stg-inline-link">weatherapi.com</a>
                            para obtener datos reales (1M llamadas/mes gratis, sin tarjeta).
                        </div>
                    </div>

                    <hr class="stg-divider">

                    <div class="form-group stg-fg-flush">
                        <label class="form-label" for="weatherLocationInput">
                            Ubicación de Referencia (Coordenadas de Google Maps)
                        </label>
                        <input type="text"
                               id="weatherLocationInput"
                               value="${escapeAttr(state.settings.weatherLocationRaw || '')}"
                               placeholder="Ej: 18.4716, -69.8927 o @18.4716,-69.8927"
                               class="form-input"
                               autocomplete="off">
                        <div class="stg-field-hint">
                            Puedes copiar y pegar coordenadas de Google Maps directamente haciendo clic derecho en el mapa o copiando el fragmento con <code>@</code> de la barra de direcciones. Por defecto usa Santo Domingo, RD.
                        </div>
                    </div>
                    ${state.settings.weatherApiKey ? `
                        <div class="stg-weather-provider-badge">
                            Provider activo: ${escapeHTML(state.settings.weatherProvider || 'weatherapi')}
                        </div>
                    ` : ''}
                </div>
                ${renderSwitchRow({
                    id: 'scrollTopButton',
                    checked: state.settings.scrollTopButton === true,
                    title: 'Botón para subir rápido',
                    desc: 'Muestra un botón flotante para volver al inicio de la pantalla. Oculto por defecto porque tapa parte de la pantalla.'
                })}
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Iconos y mini-mapa</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="form-group stg-fg-flush">
                    <label class="form-label" for="iconSet">Estilo de iconos</label>
                    <select id="iconSet" class="form-input" data-ui-change="commitIconSet">
                        ${iconSetOptions}
                    </select>
                    <div class="stg-field-hint">
                        Se aplica a toda la aplicación y queda guardado como preferencia.
                    </div>
                </div>

                <hr class="stg-divider">

                <div class="form-group stg-fg-flush">
                    <label class="form-label" for="scrollbarMode">Visibilidad del Mini-mapa (Barra Lateral)</label>
                    <select id="scrollbarMode" class="form-input">
                        <option value="always" ${state.settings.scrollbarMode === 'always' ? 'selected' : ''}>Siempre Visible</option>
                        <option value="on-scroll" ${state.settings.scrollbarMode === 'on-scroll' ? 'selected' : ''}>Solo al hacer scroll (Interactivo)</option>
                        <option value="hidden" ${state.settings.scrollbarMode === 'hidden' ? 'selected' : ''}>Ocultar Mini-mapa</option>
                    </select>
                    <div class="stg-field-hint">
                        El mini-mapa muestra puntos de color para ausencias (rojo) y extras (azul) en toda la lista.
                    </div>
                </div>
            </div>
        </div>
    `);

    const attendancePanel = page('attendance', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Tarjetas de asistencia</div>
            <div class="stg-m3-group">
                ${renderSwitchRow({
                    id: 'attendancePositionWatermarks',
                    checked: state.settings.attendancePositionWatermarks !== false,
                    title: 'Mostrar Marca de Agua en Asistencia',
                    desc: 'Identifica visualmente cada tarjeta mediante el número del empleado o el icono del puesto.'
                })}

                <div id="attendanceWatermarkConfigPanel"
                     class="stg-card stg-watermark-config"
                     ${state.settings.attendancePositionWatermarks !== false ? '' : 'hidden'}>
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

                    <fieldset class="stg-choice-fieldset">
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

                ${renderSwitchRow({
                    id: 'showAttendanceCardDeficit',
                    checked: state.settings.showAttendanceCardDeficit === true,
                    title: 'Mostrar déficit en las tarjetas',
                    desc: 'Agrega el faltante al resumen compacto de cada trabajador.'
                })}

                <div id="attendanceDeficitConfigPanel"
                     class="stg-card stg-m3-nested-card"
                     ${state.settings.showAttendanceCardDeficit === true ? '' : 'hidden'}>
                    <div class="form-group stg-fg-flush">
                        <label class="form-label" for="attendanceDeficitUnit">Mostrar déficit de asistencia en</label>
                        <select id="attendanceDeficitUnit" class="form-input">
                            <option value="days" ${state.settings.attendanceDeficitUnit !== 'hours' ? 'selected' : ''}>Días</option>
                            <option value="hours" ${state.settings.attendanceDeficitUnit === 'hours' ? 'selected' : ''}>Horas</option>
                        </select>
                        <div class="stg-field-hint">
                            Cambia la unidad compacta del déficit en las tarjetas de asistencia.
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const loansPanel = page('loans', `
        <div class="stg-m3-section" id="settings-loans-capacity">
            <div class="stg-m3-section-title">Capacidad de Préstamos</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <fieldset class="stg-choice-fieldset">
                    <legend class="stg-choice-legend">Estilo del indicador de capacidad</legend>
                    <p class="stg-sub-desc">
                        Selecciona cómo ver la salud financiera y retención en nómina:
                    </p>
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
                </fieldset>
            </div>
        </div>

        <div class="stg-m3-section" id="settings-loans-kpi">
            <div class="stg-m3-section-title">Métricas Rápidas de Préstamos</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <fieldset class="stg-choice-fieldset">
                    <legend class="stg-choice-legend">Densidad de tarjetas resumen</legend>
                    <p class="stg-sub-desc">
                        Controla la cantidad de tarjetas mostradas en el detalle de cuenta del empleado:
                    </p>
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
                </fieldset>
            </div>
        </div>
    `);

    const maintenancePanel = page('maintenance', `
        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Ayuda Contextual (Tooltips)</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="form-group stg-fg-flush">
                    <label class="form-label" for="helpModeSelect">Modo de Visualización de Ayuda</label>
                    <select id="helpModeSelect" class="form-input" data-settings-action="set-help-mode">
                        <option value="always" ${helpMode === 'always' ? 'selected' : ''}>Mostrar Siempre</option>
                        <option value="first-time" ${helpMode === 'first-time' ? 'selected' : ''}>Ocultar tras ver una vez</option>
                        <option value="off" ${helpMode === 'off' ? 'selected' : ''}>Desactivar ayuda automática</option>
                    </select>
                    <div class="stg-field-hint">
                        Controla si aparecen globos informativos de ayuda al pasar el cursor o hacer clic sobre etiquetas con el icono.
                    </div>
                </div>
                <hr class="stg-divider">
                <div class="settings-inline-action">
                    <span>¿Viste algunos tooltips y quieres que vuelvan a aparecer?</span>
                    <button type="button" data-settings-action="reset-help-seen" class="btn btn-secondary">
                        Restablecer Vistos
                    </button>
                </div>
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Integración con Mini</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <fieldset id="settings-mini-review-mode" class="stg-choice-fieldset">
                    <legend>Revisión de asistencia de Mini</legend>
                    <p class="stg-field-hint stg-hint-top">Se aplica al texto pegado y a los Mini conectados.</p>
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
                <hr class="stg-divider">
                <div class="settings-inline-action">
                    <span>
                        Olvida las relaciones guardadas entre nombres o números de Mini y empleados de SA.
                        <strong>No se borran empleados ni asistencias.</strong>
                    </span>
                    <button type="button" data-settings-action="clear-mini-attendance-aliases" class="btn btn-secondary">
                        Borrar coincidencias de Mini
                    </button>
                </div>
            </div>
        </div>

        <div class="stg-m3-section">
            <div class="stg-m3-section-title">Soporte y conexión</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <div class="settings-inline-action">
                    <span>
                        Si algo falló, exportá el registro de errores técnicos para compartirlo con soporte.
                    </span>
                    <button type="button" id="settings-export-errors-btn" data-settings-action="export-error-log" class="btn btn-secondary">
                        Exportar log de errores
                    </button>
                </div>
            </div>
        </div>

        <section class="stg-m3-section stg-access-address" aria-labelledby="settings-access-title">
            <div class="stg-m3-section-title" id="settings-access-title">Dirección de SA</div>
            <div class="stg-m3-group stg-m3-group--padded">
                <dl>
                    <div><dt>Página actual</dt><dd><code data-settings-current-address>${escapeHTML(currentAddress)}</code></dd></div>
                    <div><dt>Origen de conexión</dt><dd><code data-settings-current-origin>${escapeHTML(currentOrigin)}</code></dd></div>
                </dl>
            </div>
        </section>
    `);

    const appPanel = renderSubpage(
        sectionsById.get('app'),
        activeSection,
        SettingsAppCard({ state, developerMode: Boolean(context.developerMode), hidden: false }),
        split
    );

    return `
        ${hubHTML}
        ${companyPanel}
        ${connectionsPanel}
        ${appearancePanel}
        ${attendancePanel}
        ${loansPanel}
        ${maintenancePanel}
        ${appPanel}
    `;
}
