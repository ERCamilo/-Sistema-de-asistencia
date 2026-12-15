/**
 * Visor de la foto de la factura (pellizco, arrastre, rueda, doble toque) y
 * divisor entre la foto y el formulario.
 *
 * - Un solo grupo de escuchas en el documento: el editor se vuelve a pintar muchas
 *   veces y los elementos cambian. Cada vez que aparece una foto nueva
 *   (`[data-pcn-stage]` sin `data-vready`) se le aplica la vista guardada.
 * - La vista (`{s, x, y}`) vive en el estado de pantalla del editor: sobrevive a
 *   los repintados. Durante un gesto solo se mueve lo que se ve; se guarda al soltar.
 * - Al cambiar de dato (`data-key`) acerca al recuadro del nuevo; si el dato no
 *   tiene recuadro, deja la foto como está.
 * - Con el modo de marcar activo (`data-edit`) un dedo traza el recuadro (lo
 *   atiende PettyCashBoxEditor); dos dedos siempre hacen zoom.
 *
 * Probado en js/tests/PettyCashPhotoViewer.test.js.
 */
import {
    minScale, maxScale, clampView, zoomAt, pinchView, viewForBox, fitWidthView, fitAllView, zoomStep
} from './PettyCashViewerMath.js';

const TAP_MS = 320;
const TAP_SLOP = 28;
const MOVE_SLOP = 6;
const DOUBLE_TAP_SCALE = 2.6;
const SPLIT_MIN = 20;
const SPLIT_MAX = 75;
const IGNORE = 'button, a, input, label, select, textarea, [data-pcn-fbar], [data-pcn-zbar]';

const parseBox = (text) => {
    const box = String(text || '').split(',').map(Number);
    return box.length === 4 && box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) && box[0] < box[2] && box[1] < box[3] ? box : null;
};

class PhotoViewerController {
    constructor({ doc, win, getUi, setUi }) {
        Object.assign(this, { doc, win, getUi, setUi });
    }

    pointers = new Map();
    gesture = null;
    lastTap = null;
    splitDrag = null;
    observer = null;

    // Geometría y vista persistida de la foto.
    geometry = (stage) => {
        const winEl = stage?.closest?.('[data-pcn-win]');
        const img = stage?.querySelector?.('img');
        if (!winEl || !img) return null;
        const rect = winEl.getBoundingClientRect();
        const naturalW = img.naturalWidth;
        const naturalH = img.naturalHeight;
        if (!(rect.width > 0) || !(rect.height > 0) || !(naturalW > 0) || !(naturalH > 0)) return null;
        const size = { w: rect.width, h: rect.height };
        const content = { w: rect.width, h: rect.width * (naturalH / naturalW) };
        const limits = { min: minScale(size, content), max: maxScale({ winW: rect.width, naturalW, dpr: this.win.devicePixelRatio || 1 }) };
        return { winEl, rect, size, content, limits };
    };

    apply = (stage, view, geo) => {
        stage.__pcnView = view;
        stage.style.transform = `translate(${+view.x.toFixed(2)}px, ${+view.y.toFixed(2)}px) scale(${+view.s.toFixed(4)})`;
        stage.style.setProperty('--inv', String(+(1 / view.s).toFixed(4)));
        const label = stage.closest('.pcn-winwrap')?.querySelector('[data-pcn-zoom-pct]');
        if (label) label.textContent = `${Math.round(view.s * 100)} %`;
        return geo;
    };

    animateTo = (stage, from, to, geo) => {
        if (from) {
            this.apply(stage, from, geo);
            void stage.offsetWidth;   // fija el punto de partida antes de animar
        }
        stage.classList.add('is-anim');
        this.apply(stage, to, geo);
        setTimeout(() => stage.classList.remove('is-anim'), 280);
    };

    persist = (stage, view) => {
        this.setUi?.({ view: { s: view.s, x: view.x, y: view.y }, viewKey: stage.dataset.key || null });
    };

    currentView = (stage, geo) => {
        const ui = this.getUi?.() || {};
        return stage.__pcnView || (ui.view ? clampView(ui.view, geo.size, geo.content, geo.limits) : fitWidthView());
    };

