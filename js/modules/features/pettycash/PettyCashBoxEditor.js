/**
 * Trazar, mover y redimensionar el recuadro de un dato sobre la foto con el
 * dedo o el ratón. Un solo escucha en el documento: el editor se vuelve a
 * pintar muchas veces y los elementos cambian. Mientras se arrastra solo se
 * mueve lo que se ve; el guardado ocurre al soltar (`onCommit(clave, recuadro)`).
 * Probado en js/tests/PettyCashBoxEditor.test.js.
 */
import { boxFromDrag, moveBox, resizeBox, isValidBox } from './PettyCashBoxMath.js';

const pct = (n) => `${+Number(n).toFixed(2)}%`;
const place = (el, [y0, x0, y1, x1]) => {
    el.style.left = pct(x0 / 10); el.style.top = pct(y0 / 10);
    el.style.width = pct((x1 - x0) / 10); el.style.height = pct((y1 - y0) / 10);
};
const readBox = (el) => {
    const n = (v) => Math.round(parseFloat(v) * 10);
    const live = [n(el.style.top), n(el.style.left), n(el.style.top) + n(el.style.height), n(el.style.left) + n(el.style.width)];
    if (isValidBox(live)) return live;
    const stored = String(el.closest('[data-pcn-stage]')?.dataset.box || '').split(',').map(Number);
    return isValidBox(stored) ? stored : null;
};

function beginBoxDrag(doc, stage, e) {
    const key = stage.dataset.key;
    const rect = stage.getBoundingClientRect();
    const handle = e.target.closest('[data-pcn-handle]');
    const box = e.target.closest('[data-pcn-box]');
    if (stage.dataset.edit === 'draw' && !box) {
        const draft = doc.createElement('div');
        draft.className = 'pcn-box pcn-box--draft';
        draft.setAttribute('data-pcn-draft', '');
        stage.appendChild(draft);
        return { mode: 'draw', stage, key, rect, start: { x: e.clientX, y: e.clientY }, draft, result: null };
    } else if (stage.dataset.edit === 'adjust' && box) {
        const from = readBox(box);
        if (!from) return null;
        return { mode: handle ? 'resize' : 'move', stage, key, rect, start: { x: e.clientX, y: e.clientY }, box, from, result: null };
    }
    return null;
}

function bindBoxEvents(doc, down, move, up) {
    doc.addEventListener('pointerdown', down);
    doc.addEventListener('pointermove', move);
    doc.addEventListener('pointerup', up);
    doc.addEventListener('pointercancel', up);
    return () => {
        doc.removeEventListener('pointerdown', down);
        doc.removeEventListener('pointermove', move);
        doc.removeEventListener('pointerup', up);
        doc.removeEventListener('pointercancel', up);
    };
}

export function attachBoxEditor({ doc = document, onCommit } = {}) {
    let drag = null;
    const touches = new Set();   // dedos apoyados sobre la foto: con dos es un pellizco, no un trazo

    // Descarta lo que se estaba trazando o moviendo, sin guardar.
    const abort = () => {
        if (!drag) return;
        if (drag.mode === 'draw') drag.draft.remove();
        else if (drag.from) place(drag.box, drag.from);
        drag = null;
    };

    const down = (e) => {
        const stage = e.target.closest?.('[data-pcn-stage]');
        if (stage) {
            touches.add(e.pointerId);
            if (touches.size > 1) { abort(); return; }
        }
        if (!stage || !stage.dataset.edit) return;
        drag = beginBoxDrag(doc, stage, e);
        if (!drag) return;
        if (e.cancelable) e.preventDefault();
        try { e.target.setPointerCapture?.(e.pointerId); } catch { /* sin captura: sigue por el documento */ }
    };

    const move = (e) => {
        if (!drag || touches.size > 1) return;
        const end = { x: e.clientX, y: e.clientY };
        if (drag.mode === 'draw') {
            const box = boxFromDrag(drag.start, end, drag.rect);
            drag.result = box;
            if (box) place(drag.draft, box);
        } else {
            const dx = end.x - drag.start.x;
            const dy = end.y - drag.start.y;
            const next = drag.mode === 'move' ? moveBox(drag.from, dx, dy, drag.rect) : resizeBox(drag.from, dx, dy, drag.rect);
            drag.result = next.every((v, i) => v === drag.from[i]) ? null : next;
            place(drag.box, next);
        }
    };

    const up = (e) => {
        touches.delete(e?.pointerId);
        if (!drag) return;
        const { mode, key, draft, result } = drag;
        drag = null;
        if (mode === 'draw') draft.remove();
        if (result) onCommit?.(key, result);
    };

    return bindBoxEvents(doc, down, move, up);
}
