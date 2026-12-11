/**
 * 🚦 EntityUploadTracker.js (fix crítico post-Fase-2-U1)
 *
 * FirebaseService.saveEntities() (canal 'entities' del outbox, Fase 2 U1)
 * subía TODAS las entidades de un tipo (empleados/puestos/líderes) en CADA
 * guardado, sin importar si el guardado era por algo no relacionado (una
 * nota, un día de asistencia). Con mergeRemote:true (lectura + escritura
 * por entidad), eso agotó en horas la cuota diaria de Firestore de una
 * cuenta con 28 empleados + 20 puestos + 6 líderes.
 *
 * Cada tracker recuerda, por id, el updatedAt con el que se subió con
 * éxito la última vez. filterChanged() descarta los items cuyo updatedAt
 * no superó esa marca — solo lo que cambió de verdad (o nunca se subió)
 * vuelve a viajar. markUploaded() solo debe llamarse tras un saveMany
 * exitoso (si falla, el próximo intento debe volver a considerarlos
 * candidatos — más costoso que perder un borrado/edición en silencio).
 *
 * Map, no objeto plano: mismo motivo que EmployeesIncomingMerge.js — un id
 * "__proto__" sobre un objeto plano es un no-op silencioso.
 *
 * Persistencia (Judgment Day Fase 2A): con `storageKey`, el watermark se
 * guarda en localStorage y SOBREVIVE al reload. Sin persistir, cada
 * relanzamiento de la PWA olvidaba todo y el primer guardado re-subía el
 * roster entero (read+write por entidad) — la misma amplificación de cuota que este
 * módulo vino a cortar, re-escalada de "cada guardado" a "cada reload".
 * Sin `storageKey` el tracker es solo-memoria (retrocompatible con los tests).
 *
 * @param {string} [storageKey] clave de localStorage donde persistir el
 *   watermark. Distinta por tipo de entidad (employees/positions/leaders).
 */
