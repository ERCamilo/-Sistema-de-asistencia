// Local-only F15-A1b storage. The account pseudonym never leaves this store.
// A shared epoch prevents initialized tabs from restoring observations after wipe.
const DB='sa-firebase360-account-observations-v1';
const DAY=86400000;
const LIMIT=80;
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const unhex=value=>Uint8Array.from(value.match(/../g),n=>parseInt(n,16));

export function createAccountObservationStorage({storage,cryptoProvider,now,startedAt}){
    let opened,identity,invalidated=false,admittedGeneration=null,lastWipeGeneration=null;
    function open(){
        if(opened)return opened;
        const pending=new Promise((resolve,reject)=>{
            const idb=storage();
            if(!idb){reject(Error('storage'));return;}
            const req=idb.open(DB,2);
            let failed=false;
            req.onupgradeneeded=()=>{
                const db=req.result;
                if(!db.objectStoreNames.contains('meta'))db.createObjectStore('meta');
                const store=db.objectStoreNames.contains('observations')?req.transaction.objectStore('observations'):db.createObjectStore('observations',{keyPath:'key'});
                if(!store.indexNames.contains('accountKey'))store.createIndex('accountKey','accountKey');
                if(!store.indexNames.contains('observationDay'))store.createIndex('observationDay','observationDay');
                if(!store.indexNames.contains('at'))store.createIndex('at','at');
                // Prior preview rows lack an unambiguous observation day.
                // Remove only diagnostic rows that cannot satisfy retention.
                const cursor=store.openCursor();
                cursor.onsuccess=()=>{const row=cursor.result;if(row){if(!Number.isInteger(row.value.observationDay))row.delete();row.continue();}};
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
    admission.then(value=>{admittedGeneration=value;},()=>{});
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
        if(invalidated)return {status:'invalidated'};
        try{
            const ctx=await initialize();
            const rows=await Promise.all(snapshots.map(async ({uid,ifEvicted,...snapshot})=>({
                snapshot,ifEvicted,accountKey:await pseudonym(uid,ctx)
            })));
            const result=await guarded(ctx,'readwrite',(store,done)=>{
                const cutoff=Math.floor(now()/DAY)-6,rebasedKeys=[];
                // Read existence and write the replacement within the same
                // transaction as capacity eviction. Never reinsert an old prefix.
                function prune(){
                    const cursor=store.index('observationDay').openKeyCursor();
                    cursor.onsuccess=()=>{
                        const row=cursor.result;
                        if(row&&row.key<cutoff){store.delete(row.primaryKey);row.continue();return;}
                        const keys=store.index('at').getAllKeys();
                        keys.onsuccess=()=>{
                            for(const key of keys.result.slice(0,Math.max(0,keys.result.length-LIMIT)))store.delete(key);
                            done({rebasedKeys});
                        };
                    };
                }
                const eligible=rows.filter(({snapshot})=>Number.isInteger(snapshot.observationDay)&&snapshot.observationDay>=cutoff);
                let remaining=eligible.length;
                if(!remaining){prune();return;}
                for(const {snapshot,ifEvicted,accountKey} of eligible){
                    const write=value=>{
                        store.put({...value,accountKey});
                        if(!--remaining)prune();
                    };
                    if(!ifEvicted){write(snapshot);continue;}
                    const req=store.getKey(snapshot.key);
                    req.onsuccess=()=>{
                        if(req.result===undefined){rebasedKeys.push(snapshot.key);write(ifEvicted);}
                        else write(snapshot);
                    };
                }
            });
            return result?{status:'saved',...result}:{status:'invalidated'};
        }catch(_){return {status:invalidated?'invalidated':'memory-only'};}
    }
    async function read(uid){
        if(invalidated)return {status:'invalidated',rows:[]};
        try{
            const ctx=await initialize(),accountKey=await pseudonym(uid,ctx);
            const result=await guarded(ctx,'readonly',(store,done)=>{
                const cutoff=Math.floor(now()/DAY)-6;
                const req=store.index('accountKey').getAll(accountKey);
                const count=store.count();
                let rows,capacity;
                const finish=()=>{if(rows!==undefined&&capacity!==undefined)done({rows,atCapacity:capacity});};
                req.onsuccess=()=>{rows=req.result.filter(r=>Number.isInteger(r.observationDay)&&r.observationDay>=cutoff);finish();};
                // Capacity is conservative: expired rows awaiting pruning may
                // count towards the physical cap, never understate coverage.
                count.onsuccess=()=>{capacity=count.result>=LIMIT;finish();};
            });
            return result?{status:'saved',...result}:{status:'invalidated',rows:[]};
        }catch(_){return {status:invalidated?'invalidated':'memory-only',rows:[]};}
    }
    async function clear(){
        invalidated=true;
        try{
            const idb=storage();
            if(!idb)return false;
            if(identity)await identity.catch(()=>{});
            await admission.catch(()=>{});
            // Always leave a barrier, including if the database was empty.
            lastWipeGeneration=await tx('readwrite',(meta,rows,done,t)=>{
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
                        rows.clear();done(current+1);
                    };
                };
            });
            return true;
        }catch(_){return false;}
    }
    function onWipeGeneration(value,invalidate){
        if(!Number.isSafeInteger(value)||value<1)return;
        const check=admitted=>{if(Number.isSafeInteger(admitted)&&admitted<value)invalidate();};
        if(admittedGeneration!==null)check(admittedGeneration);
        else admission.then(check,()=>{});
    }
    return {initialize,save,read,clear,onWipeGeneration,wipeGeneration:()=>lastWipeGeneration,invalidate:()=>{invalidated=true;}};
}
