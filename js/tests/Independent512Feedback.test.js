import { createSaveOutcomeNotifier, saveOutcomeNotifier } from '../modules/services/SaveOutcomeNotifier.js';
import { MainSyncStore as queue } from '../modules/services/MainSyncStore.js';
import { queueStatus } from '../modules/services/SyncQueueView.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import db from '../modules/services/IndexedDBService.js';
import { auth } from '../modules/data/firebase.js';
import service from 'actual/services/FirebaseService.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { Notification } from '../modules/components/Notification.js';
import { renderSyncStatusBadge } from '../modules/ui/SyncStatusBadge.js';
import cash from '../modules/features/pettycash/PettyCashStore.js';
let rows, notifier, events;
const ready={online:true,signedIn:true,verified:true,paused:false,syncing:false};
beforeEach(()=>{
  jest.clearAllMocks(); jest.useFakeTimers(); localStorage.clear();
  auth.currentUser=globalThis.currentUser={uid:'A'};
  claimLocalOwnership('A'); queue.bindAuthOwner(()=>auth.currentUser?.uid); queue.resumeForOwner('A');
  rows=[];
  db.getAll.mockImplementation(async store=>rows.filter(r=>r.store===store));
  db.update.mockImplementation(async(store,row)=>{rows.push({...row,store,key:rows.length+1});return rows.length;});
  db.delete.mockImplementation(async(store,key)=>{rows=rows.filter(r=>r.store!==store||r.key!==key);});
  events=[];notifier=createSaveOutcomeNotifier({notify:o=>events.push(o),setTimer:setTimeout,clearTimer:clearTimeout});
});
afterEach(()=>{Notification.clearAll();cash.cancelScheduledFlush();queue.pauseForAuthChange();jest.clearAllTimers();jest.useRealTimers();jest.restoreAllMocks();});
test('P0-3: first successful unrelated entry cannot confirm newer loan or full drain',async()=>{
  rows=[{store:'mainSyncOutbox',key:1,ownerUid:'A',kind:'daily',dateKey:'2026-12-14',records:{},status:'pending'},
        {store:'mainSyncOutbox',key:2,ownerUid:'A',kind:'loanLedger',ledger:{id:'e1'},status:'pending',retryAt:Date.now()+5000}];
  notifier.recordLocalResult({localOk:true,cloudExpected:true,label:'Abono registrado'});
  await queue.flush({hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,saveDaily:async()=>{},onCloudResult:ok=>notifier.recordCloudResult(ok)});
  expect(rows.some(r=>r.kind==='loanLedger')).toBe(true);
  expect(events.filter(e=>e.kind==='confirm')).toHaveLength(0);
});
test('P0-4: retry result must not announce all uploaded when only one entry succeeded',async()=>{
  rows=[{store:'mainSyncOutbox',key:1,ownerUid:'A',kind:'daily',dateKey:'2026-12-14',records:{},status:'pending'},
        {store:'mainSyncOutbox',key:2,ownerUid:'A',kind:'daily',dateKey:'2026-12-15',records:{},status:'pending',retryAt:Date.now()+5000}];
  notifier.recordRetryStarted();
  await queue.flush({hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,saveDaily:async()=>{},onCloudResult:ok=>notifier.recordCloudResult(ok)});
  expect(rows).toHaveLength(1);
  expect(events.filter(e=>e.kind==='confirm')).toHaveLength(0);
});
test('P0-5: sync center cannot declare zero with pending petty cash and unassigned mirror',async()=>{
  rows=[{store:'pettyCashOutbox',key:1,ownerUid:'A',status:'pending',op:'save',col:'movements',id:'m1'},
        {store:'pettyCashMirrorOutbox',id:'m2',ownerUid:null,status:'pending',op:'save'}];
  const totals=await queue.summary();
  expect(queueStatus(totals,ready).label).not.toBe('Sin envíos pendientes');
});
test('P0-6: failure to enqueue petty cash is communicated to caller even after local commit',async()=>{
  db.update.mockImplementation(async(store,row)=>{if(store==='pettyCashOutbox')throw new Error('quota');rows.push({...row,store});return 1;});
  const notify=jest.spyOn(saveOutcomeNotifier,'recordLocalResult');
  const result=await cash.save('movements',{id:'m1',amount:250},{announce:'Gasto registrado',requireLocal:true,debounceMs:60000});
  expect(result.localOk).toBe(true);
  expect(rows.some(r=>r.store==='pettyCashOutbox')).toBe(false);
  expect({result,feedback:notify.mock.calls[0]?.[0]}).toMatchObject({result:{localOk:true,queuedOffline:false},feedback:{cloudExpected:false}});
});
test('P1-1: an old retry must not replace the visible new loan toast',()=>{
  Notification.clearAll(); Notification.activeNotifications=[];
  saveOutcomeNotifier.setCloudRetryHandler(()=>{});
  saveOutcomeNotifier.recordLocalResult({localOk:true,cloudExpected:true,label:'Asistencia anterior'});
  saveOutcomeNotifier.recordCloudResult(false);
  const toast=Notification.activeNotifications[0];
  toast.element.querySelector('.notification-action').click();
  saveOutcomeNotifier.recordSaveStarted({label:'Nuevo préstamo'});
  saveOutcomeNotifier.recordLocalResult({localOk:true,cloudExpected:true,label:'Nuevo préstamo'});
  expect(toast.element.querySelector('.notification-message').textContent).toMatch(/Nuevo préstamo.*subiendo/);
  saveOutcomeNotifier.recordCloudResult(true);
  expect(toast.element.querySelector('.notification-message').textContent).toMatch(/Nuevo préstamo.*subiendo/);
});
test('P0-7: failed employee in partial write must retain entity queue entry',async()=>{
  const employee={id:'e-independent',name:'Prueba',updatedAt:100};
  rows=[{store:'mainSyncOutbox',key:1,ownerUid:'A',kind:'entities',employees:[employee],positions:[],leaders:[],schemaVersion:4,status:'pending'}];
  service.resetEntityUploadTrackers();
  const save=jest.spyOn(EmployeeRepository,'saveMany').mockResolvedValue({written:0,saved:[]});
  const feedback=jest.fn();
  await queue.flush({hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,saveEntities:(...args)=>service.saveEntities(...args),onCloudResult:feedback});
  expect(save).toHaveBeenCalled();
  expect({remaining:rows.length,confirmed:feedback.mock.calls.some(([ok])=>ok===true)}).toEqual({remaining:1,confirmed:false});
});
test('P1-2: a recent success must not override known pending queue on the header badge',()=>{
  const html=renderSyncStatusBadge({isAuthenticated:true,isOnline:true,lastSyncedAt:Date.now(),pending:2,failed:1});
  expect(html).not.toContain('data-state="synced"');
});
test('P1-3: toast announcing local failure has accessible live status',()=>{
  const toast=Notification.error('No se pudo confirmar el guardado');
  expect(toast.element.closest('[role="alert"],[role="status"],[aria-live]')).not.toBeNull();
});

test('una réplica fallida prevalece y el borrado antiguo se cuenta una sola vez',async()=>{
  rows=[{store:'pettyCashOutbox',ownerUid:'A',operationId:'m',status:'pending'},
        {store:'pettyCashMirrorOutbox',ownerUid:'A',operationId:'m',status:'dead'},
        {store:'mainSyncOutbox',ownerUid:'A',kind:'delete',entity:'employee',id:'e',status:'pending'}];
  localStorage.setItem('asistencia_pending_cloud_deletes',JSON.stringify({ownerUid:'A',employees:['e']}));
  expect(await queue.summary()).toMatchObject({failed:1,pending:1,unassigned:0});
});
test('un acuse del movimiento espera la réplica correspondiente',()=>{
  const receiptId=notifier.trackSave({ownerUid:'A',required:['cash','replica'],cash:true,valid:()=>true});
  notifier.recordLocalResult({localOk:true,cloudExpected:true,receiptId});
  notifier.recordCloudResult(true,{ownerUid:'A',receiptId});
  expect(events.some(e=>e.kind==='confirm')).toBe(false);
  notifier.recordCloudResult(true,{ownerUid:'A',receiptId,part:'replica'});
  expect(events.some(e=>e.kind==='confirm')).toBe(true);
});
