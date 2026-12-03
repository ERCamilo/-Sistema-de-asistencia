import { state } from '../modules/core/AppState.js';
import { mergeAttendanceRecords } from '../modules/features/attendance/AttendanceMerge.js';
import * as cards from '../modules/features/notes/NoteCardState.js';
import { NOTES_CARD_BACKGROUND_ENABLED, ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED } from '../modules/features/notes/NotesCenterRollout.js';
import { validateDataIntegrity, TOMBSTONE_RETENTION_MS } from '../modules/services/PersistenceService.js';
import { MainSyncStore } from '../modules/services/MainSyncStore.js';

test('production skips card processing for normal and legacy notes, while preserving legacy revision', () => {
    expect(NOTES_CARD_BACKGROUND_ENABLED).toBe(false);
    const spy = jest.spyOn(cards, 'readNoteCard');
    try {
        const old = { employeeId:'emp', date:'2026-11-20', updatedAt:1, hoursWorked:8, notes:'legacy', noteUpdatedAt:4 };
        const fresh = { employeeId:'emp', date:old.date, updatedAt:5, hoursWorked:6 };
        expect(mergeAttendanceRecords({a:old},{a:fresh}).a).toMatchObject({hoursWorked:6,notes:'legacy',noteUpdatedAt:4});
        expect(mergeAttendanceRecords({a:old},{a:fresh}).a.noteCard).toBeUndefined();
        expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
});

test('production retains existing card revisions even when attendance arrives from an older client', () => {
    const old = { employeeId:'emp', date:'2026-11-20', updatedAt:1, hoursWorked:8, noteUpdatedAt:4, notes:'retain',
        noteCard:{folder:'trash',pinned:false,updatedAt:7} };
    const fresh = {employeeId:'emp', date:old.date, updatedAt:9, hoursWorked:6};
    for (const [local,incoming] of [[old,fresh],[fresh,old]]) {
        const merged = mergeAttendanceRecords({a:local},{a:incoming}).a;
        expect(merged).toMatchObject({hoursWorked:6,notes:'retain',noteCard:old.noteCard});
        expect(cards.visibleNoteText(merged)).toBe('');
    }
    const later = {...fresh,noteCard:{folder:'archive',pinned:false,updatedAt:10}};
    expect(mergeAttendanceRecords({a:old},{a:later}).a.noteCard).toEqual(later.noteCard);
});

test('production pauses expired tombstone compaction, without querying outbox or counting it as repairs', async () => {
    expect(ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED).toBe(false);
    const previous = {employees:state.employees,positions:state.positions,leaders:state.leaders,attendance:state.attendance};
    const spy = jest.spyOn(MainSyncStore,'getUnconfirmedDailyDateKeys').mockResolvedValue(new Set());
    try {
        state.employees = [{id:'emp',positions:['p'],positionSalaries:{p:100}}];
        state.positions = [{id:'p',name:'Puesto'}];
        state.leaders = [];
        const deletedAt = Date.now() - TOMBSTONE_RETENTION_MS - 86400000;
        const rows = {
            'emp-2026-05-01':{employeeId:'emp',date:'2026-05-01',deletedAt,present:false,hoursWorked:0},
            'emp-2026-05-02':{employeeId:'emp',date:'2026-05-02',deletedAt,present:false,hoursWorked:0,notes:'retain',noteUpdatedAt:1,noteCard:{folder:'archive',pinned:false,updatedAt:2}}
        };
        const snapshot = JSON.parse(JSON.stringify(rows));
        state.attendance = rows;
        expect(await validateDataIntegrity()).toBe(0);
        expect(await validateDataIntegrity()).toBe(0);
        expect(state.attendance).toEqual(snapshot);
        expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); Object.assign(state,previous); }
});
