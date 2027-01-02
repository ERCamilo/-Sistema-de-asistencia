import { getVoiceEngine, getVoiceLiveTranscript } from '../../features/voice/VoiceEnginePreference.js';
/**
 * SettingsTestsTab.js — Panel de pruebas del sistema en Configuración.
 *
 * Permite ejecutar la suite de pruebas con datos aislados directamente
 * desde el navegador, sin afectar datos reales del usuario.
 */

import { receiptCameraEnabled } from '../../features/pettycash/PettyCashCameraProfile.js';
import icons from '../IconSystem.js';
import { createCameraDiagnostics } from '../../features/pettycash/PettyCashCameraDiagnostics.js';
import { allowsRevisionesCrossProject } from './DeveloperMode.js';
import { auth } from '../../data/firebase.js';
import { isEmployeeFingerprintPackingEnabled } from '../../services/EmployeeFingerprintCodec.js';
import { SettingsNfcReadTestCard } from './NfcReadTest.js';
import { NfcSettingsFields } from '../../features/nfc/NfcViews.js';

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

// Prueba de la barra inferior de 5 posiciones (js/modules/ui/navigation/BottomNav.js).
function newBottomNavCard(settings = {}) {
    const on = settings.newBottomNav === true;
    const current = NAV_CENTER_MODES.some(([value]) => value === settings.navCenterMode) ? settings.navCenterMode : 'auto';
    const style = NAV_STYLES.some(([value]) => value === settings.navStyle) ? settings.navStyle : 'subbar';
    const centerChoice = !on ? '' : `
                <strong style="display:block;font-size:.88rem;color:#e2e8f0;margin:14px 0 8px;">Cómo navegar entre secciones</strong>
                <div class="stg-choice-group">
                    ${NAV_STYLES.map(([value, label, hint]) => `
                    <label class="stg-choice-option ${style === value ? 'is-selected' : ''}">
                        <input type="radio" name="navStyle" value="${value}" ${style === value ? 'checked' : ''}>
                        <span class="stg-choice-copy">
                            <strong>${label}</strong>
                            <small>${hint}</small>
                        </span>
                    </label>`).join('')}
                </div>
                <strong style="display:block;font-size:.88rem;color:#e2e8f0;margin:14px 0 8px;">Botón central de la barra</strong>
                ${settings.voiceMvpEnabled === true ? '' : '<small style="display:block;color:#94a3b8;margin:-4px 0 10px;">El micrófono aparece cuando Voz está activa (Configuración → General). Mientras tanto se muestra "+".</small>'}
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
            <section class="stg-card" aria-labelledby="new-bottom-nav-test-title" style="margin-bottom:20px;">
                <h3 id="new-bottom-nav-test-title">Barra inferior nueva</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="newBottomNav" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Usar la barra de 5 posiciones</strong>
                        <small>Asistencia · Personal · botón de captura · Finanzas · Más, con menús por sección. Solo en el teléfono.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>${centerChoice}
            </section>`;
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
                <div data-pcam-diag style="margin-top:14px;">
                    <strong style="display:block;font-size:.88rem;color:#e2e8f0;margin-bottom:6px;">Diagnóstico de la cámara</strong>
                    <small style="display:block;color:#94a3b8;margin-bottom:8px;">Solo números (tiempos, tamaños, qué decía la guía); nunca fotos ni datos de las facturas. Se guarda en este teléfono.</small>
                    <ul style="margin:0 0 10px;padding-left:18px;color:#cbd5e1;font-size:.84rem;line-height:1.6;">${lines}</ul>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button type="button" class="btn btn-secondary" data-app-fn="pcCameraDiagCopy">Copiar diagnóstico</button>
                        <button type="button" class="btn btn-secondary" data-app-fn="pcCameraDiagClear">Borrar</button>
                    </div>
                </div>`;
}

// Cámara de facturas a pantalla completa (PettyCashCamera.js): activa por defecto, se puede apagar.
function newReceiptCameraCard(settings = {}) {
    const on = receiptCameraEnabled(settings);
    return `
            <section class="stg-card" aria-labelledby="new-receipt-camera-test-title" style="margin-bottom:20px;">
                <h3 id="new-receipt-camera-test-title">Cámara de facturas</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="newReceiptCamera" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Cámara a pantalla completa en Caja chica</strong>
                        <small>Activa por defecto (versión 2.0). Varias fotos seguidas, con las facturas en una pila junto al disparador y vista previa de cada una. Apágala para usar la cámara del teléfono; si el navegador no la permite, también se usa la del teléfono.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>${on ? cameraDiagnosticsBlock() : ''}
            </section>`;
}

// Cámara de facturas 2.1 (PettyCashCameraProfile.js): prueba, apagada por defecto.
function receiptCamera21Card(settings = {}) {
    const on = settings.receiptCamera21 === true;
    const off = !receiptCameraEnabled(settings);
    return `
            <section class="stg-card" aria-labelledby="receipt-camera-21-title" style="margin-bottom:20px;">
                <h3 id="receipt-camera-21-title">Cámara de facturas 2.1</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="receiptCamera21" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Probar la versión 2.1 de la cámara</strong>
                        <small>Fotos con más resolución sin pesar más (las facturas largas y angostas conservan su ancho), y más resolución para el lector y la vista previa. El recorte deja menos fondo. Al tocar el visor enfoca y mide la luz en ese punto en más teléfonos, y si disparas enseguida espera a que enfoque. En la revisión rápida, botones de fecha, total y NCF que llevan a cada dato en la foto, además del RNC y el ITBIS.${off ? ' <b>La cámara de la app está apagada:</b> enciéndela arriba para usar esta versión.' : ''}</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
}

