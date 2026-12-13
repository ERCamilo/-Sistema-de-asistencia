import {validateDataIntegrity} from '../modules/services/PersistenceService.js';
import {firestoreTracker} from '../modules/services/diagnostics/FirestoreTracking.js';
import {state} from '../modules/core/AppState.js';
import {calculateEmployeePayrollWithContext} from '../modules/features/payroll/PayrollService.js';
import {peekEntityScope,replaceEntityScope} from '../modules/features/projects/EntityProjectScope.js';

const legacy='ayudante-1769317018450';
const pos=(id,projectId)=>({id,name:'Ayudante',...(projectId?{projectId}:{})});
const att=(projectId,id=legacy)=>({employeeId:'fixture-e',date:'2026-11-11',...(projectId?{projectId}:{}),updatedAt:10,selectedPosition:id,positionHours:[{positionId:id,hours:8}],hoursWorked:8,notes:'conservar',noteUpdatedAt:12,noteCard:{folder:'archive',pinned:true,updatedAt:13}});
let prev,scope;
beforeEach(()=>{
 prev={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance};
 scope=peekEntityScope();replaceEntityScope({enabled:false,projectId:null,defaultProjectId:null});
 state.employees=[];state.leaders=[];
});
afterEach(()=>{Object.assign(state,prev);replaceEntityScope(scope);});

test.each([
 ['only another project',[pos('a','A')],'B'],
 ['two candidates in the same project',[pos('b1','B'),pos('b2','B')],'B'],
 ['unknown attendance owner',[pos('a','A'),pos('b','B')],undefined],
 ['unknown candidate owner',[pos('unscoped')],'B'],
 ['no matching candidate with explicit owner',[{id:'p',name:'Pintor',projectId:'B'}],'B']
])('%s: preserve the original reference and all attendance fields',async(_,positions,project)=>{
 state.positions=positions;state.attendance={row:att(project)};
 const before=JSON.parse(JSON.stringify(state.attendance));
 expect(await validateDataIntegrity('manual')).toBe(0);
 expect(state.attendance).toEqual(before);
 expect(await validateDataIntegrity('manual')).toBe(0);
});
test.each([[pos('a','A'),pos('b','B')],[pos('b','B'),pos('a','A')]])('same project remap is independent of catalog order: %j',async(...args)=>{
 state.positions=args;state.attendance={row:att('B')};
 expect(await validateDataIntegrity()).toBe(2);
 expect(state.attendance.row).toEqual({...att('B'),selectedPosition:'b',positionHours:[{positionId:'b',hours:8}]});
 expect(await validateDataIntegrity()).toBe(0);
});
test('legacy unscoped unique match keeps old behavior',async()=>{
 state.positions=[pos('unscoped')];state.attendance={row:att(undefined)};
 expect(await validateDataIntegrity()).toBe(2);
 expect(state.attendance.row.selectedPosition).toBe('unscoped');
});
test('flag ON with no owner and no default never guesses ownership',async()=>{
 replaceEntityScope({enabled:true,projectId:'A',defaultProjectId:null});
 state.positions=[pos('a','A')];state.attendance={row:att(undefined)};
 expect(await validateDataIntegrity()).toBe(0);
 expect(state.attendance.row.selectedPosition).toBe(legacy);
});
test('explicit known ID remains unchanged even when ownership differs',async()=>{
 state.positions=[pos('a','A')];state.attendance={row:att('B','a')};
 const before=JSON.parse(JSON.stringify(state.attendance));
 expect(await validateDataIntegrity()).toBe(0);expect(state.attendance).toEqual(before);
});

test('partial catalog keeps bulk guard active and preserves unrelated safe candidate',async()=>{
 state.positions=[pos('b','B')];
 state.attendance={safe:att('B'),...Object.fromEntries(Array.from({length:5},(_,i)=>['missing'+i,att('B','unknown-'+i)]))};
 const before=JSON.parse(JSON.stringify(state.attendance));
 expect(await validateDataIntegrity()).toBe(0);
 expect(state.attendance).toEqual(before);
});
test('mixed record retains uncertain hours while remapping a unique scoped candidate',async()=>{
 state.positions=[pos('b','B')];
 state.attendance={row:{...att('B'),positionHours:[{positionId:legacy,hours:5},{positionId:'missing',hours:3}]}};
 expect(await validateDataIntegrity()).toBe(2);
 expect(state.attendance.row.positionHours).toEqual([{positionId:'b',hours:5},{positionId:'missing',hours:3}]);
 expect(state.attendance.row.hoursWorked).toBe(8);
 expect(await validateDataIntegrity()).toBe(0);
});

