import { createFirestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { createShadowCircuit, evaluateShadowCircuit } from '../modules/services/diagnostics/AccountShadowCircuit.js';

const base=Date.UTC(2026,11,7,12);
const minute=60000;
const sample=(at,codes=[],coverage=[])=>({observedThrough:at,start:at-minute+5000,coverage,evidence:{successfulBins:2},totals:{errors:0},
    signals:codes.map(code=>({code,classification:code==='server-volume'?'volume':'candidate-pattern'}))});
const repeated=['repeated-reads'];
const evaluate=(c,t,codes=repeated,coverage=[])=>evaluateShadowCircuit(c,sample(t,codes,coverage));
test('volume alone never escalates; distinct non-overlapping repeated samples escalate gradually',()=>{
    const c=createShadowCircuit();
    expect(evaluate(c,base,['server-volume']).stage).toBe('normal');
    expect(evaluate(c,base+minute).stage).toBe('warning');
    expect(evaluate(c,base+minute).stage).toBe('warning');
    expect(evaluate(c,base+minute+5000).stage).toBe('warning');
    expect(evaluate(c,base+2*minute).stage).toBe('reduced');
    const result=evaluate(c,base+3*minute);
    expect(result.stage).toBe('protection');
    expect(result.mode).toBe('shadow');
    expect(result.enforced).toBe(false);
    expect(result.recommendations).toContain('defer-nonessential-refresh');
});
test('different isolated patterns do not accumulate as one sustained pattern',()=>{
    const c=createShadowCircuit();
    expect(evaluate(c,base).stage).toBe('warning');
    expect(evaluate(c,base+minute,['repeated-errors']).stage).toBe('warning');
    expect(evaluate(c,base+2*minute).stage).toBe('warning');
});
test('missing coverage, stale gaps and backward time reset escalation instead of certifying normal',()=>{
    const c=createShadowCircuit();
    evaluate(c,base);evaluate(c,base+minute);
    expect(evaluate(c,base+2*minute,repeated,['clock-warning']).stage).toBe('unknown');
    expect(evaluate(c,base+3*minute).stage).toBe('warning');
    expect(evaluate(c,base+6*minute).stage).toBe('warning');
    expect(evaluate(c,base+5*minute).stage).toBe('unknown');
});
test('quiet samples enter recovery without instant return to normal; relapse goes back to warning',()=>{
    const c=createShadowCircuit();
    evaluate(c,base);evaluate(c,base+minute);evaluate(c,base+2*minute);
    expect(evaluate(c,base+3*minute,[]).stage).toBe('recovery');
    expect(evaluate(c,base+3*minute+5000,[]).stage).toBe('recovery');
    expect(evaluate(c,base+4*minute,[]).stage).toBe('normal');
    expect(evaluate(c,base+5*minute).stage).toBe('warning');
});
test('tracker simulation is per active session, never a blocking decision, and resets on account switch',async()=>{
    let t=base;
    const tr=createFirestoreTracker({now:()=>t,storage:()=>undefined,schedule:()=>{},channelFactory:()=>null});
    tr.setAuthenticatedAccount('A');
    for(let i=0;i<4;i++){tr.record({module:'attendance',operation:'getDocs',outcome:'attempt',count:20},tr.captureAccountContext('A'));t+=5000;}
    expect(tr.accountSnapshot().shadow.stage).toBe('warning');
    expect(tr.accountSnapshot().shadow.enforced).toBe(false);
    tr.setAuthenticatedAccount('B');
    expect(tr.accountSnapshot().shadow.stage).toBe('unknown');
    tr.setAuthenticatedAccount('A');
    expect(tr.accountSnapshot().shadow.stage).toBe('unknown');
    expect(tr.accountSnapshot().anomalies.totals.readAttempts).toBe(80);
    tr.setAuthenticatedAccount(null);
    expect(tr.accountSnapshot().shadow.stage).toBe('unknown');
});


test('simulated protection does not alter SDK calls, errors, listener delivery or unsubscribe',async()=>{
    const {instrumentFirestore}=await import('../modules/services/diagnostics/TrackedFirestore.js');
    let t=base;
    const tr=createFirestoreTracker({now:()=>t,storage:()=>undefined,schedule:()=>{},channelFactory:()=>null});
    tr.setAuthenticatedAccount('A');
    for(let round=0;round<3;round++){
        for(let i=0;i<4;i++){
            tr.record({module:'attendance',operation:'getDocs',outcome:'attempt',count:20},tr.captureAccountContext('A'));t+=5000;
        }
        expect(tr.accountSnapshot().shadow.stage).toBe(['warning','reduced','protection'][round]);t+=40000;
    }
    const ref={path:'users/A/attendance/fixture'},payload={hours:8};
    const failure=Object.assign(Error('offline'),{code:'unavailable'});
    const unsub=jest.fn(),next=jest.fn(),snap={size:1,metadata:{fromCache:false}};
    const sdk={getDocs:jest.fn().mockResolvedValue(snap),setDoc:jest.fn().mockRejectedValue(failure),
        onSnapshot:jest.fn((r,cb)=>{cb(snap);return unsub;})};
    const api=instrumentFirestore(sdk,tr,()=>t,{getCurrentUid:()=> 'A'});
    expect(await api.getDocs(ref)).toBe(snap);
    await expect(api.setDoc(ref,payload)).rejects.toBe(failure);
    api.onSnapshot(ref,next)();
    expect(sdk.getDocs).toHaveBeenCalledTimes(1);
    expect(sdk.setDoc).toHaveBeenCalledWith(ref,payload);
    expect(next).toHaveBeenCalledWith(snap);
    expect(unsub).toHaveBeenCalledTimes(1);
});