// Recorte automático del fondo en la cámara de facturas.
function receiptAutoCropCard(settings = {}) {
    const on = settings.receiptAutoCrop === true;
    return `
            <section class="stg-card" aria-labelledby="receipt-auto-crop-title" style="margin-bottom:20px;">
                <h3 id="receipt-auto-crop-title">Recorte automático</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="receiptAutoCrop" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Recortar la factura automáticamente</strong>
                        <small>En la cámara de facturas, recorta la mesa o el fondo alrededor del papel claro. Ante la duda no recorta. No endereza ni corrige la perspectiva, y no se aplica a la factura larga.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
}

// Enderezar la factura (giro y perspectiva) en la cámara de facturas.
function receiptStraightenCard(settings = {}) {
    const on = settings.receiptStraighten === true;
    return `
            <section class="stg-card" aria-labelledby="receipt-straighten-title" style="margin-bottom:20px;">
                <h3 id="receipt-straighten-title">Enderezar facturas</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="receiptStraighten" ${on ? 'checked' : ''}>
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
            <section class="stg-card" aria-labelledby="new-petty-cash-screen-title" style="margin-bottom:20px;">
                <h3 id="new-petty-cash-screen-title">Caja chica renovada</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="newPettyCashScreen" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Pantalla nueva de Caja chica</strong>
                        <small>Saldo y botón de foto arriba, gastos en tarjetas con su estado, y un editor de factura que muestra la imagen junto a los datos. Los datos guardados no cambian.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
}

