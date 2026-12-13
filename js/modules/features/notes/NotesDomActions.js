import { registerDelegatedActions } from '../../utils/DelegatedEvents.js';

// REQ-R2D-01: allowlist de controles migrados.
registerDelegatedActions('change', {
    setNoteModalDate: (element) => window.setNoteModalDate(element.value),
});

registerDelegatedActions('input', {
    setNoteModalText: (element) => window.setNoteModalText(element.value),
    notesChangeSearch: (element) => window.notesChangeSearch(element.value),
});
