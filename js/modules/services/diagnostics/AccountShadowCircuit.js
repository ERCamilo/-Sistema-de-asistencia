// F15-B1: advisory simulation only. No business-path hooks, timers, or admission API.
import { describeShadowTasks } from './AccountShadowTaskPolicy.js';
import { createShadowRecovery, increaseShadowCooldown, describeShadowRecovery, canFinishShadowRecovery } from './AccountShadowRecovery.js';
const GAP=120000;
const PATTERNS=new Set(['repeated-reads','repeated-errors','listener-churn','integrity-save-cycle','transaction-retries']);
const RECOMMENDATIONS={
    unknown:[],normal:[],warning:['inspect-repeated-pattern'],
    reduced:['inspect-repeated-pattern','defer-nonessential-refresh'],
    protection:['inspect-repeated-pattern','defer-nonessential-refresh','review-nonessential-listener-reopens'],
    recovery:['review-gradual-resumption']
};
const INVALID_COVERAGE=new Set(['clock-warning','no-authenticated-account','pre-anomaly-snapshots','retention-capacity']);
export const createShadowCircuit=({random=Math.random}={})=>({stage:'unknown',lastAt:null,streak:0,quiet:0,needsRecovery:false,temporalEpoch:null,patterns:[],recovery:createShadowRecovery(),random});
function reset(circuit){
    circuit.stage='unknown';circuit.lastAt=null;circuit.streak=0;circuit.quiet=0;circuit.needsRecovery=false;circuit.patterns=[];circuit.recovery=createShadowRecovery();
}
function result(circuit,reason){
    return {schema:1,mode:'shadow',enforced:false,scope:'active account, this tab, in memory',
        stage:circuit.stage,reason,consecutiveSamples:circuit.streak,quietSamples:circuit.quiet,
        evaluatedAt:circuit.lastAt,patterns:[...circuit.patterns],
        recommendations:[...RECOMMENDATIONS[circuit.stage]],
        taskPolicy:describeShadowTasks({mode:'shadow',enforced:false,stage:circuit.stage}),
        recoveryPlan:describeShadowRecovery(circuit.recovery,circuit.stage,circuit.lastAt),
        protectedOperations:['attendance-capture','durable-pending-writes','integrity','local-persistence'],
        limitations:'on-demand simulation, not continuous monitoring or a quota'};
}
export function evaluateShadowCircuit(circuit,sample){
    const at=sample?.observedThrough,start=sample?.start;
    if(Number.isInteger(sample?.temporalEpoch)&&sample.temporalEpoch!==circuit.temporalEpoch){
        reset(circuit);circuit.temporalEpoch=sample.temporalEpoch;
    }
    if(!Number.isFinite(at)||!Number.isFinite(start)||start>at||
        !Array.isArray(sample?.signals)||!Array.isArray(sample?.coverage)||
        sample.coverage.some(flag=>INVALID_COVERAGE.has(flag))||
        (circuit.lastAt!==null&&at<circuit.lastAt)){
        reset(circuit);return result(circuit,'insufficient-evidence');
    }
    // A gap must not silently count as evidence of sustained activity or quiet.
    if(circuit.lastAt!==null&&at-circuit.lastAt>GAP)reset(circuit);
    // Do not count repeated UI refreshes of the same or overlapping sample.
    if(circuit.lastAt!==null&&start<=circuit.lastAt)return result(circuit,'overlapping-sample');
    const patterns=[...new Set(sample.signals.filter(s=>s?.classification==='candidate-pattern'&&PATTERNS.has(s.code)).map(s=>s.code))].sort();
    circuit.lastAt=at;
    if(patterns.length){
        const common=patterns.filter(code=>circuit.patterns.includes(code));
        circuit.streak=common.length?Math.min(3,circuit.streak+1):1;
        circuit.patterns=common.length?common:patterns;
        circuit.quiet=0;circuit.needsRecovery=true;
        circuit.stage=circuit.streak>=3?'protection':circuit.streak===2?'reduced':'warning';
        if(circuit.streak>=2||circuit.recovery.level>0)circuit.recovery=increaseShadowCooldown(circuit.recovery,at,circuit.random);
        return result(circuit,'candidate-pattern');
    }
    circuit.patterns=[];circuit.streak=0;
    // Quiet requires positive server outcomes, not cache hits, silence,
    // pending operations or the mere passage of time. Recovery additionally
    // requires activity across two distinct bins, no errors or volume signal.
    const successful=sample.evidence?.successfulBins;
    if(!Number.isInteger(successful)||successful<1||
        (circuit.needsRecovery&&(successful<2||sample.totals?.errors!==0||sample.signals.length>0))){
        circuit.stage='unknown';circuit.quiet=0;
        return result(circuit,'insufficient-positive-evidence');
    }
    if(circuit.needsRecovery){
        circuit.quiet=Math.min(2,circuit.quiet+1);
        circuit.stage=circuit.quiet>=2&&canFinishShadowRecovery(circuit.recovery,at)?'normal':'recovery';
        if(circuit.stage==='normal'){circuit.recovery=createShadowRecovery();circuit.needsRecovery=false;}
    }else{circuit.stage='normal';circuit.quiet=0;circuit.recovery=createShadowRecovery();}
    return result(circuit,'no-candidate-pattern-in-sample');
}