export function createEntityUploadTracker(storageKey, {getOwner,cryptoProvider=()=>globalThis.crypto,encode=value=>new TextEncoder().encode(value)} = {}) {
    let lastUploadedById = new Map();
    let loadedOwner = null, revision=0;
    let confirmedDigests=new Map();
    const validDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
    // Exact payload comparison in memory, with optional SHA-256 evidence
    // persisted after verified completion. Never persist full payloads.
    let confirmedContent=new Map(), contentBytes=0;
    const CONTENT_BUDGET=2*1024*1024; // estimated UTF-16 bytes per tracker, not heap size
    function content(item){
        // Only plain, losslessly JSON-encodable data is eligible. Sorting
        // object keys avoids re-upload on a mere property-order change.
        function canonical(v){
            if(v===null||typeof v==='string'||typeof v==='boolean')return JSON.stringify(v);
            if(typeof v==='number'&&Number.isFinite(v))return JSON.stringify(v);
            if(Array.isArray(v)){
                if(Object.keys(v).length!==v.length)throw Error('unverifiable-array');
                return '['+Array.from(v,canonical).join(',')+']';
            }
            if(v&&typeof v==='object'&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)){
                if(Object.getOwnPropertySymbols(v).length)throw Error('unverifiable-symbol');
                return '{'+Object.keys(v).sort().map(k=>{
                    const desc=Object.getOwnPropertyDescriptor(v,k);
                    if(!desc||!Object.hasOwn(desc,'value'))throw Error('unverifiable-accessor');
                    return JSON.stringify(k)+':'+canonical(desc.value);
                }).join(',')+'}';
            }
            throw Error('unverifiable-content');
        }
        try{return canonical(item);}catch(_){return null;}
    }
    async function digest(owner,value){
        try{
            if(value===null||2*value.length>CONTENT_BUDGET)return null;
            const api=cryptoProvider();
            if(!api?.subtle?.digest)return null;
            const bytes=await api.subtle.digest('SHA-256',encode(JSON.stringify(['entity-upload-v3',storageKey??null,owner,value])));
            const result=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
            return validDigest(result)?result:null;
        }catch(_){return null;}
    }
    async function digestBatch(items,owner){
        const results=[];
        let proofBytes=0;
        // Bound simultaneous jobs and retained canonical proofs per call.
        for(let i=0;i<items.length;i+=16){
            const group=items.slice(i,i+16).map(item=>{
                const value=content(item);
                if(value===null||proofBytes+2*value.length>CONTENT_BUDGET)return null;
                proofBytes+=2*value.length;
                return value;
            });
            const hashes=await Promise.all(group.map(value=>digest(owner,value)));
            results.push(...group.map((value,j)=>({value,hash:hashes[j]})));
        }
        return results;
    }
    function clearContent(){confirmedContent=new Map();contentBytes=0;}
    function rememberContent(key,item){
        const previous=confirmedContent.get(key);
        if(previous!==undefined){contentBytes-=2*previous.length;confirmedContent.delete(key);}
        const value=content(item);
        if(value===null||2*value.length>CONTENT_BUDGET)return;
        while(contentBytes+2*value.length>CONTENT_BUDGET&&confirmedContent.size){
            const oldest=confirmedContent.keys().next().value;
            contentBytes-=2*confirmedContent.get(oldest).length;confirmedContent.delete(oldest);
        }
        confirmedContent.set(key,value);contentBytes+=2*value.length;
    }

    function _load() {
        if (!storageKey || typeof localStorage === 'undefined') return;
        try {
            const raw = localStorage.getItem(storageKey);
            if (!raw) return;
            let parsed = JSON.parse(raw);
            if (getOwner) {
                // An unscoped watermark cannot prove a write in this account.
                if (![2,3].includes(parsed?.version) || parsed.ownerUid !== loadedOwner) return;
                const version=parsed.version;
                parsed = parsed.entries;
                if(version===3&&Array.isArray(parsed))confirmedDigests=new Map(parsed.filter(e=>Array.isArray(e)&&e.length===3&&Number.isFinite(e[1])&&validDigest(e[2])).map(([id,_ts,hash])=>[id,hash]));
            }
            if (Array.isArray(parsed)) {
                // [[id, updatedAt], ...] → sólo pares válidos con updatedAt finito.
                lastUploadedById = new Map(
                    parsed.filter(e => Array.isArray(e) && (e.length === 2 || (getOwner&&e.length===3)) && Number.isFinite(e[1])).map(([id,ts])=>[id,ts])
                );
            }
        } catch (e) {
            // Storage corrupto / no disponible → arrancar vacío (no romper el arranque).
        }
    }

    function mergeStored(){
        if(!getOwner||!storageKey||!loadedOwner)return;
        try{
            const parsed=JSON.parse(localStorage.getItem(storageKey));
            if(![2,3].includes(parsed?.version)||parsed.ownerUid!==loadedOwner||!Array.isArray(parsed.entries))return;
            for(const [id,ts,hash] of parsed.entries){
                if(!Number.isFinite(ts))continue;
                const prior=lastUploadedById.get(id);
                if(!Number.isFinite(prior)||ts>prior||(ts===prior&&confirmedDigests.get(id)!==hash)){
                    lastUploadedById.set(id,ts);
                    const value=confirmedContent.get(id);
                    if(value!==undefined){contentBytes-=2*value.length;confirmedContent.delete(id);}
                    if(validDigest(hash))confirmedDigests.set(id,hash);else confirmedDigests.delete(id);
                }
            }
        }catch(_){}
    }

    function _persist() {
        if (!storageKey || typeof localStorage === 'undefined') return;
        try {
            localStorage.setItem(storageKey, JSON.stringify(getOwner ? {version:3,ownerUid:loadedOwner,entries:[...lastUploadedById.entries()].map(([id,ts])=>[id,ts,confirmedDigests.get(id)??null])} : [...lastUploadedById.entries()]));
        } catch (e) {
            // Cuota de storage llena / no disponible → seguir en memoria.
        }
    }

    function selectOwner() {
        if (!getOwner) return true;
        const owner = getOwner() || null;
        if (owner !== loadedOwner) {
            loadedOwner = owner;
            revision++;confirmedDigests=new Map();
            lastUploadedById = new Map();
            clearContent();
            if (owner) _load();
        }
        return !!owner;
    }
    if (!getOwner) _load();

    const tracker = {
        /**
         * @param {Array<object>} items
         * @returns {Array<object>} solo los items cuyo updatedAt es más
         *   nuevo que la última subida exitosa registrada (o que nunca
         *   se subieron). Items sin id se descartan (no rastreables).
         */
        filterChanged(items) {
            const arr = Array.isArray(items) ? items : [];
            selectOwner();
            return arr.filter(item => {
                if (!item || item.id == null) return false;
                const key = String(item.id);
                const last = lastUploadedById.get(key);
                const current = Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
                if(!Number.isFinite(last)||current>last)return true;
                if(getOwner&&current===last){
                    const value=content(item);
                    return value===null||confirmedContent.get(key)!==value;
                }
                return false;
            });
        },

        /** Registrar como subidos con éxito. Llamar SOLO tras un saveMany exitoso. */
        markUploaded(items, {persist=true}={}) {
            if (!selectOwner()) return;
            mergeStored();
            let touched = false;
            (Array.isArray(items) ? items : []).forEach(item => {
                if (!item || item.id == null) return;
                const current = Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
                const key=String(item.id), previous=lastUploadedById.get(key);
                lastUploadedById.set(key, Number.isFinite(previous) ? Math.max(previous,current) : current);
                if(getOwner&&(!Number.isFinite(previous)||current>=previous)){rememberContent(key,item);confirmedDigests.delete(key);}
                touched = true;
            });
            if (touched) {revision++;if(persist)_persist();}
        },

        // A lower clock value is not evidence that the edit was uploaded.
        // Keep it out of the automatic write path, but expose it for review.
        findRegressed(items){
            if(!getOwner||!selectOwner())return [];
            return (Array.isArray(items)?items:[]).filter(item=>{
                const last=lastUploadedById.get(String(item.id));
                const current=Number.isFinite(item.updatedAt)?item.updatedAt:0;
                return Number.isFinite(last)&&current<last;
            });
        },
        async filterChangedVerified(items,isCurrent=()=>true){
            const candidates=tracker.filterChanged(items);
            if(!getOwner||!loadedOwner||!candidates.length)return candidates;
            const owner=loadedOwner,epoch=revision;
            const equal=candidates.filter(item=>lastUploadedById.get(String(item.id))===(Number.isFinite(item.updatedAt)?item.updatedAt:0)&&confirmedDigests.has(String(item.id)));
            const proofs=await digestBatch(equal,owner);
            if(!isCurrent()||getOwner()!==owner||revision!==epoch)return candidates;
            const exact=new Set(equal.filter((item,i)=>proofs[i].hash!==null&&content(item)===proofs[i].value&&confirmedDigests.get(String(item.id))===proofs[i].hash));
            return candidates.filter(item=>!exact.has(item));
        },
        async markUploadedVerified(items,isCurrent=()=>true,verifyFence=null){
            if(!isCurrent()||!selectOwner())return;
            const valid=(Array.isArray(items)?items:[]).filter(item=>item&&item.id!=null);
            if(!getOwner){tracker.markUploaded(valid);return;}
            const owner=loadedOwner,epoch=revision;
            const proofs=await digestBatch(valid,owner);
            if(!isCurrent()||getOwner()!==owner||revision!==epoch)return;
            const commit=async()=>{
                // Check after waiting for a peer and after digest calculation.
                if(!isCurrent()||getOwner()!==owner||revision!==epoch)return;
                if(verifyFence&&!await verifyFence())return;
                if(!isCurrent()||getOwner()!==owner||revision!==epoch)return;
                mergeStored();
                const unchanged=valid.filter((item,i)=>proofs[i].value!==null&&content(item)===proofs[i].value);
                tracker.markUploaded(unchanged,{persist:false});
                for(let i=0;i<valid.length;i++){
                    const item=valid[i],key=String(item.id),ts=Number.isFinite(item.updatedAt)?item.updatedAt:0;
                    if(lastUploadedById.get(key)===ts&&proofs[i].hash!==null&&content(item)===proofs[i].value)confirmedDigests.set(key,proofs[i].hash);
                }
                if(unchanged.length)_persist();
            };
            // Serialize verified read/merge/write across supporting tabs.
            // Legacy sync callers and browsers without Web Locks still have
            // best-effort reconciliation, not cross-process atomicity.
            const locks=globalThis.navigator?.locks;
            if(storageKey&&typeof locks?.request==='function'){
                await locks.request('sa-entity-confirmation:'+storageKey,{mode:'exclusive'},commit);
            }else await commit();

        },

        /** Utilidad de test / logout: olvida todo lo rastreado (memoria + storage). */
        reset() {
            revision++;confirmedDigests=new Map();
            lastUploadedById = new Map();
            clearContent();
            if (storageKey && typeof localStorage !== 'undefined') {
                try { localStorage.removeItem(storageKey); } catch (e) { /* noop */ }
            }
        }
    };
    return tracker;
}

export default createEntityUploadTracker;
