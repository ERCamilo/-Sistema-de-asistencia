/**
 * SettingsTestsTab.js - Pestaña Pruebas del sistema y funciones experimentales
 * Arquitectura: Hub agrupado estilo Android (Material 3) + subpantallas enfocadas.
 */
import {
    CAMERA_PRESETS,
    cameraProfile,
    estimateCameraStorage,
    receiptCameraEnabled
} from '../../features/pettycash/PettyCashCameraProfile.js';
import icons from '../IconSystem.js';
import { createCameraDiagnostics } from '../../features/pettycash/PettyCashCameraDiagnostics.js';
import { allowsRevisionesCrossProject } from './DeveloperMode.js';
import { auth } from '../../data/firebase.js';
import { isEmployeeFingerprintPackingEnabled } from '../../services/EmployeeFingerprintCodec.js';
import { SettingsNfcReadTestCard } from './NfcReadTest.js';
import { NfcSettingsFields } from '../../features/nfc/NfcViews.js';
import { escapeHTML, escapeAttr } from '../../utils/Sanitize.js';
import {
    TESTS_SECTION_GROUPS,
    buildTestsSubtitles,
    settingsIcon
} from './SettingsNavigationModel.js';

const NAV_CENTER_MODES = [
    ['auto', 'Automático', 'Micrófono con conexión; "+" sin conexión o sin permiso de micrófono.'],
    ['plus', 'Siempre +', 'Foto de factura y buscar empleado; dictar queda en el menú.'],
    ['mic', 'Siempre micrófono', 'Mantén pulsado para dictar, aunque no haya conexión.']
];

const NAV_STYLES = [
    ['subbar', 'Mini barra', 'Un toque abre la última pantalla de la sección y muestra sus pantallas en una fila sobre la barra. "Más" abre su menú.'],
    ['menu', 'Primero el menú', 'Un toque solo abre el menú de la sección; se cambia de pantalla al elegir.'],
    ['twotap', 'Dos toques', 'El primer toque abre la última pantalla; el segundo, el menú. Lo que elijas queda como la pantalla de esa sección.']
];

function testsSubpageHeader(section) {
    return `
        <header class="stg-subpage-header">
            <button type="button"
                    class="stg-back-btn"
                    data-settings-action="settings-back"
                    data-history-close
                    aria-label="Volver a Pruebas">
                ${settingsIcon('arrowLeft', { size: 20 })}
            </button>
            <div class="stg-subpage-heading">
                <h4 id="stg-title-${section.id}">${escapeHTML(section.title)}</h4>
                <p>${escapeHTML(section.desc)}</p>
            </div>
        </header>
    `;
}

function renderTestsSubpage(section, activeSection, body, split = false) {
    const isActive = activeSection === section.id;
    const panelAttr = isActive ? (split ? '' : 'data-history-layer="on"') : 'hidden';
    return `
        <section class="stg-subpage"
                 data-settings-panel="${section.id}"
                 aria-labelledby="stg-title-${section.id}"
                 ${panelAttr}>
            ${testsSubpageHeader(section)}
            <div class="stg-subpage-body">
                ${body}
            </div>
        </section>
    `;
}

