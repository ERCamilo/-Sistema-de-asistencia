import './PettyCashDomActions.js';
/**
 * Editor de factura de la pantalla nueva de Caja chica (HTML puro).
 *
 * Imagen de la factura con el recuadro del dato activo, avisos de las mismas
 * revisiones que usa la cámara, y el formulario ordenado en cuatro columnas
 * (en teléfono baja a una o dos). Los ids `pce-*` son los que lee
 * `pcSaveMovementEdit`; los datos fiscales que antes no se podían editar
 * (descuento, propina, exento, ITBIS incluido) añaden los suyos.
 *
 * Lo que la persona escribió sin guardar viaja en `ui.draft` (claves del
 * gasto, no ids), para que los avisos reflejen lo que ve en pantalla.
 *
 * Probado en js/tests/PettyCashReceiptEditor.test.js.
 */
import { fixesFor, receiptNotes } from './PettyCashReceiptChecks.js';
import { RECEIPT_STATES, movementReviewState } from './PettyCashReceiptReview.js';
import { formatPettyCashDate, receiptBackupState } from './PettyCashPresentation.js';
import { receiptDate, datesConflict } from './PettyCashDates.js';
import { effectiveBox, isValidBox } from './PettyCashBoxMath.js';

/** id del campo → clave del gasto y tipo (lo usan el render y el guardado). */
export const EDITOR_FIELDS = Object.freeze({
    'pce-amount': { key: 'amount', type: 'number' },
    'pce-date': { key: 'date', type: 'date' },
    'pce-tienda': { key: 'paidTo', type: 'text' },
    'pce-rnc': { key: 'rncEmisor', type: 'text' },
    'pce-ncf': { key: 'ncf', type: 'text' },
    'pce-subtotal': { key: 'subtotal', type: 'number' },
    'pce-itbis': { key: 'itbis', type: 'number' },
    'pce-total': { key: 'total', type: 'number' },
    'pce-cat': { key: 'category', type: 'select' },
    'pce-desc': { key: 'description', type: 'text' },
    'pce-cliente': { key: 'cliente', type: 'text' },
    'pce-rnccli': { key: 'rncCliente', type: 'text' },
    'pce-descuento': { key: 'descuento', type: 'number' },
    'pce-propina': { key: 'propina', type: 'number' },
    'pce-exento': { key: 'exento', type: 'number' },
    'pce-itbisincl': { key: 'itbisIncluido', type: 'checkbox' },
    'pce-fvenc': { key: 'fechaVencimiento', type: 'date' },
    'pce-notas': { key: 'notas', type: 'textarea' },
    'pce-receipt': { key: 'hasReceipt', type: 'checkbox' }
});
export const EDITOR_FIELD_IDS = Object.freeze(Object.keys(EDITOR_FIELDS));
const ID_OF = Object.freeze(Object.fromEntries(Object.entries(EDITOR_FIELDS).map(([id, f]) => [f.key, id])));

export const EDITOR_CATEGORIES = Object.freeze(['Materiales', 'Transporte', 'Comida', 'Herramientas', 'Mano de obra', 'Combustible', 'Otros']);

/** Datos que el lector enmarca en la foto, en el orden de los chips. */
const BOX_FIELDS = Object.freeze([
    ['rncEmisor', 'RNC emisor'], ['ncf', 'NCF'], ['date', 'Fecha'], ['subtotal', 'Subtotal'], ['itbis', 'ITBIS'], ['total', 'Total'],
    ['paidTo', 'Comercio'], ['cliente', 'Cliente'], ['rncCliente', 'RNC cliente'], ['descuento', 'Descuento'], ['propina', 'Propina'], ['exento', 'Exento']
]);
const MARKABLE = new Set(BOX_FIELDS.map(([k]) => k));
const LABELS = Object.freeze({
    paidTo: 'Comercio', rncEmisor: 'RNC emisor', ncf: 'NCF', date: 'Fecha', subtotal: 'Subtotal', itbis: 'ITBIS',
    propina: 'Propina', total: 'Total', descuento: 'Descuento', exento: 'Exento', cliente: 'Cliente', rncCliente: 'RNC del cliente',
    amount: 'Monto de caja', fechaEmision: 'Fecha de emisión', fechaVencimiento: 'Vencimiento', notas: 'Notas'
});
const INPUT_FOR_ISSUE = Object.freeze({
    total: 'pce-total', ncf: 'pce-ncf', rncEmisor: 'pce-rnc', rncCliente: 'pce-rnccli', date: 'pce-date', itbis: 'pce-itbis'
});
const RED_ISSUES = new Set(['client-rnc', 'ncf-duplicate']);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rd = (n) => 'RD$ ' + (Number(n) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const pct = (n) => String(+Number(n).toFixed(2));
const hasBox = (box) => Array.isArray(box) && box.length === 4 && box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000);

