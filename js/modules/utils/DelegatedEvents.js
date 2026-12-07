/**
 * REQ-R2A-03. Map declarative UI actions to explicit callbacks.
 * Event names and callback keys are registered by application modules.
 */
const actionsByType = new Map(
    ['click', 'input', 'change', 'keydown', 'focusin'].map(type => [type, new Map()])
);

export function registerDelegatedActions(type, actions) {
    const registered = actionsByType.get(type);
    if (!registered) throw new TypeError(`Unsupported delegated event: ${type}`);

    for (const [action, handler] of Object.entries(actions)) {
        if (registered.has(action) || typeof handler !== 'function') {
            throw new TypeError(`Invalid or duplicate ${type} action: ${action}`);
        }
        registered.set(action, handler);
    }
}

export function withActionIndex(handler) {
    return element => {
        const raw = element.dataset.uiIndex;
        if (!/^\d+$/.test(raw ?? '')) return;
        const index = Number(raw);
        if (Number.isSafeInteger(index)) handler(element, index);
    };
}

export function withActionChoice(allowed, handler) {
    return (element, ...args) => {
        const choice = element.dataset.uiArg;
        if (allowed.includes(choice)) handler(element, choice, ...args);
    };
}

function dispatchAction(event) {
    const handlers = actionsByType.get(event.type);
    const attribute = `data-ui-${event.type}`;
    const selector = `[${attribute}]`;
    let element = event.target?.closest?.(selector);
    while (element) {
        const next = element.parentElement?.closest(selector);
        handlers.get(element.getAttribute(attribute))?.(element, event);
        if (event.cancelBubble) return;
        element = next;
    }
}

function preventSubmit(event) {
    if (event.target?.matches?.('form[data-prevent-submit]')) event.preventDefault();
}

function applyImageFallback(event) {
    const image = event.target;
    if (image?.tagName !== 'IMG') return;
    if (image.dataset.imgFallback === 'remove') image.remove();
    if (image.dataset.imgFallback === 'hide') image.style.display = 'none';
}

if (typeof document !== 'undefined') {
    for (const type of actionsByType.keys()) document.addEventListener(type, dispatchAction);
    document.addEventListener('submit', preventSubmit);
    document.addEventListener('error', applyImageFallback, true);
}
