// Mirror-specific regressions: actual loader, repository and IDB projection.
// No real accounts, server connections or changes to sealed audit files.
import 'fake-indexeddb/auto';
import fs from 'fs';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
import FirebaseService from 'actual/services/FirebaseService.js';
import { auth,getDocs } from '../modules/data/firebase.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { loadAndMigrateEmployees } from '../modules/services/EmployeeLoader.js';
import * as roster from '../modules/services/EmployeesIncomingMerge.js';
if (!globalThis.structuredClone) globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
const e=(id,patch={})=>({id,name:id,updatedAt:100,...patch});
let db,seq=0;
beforeEach(async()=>{
    jest.clearAllMocks();localStorage.clear();auth.currentUser={uid:'mirror-A'};claimLocalOwnership('mirror-A');
    db=new IndexedDBService('mirror-381-'+(++seq));await db.init();
});
afterEach(()=>{db.db?.close();auth.currentUser=null;localStorage.clear();jest.restoreAllMocks();});
test('granular mirror read explicitly includes employee tombstones, ordinary consumer remains active-only',async()=>{
    const marker=e('deleted',{deletedAt:200,updatedAt:200}),active=e('active');
    const snap={forEach:visit=>[marker,active].forEach(data=>visit({data:()=>data}))};
    getDocs.mockResolvedValue(snap);
    expect(await FirebaseService.loadEmployeesIfMigrated({schemaVersion:3})).toEqual([active]);
    expect(await FirebaseService.loadEmployeesIfMigrated({schemaVersion:3},{includeDeleted:true})).toEqual([marker,active]);
});
test('failed granular reads do not substitute frozen inline copies; independent successful catalog still applies',async()=>{
    const result=await loadAndMigrateEmployees({remoteData:{schemaVersion:3,employees:[e('frozen')],positions:[e('frozen-position')],leaders:[e('old-leader')]},
        migrate:async()=>({migrated:false}),loadEmployees:async()=>{throw Error('offline');},
        loadPositions:async()=>null,loadLeaders:async()=>[e('new-leader')]});
    expect(result.error).toBeTruthy();
    expect(result.employees).toBeNull();
    expect(result.positions).toBeNull();
    expect(result.leaders).toEqual([e('new-leader')]);
});
test('mirror uses real merge projection, retains omissions, applies independent records and explicit employee tombstones',async()=>{
    const local={employees:[e('keep'),e('deleted'),e('merge-source')],positions:[e('p1')],leaders:[e('l1')]};
    const incoming={employees:[e('new'),e('deleted',{deletedAt:200,updatedAt:200}),e('merge-source',{deletedAt:200,updatedAt:200,mergedIntoId:'new'})],
        positions:[],leaders:[e('l2')]};
    await db.withRemoteRestoreProjection(['employees','positions','leaders'],projection=>{
        const result=roster.projectIncomingMirrorRoster(projection,local,incoming);
        expect(result.employees.map(x=>x.id).sort()).toEqual(['keep','merge-source','new']);
        expect(result.positions).toEqual(local.positions);
        expect(result.leaders.map(x=>x.id).sort()).toEqual(['l1','l2']);
    });
    // Merge marker source is deferred here; the granular listener owns absorption.
    expect(fs.readFileSync('js/app.js','utf8')).toMatch(/projectIncomingMirrorRoster\(projection,state,loaderResult/);
});
test('mirror does not erase protected durable record or admit withheld candidate',async()=>{
    const original=e('protected',{name:'durable'}),candidate=e('protected',{name:'candidate'});
    await db.update('employees',original);
    await db.enqueueRestoreBatch([{kind:'entities',employees:[candidate,e('withheld')],positions:[],leaders:[],schemaVersion:4}],'mirror-A','mirror-restore');
    await db.withRemoteRestoreProjection(['employees','positions','leaders'],projection=>{
        const result=roster.projectIncomingMirrorRoster(projection,
            {employees:[candidate,e('withheld'),e('independent')],positions:[],leaders:[]},
            {employees:[e('protected',{name:'remote',updatedAt:400}),e('withheld'),e('new')],positions:[],leaders:[]});
        expect(result.employees.map(x=>x.id).sort()).toEqual(['independent','new','protected']);
        expect(result.employees.find(x=>x.id==='protected')).toEqual(original);
    });
});
test('known granular schema also fails closed if migration fails before reads; legacy still supplies its own lists',async()=>{
    const payload={employees:[e('legacy-e')],positions:[e('legacy-p')],leaders:[e('legacy-l')]};
    const deps={migrate:async()=>{throw Error('migration failed');},loadEmployees:jest.fn()};
    const granular=await loadAndMigrateEmployees({remoteData:{...payload,schemaVersion:3},...deps});
    expect(granular).toMatchObject({employees:null,positions:null,leaders:null});
    const legacy=await loadAndMigrateEmployees({remoteData:payload,...deps});
    expect(legacy).toMatchObject(payload);
});
test('when a field is unavailable, merge uses existing local records without mutating them',async()=>{
    const local={employees:[e('keep',{loans:[{id:'loan',principal:900,payments:[]} ]})],positions:[e('p')],leaders:[e('l')]};
    const before=JSON.parse(JSON.stringify(local));
    await db.withRemoteRestoreProjection(['employees','positions','leaders'],projection=>{
        expect(roster.projectIncomingMirrorRoster(projection,local,{employees:null,positions:null,leaders:null})).toEqual(before);
    });
    expect(local).toEqual(before);
});
