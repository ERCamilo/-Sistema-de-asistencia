import {
    prefersUncompressedBackup, setUncompressedBackupPreference,
    prefersDeduplicatedBackup, setDeduplicatedBackupPreference
} from '../modules/services/UnifiedBackupBuilder.js';
import { encodePortableBackup } from '../modules/services/PortableBackupCodec.js';
import { state } from '../modules/core/AppState.js';
import { confirmImportFull, setImportFullText } from '../modules/features/export/ExportController.js';

beforeAll(() => { globalThis.TextEncoder = require('node:util').TextEncoder; });

describe('Opt-in compact backup and actual FULL import selection', () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => { delete window.showConfirm; localStorage.clear(); });
    test('off by default, compatibility switch persistently turns compact off', () => {
        expect(prefersDeduplicatedBackup()).toBe(false);
        expect(setDeduplicatedBackupPreference(true)).toBe(true);
        expect(prefersDeduplicatedBackup()).toBe(true);
        expect(setUncompressedBackupPreference(true)).toBe(true);
        expect(prefersUncompressedBackup()).toBe(true);
        expect(prefersDeduplicatedBackup()).toBe(false);
        expect(setDeduplicatedBackupPreference(true)).toBe(false);
        setUncompressedBackupPreference(false);
        expect(prefersDeduplicatedBackup()).toBe(false);
    });

    test('real paste handler reaches confirmation only for a valid decoded data payload', () => {
        const oldText = state.importFullText;
        const oldModal = state.showImportFullModal;
        const spy = jest.fn();
        window.showConfirm = spy;
        const fingerprint = 'abc ñ'.repeat(500);
        const valid = encodePortableBackup(JSON.stringify({ data: { employees: [
            { id: 'E-1', payrollPreviewFingerprint: fingerprint },
            { id: 'E-2', payrollPreviewFingerprint: fingerprint }
        ] }}));
        try {
            setImportFullText(valid);
            confirmImportFull();
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0][0].message).toContain('Se encontraron 2 empleados');
            const corrupted = JSON.parse(valid);
            corrupted.fingerprints[0].value += 'changed';
            setImportFullText(JSON.stringify(corrupted));
            confirmImportFull();
            expect(spy).toHaveBeenCalledTimes(1); // no second confirmation or writes
        } finally {
            state.importFullText = oldText;
            state.showImportFullModal = oldModal;
        }
    });
});
