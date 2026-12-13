// Transición lateral (push) entre el hub y las subpantallas de Ajustes.
// Extraído de SettingsUI.js. Respeta prefers-reduced-motion.

const _PUSH_DURATION_MS = 280;
const _PUSH_EASING = 'cubic-bezier(0.2, 0, 0, 1)';
let _activePushCleanup = null;

export const SPLIT_LAYOUT_QUERY = '(min-width: 1024px)';

/** Escritorio ≥1024 px: lista de secciones a la izquierda y detalle a la derecha. */
export function isSplitLayout() {
    return Boolean(typeof window !== 'undefined' && window.matchMedia?.(SPLIT_LAYOUT_QUERY)?.matches);
}

export function prefersReducedMotion() {
    return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

export function cancelPushTransition() {
    if (typeof _activePushCleanup === 'function') {
        const fn = _activePushCleanup;
        _activePushCleanup = null;
        fn();
    }
}

function _stripGhostAttrs(root) {
    const ATTRS = ['id', 'for', 'name', 'data-settings-panel', 'data-settings-hub', 'data-history-layer', 'data-history-close', 'data-settings-action'];
    const queue = [root];
    while (queue.length) {
        const node = queue.shift();
        if (node?.removeAttribute) {
            for (const attr of ATTRS) node.removeAttribute(attr);
        }
        if (node?.children) queue.push(...node.children);
    }
}

function _resolveSurfaceBg(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
        const bg = typeof window !== 'undefined' && window.getComputedStyle?.(cur)?.backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return bg;
        cur = cur.parentElement;
    }
    return '#000000';
}

export function transitionSectionPush(tab, targetSection, direction, doc = document, { onSettled, syncSectionView } = {}) {
    cancelPushTransition();
    const screen = doc.getElementById('settings-screen');
    const tabBody = screen?.querySelector('[data-settings-tab-body]');
    const outgoingEl = direction === 'forward'
        ? screen?.querySelector(`[data-settings-hub="${tab}"]`)
        : [...(screen?.querySelectorAll('[data-settings-panel]') || [])].find(el => !el.hidden);

    const canAnimate = Boolean(
        !prefersReducedMotion()
        && !isSplitLayout()
        && tabBody
        && outgoingEl
        && !outgoingEl.hidden
        && typeof outgoingEl.animate === 'function'
        && (outgoingEl.getBoundingClientRect?.().height || 0) > 0
    );

    if (!canAnimate) {
        syncSectionView(tab, targetSection, doc);
        onSettled?.();
        return;
    }

    const outH = outgoingEl.getBoundingClientRect().height;
    const beforeTop = tabBody.getBoundingClientRect().top;
    if ((screen.getBoundingClientRect?.().top ?? 0) < 0) {
        screen.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    }
    const afterTop = tabBody.getBoundingClientRect().top;
    const offsetY = Math.min(0, beforeTop - afterTop);

    const isForward = direction === 'forward';
    const ghost = doc.createElement('div');
    ghost.className = `stg-push-ghost ${isForward ? 'is-under' : 'is-over'}`;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.top = `${offsetY}px`;
    const clone = outgoingEl.cloneNode(true);
    _stripGhostAttrs(clone);
    ghost.appendChild(clone);
    tabBody.appendChild(ghost);

    syncSectionView(tab, targetSection, doc);

    const incomingEl = isForward
        ? [...(screen?.querySelectorAll('[data-settings-panel]') || [])].find(el => el.dataset.settingsPanel === targetSection)
        : screen?.querySelector(`[data-settings-hub="${tab}"]`);

    if (!incomingEl || typeof incomingEl.animate !== 'function') {
        ghost.remove();
        onSettled?.();
        return;
    }

    const inH = incomingEl.getBoundingClientRect?.().height || 0;
    const visibleOutH = Math.max(0, outH + offsetY);
    const stageH = Math.ceil(Math.max(visibleOutH, inH));
    const surfaceBg = _resolveSurfaceBg(screen);

    tabBody.classList.add('is-pushing');
    if (stageH > 0) tabBody.style.minHeight = `${stageH}px`;
    incomingEl.classList.add('stg-push-active', isForward ? 'is-over' : 'is-under');

    if (isForward) {
        if (stageH > 0) incomingEl.style.minHeight = `${stageH}px`;
        incomingEl.style.background = surfaceBg;
    } else {
        ghost.style.minHeight = `${Math.ceil(Math.max(outH, stageH - offsetY))}px`;
        ghost.style.background = surfaceBg;
    }

    const ghostFrames = isForward
        ? [{ transform: 'translateX(0%)', opacity: 1 }, { transform: 'translateX(-26%)', opacity: 0.45 }]
        : [{ transform: 'translateX(0%)' }, { transform: 'translateX(100%)' }];
    const incomingFrames = isForward
        ? [{ transform: 'translateX(100%)' }, { transform: 'translateX(0%)' }]
        : [{ transform: 'translateX(-26%)', opacity: 0.45 }, { transform: 'translateX(0%)', opacity: 1 }];

    const timing = { duration: _PUSH_DURATION_MS, easing: _PUSH_EASING, fill: 'both' };
    const animGhost = ghost.animate(ghostFrames, timing);
    const animIncoming = incomingEl.animate(incomingFrames, timing);

    let cleaned = false;
    const cleanup = (fromCancel = false) => {
        if (cleaned) return;
        cleaned = true;
        if (_activePushCleanup === cleanup) _activePushCleanup = null;
        try { animGhost.cancel(); } catch (_) { /* ignore */ }
        try { animIncoming.cancel(); } catch (_) { /* ignore */ }
        ghost.remove();
        tabBody.classList.remove('is-pushing');
        tabBody.style.minHeight = '';
        incomingEl.classList.remove('stg-push-active', 'is-over', 'is-under');
        incomingEl.style.minHeight = '';
        incomingEl.style.background = '';
        if (!fromCancel) onSettled?.();
    };
    _activePushCleanup = cleanup;
    Promise.allSettled([animGhost.finished, animIncoming.finished]).then(() => cleanup(false));
}
