import { state } from '../modules/core/AppState.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import * as owner from '../modules/services/OutboxOwner.js';
import { loadPettyCashScreen, PettyCashTab, registerPettyCashGlobals } from '../modules/features/pettycash/PettyCashUI.js';
import { buildTestsSubtitles, searchSettings, TESTS_SECTION_BY_ID } from '../modules/ui/settings/SettingsNavigationModel.js';
import { SettingsTestsTab } from '../modules/ui/settings/SettingsTestsTab.js';

const project = { id: 'p1', name: 'Caja Norte' };
const period = { id: 'per1', projectId: 'p1', label: 'Diciembre', status: 'abierta', openingDate: '2026-12-01' };
const expense = (id, amount, date, hasReceipt) => ({
    id, projectId: 'p1', periodId: 'per1', recordNumber: Number(id.slice(1)), type: 'gasto',
    amount, date, paidTo: id, category: 'Materiales', hasReceipt, receiptStatus: hasReceipt ? 'local' : null
});
function seed(movements = [expense('m1', 100, '2026-12-01', true)]) {
    state.settings = {};
    state.pettyCash = { projects: [project], periods: [period], movements,
        selectedProjectId: 'p1', selectedPeriodId: 'per1', receiptQueueHiddenIds: [], form: null, editMov: null };
}
class Row {
    constructor() { this.cells = new Map(); }
    getCell(id) { if (!this.cells.has(id)) this.cells.set(id, {}); return this.cells.get(id); }
    eachCell(fn) { this.cells.forEach(fn); }
}
class Sheet {
    constructor(name) { this.name = name; this.rows = new Map(); this.merges = []; }
    getRow(id) { if (!this.rows.has(id)) this.rows.set(id, new Row()); return this.rows.get(id); }
    getColumn() { return {}; }
    mergeCells(...args) { this.merges.push(args); }
    addRows(rows) { rows.forEach((row, i) => row.forEach((value, j) => { this.getRow(i+1).getCell(j+1).value = value; })); }
}
let workbook;
class Workbook {
    constructor() { workbook = this; this.sheets = []; this.xlsx = { writeBuffer: jest.fn().mockResolvedValue(new Uint8Array([1])) }; }
    addWorksheet(name) { const sheet = new Sheet(name); this.sheets.push(sheet); return sheet; }
}
beforeAll(async () => { await loadPettyCashScreen(); registerPettyCashGlobals(); });
beforeEach(() => {
    seed();
    window.render = jest.fn(() => { document.body.innerHTML = PettyCashTab(); });
    indexedDBService.getReceipt.mockResolvedValue(null);
    indexedDBService.updateReceiptJob = jest.fn().mockResolvedValue({});
    indexedDBService.saveReceiptOriginal = jest.fn().mockResolvedValue({});
    indexedDBService.listReceiptJobs = jest.fn().mockResolvedValue([]);
    jest.spyOn(owner, 'financialStamp').mockReturnValue({ownerUid: 'uid-rebase'});
    window.ExcelJS = { Workbook };
    window.showExportMenu = jest.fn();
});
afterEach(() => {
    jest.restoreAllMocks();
    state.pettyCash = null; state.settings = {};
    document.body.innerHTML = '';
    delete window.render; delete window.ExcelJS; delete window.showExportMenu;
});
test('exportación conserva las tablas Por comprobante de #547 con totales, fórmulas y fecha', async () => {
    seed([expense('m1', 100, '2026-12-01', true), expense('m2', 50, '2026-12-02', true), expense('m3', 25, '2026-12-02', false)]);
    await window.pcExportExcel();
    expect(workbook.sheets.map(s => s.name)).toEqual(['Resumen','Beneficiarios','Por comprobante','Movimientos']);
    const s = workbook.sheets[2];
    expect(s.getRow(1).getCell(1).value).toBe('Con comprobante · 2 registros · Monto: 150.00');
    expect(s.getRow(3).getCell(1).value).toBe(1);
    expect(s.getRow(4).getCell(1).value).toBe(2);
    expect(s.getRow(5).getCell(5).value).toEqual({formula:'SUM(E3:E4)',result:150});
    expect(s.getRow(8).getCell(1).value).toBe('Sin comprobante · 1 registro · Monto: 25.00');
    expect(s.getRow(11).getCell(5).value).toEqual({formula:'SUM(E10:E10)',result:25});
    expect(window.showExportMenu).toHaveBeenCalledWith(expect.objectContaining({ filename: 'CajaChica_Caja_Norte_Diciembre.xlsx' }));
});
test.each([false,true])('confirmar comprobante desde el editor conserva ownerUid (nueva foto: %s)', async replaced => {
    window.pcOpenMovement('m1');
    await new Promise(resolve => setTimeout(resolve,0));
    if (replaced) {
        state.pettyCash._editPhoto = 'data:image/jpeg;base64,AA';
        state.pettyCash._editPhotoFor = 'm1';
        state.pettyCash._editPhotoCapture = {originalBlob:new Blob(['x'],{type:'image/jpeg'}), originalType:'image/jpeg', receiptKind:'image', previewDataUrl:'data:image/jpeg;base64,AA'};
    }
    await window.pcSaveMovementEdit();
    if (replaced) {
        expect(indexedDBService.saveReceiptOriginal).toHaveBeenCalledWith('m1',expect.any(Blob),expect.any(String),expect.objectContaining({ownerUid:'uid-rebase',queueStatus:'confirmed'}));
    } else {
        expect(indexedDBService.updateReceiptJob).toHaveBeenCalledWith('m1',expect.objectContaining({ownerUid:'uid-rebase',queueStatus:'confirmed'}));
    }
});
test('el buscador de Ajustes lleva a un interruptor existente y no ofrece la interfaz retirada', () => {
    const item = searchSettings('caja chica confianza',{developerMode:true}).find(x => x.id === 'tests-pettycash');
    expect(item.focusId).toBe('pettyCashReadConfidence');
    expect(buildTestsSubtitles({settings:{newPettyCashScreen:false}}).pettycash).toBe('Confianza: Oculta');
    expect(TESTS_SECTION_BY_ID.get('pettycash').desc).not.toMatch(/pantalla nueva/i);
    document.body.innerHTML = SettingsTestsTab({state:{settings:{newPettyCashScreen:false}},activeSection:'pettycash'});
    expect(document.getElementById(item.focusId)).not.toBeNull();
    expect(document.getElementById('newPettyCashScreen')).toBeNull();
    expect(document.getElementById('revisionesCrossProjectTest')).not.toBeNull();
    expect(document.getElementById('employeeFingerprintPackingTest')).not.toBeNull();
});

test('Ajustes → Pruebas → Cámara conserva las tarjetas de confirmación y calidad (#554)', () => {
    document.body.innerHTML = SettingsTestsTab({ state: { settings: {} }, activeSection: 'camera' });
    expect(document.getElementById('receiptCameraConfirm')).not.toBeNull();
    expect(document.getElementById('receiptCameraQuality')).not.toBeNull();
});
