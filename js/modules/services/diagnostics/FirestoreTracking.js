import { createShadowCircuit, evaluateShadowCircuit } from './AccountShadowCircuit.js';
import { createAnomalyObservation, recordAnomalyObservation, summarizeAnomalies } from './AccountObservationAnomalies.js';
import { createAccountWindows, recordAccountWindow, summarizeAccountWindows } from './AccountObservationWindows.js';
import { createAccountObservationStorage } from './AccountObservationStorage.js';
import { sanitizeIntegrityRound, INTEGRITY_ROUND_LIMIT } from './IntegrityDiagnostics.js';
// Local-only, bounded telemetry. Never store a document path, payload,
// account identifier, query arguments, error message, or stack trace.
const MODULES = new Set(['employees','positions','leaders','attendance','pettyCash','cashPeriods','projects','projectsV1','projectRegistryV1','projectAliasesV1','payrollClosures','payrollClosureClaims','snapshots','mirror','settings','other','sync']);
const OPERATIONS = new Set(['getDoc','getDocFromServer','getDocs','setDoc','updateDoc','deleteDoc','listen','listen-delivery','transaction','transaction-read','transaction-write','batch','batch-write','save-request','save-execute','integrity','network']);
const OUTCOMES = new Set(['start','ok','error','stop','attempt','queued','cache','server','pending','unknown']);
const REASONS = new Set(['direct','transaction','batch','initial','change','metadata','delivery','offline','online','forced','date','local','general','post-integrity','repair']);
const ERRORS = new Set(['cancelled','unknown','invalid-argument','deadline-exceeded','not-found','already-exists','permission-denied','resource-exhausted','failed-precondition','aborted','out-of-range','unimplemented','internal','unavailable','data-loss','unauthenticated']);
const DAY = 86400000;
const MAX_SESSIONS = 40;
const MAX_EVENTS = 100;
const MAX_COUNTERS = 512;
const DB_NAME = 'sa-firebase360-diagnostics-v1';
const number = value => Number.isFinite(value) ? Math.max(0, Math.min(1e9, Math.floor(value))) : 0;
const choice = (set, value, fallback) => set.has(value) ? value : fallback;

