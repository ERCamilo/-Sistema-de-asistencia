/**
 * @jest-environment jsdom
 */
import { loadPettyCashScreen, registerPettyCashGlobals } from '../modules/features/pettycash/PettyCashUI.js';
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
        movements: [{ id: 'g1', projectId: 'p1', periodId: 'per1', recordNumber: 1, type: 'gasto', amount: 100, description: 'Original', date: '2026-12-01', paidTo: 'Tienda', category: 'Materiales', hasReceipt: false }],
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
    createReceiptPreview.mockResolvedValue({ previewDataUrl: preview, processingDataUrl: preview, pageCount: 1 });
});

afterEach(() => {
    indexedDBService.saveReceiptOriginal = origSaveReceiptOriginal;
    indexedDBService.updateReceiptJob = origUpdateReceiptJob;
    indexedDBService.listReceiptJobs = origListReceiptJobs;
    indexedDBService.getReceipt = origGetReceipt;
    document.body.innerHTML = '';
    jest.restoreAllMocks();
});

test('S.1: deshacer enderezado invalida cualquier selección de foto anterior en vuelo', async () => {
    let finish;
    createReceiptPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const inFlight = window.pcPhotoEdit({ files: [new File(['old'], 'old.jpg', { type: 'image/jpeg' })], value: 'old.jpg' });
    await flush();
    window.pcEditorUndoStraighten();
    await flush();
    finish({ previewDataUrl: preview, processingDataUrl: preview, pageCount: 1 });
    await inFlight;
    expect(state.pettyCash._editPhotoCapture).toBeNull();
    expect(state.pettyCash._editPhotoFor).toBeNull();
});

test('S.2: si falla el guardado local de foto, conserva en _editorUi.draft el texto editado antes de repintar', async () => {
    document.body.innerHTML = '<input id="pce-amount" value="250"><input id="pce-date" value="2026-12-01"><input id="pce-desc" value="Texto nuevo sin perder">';
    state.pettyCash._editPhoto = preview;
    state.pettyCash._editPhotoFor = 'g1';
    state.pettyCash._editPhotoCapture = { originalBlob: new Blob(['x'], { type: 'image/jpeg' }), originalType: 'image/jpeg', receiptKind: 'image', previewDataUrl: preview };
    indexedDBService.saveReceiptOriginal.mockRejectedValueOnce(new Error('QuotaExceeded'));
    await window.pcSaveMovementEdit();
    expect(state.pettyCash.editMov).toBe('g1');
    expect(state.pettyCash._editorUi?.draft?.description).toBe('Texto nuevo sin perder');
});

test('U.2: marcar hasReceipt en el borrador sin archivo guardado mantiene visibles los botones de subida', () => {
    const mov = { id: 'g1', type: 'gasto', amount: 100, hasReceipt: false, receiptStatus: null };
    document.body.innerHTML = receiptEditorHTML(mov, { cerrada: false, ui: { draft: { hasReceipt: true } }, source: undefined });
    expect(document.querySelector('[data-ui-change="pcPhotoEdit"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Cargando comprobante');
});

test('U.2 control: gasto guardado con hasReceipt:true sin receiptStatus conserva el mensaje de error y botón Reintentar', () => {
    const mov = { id: 'g1', type: 'gasto', amount: 100, hasReceipt: true, receiptStatus: null };
    document.body.innerHTML = receiptEditorHTML(mov, { cerrada: false, source: null, sourceError: 'network' });
    expect(document.querySelector('[data-app-fn="pcRetryEditorPhoto"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Verifica la conexión');
});

test('S.3: pcPhotoEdit tolera state.pettyCash.movements corrupto (null) sin lanzar TypeError y limpia input.value', async () => {
    state.pettyCash.movements = null;
    const input = { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })], value: 'a.jpg' };
    await expect(window.pcPhotoEdit(input)).resolves.toBeUndefined();
    expect(input.value).toBe('');
});

test('S.4: cancelar el editor con Force invalida la selección en vuelo', async () => {
    let finish;
    createReceiptPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const inFlight = window.pcPhotoEdit({ files: [new File(['old'], 'old.jpg', { type: 'image/jpeg' })], value: 'old.jpg' });
    await flush();
    await window.pcCancelMovementEdit(true);
    state.pettyCash.editMov = 'g1';
    finish({ previewDataUrl: preview, processingDataUrl: preview, pageCount: 1 });
    await inFlight;
    expect(state.pettyCash._editPhotoCapture).toBeNull();
});
