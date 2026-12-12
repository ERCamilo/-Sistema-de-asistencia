import fs from 'fs';
import { replaceEntityScope, resetEntityScope, peekEntityScope, effectiveProjectId } from '../modules/features/projects/EntityProjectScope.js';
import * as writer from '../modules/features/attendance/AttendanceRecordWriter.js';

const source = fs.readFileSync('js/app.js', 'utf8');
const day = '2026-12-07';
const key = 'e-' + day;
const noop = () => {};
const scope = projectId => ({enabled:true,projectId,defaultProjectId:'A'});
afterEach(resetEntityScope);

function run(initial, action, target = 'B', original = scope('A')) {
    replaceEntityScope(original);
    const state = {attendance:initial ? {[key]:initial} : {},employees:[{id:'e',name:'E',positions:[]}],selectedDate:day,viewMode:'day'};
    const api = {};
    let restore, opts;
    const deps = {window:api,state,peekEntityScope, attendanceUndoOptions: saveOptions => ({ saveOptions }), stampAttendanceWrite:writer.stampAttendanceWrite, tombstoneAttendanceWrite:writer.tombstoneAttendanceWrite, attendanceNoteFields:writer.attendanceNoteFields, restoreAttendanceWrite:writer.restoreAttendanceWrite,
        getDateKey:x=>x,parseDate:x=>x,getDayHours:()=>8,getActivePayrollSettings:()=>({holidays:[]}),isDayHoliday:()=>false,
        UndoManager:{push:(_snapshot,_label,fn,options)=>{restore=fn;opts=options.saveOptions;}},
        invalidateEmployeeStats:noop,buildAttendanceIndex:noop,saveApplicationData:noop,refreshAttendanceCheck:noop,
        stateManager:{batchSetState:fn=>fn()}};
    const toggle = source.slice(source.indexOf('window.toggleAttendance ='),source.indexOf('function refreshAttendanceCheck'));
    const removeStart = source.indexOf('window.removeAttendance =');
    const remove = source.slice(removeStart,source.indexOf('\n};',removeStart)+3);
    new Function(...Object.keys(deps),toggle+remove)(...Object.values(deps));
    api[action]('e',day);
    const changed = {...state.attendance[key]};
    replaceEntityScope({ ...scope(target), defaultProjectId: target });
    restore();
    return {changed,restored:state.attendance[key],opts};
}
const present = {
    employeeId: 'e', date: day, present: true, hoursWorked: 8, overtimeHours: 2,
    selectedPosition: 'puesto-historico', positionHours: [{ positionId: 'puesto-historico', hours: 8 }],
    notes: 'Original', updatedAt: 1
};
describe.each(['toggleAttendance','removeAttendance'])('%s', action=>{
    test.each([['explicit',{projectId:'A'}],['legacy',{}],['null project',{projectId:null}]])('undo restores %s owner after changing worksite',(_label,ownership)=>{
        const {changed,restored,opts}=run({...present,...ownership},action);
        expect(changed.present).toBe(false);
        expect(restored).toMatchObject({
            present: true, hoursWorked: 8, overtimeHours: 2, notes: 'Original', deletedAt: null,
            selectedPosition: present.selectedPosition, positionHours: present.positionHours
        });
        expect(restored.updatedAt).toBeGreaterThan(present.updatedAt);
        expect(effectiveProjectId(restored,opts.attendanceScope)).toBe('A');
        expect(opts.attendanceScope.projectId).toBe('A');
    });
});
test('undo creation after project switch preserves original tombstone',()=>{
    const {restored,opts}=run(null,'toggleAttendance');
    expect(restored).toMatchObject({present:false,projectId:'A'});
    expect(restored.deletedAt).not.toBeNull();
    expect(opts.attendanceScope.projectId).toBe('A');
});
test('undo mark from legacy note-only snapshot preserves its ownership and note',()=>{
    const {restored,opts}=run({...present,present:false,notes:'Nota anterior'},'toggleAttendance');
    expect(restored).toMatchObject({present:false,notes:'Nota anterior'});
    expect(effectiveProjectId(restored,opts.attendanceScope)).toBe('A');
});
test('undo with multiobra disabled must not assign later active project',()=>{
    const {restored}=run(present,'toggleAttendance','B',{enabled:false,projectId:null,defaultProjectId:null});
    expect(restored).not.toHaveProperty('projectId');
});