// Opciones de la barra inferior de 5 posiciones (graduada en Run 5).
function newBottomNavCard(settings = {}) {
    const current = NAV_CENTER_MODES.some(([value]) => value === settings.navCenterMode) ? settings.navCenterMode : 'auto';
    const style = NAV_STYLES.some(([value]) => value === settings.navStyle) ? settings.navStyle : 'subbar';
    const centerChoice = `
                <strong class="stg-test-subheading">Cómo navegar entre secciones</strong>
                <div class="stg-choice-group stg-choice-group--three">
                    ${NAV_STYLES.map(([value, label, hint]) => `
                    <label class="stg-choice-option ${style === value ? 'is-selected' : ''}">
                        <input type="radio" name="navStyle" value="${value}" ${style === value ? 'checked' : ''}>
                        <span class="stg-choice-copy">
                            <strong>${label}</strong>
                            <small>${hint}</small>
                        </span>
                    </label>`).join('')}
                </div>
                <strong class="stg-test-subheading">Botón central de la barra</strong>
                ${settings.voiceMvpEnabled === true ? '' : '<small class="stg-test-subhint">El micrófono aparece cuando Voz está activa (Configuración → General). Mientras tanto se muestra "+".</small>'}
                <div class="stg-choice-group">
                    ${NAV_CENTER_MODES.map(([value, label, hint]) => `
                    <label class="stg-choice-option ${current === value ? 'is-selected' : ''}">
                        <input type="radio" name="navCenterMode" value="${value}" ${current === value ? 'checked' : ''}>
                        <span class="stg-choice-copy">
                            <strong>${label}</strong>
                            <small>${hint}</small>
                        </span>
                    </label>`).join('')}
                </div>`;
    return `
            <div class="stg-card stg-test-card">
                <h5 id="new-bottom-nav-test-title" class="stg-test-card-heading">Barra inferior nueva</h5>
                ${centerChoice}
            </div>`;
}

// Diagnóstico de la cámara (solo números, en este teléfono) para ajustarla con uso real.
const STATE_LABEL = { ok: 'leídas', review: 'por revisar', failed: 'sin datos' };
const DECLINE_LABEL = { straight: 'recta', landscape: 'apaisada', 'cut-off': 'cortada por el borde', 'no-paper': 'sin papel claro', size: 'muy chica o muy grande', shape: 'forma dudosa', curved: 'papel curvo', perspective: 'perspectiva extrema', skew: 'muy girada' };
function cameraDiagnosticsBlock() {
    const s = createCameraDiagnostics().summary();
    const pct = (n, total) => (total ? `${Math.round((n / total) * 100)}%` : '—');
    const lines = s.shots.count || s.parts.count || s.results.count
        ? [
            `<li><strong>${s.shots.count} fotos</strong> · ${s.shots.sensor} del sensor, ${s.shots.video} del video · guardado ${s.shots.avgSaveMs} ms · ${s.shots.avgKb} KB promedio</li>`,
            s.shots.measured ? `<li><strong>Calidad al disparar:</strong> ${s.shots.measured} medidas · nitidez promedio ${s.shots.avgSharp} · ${s.shots.flagged.blurry} borrosas, ${s.shots.flagged.dark} oscuras, ${s.shots.flagged.flat} sin contraste</li>` : '',
            s.straightened.count ? `<li><strong>Enderezadas:</strong> ${s.straightened.count} de ${s.shots.count} · inclinación promedio ${s.straightened.avgSkew}° · guardado ${s.straightened.avgSaveMs} ms</li>` : '',
            Object.keys(s.straightened.declined).length ? `<li><strong>Sin enderezar:</strong> ${Object.entries(s.straightened.declined).map(([k, n]) => `${n} ${DECLINE_LABEL[k] || k}`).join(' · ')}</li>` : '',
            s.parts.count ? `<li><strong>Factura larga:</strong> ${s.parts.withOk} de ${s.parts.count} partes con ✓ · revisión en vivo ${s.parts.avgCheckMs} ms · mejor coincidencia ${s.parts.avgBestNcc}</li>` : '',
            s.stitches.count ? `<li><strong>Uniones:</strong> ${s.stitches.count} · traslape encontrado ${s.stitches.found} de ${s.stitches.total} (${pct(s.stitches.found, s.stitches.total)})</li>` : '',
            s.results.count ? `<li><strong>Lecturas:</strong> ${Object.entries(s.results.states).map(([k, n]) => `${n} ${STATE_LABEL[k] || k}`).join(' · ')}</li>` : '',
            s.fixes.count ? `<li><strong>Correcciones:</strong> ${s.fixes.count}</li>` : ''
        ].join('')
        : '<li>Aún no hay datos. Toma algunas facturas con la cámara nueva.</li>';
    return `
                <div data-pcam-diag class="stg-pcam-diag">
                    <strong class="stg-test-diag-title">Diagnóstico de la cámara</strong>
                    <small class="stg-test-diag-desc">Solo números (tiempos, tamaños, qué decía la guía); nunca fotos ni datos de las facturas. Se guarda en este teléfono.</small>
                    <ul class="stg-test-diag-list">${lines}</ul>
                    <div class="stg-test-btn-row">
                        <button type="button" class="btn btn-secondary" data-app-fn="pcCameraDiagCopy">Copiar diagnóstico</button>
                        <button type="button" class="btn btn-secondary" data-app-fn="pcCameraDiagClear">Borrar</button>
                    </div>
                </div>`;
}

