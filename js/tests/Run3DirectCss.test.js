import { openDuplicatesScreen } from '../modules/ui/DuplicatesScreenBoot.js';
import { DuplicatesScreen } from '../modules/ui/DuplicatesScreen.js';
import { NfcEmployeeEntry } from '../modules/features/nfc/NfcViews.js';
import { NFC_PREFS_KEY } from '../modules/features/nfc/NfcPreferences.js';
import { NfcReadTest } from '../modules/ui/settings/NfcReadTest.js';
import { mountProjectOnboarding } from '../modules/features/projects/ProjectOnboarding.js';
import { MiniAttendanceImportModal } from '../modules/ui/modals/MiniAttendanceImportModal.js';
import { ensureCss } from '../modules/utils/LazyCss.js';

jest.mock('../modules/utils/LazyCss.js', () => ({
    ensureCss: jest.fn(() => Promise.resolve(true))
}));
jest.mock('../modules/ui/DuplicatesScreen.js', () => ({
    DuplicatesScreen: jest.fn(() => ({ open: jest.fn() }))
}));

beforeEach(() => jest.clearAllMocks());
afterEach(() => {
    localStorage.removeItem(NFC_PREFS_KEY);
    document.body.replaceChildren();
});

test('Duplicados solicita el CSS al abrirlo directamente', async () => {
    await openDuplicatesScreen();
    expect(DuplicatesScreen.mock.results.at(-1).value.open).toHaveBeenCalled();
    expect(ensureCss).toHaveBeenCalledWith('projects-p2p');
});

test('el editor de empleado solicita el CSS solamente cuando NFC está activado', () => {
    expect(NfcEmployeeEntry({ id: 'empleado' })).toContain('hidden');
    expect(ensureCss).not.toHaveBeenCalled();
    localStorage.setItem(NFC_PREFS_KEY, JSON.stringify({ enabled: true }));
    expect(NfcEmployeeEntry({ id: 'empleado' })).toContain('Asociar tarjeta NFC');
    expect(ensureCss).toHaveBeenCalledWith('settings');
});

test('el diálogo NFC solicita el CSS al abrirse en modo de asociación', () => {
    const dialog = new NfcReadTest().mount();
    dialog.dialog.showModal = jest.fn();
    try {
        dialog.open({ onResult: jest.fn() });
        expect(dialog.dialog.showModal).toHaveBeenCalled();
        expect(ensureCss).toHaveBeenCalledWith('settings');
    } finally {
        dialog.destroy();
    }
});

test('Nueva Obra solicita el CSS del asistente y de su contenedor', () => {
    const host = document.createElement('div');
    mountProjectOnboarding(host, { setupService: {} });
    expect(host.querySelector('.odv-topbar')).not.toBeNull();
    expect(ensureCss).toHaveBeenCalledWith('onboarding');
    expect(ensureCss).toHaveBeenCalledWith('projects-p2p');
});

test('la revisión de una propuesta de Mini solicita el CSS de P2P', async () => {
    const openReview = jest.fn();
    const entry = { id: 'propuesta' };
    const modal = Object.create(MiniAttendanceImportModal.prototype);
    modal.employeeIntakeDeps = {
        resolveScope: jest.fn(),
        store: { stage: jest.fn().mockResolvedValue(entry) },
        openReview
    };
    await modal.stageAndReviewEmployeeProposal({ proposal: entry });
    expect(openReview).toHaveBeenCalledWith(entry, expect.any(Object));
    expect(ensureCss).toHaveBeenCalledWith('projects-p2p');
});