export function createFirestoreTracker({ now = Date.now, storage = () => globalThis.indexedDB,
    schedule = fn => setTimeout(fn, 3000), cryptoProvider = () => globalThis.crypto, channelFactory = () => typeof globalThis.BroadcastChannel === 'function' ? new globalThis.BroadcastChannel('sa-firebase360-account-wipe-v1') : null, session = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) } = {}) {
    const startedAt = now();
    let day = Math.floor(startedAt/DAY), counters = {}, recent = [], integrityRounds = [], timer = false;
    let counterSize = 0, overflowEvents = 0, paused = false;
    let database, saving = Promise.resolve(), storageStatus = 'not-yet-saved';
    // F15-A1: attribution by initiating auth context. Raw UID is never serialized.
    // Tokens carry no readable identity and are invalidated by wipe/eviction.
    const accountBuckets = new Map(), sealedBuckets=new Map();
    const retainedDay=at=>Math.floor(at/DAY)-6;
    const eligible=(b,at)=>b?.revision>0&&b.observationDay>=retainedDay(at);
    const accountContextListeners = new Set();
    function subscribeAccountContext(listener){
        if(typeof listener!=='function')return ()=>{};
        accountContextListeners.add(listener);
        return ()=>accountContextListeners.delete(listener);
    }
    function notifyAccountContext(){
        shadowCircuit=createShadowCircuit();sessionAnomaly=createAnomalyObservation();
        for(const listener of [...accountContextListeners])try{listener();}catch(_){}
    }
    let activeUid = null, generation = 0, tokens = new WeakMap();
    let shadowCircuit=createShadowCircuit(),sessionAnomaly=createAnomalyObservation();
    let unattributed = {},bucketSequence=0,accountSaving=Promise.resolve(),accountStorageStatus='not-yet-saved',accountInvalidated=false,lastAccountSaveDay=null,sealedCoverageLimited=false;
    const accountStorage=createAccountObservationStorage({storage,cryptoProvider,now,startedAt});
    let accountChannel=null;
    function ensureAccountChannel(){
        if(accountChannel)return accountChannel;
        try{
            accountChannel=channelFactory();
            if(accountChannel)accountChannel.onmessage=event=>{
                if(event.data?.type==='account-observations-wiped')accountStorage.onWipeGeneration(event.data.generation,invalidateAccounts);
            };
        }catch(_){}
        return accountChannel;
    }
    function closeAccountChannel(){
        try{accountChannel?.close();}catch(_){}
        accountChannel=null;
    }
    const newBucket = (slot=null) => {
        const key=session+':'+(++bucketSequence);
        return {slot:slot??key,current:{},late:{},overflow:0,at:0,observationDay:null,revision:0,savedRevision:0,key,windows:createAccountWindows(),anomaly:createAnomalyObservation()};
    };
    const localRows=uid=>[...sealedBuckets.values(),...Array.from(accountBuckets,([id,b])=>({uid:id,b}))].filter(row=>uid===undefined||row.uid===uid);
    function seal(uid,b){
        sealedBuckets.set(b.key,{uid,b});
        if(sealedBuckets.size>16){
            void flushAccounts();
            const oldest=sealedBuckets.keys().next().value;
            if(sealedBuckets.get(oldest).b.savedRevision!==sealedBuckets.get(oldest).b.revision)sealedCoverageLimited=true;
            sealedBuckets.delete(oldest);
        }
    }
    function summarizeCounters(rows){
        const total={current:{},late:{},overflow:0};
        for(const row of rows){
            total.overflow+=Number(row.overflow)||0;
            for(const kind of ['current','late'])for(const [key,value] of Object.entries(row[kind]||{})){
                const c=total[kind][key]||(total[kind][key]={events:0,documents:0,durationMs:0,removed:0});
                for(const field of ['events','documents','durationMs','removed'])c[field]+=Number(value[field])||0;
            }
        }
        return total;
    }
    // A saved snapshot is a baseline, not proof that its row remains in the
    // bounded store. Subtract only matching temporal partitions, never revive
    // an evicted prefix when new observations arrive.
    const clone=value=>JSON.parse(JSON.stringify(value));
    function subtractMetrics(current,prior={}){
        return Object.fromEntries(Object.entries(current||{}).map(([key,n])=>[key,Math.max(0,n-(prior?.[key]||0))]));
    }
    function withoutPrefix(row,prior){
        if(!prior)return row;
        const result={...row,overflow:Math.max(0,row.overflow-prior.overflow)};
        for(const kind of ['current','late']){
            result[kind]={};
            for(const [key,metric] of Object.entries(row[kind])){
                const delta=subtractMetrics(metric,prior[kind]?.[key]);
                if(Object.values(delta).some(Boolean))result[kind][key]=delta;
            }
        }
        result.windows={...row.windows,skippedEvents:Math.max(0,row.windows.skippedEvents-prior.windows.skippedEvents)};
        for(const name of ['minute','hour','day']){
            const window=row.windows[name],old=prior.windows[name];
            if(window&&old?.start===window.start)result.windows[name]={...window,current:subtractMetrics(window.current,old.current),late:subtractMetrics(window.late,old.late)};
        }
        result.anomaly={...row.anomaly,bins:{}};
        const sameEpoch=row.anomaly.temporalEpoch===prior.anomaly.temporalEpoch;
        for(const [slot,metrics] of Object.entries(row.anomaly.bins)){
            const delta=subtractMetrics(metrics,sameEpoch?prior.anomaly.bins[slot]:undefined);
            if(Object.values(delta).some(Boolean))result.anomaly.bins[slot]=delta;
        }
        return result;
    }
    function bucketRow(b){
        return {key:b.key,at:b.at,observationDay:b.observationDay,revision:b.revision,current:b.current,late:b.late,overflow:b.overflow,windows:b.windows,anomaly:b.anomaly};
    }
    function invalidateAccounts(){
        paused=true;storageStatus='invalidated';counters={};recent=[];integrityRounds=[];counterSize=0;overflowEvents=0;
        accountInvalidated=true;accountStorage.invalidate();closeAccountChannel();activeUid=null;generation++;tokens=new WeakMap();accountBuckets.clear();sealedBuckets.clear();unattributed={};notifyAccountContext();
    }
    function flushAccounts(){
        if(paused||accountInvalidated||!accountBuckets.size)return accountSaving;
        const at=now();
        for(const [key,{b}] of sealedBuckets)if(!eligible(b,at))sealedBuckets.delete(key);
        const candidates=localRows().filter(({b})=>eligible(b,at)&&b.savedRevision!==b.revision);
        if(!candidates.length&&accountStorageStatus==='saved'&&lastAccountSaveDay===Math.floor(at/DAY))return accountSaving;
        const captured=candidates.map(({uid,b})=>({uid,b,row:clone(bucketRow(b))}));
        accountSaving=accountSaving.catch(()=>{}).then(async()=>{
            if(paused||accountInvalidated)return;
            // Captures remain synchronous for report consistency; baselines
            // are selected only once earlier queued saves have settled.
            const pending=captured.filter(({b,row})=>row.revision>b.savedRevision);
            const rows=pending.map(({uid,b,row})=>({
                uid,...withoutPrefix(row,b.excludedPrefix),
                ...(b.savedSnapshot?{ifEvicted:withoutPrefix(row,b.savedSnapshot)}:{})
            }));
            const result=await accountStorage.save(rows);
            accountStorageStatus=result.status;
            if(accountStorageStatus==='saved'){
                lastAccountSaveDay=Math.floor(at/DAY);
                const rebased=new Set(result.rebasedKeys);
                for(const {b,row} of pending){
                    if(rebased.has(row.key))b.excludedPrefix=b.savedSnapshot;
                    b.savedSnapshot=row;b.savedRevision=row.revision;
                }
            }
            if(accountStorageStatus==='invalidated')invalidateAccounts();
        });
        return accountSaving;
    }
    async function accountReport(){
        const uid=activeUid,epoch=generation;
        if(!uid||accountInvalidated)return {...accountSnapshot(),storageStatus:accountInvalidated?'invalidated':accountStorageStatus};
        await flushAccounts();
        if(uid!==activeUid||epoch!==generation)return {authenticated:false,current:{},late:{},storageStatus:accountInvalidated?'invalidated':'stale-context'};
        const result=await accountStorage.read(uid);
        if(result.status==='invalidated')invalidateAccounts();
        if(uid!==activeUid||epoch!==generation)return {authenticated:false,current:{},late:{},storageStatus:accountInvalidated?'invalidated':'stale-context'};
        const local=accountSnapshot();
        if(result.status!=='saved'||accountStorageStatus!=='saved')return {...local,storageStatus:'memory-only'};
        // Same synchronous cut for local counters, window and detector. The
        // durable row for this bucket may predate events received during await.
        const at=local.anomalies.observedThrough;
        const rows=result.rows.filter(row=>row.observationDay>=retainedDay(at));
        let localUnflushed=false;
        for(const {b:bucket} of localRows(uid)){
            if(!eligible(bucket,at))continue;
            const index=rows.findIndex(row=>row.key===bucket.key);
            if(index<0&&bucket.savedRevision===bucket.revision)continue;
            const fresh=withoutPrefix(bucketRow(bucket),index<0?bucket.savedSnapshot:bucket.excludedPrefix);
            localUnflushed ||= index<0||rows[index].revision!==bucket.revision;
            if(index>=0)rows[index]=fresh;else rows.push(fresh);
        }
        const total=summarizeCounters(rows);
        return {...local,...total,windows:summarizeAccountWindows(rows.map(row=>row.windows),at),
            anomalies:summarizeAnomalies(rows.map(row=>row.anomaly),at,{coverage:['last-saved-other-tabs','local-origin-only',...(result.atCapacity||sealedCoverageLimited?['retention-capacity']:[])]}),scope:'persisted observations, current account, this browser origin; not billing',
            storageStatus:'saved',localUnflushed,retention:{maxSnapshots:80,utcCalendarDays:7,atCapacity:result.atCapacity},
            limitations:'retained durable rows plus genuinely unsaved local observations through sample cutoff; other tabs contribute last saved snapshot; no cross-device aggregation'};
    }
    function setAuthenticatedAccount(uid) {
        if(paused||accountInvalidated)return;
        const next=typeof uid==='string'&&uid.length?uid:null;
        if(next===activeUid)return;
        generation++;
        activeUid=next;
        if(!next){notifyAccountContext();return;}
        ensureAccountChannel();
        void accountStorage.initialize().catch(()=>{});
        const bucket=accountBuckets.get(next)||newBucket();
        accountBuckets.delete(next);
        accountBuckets.set(next,bucket);
        if(accountBuckets.size>16)void flushAccounts();
        while(accountBuckets.size>16) accountBuckets.delete(accountBuckets.keys().next().value);
        notifyAccountContext();
    }
    function captureAccountContext(uid) {
        if(paused||accountInvalidated||!activeUid||uid!==activeUid)return null;
        const token=Object.freeze({});
        tokens.set(token,{uid:activeUid,generation,slot:accountBuckets.get(activeUid)?.slot});
        return token;
    }
    function sameAccountContext(a,b) {
        const x=tokens.get(a),y=tokens.get(b);
        return Boolean(x&&y&&x.uid===y.uid&&x.generation===y.generation&&x.slot===y.slot);
    }
    function addAccountObservation(event,key,token) {
        if(accountInvalidated)return;
        const meta=tokens.get(token);
        let bucket=meta&&accountBuckets.get(meta.uid);
        if(!bucket||bucket.slot!==meta.slot)bucket=null;
        if(bucket){
            const nextDay=Math.floor(event.at/DAY);
            if(bucket.observationDay!==null&&nextDay<bucket.observationDay){
                const kind=meta.generation===generation?'current':'late';
                bucket.revision++;
                recordAccountWindow(bucket.windows,event,kind);
                const quarantine=anomaly=>{
                    recordAnomalyObservation(anomaly,event,kind);
                    anomaly.clockWarning=true;anomaly.stableSince=null;anomaly.bins={};
                };
                quarantine(bucket.anomaly);
                if(kind==='current')quarantine(sessionAnomaly);
                return;
            }
            if(bucket.observationDay!==null&&nextDay>bucket.observationDay){
                const previous=bucket;
                bucket=newBucket(previous.slot);accountBuckets.set(meta.uid,bucket);seal(meta.uid,previous);
            }
            bucket.observationDay??=nextDay;
            bucket.at=Math.max(bucket.at,event.at);bucket.revision++;
            const kind=meta.generation===generation?'current':'late';
            recordAccountWindow(bucket.windows,event,kind);
            recordAnomalyObservation(bucket.anomaly,event,kind);
            if(kind==='current')recordAnomalyObservation(sessionAnomaly,event,kind);
        }
        const partition=bucket?(meta.generation===generation?bucket.current:bucket.late):unattributed;
        if(!partition[key]&&Object.keys(partition).length>=MAX_COUNTERS){
            if(bucket)bucket.overflow+=event.count;
            return;
        }
        const counter=partition[key]||(partition[key]={events:0,documents:0,durationMs:0,removed:0});
        counter.events+=event.count;counter.documents+=event.documents;
        counter.durationMs+=event.durationMs;counter.removed+=event.removed;
    }
    function accountSnapshot() {
        const bucket=activeUid&&accountBuckets.get(activeUid);
        const at=now(),rows=bucket?localRows(activeUid).map(({b})=>b).filter(b=>eligible(b,at)):[], anomalies=summarizeAnomalies(rows.map(b=>b.anomaly),at,{authenticated:Boolean(bucket),coverage:['this-tab-only','local-origin-only',...(sealedCoverageLimited?['retention-capacity']:[])]});
        const sessionSample=summarizeAnomalies(bucket?[sessionAnomaly]:[],at,{authenticated:Boolean(bucket),coverage:['this-tab-only','local-origin-only']});
        const shadow={...evaluateShadowCircuit(shadowCircuit,{...sessionSample,temporalEpoch:sessionAnomaly.temporalEpoch}),observedThrough:at,coverage:sessionSample.coverage};
        return {schema:1,scope:'memory-only, current account, this tab; not billing',
            attribution:'initiating authenticated context; late observations separated; unattributed is tab-wide',
            authenticated:Boolean(bucket),anomalies,shadow,windows:summarizeAccountWindows(rows.map(b=>b.windows),at),...summarizeCounters(rows),
            unattributed:JSON.parse(JSON.stringify(unattributed))};
    }

    const snapshot = () => ({schema:1, session, day, startedAt, at:now(), overflowEvents, counters:JSON.parse(JSON.stringify(counters)), recent:recent.map(e=>({...e})),integrityRounds:integrityRounds.map(sanitizeIntegrityRound)});
    const order = (a,b) => (a.day-b.day) || ((a.at||0)-(b.at||0)) || ((a.startedAt||0)-(b.startedAt||0)) || String(a.key).localeCompare(String(b.key));
    function open() {
        if (database) return database;
        database = new Promise((resolve,reject)=>{
            const idb = storage();
            if (!idb) { reject(Error('unavailable')); return; }
            const req = idb.open(DB_NAME, 2);
            req.onupgradeneeded = () => {
                const db=req.result;
                if(!db.objectStoreNames.contains('sessions'))db.createObjectStore('sessions',{keyPath:'key'});
                if(!db.objectStoreNames.contains('meta'))db.createObjectStore('meta');
            };
            let failed=false;
            req.onsuccess = () => {
                const db = req.result;
                if(failed) { db.close(); return; }
                const reset = () => { if(database===pending) database=null; };
                db.onclose = reset;
                db.onversionchange = () => { db.close(); reset(); };
                resolve(db);
            };
            req.onerror = req.onblocked = () => { failed=true; reject(Error('unavailable')); };
        });
        const pending=database;
        pending.catch(()=>{if(database===pending) database=null;});
        return pending;
    }
    // The aggregate has its own atomic fence in the same database as its rows.
    // Startup admission precedes authentication and never rejoins after wipe.
    const aggregateAdmission=open().then(db=>new Promise((resolve,reject)=>{
        const tx=db.transaction('meta','readonly'),req=tx.objectStore('meta').get('wipeGeneration');
        tx.oncomplete=()=>resolve(req.result??0);
        tx.onabort=tx.onerror=()=>reject(Error('local-storage'));
    }));
    aggregateAdmission.catch(()=>{});
    function persist(value) {
        saving = saving.catch(()=>{}).then(async()=>{
            try {
                const admitted=await aggregateAdmission;
                if(paused)return;
                const db = await open();
                const accepted=await new Promise((resolve,reject)=>{
                    const tx = db.transaction(['meta','sessions'],'readwrite'), store = tx.objectStore('sessions');
                    let valid=false;
                    tx.oncomplete = ()=>resolve(valid);
                    tx.onabort = tx.onerror = () => reject(Error('local-storage'));
                    const fence=tx.objectStore('meta').get('wipeGeneration');
                    fence.onsuccess=()=>{
                    if(paused||!Number.isSafeInteger(admitted)||(fence.result??0)!==admitted)return;
                    valid=true;
                    const key = String(value.day).padStart(8,'0') + ':' + value.session;
                    store.put({...value,key});
                    // One bounded snapshot per tab/day; prune in the same local transaction.
                    // Fast path reads only keys. Full snapshots are read for
                    // chronological eviction only when the 40-row cap is exceeded.
                    const keys=store.getAllKeys();
                    keys.onsuccess=()=>{
                        const cutoff=Math.max(day, Math.floor(now()/DAY))-6;
                        const expired=keys.result.filter(k=>Number(String(k).split(':')[0])<cutoff);
                        for(const k of expired) store.delete(k);
                        if(keys.result.length-expired.length<=MAX_SESSIONS) return;
                        const rows=store.getAll();
                        rows.onsuccess=()=>{
                            const keep=rows.result.filter(r=>r.day>=cutoff);
                            const candidates=keep.filter(r=>r.key!==key).sort(order);
                            for(const r of candidates.slice(0,Math.max(0,keep.length-MAX_SESSIONS))) store.delete(r.key);
                        };
                    };
                    };
                });
                if(!accepted){if(!paused)invalidateAccounts();return;}
                if(!paused)storageStatus = 'saved';
            } catch (err) { if(err?.name==='InvalidStateError') database=null; storageStatus = 'memory-only'; }
        });
        return saving;
    }
    function flush() { return paused ? Promise.resolve() : Promise.all([persist(snapshot()),flushAccounts()]); }
    // Full local wipe must not be undone by a pending telemetry timer.
    async function clear() {
        paused=true; activeUid=null; generation++; tokens=new WeakMap(); accountBuckets.clear(); sealedBuckets.clear(); unattributed={}; counters={}; recent=[]; integrityRounds=[]; counterSize=0; overflowEvents=0;
        notifyAccountContext();
        await Promise.all([saving.catch(()=>{}),accountSaving.catch(()=>{})]);
        const accountsCleared=await accountStorage.clear();
        let aggregateCleared=false;
        try {
            if(!storage())throw Error('unavailable');
            await aggregateAdmission.catch(()=>{});
            const db=await open();
            await new Promise((resolve,reject)=>{
                const tx=db.transaction(['meta','sessions'],'readwrite'),meta=tx.objectStore('meta');
                tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(Error('local-storage'));
                const req=meta.get('wipeGeneration');
                req.onsuccess=()=>{
                    const current=req.result??0;
                    if(!Number.isSafeInteger(current)||current<0||current>=Number.MAX_SAFE_INTEGER){tx.abort();return;}
                    meta.put(current+1,'wipeGeneration');
                    tx.objectStore('sessions').clear();
                };
            });
            aggregateCleared=true;
        }catch(err){if(err?.name==='InvalidStateError')database=null;}
        if(accountsCleared){
            try{ensureAccountChannel()?.postMessage({type:'account-observations-wiped',generation:accountStorage.wipeGeneration()});}catch(_){}
        }
        closeAccountChannel();
        const cleared=accountsCleared&&aggregateCleared;
        storageStatus=cleared?'cleared':'wipe-unverified';
        return cleared;
    }
    function record(input={}, accountContext=undefined) {
        try {
            if(paused) return;
            const nextDay=Math.floor(now()/DAY);
            if(nextDay>day) { void flush(); day=nextDay; counters={}; recent=[]; integrityRounds=[]; counterSize=0; overflowEvents=0; }
            const event = {
                at: now(), module:choice(MODULES,input.module,'other'), operation:choice(OPERATIONS,input.operation,'network'),
                outcome:choice(OUTCOMES,input.outcome,'unknown'), reason:choice(REASONS,input.reason,'direct'),
                documents:number(input.documents), durationMs:number(input.durationMs), removed:number(input.removed), count: Math.max(1,number(input.count)),
                ...(input.error ? {error:choice(ERRORS,input.error,'unknown')} : {})
            };
            const key = [event.module,event.operation,event.outcome,event.reason,...(event.error?[event.error]:[])].join('|');
            if(accountContext!==undefined) { try { addAccountObservation({...event,purpose:input.purpose},key,accountContext); } catch (_) {} }
            if(!counters[key] && counterSize < MAX_COUNTERS) { counters[key]={events:0,documents:0,durationMs:0,removed:0}; counterSize++; }
            const c=counters[key];
            if(c) { c.events += event.count; c.documents += event.documents; c.durationMs += event.durationMs; c.removed += event.removed; }
            else overflowEvents+=event.count;
            recent.push(event); if(recent.length>MAX_EVENTS) recent.shift();
            if (!timer) {
                timer=true;
                try { schedule(()=>{timer=false;void flush();}); }
                catch (_) {timer=false;}
            }
        } catch (_) { /* diagnostic failure must never affect business operations */ }
    }
    function recordIntegrityRound(value) {
        try {
            if(paused)return;
            const round=sanitizeIntegrityRound(value);
            // Async signing can finish after UTC rollover. Don't misattribute it
            // to a different day; the ordinary aggregate remains authoritative.
            const nextDay=Math.floor(now()/DAY);
            if(nextDay>day){void flush();day=nextDay;counters={};recent=[];integrityRounds=[];counterSize=0;overflowEvents=0;}
            if(Math.floor(round.at/DAY)!==day)return;
            if(!round.fixes&&!Object.keys(round.guards).length)return;
            integrityRounds.push(round);
            integrityRounds.sort((a,b)=>a.at-b.at);
            // Prune only the partition that received a new round; avoid
            // copying/signing thousands of retained samples on each guard.
            const matching=integrityRounds.filter(r=>Boolean(r.fixes)===Boolean(round.fixes));
            if(matching.length>INTEGRITY_ROUND_LIMIT)integrityRounds.splice(integrityRounds.indexOf(matching[0]),1);
            if(!timer){
                timer=true;
                try { schedule(()=>{timer=false;void flush();}); }
                catch (_) { timer=false; }
            }
        }catch(_){}
    }
    async function report() {
        await flush();
        let history=[];
        try {
            if(!paused){
                const admitted=await aggregateAdmission,db=await open();
                const result=await new Promise((resolve,reject)=>{
                    const tx=db.transaction(['meta','sessions'],'readonly');
                    let rows=null;
                    tx.oncomplete=()=>resolve(rows);
                    tx.onabort=tx.onerror=()=>reject(Error('local-storage'));
                    const fence=tx.objectStore('meta').get('wipeGeneration');
                    fence.onsuccess=()=>{
                        if(!Number.isSafeInteger(admitted)||(fence.result??0)!==admitted)return;
                        const req=tx.objectStore('sessions').getAll();
                        req.onsuccess=()=>{rows=req.result;};
                    };
                });
                if(result===null)invalidateAccounts();else if(!paused)history=result;
            }
        } catch (err) { if(err?.name==='InvalidStateError') database=null; storageStatus='memory-only'; }
        const latest=snapshot();
        history=history.filter(r=>r.day>=Math.max(day,Math.floor(now()/DAY))-6 && !(r.session===session && r.day===day)).sort(order).slice(-MAX_SESSIONS+1);
        return {schema:1,source:'SDK client observations; NOT billable Firestore metrics',scope:'browser origin, all local sessions; no user identity', storageStatus,retention:{maxSessions:MAX_SESSIONS,days:7,historyAtCapacity:history.length>=MAX_SESSIONS-1},
            sessions:[...history.map(({key,...rest})=>rest),latest]};
    }
    return {record,recordIntegrityRound,flush,report,snapshot,clear,setAuthenticatedAccount,captureAccountContext,sameAccountContext,accountSnapshot,accountReport,subscribeAccountContext,isActive:()=>!paused};
}

