import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const owner='purge-owner',candidate={id:'duplicate',name:'Albañil',projectId:'p1',updatedAt:100},
    master={id:'master',name:'Albañil',projectId:'p1',updatedAt:100};
let db,n=0;
beforeEach(async()=>{
    localStorage.clear();auth.currentUser={uid:owner};claimLocalOwnership(owner);
    db=new IndexedDBService('purge490-'+(++n));await db.init();
    await db.update('positions',candidate);await db.update('positions',master);
});
afterEach(()=>{db.db.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();});
const purge=(isCurrent=()=>true,stillUnused=()=>true)=>db.purgeMergedPositions([{position:candidate,masterId:master.id}],{isCurrent,stillUnused});
test('durable remapped duplicate with existing master and no references can be purged',async()=>{
    await db.update('employees',{id:'e',positions:[master.id],positionSalaries:{[master.id]:250}});
    expect(await purge()).toEqual([candidate.id]);
    expect(await db.get('positions',candidate.id)).toBeUndefined();
    expect(await db.get('positions',master.id)).toEqual(master);
});
test.each([
    ['employees',{id:'e',positionAssignments:{[candidate.id]:{leaderId:'l'}}}],
    ['attendance',{key:'e-2024-01-01',date:'2024-01-01',employeeId:'e',selectedPosition:candidate.id,hoursWorked:8}],
    ['attendance',{key:'e-2024-01-02',date:'2024-01-02',employeeId:'e',positionHours:[{positionId:candidate.id,hours:8}]}],
    ['payrollClosures',{id:'closure',snapshot:{employees:[{id:'e',positionSalaries:{[candidate.id]:250}}]}}]
])('durable reference in %s prevents deletion',async(store,row)=>{
    await db.update(store,row);
    expect(await purge()).toEqual([]);
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
});
test('restore admission by a second connection before transaction defers purge',async()=>{
    const peer=new IndexedDBService(db.dbName);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{
        await init();
        await peer.enqueueRestoreBatch([{kind:'entities',employees:[],positions:[candidate],leaders:[],schemaVersion:4}],owner,'restore-purge');
    });
    try{expect(await purge()).toEqual([]);expect(await db.get('positions',candidate.id)).toEqual(candidate);}
    finally{peer.db.close();}
});
test('durable candidate edited after scheduling or missing master prevents deletion',async()=>{
    await db.update('positions',{...candidate,updatedAt:200,baseSalary:950});
    expect(await purge()).toEqual([]);
    await db.update('positions',candidate);await db.delete('positions',master.id);
    expect(await purge()).toEqual([]);
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
});
test('memory reference reintroduced during read and stale context fail closed',async()=>{
    expect(await purge(()=>true,()=>false)).toEqual([]);
    let current=true;
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();current=false;});
    await expect(purge(()=>current)).rejects.toMatchObject({code:'stale-session'});
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
});
test('unresolved ordinary queue references and foreign-project master prevent purge',async()=>{
    await db.replacePendingOutbox({kind:'daily',status:'pending',ownerUid:owner,dateKey:'2024-01-01',scope:{enabled:false},records:{
        'e-2024-01-01':{employeeId:'e',date:'2024-01-01',selectedPosition:candidate.id}
    }},()=>false);
    expect(await purge()).toEqual([]);
    await db.clear('mainSyncOutbox');
    await db.update('positions',{...master,projectId:'p2'});
    expect(await purge()).toEqual([]);
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
});
test('auth ABA during database initialization rejects the purge',async()=>{
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{
        await init();auth.currentUser={uid:'other'};auth.currentUser={uid:owner};
    });
    await expect(purge()).rejects.toMatchObject({code:'stale-session'});
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
});

test('same name with different durable compensation is not a disposable duplicate',async()=>{
    await db.update('positions',{...master,salaryConfig:{amount:950,period:'day'}});
    expect(await purge()).toEqual([]);
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
});
test('a restore belonging to an explicitly different account is not current-owner evidence',async()=>{
    await db.enqueueRestoreBatch([{kind:'entities',employees:[],positions:[candidate],leaders:[],schemaVersion:4}],'foreign','foreign-purge');
    expect(await purge()).toEqual([candidate.id]);
    expect(await db.get('positions',master.id)).toEqual(master);
});
test('reference change after one delete request aborts the entire batch',async()=>{
    const second={...candidate,id:'duplicate-two'};
    await db.update('positions',second);
    let checks=0;
    await expect(db.purgeMergedPositions([{position:candidate,masterId:master.id},{position:second,masterId:master.id}],{
        stillUnused:()=>++checks<=2
    })).rejects.toThrow('Position reference changed');
    expect(await db.get('positions',candidate.id)).toEqual(candidate);
    expect(await db.get('positions',second.id)).toEqual(second);
});