    sync = (stage) => {
        if (!stage) return;
        if (!stage.hasAttribute('data-vready')) stage.setAttribute('data-vready', '');
        const geo = this.geometry(stage);
        if (!geo) return;   // la imagen aún no cargó: se vuelve a intentar en `load`
        const ui = this.getUi?.() || {};
        const key = stage.dataset.key || null;
        const box = parseBox(stage.dataset.box);
        const stored = ui.view ? clampView(ui.view, geo.size, geo.content, geo.limits) : null;
        if (stored && ui.viewKey === key) { this.apply(stage, stored, geo); return; }
        if (box) {
            const target = viewForBox(box, geo.size, geo.content, geo.limits);
            if (stored) this.animateTo(stage, stored, target, geo); else this.apply(stage, target, geo);
            this.persist(stage, target);
            return;
        }
        const view = stored || fitWidthView();
        this.apply(stage, view, geo);
        this.persist(stage, view);
    };

    syncAll = () => {
        this.doc.querySelectorAll('[data-pcn-stage]').forEach((stage) => this.sync(stage));
    };

    command = (name) => {
        const stage = this.doc.querySelector('[data-pcn-stage]');
        const geo = this.geometry(stage);
        if (!stage || !geo) return;
        const from = this.currentView(stage, geo);
        const centre = { x: geo.size.w / 2, y: geo.size.h / 2 };
        let to = from;
        if (name === 'in') to = zoomStep(from, 1, centre, geo.size, geo.content, geo.limits);
        else if (name === 'out') to = zoomStep(from, -1, centre, geo.size, geo.content, geo.limits);
        else if (name === 'all') to = fitAllView(geo.size, geo.content, geo.limits);
        else if (name === 'fit') to = fitWidthView();
        else if (name === 'box') {
            const box = parseBox(stage.dataset.box);
            to = box ? viewForBox(box, geo.size, geo.content, geo.limits) : fitWidthView();
        } else return;
        to = clampView(to, geo.size, geo.content, geo.limits);
        this.animateTo(stage, null, to, geo);
        this.persist(stage, to);
    };

    point = (e) => ({ x: e.clientX, y: e.clientY });

    local = (geo, p) => ({ x: p.x - geo.rect.left, y: p.y - geo.rect.top });

    // Gestos de uno o dos dedos.
    beginPan = (stage, geo, id) => {
        const p = this.pointers.get(id);
        this.gesture = { kind: 'pan', stage, geo, id, from: p, start: this.currentView(stage, geo), moved: false };
    };

    beginPinch = (stage, geo) => {
        const [a, b] = [...this.pointers.values()];
        this.gesture = { kind: 'pinch', stage, geo, from: [{ ...a }, { ...b }], start: this.currentView(stage, geo), moved: true };
    };

    onDown = (e) => {
        const split = e.target.closest?.('[data-pcn-split]');
        if (split) { this.startSplit(e, split); return; }
        const winEl = e.target.closest?.('[data-pcn-win]');
        if (!winEl || e.target.closest?.(IGNORE)) return;
        const stage = winEl.querySelector('[data-pcn-stage]');
        const geo = this.geometry(stage);
        if (!stage || !geo) return;
        this.pointers.set(e.pointerId, this.point(e));
        try { winEl.setPointerCapture?.(e.pointerId); } catch { /* sin captura: sigue por el documento */ }
        if (this.pointers.size >= 2) { this.beginPinch(stage, geo); this.lastTap = null; return; }
        if (stage.dataset.edit) { this.gesture = { kind: 'edit', stage, geo, id: e.pointerId, from: this.point(e), moved: false }; return; }
        this.beginPan(stage, geo, e.pointerId);
    };

    onMove = (e) => {
        if (this.splitDrag) { this.moveSplit(e); return; }
        if (!this.pointers.has(e.pointerId)) return;
        this.pointers.set(e.pointerId, this.point(e));
        if (!this.gesture) return;
        const { stage, geo } = this.gesture;
        if (this.gesture.kind === 'pinch' && this.pointers.size >= 2) {
            const [a, b] = [...this.pointers.values()];
            const from = this.gesture.from.map((p) => this.local(geo, p));
            const view = pinchView(this.gesture.start, from, [this.local(geo, a), this.local(geo, b)], geo.size, geo.content, geo.limits);
            this.apply(stage, view, geo);
            return;
        }
        if (this.gesture.kind === 'pan' && e.pointerId === this.gesture.id) {
            const dx = e.clientX - this.gesture.from.x;
            const dy = e.clientY - this.gesture.from.y;
            if (!this.gesture.moved && Math.hypot(dx, dy) < MOVE_SLOP) return;
            this.gesture.moved = true;
            this.apply(stage, clampView({ s: this.gesture.start.s, x: this.gesture.start.x + dx, y: this.gesture.start.y + dy }, geo.size, geo.content, geo.limits), geo);
        } else if (this.gesture.kind === 'edit' && Math.hypot(e.clientX - this.gesture.from.x, e.clientY - this.gesture.from.y) >= MOVE_SLOP) {
            this.gesture.moved = true;
        }
    };

