import { loadPettyCashScreen, PettyCashTab, registerPettyCashGlobals } from '../modules/features/pettycash/PettyCashUI.js';
import { state } from '../modules/core/AppState.js';
import { auth } from '../modules/data/firebase.js';
import { indexedDBService } from '../modules/services/IndexedDBService.js';
import { Modal } from '../modules/components/Modal.js';
import { bindAuthOwner, resumeForOwner, markExplicitLogout } from '../modules/services/OutboxOwner.js';
import { claimLocalOwnership, clearLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { createReceiptPreview } from '../modules/features/pettycash/PettyCashPhoto.js';
jest.mock('../modules/features/pettycash/PettyCashPhoto.js', () => ({
  ...jest.requireActual('../modules/features/pettycash/PettyCashPhoto.js'),
  requestPersistentReceiptStorage: jest.fn().mockResolvedValue(true),
  createReceiptPreview: jest.fn()
}));
// No requests to the real backup endpoint, even in the synthetic account-change test.
jest.mock('../modules/features/pettycash/PettyCashReceiptBackup.js', () => ({
  ...jest.requireActual('../modules/features/pettycash/PettyCashReceiptBackup.js'),
  lookupReceiptBackup: jest.fn().mockRejectedValue(new Error('Synthetic offline'))
}));
const expense=(id, projectId='p1', periodId='per1')=>({id,projectId,periodId,recordNumber:id==='g1'?1:2,type:'gasto',amount:100,date:'2026-12-01',paidTo:id,category:'Materiales',hasReceipt:false});
const flush=()=>new Promise(r=>setTimeout(r,0));
const preview='data:image/jpeg;base64,QUFB';
let finish;
const file=()=>new File(['receipt-one'],'g1.jpg',{type:'image/jpeg'});
beforeAll(async()=>{await loadPettyCashScreen();registerPettyCashGlobals()});
beforeEach(()=>{
  state.settings={newPettyCashScreen:true};
  state.pettyCash={projects:[{id:'p1',name:'Caja A'},{id:'p2',name:'Caja B'}],periods:[{id:'per1',projectId:'p1',status:'abierta',label:'A',openingDate:'2026-12-01'},{id:'per2',projectId:'p2',status:'abierta',label:'B',openingDate:'2026-12-01'}],movements:[expense('g1'),expense('g2'),expense('g3','p2','per2')],selectedProjectId:'p1',selectedPeriodId:'per1',receiptQueueHiddenIds:[],editMov:null,form:null};
  window.render=jest.fn(()=>{document.body.innerHTML=PettyCashTab()});
  indexedDBService.getReceipt.mockResolvedValue(null);
  indexedDBService.saveReceiptOriginal=jest.fn().mockResolvedValue({});
  indexedDBService.updateReceiptJob=jest.fn().mockResolvedValue({});
  indexedDBService.listReceiptJobs=jest.fn().mockResolvedValue([]);
  createReceiptPreview.mockImplementation(()=>new Promise(r=>{finish=()=>r({previewDataUrl:preview,processingDataUrl:preview,pageCount:1})}));
  jest.spyOn(Modal,'alert').mockResolvedValue(undefined);
  finish=null;
});
afterEach(()=>{
  bindAuthOwner(undefined);
  markExplicitLogout(false);
  clearLocalOwnership();
  auth.currentUser=null;
  state.pettyCash=null;
  state.settings={};
  document.body.innerHTML='';
  delete window.render;
  createReceiptPreview.mockReset();
  jest.restoreAllMocks();
});
async function choose(){
  window.pcOpenMovement('g1');await flush();
  const inFlight=window.pcPhotoEdit({files:[file()]});
  await flush();
  expect(createReceiptPreview).toHaveBeenCalledTimes(1);
  expect(typeof finish).toBe('function');
  return {inFlight};
}
test('control: si permanece en el gasto original, captura y guarda allí',async()=>{
  const {inFlight}=await choose();finish();await inFlight;
  expect(state.pettyCash._editPhotoFor).toBe('g1');
  await window.pcSaveMovementEdit();
  expect(indexedDBService.saveReceiptOriginal).toHaveBeenCalledWith('g1',expect.any(Blob),preview,expect.objectContaining({projectId:'p1',periodId:'per1'}));
});
test('cambio de gasto antes de terminar: no vincular la foto del anterior al nuevo gasto',async()=>{
  const {inFlight}=await choose();window.pcOpenMovement('g2');await flush();
  finish();await inFlight;
  const installed=state.pettyCash._editPhotoFor;
  await window.pcSaveMovementEdit();
  // Los dos datos sirven para diagnosticar el defecto, incluso si la segunda escritura no ocurre.
  expect({installed,writes:indexedDBService.saveReceiptOriginal.mock.calls.map(x=>x[0])}).toEqual({installed:null,writes:[]});
});
test('cruce de obra antes de terminar: no guardar el comprobante del gasto A en obra B',async()=>{
  const {inFlight}=await choose();window.pcOpenDuplicateReference('g3');await flush();
  finish();await inFlight;
  const installed=state.pettyCash._editPhotoFor;
  await window.pcSaveMovementEdit();
  expect({installed,writes:indexedDBService.saveReceiptOriginal.mock.calls.map(x=>x[0])}).toEqual({installed:null,writes:[]});
});
test('cerrar y reabrir el mismo gasto descarta la selección de archivo de la sesión anterior',async()=>{
  const {inFlight}=await choose();window.pcCancelMovementEdit();window.pcOpenMovement('g1');await flush();
  finish();await inFlight;
  expect(state.pettyCash._editPhotoCapture).toBeNull();
});

test('otra selección de archivo posterior gana si las dos se procesan fuera de orden',async()=>{
  const {inFlight}=await choose();
  const finishOlder=finish;
  const later=window.pcPhotoEdit({files:[new File(['second'],'g1-new.jpg',{type:'image/jpeg'})]});
  await flush();const finishNewer=finish;
  finishNewer();await later;finishOlder();await inFlight;
  expect(state.pettyCash._editPhotoCapture.originalName).toBe('g1-new.jpg');
});
test('cerrar el periodo mientras se procesa invalida la selección',async()=>{
  const {inFlight}=await choose();state.pettyCash.periods[0].status='cerrada';
  finish();await inFlight;
  expect(state.pettyCash._editPhotoCapture).toBeNull();
});
test('cambio de cuenta durante el proceso invalida la selección incluso si el estado conserva el mismo gasto',async()=>{
  auth.currentUser={uid:'synthetic-A',getIdToken:async()=> 'synthetic-token-A'};
  const {inFlight}=await choose();auth.currentUser={uid:'synthetic-B',getIdToken:async()=> 'synthetic-token-B'};
  finish();await inFlight;
  expect(state.pettyCash._editPhotoCapture).toBeNull();
});
test('adjuntar un comprobante al gasto actual conserva cambios escritos durante la espera',async()=>{
  const {inFlight}=await choose();
  document.getElementById('pce-desc').value='Nota escrita mientras procesa';
  finish();await inFlight;
  expect(document.getElementById('pce-desc').value).toBe('Nota escrita mientras procesa');
});

test('ciclo real A → B → A con bindAuthOwner invalida la selección aunque regrese el mismo uid',async()=>{
  claimLocalOwnership('synthetic-A');
  auth.currentUser={uid:'synthetic-A',getIdToken:async()=>'synthetic-token-A'};
  bindAuthOwner(()=>auth.currentUser?.uid||null);
  resumeForOwner('synthetic-A');
  const {inFlight}=await choose();
  claimLocalOwnership('synthetic-B');
  auth.currentUser={uid:'synthetic-B',getIdToken:async()=>'synthetic-token-B'};
  resumeForOwner('synthetic-B');
  claimLocalOwnership('synthetic-A');
  auth.currentUser={uid:'synthetic-A',getIdToken:async()=>'synthetic-token-A'};
  resumeForOwner('synthetic-A');
  finish();await inFlight;
  expect(state.pettyCash._editPhotoCapture).toBeNull();
  expect(indexedDBService.saveReceiptOriginal).not.toHaveBeenCalled();
  expect(Modal.alert).not.toHaveBeenCalled();
});

test('cierre de sesión explícito durante la espera invalida la selección incluso con el mismo uid en memoria',async()=>{
  claimLocalOwnership('synthetic-A');
  auth.currentUser={uid:'synthetic-A',getIdToken:async()=>'synthetic-token-A'};
  bindAuthOwner(()=>auth.currentUser?.uid||null);
  resumeForOwner('synthetic-A');
  const {inFlight}=await choose();
  markExplicitLogout(true);
  finish();await inFlight;
  expect(state.pettyCash._editPhotoCapture).toBeNull();
  expect(indexedDBService.saveReceiptOriginal).not.toHaveBeenCalled();
  expect(Modal.alert).not.toHaveBeenCalled();
});

test('error tardío tras cambiar de gasto no muestra alerta sobre el gasto nuevo',async()=>{
  let rejectPreview;
  createReceiptPreview.mockImplementationOnce(()=>new Promise((_,rej)=>{rejectPreview=rej}));
  window.pcOpenMovement('g1');await flush();
  const inFlight=window.pcPhotoEdit({files:[file()]});
  await flush();
  window.pcOpenMovement('g2');await flush();
  rejectPreview(new Error('Fallo tardío sintético'));
  await inFlight;
  expect(Modal.alert).not.toHaveBeenCalled();
  expect(state.pettyCash._editPhotoCapture).toBeNull();
});

test('elegir una foto nueva sustituye _editSource.staged y revoca su ObjectURL',async()=>{
  const prevRevoke=URL.revokeObjectURL;
  const revokeSpy=jest.fn();
  URL.revokeObjectURL=revokeSpy;
  try{
    window.pcOpenMovement('g1');await flush();
    state.pettyCash._editSource={url:'blob:staged-old',mime:'image/jpeg',objectUrl:true,staged:true};
    const inFlight=window.pcPhotoEdit({files:[file()]});
    await flush();
    finish();await inFlight;
    expect(revokeSpy).toHaveBeenCalledWith('blob:staged-old');
    expect(state.pettyCash._editSource).toBeUndefined();
    expect(state.pettyCash._editPhotoFor).toBe('g1');
  }finally{
    URL.revokeObjectURL=prevRevoke;
  }
});

test('precondiciones: sin archivos, sin gasto, periodo distinto o periodo cerrado no procesan ni alertan',async()=>{
  window.pcOpenMovement('g1');await flush();
  await window.pcPhotoEdit({files:[]});
  expect(createReceiptPreview).not.toHaveBeenCalled();

  state.pettyCash.editMov=null;
  await window.pcPhotoEdit({files:[file()]});
  expect(createReceiptPreview).not.toHaveBeenCalled();

  state.pettyCash.editMov='g1';
  state.pettyCash.selectedPeriodId='per2';
  await window.pcPhotoEdit({files:[file()]});
  expect(createReceiptPreview).not.toHaveBeenCalled();

  state.pettyCash.selectedPeriodId='per1';
  state.pettyCash.periods[0].status='cerrada';
  await window.pcPhotoEdit({files:[file()]});
  expect(createReceiptPreview).not.toHaveBeenCalled();
  expect(Modal.alert).not.toHaveBeenCalled();
});
