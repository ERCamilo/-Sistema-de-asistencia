import {sanitizePositions} from '../modules/services/PersistenceService.js';

const base=()=>({positions:[{id:'master',name:'Albañil'},{id:'duplicate',name:'Albañil'}],
    employees:[{id:'e',positions:['duplicate'],positionSalaries:{duplicate:50},updatedAt:100}],
    attendance:{'e-2026-12-01':{employeeId:'e',date:'2026-12-01',selectedPosition:'duplicate',positionHours:[{positionId:'duplicate',hours:8}]}}});
const preserve=mutate=>{
    const s=base();mutate(s);
    const original=JSON.parse(JSON.stringify(s));
    expect(sanitizePositions(s)).toBe(false);
    expect(s).toEqual(original);
};
test('same name does not imply same compensation',()=>preserve(s=>{
    s.positions[0].salaryConfig={amount:900,period:'day'};
    s.positions[1].salaryConfig={amount:1200,period:'day'};
}));
test('explicit different projects cannot collapse even with legacy scope',()=>preserve(s=>{
    s.positions[0].projectId='a';s.positions[1].projectId='b';
}));
test('employee salary overrides for both IDs cannot collide',()=>preserve(s=>{
    s.employees[0].positions=['master','duplicate'];s.employees[0].positionSalaries.master=75;
}));
test('salary input modes and custom workdays require explicit reconciliation',()=>preserve(s=>{
    s.employees[0].positionSalaryModes={duplicate:'daily'};
    s.employees[0].customWorkingDays={duplicate:[1,2]};
}));
test('employee assignment history cannot be moved by a name match',()=>preserve(s=>{
    s.employees[0].positionAssignments={duplicate:{workLeaderId:'l1',payerLeaderId:'l2',history:[{effectiveAt:1,terms:{hourlyRate:50}}]}};
}));
test('captured historical attendance terms remain attached to their original position',()=>preserve(s=>{
    s.attendance['e-2026-12-01'].positionAssignments={duplicate:{schemaVersion:1,positionId:'duplicate',hourlyRate:50,payerLeaderId:'l2'}};
}));
test('two allocations for same day cannot be collapsed automatically',()=>preserve(s=>{
    s.attendance['e-2026-12-01'].positionHours.push({positionId:'master',hours:2});
}));
test('independent compatible legacy pair can still remap without touching conflicting pair',()=>{
    const s=base();s.positions.push({id:'other-a',name:'Pintor',hourlyRate:40},{id:'other-b',name:'Pintor',hourlyRate:70});
    expect(sanitizePositions(s)).toBe(true);
    expect(s.positions.map(p=>p.id)).toEqual(['master','other-a','other-b']);
    expect(s.employees[0].positions).toEqual(['master']);
    expect(s.employees[0].positionSalaries).toEqual({master:50});
    expect(s.attendance['e-2026-12-01'].positionHours).toEqual([{positionId:'master',hours:8}]);
});
test('three same-name records cannot introduce salary collision through an initially empty master',()=>{
    const s=base();
    s.positions.push({id:'third',name:'Albañil'});
    s.employees[0].positions.push('third');
    s.employees[0].positionSalaries.third=75;
    expect(sanitizePositions(s)).toBe(true);
    expect(s.positions.map(p=>p.id)).toEqual(['master','third']);
    expect(s.employees[0].positions).toEqual(['master','third']);
    expect(s.employees[0].positionSalaries).toEqual({master:50,third:75});
    expect(sanitizePositions(s)).toBe(false);
});
test('same-name positions with different payer leaders are retained',()=>preserve(s=>{
    s.positions[0].leaderId='payer-a';s.positions[1].leaderId='payer-b';
}));

test('ordinary legacy integrity scan keeps a historical captured assignment when catalogue lacks its position',async()=>{
    const {validateDataIntegrity}=require('../modules/services/PersistenceService.js');
    const {state}=require('../modules/core/AppState.js');
    const before={employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance};
    try{
        state.employees=[{id:'e',positions:['master']}];
        state.positions=[{id:'master',name:'Albañil'}];
        state.leaders=[];
        const historical={employeeId:'e',date:'2026-12-01',selectedPosition:'albanil',
            positionHours:[{positionId:'albanil',hours:8}],
            positionAssignments:{albanil:{schemaVersion:1,positionId:'albanil',hourlyRate:50,payerLeaderId:'l2'}}};
        const expected=JSON.parse(JSON.stringify(historical));
        state.attendance={'e-2026-12-01':historical};
        await validateDataIntegrity('manual');
        expect(state.attendance['e-2026-12-01']).toEqual(expected);
    }finally{Object.assign(state,before);}
});
