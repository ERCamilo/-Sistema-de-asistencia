// Fixed-size UTC calendar buckets, not rolling quotas or billed metrics.
// Outcomes are observed at delivery/completion time; initiating auth context
// determines attribution, and delayed observations remain separate.
const DURATIONS=Object.freeze({minute:60000,hour:3600000,day:86400000});
const READS=new Set(['getDoc','getDocFromServer','getDocs','transaction-read','listen-delivery']);
const MUTATIONS=new Set(['setDoc','updateDoc','deleteDoc','transaction-write','batch-write']);
const TOP_LEVEL=new Set(['getDoc','getDocFromServer','getDocs','setDoc','updateDoc','deleteDoc','listen','transaction','batch']);
const ORIGINS={server:'serverDocuments',cache:'cacheDocuments',pending:'pendingDocuments',unknown:'unknownDocuments'};
const METRICS=['serverDocuments','cacheDocuments','pendingDocuments','unknownDocuments','readAttempts','directMutationAttempts','mutationsConfirmed','directDeletesConfirmed','errors','listenerStarts','listenerStops','listenerDeliveries','transactionAttempts','transactionRequests','batchRequests','saveRequests','saveExecutes','localSaveRequests','postIntegritySaveRequests','integrityRounds','integrityFixes'];
const empty=()=>Object.fromEntries(METRICS.map(key=>[key,0]));
const startOf=(at,duration)=>Math.floor(at/duration)*duration;
const add=(a,b)=>Math.min(Number.MAX_SAFE_INTEGER,a+(Number.isFinite(b)&&b>0?b:0));
export const createAccountWindows=()=>({version:2,lastAt:null,clockWarning:false,skippedEvents:0});
function delta(event){
    const d={}, {operation:op,outcome,reason,count,documents}=event;
    if(READS.has(op)&&Object.hasOwn(ORIGINS,outcome))d[ORIGINS[outcome]]=documents;
    if(READS.has(op)&&op!=='listen-delivery'&&outcome==='attempt')d.readAttempts=count;
    if(['setDoc','updateDoc','deleteDoc'].includes(op)&&outcome==='attempt')d.directMutationAttempts=count;
    if(MUTATIONS.has(op)&&outcome==='ok')d.mutationsConfirmed=documents;
    if(op==='deleteDoc'&&outcome==='ok')d.directDeletesConfirmed=documents;
    if(TOP_LEVEL.has(op)&&outcome==='error')d.errors=count;
    if(op==='listen'&&outcome==='start')d.listenerStarts=count;
    if(op==='listen'&&outcome==='stop')d.listenerStops=count;
    if(op==='listen-delivery')d.listenerDeliveries=count;
    if(op==='transaction'&&outcome==='start'&&reason==='transaction')d.transactionAttempts=count;
    if(op==='transaction'&&outcome==='attempt')d.transactionRequests=count;
    if(op==='batch'&&outcome==='attempt')d.batchRequests=count;
    if(op==='save-request'){
        d.saveRequests=count;
        if(reason==='local')d.localSaveRequests=count;
        if(reason==='post-integrity')d.postIntegritySaveRequests=count;
    }
    if(op==='save-execute')d.saveExecutes=count;
    if(op==='integrity'&&outcome==='start')d.integrityRounds=count;
    if(op==='integrity'&&outcome==='ok')d.integrityFixes=count;
    return d;
}
export function recordAccountWindow(accumulator,event,kind){
    const at=event.at;
    if(!Number.isFinite(at)||(accumulator.lastAt!==null&&at<accumulator.lastAt)){
        accumulator.clockWarning=true;accumulator.skippedEvents=add(accumulator.skippedEvents,event.count);return;
    }
    accumulator.lastAt=at;
    const d=delta(event);
    for(const [name,duration] of Object.entries(DURATIONS)){
        const start=startOf(at,duration);
        if(accumulator[name]?.start!==start)accumulator[name]={start,current:empty(),late:empty()};
        const target=accumulator[name][kind];
        for(const [key,value] of Object.entries(d))target[key]=add(target[key],value);
    }
}
export function summarizeAccountWindows(states,at){
    const result={schema:2,basis:'UTC calendar intervals; observed, not billed',
        clockWarning:false,skippedEvents:0,legacySnapshots:0,logicalLegacySnapshots:0};
    for(const [name,duration] of Object.entries(DURATIONS)){
        const start=startOf(at,duration);
        result[name]={start,end:start+duration,current:empty(),late:empty()};
    }
    for(const accumulator of states){
        if(![1,2].includes(accumulator?.version)){result.legacySnapshots++;continue;}
        if(accumulator.version===1)result.logicalLegacySnapshots++;
        result.clockWarning ||= Boolean(accumulator.clockWarning);
        result.skippedEvents=add(result.skippedEvents,accumulator.skippedEvents);
        if(accumulator.lastAt!==null&&accumulator.lastAt>at){result.clockWarning=true;continue;}
        for(const name of Object.keys(DURATIONS)){
            if(accumulator[name]?.start!==result[name].start)continue;
            for(const kind of ['current','late'])for(const key of METRICS){
                result[name][kind][key]=add(result[name][kind][key],accumulator[name][kind]?.[key]);
            }
        }
    }
    return result;
}