test('uncertain position reports a guard, not a repair or sample',async()=>{
 const publish=jest.spyOn(firestoreTracker,'recordIntegrityRound').mockImplementation(()=>{});
 try{
  state.positions=[pos('a','A')];state.attendance={row:att('B')};
  expect(await validateDataIntegrity('local-save')).toBe(0);
  await Promise.resolve();await Promise.resolve();
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({
   fixes:0,source:'local-save',guards:{'guard-uncertain-position':1},samples:[]
  }));
 }finally{publish.mockRestore();}
});
test('nonempty default project cannot supply unknown historical owner',async()=>{
 replaceEntityScope({enabled:true,projectId:'A',defaultProjectId:'A'});
 state.positions=[pos('a','A')];state.attendance={row:att(undefined)};
 const before=JSON.parse(JSON.stringify(state.attendance));
 expect(await validateDataIntegrity()).toBe(0);expect(state.attendance).toEqual(before);
});
test('legacy unscoped duplicate name preserves reference',async()=>{
 state.positions=[pos('one'),pos('two')];state.attendance={row:att(undefined)};
 const before=JSON.parse(JSON.stringify(state.attendance));
 expect(await validateDataIntegrity()).toBe(0);expect(state.attendance).toEqual(before);
});
test('legacy unscoped missing candidate preserves established cleanup behavior',async()=>{
 state.positions=[{id:'p',name:'Pintor'}];state.attendance={row:att(undefined)};
 expect(await validateDataIntegrity()).toBe(2);
 expect(state.attendance.row).toEqual({...att(undefined),selectedPosition:null,positionHours:[]});
});
test('compare explicit owners with surrounding whitespace normalized without changing stored ownership',async()=>{
 state.positions=[pos('a','A'),pos('b',' B ')];state.attendance={row:att('B')};
 expect(await validateDataIntegrity()).toBe(2);
 expect(state.attendance.row.selectedPosition).toBe('b');
 expect(state.attendance.row.projectId).toBe('B');
 expect(state.positions[1].projectId).toBe(' B ');
});

// Cross-module regression: a same-name candidate is not proof that recorded
// financial attribution belongs to the candidate. The original snapshot must
// remain consumable by payroll until the equivalence is explicitly resolved.
test.each([true,false])('recorded financial terms survive integrity review (split hours: %s)',async(split)=>{
 const day='2026-11-11';
 const recorded={schemaVersion:1,positionId:legacy,positionName:'Ayudante histórica',workLeaderId:'L-old',payerLeaderId:'L-old',workLeaderName:'Original',payerLeaderName:'Original',hourlyRate:125,workingDays:[1,2,3,4,5],restDayFactor:2};
 state.positions=[{...pos('a','A'),hourlyRate:900,leaderId:'L-a'},{...pos('b','B'),hourlyRate:250,leaderId:'L-new'}];
 state.leaders=[{id:'L-a',projectId:'A'},{id:'L-new',projectId:'B'}];
 const row={...att('B'),present:true,positionAssignments:{[legacy]:recorded},positionHours:split?[{positionId:legacy,hours:8,overtimeHours:2}]:[],overtimeHours:2};
 state.attendance={row};
 const emp={id:'fixture-e',projectId:'B',positions:['b']};
 const config={regularHoursPerDay:8,overtimeFactor:1.5,holidayFactor:2,holidays:[]};
 const calculate=()=>calculateEmployeePayrollWithContext({projectId:'B',employees:[emp],positions:state.positions.filter(p=>p.projectId==='B'),leaders:state.leaders.filter(l=>l.projectId==='B'),settings:config,getAttendance:()=>state.attendance.row},config,emp.id,day,day,[],[],[],[]);
 const original=JSON.parse(JSON.stringify(row));
 const before=calculate();
 expect(before.brutoOriginal).toBe(1375);
 expect(before.breakdown[0]).toMatchObject({positionId:legacy,payerLeaderId:'L-old',hourlyRate:125,regularHours:8,overtimeHours:2});
 await validateDataIntegrity('manual');
 expect(state.attendance.row).toEqual(original);
 expect(calculate()).toEqual(before);
});
