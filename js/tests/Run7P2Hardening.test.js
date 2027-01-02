/**
 * @jest-environment jsdom
 */
import { loadPettyCashScreen, registerPettyCashGlobals } from '../modules/features/pettycash/PettyCashUI.js';
import '../modules/features/pettycash/PettyCashDomActions.js';
import { receiptEditorHTML } from '../modules/features/pettycash/PettyCashReceiptEditor.js';
import { state } from '../modules/core/AppState.js';
import { auth } from '../modules/data/firebase.js';
import { Modal } from '../modules/components/Modal.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { createReceiptPreview } from '../modules/features/pettycash/PettyCashPhoto.js';

jest.mock('../modules/features/pettycash/PettyCashPhoto.js', () => ({
    ...jest.requireActual('../modules/features/pettycash/PettyCashPhoto.js'),
    requestPersistentReceiptStorage: jest.fn().mockResolvedValue(true),
    createReceiptPreview: jest.fn()
}));
jest.mock('../modules/features/pettycash/PettyCashReceiptBackup.js', () => ({
    ...jest.requireActual('../modules/features/pettycash/PettyCashReceiptBackup.js'),
    lookupReceiptBackup: jest.fn().mockRejectedValue(new Error('Synthetic offline'))
}));

const flush = () => new Promise(r => setTimeout(r, 0));
const preview = 'data:image/jpeg;base64,QUFB';

const origSaveReceiptOriginal = indexedDBService.saveReceiptOriginal;
const origUpdateReceiptJob = indexedDBService.updateReceiptJob;
const origListReceiptJobs = indexedDBService.listReceiptJobs;
const origGetReceipt = indexedDBService.getReceipt;

beforeAll(async () => {
    indexedDBService.listReceiptJobs = jest.fn().mockResolvedValue([]);
    await loadPettyCashScreen();
    registerPettyCashGlobals();
});

afterAll(() => {
    indexedDBService.listReceiptJobs = origListReceiptJobs;
});

beforeEach(() => {
    jest.restoreAllMocks();
    auth.currentUser = { uid: 'u1', getIdToken: async () => 't1' };
    state.settings = {};
    state.pettyCash = {
        projects: [{ id: 'p1', name: 'Caja A', nextRecordNumber: 2 }],
        periods: [{ id: 'per1', projectId: 'p1', status: 'abierta', label: 'A', openingDate: '2026-12-01' }],
        movements: [{ id: 'g1', projectId: 'p1', periodId: 'per1', recordNumber: 1, type: 'gasto', amount: 100, date: '2026-12-01', paidTo: 'Tienda', category: 'Materiales', hasReceipt: false }],
        selectedProjectId: 'p1',
        selectedPeriodId: 'per1',
        receiptQueueHiddenIds: [],
        editMov: 'g1',
        form: null,
        _editPhoto: null,
        _editPhotoCapture: null,
        _editPhotoFor: null,
        _editBoxes: null,
        _editorUi: null
    };
    window.render = jest.fn();
    document.body.innerHTML = '';
    jest.spyOn(Modal, 'alert').mockResolvedValue(undefined);
    jest.spyOn(Modal, 'confirm').mockResolvedValue(true);
    indexedDBService.saveReceiptOriginal = jest.fn().mockResolvedValue({});
    indexedDBService.updateReceiptJob = jest.fn().mockResolvedValue({});
    indexedDBService.listReceiptJobs = jest.fn().mockResolvedValue([]);
    indexedDBService.getReceipt = jest.fn().mockResolvedValue(null);
    createReceiptPreview.mockResolvedValue(preview);
});

afterEach(() => {
    indexedDBService.saveReceiptOriginal = origSaveReceiptOriginal;
    indexedDBService.updateReceiptJob = origUpdateReceiptJob;
    indexedDBService.listReceiptJobs = origListReceiptJobs;
    indexedDBService.getReceipt = origGetReceipt;
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

test('pcPhotoEdit limpia input.value si falla el procesamiento', async () => {
    createReceiptPreview.mockRejectedValueOnce(new Error('Archivo dañado'));
    const input = document.createElement('input');
    input.type = 'file';
    Object.defineProperty(input, 'files', { value: [new File(['bad'], 'bad.jpg', { type: 'image/jpeg' })] });
    Object.defineProperty(input, 'value', { writable: true, value: 'C:\\fakepath\\bad.jpg' });
    await window.pcPhotoEdit(input);
    expect(input.value).toBe('');
});

test('pcPhotoEdit tolera state.pettyCash.periods corrupto (null) sin lanzar TypeError', async () => {
    state.pettyCash.periods = null;
    const input = { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })], value: 'a.jpg' };
    await expect(window.pcPhotoEdit(input)).resolves.toBeUndefined();
    expect(state.pettyCash._editPhotoCapture).toBeNull();
    expect(input.value).toBe('');
});

test('pcPhotoEdit descarta la foto si el gasto fue borrado en vivo mientras procesaba', async () => {
    let finish;
    createReceiptPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const input = { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })], value: 'a.jpg' };
    const inFlight = window.pcPhotoEdit(input);
    await flush();
    state.pettyCash.movements = [];
    finish(preview);
    await inFlight;
    expect(state.pettyCash._editPhotoCapture).toBeNull();
    expect(state.pettyCash._editPhotoFor).toBeNull();
});

