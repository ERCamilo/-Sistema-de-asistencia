// F04 phase 1: observation only. Never export raw identities, dates of
// attendance, salaries, note text, or the local HMAC key.
export const INTEGRITY_KEY_STORAGE='asistencia_integrity_diagnostic_key_v1';
export const INTEGRITY_SAMPLE_LIMIT=256;
export const INTEGRITY_ROUND_LIMIT=12;
export const INTEGRITY_SOURCES=new Set(['manual','local-save','local-load','legacy-load','post-mirror','zonal-initial']);
export const INTEGRITY_CATEGORIES=new Set(['nested-id','employee-positions','employee-salary','position-leader','cross-project-leader','attendance-hours','attendance-selected','tombstone','guard-employee','guard-leader','guard-attendance','guard-uncertain-position']);
const isSampleCategory=k=>INTEGRITY_CATEGORIES.has(k)&&!k.startsWith('guard-');
const ACTIONS=new Set(['remove','remap','unlink','preserve']);
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const validHex=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
const id=x=>typeof x==='string'||typeof x==='number'?String(x).slice(0,256):'';
export function sanitizeIntegrityRound(round){
    const categories={},guards={};
    for(const k of INTEGRITY_CATEGORIES){
        if(k.startsWith('guard-')){if(count(round?.guards?.[k]))guards[k]=count(round.guards[k]);}
        else if(count(round?.categories?.[k]))categories[k]=count(round.categories[k]);
    }
    const samples=(count(round?.fixes)&&Array.isArray(round?.samples)?round.samples:[]).slice(0,INTEGRITY_SAMPLE_LIMIT).filter(s=>isSampleCategory(s?.category)&&ACTIONS.has(s?.action)&&validHex(s?.fingerprint)).map(s=>({
        category:s.category,action:s.action,fingerprint:s.fingerprint,
        ...(validHex(s.project)?{project:s.project}:{}),...(validHex(s.date)?{date:s.date}:{})
    }));
    return {at:Number.isFinite(round?.at)?round.at:0,source:INTEGRITY_SOURCES.has(round?.source)?round.source:'manual',
        fixes:count(round?.fixes),categories,guards,samples,omitted:count(round?.omitted),fingerprintsAvailable:round?.fingerprintsAvailable===true};
}
async function localSigner(crypto,storage,isActive){
    if(!isActive()||!crypto?.subtle||!crypto?.getRandomValues||!storage)return null;
    // Read on every round so a full wipe rotates the secret, not only on reload.
    let secret=storage.getItem(INTEGRITY_KEY_STORAGE);
    if(!/^[a-f0-9]{64}$/.test(secret||'')){
        if(!isActive())return null;
        storage.setItem(INTEGRITY_KEY_STORAGE,hex(crypto.getRandomValues(new Uint8Array(32))));
        secret=storage.getItem(INTEGRITY_KEY_STORAGE);
    }
    if(!/^[a-f0-9]{64}$/.test(secret||''))return null;
    const key=await crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g),h=>parseInt(h,16)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const encoder=new TextEncoder(),cache=new Map();
    return value=>{
        if(!cache.has(value))cache.set(value,crypto.subtle.sign('HMAC',key,encoder.encode(value)).then(buf=>hex(new Uint8Array(buf).slice(0,16))));
        return cache.get(value);
    };
}
export function createIntegrityRound(source='manual',{now=Date.now,crypto=globalThis.crypto,storage=()=>globalThis.localStorage,isActive=()=>true}={}){
    const at=now(),categories={},guards={},raw=[];
    let omitted=0;
    return {
        fix(category,n=1){if(INTEGRITY_CATEGORIES.has(category)&&!category.startsWith('guard-'))categories[category]=(categories[category]||0)+count(n);},
        guard(category,n){if(INTEGRITY_CATEGORIES.has(category)&&category.startsWith('guard-'))guards[category]=(guards[category]||0)+count(n);},
        sample(category,action,owner,reference,project,date){
            if(!isSampleCategory(category)||!ACTIONS.has(action))return;
            if(!id(owner)||!id(reference)||raw.length>=INTEGRITY_SAMPLE_LIMIT){omitted++;return;}
            raw.push({category,action,owner:id(owner),reference:id(reference),project:id(project),date:id(date)});
        },
        async finish(fixes){
            const round={at,source,fixes,categories,guards,samples:[],omitted,fingerprintsAvailable:false};
            if(!raw.length)return sanitizeIntegrityRound(round);
            try{
                if(!isActive())throw Error('paused');
                const sign=await localSigner(crypto,storage(),isActive);
                if(!sign||!isActive())throw Error('unavailable');
                round.samples=await Promise.all(raw.map(async s=>({
                    category:s.category,action:s.action,
                    fingerprint:await sign(JSON.stringify(['ref',s.category,s.owner,s.reference,s.project,s.date])),
                    ...(s.project?{project:await sign(JSON.stringify(['project',s.project]))}:{}),
                    ...(s.date?{date:await sign(JSON.stringify(['date',s.date]))}:{})
                })));
                if(!isActive())throw Error('paused');
                round.fingerprintsAvailable=true;
            }catch(_){round.omitted+=raw.length;round.samples=[];}
            return sanitizeIntegrityRound(round);
        }
    };
}
// Independent bounded retention: guard-only observations must never evict
// actual repair samples. Accept the old single-array format on read.
export function retainIntegrityRounds(rounds){
    const ordered=(Array.isArray(rounds)?rounds:[]).map(sanitizeIntegrityRound)
        .filter(r=>r.fixes||Object.keys(r.guards).length).sort((a,b)=>a.at-b.at);
    return [...ordered.filter(r=>r.fixes).slice(-INTEGRITY_ROUND_LIMIT),
        ...ordered.filter(r=>!r.fixes).slice(-INTEGRITY_ROUND_LIMIT)].sort((a,b)=>a.at-b.at);
}
// Count recurrence only among retained sampled rounds, not occurrences inside
// one round. Never infer global uniqueness or convergence from these samples.
export function summarizeIntegrityRounds(rounds=[]){
    const seen=new Map(),categories={},guards={},sources={};
    let fixes=0,omitted=0;
    for(const r of rounds){
        fixes+=r.fixes;omitted+=r.omitted;
        sources[r.source]=(sources[r.source]||0)+1;
        for(const [k,n] of Object.entries(r.categories))categories[k]=(categories[k]||0)+n;
        for(const [k,n] of Object.entries(r.guards))guards[k]=(guards[k]||0)+n;
        for(const fingerprint of new Set(r.samples.map(s=>s.fingerprint)))seen.set(fingerprint,(seen.get(fingerprint)||0)+1);
    }
    return {rounds:rounds.length,fixes,omitted,categories,guards,sources,sampledUnique:seen.size,recurrent:[...seen.values()].filter(n=>n>1).length};
}
