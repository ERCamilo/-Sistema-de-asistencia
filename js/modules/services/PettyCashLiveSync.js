/**
 * 📡 PettyCashLiveSync.js — Caja chica (Fase 1, Paso 2)
 *
 * Singleton que gestiona las suscripciones onSnapshot de las 3 colecciones
 * del modelo de caja chica (projects, cashPeriods, pettyCash) y aplica los
 * cambios remotos al state. Mismo patrón que EmployeesLiveSync, pero
 * multi-colección.
 *
 * Inyección de dependencias — cada colección recibe { subscribe, onApply }:
 *   PettyCashLiveSync.start({
 *     projects:  { subscribe: PettyCashRepository.projects.subscribe.bind(...),  onApply: applyProjects },
 *     periods:   { subscribe: PettyCashRepository.periods.subscribe.bind(...),   onApply: applyPeriods },
 *     movements: { subscribe: PettyCashRepository.movements.subscribe.bind(...), onApply: applyMovements }
 *   });
 *
 * Garantías:
 *   - start() es idempotente (no duplica listeners).
 *   - stop() libera todas las suscripciones y permite re-start.
 *   - Al aplicar un cambio remoto, activa window._isApplyingRemoteData
 *     durante la aplicación + un margen, para no rebotar la escritura.
 */

const COLLECTIONS = ['projects', 'periods', 'movements'];
const ECHO_GUARD_MS = 500;

let _sharedApplyGeneration = 0;
let _activeApplies = 0;

export function createPettyCashLiveSync() {
    let _subs = new Map();
    let _sessionGen = 0;
    let _collectionGen = new Map();

    async function guardedApply(onApply, items, meta) {
        _sharedApplyGeneration += 1;
        _activeApplies += 1;
        try {
            if (typeof window !== 'undefined') window._isApplyingRemoteData = true;
            if (meta !== undefined) await onApply(items, meta);
            else await onApply(items);
        } catch (e) {
            console.error('❌ PettyCashLiveSync.onApply error:', e);
        } finally {
            _activeApplies = Math.max(0, _activeApplies - 1);
            if (_activeApplies === 0 && typeof window !== 'undefined') {
                const clearGen = ++_sharedApplyGeneration;
                setTimeout(() => {
                    if (_sharedApplyGeneration === clearGen && _activeApplies === 0) {
                        window._isApplyingRemoteData = false;
                    }
                }, ECHO_GUARD_MS);
            }
        }
    }

    return {

        /**
         * Inicia las suscripciones de las colecciones provistas.
         * @param {object} config map { projects|periods|movements: { subscribe, onApply } }
         * @returns {boolean} true si se inició (o ya estaba activo), false si no
         *   había ninguna colección válida en la config.
         */
        start(config = {}) {
            const valid = COLLECTIONS.filter(k =>
                config && config[k] &&
                typeof config[k].subscribe === 'function' &&
                typeof config[k].onApply === 'function'
            );
            if (valid.length === 0) return false;
            if (_subs.size > 0) return true; // ya activo — idempotente

            const sessionGen = _sessionGen;
            for (const k of valid) {
                const { subscribe, onApply } = config[k];
                const colGen = (_collectionGen.get(k) || 0) + 1;
                _collectionGen.set(k, colGen);
                try {
                    const unsub = subscribe((items, meta) => {
                        if (_sessionGen !== sessionGen || _collectionGen.get(k) !== colGen) return;
                        return guardedApply(onApply, items, meta);
                    });
                    if (typeof unsub === 'function') _subs.set(k, unsub);
                } catch (e) {
                    console.error(`❌ PettyCashLiveSync.start(${k}) error:`, e);
                }
            }
            return _subs.size > 0;
        },

        replace(collectionName, item) {
            if (!COLLECTIONS.includes(collectionName)) return false;
            if (typeof item?.subscribe !== 'function' || typeof item?.onApply !== 'function') {
                return false;
            }
            const previous = _subs.get(collectionName);
            const colGen = (_collectionGen.get(collectionName) || 0) + 1;
            _collectionGen.set(collectionName, colGen);
            const sessionGen = _sessionGen;
            try { previous?.(); } catch (e) { console.warn('Error al desuscribir:', e); }
            _subs.delete(collectionName);
            try {
                const unsubscribe = item.subscribe((items, meta) => {
                    if (_sessionGen !== sessionGen || _collectionGen.get(collectionName) !== colGen) return;
                    return guardedApply(item.onApply, items, meta);
                });
                if (typeof unsubscribe === 'function') _subs.set(collectionName, unsubscribe);
            } catch (e) {
                console.error(`❌ PettyCashLiveSync.replace(${collectionName}) error:`, e);
            }
            return _subs.has(collectionName);
        },

        /** Aplica un snapshot (p. ej. en pestañas seguidoras) con el mismo echo guard. */
        applyGuarded(onApply, items, meta) {
            return guardedApply(onApply, items, meta);
        },

        /** Cancela todas las suscripciones activas. */
        stop() {
            _sessionGen += 1;
            _collectionGen = new Map();
            for (const unsub of _subs.values()) {
                try { unsub(); } catch (e) { console.warn('Error al desuscribir:', e); }
            }
            _subs = new Map();
            if (_activeApplies === 0) {
                _sharedApplyGeneration += 1;
                if (typeof window !== 'undefined') window._isApplyingRemoteData = false;
            }
        },

        /** True si hay al menos una suscripción activa. */
        isActive() {
            return _subs.size > 0;
        }
    };
}

export const PettyCashLiveSync = createPettyCashLiveSync();

export default PettyCashLiveSync;