// Cámara de facturas a pantalla completa (PettyCashCamera.js): activa por defecto, se puede apagar.
function newReceiptCameraCard(settings = {}) {
    const on = receiptCameraEnabled(settings);
    return `
            <div class="stg-card stg-test-card">
                <h5 id="new-receipt-camera-test-title" class="stg-test-card-heading">Cámara de facturas</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="newReceiptCamera" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Cámara a pantalla completa en Caja chica</strong>
                        <small>Activa por defecto (versión 2.0). Varias fotos seguidas, con las facturas en una pila junto al disparador y vista previa de cada una. Apágala para usar la cámara del teléfono; si el navegador no la permite, también se usa la del teléfono.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>${on ? cameraDiagnosticsBlock() : ''}
            </div>`;
}

// Cámara de facturas 2.1 (PettyCashCameraProfile.js): prueba, apagada por defecto.
function receiptCamera21Card(settings = {}) {
    const on = settings.receiptCamera21 === true;
    const off = !receiptCameraEnabled(settings);
    return `
            <div class="stg-card stg-test-card">
                <h5 id="receipt-camera-21-title" class="stg-test-card-heading">Cámara de facturas 2.1</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="receiptCamera21" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Probar la versión 2.1 de la cámara</strong>
                        <small>Fotos con más resolución sin pesar más (las facturas largas y angostas conservan su ancho), y más resolución para el lector y la vista previa. El recorte deja menos fondo. Al tocar el visor enfoca y mide la luz en ese punto en más teléfonos, y si disparas enseguida espera a que enfoque. En la revisión rápida, botones de fecha, total y NCF que llevan a cada dato en la foto, además del RNC y el ITBIS.${off ? ' <b>La cámara de la app está apagada:</b> enciéndela arriba para usar esta versión.' : ''}</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </div>`;
}

// Modo de captura: normal con confirmación (por defecto) o captura rápida.
function receiptCameraConfirmCard(settings = {}) {
    const s = settings || {};
    const on = s.receiptCameraConfirm !== false;
    return `
            <section class="stg-card stg-test-card" aria-labelledby="receipt-camera-confirm-title">
                <h5 id="receipt-camera-confirm-title" class="stg-test-card-heading">Confirmar antes de escanear</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="receiptCameraConfirm" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Pausar para revisar y recortar antes de enviar</strong>
                        <small>Al tomar una foto, muestra las esquinas sugeridas para recortar/enderezar manualmente o retomar si quedó ilegible antes de consumir cuota de lectura. Desactívalo para usar Captura rápida (envío inmediato con recorte automático). También puedes cambiarlo directo desde la cámara.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
}

// Recorte automático del fondo en la cámara de facturas.
function receiptAutoCropCard(settings = {}) {
    const s = settings || {};
    const on = s.receiptAutoCrop === true;
    return `
            <section class="stg-card stg-test-card" aria-labelledby="receipt-auto-crop-title">
                <h5 id="receipt-auto-crop-title" class="stg-test-card-heading">Recorte automático</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="receiptAutoCrop" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Recortar la factura automáticamente</strong>
                        <small>En la cámara de facturas, recorta la mesa o el fondo alrededor del papel claro. Ante la duda no recorta. No endereza ni corrige la perspectiva, y no se aplica a la factura larga.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
}

