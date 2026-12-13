/**
 * 📡 PositionsLiveSync.js
 *
 * Gestiona el ciclo de vida del onSnapshot listener sobre la colección
 * users/{uid}/positions. Singleton ligero: solo una suscripción activa
 * en cualquier momento.
 */

let _unsubscribe = null;
let _generation=0,_applySequence=0,_guardActive=false;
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
                const release=()=>{
                    if(typeof window!=='undefined')setTimeout(()=>{
                        if(sequence===_applySequence){window._isApplyingRemoteData=false;_guardActive=false;}
                    },ECHO_GUARD_MS);
                };
                const failed=e=>{if(current())console.error('PositionsLiveSync.onApply error:',e);};
                try {
                    if(typeof window!=='undefined'){window._isApplyingRemoteData=true;_guardActive=true;}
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
        if(_guardActive&&typeof window!=='undefined'){
            const sequence=_applySequence;
            setTimeout(()=>{
                if(sequence===_applySequence&&_guardActive){window._isApplyingRemoteData=false;_guardActive=false;}
            },ECHO_GUARD_MS);
        }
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
