import './helpers/installDataOpsWebLocks.js';
import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import { replaceLocalWithCloud } from '../modules/services/DataOps.js';
import { bindAuthOwner, resumeForOwner } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { DATASET_REPLACED_LS_KEY } from '../modules/services/CrossTabDatasetGuard.js';
import { state, stateManager } from '../modules/core/AppState.js';
import { setProjectsEnabled } from '../modules/config/FeatureFlags.js';
import { replaceEntityScope, resetEntityScope } from '../modules/features/projects/EntityProjectScope.js';

if (!globalThis.structuredClone) globalThis.structuredClone = v => JSON.parse(JSON.stringify(v));
const prior = { key:'prior-2025-01-02', employeeId:'prior', date:'2025-01-02', hoursWorked:8, present:true };
const fresh = { key:'fresh-2025-01-02', employeeId:'fresh', date:'2025-01-02', hoursWorked:4, present:true };
const employee = {id:'fresh', name:'Persona ficticia', number:'002'};
let db, saved;

beforeEach(async () => {
    saved={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance,settings:state.settings};
    localStorage.clear();claimLocalOwnership('A');bindAuthOwner(()=> 'A');resumeForOwner('A');
    db=new IndexedDBService('primary-download-preflight-'+Math.random());await db.init();
    await db.update('attendance',prior);
});
afterEach(() => {
    db.db.close();stateManager.silentSetState(saved);
    clearLocalOwnership();bindAuthOwner(undefined);resetEntityScope();setProjectsEnabled(false);localStorage.clear();
});
function deps(source={},attendance={[fresh.key]:fresh}) {
    return {
        fetchFullState:async()=>({settings:{schemaVersion:0},employees:[employee],positions:[],leaders:[],...source}),
        loadSettings:async()=>null,loadEmployees:async()=>[],loadPositions:async()=>[],loadLeaders:async()=>[],
        fetchAllAttendance:async()=>attendance,
        purgeBeforeWipe:jest.fn(async()=>true),
        wipeLocal:jest.fn(async(_current,cloudDownloadToken)=>{
            await db.clear('attendance',{cloudDownloadToken});return {ok:true,errors:[]};
        }),
        persistState:jest.fn(async(raw,replacementGuard,cloudDownloadToken,entityScope)=>db.saveState(raw,{clearFirst:true,entityScope,replacementGuard,cloudDownloadToken})),
        reload:jest.fn(),endWipe:jest.fn()
    };
}

const cases=[
    ['duplicate employee identity', {employees:[employee,{...employee,name:'Otra ficha'}]}, {[fresh.key]:fresh}],
    ['duplicate position identity', {positions:[{id:'p',name:'Cargo A'},{id:'p',name:'Cargo B'}]}, {[fresh.key]:fresh}],
    ['duplicate leader identity', {leaders:[{id:'l',name:'Líder A',number:'1'},{id:'l',name:'Líder B',number:'2'}]}, {[fresh.key]:fresh}],
    ['missing employee identity', {employees:[{name:'Sin identidad'}]}, {[fresh.key]:fresh}],
    ['leader number conflicting in same local scope', {leaders:[{id:'l1',name:'Líder A',number:'1'},{id:'l2',name:'Líder B',number:'1'}]}, {[fresh.key]:fresh}],
    ['duplicate employee/date across different map keys', {}, {[fresh.key]:fresh,'fresh_2025-01-02':{...fresh,key:'fresh_2025-01-02',hoursWorked:6}}],
    ['contradictory embedded attendance key', {employees:[employee,{id:'other',name:'Otra persona'}]}, {[fresh.key]:fresh,'other-2025-01-02':{...fresh,employeeId:'other',hoursWorked:6}}]
];
test.each(cases)('%s refuses before purging or replacing durable local data',async (_name,source,attendance)=>{
    const d=deps(source,attendance);
    const before=localStorage.getItem(DATASET_REPLACED_LS_KEY);
    const result=await replaceLocalWithCloud(d);
    expect(d.purgeBeforeWipe).not.toHaveBeenCalled();
    expect(d.wipeLocal).not.toHaveBeenCalled();
    expect(d.persistState).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
    expect(result).toMatchObject({ok:false,reason:'cloud-primary-identity-conflict'});
    expect(localStorage.getItem(DATASET_REPLACED_LS_KEY)).toBe(before);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(prior)]);
});
test('valid complete source still replaces after preflight',async()=>{
    const d=deps();
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
    expect(d.purgeBeforeWipe).toHaveBeenCalledTimes(1);
    expect(d.persistState).toHaveBeenCalledTimes(1);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(fresh)]);
});

