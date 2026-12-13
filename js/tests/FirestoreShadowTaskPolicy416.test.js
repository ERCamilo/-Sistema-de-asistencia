import { classifyShadowTask, describeShadowTasks } from '../modules/services/diagnostics/AccountShadowTaskPolicy.js';

const shadow=stage=>({mode:'shadow',enforced:false,stage});
const idle={background:true,visibleDemand:false,activeWorkflow:false,pendingWork:false,verifiedRedundant:true};
test('essential and safety operations always continue even with protection and supplied idle flags',()=>{
    for(const task of ['attendance','local-persistence','outbox-drain','pending-deletes','integrity','restore','pre-restore-backup','manual-sync','payroll','active-petty-cash','receipt-queue','listener-teardown','automatic-backup','backup-retention','auth-reconciliation']){
        expect(classifyShadowTask(task,idle,shadow('protection'))).toMatchObject({classification:'protected',recommendation:'continue',enforced:false});
    }
});
test('unknown tasks never qualify from collection or name similarity',()=>{
    for(const task of ['snapshots','pettyCash','getDocs','__proto__','future-task',null]){
        expect(classifyShadowTask(task,idle,shadow('protection'))).toMatchObject({classification:'unknown',recommendation:'continue',enforced:false});
    }
});
test('only explicitly redundant unattended snapshot-list refresh is a candidate',()=>{
    expect(classifyShadowTask('snapshot-list-refresh',idle,shadow('reduced'))).toMatchObject({classification:'conditional',recommendation:'consider-defer'});
    for(const context of [{},{...idle,visibleDemand:true},{...idle,activeWorkflow:true},{...idle,pendingWork:true},{...idle,verifiedRedundant:false},{...idle,background:false}]){
        expect(classifyShadowTask('snapshot-list-refresh',context,shadow('protection')).recommendation).toBe('continue');
    }
    expect(classifyShadowTask('snapshot-list-refresh',idle,shadow('warning')).recommendation).toBe('continue');
});
test('idle cash listener reopening is review-only, not an instruction to close or skip subscription',()=>{
    expect(classifyShadowTask('idle-petty-cash-reopen',idle,shadow('protection')).recommendation).toBe('review-existing-idle-policy');
    expect(classifyShadowTask('idle-petty-cash-reopen',{...idle,pendingWork:true},shadow('protection')).recommendation).toBe('continue');
    expect(classifyShadowTask('idle-petty-cash-reopen',idle,shadow('reduced')).recommendation).toBe('continue');
});
test('recovery, invalid shadow and missing context do not suggest defer; catalog never asserts actual demand',()=>{
    for(const decision of [shadow('recovery'),shadow('normal'),shadow('unknown'),{mode:'live',enforced:true,stage:'protection'},null]){
        expect(classifyShadowTask('snapshot-list-refresh',idle,decision).recommendation).toBe('continue');
    }
    const catalog=describeShadowTasks(shadow('protection'));
    expect(catalog.mode).toBe('shadow');
    expect(catalog.liveClassification).toBe(false);
    expect(catalog.candidates.map(t=>t.task)).toEqual(['snapshot-list-refresh','idle-petty-cash-reopen']);
    expect(catalog.candidates.every(t=>t.recommendation==='continue')).toBe(true);
});