export const firestoreTracker=createFirestoreTracker();
export function recordSaveTracking(operation, options={}, context=null) {
    firestoreTracker.record({module:'sync',operation,outcome:'start',reason:
        options?.diagnosticReason==='post-integrity'?'post-integrity':
        options?.localOnly?'local':options?.force?'forced':options?.dateKey||options?.dateKeys?.length?'date':'general'},context);
}
export function recordIntegrityStartTracking(context=null) {
    firestoreTracker.record({module:'sync',operation:'integrity',outcome:'start',reason:'repair'},context);
}
export function recordIntegrityTracking(count, context=null) {
    if(count>0) firestoreTracker.record({module:'sync',operation:'integrity',outcome:'ok',reason:'repair',count},context);
}
export async function downloadFirestoreTracking() {
    const report=await firestoreTracker.report();
    const url=URL.createObjectURL(new Blob([JSON.stringify(report)],{type:'text/plain;charset=utf-8'}));
    try {
        const a=document.createElement('a'); a.href=url; a.download='sa-firebase360-'+new Date().toISOString().slice(0,10)+'.log'; a.style.display='none'; document.body.appendChild(a);
        try { a.click(); } finally { a.remove(); }
    } finally { setTimeout(()=>URL.revokeObjectURL(url),10000); }
}