function mergeDraft(mov, draft) {
    return draft && Object.keys(draft).length ? { ...mov, ...draft } : mov;
}


const CLOSE_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const DOWNLOAD_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M8 11l4 4 4-4M5 20h14"/></svg>';
const SHARE_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.6M8.2 13.2l7.6 4.6"/></svg>';
const ICON = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ZOOM_OUT_ICON = ICON('<path d="M5 12h14"/>');
const ZOOM_IN_ICON = ICON('<path d="M12 5v14M5 12h14"/>');
const ZOOM_ALL_ICON = ICON('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>');
const ZOOM_BOX_ICON = ICON('<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>');
function queueNavHTML(queue) {
    if (!queue || !(queue.total > 1)) return '';
    return `<div class="pcn-queue" data-pcn-queue>
        <button type="button" class="pcn-icon-btn" data-app-fn="pcEditorQueue" data-arg="-1" aria-label="Registro anterior">‹</button>
        <span title="${esc(queue.label || '')}">${queue.pos >= 0 ? queue.pos + 1 : '–'} de ${queue.total}</span>
        <button type="button" class="pcn-icon-btn" data-app-fn="pcEditorQueue" data-arg="1" aria-label="Registro siguiente">›</button>
    </div>`;
}
const closeButtonHTML = () => `<button type="button" class="pcn-icon-btn" data-app-fn="pcCancelMovementEdit" aria-label="Cerrar">${CLOSE_ICON}</button>`;

// ── imagen ──────────────────────────────────────────────────────────────
function fileInputs(disabled) {
    if (disabled) return '';
    return `<label class="pcn-tool"><span>Cámara</span>
            <input class="pcn-sr-only" type="file" accept="image/*" capture="environment" data-ui-change="pcPhotoEdit"></label>
        <label class="pcn-tool"><span>Imagen o PDF</span>
            <input class="pcn-sr-only" type="file" accept="image/*,application/pdf" data-ui-change="pcPhotoEdit"></label>`;
}