test('pcPhotoEdit invalida una lectura previa de loadEditorSource en vuelo (sin _editSource previo)', async () => {
    let resolveReceipt;
    const prevCreate = URL.createObjectURL;
    const prevRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:stale-source');
    URL.revokeObjectURL = jest.fn();
    indexedDBService.getReceipt = jest.fn(() => new Promise(resolve => { resolveReceipt = resolve; }));
    try {
        window.pcOpenMovement('g1');
        await flush();
        expect(state.pettyCash._editSource).toBeUndefined();
        let finishPreview;
        createReceiptPreview.mockImplementationOnce(() => new Promise(resolve => { finishPreview = resolve; }));
        const inFlight = window.pcPhotoEdit({ files: [new File(['x'], 'new.jpg', { type: 'image/jpeg' })], value: 'new.jpg' });
        await flush();
        finishPreview({ previewDataUrl: preview, processingDataUrl: preview, pageCount: 1 });
        await inFlight;
        resolveReceipt({ originalBlob: new Blob(['old'], { type: 'image/jpeg' }), originalType: 'image/jpeg' });
        await flush();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:stale-source');
        expect(state.pettyCash._editSource).toBeUndefined();
        expect(state.pettyCash._editPhotoFor).toBe('g1');
    } finally {
        URL.createObjectURL = prevCreate;
        URL.revokeObjectURL = prevRevoke;
    }
});

test('pcSaveMovementEdit mantiene el editor abierto, no muta ni confirma el gasto y conserva la foto si falla el guardado local', async () => {
    state.pettyCash.movements[0].reviewPending = true;
    state.pettyCash.movements[0].localDraft = true;
    document.body.innerHTML = '<input id="pce-amount" value="250"><input id="pce-date" value="2026-12-01"><input id="pce-desc" value="Compra editada">';
    state.pettyCash._editPhoto = preview;
    state.pettyCash._editPhotoFor = 'g1';
    state.pettyCash._editPhotoCapture = { originalBlob: new Blob(['x'], { type: 'image/jpeg' }), originalType: 'image/jpeg', receiptKind: 'image', previewDataUrl: preview };
    indexedDBService.saveReceiptOriginal.mockRejectedValueOnce(new Error('QuotaExceeded'));
    await window.pcSaveMovementEdit();
    expect(state.pettyCash.editMov).toBe('g1');
    expect(state.pettyCash._editPhoto).toBe(preview);
    expect(state.pettyCash._editPhotoCapture).not.toBeNull();
    expect(state.pettyCash._editPhotoFor).toBe('g1');
    expect(state.pettyCash.movements[0].amount).toBe(100);
    expect(state.pettyCash.movements[0].reviewPending).toBe(true);
    expect(state.pettyCash.movements[0].localDraft).toBe(true);
    expect(state.pettyCash.movements[0].hasReceipt).toBe(false);
});

describe('Escape en editor y listener global de document', () => {
    test('pcEditorKeydown ignora Escape si hay un overlay .pcn-dialog-overlay abierto', () => {
        const cancelSpy = jest.fn();
        window.pcCancelMovementEdit = cancelSpy;
        document.body.innerHTML = '<div class="pcn-dialog-overlay"></div><aside data-pcn-side="g1" data-ui-keydown="pcEditorKeydown"><button id="b">x</button></aside>';
        document.getElementById('b').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(cancelSpy).not.toHaveBeenCalled();
    });

    test('listener global en document respeta defaultPrevented', () => {
        const cancelSpy = jest.fn();
        window.pcCancelMovementEdit = cancelSpy;
        const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        ev.preventDefault();
        document.dispatchEvent(ev);
        expect(cancelSpy).not.toHaveBeenCalled();
    });

    test.each([
        '<div data-pcam></div>',
        '<dialog open></dialog>',
        '<div class="modal-backdrop"></div>',
        '<div class="pcn-dialog-overlay"></div>',
        '<div role="dialog"></div>'
    ])('listener global en document ignora Escape cuando existe %s', (overlayHtml) => {
        const cancelSpy = jest.fn();
        window.pcCancelMovementEdit = cancelSpy;
        document.body.innerHTML = overlayHtml;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(cancelSpy).not.toHaveBeenCalled();
    });

    test('control: listener global en document sí cierra cuando no hay overlay ni defaultPrevented', () => {
        const cancelSpy = jest.fn();
        window.pcCancelMovementEdit = cancelSpy;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(cancelSpy).toHaveBeenCalledTimes(1);
    });
});

test('receiptEditorHTML mantiene botones de subida si hasReceipt es true pero no hay foto guardada ni fuente', () => {
    const mov = { id: 'g1', type: 'gasto', amount: 100, hasReceipt: true, receiptStatus: null };
    document.body.innerHTML = receiptEditorHTML(mov, { cerrada: false, source: null });
    expect(document.querySelector('[data-ui-change="pcPhotoEdit"]')).not.toBeNull();
});

describe('safeStageUrl en receiptEditorHTML', () => {
    const mov = { id: 'g1', type: 'gasto', amount: 100, hasReceipt: true, receiptStatus: 'uploaded' };

    test.each([
        'javascript:alert(1)',
        'vbscript:msgbox(1)',
        'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        'data:text/html,<script>alert(1)</script>',
        '//evil.example/fake.jpg'
    ])('bloquea URL peligrosa: %s', (badUrl) => {
        document.body.innerHTML = receiptEditorHTML(mov, { cerrada: false, source: { url: badUrl, mime: 'image/jpeg' } });
        expect(document.querySelector('img.pcn-img')).toBeNull();
    });

    test.each([
        'https://example.com/receipt.jpg',
        'blob:https://example.com/1234-5678',
        'data:image/jpeg;base64,QUFB',
        'data:image/png;base64,QUFB',
        'data:image/webp;base64,QUFB',
        'data:image/gif;base64,QUFB'
    ])('permite URL segura: %s', (goodUrl) => {
        document.body.innerHTML = receiptEditorHTML(mov, { cerrada: false, source: { url: goodUrl, mime: 'image/jpeg' } });
        expect(document.querySelector('img.pcn-img')?.getAttribute('src')).toBe(goodUrl);
    });
});