// Presets y ajuste manual de calidad/recorte de fotos de facturas (PettyCashCameraProfile.js).
function receiptCameraQualityCard(settings = {}) {
    const s = settings || {};
    const profile = cameraProfile(s);
    const activePreset = typeof s.receiptCameraPreset === 'string' && Object.hasOwn(CAMERA_PRESETS, s.receiptCameraPreset)
        ? s.receiptCameraPreset
        : '';
    const qualityPct = Math.round((profile.photo?.quality ?? 0.86) * 100);
    const marginPct = Math.round((profile.paperMargin ?? 0.04) * 100);
    const est = estimateCameraStorage({
        quality: profile.photo?.quality ?? 0.86,
        maxLongSide: profile.photo?.maxLongSide ?? 2600,
        paperMargin: profile.paperMargin ?? 0.04
    });
    const presetButtons = Object.values(CAMERA_PRESETS).map((p) => {
        const active = activePreset === p.id;
        return `<button type="button" data-settings-action="camera-preset" data-value="${escapeAttr(p.id)}" aria-pressed="${active}"
            style="min-height:44px;padding:0 12px;border-radius:10px;border:1px solid ${active ? '#06b6d4' : '#334155'};background:${active ? '#06b6d4' : '#0f172a'};color:${active ? '#06202a' : '#e2e8f0'};font-size:.8rem;font-weight:${active ? '700' : '500'};cursor:pointer;">${escapeHTML(p.label)}</button>`;
    }).join('');
    return `
            <section class="stg-card stg-test-card" aria-labelledby="receipt-camera-quality-title">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
                    <h5 id="receipt-camera-quality-title" class="stg-test-card-heading" style="margin:0;">Calidad y recorte de fotos</h5>
                    <button type="button" data-settings-action="camera-quality-help" aria-label="Ver comparativa de calidades y espacio" title="Ver comparativa de calidades y espacio"
                        style="min-width:44px;min-height:44px;border-radius:999px;border:1px solid #334155;background:#0f172a;color:#38bdf8;font-size:.95rem;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;">?</button>
                </div>
                <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px;" role="group" aria-label="Presets de calidad de foto">
                    ${presetButtons}
                </div>
                <div style="display:grid;gap:12px;">
                    <label for="receiptCameraQuality" style="display:grid;gap:4px;font-size:.8rem;color:#cbd5e1;">
                        <span style="display:flex;justify-content:space-between;gap:8px;"><span>Calidad de imagen (compresión)</span><strong id="camera-quality-pct" style="color:#38bdf8;font-variant-numeric:tabular-nums;">${qualityPct}%</strong></span>
                        <input id="receiptCameraQuality" type="range" min="50" max="96" step="1" value="${qualityPct}" data-settings-action="camera-quality-slider" style="width:100%;min-height:44px;accent-color:#06b6d4;">
                        <span style="display:flex;justify-content:space-between;font-size:.7rem;color:#94a3b8;"><span>Más compresión (menos peso)</span><span>Más nitidez</span></span>
                    </label>
                    <label for="receiptCameraCropMargin" style="display:grid;gap:4px;font-size:.8rem;color:#cbd5e1;">
                        <span style="display:flex;justify-content:space-between;gap:8px;"><span>Margen de recorte</span><strong id="camera-crop-pct" style="color:#38bdf8;font-variant-numeric:tabular-nums;">${marginPct}%</strong></span>
                        <input id="receiptCameraCropMargin" type="range" min="1" max="10" step="1" value="${marginPct}" data-settings-action="camera-crop-slider" style="width:100%;min-height:44px;accent-color:#06b6d4;">
                        <span style="display:flex;justify-content:space-between;font-size:.7rem;color:#94a3b8;"><span>Más agresivo (menos fondo)</span><span>Más borde seguro</span></span>
                    </label>
                </div>
                <div id="camera-quality-estimate" role="status" aria-live="polite" style="margin-top:12px;padding:10px 12px;border-radius:10px;border:1px solid #2a3a56;background:#0b1320;font-size:.76rem;color:#cbd5e1;line-height:1.45;font-variant-numeric:tabular-nums;">
                    Estimado: <b>~${est.kbPerPhoto} KB/foto</b> · <b>~${est.photosPer100Mb} fotos</b> en 100 MB · <b>~${est.monthsInQuota} meses</b> en 100 MB (a ${est.photosPerMonth}/mes) · <b>~${est.monthsIn1Gb} meses</b> en 1 GB.
                    ${marginPct < 2 ? '<div style="color:#fbbf24;margin-top:4px;font-weight:600;">Aviso: con menos de 2% de margen puedes recortar dígitos del NCF/RNC.</div>' : ''}
                </div>
            </section>`;
}

