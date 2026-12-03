// Exercise the original compaction contract explicitly; production pause
// behavior is independently covered in NotesBackgroundPause409.test.js.
jest.mock('../modules/features/notes/NotesCenterRollout.js', () => ({
    ...jest.requireActual('../modules/features/notes/NotesCenterRollout.js'),
    ATTENDANCE_TOMBSTONE_COMPACTION_ENABLED: true
}));
import './DataIntegrityTests.js';
