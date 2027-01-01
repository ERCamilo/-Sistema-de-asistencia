import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {indexedDBService as boundary} from '../modules/services/IndexedDBService.js';
import {MainSyncStore} from 'actual/services/MainSyncStore.js';
import {bindAuthOwner,resumeForOwner} from 'actual/services/OutboxOwner.js';
import {claimLocalOwnership} from 'actual/services/LocalDataOwner.js';

if(!globalThis.structuredClone)globalThis.structuredClone=value=>require('node:v8').deserialize(require('node:v8').serialize(value));
const store='mainSyncOutbox',uid='fiction-payroll-A';
let db,serial=0;
const bundle={key:'bundle-pause',ownerUid:uid,status:'pending',kind:'payrollClosureBundle',
    ts:100,revision:'r1',schemaVersion:4,closure:{id:'c1',periodEnd:'2026-12-15'},
    employees:[{id:'e1',loans:[{id:'l1',payments:[{id:'p1',amount:250}]}]}],attempts:2};
beforeEach(async()=>{
    localStorage.clear();claimLocalOwnership(uid);bindAuthOwner(()=>uid);expect(resumeForOwner(uid)).toBe(true);
    db=new IndexedDBService('synthetic-payroll-pause-574-'+serial++);await db.init();
    for(const name of ['getAll','update','delete','atomicMutate','acquireLease','renewLease','releaseLease'])
        boundary[name].mockImplementation((...args)=>db[name](...args));
    await db.update(store,bundle);
});
afterEach(()=>{
    MainSyncStore.bumpGeneration();
    db.db?.close();localStorage.clear();
});

function guards(overrides={}) {
    return {hasSession:()=>true,isApplyingRemote:()=>false,isPaused:()=>false,
        savePayrollEmployees:jest.fn(async()=>{}),savePayrollClosure:jest.fn(async()=>{}),
        onCloudResult:jest.fn(),...overrides};
}
test('transient pause between payroll stages never acknowledges an unsent closure; retry completes both',async()=>{
    let pause=false,observed=false;
    const g=guards({
        savePayrollEmployees:jest.fn(async()=>{pause=true;}),
        isPaused:()=>{
            if(!pause)return false;
            observed=true;
            queueMicrotask(()=>{pause=false;});
            return true;
        }
    });
    await MainSyncStore.flush(g);
    expect(observed).toBe(true);
    expect(g.savePayrollEmployees).toHaveBeenCalledTimes(1);
    expect(g.savePayrollClosure).not.toHaveBeenCalled();
    expect(g.onCloudResult).not.toHaveBeenCalled();
    expect(await db.get(store,bundle.key)).toEqual(bundle);
    g.savePayrollEmployees.mockResolvedValue(undefined);
    await MainSyncStore.flush(g);
    expect(g.savePayrollEmployees).toHaveBeenCalledTimes(2);
    expect(g.savePayrollClosure).toHaveBeenCalledTimes(1);
    expect(g.savePayrollClosure).toHaveBeenCalledWith(bundle.closure);
    expect(await db.getAll(store)).toEqual([]);
    expect(g.onCloudResult).toHaveBeenCalledTimes(1);
    expect(g.onCloudResult).toHaveBeenCalledWith(true,null,bundle);
});
test('persistent pause keeps exact pending bundle and does not acknowledge',async()=>{
    let pause=false;
    const g=guards({savePayrollEmployees:jest.fn(async()=>{pause=true;}),isPaused:()=>pause});
    await MainSyncStore.flush(g);
    expect(g.savePayrollClosure).not.toHaveBeenCalled();
    expect(g.onCloudResult).not.toHaveBeenCalled();
    expect(await db.get(store,bundle.key)).toEqual(bundle);
    pause=false;g.savePayrollEmployees.mockResolvedValue(undefined);
    await MainSyncStore.flush(g);
    expect(g.savePayrollClosure).toHaveBeenCalledTimes(1);
    expect(await db.getAll(store)).toEqual([]);
});
test('full bundle is removed and acknowledged only after closure resolves',async()=>{
    let finish,started;
    const began=new Promise(r=>{started=r;});
    const closureHold=new Promise(r=>{finish=r;});
    const g=guards({savePayrollClosure:jest.fn(async()=>{started();return closureHold;})});
    const flush=MainSyncStore.flush(g);
    await began;
    expect(await db.get(store,bundle.key)).toEqual(bundle);
    expect(g.onCloudResult).not.toHaveBeenCalled();
    finish();await flush;
    expect(await db.getAll(store)).toEqual([]);
    expect(g.onCloudResult).toHaveBeenCalledWith(true,null,bundle);
});