// Nivel de seguridad de la lectura: solo se ve si el lector de facturas lo envía.
function pettyCashReadConfidenceCard(settings = {}) {
    const on = settings.pettyCashReadConfidence === true;
    return `
            <section class="stg-card" aria-labelledby="petty-cash-confidence-title" style="margin-bottom:20px;">
                <h3 id="petty-cash-confidence-title">Seguridad de la lectura</h3>
                <label class="stg-switch-row ${on ? 'is-active' : ''}" role="switch" aria-checked="${on}">
                    <input type="checkbox" id="pettyCashReadConfidence" ${on ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Mostrar qué tan seguro está el lector</strong>
                        <small>Añade un panel en el editor de factura con el porcentaje por dato y marca los dudosos. El lector actual aún no envía este dato; se verá cuando lo haga.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>`;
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
    const splitxActiveUrl = state.settings?.splitxUrl || 'https://splitx.erlin.do';

    const localOn = getVoiceEngine(auth.currentUser?.uid)==='local';
    const liveOn=getVoiceLiveTranscript(auth.currentUser?.uid);
    const experiments = `<section class="stg-card" aria-labelledby="voice-engine-test-title" style="margin-bottom:20px;"><h3 id="voice-engine-test-title">Motor de voz experimental</h3><label class="stg-switch-row ${localOn?'is-active':''}" role="switch" aria-checked="${localOn}"><input type="checkbox" id="voiceLocalEngineTest" ${localOn?'checked':''} ${auth.currentUser?.uid?'':'disabled'}><span class="stg-switch-copy"><strong>Usar TinyASR para órdenes de voz</strong><small>Activado: audio y reconocimiento locales. Desactivado: Gemini. Solo en este dispositivo y cuenta; cada audio conserva su motor.</small></span><span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span></label><label class="stg-switch-row ${localOn&&liveOn?'is-active':''}" role="switch" aria-checked="${localOn&&liveOn}" aria-disabled="${!localOn}"><input type="checkbox" id="voiceLiveTranscriptTest" ${localOn&&liveOn?'checked':''} ${localOn&&auth.currentUser?.uid?'':'disabled'}><span class="stg-switch-copy"><strong>Mostrar texto en vivo</strong><small>Solo con voz local: muestra arriba la transcripción provisional mientras hablas. No ejecuta ni guarda órdenes parciales.</small></span><span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span></label><p class="stg-text-secondary">Prueba préstamos, abonos, búsqueda y notas con datos ficticios. Revisa los borradores antes de confirmar.</p><button type="button" class="btn btn-secondary" data-settings-action="open-voice-engine-lab">Abrir prueba de voz</button></section>${SettingsNfcReadTestCard(NfcSettingsFields())}${newBottomNavCard(state.settings)}${newReceiptCameraCard(state.settings)}${receiptCamera21Card(state.settings)}${receiptAutoCropCard(state.settings)}${receiptStraightenCard(state.settings)}${newPettyCashScreenCard(state.settings)}${pettyCashReadConfidenceCard(state.settings)}`;
    const diagnostics = `            <div class="stg-header" style="margin-bottom: 20px;">
                <div>
                    <h3>Pruebas del Sistema</h3>
                    <p>
                        Ejecuta la suite de pruebas automáticas con <strong style="color:#e2e8f0;">datos de prueba aislados</strong>.
                        Ninguna prueba toca tus empleados, asistencias ni préstamos reales.
                    </p>
                </div>
                <button
                    type="button"
                    data-settings-action="run-browser-tests"
                    class="btn btn-primary"
                    style="flex-shrink: 0; padding: 10px 20px; font-size: 0.875rem; white-space: nowrap;">
                    Ejecutar Pruebas
                </button>
            </div>

            <div id="browser-test-results" style="font-family: monospace;">
                <div class="stg-card" style="color: var(--stg-text-secondary); font-size: 0.8rem; text-align: center;">
                    Presiona "Ejecutar Pruebas" para iniciar la verificación del sistema.
                </div>
            </div>

            <section class="stg-card" aria-labelledby="boot-loader-test-title" style="margin-top:20px;">
                <h4 id="boot-loader-test-title" style="margin-top:0;">Simulación de pantalla de carga</h4>
                <p id="boot-loader-test-help" style="color:#94a3b8;font-size:.84rem;line-height:1.5;">
                    Muestra el loader real y lo mantiene detenido para comprobar sus avisos. La simulación no guarda estos valores ni cambia el arranque normal.
                </p>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-top:12px;">
                    <label for="bootLoaderTestDelaySeconds" style="display:flex;flex-direction:column;gap:6px;font-size:.8rem;color:#cbd5e1;font-weight:600;">
                        Aviso de demora (segundos)
                        <input id="bootLoaderTestDelaySeconds" class="form-input" type="number" min="0.1" step="0.1" value="2" aria-describedby="boot-loader-test-help">
                    </label>
                    <label for="bootLoaderTestErrorSeconds" style="display:flex;flex-direction:column;gap:6px;font-size:.8rem;color:#cbd5e1;font-weight:600;">
                        Aviso de error (segundos)
                        <input id="bootLoaderTestErrorSeconds" class="form-input" type="number" min="0.2" step="0.1" value="5" aria-describedby="boot-loader-test-help">
                    </label>
                </div>
                <label for="bootLoaderTestReloadEnabled" style="display:flex;align-items:center;gap:9px;margin-top:14px;color:#cbd5e1;font-size:.84rem;cursor:pointer;">
                    <input id="bootLoaderTestReloadEnabled" type="checkbox" checked>
                    Mostrar la opción «Recargar aplicación» al llegar al error
                </label>
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:16px;">
                    <button type="button" class="btn btn-primary" data-settings-action="start-boot-loader-test">
                        Mostrar loader detenido
                    </button>
                    <span style="color:var(--stg-text-secondary);font-size:.78rem;">Podrás cerrarlo desde la propia pantalla de carga.</span>
                </div>
            </section>

`;
    const development = `            <!-- Integración SplitX en Pruebas / Desarrollo -->
            <section class="stg-card" aria-labelledby="splitx-integration-title" style="margin-top:20px;">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
                    ${icons.get('splitx', { size: 22 })}
                    <h4 id="splitx-integration-title" style="margin:0;">Conexión de prueba con SplitX</h4>
                </div>
                <p style="color:#94a3b8;font-size:.84rem;line-height:1.5;">
                    Usa una dirección local para probar SplitX. En blanco, se usa <code>https://splitx.erlin.do</code>.
                </p>
                <div style="display:flex;flex-direction:column;gap:8px;max-width:520px;margin-top:12px;">
                    <label for="splitxCustomUrl" style="font-size:0.8rem;color:#cbd5e1;font-weight:600;">URL de destino para SplitX:</label>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <input type="url" 
                               id="splitxCustomUrl" 
                               class="form-input" 
                               style="flex:1;min-width:0;font-size:0.85rem;"
                               placeholder="https://splitx.erlin.do (o ej. http://127.0.0.1:8081)" 
                               value="${state.settings?.splitxUrl || ''}">
                        <button type="button" 
                                class="btn btn-primary" 
                                data-settings-action="save-splitx-url"
                                style="white-space:nowrap;font-size:0.85rem;padding:6px 14px;">
                            Guardar URL
                        </button>
                        <button type="button" 
                                class="btn btn-secondary" 
                                data-settings-action="reset-splitx-url"
                                title="Restablecer a URL por defecto (https://splitx.erlin.do)"
                                style="white-space:nowrap;font-size:0.85rem;padding:6px 10px;">
                            Por defecto
                        </button>
                    </div>
                    <div style="margin-top:4px;font-size:0.78rem;color:var(--stg-text-secondary);">
                        URL activa: <strong style="color:#38bdf8;">${splitxActiveUrl}</strong>
                    </div>
                </div>
            </section>

            <section class="stg-card" aria-labelledby="modal-preview-title" style="margin-top:20px;">
                <h4 id="modal-preview-title" style="margin-top:0;">Vista previa segura de modales</h4>
                <p style="color:#94a3b8;font-size:.84rem;line-height:1.5;">Abre componentes reales con datos de ejemplo. Sus acciones están desconectadas: no guardan, suben ni borran información.</p>
                <div style="display:flex;flex-wrap:wrap;gap:8px;">
                    <button type="button" class="btn btn-secondary" data-settings-action="open-modal-preview" data-value="outgoing-conflict">Conflicto nube/local</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-modal-preview" data-value="incoming-changes">Cambios entrantes</button>
                    <button type="button" class="btn btn-secondary" data-settings-action="open-modal-preview" data-value="restore-backup">Restaurar backup</button>
                </div>
            </section>

            <section class="stg-card" aria-labelledby="notification-preview-title" style="margin-top:20px;">
                <h4 id="notification-preview-title" style="margin-top:0;">Muestras de notificaciones</h4>
                <p style="color:#94a3b8;font-size:.84rem;line-height:1.5;">Prueba los diferentes estados visuales, botones de acción interactivos, animación de reintento y apilamiento.</p>
                <div style="display:flex;flex-wrap:wrap;gap:8px;">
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
    return `
        <section class="stg-card" aria-labelledby="developer-mode-title" data-developer-mode>
            <h3 id="developer-mode-title">Modo desarrollador</h3>
            <p>Esta pestaña solo se ve en este dispositivo. Puedes ocultarla aquí o tocar 7 veces la versión al pie.</p>
            <button type="button" class="btn btn-secondary" data-settings-action="exit-developer-mode">Ocultar pestaña Pruebas</button>
        </section>
        <section class="stg-panel" aria-labelledby="settings-experiments-title">
            <div class="stg-header"><div><h3 id="settings-experiments-title">Funciones en prueba</h3><p>Activa las funciones que quieras probar.</p></div></div>
            <section class="stg-card" aria-labelledby="mini-excel-test-title">
                <h3 id="mini-excel-test-title">Importador de asistencia</h3>
                <label class="stg-switch-row ${crossProject ? 'is-active' : ''}" role="switch" aria-checked="${crossProject}">
                    <input type="checkbox" id="revisionesCrossProjectTest" ${crossProject ? 'checked' : ''}>
                    <span class="stg-switch-copy">
                        <strong>Permitir Excel de otra obra</strong>
                        <small>Solo en este dispositivo. El importador normal te avisa si los códigos no coinciden. Si confirmas, las horas se guardan en la obra que tienes abierta.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>
            <section class="stg-card" aria-labelledby="employee-packing-test-title">
                <h3 id="employee-packing-test-title">Guardado de empleados grandes</h3>
                <label class="stg-switch-row ${employeePacking ? 'is-active' : ''}" role="switch" aria-checked="${employeePacking}">
                    <input type="checkbox" id="employeeFingerprintPackingTest" ${employeePacking ? 'checked' : ''} ${auth.currentUser?.uid ? '' : 'disabled'}>
                    <span class="stg-switch-copy">
                        <strong>Compactar huellas de nómina repetidas (experimental)</strong>
                        <small>Requiere las reglas de protección de Firebase y que todos los dispositivos estén actualizados. Desactivar el interruptor no revierte los documentos ya compactados.</small>
                    </span>
                    <span class="stg-switch-track" aria-hidden="true"><span class="stg-switch-handle"></span></span>
                </label>
            </section>
            ${experiments}
        </section>
        <section class="stg-panel" aria-labelledby="settings-help-title">
            <div class="stg-header"><div><h3 id="settings-help-title">Ayuda y diagnóstico</h3><p>Repasa la guía o comprueba la aplicación.</p></div></div>
                        <!-- Onboarding v2 — guía de inicio real -->
            <section class="stg-card" aria-labelledby="onboarding-preview-title" style="margin-top:20px;">
                <h4 id="onboarding-preview-title" style="margin-top:0;">Guía de inicio</h4>
                <p style="color:#94a3b8;font-size:.84rem;line-height:1.5;">
                    Repasa la guía de inicio. Sus acciones usan tus datos reales; reiniciar borra el progreso de la guía en este navegador.
                </p>
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:16px;">
                    <button type="button" class="btn btn-primary" data-settings-action="open-onboarding-preview">
                        Abrir la guía de inicio
                    </button>
                    <button type="button" class="btn btn-secondary" data-settings-action="reset-onboarding-preview" style="font-size:.8rem;padding:6px 12px;">
                        Reiniciar progreso guardado
                    </button>
                    <span style="color:var(--stg-text-secondary);font-size:.78rem;">Ciérrala con Esc o con la × de la esquina superior.</span>
                </div>
            </section>

            ${toolGroup('settings-diagnostics-tools', 'Comprobar la aplicación', 'Pruebas automáticas y simulación de carga', diagnostics)}
            ${toolGroup('settings-development-tools', 'Herramientas de desarrollo', 'SplitX y muestras de ventanas y avisos', development)}
        </section>
    `;
}
