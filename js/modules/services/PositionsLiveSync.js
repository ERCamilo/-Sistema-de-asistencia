/**
 * 📡 PositionsLiveSync.js
 *
 * Gestiona el ciclo de vida del onSnapshot listener sobre la colección
 * users/{uid}/positions. Singleton ligero: solo una suscripción activa
 * en cualquier momento.
 */

import { acquireRemoteApplyGuard } from './RemoteApplyGuard.js';

let _unsubscribe = null;
let _generation=0,_applySequence=0;
const _guards=new Set();
const ECHO_GUARD_MS = 500;

export const PositionsLiveSync = {

    /**
     * Inicia la suscripción si aún no está activa.
     * @param {object} args
     * @param {(cb: Function) => Function} args.subscribe Función que abre el
     *   listener y devuelve un unsubscribe.
     * @param {(positions: Array) => void} args.onApply Callback al recibir
     *   una nueva lista de cargos desde la nube.
     */
    start({ subscribe, onApply } = {}) {
        if (typeof subscribe !== 'function' || typeof onApply !== 'function') {
            return false;
        }
        if (_unsubscribe) {
            return true;
        }

        const generation=++_generation;
        try {
            _unsubscribe = subscribe((positions) => {
                if(generation!==_generation)return;
                const sequence=++_applySequence;
                const current=()=>generation===_generation&&sequence===_applySequence;
                const lease=acquireRemoteApplyGuard();
                let timer=null;
                const releaseNow=()=>{
                    if(timer!==null)clearTimeout(timer);
                    _guards.delete(releaseNow);lease();
                };
                _guards.add(releaseNow);
                const release=()=>{if(_guards.has(releaseNow)&&timer===null)timer=setTimeout(releaseNow,ECHO_GUARD_MS);};
                const failed=e=>{if(current())console.error('PositionsLiveSync.onApply error:',e);};
                try {
                    const result=onApply(positions,current);
                    if(result&&typeof result.then==='function')Promise.resolve(result).catch(failed).finally(release);
                    else release();
                }catch(e){failed(e);release();}
            });
            return true;
        } catch (e) {
            console.error('❌ PositionsLiveSync.start error:', e);
            _unsubscribe = null;
            return false;
        }
    },

    /**
     * Cancela la suscripción activa, si la hay.
     */
    stop() {
        _generation++;
        // Invalidate only this subscription's leases. A late completion
        // cannot release a subsequent session or another domain.
        for(const release of [..._guards])release();
        if (typeof _unsubscribe === 'function') {
            try { _unsubscribe(); } catch (e) { console.warn('Error al desuscribir:', e); }
        }
        _unsubscribe = null;
    },

    isActive() {
        return _unsubscribe !== null;
    }
};

export default PositionsLiveSync;
