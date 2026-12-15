import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {indexedDBService} from '../modules/services/IndexedDBService.js';
import {validateDataIntegrity} from '../modules/services/PersistenceService.js';
import {state} from '../modules/core/AppState.js';
import {auth} from '../modules/data/firebase.js';
import {claimLocalOwnership} from '../modules/services/LocalDataOwner.js';
if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const owner='integrity-owner',day='2026-12-01';
let db,n=0,previous,method;
const snapshot=()=>JSON.parse(JSON.stringify({employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance}));
beforeEach(async()=>{
    localStorage.clear();auth.currentUser={uid:owner};claimLocalOwnership(owner);
    db=new IndexedDBService('integrity490-'+(++n));await db.init();
    previous={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance};
    state.employees=[];state.positions=[{id:'valid',name:'Válido'}];state.leaders=[];
    state.attendance={row:{employeeId:'e',date:day,hoursWorked:8,selectedPosition:'ghost',positionHours:[{positionId:'ghost',hours:8}]}};
    method=indexedDBService.withIntegritySnapshot;
    indexedDBService.withIntegritySnapshot=(...args)=>db.withIntegritySnapshot(...args);
});
afterEach(()=>{
    if(method===undefined)delete indexedDBService.withIntegritySnapshot;else indexedDBService.withIntegritySnapshot=method;
    Object.assign(state,previous);db.db.close();jest.restoreAllMocks();auth.currentUser=null;localStorage.clear();
});
const admit=(service=db,uid=owner)=>service.enqueueRestoreBatch([{kind:'daily',dateKey:day,scope:{enabled:false},records:{
    ['e-'+day]:{employeeId:'e',date:day,hoursWorked:2}
}}],uid,'fixture-integrity');
test('ordinary validation does not modify a retained recovery candidate or original',async()=>{
    await admit();const before=snapshot();
    expect(await validateDataIntegrity('local-save')).toBe(0);
    expect(snapshot()).toEqual(before);
});
test('restore admitted by second connection during initialization prevents all sanitation',async()=>{
    const peer=new IndexedDBService(db.dbName);await peer.init();
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();await admit(peer);});
    try{const before=snapshot();expect(await validateDataIntegrity('local-load')).toBe(0);expect(snapshot()).toEqual(before);}
    finally{peer.db.close();}
});
test('auth ABA before snapshot does not modify memory',async()=>{
    const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();auth.currentUser={uid:'other'};auth.currentUser={uid:owner};});
    const before=snapshot();expect(await validateDataIntegrity('manual')).toBe(0);expect(snapshot()).toEqual(before);
});
test('failed queue read fails closed rather than assuming no pending restoration',async()=>{
    jest.spyOn(db,'init').mockRejectedValueOnce(Error('IDB unavailable'));
    const before=snapshot();expect(await validateDataIntegrity('manual')).toBe(0);expect(snapshot()).toEqual(before);
});
test('without recovery, ordinary sanitation keeps its existing behavior',async()=>{
    expect(await validateDataIntegrity('manual')).toBe(2);
    expect(state.attendance.row.hoursWorked).toBe(8);
    expect(state.attendance.row.positionHours).toEqual([]);
    expect(state.attendance.row.selectedPosition).toBeNull();
});
test('foreign restore does not block current account integrity',async()=>{
    await admit(db,'foreign');expect(await validateDataIntegrity('manual')).toBe(2);
});
test('ambiguous owner and dead restore entries also defer sanitation',async()=>{
    await db.replacePendingOutbox({kind:'daily',status:'dead',restoreId:'dead-fixture',dateKey:day,records:{}},()=>false);
    const before=snapshot();expect(await validateDataIntegrity('local-save')).toBe(0);expect(snapshot()).toEqual(before);
});
test('cancelled callback during admission check cannot sanitize',async()=>{
    let current=true;const init=db.init.bind(db);
    jest.spyOn(db,'init').mockImplementationOnce(async()=>{await init();current=false;});
    const before=snapshot();expect(await validateDataIntegrity('post-mirror',{isCurrent:()=>current})).toBe(0);expect(snapshot()).toEqual(before);
});
test('validation snapshots provide projects and unconfirmed days before any mutation',async()=>{
    await db.update('projects',{id:'p1',name:'Obra fixture',status:'active'});
    await db.replacePendingOutbox({kind:'daily',status:'pending',ownerUid:owner,dateKey:day,records:{}},()=>false);
    const value=await db.withIntegritySnapshot(({projects,unconfirmedDateKeys})=>{
        expect(projects.map(p=>p.id)).toEqual(['p1']);expect(unconfirmedDateKeys.has(day)).toBe(true);return 17;
    },{readProjects:true});
    expect(value).toBe(17);
});
