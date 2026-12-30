import { auth } from '../modules/data/firebase.js';
import { state } from '../modules/core/AppState.js';
import { firestoreTracker } from '../modules/services/diagnostics/FirestoreTracking.js';
import { saveApplicationData, flushPendingSave, beginFullImportIsolation, endFullImportIsolation, resumeSuspendedSaveOptions, validateDataIntegrity } from '../modules/services/PersistenceService.js';

const login=uid=>{auth.currentUser=uid?{uid}:null;firestoreTracker.setAuthenticatedAccount(uid);};
const windowCounts=()=>firestoreTracker.accountSnapshot().windows.minute;
let previous;
beforeEach(()=>{
    previous={isDataLoaded:state.isDataLoaded,useIndexedDB:state.useIndexedDB,employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance,settings:state.settings};
    state.isDataLoaded=true;state.useIndexedDB=false;
    state.employees=[];state.positions=[];state.leaders=[];state.attendance={};state.settings={};
});
afterEach(()=>{flushPendingSave();login(null);Object.assign(state,previous);});
const opts={localOnly:true,skipValidation:true,skipLocalUpdatedAtStamp:true};

test('debounced save remains attributed to initiating account after auth changes',()=>{
    login('late-A');saveApplicationData(opts);
    login('late-B');flushPendingSave();
    expect(windowCounts().current.saveExecutes).toBe(0);
    login('late-A');
    expect(windowCounts().current.saveRequests).toBe(1);
    expect(windowCounts().late.saveExecutes).toBe(1);
});

test('same-account coalescing counts requests separately from one execution',async()=>{
    login('same-A');saveApplicationData(opts);saveApplicationData(opts);
    await saveApplicationData({...opts,immediate:true});
    expect(windowCounts().current).toMatchObject({saveRequests:3,saveExecutes:1,localSaveRequests:3});
});

test('coalesced requests from different auth contexts do not attribute execution to either account',async()=>{
    login('mixed-A');saveApplicationData(opts);
    login('mixed-B');await saveApplicationData({...opts,immediate:true});
    expect(windowCounts().current).toMatchObject({saveRequests:1,saveExecutes:0});
    login('mixed-A');expect(windowCounts().current.saveExecutes).toBe(0);
    expect(firestoreTracker.accountSnapshot().unattributed['sync|save-execute|start|local'].events).toBeGreaterThan(0);
});

test('suspended save preserves context through rollback and resumed request',()=>{
    login('suspended-A');saveApplicationData(opts);
    const suspended=beginFullImportIsolation();login('suspended-B');endFullImportIsolation({commit:false});
    resumeSuspendedSaveOptions(suspended);
    expect(windowCounts().current.saveExecutes).toBe(0);
    login('suspended-A');expect(windowCounts().late.saveExecutes).toBe(1);
});

test('integrity scan and repairs are logical observations, not confirmed writes',async()=>{
    login('integrity-A');state.positions=[{id:'known',name:'Known'}];
    state.attendance={row:{employeeId:'fixture',date:'2026-11-11',selectedPosition:'missing',positionHours:[{positionId:'missing',hours:8}]}};
    expect(await validateDataIntegrity('manual')).toBe(2);
    expect(windowCounts().current).toMatchObject({integrityRounds:1,integrityFixes:2,mutationsConfirmed:0});
    await validateDataIntegrity('manual');
    expect(windowCounts().current).toMatchObject({integrityRounds:2,integrityFixes:2});
});
