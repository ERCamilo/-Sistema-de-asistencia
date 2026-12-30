import { VoiceMvpUI } from './VoiceUI.js';
import { VoiceSettingsUI } from './VoiceSettingsUI.js';
import { VoiceNameEnrollmentUI } from './VoiceNameEnrollmentUI.js';
import { VoicePettyCashUI } from './VoicePettyCashUI.js';

function mountSettings(main, options, reserveVoiceReturn, guardSettingsDraftOnLeave) {
    const nameEnrollment = new VoiceNameEnrollmentUI({ ...main.adapter, getEndpoint: () => main.endpoint() }, { store: main.store, listenForEntry: false }).mount();
    const settings = new VoiceSettingsUI({
        ...main.adapter,
        ...options,
        onTeachName: employeeId => nameEnrollment.open(employeeId),
        onLocalDataChanged: () => main.refreshStorageStatus({ force: true }),
        isProcessing: () => !!main.processingFlight || !!main.queueFlight,
        onResumePending: () => main.resumePending(),
        onProcessRecording: async requestId => {
            const identity = main.identity();
            const record = await main.store.get(identity.uid, requestId);
            main.guard(record);
            await main.process({ record, background: true });
        },
        onReviewRecording: requestId => { settings.close(); return main.openSaved(requestId); },
        onOpenLoan: employeeId => guardSettingsDraftOnLeave({
            showConfirm: args => settings.confirm(args.title, args.message, async generation => {
                settings.guard(generation); args.onConfirm();
            }, args.confirmText),
            onProceed: () => {
                const snapshot = { recordId: settings.recordId, recordFilter: settings.recordFilter };
                const navigation = reserveVoiceReturn('loans', {}, () => settings.resumeNavigation(snapshot));
                try { settings.close(); main.adapter.onLoans(employeeId); navigation?.commit(); }
                catch (error) { navigation?.cancel(); throw error; }
            }
        })
    }, { store: main.store }).mount();
    nameEnrollment.dialog.addEventListener('close', () => {
        if (settings.dialog.open) settings.run(() => settings.refresh());
    });
    return { settings, nameEnrollment };
}

// REQ-R4C-04: the heavy widgets are instantiated only once their chunk is requested.
export function mountVoiceRuntime({ adapter, settingsOptions, pettyCashOptions, reserveVoiceReturn, guardSettingsDraftOnLeave }) {
    let pettyCash;
    const main = new VoiceMvpUI({
        ...adapter,
        onSettings: initial => window.openVoiceSettings(initial),
        onPettyCash: (record, bridge) => {
            window.activatePettyCashSync?.();
            return pettyCash.open(record, bridge);
        }
    }).mount();
    const { settings, nameEnrollment } = mountSettings(main, settingsOptions, reserveVoiceReturn, guardSettingsDraftOnLeave);
    pettyCash = new VoicePettyCashUI({ ...main.adapter, ...pettyCashOptions }).mount();
    return { main, settings, nameEnrollment };
}