    onUp = (e) => {
        if (this.splitDrag) { this.endSplit(); return; }
        if (!this.pointers.has(e.pointerId)) return;
        const wasGesture = this.gesture;
        this.pointers.delete(e.pointerId);
        if (!wasGesture) return;
        const { stage, geo } = wasGesture;
        const view = stage.__pcnView;
        if (wasGesture.kind === 'pinch') {
            if (view) this.persist(stage, view);
            // Si queda un dedo, sigue arrastrando desde donde está.
            if (this.pointers.size === 1 && !stage.dataset.edit) this.beginPan(stage, geo, [...this.pointers.keys()][0]);
            else this.gesture = null;
            return;
        }
        this.gesture = null;
        if (wasGesture.moved) { if (view && wasGesture.kind === 'pan') this.persist(stage, view); return; }
        if (wasGesture.kind !== 'pan') return;
        // Toque sin arrastrar: ¿doble toque?
        const now = Date.now();
        const here = this.point(e);
        if (this.lastTap && now - this.lastTap.t <= TAP_MS && Math.hypot(here.x - this.lastTap.x, here.y - this.lastTap.y) <= TAP_SLOP) {
            this.lastTap = null;
            const from = this.currentView(stage, geo);
            const to = from.s > 1.5 ? fitWidthView() : zoomAt(from, DOUBLE_TAP_SCALE / from.s, this.local(geo, here), geo.size, geo.content, geo.limits);
            this.animateTo(stage, null, clampView(to, geo.size, geo.content, geo.limits), geo);
            this.persist(stage, stage.__pcnView);
        } else {
            this.lastTap = { t: now, x: here.x, y: here.y };
        }
    };

    onCancel = (e) => {
        if (this.splitDrag) { this.endSplit(); return; }
        this.pointers.delete(e.pointerId);
        if (this.gesture && this.pointers.size === 0) {
            const { stage } = this.gesture;
            if (stage.__pcnView) this.persist(stage, stage.__pcnView);
            this.gesture = null;
        }
    };

    onWheel = (e) => {
        const winEl = e.target.closest?.('[data-pcn-win]');
        const stage = winEl?.querySelector('[data-pcn-stage]');
        const geo = this.geometry(stage);
        if (!stage || !geo) return;
        if (e.cancelable) e.preventDefault();
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
        const view = zoomAt(this.currentView(stage, geo), factor, this.local(geo, this.point(e)), geo.size, geo.content, geo.limits);
        this.apply(stage, view, geo);
        this.persist(stage, view);
    };

    onClick = (e) => {
        const button = e.target.closest?.('[data-pcn-zoom]');
        if (!button) return;
        this.command(button.getAttribute('data-pcn-zoom'));
    };

    onLoad = (e) => {
        const img = e.target;
        if (!img?.matches?.('.pcn-img')) return;
        const stage = img.closest('[data-pcn-stage]');
        if (stage) this.sync(stage);
    };

    // Divisor ajustable entre fotografía y formulario.
    startSplit = (e, handle) => {
        const body = handle.closest('.pcn-body');
        if (!body) return;
        if (e.cancelable) e.preventDefault();
        try { handle.setPointerCapture?.(e.pointerId); } catch { /* noop */ }
        this.splitDrag = { body, rect: body.getBoundingClientRect(), pct: null };
    };

