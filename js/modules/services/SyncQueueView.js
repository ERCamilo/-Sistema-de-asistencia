// El último envío confirmado no demuestra que la cola esté vacía.
export function queueStatus(summary, {online, signedIn, paused, verified, syncing}) {
    if (!summary) return {label:'Estado desconocido', detail:'No se pudo leer la cola local.', retry:false};
    const {pending, failed, unassigned, retryAt} = summary;
    const parts = [];
    if (pending) parts.push(pending === 1 ? '1 envío pendiente' : pending+' envíos pendientes');
    if (failed) parts.push(failed === 1 ? '1 envío fallido' : failed+' envíos fallidos');
    if (unassigned) parts.push(unassigned+' sin cuenta verificada');
    const ready = online && signedIn && verified && !paused;
    if (ready && retryAt > Date.now()) {
        parts.push('Reintento desde las '+new Date(retryAt).toLocaleTimeString('es-DO'));
    }
    const label = !online ? 'Sin conexión' : !signedIn ? 'Sin sesión'
        : paused ? 'Subida pausada' : !verified ? 'Cuenta sin verificar'
        : failed || unassigned ? 'Requiere revisión' : syncing ? 'Sincronizando'
        : pending ? 'Pendiente de envío' : 'Sin envíos pendientes';
    return {label, detail:parts.join(' · '), retry:ready && failed > 0 && !syncing};
}

let request = 0;
export async function refreshQueueView(store, context) {
    const container = document.querySelector('[data-sync-outbox]');
    if (!container) return;
    const id = ++request;
    const summary = await store.summary().catch(()=>null);
    if (id !== request || !container.isConnected) return;
    const state = context();
    const view = queueStatus(summary,state);
    const review = container.querySelector('[data-app-fn="syncCenterReviewLegacy"]');
    if (review) review.hidden = !(summary?.unassigned && state.online && state.signedIn
        && state.verified && !state.paused && !state.syncing);
    container.querySelector('strong').textContent = view.label;
    container.querySelector('[data-counts]').textContent = view.detail;
    container.querySelector('button').hidden = !view.retry;
}