function viewerHTML(mov, { cerrada, ui, source, sourceError = null, rescan = {} }) {
    const hasPhoto = !!(mov.hasReceipt || mov.receiptStatus);
    if (!hasPhoto) {
        return `<div class="pcn-view" data-pcn-view>
            <div class="pcn-win pcn-win--empty" data-pcn-win>
                <p>Este gasto no tiene foto de factura</p>
                <div class="pcn-empty-actions">${fileInputs(cerrada)}</div>
            </div>
        </div>`;
    }
    const field = ui.field;
    const found = effectiveBox(mov, field);
    const isPdf = source?.mime === 'application/pdf';
    const showBox = !isPdf && !!found;
    const canMark = !cerrada && !!source && !isPdf && MARKABLE.has(field);
    const markOn = canMark && !!ui.mark;
    const label = LABELS[field] || field;
    let stage;
    if (source === undefined) stage = '<p class="pcn-msg">Cargando comprobante…</p>';
    else if (!source) {
        const msg = sourceError === 'no-session'
            ? 'Comprobante no disponible: inicia sesión para cargarlo desde la nube.'
            : sourceError === 'unauthorized'
                ? 'Tu sesión expiró. Vuelve a iniciar sesión para ver el comprobante.'
                : sourceError === 'not-found'
                    ? 'No se encontró el comprobante en la nube para esta cuenta.'
                    : 'Comprobante no disponible en este momento. Verifica la conexión.';
        stage = `<div class="pcn-msg" style="display:flex;flex-direction:column;align-items:center;gap:10px;"><p style="margin:0;">${msg}</p><button type="button" class="pcn-tool" data-app-fn="pcRetryEditorPhoto">Reintentar</button></div>`;
    } else {
        const src = isPdf ? (source.preview || '') : source.url;
        const [y0, x0, y1, x1] = showBox ? found.box : [0, 0, 0, 0];
        const edit = markOn ? (showBox ? 'adjust' : 'draw') : '';
        stage = `<div class="pcn-stage" data-pcn-stage data-edit="${edit}" data-key="${esc(field)}"${showBox ? ` data-box="${found.box.join(',')}"` : ''}>
            ${src ? `<img class="pcn-img" src="${esc(src)}" alt="Foto de la factura" draggable="false" decoding="async">` : ''}
            ${showBox ? `<div class="pcn-box" data-pcn-box data-source="${found.source}" style="left:${pct(x0 / 10)}%;top:${pct(y0 / 10)}%;width:${pct((x1 - x0) / 10)}%;height:${pct((y1 - y0) / 10)}%"><span class="pcn-tag">${esc(label)}</span>${edit === 'adjust' ? '<i class="pcn-handle" data-pcn-handle></i>' : ''}</div>` : ''}
        </div>`;
    }
    const chips = BOX_FIELDS.filter(([k]) => !!effectiveBox(mov, k) && !isPdf).map(([k, name]) =>
        `<button type="button" class="pcn-chip" data-pcn-chip data-app-fn="pcEditorField" data-arg="${k}" aria-pressed="${k === field}">${name}</button>`).join('');
    const hasOcrBox = isValidBox(mov.ocrBoxes?.[field]);
    const hasLoadedMedia = !!source;
    const primaryMark = canMark
        ? `<button type="button" class="pcn-tool" data-app-fn="pcEditorMark">${markOn ? 'Listo' : (showBox ? 'Ajustar recuadro' : `Marcar «${esc(label)}»`)}</button>` : '';
    const extraMark = canMark && found?.source === 'manual'
        ? `<button type="button" class="pcn-tool" data-app-fn="pcEditorBoxClear" data-arg="${esc(field)}">${hasOcrBox ? 'Volver al recuadro del lector' : 'Quitar mi marca'}</button>` : '';
    // Enderezar parte de la foto original: no con PDF, ni con la miniatura, ni mientras carga.
    const canStraighten = !cerrada && !!source && !isPdf && !source.reduced;
    const moreTools = cerrada ? '' : `<details class="pcn-menu pcn-menu--tools" data-pcn-tools-menu>
        <summary class="pcn-tool pcn-menu-btn" aria-label="Más opciones de la factura" title="Más opciones">Más ▾</summary>
        <div class="pcn-menu-pop pcn-menu-pop--up" role="menu">
            ${extraMark}
            ${canStraighten ? '<button type="button" class="pcn-tool" data-app-fn="pcEditorStraighten" data-pcn-straighten>Enderezar foto</button>' : ''}
            <div class="pcn-menu-sep" role="separator"></div>
            <div class="pcn-menu-label">${hasLoadedMedia ? 'Reemplazar comprobante' : 'Subir comprobante'}</div>
            ${fileInputs(false)}
        </div>
    </details>`;
    const markHint = markOn
        ? `<p class="pcn-note" data-pcn-mark-hint>${showBox ? 'Arrastra el recuadro para moverlo, o su esquina para cambiarle el tamaño.' : `Arrastra sobre la foto para encerrar «${esc(label)}».`}</p>` : '';
    const noBox = source && !showBox && !isPdf && field && !markOn
        ? `<p class="pcn-note" data-pcn-nobox>«${esc(label)}» no tiene recuadro.${canMark ? ' Márcalo con «Marcar en la foto» o escríbelo.' : ' Revisa la foto y escríbelo.'}</p>` : '';
    return `<div class="pcn-view" data-pcn-view>
        <div class="pcn-winwrap">
            <div class="pcn-win" data-pcn-win>${stage}</div>
            ${source ? `<div class="pcn-zbar" data-pcn-zbar>
                <button type="button" class="pcn-fb" data-pcn-zoom="out" aria-label="Alejar" title="Alejar">${ZOOM_OUT_ICON}</button>
                <span class="pcn-zpct" data-pcn-zoom-pct aria-live="off">100 %</span>
                <button type="button" class="pcn-fb" data-pcn-zoom="in" aria-label="Acercar" title="Acercar">${ZOOM_IN_ICON}</button>
                <button type="button" class="pcn-fb" data-pcn-zoom="all" aria-label="Ver la factura entera" title="Ver toda la factura">${ZOOM_ALL_ICON}</button>
                ${showBox ? `<button type="button" class="pcn-fb" data-pcn-zoom="box" aria-label="Ir al dato" title="Ir al dato">${ZOOM_BOX_ICON}</button>` : ''}
            </div>
            <div class="pcn-fbar" data-pcn-fbar>
                <button type="button" class="pcn-fb" data-app-fn="pcEditorDownload" aria-label="Descargar foto" title="Descargar">${DOWNLOAD_ICON}</button>
                <button type="button" class="pcn-fb" data-app-fn="pcEditorShare" aria-label="Compartir foto" title="Compartir">${SHARE_ICON}</button>
            </div>` : ''}
        </div>
        <div class="pcn-split" data-pcn-split role="separator" aria-orientation="horizontal" aria-label="Cambiar el tamaño de la foto" tabindex="0"><i></i></div>
        ${isPdf ? '<p class="pcn-msg pcn-msg--pdf">PDF: no hay recuadros. Abre el original con «Ver comprobante».</p>' : ''}
        ${chips ? `<div class="pcn-chips" role="group" aria-label="Ir a un dato en la foto">${chips}</div>` : ''}
        <div class="pcn-tools">
            ${primaryMark}
            ${hasLoadedMedia ? `<button type="button" class="pcn-tool" data-app-fn="pcViewReceipt" data-arg="${esc(mov.id)}">Ver comprobante</button>` : ''}
            ${cerrada ? '' : `<button type="button" class="pcn-tool" data-app-fn="pcRescanReceipt" data-arg="${esc(mov.id)}" data-pcn-rescan-btn${source === null || rescan.busy ? ' disabled' : ''}${rescan.busy ? ' aria-busy="true"' : ''}>${rescan.busy ? 'Leyendo…' : 'Reescanear'}</button>${moreTools}`}
        </div>
        ${rescan.busy ? '<p class="pcn-note" data-pcn-rescan data-tone="busy" role="status">Leyendo la factura… puede tardar unos segundos.</p>' : ''}
        ${!rescan.busy && rescan.result?.text ? `<p class="pcn-note" data-pcn-rescan data-tone="${rescan.result.tone === 'error' ? 'error' : rescan.result.tone === 'warn' ? 'warn' : 'ok'}" role="status">${esc(rescan.result.text)}</p>` : ''}
        ${source?.staged && !isPdf ? `<p class="pcn-note" data-pcn-staged data-tone="ok" role="status">Foto enderezada: se guardará cuando confirmes el gasto. <button type="button" class="pcn-linkbtn" data-app-fn="pcEditorUndoStraighten">Volver a la original</button></p>` : ''}
        ${source?.reduced && !isPdf ? `<p class="pcn-note" data-pcn-reduced>Vista reducida: la foto original no está en este teléfono y no se pudo bajar del respaldo. <button type="button" class="pcn-linkbtn" data-app-fn="pcEditorReloadSource">Reintentar</button></p>` : ''}
        ${markHint}
        ${noBox}
    </div>`;
}