    moveSplit = (e) => {
        const { body, rect } = this.splitDrag;
        if (!(rect.height > 0)) return;
        const pct = Math.round(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, ((e.clientY - rect.top) / rect.height) * 100)));
        this.splitDrag.pct = pct;
        this.paintSplit(body, pct);
    };

    paintSplit = (body, pct) => {
        body.style.setProperty('--pcn-split', `${pct}%`);
        body.querySelector('[data-pcn-split]')?.setAttribute('aria-valuenow', String(pct));
    };

    onSplitKey = (event) => {
        const handle = event.target.closest?.('[data-pcn-split]');
        if (!handle) return;
        const body = handle.closest('.pcn-body');
        if (!body) return;
        const current = Number(this.getUi?.()?.split) || 54;
        const next = { ArrowDown: current + 5, ArrowUp: current - 5, Home: SPLIT_MIN, End: SPLIT_MAX }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const pct = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, next));
        this.paintSplit(body, pct);
        this.setUi?.({ split: pct });
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(this.syncAll); else this.syncAll();
    };

    endSplit = () => {
        const { pct } = this.splitDrag;
        this.splitDrag = null;
        if (pct !== null) this.setUi?.({ split: pct });
        // La ventana cambió de tamaño: la foto se acomoda a sus nuevos límites.
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(this.syncAll); else this.syncAll();
    };

    // Solo rehidratar si cambia el dato de origen o DOMDiff retira el estilo.
    // Durante un arrastre, el editor de recuadros conserva sus coordenadas temporales.
    syncBoxGeometry = (stage) => {
        const el = stage.querySelector('[data-pcn-box]');
        const box = parseBox(stage.dataset.box);
        if (!el || !box) return;
        const key = box.join(',');
        if (el.__pcnBoxKey === key && el.style.left && el.style.top && el.style.width && el.style.height) return;
        const [y0, x0, y1, x1] = box;
        const pct = n => `${+(n / 10).toFixed(2)}%`;
        Object.assign(el.style, { left: pct(x0), top: pct(y0), width: pct(x1 - x0), height: pct(y1 - y0) });
        el.__pcnBoxKey = key;
    };

    syncSplitGeometry = () => {
        this.doc.querySelectorAll('[data-pcn-split-value]').forEach(body => {
            const raw = Number(body.dataset.pcnSplitValue);
            if (!Number.isFinite(raw)) return;
            const pct = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, raw));
            if (body.__pcnSplitValue === pct && body.style.getPropertyValue('--pcn-split')) return;
            body.__pcnSplitValue = pct;
            this.paintSplit(body, pct);
        });
    };

    // DOMDiff puede retirar los atributos dinámicos durante el repintado.
    needsSync = (stage) => !stage.hasAttribute('data-vready') || !stage.style.transform;

    syncPending = () => {
        this.syncSplitGeometry();
        this.doc.querySelectorAll('[data-pcn-stage]').forEach(stage => {
            this.syncBoxGeometry(stage);
            if (this.needsSync(stage)) this.sync(stage);
        });
    };

    attach() {
        this.doc.addEventListener('pointerdown', this.onDown);
        this.doc.addEventListener('pointermove', this.onMove);
        this.doc.addEventListener('pointerup', this.onUp);
        this.doc.addEventListener('pointercancel', this.onCancel);
        this.doc.addEventListener('wheel', this.onWheel, { passive: false });
        this.doc.addEventListener('click', this.onClick);
        this.doc.addEventListener('keydown', this.onSplitKey);
        this.doc.addEventListener('load', this.onLoad, true);
        this.win.addEventListener?.('resize', this.syncAll);
        if (typeof MutationObserver === 'function' && this.doc.body) {
            this.observer = new MutationObserver(this.syncPending);
            this.observer.observe(this.doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'data-vready', 'data-key', 'data-box', 'data-pcn-split-value'] });
        }
        this.syncPending();
        return { sync: this.sync, command: this.command, detach: () => this.detach() };
    }

    detach() {
        this.doc.removeEventListener('pointerdown', this.onDown);
        this.doc.removeEventListener('pointermove', this.onMove);
        this.doc.removeEventListener('pointerup', this.onUp);
        this.doc.removeEventListener('pointercancel', this.onCancel);
        this.doc.removeEventListener('wheel', this.onWheel, { passive: false });
        this.doc.removeEventListener('click', this.onClick);
        this.doc.removeEventListener('keydown', this.onSplitKey);
        this.doc.removeEventListener('load', this.onLoad, true);
        this.win.removeEventListener?.('resize', this.syncAll);
        this.observer?.disconnect();
        this.pointers.clear();
        this.gesture = null;
    }
}

export function attachPhotoViewer({ doc = document, win = (typeof window !== 'undefined' ? window : {}), getUi, setUi } = {}) {
    return new PhotoViewerController({ doc, win, getUi, setUi }).attach();
}
