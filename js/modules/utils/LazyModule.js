import { html } from './SafeHtml.js';
import { registerDelegatedActions } from './DelegatedEvents.js';

// REQ-R4B-01: each call-site supplies a stable loader with a literal import.
const modules = new Map();

export function createLazyModule(loader) {
    return {
        load() {
            const existing = modules.get(loader);
            if (existing) return existing.promise;
            const entry = {};
            entry.promise = Promise.resolve().then(loader).then(module => {
                entry.module = module;
                return module;
            }, error => {
                modules.delete(loader);
                throw error;
            });
            modules.set(loader, entry);
            return entry.promise;
        },
        peek() {
            return modules.get(loader)?.module;
        }
    };
}

function needsNewDocument(error) {
    return error instanceof SyntaxError || error instanceof TypeError &&
        /dynamically imported module|module script|error loading dynamically imported/i.test(error.message);
}

export function renderLazyStatus({ title, failed = false, retry, reloadRequired = false }) {
    const button = failed && retry
        ? html`<button type="button" class="btn btn-secondary lazy-module-retry" data-ui-click="${retry}">${reloadRequired ? 'Recargar y reintentar' : 'Reintentar'}</button>`
        : '';
    return html`<div role="status" aria-live="polite">
        <p>${failed ? 'No se pudo abrir ' : 'Cargando '}${title}${failed ? '.' : '…'}</p>
        ${button}
    </div>`;
}

export async function openLazyModule(lazy, open, title) {
    let module;
    try {
        module = await lazy.load();
    } catch (error) {
        console.warn('No se pudo cargar ' + title, error);
        const next = needsNewDocument(error)
            ? 'Recarga la aplicación y vuelve a abrirlo.'
            : 'Intenta abrirlo nuevamente.';
        globalThis.showNotification?.('No se pudo cargar ' + title + '. ' + next, 'error');
        return undefined;
    }
    return open(module);
}

// REQ-R4C-01: keep synchronous renderers compatible with a deferred module.
export function createLazyView({ lazy, view, rerender, title, retry, reload = () => globalThis.location.reload() }) {
    let phase = 'idle';
    let reloadRequired = false;
    function request() {
        phase = 'pending';
        lazy.load().then(() => {
            phase = 'ready';
            rerender();
        }, error => {
            phase = 'failed';
            // Chromium retains failed module URLs for the lifetime of the document.
            reloadRequired = needsNewDocument(error);
            console.warn('No se pudo cargar ' + title, error);
            rerender();
        });
    }
    registerDelegatedActions('click', { [retry]: () => {
        if (phase === 'failed') {
            if (reloadRequired) return reload();
            request();
            rerender();
        }
    } });
    return (...args) => {
        const module = lazy.peek();
        if (module) return view(module, ...args);
        if (phase === 'idle') request();
        return String(renderLazyStatus({ title, failed: phase === 'failed', retry, reloadRequired }));
    };
}
