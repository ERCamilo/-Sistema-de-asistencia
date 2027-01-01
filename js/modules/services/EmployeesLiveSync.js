/**
 * 📡 EmployeesLiveSync.js (Fase 2.1)
 *
 * Gestiona el ciclo de vida del onSnapshot listener sobre la colección
 * users/{uid}/employees. Singleton ligero: solo una suscripción activa
 * en cualquier momento.
 *
 * Garantías:
 *   - start() es idempotente: llamarlo N veces solo crea 1 subscribe.
 *   - stop() libera el slot y permite un nuevo start posterior.
 *   - Al recibir un cambio remoto, activa el flag _isApplyingRemoteData
 *     durante la aplicación + un margen, para que el save subsecuente
 *     no rebote la propia escritura de vuelta al servidor.
 *
 * Inyección de dependencias:
 *   - subscribe(cb): la función que abre el listener (EmployeeRepository.subscribe).
 *
 * Uso típico desde app.js:
 *   EmployeesLiveSync.start({
 *     subscribe: EmployeeRepository.subscribe.bind(EmployeeRepository),
 *     onApply: (emps) => applyEmployeesToState(emps)
 *   });
 */

let _unsubscribe = null;
let _echoGuardGeneration = 0;

// Ventana de "ignorar mis propias escrituras" tras aplicar un cambio remoto.
// El listener parent (mirror sync) ya usa 500ms; nos alineamos con ese valor.
const ECHO_GUARD_MS = 500;

export const EmployeesLiveSync = {

    /**
     * Inicia la suscripción si aún no está activa.
     * @param {object} args
     * @param {(cb: Function) => Function} args.subscribe Función que abre el
     *   listener y devuelve un unsubscribe.
     * @param {(employees: Array) => void} args.onApply Callback al recibir
     *   una nueva lista de empleados desde la nube.
     * @returns {boolean} true si se creó una suscripción (o ya había una),
     *   false si los argumentos no eran válidos.
     */
    start({ subscribe, onApply, onConflict, captureContext = () => true, canApply = () => true } = {}) {
        if (typeof subscribe !== 'function' || typeof onApply !== 'function') {
            return false;
        }
        if (_unsubscribe) {
            // Ya hay una suscripción activa — idempotente.
            return true;
        }

        let notifiedConflict = null;
        let active = true, applying = false, queued = null;
        const reportConflict = e => {
            console.error('❌ EmployeesLiveSync.onApply error:', e);
            if (['payroll-consolidation-conflict', 'employee-merge-registry-conflict'].includes(e?.reason) && typeof onConflict === 'function') {
                const signature = e.reason + ':' + (e.employeeId || '');
                if (signature !== notifiedConflict) {
                    notifiedConflict = signature;
                    try { onConflict(e); } catch (notificationError) { console.warn('No se pudo notificar el conflicto de sincronización:', notificationError); }
                }
            }
        };
        const finish = generation => {
            applying = false;
            if (active && queued !== null) {
                const { employees, context } = queued;
                queued = null;
                if(canApply(context)){apply(employees,context);return;}
            }
            if (typeof window !== 'undefined') {
                setTimeout(() => {
                    if (_echoGuardGeneration === generation) window._isApplyingRemoteData = false;
                }, ECHO_GUARD_MS);
            }
        };
        const apply = (employees,context) => {
            if (!active||!canApply(context)) return;
            // A received duplicate fusion may have an asynchronous verified
            // local commit. Snapshots are complete lists: keep the latest
            // while it settles, never start a second absorption mid-save.
            if (applying) { queued = { employees, context }; return; }
            applying = true;
            const generation = ++_echoGuardGeneration;
            if (typeof window !== 'undefined') window._isApplyingRemoteData = true;
            try {
                const result = onApply(employees, context);
                if (result && typeof result.then === 'function') {
                    Promise.resolve(result).then(
                        () => { notifiedConflict = null; },
                        reportConflict
                    ).finally(() => finish(generation));
                    return;
                }
                notifiedConflict = null;
            } catch (error) { reportConflict(error); }
            finish(generation);
        };
        try {
            const unsubscribe = subscribe(employees=>{
                if(!active)return;
                // A snapshot received during a pause is not eligible to be
                // queued, and one received earlier keeps its original epoch.
                const context=captureContext();
                if(canApply(context))apply(employees,context);
            });
            _unsubscribe = () => {
                active = false;
                queued = null;
                if (typeof unsubscribe === 'function') unsubscribe();
            };
            return true;
        } catch (e) {
            active = false;
            queued = null;
            console.error('❌ EmployeesLiveSync.start error:', e);
            _unsubscribe = null;
            return false;
        }
    },

    /**
     * Cancela la suscripción activa, si la hay.
     */
    stop() {
        if (typeof _unsubscribe === 'function') {
            try { _unsubscribe(); } catch (e) { console.warn('Error al desuscribir:', e); }
        }
        _unsubscribe = null;
    },

    /**
     * Inspección útil para tests: indica si hay una suscripción activa.
     */
    isActive() {
        return _unsubscribe !== null;
    }
};

export default EmployeesLiveSync;
