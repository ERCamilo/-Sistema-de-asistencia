// Local-only F15-A1b storage. The account pseudonym never leaves this store.
// A shared epoch prevents initialized tabs from restoring observations after wipe.
const DB='sa-firebase360-account-observations-v1';
const DAY=86400000;
const LIMIT=80;
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const unhex=value=>Uint8Array.from(value.match(/../g),n=>parseInt(n,16));

export function createAccountObservationStorage({storage,cryptoProvider,now,startedAt}){
    let opened,identity,invalidated=false,admittedOnce=false;
    function open(){
        if(opened)return opened;
        const pending=new Promise((resolve,reject)=>{
            const idb=storage();
            if(!idb){reject(Error('storage'));return;}
            const req=idb.open(DB,1);
            let failed=false;
            req.onupgradeneeded=()=>{
                req.result.createObjectStore('meta');
                req.result.createObjectStore('observations',{keyPath:'key'});
            };
            req.onsuccess=()=>{
                const db=req.result;
                if(failed){db.close();return;}
                const close=()=>{if(opened===pending)opened=null;};
                db.onversionchange=()=>{db.close();close();};
                db.onclose=close;
                resolve(db);
            };
            req.onerror=req.onblocked=()=>{failed=true;reject(Error('storage'));};
        });
        opened=pending;pending.catch(()=>{if(opened===pending)opened=null;});
        return pending;
    }
    async function tx(mode,run){
        const db=await open();
        return new Promise((resolve,reject)=>{
            const t=db.transaction(['meta','observations'],mode);
            let result;
            t.oncomplete=()=>resolve(result);
            t.onabort=t.onerror=()=>reject(Error('storage'));
            try{run(t.objectStore('meta'),t.objectStore('observations'),value=>{result=value;},t);}
            catch(_){try{t.abort();}catch(_){} reject(Error('storage'));}
        });
    }
    // Capture a durable admission generation at tab startup, before auth.
    // No identity or observations are written by this read-only registration.
    // Never retry a failed admission into a potentially newer generation.
    const admission=tx('readonly',(meta,_,done)=>{
        const req=meta.get('wipeGeneration');
        req.onsuccess=()=>done(req.result??0);
    });
    admission.then(()=>{admittedOnce=true;},()=>{});
    function initialize(){
        if(invalidated)return Promise.reject(Error("invalidated"));
        if(identity)return identity;
        const pending=(async()=>{
            const crypto=cryptoProvider();
            if(!crypto?.subtle||!crypto?.getRandomValues||!storage())throw Error('unavailable');
            const admitted=await admission;
            if(!Number.isSafeInteger(admitted)||admitted<0)throw Error('invalid-generation');
            const proposed=hex(crypto.getRandomValues(new Uint8Array(32)));
            const meta=await tx('readwrite',(m,_,done)=>{
                const fence=m.get('wipeGeneration');
                fence.onsuccess=()=>{
                    if(invalidated||(fence.result??0)!==admitted){invalidated=true;done(null);return;}
                    const barrier=m.get('wipeAt');
                    barrier.onsuccess=()=>{
                        // Wall time remains a conservative secondary barrier if
                        // startup admission itself raced with the wipe.
                        if(invalidated||(Number.isFinite(barrier.result)&&startedAt<=barrier.result)){
                            invalidated=true;done(null);return;
                        }
                        const req=m.get('identity');
                        req.onsuccess=()=>{
                            if(invalidated){done(null);return;}
                            if(req.result){done(req.result);return;}
                            const value={epoch:proposed};
                            m.put(value,'identity');done(value);
                        };
                    };
                };
            });
            if(!/^[0-9a-f]{64}$/.test(meta?.epoch||''))throw Error('invalid-key');
            const key=await crypto.subtle.importKey('raw',unhex(meta.epoch),{name:'HMAC',hash:'SHA-256'},false,['sign']);
            return {epoch:meta.epoch,crypto,key};
        })();
        // Do not silently initialize a second epoch in an existing tab.
        identity=pending;pending.catch(()=>{});
        return pending;
    }
    async function pseudonym(uid,ctx){
        return hex(new Uint8Array(await ctx.crypto.subtle.sign('HMAC',ctx.key,new TextEncoder().encode(uid))));
    }
    function guarded(ctx,mode,run){
        if(invalidated)return Promise.resolve(null);
        return tx(mode,(m,rows,done)=>{
            const req=m.get('identity');
            req.onsuccess=()=>{
                if(invalidated||req.result?.epoch!==ctx.epoch){invalidated=true;done(null);return;}
                run(rows,done);
            };
        });
    }
    async function save(snapshots){
        if(invalidated)return 'invalidated';
        try{
            const ctx=await initialize();
            const rows=await Promise.all(snapshots.map(async ({uid,...snapshot})=>({
                ...snapshot,accountKey:await pseudonym(uid,ctx)
            })));
            const result=await guarded(ctx,'readwrite',(store,done)=>{
                const cutoff=now()-7*DAY;
                for(const row of rows)if(row.at>=cutoff)store.put(row);
                const req=store.getAll();
                req.onsuccess=()=>{
                    const all=req.result;
                    for(const row of all)if(row.at<cutoff)store.delete(row.key);
                    const keep=all.filter(row=>row.at>=cutoff).sort((a,b)=>b.at-a.at||String(b.key).localeCompare(String(a.key)));
                    for(const row of keep.slice(LIMIT))store.delete(row.key);
                    done(true);
                };
            });
            return result?'saved':'invalidated';
        }catch(_){return invalidated?'invalidated':'memory-only';}
    }
    async function read(uid){
        if(invalidated)return {status:'invalidated',rows:[]};
        try{
            const ctx=await initialize(),accountKey=await pseudonym(uid,ctx);
            const result=await guarded(ctx,'readonly',(store,done)=>{
                const req=store.getAll();
                req.onsuccess=()=>{
                    const rows=req.result.filter(r=>r.at>=now()-7*DAY);
                    done({rows:rows.filter(r=>r.accountKey===accountKey),atCapacity:rows.length>=LIMIT});
                };
            });
            return result?{status:'saved',...result}:{status:'invalidated',rows:[]};
        }catch(_){return {status:invalidated?'invalidated':'memory-only',rows:[]};}
    }
    async function clear(){
        invalidated=true;
        try{
            const idb=storage();
            if(!idb)return !admittedOnce&&!identity;
            if(identity)await identity.catch(()=>{});
            await admission.catch(()=>{});
            // Always leave a barrier, including if the database was empty.
            await tx('readwrite',(meta,rows,done,t)=>{
                const req=meta.get('wipeGeneration');
                req.onsuccess=()=>{
                    const current=req.result??0;
                    if(!Number.isSafeInteger(current)||current<0||current>=Number.MAX_SAFE_INTEGER){t.abort();return;}
                    const barrier=meta.get('wipeAt');
                    barrier.onsuccess=()=>{
                        const at=now();
                        if(!Number.isFinite(at)){t.abort();return;}
                        meta.delete('identity');
                        meta.put(current+1,'wipeGeneration');
                        meta.put(Number.isFinite(barrier.result)?Math.max(at,barrier.result):at,'wipeAt');
                        rows.clear();done(true);
                    };
                };
            });
            return true;
        }catch(_){return false;}
    }
    return {initialize,save,read,clear,invalidate:()=>{invalidated=true;}};
}
