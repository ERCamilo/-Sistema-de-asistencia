import {createShadowCircuit,evaluateShadowCircuit} from '../modules/services/diagnostics/AccountShadowCircuit.js';
const base=Date.UTC(2026,11,7,12), minute=60000;
const sample=(at,pattern=true,coverage=[])=>({observedThrough:at,start:at-55000,coverage,evidence:{successfulBins:2},totals:{errors:0},signals:pattern?[{code:'repeated-reads',classification:'candidate-pattern'}]:[]});
const step=(c,i,pattern=true,coverage=[])=>evaluateShadowCircuit(c,sample(base+i*minute,pattern,coverage));

test('sustained patterns increase hypothetical cooldown with bounded jitter and never schedule tasks',()=>{
    const c=createShadowCircuit({random:()=>0.5});
    expect(step(c,0).recoveryPlan.status).toBe('idle');
    const reduced=step(c,1).recoveryPlan;
    expect(reduced).toMatchObject({status:'cooldown',delayMs:16875,level:1,enforced:false});
    const protection=step(c,2).recoveryPlan;
    expect(protection.delayMs).toBe(33750);
    const repeated=step(c,3).recoveryPlan;
    expect(repeated.delayMs).toBe(67500);
    expect(step(c,4).recoveryPlan.delayMs).toBe(120000);
    expect(step(c,5).recoveryPlan.delayMs).toBe(120000);
    expect(repeated).toMatchObject({maxSuggestedConcurrent:1,actualScheduled:0});
});

test('duplicate or overlapping observations do not extend backoff or count as another failure',()=>{
    const c=createShadowCircuit({random:()=>0});
    step(c,0);const first=step(c,1).recoveryPlan;
    expect(first).toMatchObject({status:'cooldown',level:1});
    expect(step(c,1).recoveryPlan).toEqual(first);
    expect(evaluateShadowCircuit(c,sample(base+minute+5000)).recoveryPlan).toEqual(first);
});

test('quiet evidence is not a successful retry; recovery waits for cooldown and suggests one task at a time',()=>{
    const c=createShadowCircuit({random:()=>0});
    for(let i=0;i<5;i++)step(c,i);
    const firstQuiet=step(c,5,false);
    expect(firstQuiet.stage).toBe('recovery');
    expect(firstQuiet.recoveryPlan.status).toBe('cooldown');
    const secondQuiet=step(c,6,false);
    expect(secondQuiet.stage).toBe('normal');
    expect(secondQuiet.recoveryPlan.status).toBe('idle');
    expect(secondQuiet.recoveryPlan.actualScheduled).toBe(0);
    expect(secondQuiet.recoveryPlan.confirmedRecoveries).toBe(0);
});

test('relapse during recovery increases cooldown instead of resetting to shortest delay',()=>{
    const c=createShadowCircuit({random:()=>0});
    step(c,0);step(c,1);step(c,2);const recovery=step(c,3,false);
    expect(recovery.recoveryPlan.status).toBe('review-one');
    const relapse=step(c,4,true);
    expect(relapse.stage).toBe('warning');
    expect(relapse.recoveryPlan.level).toBe(3);
    expect(relapse.recoveryPlan.delayMs).toBe(60000);
});

test('unknown evidence, stale sampling and backward time discard plan; no false permission',()=>{
    const c=createShadowCircuit({random:()=>0});
    step(c,0);step(c,1);
    expect(step(c,2,true,['clock-warning']).recoveryPlan.status).toBe('unavailable');
    expect(step(c,3).recoveryPlan.status).toBe('idle');
    step(c,4);
    expect(step(c,8).recoveryPlan.status).toBe('idle');
    expect(step(c,7).recoveryPlan.status).toBe('unavailable');
});


test('jitter is bounded and deterministic for injected randomness; invalid randomness falls back safely',()=>{
    for(const [random,expected] of [[()=>0,15000],[()=>1,18750],[()=>NaN,15000],[()=>{throw Error('fixture');},15000]]){
        const c=createShadowCircuit({random});step(c,0);
        expect(step(c,1).recoveryPlan.delayMs).toBe(expected);
    }
});

test('tracker account switch clears recovery plan without touching pending work',async()=>{
    const {createFirestoreTracker}=await import('../modules/services/diagnostics/FirestoreTracking.js');
    let t=base;
    const tr=createFirestoreTracker({now:()=>t,storage:()=>undefined,schedule:()=>{},channelFactory:()=>null});
    tr.setAuthenticatedAccount('A');
    for(let round=0;round<3;round++){
        for(let i=0;i<4;i++){
            tr.record({module:'attendance',operation:'getDocs',outcome:'attempt',count:20},tr.captureAccountContext('A'));t+=5000;
        }
        const plan=tr.accountSnapshot().shadow.recoveryPlan;
        expect(plan.level).toBe(round);
        t+=40000;
    }
    tr.setAuthenticatedAccount('B');
    expect(tr.accountSnapshot().shadow.recoveryPlan).toMatchObject({status:'unavailable',level:0,actualScheduled:0});
    tr.setAuthenticatedAccount('A');
    expect(tr.accountSnapshot().shadow.recoveryPlan.level).toBe(0);
    await tr.clear();
    expect(tr.accountSnapshot().shadow.recoveryPlan.status).toBe('unavailable');
});
