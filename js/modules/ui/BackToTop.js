// Botón flotante "Ir arriba": oculto por defecto, se habilita con el ajuste
// `scrollTopButton` (Configuración → General).
export const BACK_TO_TOP_THRESHOLD = 400;

export function shouldShowBackToTop({ enabled, scrollY } = {}) {
    return enabled === true && scrollY > BACK_TO_TOP_THRESHOLD;
}

export function syncBackToTop(doc, { enabled, scrollY } = {}) {
    const btn = doc?.getElementById?.('backToTop');
    if (!btn) return;
    const visible = shouldShowBackToTop({ enabled, scrollY });
    btn.classList.toggle('visible', visible);
    const hidden = enabled !== true;
    if (btn.hidden !== hidden) btn.hidden = hidden;
    const tabIndex = visible ? 0 : -1;
    if (btn.tabIndex !== tabIndex) btn.tabIndex = tabIndex;
    const ariaHidden = String(!visible);
    if (btn.getAttribute('aria-hidden') !== ariaHidden) btn.setAttribute('aria-hidden', ariaHidden);
}

/** The daily list may scroll independently on larger viewports. */
export function getAttendanceScrollOffset(doc) {
    return Math.max(0, doc?.getElementById?.('day-view-list')?.scrollTop || 0);
}

export function scrollAttendanceToTop(doc, win, behavior = 'smooth') {
    const list = doc?.getElementById?.('day-view-list');
    if (list?.scrollTop) list.scrollTo({ top: 0, behavior });
    win.scrollTo({ top: 0, behavior });
}