// ── avisos ──────────────────────────────────────────────────────────────
function issueText(issue) {
    const d = issue.detail || {};
    const parts = [];
    if (issue.code === 'total-mismatch' || issue.code === 'itbis-rate') parts.push(`Leído ${rd(d.read)} · calculado ${rd(d.calc)}.`);
    else if (issue.code === 'client-rnc') parts.push(d.expected ? `RNC de la empresa: ${esc(d.expected)}.` : '');
    else if (d.read) parts.push(`Leído: ${esc(d.read)}.`);
    if (issue.hint) parts.push(esc(issue.hint));
    return parts.filter(Boolean).join(' ');
}

function fixLabel(issue, fix) {
    if (fix.kind === 'accept') return 'Dar por bueno';
    if (fix.kind === 'apply') {
        if (issue.code === 'date-outside-period') return `Usar ${formatPettyCashDate(fix.value)}`;
        return `Usar ${rd(fix.value)}`;
    }
    const names = { total: 'el total', ncf: 'el NCF', rncEmisor: 'el RNC', rncCliente: 'el RNC del cliente', date: 'la fecha', itbis: 'el ITBIS' };
    return `Escribir ${names[fix.field] || 'el dato'}`;
}

function issueCardHTML(issue, cerrada) {
    const tone = RED_ISSUES.has(issue.code) ? 'red' : 'amber';
    const fixes = fixesFor(issue);
    // Total e ITBIS leídos mal también se pueden escribir a mano.
    const manual = { 'total-mismatch': ['pce-total', 'el total'], 'itbis-rate': ['pce-itbis', 'el ITBIS'] }[issue.code];
    const buttons = cerrada ? '' : fixes.flatMap((fix, i) => (manual && i === fixes.length - 1
        ? [{ kind: 'manual' }, fix] : [fix])).map((fix) => {
        if (fix.kind === 'manual') return `<button type="button" class="pcn-fix" data-app-fn="pcEditorFocus" data-arg="${manual[0]}">Escribir ${manual[1]}</button>`;
        if (fix.kind === 'input') {
            const inputId = INPUT_FOR_ISSUE[fix.field];
            return inputId ? `<button type="button" class="pcn-fix" data-app-fn="pcEditorFocus" data-arg="${inputId}">${fixLabel(issue, fix)}</button>` : '';
        }
        return `<button type="button" class="pcn-fix" data-app-fn="pcEditorFix" data-arg="${issue.code}|${fix.kind}">${fixLabel(issue, fix)}</button>`;
    }).join('');
    const detail = issueText(issue);
    return `<div class="pcn-issue" data-pcn-issue="${issue.code}" data-tone="${tone}">
        <b>${esc(issue.message)}</b>${detail ? `<div class="pcn-issue-detail">${detail}</div>` : ''}
        ${buttons ? `<div class="pcn-fixes">${buttons}</div>` : ''}
    </div>`;
}

