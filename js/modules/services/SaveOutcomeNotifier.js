/**
 * 💬 SaveOutcomeNotifier.js
 *
 * Hace HONESTO el toast de "guardado" SIN sacrificar feedback inmediato.
 *
 * Diseño en DOS FASES (un solo toast que se actualiza):
 *   1. Al confirmar el guardado LOCAL (instantáneo) → toast verde inmediato:
 *      "✅ {acción} · en este equipo (subiendo a la nube…)"
 *   2. Cuando la nube responde (el mirror tarda ~2s por su debounce):
 *      - OK     → el MISMO toast se actualiza: "✅ {acción} · guardado en la nube"
 *      - falla  → se vuelve AMARILLO: "⚠️ {acción} · solo en este equipo"
 *      - nunca responde (timeout) → amarillo también.
 *
 * Si no hay cuenta conectada, el verde "en este equipo" es final (no se
 * promete nube). Si ni lo local se guardó → ROJO inmediato.
 *
 * En ráfagas (marcar varios empleados seguidos) cada acción emite su toast
 * provisional al instante — el feedback nunca se pierde ni se retrasa — y la
 * confirmación de nube llega una sola vez al final.
 *
 * `decideSaveOutcome` es pura. `createSaveOutcomeNotifier` es la máquina de
 * estados (inyectable para test): emite {level, message, kind} donde kind es
 * 'provisional' | 'confirm' | 'final'. El singleton de abajo la cablea a la
 * UI real actualizando el MISMO toast (Notification.update).
 */

import { ownerStamp } from './OutboxOwner.js';
import { Notification as NotificationSystem } from '../components/Notification.js';

/**
 * Núcleo puro: dado el resultado FINAL, decide color y mensaje.
 * @param {{localOk:boolean, cloudConnected:boolean, cloudOk:boolean|null, label?:string|null}} p
 * @returns {{level:'success'|'warning'|'error', message:string}}
 */
export function decideSaveOutcome({ localOk, cloudConnected, cloudOk, label }) {
    // `label` opcional = nombre de la acción ("Adelanto guardado",
    // "Configuración guardada"). Si viene, se conserva en el mensaje para no
    // perder contexto; si no, mensaje genérico.
    const L = (typeof label === 'string' && label.trim()) ? label.trim() : null;

    // Nota: el componente Notification ya pinta un ícono según el tipo
    // (check/alert/x), así que NO repetimos el emoji en el texto.
    if (localOk !== true) {
        return {
            level: 'error',
            message: L
                ? `No se pudo guardar: ${L}`
                : 'No se pudo guardar. Revisa el almacenamiento de tu dispositivo.'
        };
    }
    if (cloudConnected !== true) {
        // Sin cuenta conectada: el guardado local es el modo esperado. No
        // prometemos la nube para no mentir.
        return {
            level: 'success',
            message: L ? `${L} · en este equipo` : 'Guardado en este equipo'
        };
    }
    if (cloudOk === true) {
        return {
            level: 'success',
            message: L ? `${L} · guardado en la nube` : 'Guardado en este equipo y en la nube'
        };
    }
    return {
        level: 'warning',
        message: L
            ? `${L} · solo en este equipo (aún no en la nube)`
            : 'Guardado solo en este equipo (aún no en la nube)'
    };
}

/** Mensaje de la fase 1 (local OK, nube en camino). */
function provisionalMessage(label) {
    const L = (typeof label === 'string' && label.trim()) ? label.trim() : null;
    return L
        ? `${L} · en este equipo (subiendo a la nube…)`
        : 'Guardado en este equipo (subiendo a la nube…)';
}

/**
 * Máquina de estados de dos fases.
 *
 * @param {{
 *   notify: (o:{level:string,message:string,kind:'provisional'|'confirm'|'final'}) => void,
 *   setTimer: (fn:Function, ms:number) => any,
 *   clearTimer: (handle:any) => void,
 *   cloudTimeoutMs?: number
 * }} deps
 *   cloudTimeoutMs por defecto 12s: el mirror tiene debounce de 2s que se
 *   REINICIA con cada guardado, así que en ráfagas la confirmación llega ~2-3s
 *   después de la última acción. 12s da margen sin dejar el provisional
 *   colgado para siempre cuando la nube no responde (p. ej. offline con el
 *   SDK bufferizando).
 */
