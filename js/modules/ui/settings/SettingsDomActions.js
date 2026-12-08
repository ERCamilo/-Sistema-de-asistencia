import { withActionChoice, registerDelegatedActions } from '../../utils/DelegatedEvents.js';

// REQ-R2D-01: allowlist de controles migrados.
registerDelegatedActions('change', {
    updateBackupFrequency: (element) => window.updateBackupFrequency(element.value),
    updateMirrorCadence: (element) => window.updateMirrorCadence(element.value),
    handleStorageTypeChange: (element) => window.handleStorageTypeChange(element.value),
    importData: (element, event) => window.importData(event),
    commitIconSet: (element) => window.commitIconSet(element.value),
    updatePayPeriod: withActionChoice(['periodStart', 'periodLength', 'payDay'], (element, choice) => window.updatePayPeriod(choice, element.value)),
});

registerDelegatedActions('click', {
    toggleWeatherApiKey: () => {
        const input = document.getElementById('weatherApiKey');
        if (input) input.type = input.type === 'password' ? 'text' : 'password';
    },
});
