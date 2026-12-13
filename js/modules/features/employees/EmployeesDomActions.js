import { registerDelegatedActions } from '../../utils/DelegatedEvents.js';

// REQ-R2C-03: allowlist de controles migrados.
registerDelegatedActions('input', {
    filterEmployeeFilterOptions: (element) => window.filterEmployeeFilterOptions(element),
    setPositionSearchFilter: (element) => window.setPositionSearchFilter(element.value),
    setEmployeeSearchFilter: (element) => window.setEmployeeSearchFilter(element.value),
});

registerDelegatedActions('change', {
    setPositionLeaderFilter: (element) => window.setPositionLeaderFilter(element.value),
    setPositionStatusFilter: (element) => window.setPositionStatusFilter(element.value),
});