export function retryFeedback(report) {
    if (!report?.verified) return {complete:false,message:'No se pudo verificar el resultado del reintento. Revisa Sincronización.'};
    const {confirmed,pending,failed,unassigned} = report;
    const {cash=0,replicas=0,receipts=0} = report.channels || {};
    const complete = confirmed+cash+replicas+receipts > 0 && pending === 0 && failed === 0 && unassigned === 0;
    const message = 'Cola principal · Confirmados: '+confirmed+
        (report.channels ? ' · Caja: '+cash+' · Réplicas: '+replicas+' · Comprobantes: '+receipts : '')+
        ' · Todas las colas · Pendientes: '+pending+
        ' · Fallidos: '+failed+' · Sin cuenta verificada: '+unassigned;
    return {complete,message};
}

export function createSaveOutcomeNotifier({ notify, setTimer, clearTimer, cloudTimeoutMs = 12000 }) {
    let current = null;
    let view = 0;
    let retryView = 0;
    let retryToken = 0;
    // El ID cambia con cada revisión de una acción. Los acuses pueden llegar
    // antes de que se complete el guardado local y deben esperar esa barrera.
    function settleReceipt() {
        if (!pending || !current || !current.valid()) return;
        if (current.failed) _resolveCloud(false);
        else if (current.required.size === 0) _resolveCloud(true);
    }
    let pending = false;       // ¿hay un guardado anunciado esperando la nube?
    let timerHandle = null;
    let pendingLabel = null;   // etiqueta de la acción en espera (la última de la ráfaga)
    let retryHandler = null;   // U12: inyectado por el dueño del outbox (PersistenceService)

    // Judgment Day #4: un retry manual (recordRetryStarted) y un guardado
    // ordinario nuevo (recordSaveStarted/recordLocalResult) compartían el
    // MISMO pending/timerHandle/pendingLabel. Si el usuario reintentaba un
    // fallo y, ANTES de que resolviera, hacía OTRO guardado, ese guardado
    // nuevo pisaba pendingLabel y el timer del retry — cuando el resultado
    // del retry finalmente llegaba, el toast lo atribuía (con el label
    // equivocado) al guardado nuevo, que en realidad seguía sin confirmar.
    // Se separa en su propio estado, ajeno al ciclo del guardado ordinario.
    let retryPending = false;
    let retryTimerHandle = null;

    function _clearTimer() {
        if (timerHandle != null) { clearTimer(timerHandle); timerHandle = null; }
    }

    function _clearRetryTimer() {
        if (retryTimerHandle != null) { clearTimer(retryTimerHandle); retryTimerHandle = null; }
    }

    function _resolveCloud(cloudOk, timeout = false) {
        _clearTimer();
        pending = false;
        const label = pendingLabel;
        pendingLabel = null;
        const outcome = decideSaveOutcome({ localOk: true, cloudConnected: true, cloudOk, label });
        if (current?.cleanupPending) outcome.message = 'La nube confirmó el movimiento. Falta cerrar el envío en este dispositivo.';
        if (timeout) outcome.message = 'Guardado en este equipo. Aún no se recibió confirmación de la nube.';
        const cash = current?.cash;
        current = null;
        // U12: el botón "Reintentar" sólo tiene sentido en un fallo de nube
        // (level 'warning' — local ya está a salvo) y sólo si alguien inyectó
        // un handler (PettyCash, p. ej., tiene su propia recuperación y no
        // setea uno — sin retry, sin botón).
        const retry = (!cash && !cloudOk && typeof retryHandler === 'function') ? retryHandler : null;
        notify({ ...outcome, kind: cloudOk ? 'confirm' : 'final', retry });
    }

    /**
     * Resuelve el ciclo del RETRY, aislado del guardado ordinario. Sin label
     * propio a propósito: MainSyncStore.flush() drena TODA la cola pendiente,
     * no una sola entrada puntual, así que no hay una acción específica que
     * nombrar — mismo comportamiento genérico que ya tenía el retry antes de
     * este fix (recordRetryStarted nunca seteó pendingLabel).
     */
    function _resolveRetry(cloudOk, message) {
        _clearRetryTimer();
        retryPending = false;
        const outcome = decideSaveOutcome({ localOk: true, cloudConnected: true, cloudOk, label: null });
        const retry = (!cloudOk && typeof retryHandler === 'function') ? retryHandler : null;
        if (message) outcome.message = message;
        notify({ ...outcome, kind: cloudOk ? 'confirm' : 'final', retry, staleRetry:retryView !== view });
    }

    return {
        trackSave({ownerUid, required, valid, cash = false, started}) {
            if (started !== undefined && started !== view) return null;
            // El aviso nunca debe impedir la persistencia al faltar Web Crypto.
            let id;
            try {
                id = globalThis.crypto.randomUUID?.() ||
                    Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4))).join('-');
            } catch { return null; }
            current = {id,ownerUid,required:new Set(required),valid,cash,failed:false};
            pending = false;
            return id;
        },
        finishRetry(token, report) {
            if (!retryPending || token !== retryToken) return;
            const {complete,message} = retryFeedback(report);
            _resolveRetry(complete,message);
        },
        /**
         * Fase 0 — reconocimiento INSTANTÁNEO. Llamar en el momento de la
         * acción del usuario (antes del debounce y de la escritura local, que
         * puede tardar ~1s con estados grandes). Muestra "guardando…" — honesto
         * porque describe un proceso en curso, no un resultado.
         * @param {{label?:string}} p
         */
        recordSaveStarted({ label = null } = {}) {
            view++;
            current = null;
            // A cloud response from an earlier save cannot confirm this local write.
            pending = false;
            pendingLabel = (typeof label === 'string') ? label : null;
            // Timer de seguridad desde el inicio: si NADA responde (ni el
            // local), el spinner no se queda colgado para siempre.
            _clearTimer();
            timerHandle = setTimer(() => {
                // No local result arrived: do not claim the data is safe here.
                _clearTimer();
                pending = false;
                pendingLabel = null;
                notify({ level: 'warning', kind: 'final', message: 'No se pudo confirmar el guardado. Revisa el almacenamiento antes de cerrar la aplicación.' });
            }, cloudTimeoutMs);
            const L = pendingLabel;
            notify({
                level: 'info',
                kind: 'start',
                message: L ? `Guardando — ${L}…` : 'Guardando…'
            });
            return view;
        },

        /**
         * Reporta el resultado del guardado local (fase 1 — siempre inmediata).
         * @param {{localOk:boolean, cloudExpected:boolean, label?:string}} p
         *   cloudExpected = ¿se intentó (o intentará) escribir a la nube?
         *   (false si no hay sesión, está pausado, es localOnly, o hay
         *   conflicto saliente pendiente de revisión del usuario).
         */
        recordLocalResult({ localOk, cloudExpected, label = null, receiptId, started, queuedOffline }) {
            if (started !== undefined && started !== view) return;
            if (receiptId && receiptId !== current?.id) return;
            if (!receiptId) current = null;
            view++;
            if (localOk && queuedOffline !== undefined && (!cloudExpected || !queuedOffline)) {
                _clearTimer();
                pending = false;
                current = null;
                notify({kind:'final',level:'warning',message:queuedOffline
                    ? 'Guardado en este equipo · pendiente de envío.'
                    : 'Guardado en este equipo. No se pudo asegurar el envío. Revisa Sincronización.'});
                return;
            }
            const l = (typeof label === 'string') ? label : null;

            if (localOk !== true) {
                current = null;
                _clearTimer();
                pending = false;
                pendingLabel = null;
                notify({ ...decideSaveOutcome({ localOk: false, cloudConnected: !!cloudExpected, cloudOk: null, label: l }), kind: 'final' });
                return;
            }
            if (!cloudExpected) {
                current = null;
                _clearTimer();
                pending = false;
                pendingLabel = null;
                notify({ ...decideSaveOutcome({ localOk: true, cloudConnected: false, cloudOk: null, label: l }), kind: 'final' });
                return;
            }
            // Local OK + nube en camino: feedback INMEDIATO (provisional) y a
            // esperar la confirmación. En ráfagas, cada acción re-emite su
            // provisional y re-arma el timeout; la nube confirma una vez al final.
            pendingLabel = l;
            pending = true;
            _clearTimer();
            timerHandle = setTimer(() => { _resolveCloud(false, true); }, cloudTimeoutMs);
            notify({ level: 'success', message: provisionalMessage(l), kind: 'provisional' });
            settleReceipt();
        },

        // Una respuesta individual jamás termina un reintento de toda la cola.
        recordCloudResult(ok, entry) {
            if (current) {
                if (!entry || entry.receiptId !== current.id || entry.ownerUid !== current.ownerUid
                    || !current.valid()) return;
                const part = current.cash ? (entry.part || 'cash')
                    : entry.kind === 'loanLedger' ? 'loanLedger:'+entry.ledger.id
                    : entry.kind === 'daily' ? 'daily:'+entry.dateKey : entry.kind;
                if (!current.required.delete(part)) return;
                if (entry.cleanupPending) current.cleanupPending = true;
                if (ok !== true) current.failed = true;
                settleReceipt();
                return;
            }
            // Adaptadores sin identidad de cuenta. En SA, un acuse sin ID
            // nunca certifica una escritura ni un reintento.
            if (entry || (ok && 'ownerUid' in ownerStamp())) return;
            if (retryPending) { _resolveRetry(ok === true); return; }
            if (!pending) return;
            _resolveCloud(ok === true);
        },

        /**
         * U12: registra (o limpia con null) la función a invocar cuando el
         * usuario toque "Reintentar" en un toast de fallo de nube. Sólo el
         * dueño del outbox (PersistenceService, vía drainMainSyncOutbox)
         * debe setearlo — otros callers de este mismo singleton (PettyCash)
         * simplemente no llaman este método, y sus fallos no llevan botón.
         * @param {(() => void)|null} fn
         */
        setCloudRetryHandler(fn) {
            retryHandler = (typeof fn === 'function') ? fn : null;
            if (!retryHandler) {
                _clearRetryTimer();
                retryPending = false;
            }
        },

        /**
         * U12: arranca el ciclo de un reintento MANUAL, en SU PROPIO estado
         * (retryPending/retryTimerHandle — Judgment Day #4), separado del
         * guardado ordinario. Sin esto, recordCloudResult (llamado por el
         * drenado del retry) se ignoraría — el flag ya se había resuelto a
         * false con el fallo original. No cambia el toast visible: el de
         * fallo (con su botón) sigue mostrándose hasta que este segundo
         * ciclo resuelva.
         *
         * Guard contra doble click: si ya hay un retry en vuelo, es un no-op
         * — no reinicia el timer ni pretende arrancar un segundo ciclo
         * (MainSyncStore.flush ya es reentrante-seguro a nivel de red, esto
         * sólo evita confundir el estado de ESTE módulo).
         */
        recordRetryStarted() {
            if (retryPending) return;
            retryPending = true;
            retryView = view;
            retryToken++;
            _clearRetryTimer();
            retryTimerHandle = setTimer(() => { _resolveRetry(false, 'Aún no se recibió confirmación del reintento.'); }, cloudTimeoutMs);
            return retryToken;
        },

        /** Judgment Day #4: para que la UI pueda deshabilitar el botón Reintentar mientras el retry sigue en vuelo. */
        isRetryInFlight() {
            return retryPending;
        }
    };
}

