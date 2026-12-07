// Provisional observation-only indicators. These thresholds are not budgets,
// billing limits, evidence of causation, or authority to interrupt operations.
const STEP=5000, SLOTS=12;
export const READ_PURPOSES=Object.freeze(['attendance-range','snapshot-catalog','petty-cash-load']);
const purposeMetric=purpose=>'readPurpose:'+purpose;
const METRICS=['serverDocuments','readAttempts','mutationsConfirmed','errors','listenerStarts','listenerStops','integrityRounds','postIntegritySaves','transactionAttempts','transactionRequests','successfulObservations',...READ_PURPOSES.map(purposeMetric)];
const READS=new Set(['getDoc','getDocFromServer','getDocs','transaction-read','listen-delivery']);
const WRITES=new Set(['setDoc','updateDoc','deleteDoc','batch-write','transaction-write']);
const ERROR_OPS=new Set(['getDoc','getDocFromServer','getDocs','setDoc','updateDoc','deleteDoc','listen','batch','transaction']);
const empty=()=>Object.fromEntries(METRICS.map(key=>[key,0]));
const num=n=>Number.isFinite(n)&&n>0?Math.floor(n):0;
const add=(a,b)=>Math.min(Number.MAX_SAFE_INTEGER,num(a)+num(b));
const slotAt=at=>Math.floor(at/STEP);
export const createAnomalyObservation=()=>({version:3,lastAt:null,clockWarning:false,stableSince:null,temporalEpoch:0,bins:{}});
function delta(event){
    const {operation:op,outcome,reason,count,documents}=event,d={};
    if(READS.has(op)&&outcome==='server')d.serverDocuments=documents;
    if(READS.has(op)&&op!=='listen-delivery'&&outcome==='attempt'){
        d.readAttempts=count;
        if(READ_PURPOSES.includes(event.purpose))d[purposeMetric(event.purpose)]=count;
    }
    if(WRITES.has(op)&&outcome==='ok')d.mutationsConfirmed=documents;
    if(ERROR_OPS.has(op)&&outcome==='error')d.errors=count;
    if(op==='listen'&&outcome==='start')d.listenerStarts=count;
    if(op==='listen'&&outcome==='stop')d.listenerStops=count;
    if(op==='integrity'&&outcome==='start')d.integrityRounds=count;
    if(op==='save-request'&&reason==='post-integrity')d.postIntegritySaves=count;
    if(op==='transaction'&&outcome==='start')d.transactionAttempts=count;
    if(op==='transaction'&&outcome==='attempt')d.transactionRequests=count;
    if((READS.has(op)&&op!=='listen-delivery'&&outcome==='server')||(WRITES.has(op)&&outcome==='ok'))d.successfulObservations=count;
    return d;
}
export function recordAnomalyObservation(acc,event,kind){
    const at=event.at;
    if(!Number.isFinite(at)||(acc.lastAt!==null&&at<acc.lastAt)){
        acc.clockWarning=true;acc.stableSince=null;acc.temporalEpoch++;acc.bins={};
        acc.lastAt=Number.isFinite(at)?at:null;return;
    }
    if(acc.clockWarning){
        if(acc.stableSince===null)acc.stableSince=at;
        acc.lastAt=at;
        if(at-acc.stableSince<STEP*SLOTS)return;
        // Start a fresh temporal epoch; never reuse suspect bins.
        acc.clockWarning=false;acc.stableSince=null;acc.bins={};
    }
    const slot=slotAt(at);
    if(acc.lastAt===null||slotAt(acc.lastAt)!==slot){
        for(const key of Object.keys(acc.bins))if(Number(key)<slot-SLOTS+1)delete acc.bins[key];
    }
    acc.lastAt=at;
    if(kind!=='current')return;
    const d=delta(event);
    if(!Object.values(d).some(n=>n>0))return;
    const bin=acc.bins[slot]||(acc.bins[slot]={});
    for(const [key,value] of Object.entries(d))if(value>0)bin[key]=add(bin[key],value);
}
export function summarizeAnomalies(observations,at,{coverage=[],authenticated=true}={}){
    const last=slotAt(at),first=last-SLOTS+1;
    const flags=new Set(coverage),bins=Array.from({length:SLOTS},()=>empty());
    if(!authenticated)flags.add('no-authenticated-account');
    for(const acc of observations){
        if(![1,2,3].includes(acc?.version)){flags.add('pre-anomaly-snapshots');continue;}
        if(acc.clockWarning||acc.lastAt>at){flags.add('clock-warning');continue;}
        for(const [key,values] of Object.entries(acc.bins||{})){
            const slot=Number(key);
            if(!Number.isInteger(slot)||slot<first||slot>last)continue;
            const bin=bins[slot-first];
            for(const metric of METRICS)bin[metric]=add(bin[metric],values?.[metric]);
        }
    }
    const totals=empty();
    for(const bin of bins)for(const metric of METRICS)totals[metric]=add(totals[metric],bin[metric]);
    const active=metric=>bins.filter(b=>b[metric]>0).length;
    const signals=[];
    const signal=(code,classification,metric,threshold,activeBins=0)=>{
        signals.push({code,classification,metric,observed:totals[metric],threshold,activeBins,...(classification==='candidate-pattern'?{causality:'not-established'}:{})});
    };
    if(authenticated){
        // High volume alone can be a legitimate startup, import or restore.
        if(totals.serverDocuments>=500)signal('server-volume','volume','serverDocuments',500);
        if(totals.mutationsConfirmed>=100)signal('mutation-volume','volume','mutationsConfirmed',100);
        // Repetition across time buckets, not just a single large result.
        if(totals.readAttempts>=60&&active('readAttempts')>=4)signal('repeated-reads','candidate-pattern','readAttempts',60,active('readAttempts'));
        if(totals.errors>=10&&active('errors')>=3)signal('repeated-errors','candidate-pattern','errors',10,active('errors'));
        if(totals.listenerStarts>=12&&totals.listenerStops>=8&&active('listenerStarts')>=3&&active('listenerStops')>=3)
            {signal('listener-churn','candidate-pattern','listenerStarts',12,active('listenerStarts'));signals.at(-1).support={listenerStops:totals.listenerStops,stopBins:active('listenerStops')};}
        if(totals.integrityRounds>=3&&totals.postIntegritySaves>=3&&active('integrityRounds')>=3&&active('postIntegritySaves')>=3)
            {signal('integrity-save-cycle','candidate-pattern','postIntegritySaves',3,active('postIntegritySaves'));signals.at(-1).support={integrityRounds:totals.integrityRounds,integrityBins:active('integrityRounds')};}
        if(totals.transactionAttempts>=12&&totals.transactionRequests>0&&totals.transactionAttempts>=totals.transactionRequests*2&&active('transactionAttempts')>=3)
            {signal('transaction-retries','candidate-pattern','transactionAttempts',12,active('transactionAttempts'));signals.at(-1).support={transactionRequests:totals.transactionRequests};}
    }
    const counts=Object.fromEntries(READ_PURPOSES.map(p=>[p,totals[purposeMetric(p)]]));
    const known=Math.min(totals.readAttempts,Object.values(counts).reduce((sum,n)=>add(sum,n),0));
    const readPurpose={total:totals.readAttempts,known,unknown:totals.readAttempts-known,counts};
    return {schema:1,mode:'observation',thresholds:'provisional-fixture-v1',basis:'12 aligned 5-second bins including current; approx 55–60 seconds; current attribution only',
        start:first*STEP,observedThrough:at,totals,signals,readPurpose,evidence:{successfulBins:active('successfulObservations'),successfulObservations:totals.successfulObservations},coverage:[...flags],interpretation:'candidates only; no signal does not certify normal usage'};
}