// Enderezar la factura (giro y perspectiva) en la cámara de facturas.
function receiptStraightenCard(settings = {}) {
    const on = settings.receiptStraighten === true;
    return `
            <section class="stg-card stg-test-card" aria-labelledby="receipt-straighten-title">
                <h5 id="receipt-straighten-title" class="stg-test-card-heading">Enderezar facturas</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="receiptStraighten" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Enderezar la factura al tomar la foto</strong>
                        <small>En la cámara de facturas, busca las cuatro esquinas del papel, lo deja recto aunque lo hayas tomado girado o en ángulo y recorta la mesa alrededor (aunque el recorte automático esté apagado). Ante la duda no toca la foto; si ya está recta tampoco. No se aplica a la factura larga ni a fotos de la galería.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
}

// Pantalla nueva de Caja chica (lista con saldo, tarjetas y editor de factura).
function newPettyCashScreenCard(settings = {}) {
    const on = settings.newPettyCashScreen === true;
    return `
            <div class="stg-card stg-test-card">
                <h5 id="new-petty-cash-screen-title" class="stg-test-card-heading">Caja chica renovada</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="newPettyCashScreen" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Pantalla nueva de Caja chica</strong>
                        <small>Saldo y botón de foto arriba, gastos en tarjetas con su estado, y un editor de factura que muestra la imagen junto a los datos. Los datos guardados no cambian.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </div>`;
}

// Nivel de seguridad de la lectura: solo se ve si el lector de facturas lo envía.
function pettyCashReadConfidenceCard(settings = {}) {
    const on = settings.pettyCashReadConfidence === true;
    return `
            <div class="stg-card stg-test-card">
                <h5 id="petty-cash-confidence-title" class="stg-test-card-heading">Seguridad de la lectura</h5>
                <label class="stg-switch-row ${on ? 'is-active' : ''}">
                    <input type="checkbox" role="switch" id="pettyCashReadConfidence" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Mostrar qué tan seguro está el lector</strong>
                        <small>Añade un panel en el editor de factura con el porcentaje por dato y marca los dudosos. El lector actual aún no envía este dato; se verá cuando lo haga.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </div>`;
}

function toolGroup(id, title, hint, content) {
    // Read the live disclosure state so a reactive patch does not close it.
    const current = document.getElementById(id);
    const open = current?.open ? 'open' : '';
    // These are temporary simulation values, not persisted settings.
    if (current && id === 'settings-diagnostics-tools') {
        const template = document.createElement('template');
        template.innerHTML = content;
        for (const fieldId of ['bootLoaderTestDelaySeconds', 'bootLoaderTestErrorSeconds', 'bootLoaderTestReloadEnabled']) {
            const live = current.querySelector(`#${fieldId}`);
            const next = template.content.querySelector(`#${fieldId}`);
            if (!live || !next) continue;
            if (live.type === 'checkbox') next.toggleAttribute('checked', live.checked);
            else next.setAttribute('value', live.value);
        }
        content = template.innerHTML;
    }
    return `<details id="${id}" class="settings-tool-group" ${open}>
        <summary><span><strong>${title}</strong><small>${hint}</small></span></summary>
        <div class="settings-tool-content">${content}</div>
    </details>`;
}

