import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {buildPayrollClosure,buildPayrollClosureSnapshot} from '../modules/features/payroll/PayrollClosure.js';
import {saveHistoricalClosureRecovery} from '../modules/features/projects/ProjectHistoricalClosureRecovery.js';
import {beginDataOperation,endDataOperation,captureAtomicDownloadAdmission,syncFirebaseMirrorDebounced,
    clearPendingCloudDeletes,clearPendingCloudPositionDeletes,clearPendingCloudLeaderDeletes} from '../modules/services/PersistenceService.js';
import {state,stateManager} from '../modules/core/AppState.js';
import {announceDatasetReplaced,readDatasetReplacement} from '../modules/services/CrossTabDatasetGuard.js';

if(!globalThis.structuredClone)globalThis.structuredClone=x=>JSON.parse(JSON.stringify(x));
let db,source,previous;
function closure(){
    const payload={projectId:'deleted-project',periodStart:'2026-10-01',periodEnd:'2026-10-15',closedAt:400,
        rows:[{_employeeId:'deleted-employee',_number:'34',_employeeName:'Ficticio',_employeePosition:'Albañil',
            _brutoOriginal:1000,_loans:100,_deductions:50,monto:850}]};
    return buildPayrollClosure({...payload,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(payload))});
}
beforeEach(async()=>{
    previous={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB,settings:state.settings};
    stateManager.silentSetState({isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4}});
    localStorage.clear();syncFirebaseMirrorDebounced.discard();
    clearPendingCloudDeletes();clearPendingCloudPositionDeletes();clearPendingCloudLeaderDeletes();
    db=new IndexedDBService('historic-admission-fixture-'+Math.random());await db.init();
    source=closure();await db.update('projects',{id:'target',name:'Obra ficticia',status:'active',createdAt:1});
    await db.update('payrollClosures',source);
});
afterEach(()=>{
    endDataOperation();syncFirebaseMirrorDebounced.discard();db.db?.close();localStorage.clear();stateManager.silentSetState(previous);
});
const options=verifyCloudSource=>({sourceId:source.id,targetProjectId:'target',idb:db,getUid:()=> 'fictional-owner',now:()=>1000,verifyCloudSource});
const verify=async({uid,sourceProjectId})=>({verifiedForUid:uid,sourceProjectId});
const pending=()=>{
    let enter,release;
    const reached=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
    const check=jest.fn(async args=>{enter();await gate;return verify(args);});
    return {reached,release,check};
};

test('historical recovery before its durable row prevents admission without changing finance',async()=>{
    const prior=captureAtomicDownloadAdmission();expect(typeof prior).toBe('function');
    const wait=pending(),result=saveHistoricalClosureRecovery(options(wait.check));
    await wait.reached;
    try{
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);
        expect(await db.getAll('payrollClosures')).toEqual([source]);
        expect(prior()).toBe(false);expect(captureAtomicDownloadAdmission()).toBeNull();
    }finally{wait.release();await result;}
    expect((await result).created).toBe(true);
    const closures=await db.getAll('payrollClosures'),outbox=await db.getAll('mainSyncOutbox');
    expect(closures.find(c=>c.id===source.id)).toEqual(source);
    expect(closures.find(c=>c.id!==source.id).totals).toEqual(source.totals);
    expect(closures.find(c=>c.id!==source.id).paymentRefs).toEqual(source.paymentRefs);
    expect(outbox).toHaveLength(1);expect(await db.getAll('employees')).toEqual([]);
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');expect(prior()).toBe(false);
});
test('new historical recovery during DataOps stops before network and leaves original intact',async()=>{
    const check=jest.fn(verify);beginDataOperation({preservePending:true});
    try{
        await expect(saveHistoricalClosureRecovery(options(check))).rejects.toThrow(/restauración o reparación/);
        expect(check).not.toHaveBeenCalled();
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);expect(await db.getAll('payrollClosures')).toEqual([source]);
    }finally{endDataOperation();}
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
});
test('a replacement started during deferred verification holds the historical copy rather than storing it late',async()=>{
    const wait=pending(),result=saveHistoricalClosureRecovery(options(wait.check));await wait.reached;
    beginDataOperation({preservePending:true});wait.release();
    try{
        await expect(result).rejects.toThrow(/cuenta o la restauración cambió/);
        expect(await db.getAll('mainSyncOutbox')).toEqual([]);expect(await db.getAll('payrollClosures')).toEqual([source]);
    }finally{endDataOperation();}
    expect(typeof captureAtomicDownloadAdmission()).toBe('function');
});
test('failed verification releases the pending admission observation without changing records',async()=>{
    const prior=captureAtomicDownloadAdmission();expect(typeof prior).toBe('function');
    await expect(saveHistoricalClosureRecovery(options(async()=>{throw Error('fixture verification unavailable');}))).rejects.toThrow('fixture verification unavailable');
    expect(prior()).toBe(false);expect(typeof captureAtomicDownloadAdmission()).toBe('function');
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);expect(await db.getAll('payrollClosures')).toEqual([source]);
});

test('a transaction queued before another tab publishes a replacement fence holds at the actual write',async()=>{
    const wait=pending(),result=saveHistoricalClosureRecovery(options(wait.check));await wait.reached;
    let keep=true,signalStarted,signalOpened;
    const started=new Promise(r=>signalStarted=r),opened=new Promise(r=>signalOpened=r);
    const block=db.db.transaction(['mainSyncOutbox'],'readwrite'),store=block.objectStore('mainSyncOutbox');
    const finished=new Promise((resolve,reject)=>{block.oncomplete=resolve;block.onabort=()=>reject(block.error);});
    const limit=Date.now()+3000;
    function spin(){const req=store.get(-1);req.onsuccess=()=>{signalStarted();if(keep&&Date.now()<limit)spin();};}
    spin();await started;
    const originalTransaction=db.db.transaction.bind(db.db);
    db.db.transaction=(stores,mode,...rest)=>{
        const tx=originalTransaction(stores,mode,...rest);
        if(mode==='readwrite'&&Array.isArray(stores)&&stores.includes('payrollClosures')&&stores.includes('mainSyncOutbox'))signalOpened();
        return tx;
    };
    wait.release();await opened;
    try{
        expect(announceDatasetReplaced('cloud-download-preparing',{
            expectedReplacementToken:readDatasetReplacement(),
            downloadContext:{uid:'fictional-owner',owner:'fictional-owner',revision:'fixture-revision',localCommitId:'fixture-replacement'}
        })).toBe(true);
    }finally{keep=false;await finished;}
    await expect(result).rejects.toMatchObject({code:'stale-intent'});
    expect(await db.getAll('payrollClosures')).toEqual([source]);expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});
