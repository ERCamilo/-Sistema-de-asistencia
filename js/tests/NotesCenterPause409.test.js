import { state, stateManager } from '../modules/core/AppState.js';
import { NOTES_CENTER_CARDS_ENABLED } from '../modules/features/notes/NotesCenterRollout.js';
import { NotesCenter } from '../modules/features/notes/NotesCenter.js';
import { actOnNoteCard, undoNoteCard, openNotesCenter, loadNotesHistory, registerLegacyGlobals, closeNotesCenter } from '../modules/features/notes/NotesController.js';
import { mergeAttendanceRecords } from '../modules/features/attendance/AttendanceMerge.js';
import { attendanceNoteFields } from '../modules/features/attendance/AttendanceRecordWriter.js';
import { readNotesCards } from '../modules/features/notes/NotesCenterModel.js';
import { ensureAllAttendanceHistory, saveApplicationData } from '../modules/services/PersistenceService.js';

jest.mock('../modules/services/PersistenceService.js', () => ({
    ensureAllAttendanceHistory: jest.fn(), saveApplicationData: jest.fn()
}));

const day = '2026-11-20';
const key = 'emp-' + day;
const original = {
    employeeId: 'emp', date: day, notes: 'Conservar íntegramente', present: true,
    hoursWorked: 8, updatedAt: 10, noteUpdatedAt: 11,
    noteCard: { folder: 'archive', pinned: false, updatedAt: 12 }
};

beforeEach(() => {
    closeNotesCenter();
    stateManager.batchSetState(() => {
        state.employees = [{id: 'emp', name: 'Prueba', number:'001'}];
        state.attendance = {[key]: JSON.parse(JSON.stringify(original))};
    });
    jest.clearAllMocks();
});

test('production flag OFF renders only a pause notice, not notes or actions', () => {
    expect(NOTES_CENTER_CARDS_ENABLED).toBe(false);
    openNotesCenter();
    const html = NotesCenter();
    expect(html).toContain('Temporalmente en pausa');
    expect(html).toContain('closeNotesCenter');
    for (const forbidden of ['data-note-swipe', 'actOnNoteCard', 'undoNoteCard', 'loadNotesHistory', 'notesChooseFolder', 'notesChooseEmployee', original.notes]) {
        expect(html).not.toContain(forbidden);
    }
    expect(saveApplicationData).not.toHaveBeenCalled();
    expect(state.attendance[key]).toEqual(original);
});

test('direct and stale card handlers cannot mutate or enqueue even when center is open', async () => {
    openNotesCenter();
    const id = readNotesCards(state)[0].key;
    for (const action of ['pin', 'archive', 'trash', 'restore', 'edit', 'open']) actOnNoteCard(id, action);
    undoNoteCard();
    await loadNotesHistory();
    expect(state.attendance[key]).toEqual(original);
    expect(state.showNoteModal).toBe(false);
    expect(saveApplicationData).not.toHaveBeenCalled();
    expect(ensureAllAttendanceHistory).not.toHaveBeenCalled();
});

test('paused startup does not register card gesture handlers or actions', () => {
    const add = jest.spyOn(document, 'addEventListener');
    try {
        registerLegacyGlobals();
        expect(window.actOnNoteCard).toBeUndefined();
        expect(window.notesChooseEmployee).toBeUndefined();
        expect(add.mock.calls.filter(([event]) => ['pointerdown', 'pointerup', 'pointercancel', 'click'].includes(event))).toHaveLength(0);
    } finally { add.mockRestore(); }
});

test('existing note revisions and filing survive attendance changes in both merge directions while paused', () => {
    const hours = { employeeId:'emp', date:day, updatedAt:20, hoursWorked:6, present:true };
    for (const [local, incoming] of [[original, hours], [hours, original]]) {
        const result = mergeAttendanceRecords({[key]:local}, {[key]:incoming})[key];
        expect(result).toMatchObject({hoursWorked:6, notes:original.notes, noteUpdatedAt:11, noteCard:original.noteCard});
        expect(attendanceNoteFields(result).noteCard).toEqual(original.noteCard);
    }
});
