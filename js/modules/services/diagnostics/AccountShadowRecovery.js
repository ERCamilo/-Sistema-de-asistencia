// Pure advisory recovery plan. No timers, jobs, retry execution or SDK calls.
const BASE=15000,MAX=120000,MAX_LEVEL=4;
export const createShadowRecovery=()=>({level:0,delayMs:0,reviewAfter:null});
export function increaseShadowCooldown(plan,at,random=Math.random){
    const level=Math.min(MAX_LEVEL,plan.level+1);
    const base=Math.min(MAX,BASE*2**(level-1));
    let unit=0;
    try{const value=random();if(Number.isFinite(value))unit=Math.max(0,Math.min(1,value));}catch(_){}
    const delayMs=Math.min(MAX,Math.round(base*(1+unit*0.25)));
    return {level,delayMs,reviewAfter:at+delayMs};
}
export function describeShadowRecovery(plan,stage,at){
    const status=stage==='unknown'?'unavailable':!plan.level?'idle':
        stage==='recovery'&&Number.isFinite(at)&&at>=plan.reviewAfter?'review-one':'cooldown';
    return {schema:1,mode:'shadow',enforced:false,status,
        level:plan.level,delayMs:plan.delayMs,reviewAfter:plan.reviewAfter,
        maxSuggestedConcurrent:1,actualScheduled:0,confirmedRecoveries:0,
        limitation:'hypothetical review of one verified redundant task; not a retry result or permission'};
}
export function canFinishShadowRecovery(plan,at){
    return !plan.level||at>=plan.reviewAfter;
}
