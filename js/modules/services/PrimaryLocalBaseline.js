/**
 * Inactive S.2 baseline reader for the actual SA IndexedDB v23 schema.
 * No DB opening, no writes, no app import. A caller must provide the original
 * account/dataset guard; this captures a single local instant, not permission
 * to adopt any remote state. Original queue keys and payloads are untouched.
 */
export const PRIMARY_LOCAL_BASELINE_STORES=Object.freeze({
    employees:'id',positions:'id',leaders:'id',attendance:'key',settings:'key',
    projects:'id',projectPayrollConfigs:'projectId',sync_queue:'id',mainSyncOutbox:'key'
});
const fail=code=>Object.assign(Error('Primary local baseline: '+code),{code});
const valid=value=>typeof value==='string'&&value.length>0;
export async function capturePrimaryLocalBaseline({db,context,isCurrent,maxRows=100000,timeoutMs=15000}={}){
    if(!db||db.version!==23||!valid(context?.ownerUid)||!valid(context?.revision)||
       typeof isCurrent!=='function'||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>100000||
       !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw fail('invalid-baseline-options');
    const identity=Object.freeze({ownerUid:context.ownerUid,revision:context.revision});
    const current=()=>{
        try{return context.ownerUid===identity.ownerUid&&context.revision===identity.revision&&isCurrent(identity)===true;}catch(_){return false;}
    };
    const stores=Object.keys(PRIMARY_LOCAL_BASELINE_STORES);
    if(!current())throw fail('baseline-context-changed');
    if(!stores.every(name=>db.objectStoreNames.contains(name)))throw fail('baseline-schema-mismatch');
    return new Promise((resolve,reject)=>{
        const tx=db.transaction(stores,'readonly');
        let terminal=false,problem=null,total=0;
        const rows=Object.fromEntries(stores.map(name=>[name,[]]));
        function abort(code){
            problem=problem||fail(code);
            try{tx.abort();}catch(_){finish(false);}
        }
        const timer=setTimeout(()=>abort('baseline-timeout'),timeoutMs);
        function finish(success){
            if(terminal)return;
            terminal=true;clearTimeout(timer);
            if(!success||problem||!current())reject(problem||fail('baseline-context-changed'));
            else resolve(Object.freeze({context:identity,stores:Object.freeze(rows),count:total}));
        }
        tx.onabort=()=>finish(false);
        tx.onerror=()=>{problem=problem||fail('baseline-read-failed');};
        tx.oncomplete=()=>finish(true);
        try{
            for(const name of stores){
                const store=tx.objectStore(name);
                if(store.keyPath!==PRIMARY_LOCAL_BASELINE_STORES[name]){abort('baseline-schema-mismatch');return;}
                const req=store.openCursor();
                req.onerror=()=>abort('baseline-read-failed');
                req.onsuccess=()=>{
                    try{
                        if(!current()){abort('baseline-context-changed');return;}
                        const cursor=req.result;
                        if(!cursor)return;
                        if(++total>maxRows){abort('baseline-row-limit');return;}
                        rows[name].push({key:cursor.primaryKey,value:cursor.value});
                        cursor.continue();
                    }catch(_){abort('baseline-read-failed');}
                };
            }
        }catch(_){abort('baseline-read-failed');}
    });
}