test('two leaders with the same number in different worksites are distinct in multiobra',async()=>{
    setProjectsEnabled(true);
    replaceEntityScope({enabled:true,projectId:'work-one',defaultProjectId:'work-one'});
    const d=deps({leaders:[{id:'l1',number:'1',name:'A',projectId:'work-one'},{id:'l2',number:'1',name:'B',projectId:'work-two'}]});
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
    expect(d.persistState.mock.calls[0][3]).toMatchObject({enabled:true,defaultProjectId:'work-one'});
    expect((await db.getAll('leaders')).map(x=>x.id).sort()).toEqual(['l1','l2']);
});
test('valid legacy separator is preserved without interpreting it as another jornada', async()=>{
    const legacy={...fresh,key:'fresh_2025-01-02'};
    const d=deps({}, {[fresh.key]:legacy});
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(legacy)]);
});
test('later mutation of the source cannot change the prepared record written to storage', async()=>{
    const source={...employee}, row={...fresh};
    const d=deps({employees:[source]},{[row.key]:row});
    d.purgeBeforeWipe.mockImplementation(async()=>{
        source.id='changed-after-preparation';
        row.hoursWorked=99;
        return true;
    });
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
    expect(await db.getAll('employees')).toEqual([expect.objectContaining({id:'fresh'})]);
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining({hoursWorked:4})]);
});
test('a failed durable write does not present the candidate records in app memory',async()=>{
    stateManager.silentSetState({employees:[{id:'prior'}],attendance:{[prior.key]:prior}});
    const d=deps();
    d.persistState.mockImplementation(async()=>{
        expect(state.employees[0].id).toBe('prior');
        expect(state.attendance[prior.key].hoursWorked).toBe(8);
        throw Error('fictional persistence failure');
    });
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'apply-failed'});
    expect(state.employees[0].id).toBe('prior');
    expect(state.attendance[prior.key].hoursWorked).toBe(8);
});
test('nonserializable source aborts before the destructive phase',async()=>{
    const d=deps({employees:[{...employee,loans:[{id:'fixture',amount:BigInt(5)}]}]});
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'fetch-failed'});
    expect(d.purgeBeforeWipe).not.toHaveBeenCalled();
    expect(d.wipeLocal).not.toHaveBeenCalled();
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining(prior)]);
});

test.each(['not-a-date','2025-02-29','2026-02-30','2026-13-01','2026-04-31','2026-1-01'])(
    'invalid calendar date %s cannot begin replacement',async date=>{
        const key='fresh-'+date;
        const d=deps({}, {[key]:{...fresh,key,date}});
        const before=localStorage.getItem(DATASET_REPLACED_LS_KEY);
        expect(await replaceLocalWithCloud(d)).toMatchObject({ok:false,reason:'cloud-primary-identity-conflict'});
        expect(d.purgeBeforeWipe).not.toHaveBeenCalled();
        expect(d.wipeLocal).not.toHaveBeenCalled();
        expect(d.persistState).not.toHaveBeenCalled();
        expect(localStorage.getItem(DATASET_REPLACED_LS_KEY)).toBe(before);
        expect(await db.getAll('attendance')).toEqual([expect.objectContaining(prior)]);
    }
);
test.each(['2024-02-29','2000-02-29','2026-12-31'])('valid calendar date %s remains importable',async date=>{
    const key='fresh_'+date;
    const d=deps({}, {[key]:{...fresh,key,date}});
    expect(await replaceLocalWithCloud(d)).toMatchObject({ok:true});
    expect(await db.getAll('attendance')).toEqual([expect.objectContaining({key,date})]);
});