// ─── Singleton cableado a la UI real ─────────────────────────────────────────
// Mantiene la referencia al toast provisional para ACTUALIZARLO en sitio
// (Notification.update) en vez de apilar toasts.

let _toast = null;

function _toastAlive() {
    try {
        return !!(_toast && _toast.element &&
            Array.isArray(NotificationSystem.activeNotifications) &&
            NotificationSystem.activeNotifications.includes(_toast));
    } catch (_) { return false; }
}

const _notify = (o) => {
    if (o.staleRetry) return;
    try {
        if (o.kind === 'start') {
            // Fase 0: spinner instantáneo. Sticky — las fases siguientes (o el
            // timeout de seguridad de la máquina) siempre lo resuelven.
            // Judgment Day #5: Notification.update() sólo pisa this.actions si
            // options.actions es un array — si el toast reciclado venía de un
            // fallo previo CON botón Reintentar (que se conserva a propósito
            // para que el retry lo pueda actualizar), un guardado ORDINARIO
            // nuevo heredaba ese botón sin sentido. actions: [] lo limpia.
            if (_toastAlive()) {
                _toast.update({ type: 'loading', message: o.message, duration: 0, actions: [] });
            } else {
                _toast = NotificationSystem.loading(o.message);
            }
            return;
        }
        if (o.kind === 'provisional') {
            // Fase 1: crear (o reciclar) el toast verde inmediato. Duración
            // larga: la confirmación de nube lo actualizará en ~2-3s.
            // Judgment Day #5: mismo motivo que 'start' — limpiar actions.
            if (_toastAlive()) {
                _toast.update({ type: 'success', message: o.message, duration: 10000, actions: [] });
            } else {
                _toast = NotificationSystem.success(o.message, 10000);
            }
            return;
        }
        if (o.kind === 'confirm') {
            // Fase 2 OK: actualizar el MISMO toast. Si ya se cerró, silencio
            // (sin noticias = todo bien; no apilamos un segundo toast).
            // Judgment Day ronda 2 (Juez B): mismo motivo que JD#5 — si este
            // toast venía de un fallo con botón Reintentar (p.ej. un retry que
            // ahora tuvo éxito), sin actions: [] el botón sobrevivía visible
            // en el toast ya confirmado en verde.
            if (_toastAlive()) {
                _toast.update({ type: 'success', message: o.message, actions: [] });
            }
            _toast = null;
            return;
        }
        // kind 'final': verde local-only, amarillo de nube fallida, o rojo.
        // 🐛 Si el spinner de la fase 0 sigue vivo, lo ACTUALIZAMOS en sitio para
        // CUALQUIER nivel. Antes solo se actualizaba el caso 'warning'; el verde
        // (local-only / sin sesión) y el rojo caían al else, que creaba un toast
        // NUEVO y dejaba el spinner "Guardando…" colgado y sticky para siempre.
        const finalDur = o.level === 'warning' ? 8000 : o.level === 'error' ? 15000 : 4000;
        // U12: si hay retry, el botón re-arma pending (recordRetryStarted) antes
        // de invocar el handler — así la resolución del reintento (éxito o
        // fallo) llega de vuelta a este MISMO ciclo de notify/_notify.
        const actions = o.retry ? [{
            label: 'Reintentar', icon: 'sync', closeOnClick: false,
            onClick: () => {
                // Judgment Day #4: si un doble click (u otro disparador) ya
                // dejó un retry en vuelo, no reinvocamos drainMainSyncOutbox
                // otra vez — recordRetryStarted() ya sería un no-op, pero
                // evitamos también la llamada redundante a o.retry().
                if (saveOutcomeNotifier.isRetryInFlight()) return;
                const token = saveOutcomeNotifier.recordRetryStarted();
                if (_toastAlive() && _toast.element) {
                    const btn = _toast.element.querySelector('.notification-action');
                    if (btn) {
                        btn.classList.add('is-loading');
                        btn.disabled = true;
                        const label = btn.querySelector('.notification-action-label');
                        if (label) label.textContent = 'Reintentando...';
                    }
                }
                try {
                    const response = o.retry();
                    if (response?.then) response.then(
                        report => saveOutcomeNotifier.finishRetry(token,report),
                        () => saveOutcomeNotifier.finishRetry(token,null)
                    );
                } catch { saveOutcomeNotifier.finishRetry(token,null); }
            }
        }] : [];
        if (_toastAlive()) {
            _toast.update({ type: o.level, message: o.message, duration: finalDur, actions });
        } else {
            const fn = NotificationSystem[o.level] || NotificationSystem.info;
            _toast = fn(o.message, { duration: finalDur, actions });
        }
        // Con retry, CONSERVAMOS la referencia — el próximo notify (tras el
        // retry) necesita _toastAlive() para actualizar este MISMO toast, no
        // crear uno nuevo. Sin retry, nadie más lo va a tocar: soltar.
        if (!o.retry) _toast = null;
    } catch (e) {
        console.warn('⚠️ SaveOutcomeNotifier UI:', e);
    }
};

export const saveOutcomeNotifier = createSaveOutcomeNotifier({
    notify: _notify,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h)
});

export default saveOutcomeNotifier;
