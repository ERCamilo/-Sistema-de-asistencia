import { sanitizeIntegrityRound, summarizeIntegrityRounds, INTEGRITY_ROUND_LIMIT } from '../../services/diagnostics/IntegrityDiagnostics.js';
// Pure aggregation of bounded local observations, not Firestore billing.
const DAY=86400000;
const READS=new Set(['getDoc','getDocFromServer','getDocs','transaction-read','listen-delivery']);
const MUTATIONS=new Set(['setDoc','updateDoc','deleteDoc','transaction-write','batch-write']);
const TOP_LEVEL=new Set(['getDoc','getDocFromServer','getDocs','setDoc','updateDoc','deleteDoc','listen','transaction','batch']);
const ORIGINS=['server','cache','pending','unknown'];
const TIMELINE_OPS=new Set([...READS,...MUTATIONS,...TOP_LEVEL,'save-request','save-execute','integrity','network']);
const TIMELINE_OUTCOMES=new Set([...ORIGINS,'ok','error','start','stop','attempt','queued']);
const TIMELINE_REASONS=new Set(['direct','transaction','batch','initial','change','metadata','delivery','offline','online','forced','date','local','general','post-integrity','repair']);
export const COLLECTION_LABELS=Object.freeze({
    employees:'Empleados',attendance:'Asistencia',pettyCash:'Caja Chica · movimientos',cashPeriods:'Caja Chica · períodos',
    projects:'Caja Chica · proyectos',projectsV1:'Obras',projectRegistryV1:'Registro de obras',projectAliasesV1:'Alias de obras',
    positions:'Puestos',leaders:'Líderes',payrollClosures:'Cierres de nómina',payrollClosureClaims:'Control de cierres',
    snapshots:'Respaldos',mirror:'Datos principales',settings:'Configuración',other:'Otros',sync:'Sincronización'
});
const COLORS=['#22b8cf','#818cf8','#f5b544','#34d399','#c084fc','#fb7185','#94a3b8'];
const safe=n=>Number.isFinite(n)&&n>0?Math.min(Number.MAX_SAFE_INTEGER,Math.floor(n)):0;
const sum=(a,b)=>Math.min(Number.MAX_SAFE_INTEGER,a+b);
const empty=()=>({reads:0,writes:0,errors:0,fixes:0,listenStart:0,listenStop:0,online:0,offline:0,removed:0,saveRequests:0,saveExecutes:0,origins:{server:0,cache:0,pending:0,unknown:0},modules:{},overflow:0});
function merge(t,session){
    t.overflow=sum(t.overflow,safe(session.overflowEvents));
    for(const [key,c] of Object.entries(session.counters||{})){
        const [raw,op,outcome,reason]=key.split('|');
        const module=Object.hasOwn(COLLECTION_LABELS,raw)?raw:'other';
        const n=safe(c?.events),docs=safe(c?.documents);
        const mod=t.modules[module]||(t.modules[module]={reads:0,writes:0});
        if(READS.has(op)&&ORIGINS.includes(outcome)){
            t.reads=sum(t.reads,docs); mod.reads=sum(mod.reads,docs); t.origins[outcome]=sum(t.origins[outcome],docs);
            if(op==='listen-delivery') t.removed=sum(t.removed,safe(c.removed));
        }
        if(MUTATIONS.has(op)&&outcome==='ok'){t.writes=sum(t.writes,docs);mod.writes=sum(mod.writes,docs);}
        if(TOP_LEVEL.has(op)&&outcome==='error') t.errors=sum(t.errors,n);
        if(op==='integrity'&&outcome==='ok')t.fixes=sum(t.fixes,n);
        if(op==='listen'&&outcome==='start')t.listenStart=sum(t.listenStart,n);
        if(op==='listen'&&outcome==='stop')t.listenStop=sum(t.listenStop,n);
        if(op==='network'&&reason==='online')t.online=sum(t.online,n);
        if(op==='network'&&reason==='offline')t.offline=sum(t.offline,n);
        if(op==='save-request')t.saveRequests=sum(t.saveRequests,n);
        if(op==='save-execute')t.saveExecutes=sum(t.saveExecutes,n);
    }
    return t;
}
const aggregate=rows=>rows.reduce(merge,empty());
const hasEvents=s=>Object.values(s.counters||{}).some(c=>safe(c?.events)>0)||safe(s.overflowEvents)>0||(Array.isArray(s.integrityRounds)&&s.integrityRounds.length>0);
const dayLabel=d=>new Date(d*DAY).toISOString().slice(5,10).split('-').reverse().join('/');
export function buildFirebaseDiagnostics(report,range='today',metric='reads',now=Date.now()){
    const today=Math.floor(now/DAY);
    const all=(Array.isArray(report?.sessions)?report.sessions:[]).filter(s=>s&&Number.isInteger(s.day)&&Math.abs(s.day-today)<=7);
    const latest=all.at(-1);
    const matchingRows=all.filter(s=>hasEvents(s)&&(range==='session'?s.session===latest?.session:range==='week'?s.day>=today-6&&s.day<=today:s.day===today));
    const last=range==='session'?Math.max(today,...matchingRows.map(s=>s.day)):today;
    const first=range==='week'?today-6:range==='session'?Math.max(last-6,Math.min(last,...matchingRows.map(s=>s.day))):today;
    const rows=matchingRows.filter(s=>s.day>=first&&s.day<=last);
    const sessionWindowLimited=range==='session'&&matchingRows.length!==rows.length;
    const totals=aggregate(rows);
    const mode=metric==='writes'?'writes':'reads';
    const breakdown=Object.entries(totals.modules).map(([id,m])=>({id,label:COLLECTION_LABELS[id],value:m[mode]})).filter(m=>m.value>0).sort((a,b)=>b.value-a.value||a.id.localeCompare(b.id));
    // Keep minor collections visible in the textual breakdown. Aggregate them
    // into a sixth series so narrow plots and tiny arcs remain usable.
    const categories=breakdown.slice(0,5).map((m,i)=>({...m,color:COLORS[i]}));
    const tail=breakdown.slice(5);
    if(tail.length)categories.push({id:'remaining',label:'Otras colecciones',value:tail.reduce((a,m)=>sum(a,m.value),0),color:COLORS[6]});
    const days=Array.from({length:last-first+1},(_,i)=>{
        const day=first+i,matching=rows.filter(s=>s.day===day),t=aggregate(matching);
        const vals=categories.map(c=>c.id==='remaining'?tail.reduce((a,m)=>sum(a,t.modules[m.id]?.[mode]||0),0):t.modules[c.id]?.[mode]||0);
        return {day,label:dayLabel(day),short:dayLabel(day),hasData:matching.length>0,vals,esc:0,total:t[mode]};
    });
    const timeline=rows.flatMap(s=>(Array.isArray(s.recent)?s.recent:[]).filter(e=>e&&Number.isFinite(e.at))).sort((a,b)=>b.at-a.at).slice(0,100).map(e=>({
        at:e.at,module:Object.hasOwn(COLLECTION_LABELS,e.module)?COLLECTION_LABELS[e.module]:'Otros',
        operation:TIMELINE_OPS.has(e.operation)?e.operation:'',outcome:TIMELINE_OUTCOMES.has(e.outcome)?e.outcome:'',reason:TIMELINE_REASONS.has(e.reason)?e.reason:'',
        count:safe(e.count),documents:safe(e.documents),removed:safe(e.removed)
    }));
    const integrity=summarizeIntegrityRounds(rows.flatMap(s=>Array.isArray(s.integrityRounds)?s.integrityRounds.slice(-INTEGRITY_ROUND_LIMIT).map(sanitizeIntegrityRound):[]));
    return {totals,breakdown,categories,days,timeline,integrity,sessions:rows.length,storageStatus:report?.storageStatus||'unknown',
        historyAtCapacity:report?.retention?.historyAtCapacity===true,clockWarning:all.some(s=>s.day>today),sessionWindowLimited,range,metric:mode};
}
