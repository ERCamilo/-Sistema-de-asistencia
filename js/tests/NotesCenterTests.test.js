jest.mock('../modules/features/notes/NotesCenterRollout.js', () => ({ ...jest.requireActual('../modules/features/notes/NotesCenterRollout.js'), NOTES_CENTER_CARDS_ENABLED: true }));
import './NotesCenterTests.js';
