// Advisory catalog, not an admission gate. Purpose is explicit; a collection
// name or raw SDK method cannot establish that an operation is expendable.
const PROTECTED=new Set([
    'attendance','local-persistence','outbox-drain','pending-deletes','integrity',
    'restore','pre-restore-backup','manual-sync','payroll','active-petty-cash',
    'receipt-queue','listener-teardown','automatic-backup','backup-retention','auth-reconciliation'
]);
const CANDIDATES=['snapshot-list-refresh','idle-petty-cash-reopen'];
const validShadow=shadow=>shadow?.mode==='shadow'&&shadow.enforced===false;
export function classifyShadowTask(task,context,shadow){
    const classification=PROTECTED.has(task)?'protected':CANDIDATES.includes(task)?'conditional':'unknown';
    const result={task:classification==='unknown'?'unknown':task,classification,recommendation:'continue',enforced:false};
    if(classification!=='conditional'||!validShadow(shadow))return result;
    // Missing facts must never be interpreted as idle, redundant or safe.
    if(context?.background!==true||context.visibleDemand!==false||context.activeWorkflow!==false||
        context.pendingWork!==false||context.verifiedRedundant!==true)return result;
    if(task==='snapshot-list-refresh'&&['reduced','protection'].includes(shadow.stage))
        result.recommendation='consider-defer';
    if(task==='idle-petty-cash-reopen'&&shadow.stage==='protection')
        result.recommendation='review-existing-idle-policy';
    return result;
}
export function describeShadowTasks(shadow){
    return {schema:1,mode:'shadow',enforced:false,liveClassification:false,
        candidates:CANDIDATES.map(task=>classifyShadowTask(task,null,shadow)),
        protected:[...PROTECTED]};
}
