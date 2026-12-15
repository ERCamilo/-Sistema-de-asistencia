import { registerPettyCashGlobals } from '../modules/features/pettycash/PettyCashUI.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { Modal } from '../modules/components/Modal.js';
import { auth } from '../modules/data/firebase.js';
import { toSafeHtmlString } from '../modules/utils/SafeHtml.js';
import { lookupReceiptBackup } from '../modules/features/pettycash/PettyCashReceiptBackup.js';

jest.mock('../modules/features/pettycash/PettyCashReceiptBackup.js', () => ({
    ...jest.requireActual('../modules/features/pettycash/PettyCashReceiptBackup.js'),
    lookupReceiptBackup: jest.fn()
}));

beforeAll(() => registerPettyCashGlobals());
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('REQ-R7B-02: el PDF conserva su URL hasta cerrar el visor y la libera una sola vez', async () => {
    const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
    let dismiss;
    const modal = jest.spyOn(Modal, 'alert').mockImplementation(() => new Promise(resolve => { dismiss = resolve; }));
    URL.createObjectURL = jest.fn(() => 'blob:https://app.test/pdf-1');
    URL.revokeObjectURL = jest.fn();
    indexedDBService.getReceipt.mockResolvedValue({ originalType: 'application/pdf', originalBlob: new Blob(['pdf'], { type: 'application/pdf' }) });
    try {
        const viewing = window.pcViewReceipt('synthetic-pdf');
        await flush();
        expect(modal).toHaveBeenCalledWith(expect.objectContaining({ title: 'Comprobante PDF' }));
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        dismiss(); await viewing;
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:https://app.test/pdf-1');
    } finally {
        modal.mockRestore(); URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
        indexedDBService.getReceipt.mockResolvedValue(null);
    }
});


test.each([true, false])('REQ-R7A-02: original remoto antes que miniatura (red disponible=%s)', async online => {
    const previous = auth.currentUser;
    const modal = jest.spyOn(Modal, 'alert').mockResolvedValue(undefined);
    const preview = 'data:image/png;base64,PREVIEW';
    indexedDBService.getReceipt.mockResolvedValue({ previewDataUrl: preview, originalType: 'application/pdf' });
    auth.currentUser = { getIdToken: async () => 'synthetic-token' };
    if (online) lookupReceiptBackup.mockResolvedValue({ signedUrl: 'https://example.test/synthetic.pdf', receipt: { mime_type: 'application/pdf' } });
    else lookupReceiptBackup.mockRejectedValue(new Error('offline'));
    try {
        await window.pcViewReceipt('synthetic-pdf');
        expect(lookupReceiptBackup).toHaveBeenCalledWith(expect.objectContaining({ txId: 'synthetic-pdf' }));
        const html = toSafeHtmlString(modal.mock.calls[0][0].message);
        expect(html).toContain(preview);
        if (online) expect(html).toContain('href="https://example.test/synthetic.pdf"');
        else { expect(html).toContain('Vista previa local'); expect(html).not.toContain('href='); }
    } finally { modal.mockRestore(); auth.currentUser = previous; indexedDBService.getReceipt.mockResolvedValue(null); lookupReceiptBackup.mockReset(); }
});