export function SettingsTestsTab(context) {
    const state = context?.state || {};
    const activeSection = context?.activeSection || null;
    const splitxActiveUrl = escapeHTML(state.settings?.splitxUrl || 'https://splitx.erlin.do');
    const subtitles = buildTestsSubtitles(state);
    const sectionsById = new Map();
    for (const group of TESTS_SECTION_GROUPS) {
        for (const item of group.items) sectionsById.set(item.id, item);
    }

    const diagnostics = `            <div class="stg-header stg-test-header">
                <div>
                    <h3>Pruebas del Sistema</h3>
                    <p>
                        Ejecuta la suite de pruebas automáticas con <strong class="stg-test-strong">datos de prueba aislados</strong>.
                        Ninguna prueba toca tus empleados, asistencias ni préstamos reales.
                    </p>
                </div>
                <button
                    type="button"
                    data-settings-action="run-browser-tests"
                    class="btn btn-primary stg-test-run-btn">
                    Ejecutar Pruebas
                </button>
            </div>

            <div id="browser-test-results" class="stg-test-results">
                <div class="stg-card stg-test-results-empty">
                    Presiona "Ejecutar Pruebas" para iniciar la verificación del sistema.
                </div>
            </div>

            <section class="stg-card stg-test-card--top" aria-labelledby="boot-loader-test-title">
                <h4 id="boot-loader-test-title" class="stg-test-card-heading">Simulación de pantalla de carga</h4>
                <p id="boot-loader-test-help" class="stg-test-copy">
                    Muestra el loader real y lo mantiene detenido para comprobar sus avisos. La simulación no guarda estos valores ni cambia el arranque normal.
                </p>
                <div class="stg-test-grid">
                    <label for="bootLoaderTestDelaySeconds" class="stg-test-field-label">
                        Aviso de demora (segundos)
                        <input id="bootLoaderTestDelaySeconds" class="form-input" type="number" min="0.1" step="0.1" value="2" aria-describedby="boot-loader-test-help">
                    </label>
                    <label for="bootLoaderTestErrorSeconds" class="stg-test-field-label">
                        Aviso de error (segundos)
                        <input id="bootLoaderTestErrorSeconds" class="form-input" type="number" min="0.2" step="0.1" value="5" aria-describedby="boot-loader-test-help">
                    </label>
                </div>
                <label for="bootLoaderTestReloadEnabled" class="stg-test-check-label">
                    <input id="bootLoaderTestReloadEnabled" type="checkbox" checked>
                    Mostrar la opción «Recargar aplicación» al llegar al error
                </label>
                <div class="stg-test-action-row">
                    <button type="button" class="btn btn-primary" data-settings-action="start-boot-loader-test">
                        Mostrar loader detenido
                    </button>
                    <span class="stg-test-inline-hint">Podrás cerrarlo desde la propia pantalla de carga.</span>
                </div>
            </section>
`;

    const development = `            <!-- Integración SplitX en Pruebas / Desarrollo -->
            <section class="stg-card" aria-labelledby="splitx-integration-title">
                <div class="stg-test-title-row">
                    ${icons.get('splitx', { size: 22 })}
                    <h4 id="splitx-integration-title" class="stg-test-card-heading">Conexión de prueba con SplitX</h4>
                </div>
                <p class="stg-test-copy">
                    Usa una dirección local para probar SplitX. En blanco, se usa <code>https://splitx.erlin.do</code>.
                </p>
                <div class="stg-test-splitx-box">
                    <label for="splitxCustomUrl" class="stg-test-field-label">URL de destino para SplitX:</label>
                    <div class="stg-test-btn-row">
                        <input type="url"
                               id="splitxCustomUrl"
                               class="form-input stg-test-url-input"
                               placeholder="https://splitx.erlin.do (o ej. http://127.0.0.1:8081)"
                               value="${escapeAttr(state.settings?.splitxUrl || '')}">
                        <button type="button"
                                class="btn btn-primary stg-test-compact-btn"
                                data-settings-action="save-splitx-url">
                            Guardar URL
                        </button>
                        <button type="button"
                                class="btn btn-secondary stg-test-compact-btn"
                                data-settings-action="reset-splitx-url"
                                title="Restablecer a URL por defecto (https://splitx.erlin.do)">
                            Por defecto
                        </button>
                    </div>
                    <div class="stg-test-inline-hint">
                        URL activa: <strong class="stg-test-accent">${splitxActiveUrl}</strong>
                    </div>
                </div>
            </section>

            <section class="stg-card stg-test-card--top" aria-labelledby="modal-preview-title">
                <h4 id="modal-preview-title" class="stg-test-card-heading">Vista previa segura de modales</h4>
                <p class="stg-test-copy">Abre componentes reales con datos de ejemplo. Sus acciones están desconectadas: no guardan, suben ni borran información.</p>
                <div class="stg-test-btn-row">
                    <button type="button" class="btn btn-secondary" data-settings-action="open-modal-preview" data-value="outgoing-conflict">Conflicto nube/local</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-modal-preview" data-value="incoming-changes">Cambios entrantes</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-modal-preview" data-value="restore-backup">Restaurar backup</button>
                </div>
            </section>

            <section class="stg-card stg-test-card--top" aria-labelledby="notification-preview-title">
                <h4 id="notification-preview-title" class="stg-test-card-heading">Muestras de notificaciones</h4>
                <p class="stg-test-copy">Prueba los diferentes estados visuales, botones de acción interactivos, animación de reintento y apilamiento.</p>
                <div class="stg-test-btn-row">
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="success">Éxito</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="warning-retry">Aviso con reintento</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="error">Error</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="info">Info</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="loading">Carga y transición</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="update">Actualización PWA</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-notification-preview" data-value="stack">Varios avisos</button>
                </div>
            </section>
`;
    const crossProject = allowsRevisionesCrossProject();
    const employeePacking = isEmployeeFingerprintPackingEnabled(auth.currentUser?.uid);

    const hubHTML = `
        <div class="stg-hub" data-settings-hub="tests" ${activeSection && !context?.split ? 'hidden' : ''}>
            <section class="stg-panel stg-dev-banner" aria-labelledby="developer-mode-title" data-developer-mode>
                <div class="stg-dev-banner-head">
                    <span class="stg-m3-icon is-amber">${settingsIcon('flask', { size: 20 })}</span>
                    <div>
                        <h3 id="developer-mode-title">Modo desarrollador</h3>
                        <p>Esta pestaña solo se ve en este dispositivo. Puedes ocultarla aquí o tocar 7 veces la versión en General → Aplicación y actualizaciones.</p>
                    </div>
                </div>
                <button type="button" class="btn btn-secondary stg-full-btn" data-settings-action="exit-developer-mode">Ocultar pestaña Pruebas</button>
            </section>

            ${TESTS_SECTION_GROUPS.map(group => `
                <section class="stg-m3-section" aria-label="${escapeAttr(group.title)}">
                    <div class="stg-m3-section-title"${group.titleId ? ` id="${group.titleId}"` : ''}>${escapeHTML(group.title)}</div>
                    <div class="stg-m3-group">
                        ${group.items.map(item => `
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
            `).join('')}
        </div>
    `;

    const split = Boolean(context?.split);
    const page = (id, body) => renderTestsSubpage(sectionsById.get(id), activeSection, body, split);
    const navigationPanel = page('navigation', `
        ${SettingsNfcReadTestCard(NfcSettingsFields())}
        ${newBottomNavCard(state.settings)}
    `);

    const cameraPanel = page('camera', `
        ${newReceiptCameraCard(state.settings)}
        ${receiptCamera21Card(state.settings)}
        ${receiptCameraConfirmCard(state.settings)}
        ${receiptAutoCropCard(state.settings)}
        ${receiptCameraQualityCard(state.settings)}
        ${receiptStraightenCard(state.settings)}
    `);

    const pettycashPanel = page('pettycash', `
        ${newPettyCashScreenCard(state.settings)}
        ${pettyCashReadConfidenceCard(state.settings)}
    `);

    const diagnosticsPanel = page('diagnostics', `
        <section class="stg-card stg-test-card" aria-labelledby="mini-excel-test-title">
            <h4 id="mini-excel-test-title" class="stg-test-card-heading">Importador de asistencia</h4>
            <label class="stg-switch-row ${crossProject ? 'is-active' : ''}" role="switch" aria-checked="${crossProject}">
                <input type="checkbox" id="revisionesCrossProjectTest" ${crossProject ? 'checked' : ''}>
                <span class="stg-switch-copy">
                    <strong>Permitir Excel de otra obra</strong>
                    <small>Solo en este dispositivo. El importador normal te avisa si los códigos no coinciden. Si confirmas, las horas se guardan en la obra que tienes abierta.</small>
                </span>
                <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
            </label>
        </section>
        <section class="stg-card stg-test-card" aria-labelledby="employee-packing-test-title">
            <h4 id="employee-packing-test-title" class="stg-test-card-heading">Guardado de empleados grandes</h4>
            <label class="stg-switch-row ${employeePacking ? 'is-active' : ''}" role="switch" aria-checked="${employeePacking}">
                <input type="checkbox" id="employeeFingerprintPackingTest" ${employeePacking ? 'checked' : ''} ${auth.currentUser?.uid ? '' : 'disabled'}>
                <span class="stg-switch-copy">
                    <strong>Compactar huellas de nómina repetidas (experimental)</strong>
                    <small>Requiere las reglas de protección de Firebase y que todos los dispositivos estén actualizados. Desactivar el interruptor no revierte los documentos ya compactados.</small>
                </span>
                <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
            </label>
        </section>
        <section class="stg-card stg-test-card" aria-labelledby="onboarding-preview-title">
            <h4 id="onboarding-preview-title" class="stg-test-card-heading">Guía de inicio</h4>
            <p class="stg-test-copy">
                Repasa la guía de inicio. Sus acciones usan tus datos reales; reiniciar borra el progreso de la guía en este navegador.
            </p>
            <div class="stg-test-action-row">
                <button type="button" class="btn btn-primary" data-settings-action="open-onboarding-preview">
                    Abrir la guía de inicio
                </button>
                <button type="button" class="btn btn-secondary stg-test-compact-btn" data-settings-action="reset-onboarding-preview">
                    Reiniciar progreso guardado
                </button>
                <span class="stg-test-inline-hint">Ciérrala con Esc o con la × de la esquina superior.</span>
            </div>
        </section>
        ${toolGroup('settings-diagnostics-tools', 'Comprobar la aplicación', 'Pruebas automáticas y simulación de carga', diagnostics)}
    `);

    const devtoolsPanel = page('devtools', `
        ${toolGroup('settings-development-tools', 'Herramientas de desarrollo', 'SplitX y muestras de ventanas y avisos', development)}
    `);

    return `
        ${hubHTML}
        ${navigationPanel}
        ${cameraPanel}
        ${pettycashPanel}
        ${diagnosticsPanel}
        ${devtoolsPanel}
    `;
}
