/**
 * Estado de pantalla del editor de factura (no se guarda): vista de la foto
 * (zoom y posición, que maneja PettyCashPhotoViewer), reparto foto/formulario,
 * secciones plegables, dato activo y lo escrito sin guardar.
 * Probado en js/tests/PettyCashEditorUi.test.js.
 */
import { EDITOR_FIELDS } from './PettyCashReceiptEditor.js';

export function defaultEditorUi() {
    return { field: 'total', tab: 'main', view: null, viewKey: null, split: null, more: null, itemsOpen: false, secOpen: null, draft: {} };
}

/**
 * @param {object} ui estado actual (no se muta)
 * @param {'tab'|'more'|'items'|'security'|'field'|'mark'} name
 * @param {*} [arg] dato activo para 'field' o pestaña para 'tab'
 * @param {{more?:boolean, secOpen?:boolean}} [shown] lo que se está viendo ahora (las secciones en automático no guardan true/false)
 */
export function editorUiAction(ui, name, arg, shown = {}) {
    const next = { ...ui };
    switch (name) {
        case 'tab': next.tab = (arg === 'extra' || arg === 'items') ? arg : 'main'; break;
        case 'items': next.itemsOpen = !ui.itemsOpen; if (next.itemsOpen) next.tab = 'items'; break;
        case 'more': next.more = !shown.more; if (next.more) next.tab = 'extra'; break;
        case 'security': next.secOpen = !shown.secOpen; break;
        case 'field': next.field = arg; next.mark = false; break;
        case 'mark': next.mark = !ui.mark; break;
        default: break;
    }
    return next;
}

/** Lo que hay escrito en el formulario, con las claves del gasto (sin hasReceipt). */
export function readEditorDraft(root = document) {
    const draft = {};
    for (const [id, def] of Object.entries(EDITOR_FIELDS)) {
        if (id === 'pce-receipt') continue;
        const el = root.getElementById ? root.getElementById(id) : root.querySelector(`#${id}`);
        if (!el) continue;
        if (def.type === 'checkbox') draft[def.key] = !!el.checked;
        else if (def.type === 'number') {
            const raw = String(el.value ?? '').trim();
            const n = Number(raw);
            draft[def.key] = raw === '' || !Number.isFinite(n) ? null : n;
        } else draft[def.key] = el.value;
    }
    // La fecha de la factura es la de emisión: escribirla actualiza las dos claves.
    if ('date' in draft) draft.fechaEmision = draft.date;
    return draft;
}

/** Huella de los avisos: el editor solo se vuelve a pintar si cambia el conjunto. */
export function draftSignature(issues = []) {
    return issues.map((i) => i.code).sort().join(',');
}

/**
 * En pantalla ancha y con el editor abierto, la pantalla ocupa lo que queda de
 * la ventana: así la lista y el detalle se desplazan cada uno por su lado.
 * En teléfono el editor es una hoja inferior y no hace falta altura fija.
 */
export function fitEditorScreen({ doc = document, win = window } = {}) {
    const el = doc.querySelector('[data-pcn-screen]');
    const unlock = () => {
        if (doc.documentElement?.style) doc.documentElement.style.overflow = '';
        if (doc.body?.style) doc.body.style.overflow = '';
        doc.querySelector('[data-pcn-deck]')?.removeAttribute?.('inert');
        doc.querySelector('.pcn-list-pane')?.removeAttribute?.('inert');
    };
    if (!el) { unlock(); return false; }
    const wide = typeof win.matchMedia === 'function' && win.matchMedia('(min-width: 960px)').matches;
    const side = doc.querySelector('[data-pcn-side]');
    if (side) {
        side.setAttribute('role', wide ? 'region' : 'dialog');
        if (wide) side.removeAttribute('aria-modal');
        else side.setAttribute('aria-modal', 'true');
    }
    if (!wide) {
        el.style.height = '';
        if (side) {
            if (doc.documentElement?.style) doc.documentElement.style.overflow = 'hidden';
            if (doc.body?.style) doc.body.style.overflow = 'hidden';
            doc.querySelector('[data-pcn-deck]')?.setAttribute?.('inert', '');
            doc.querySelector('.pcn-list-pane')?.setAttribute?.('inert', '');
        } else {
            unlock();
        }
        return false;
    }
    unlock();
    // Distancia al borde superior de la ventana cuando la página está arriba del todo.
    const top = el.getBoundingClientRect().top + (win.scrollY || 0);
    el.style.height = `${Math.max(460, Math.round(win.innerHeight - top - 12))}px`;
    return true;
}
