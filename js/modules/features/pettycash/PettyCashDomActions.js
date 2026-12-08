import { registerDelegatedActions } from '../../utils/DelegatedEvents.js';

// REQ-R2C-02: allowlist de controles migrados.
registerDelegatedActions('change', {
    pcCameraBatchPhoto: (element) => window.pcCameraBatchPhoto(element),
    pcBatchPhotos: (element) => window.pcBatchPhotos(element),
    pcSelectProject: (element) => window.pcSelectProject(element.value),
    pcSelectPeriod: (element) => window.pcSelectPeriod(element.value),
    pcPhotoNew: (element) => window.pcPhotoNew(element),
    pcPhotoEdit: (element) => window.pcPhotoEdit(element),
    pcSetMovementSort: (element) => window.pcSetMovementSort(element.value),
    pcEditorTouch: () => window.pcEditorTouch?.(),
});

registerDelegatedActions('input', {
    pcSetMovementSearch: (element) => window.pcSetMovementSearch(element.value),
});

registerDelegatedActions('focusin', {
    pcEditorFocusIn: (element, event) => window.pcEditorFocusIn?.(event),
});