// ── formulario ──────────────────────────────────────────────────────────
function fieldHTML(id, label, mov, { cerrada, span = '', type = null, mode = 'text', warn = false, low = false } = {}) {
    const def = EDITOR_FIELDS[id];
    // La fecha de la factura es la de emisión; `date` solo es el respaldo (PettyCashDates).
    const value = id === 'pce-date' ? receiptDate(mov) : (mov[def.key] == null ? '' : mov[def.key]);
    const kind = type || (def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text');
    const extra = def.type === 'number' ? ' min="0" step="0.01" inputmode="decimal"' : (mode === 'numeric' ? ' inputmode="numeric"' : '');
    return `<div class="pcn-field ${span}">
        <label class="pcn-label" for="${id}">${label}${low ? ' <span class="pcn-low" data-pcn-low aria-hidden="true"></span> <span class="pcn-hint" style="display:inline;margin:0;font-weight:600;">Verificar</span>' : ''}</label>
        <input id="${id}" class="pcn-input${warn ? ' is-warn' : ''}" type="${kind}"${extra} ${cerrada ? 'disabled' : ''} value="${esc(value)}">
    </div>`;
}

/**
 * Gasto con dos fechas distintas (registros antiguos): se muestran las dos y se guarda la
 * que la persona elija; nunca se decide por ella. Desaparece al escribir otra fecha.
 */
function datesNoticeHTML(movement, draft, cerrada) {
    const conflict = datesConflict(movement);
    if (!conflict) return '';
    if (draft && 'date' in draft && draft.date !== receiptDate(movement)) return '';
    const emission = formatPettyCashDate(conflict.emission);
    const record = formatPettyCashDate(conflict.record);
    const buttons = cerrada ? '' : `<div class="pcn-fixes">
            <button type="button" class="pcn-fix" data-app-fn="pcEditorPickDate" data-arg="emision">Usar la de emisión (${esc(emission)})</button>
            <button type="button" class="pcn-fix" data-app-fn="pcEditorPickDate" data-arg="registro">Usar la del registro (${esc(record)})</button>
        </div>`;
    return `<div class="pcn-issue" data-pcn-dates data-tone="amber">
        <b>Esta factura tiene dos fechas distintas.</b>
        <div class="pcn-issue-detail">Emisión: ${esc(emission)} · Registro: ${esc(record)}.${conflict.swapped ? ' Parecen tener el día y el mes invertidos: revisa cuál es la de la factura.' : ''} Mientras no elijas, no se cambia ninguna; la lista y el Excel usan la de emisión.</div>
        ${buttons}
    </div>`;
}

function itemsHTML(mov, ui) {
    const items = Array.isArray(mov.items) ? mov.items : [];
    if (!items.length) return '';
    const sum = items.reduce((a, it) => a + (Number(it?.precio) || 0), 0);
    const subtotal = num(mov.subtotal);
    const ok = subtotal !== null && Math.abs(sum - subtotal) <= 1;
    return `<section class="pcn-fold" data-pcn-items>
        <button type="button" class="pcn-fold-head" data-app-fn="pcEditorItems" aria-expanded="${!!ui.itemsOpen}">
            <span>Artículos (${items.length})</span>
            <span data-pcn-items-status data-ok="${ok}">Suma ${rd(sum)} · ${ok ? 'cuadra con el subtotal' : 'no cuadra con el subtotal'}</span>
        </button>
        ${ui.itemsOpen ? `<ul class="pcn-items">${items.map((it) => `<li><span>${esc(it?.cantidad ?? 1)}× ${esc(it?.descripcion || 'Artículo')}</span><b>${rd(it?.precio)}</b></li>`).join('')}</ul>` : ''}
    </section>`;
}

function confidenceHTML(mov, ui) {
    const conf = mov.ocrConfidence && typeof mov.ocrConfidence === 'object' ? mov.ocrConfidence : null;
    const keys = conf ? Object.keys(conf).filter((k) => typeof conf[k] === 'number') : [];
    const avg = keys.length ? Math.round(keys.reduce((a, k) => a + conf[k], 0) / keys.length * 100) : null;
    const color = (p) => (p >= 90 ? '#10b981' : p >= 75 ? '#f59e0b' : '#ef4444');
    const open = ui.secOpen === null || ui.secOpen === undefined ? keys.length > 0 : ui.secOpen;
    const body = keys.length
        ? `<div class="pcn-bar"><span style="width:${avg}%;background:${color(avg)}"></span></div>
           ${keys.map((k) => { const p = Math.round(conf[k] * 100); return `<div class="pcn-conf-row" data-pcn-conf-row><span>${esc(LABELS[k] || k)}</span><span class="pcn-bar"><span style="width:${p}%;background:${color(p)}"></span></span><b style="color:${color(p)}">${p} %</b></div>`; }).join('')}`
        : '<p class="pcn-note">Aún no disponible: el lector actual no informa qué tan seguro está de cada dato. Cuando lo haga, aquí aparecerá el nivel por campo y los dudosos se marcarán con un punto ámbar.</p>';
    return `<section class="pcn-fold" data-pcn-confidence>
        <button type="button" class="pcn-fold-head" data-app-fn="pcEditorSecurity" aria-expanded="${!!open}">
            <span>Seguridad de la lectura${avg !== null ? ` <b style="color:${color(avg)}">${avg} %</b>` : ''}</span>
        </button>
        ${open ? `<div class="pcn-fold-body">${body}</div>` : ''}
    </section>`;
}

function footerHTML(mov, cerrada, queue = null) {
    const hasNext = Number(queue?.total) > 1;
    const saveLabel = mov.reviewPending ? 'Confirmar y guardar' : (hasNext ? 'Guardar y siguiente ›' : 'Guardar cambios');
    return `<div class="pcn-footer">
        ${cerrada ? '' : `<button type="button" class="pcn-btn pcn-btn--danger-ghost" data-app-fn="pcDeleteMovement" data-arg="${esc(mov.id)}">Eliminar</button>`}
        <button type="button" class="pcn-btn" data-app-fn="pcCancelMovementEdit">${cerrada ? 'Cerrar' : 'Cancelar'}</button>
        ${cerrada ? '' : `<button type="button" class="pcn-btn pcn-btn--primary" data-app-fn="pcSaveMovementEdit">${saveLabel}</button>`}
    </div>`;
}

function reposicionHTML(mov, cerrada) {
    return `<section class="pcn-editor" data-pcn-editor>
        <header class="pcn-head"><div class="pcn-head-main"><div class="pcn-title">Detalle de la reposición</div>${cerrada ? '<div class="pcn-sub">Periodo cerrado · solo lectura</div>' : ''}</div>${closeButtonHTML()}</header>
        <div class="pcn-body"><div class="pcn-form">
            <div class="pcn-grid">
                ${fieldHTML('pce-amount', 'Monto (RD$)', mov, { cerrada })}
                ${fieldHTML('pce-date', 'Fecha', mov, { cerrada })}
                ${fieldHTML('pce-desc', 'Nota', mov, { cerrada, span: 'pcn-c2' })}
            </div>
            ${footerHTML(mov, cerrada)}
        </div></div>
    </section>`;
}

/**
 * Lo que el editor está mostrando ahora: el estado derivado con sus avisos y si
 * «Más datos» y «Seguridad» están abiertos (en automático no guardan true/false).
 */
export function editorViewState(movement, { context = {}, ui = {}, showConfidence = false } = {}) {
    const mov = mergeDraft(movement, ui.draft);
    const review = movementReviewState(mov, context);
    const more = ui.more === null || ui.more === undefined ? review.issues.some((i) => i.code === 'client-rnc') : !!ui.more;
    const conf = showConfidence && mov.ocrConfidence && typeof mov.ocrConfidence === 'object';
    const hasConf = !!conf && Object.values(mov.ocrConfidence).some((v) => typeof v === 'number');
    const secOpen = ui.secOpen === null || ui.secOpen === undefined ? hasConf : !!ui.secOpen;
    return { mov, review, more, secOpen };
}

/**
 * @param {object} movement gasto o reposición guardados
 * @param {{cerrada?:boolean, context?:object, ui?:object, source?:object|null|undefined, showConfidence?:boolean, queue?:{pos:number,total:number}|null}} options
 *   queue: registros que piden atención; con más de uno se ofrece ir al anterior/siguiente
 *   source: undefined = cargando, null = no disponible, {url, mime, preview} = lista
 */
export function receiptEditorHTML(movement, { cerrada = false, context = {}, ui = {}, source, sourceError = null, showConfidence = false, queue = null, rescan = {} } = {}) {
    const view = { field: 'total', view: null, viewKey: null, split: null, more: null, itemsOpen: false, secOpen: null, draft: {}, ...ui };
    const mov = mergeDraft(movement, view.draft);
    if (mov.type !== 'gasto') return reposicionHTML(mov, cerrada);

    const review = movementReviewState(mov, context);
    const state = RECEIPT_STATES[review.key];
    const hasPhoto = !!(mov.hasReceipt || mov.receiptStatus);
    const issueCodes = new Set(review.issues.map((i) => i.code));
    const notes = receiptNotes(mov).concat(review.notes.filter((n) => n.code === 'no-ncf'));
    const backup = hasPhoto ? receiptBackupState(mov) : null;
    const moreOpen = view.more === null || view.more === undefined ? issueCodes.has('client-rnc') : !!view.more;
    const total = num(mov.total);
    const amountDiff = total !== null && num(mov.amount) !== null && Math.abs(num(mov.amount) - total) > 0.005;
    const conf = showConfidence && mov.ocrConfidence && typeof mov.ocrConfidence === 'object' ? mov.ocrConfidence : {};
    const low = (key) => typeof conf[key] === 'number' && conf[key] < 0.8;
    const warn = {
        total: issueCodes.has('total-mismatch') || issueCodes.has('missing-total'),
        subtotal: issueCodes.has('total-mismatch'),
        itbis: issueCodes.has('total-mismatch') || issueCodes.has('itbis-rate'),
        rncCliente: issueCodes.has('client-rnc'),
        rncEmisor: issueCodes.has('rnc-invalid'),
        ncf: issueCodes.has('ncf-format') || issueCodes.has('ncf-duplicate'),
        date: issueCodes.has('date-outside-period'),
        amount: amountDiff
    };
    const f = (id, label, opts = {}) => {
        const key = EDITOR_FIELDS[id].key;
        return fieldHTML(id, label, mov, { cerrada, warn: !!warn[key], low: low(key), ...opts });
    };
    const catOptions = EDITOR_CATEGORIES.includes(mov.category) || !mov.category ? EDITOR_CATEGORIES : [mov.category, ...EDITOR_CATEGORIES];
    const extraCount = ['descuento', 'propina', 'exento'].filter((k) => num(mov[k]) > 0).length
        + (mov.itbisIncluido === true ? 1 : 0) + (mov.notas ? 1 : 0) + (mov.rncCliente ? 1 : 0);

    return (renderReceiptEditorMainFields({
        mov, state, review, backup, queue, view, cerrada, source, sourceError, rescan, movement, notes, hasPhoto, f,
        amountDiff, catOptions, moreOpen, extraCount, warn
    }) +
        renderReceiptEditorDetailsAndActions(mov, view, showConfidence, cerrada, queue));
}

function renderReceiptEditorMainFields({
    mov, state, review, backup, queue, view, cerrada, source, sourceError = null, rescan, movement, notes, hasPhoto, f,
    amountDiff, catOptions, moreOpen, extraCount, warn
}) {
    const missingFiscal = [num(mov.total) === null && 'total', num(mov.subtotal) === null && 'subtotal', !String(mov.rncEmisor || '').trim() && 'RNC'].filter(Boolean);
    const honestStatus = !review.issues[0] && review.key === 'leida' && missingFiscal.length
        ? { color: '#f59e0b', text: `Falta: ${missingFiscal.join(', ')}` }
        : { color: state.color, text: review.issues[0]?.message || state.hint };
    const activeTab = (view.tab === 'extra' || view.tab === 'items') ? view.tab : 'main';
    const itemsList = Array.isArray(mov.items) ? mov.items : [];
    const itemsSum = itemsList.reduce((a, it) => a + (Number(it?.precio) || 0), 0);
    const itemsSubtotal = num(mov.subtotal);
    const itemsOk = itemsSubtotal !== null && Math.abs(itemsSum - itemsSubtotal) <= 1;
    const extraBadge = extraCount || warn.rncCliente
        ? ` <i class="pcn-badge${warn.rncCliente ? ' is-red' : ''}">${extraCount || '!'}</i>` : '';
    const itemsBadge = itemsList.length
        ? ` <i class="pcn-badge${itemsOk ? ' is-ok' : ' is-warn'}">${itemsList.length}</i>` : '';
    return `<section class="pcn-editor" data-pcn-editor>
        <header class="pcn-head">
            <div class="pcn-head-main">
                <div class="pcn-title">${esc(mov.paidTo || 'Nuevo gasto')}</div>
                <div class="pcn-sub" data-pcn-status><span class="pcn-dot" style="background:${honestStatus.color}"></span>${state.label} · ${esc(honestStatus.text)}</div>
                ${backup ? `<div class="pcn-sub" data-pcn-backup data-state="${backup.state}" title="${esc(backup.title)}">${backup.state === 'uploaded' ? '✓ Respaldado en la nube' : '⏳ Por subir · guardado en el teléfono'}</div>` : ''}
            </div>
            ${queueNavHTML(queue)}
            ${closeButtonHTML()}
        </header>
        <div class="pcn-body"${Number.isFinite(Number(view.split)) && view.split ? ` style="--pcn-split:${pct(view.split)}%"` : ''} data-ui-change="pcEditorTouch" data-ui-focusin="pcEditorFocusIn">
            ${viewerHTML(mov, { cerrada, ui: view, source, sourceError, rescan })}
            <div class="pcn-form">
                <div class="pcn-tabs" role="tablist" aria-label="Secciones de la factura">
                    <button type="button" class="pcn-tab" role="tab" data-app-fn="pcEditorTab" data-arg="main" aria-selected="${activeTab === 'main'}">Principal</button>
                    <button type="button" class="pcn-tab" role="tab" data-app-fn="pcEditorTab" data-arg="extra" aria-selected="${activeTab === 'extra'}">Adicional${extraBadge}</button>
                    <button type="button" class="pcn-tab" role="tab" data-app-fn="pcEditorTab" data-arg="items" aria-selected="${activeTab === 'items'}">Artículos${itemsBadge}</button>
                </div>
                <div class="pcn-tabpanel" role="tabpanel" data-pcn-tabpanel="main"${activeTab === 'main' ? '' : ' hidden'}>
                    ${datesNoticeHTML(movement, view.draft, cerrada)}
                    ${review.issues.map((i) => issueCardHTML(i, cerrada)).join('')}
                    ${notes.length ? `<div class="pcn-notes" data-pcn-notes>${notes.map((n) => `<div>${esc(n.message)}${n.hint ? ' ' + esc(n.hint) : ''}</div>`).join('')}</div>` : ''}
                    <input id="pce-receipt" type="checkbox" hidden ${hasPhoto ? 'checked' : ''}>
                    <div class="pcn-grid">
                        ${f('pce-tienda', 'Comercio', { span: 'pcn-c2' })}
                        ${f('pce-rnc', 'RNC del emisor', { mode: 'numeric' })}
                        ${f('pce-ncf', 'NCF')}
                        ${f('pce-date', 'Fecha de la factura')}
                        ${f('pce-subtotal', 'Subtotal')}
                        ${f('pce-itbis', 'ITBIS')}
                        ${f('pce-total', 'Total de la factura')}
                        <div class="pcn-field">
                            ${f('pce-amount', 'Descuenta de caja')}
                            ${amountDiff ? '<small class="pcn-hint" data-pcn-amount-diff>Distinto del total</small>' : ''}
                        </div>
                        <div class="pcn-field">
                            <label class="pcn-label" for="pce-cat">Categoría</label>
                            <select id="pce-cat" class="pcn-input" ${cerrada ? 'disabled' : ''}>${catOptions.map((c) => `<option ${mov.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
                        </div>
                        ${f('pce-desc', 'Descripción', { span: 'pcn-c2' })}
                    </div>
                </div>
                <div class="pcn-tabpanel" role="tabpanel" data-pcn-tabpanel="extra"${activeTab === 'extra' ? '' : ' hidden'}>
                    <div class="pcn-grid" data-pcn-more>
                        ${f('pce-cliente', 'Cliente', { span: 'pcn-c2' })}
                        ${f('pce-rnccli', 'RNC del cliente', { mode: 'numeric' })}
                        <label class="pcn-check"><input id="pce-itbisincl" type="checkbox" ${cerrada ? 'disabled' : ''} ${mov.itbisIncluido === true ? 'checked' : ''}> ITBIS incluido</label>
                        ${f('pce-descuento', 'Descuento')}
                        ${f('pce-propina', 'Propina')}
                        ${f('pce-exento', 'Exento')}
                        ${f('pce-fvenc', 'Vencimiento')}
                        <div class="pcn-field pcn-c3">
                            <label class="pcn-label" for="pce-notas">Notas</label>
                            <textarea id="pce-notas" class="pcn-input" rows="2" ${cerrada ? 'disabled' : ''}>${esc(mov.notas || '')}</textarea>
                        </div>
                    </div>
`;
}

function renderReceiptEditorDetailsAndActions(mov, view, showConfidence, cerrada, queue = null) {
    const activeTab = (view.tab === 'extra' || view.tab === 'items') ? view.tab : 'main';
    const items = Array.isArray(mov.items) ? mov.items : [];
    const sum = items.reduce((a, it) => a + (Number(it?.precio) || 0), 0);
    const subtotal = num(mov.subtotal);
    const ok = subtotal !== null && Math.abs(sum - subtotal) <= 1;
    const itemsBody = items.length
        ? `<div class="pcn-items-summary" data-pcn-items-status data-ok="${ok}">Suma ${rd(sum)} · ${ok ? 'cuadra con el subtotal' : 'no cuadra con el subtotal'}</div>
           <ul class="pcn-items pcn-items--tab">${items.map((it) => `<li><span>${esc(it?.cantidad ?? 1)}× ${esc(it?.descripcion || 'Artículo')}</span><b>${rd(it?.precio)}</b></li>`).join('')}</ul>`
        : '<div class="pcn-empty pcn-empty--tab">Sin artículos desglosados para esta factura.</div>';
    return `                    ${showConfidence ? confidenceHTML(mov, view) : ''}
                </div>
                <div class="pcn-tabpanel" role="tabpanel" data-pcn-tabpanel="items" data-pcn-items${activeTab === 'items' ? '' : ' hidden'}>
                    ${itemsBody}
                </div>
                ${footerHTML(mov, cerrada, queue)}
            </div>
        </div>
    </section>`;
}
