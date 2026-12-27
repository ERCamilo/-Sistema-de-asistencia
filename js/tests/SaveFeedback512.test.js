import { createSaveOutcomeNotifier, saveOutcomeNotifier } from '../modules/services/SaveOutcomeNotifier.js';
import { MainSyncStore as queue } from '../modules/services/MainSyncStore.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import db from '../modules/services/IndexedDBService.js';
import { auth } from '../modules/data/firebase.js';
import service from 'actual/services/FirebaseService.js';
import { EmployeeRepository } from '../modules/services/EmployeeRepository.js';
import { Notification } from '../modules/components/Notification.js';
import cash from '../modules/features/pettycash/PettyCashStore.js';
let rows, notifier, events;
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
test('P0-6: failure to enqueue petty cash is communicated to caller even after local commit',async()=>{
  db.update.mockImplementation(async(store,row)=>{if(store==='pettyCashOutbox')throw new Error('quota');rows.push({...row,store});return 1;});
  const notify=jest.spyOn(saveOutcomeNotifier,'recordLocalResult');
  const result=await cash.save('movements',{id:'m1',amount:250},{announce:'Gasto registrado',requireLocal:true,debounceMs:60000});
  expect(result.localOk).toBe(true);
  expect(rows.some(r=>r.store==='pettyCashOutbox')).toBe(false);
  expect({result,feedback:notify.mock.calls[0]?.[0]}).toMatchObject({result:{localOk:true,queuedOffline:false},feedback:{cloudExpected:false}});
});
test('la confirmación exige misma cuenta, revisión y todas las fechas aunque un acuse llegue antes',()=>{
    const started=notifier.recordSaveStarted({label:'Dos fechas'});
    const required=['daily:uno','daily:dos','entities','settings'];
    const receiptId=notifier.trackSave({ownerUid:'A',required,valid:()=>true,started});
    const ok=fields=>notifier.recordCloudResult(true,{receiptId,ownerUid:'A',kind:'daily',...fields});
    ok({dateKey:'uno'});
    notifier.recordLocalResult({localOk:true,cloudExpected:true,receiptId,started,label:'Dos fechas'});
    ok({dateKey:'uno'});
    ok({kind:'entities'});
    ok({kind:'settings'});
    ok({ownerUid:'B',dateKey:'dos'});
    ok({receiptId:'anterior',dateKey:'dos'});
    notifier.recordCloudResult(true);
    expect(events.filter(e=>e.kind==='confirm')).toHaveLength(0);
    ok({dateKey:'dos'});
    ok({dateKey:'dos'});
    expect(events.filter(e=>e.kind==='confirm')).toHaveLength(1);
});
test('una revisión sustituida no resuelve la nueva ni por etiqueta ni por fecha',()=>{
    const config={ownerUid:'A',required:['entities'],valid:()=>true};
    const old=notifier.trackSave(config);
    const id=notifier.trackSave(config);
    notifier.recordLocalResult({localOk:true,cloudExpected:true,receiptId:id});
    notifier.recordCloudResult(true,{ownerUid:'A',receiptId:old,kind:'entities'});
    expect(events.at(-1).kind).toBe('provisional');
    notifier.recordCloudResult(false,{ownerUid:'A',receiptId:id,kind:'entities'});
    expect(events.at(-1).level).toBe('warning');
});
test('un reintento parcial informa los resultados y el total que falta',()=>{
    const token=notifier.recordRetryStarted();
    notifier.finishRetry(token,{verified:true,confirmed:1,pending:1,failed:2,unassigned:3});
    expect(events.at(-1)).toMatchObject({level:'warning',message:expect.stringMatching(/Confirmados: 1.*Pendientes: 1.*Fallidos: 2.*Sin cuenta verificada: 3/)});
    const next=notifier.recordRetryStarted();
    notifier.finishRetry(token,{verified:true,confirmed:2,pending:0,failed:0,unassigned:0});
    expect(notifier.isRetryInFlight()).toBe(true);
    notifier.finishRetry(next,{verified:true,confirmed:2,pending:0,failed:0,unassigned:0});
    expect(events.at(-1).kind).toBe('confirm');
});
test('un resultado parcial no repite el empleado que sí se guardó',async()=>{
    service.resetEntityUploadTrackers();
    const one={id:'uno',updatedAt:100},two={id:'dos',updatedAt:200};
    const save=jest.spyOn(EmployeeRepository,'saveMany')
        .mockResolvedValueOnce({written:1,saved:[one]}).mockResolvedValueOnce({written:1,saved:[two]});
    await expect(service.saveEntities([one,two],[],[],4)).rejects.toThrow(/sin confirmar/);
    await service.saveEntities([one,two],[],[],4);
    expect(save.mock.calls[1][0]).toEqual([two]);
});
test('un cambio de sesión o una espera agotada no confirma ni declara rechazo de la nube',()=>{
    let current=true;
    const receiptId=notifier.trackSave({ownerUid:'A',required:['entities'],valid:()=>current});
    notifier.recordLocalResult({localOk:true,cloudExpected:true,receiptId});
    current=false;
    notifier.recordCloudResult(true,{ownerUid:'A',receiptId,kind:'entities'});
    jest.advanceTimersByTime(12000);
    expect(events.at(-1)).toMatchObject({level:'warning',message:expect.stringContaining('no se recibió confirmación')});
});

test('reintento real cuenta solo las entradas confirmadas y conserva el aplazamiento',async()=>{
    const {retryFailedCloudSync}=require('../modules/services/PersistenceService.js');
    const firebase=require('../modules/services/FirebaseService.js').default;
    jest.spyOn(firebase,'saveDailyAttendance').mockResolvedValue(true);
    rows=['uno','dos'].map((dateKey,i)=>({store:'mainSyncOutbox',key:i+1,ownerUid:'A',kind:'daily',
        dateKey,records:{},status:'pending',retryAt:i?Date.now()+5000:0}));
    const report=await retryFailedCloudSync();
    expect(report).toMatchObject({verified:true,confirmed:1,pending:1,failed:0,unassigned:0});
    expect(rows.map(r=>r.dateKey)).toEqual(['dos']);
});
test('dos fechas de una acción conservan su identificador hasta el drenado completo',async()=>{
    const {saveApplicationData}=require('../modules/services/PersistenceService.js');
    const {state}=require('../modules/core/AppState.js');
    db.saveState.mockResolvedValue(true);
    const hold=jest.spyOn(queue,'flush').mockResolvedValue(false);
    const dates=['2026-12-15','2026-12-16'];
    const attendance=Object.fromEntries(dates.map(date=>['e1-'+date,{date,employeeId:'e1',hoursWorked:8}]));
    Object.assign(state,{isDataLoaded:true,useIndexedDB:true,attendance,employees:[],positions:[],leaders:[],
        settings:{schemaVersion:4},_lastKnownCloudUpdatedAt:0});
    await saveApplicationData({immediate:true,dateKeys:dates,announce:'Asistencia guardada'});
    hold.mockRestore();
    const required=rows.filter(row=>['daily','entities','settings'].includes(row.kind));
    expect(required).toHaveLength(4);
    expect(required[0].receiptId).toBeTruthy();
    expect(new Set(required.map(r=>r.receiptId)).size).toBe(1);
    const toast=Notification.activeNotifications.at(-1);
    for (const row of required.slice(0,-1)) saveOutcomeNotifier.recordCloudResult(true,row);
    expect(toast.element.textContent).toMatch(/subiendo/);
    saveOutcomeNotifier.recordCloudResult(true,required.at(-1));
    expect(toast.element.textContent).toMatch(/guardado en la nube/);
});
test.each(['position','leader'])('el lote de %s no acredita una versión diferente',async kind=>{
    service.resetEntityUploadTrackers();
    const repo=kind==='position'?require('../modules/services/PositionRepository.js').PositionRepository
        :require('../modules/services/LeaderRepository.js').LeaderRepository;
    const item={id:kind,updatedAt:100};
    const save=jest.spyOn(repo,'saveMany').mockResolvedValueOnce({written:1,saved:[{...item,updatedAt:50}]})
        .mockResolvedValueOnce({written:1,saved:[item]});
    const run=()=>service.saveEntities([],kind==='position'?[item]:[],kind==='leader'?[item]:[],4);
    await expect(run()).rejects.toThrow(/sin confirmar/);
    await run();
    expect(save).toHaveBeenCalledTimes(2);
});
test('el borrado local de caja chica informa si no se pudo encolar',async()=>{
    db.update.mockImplementation(async store=>{if(store==='pettyCashOutbox') throw Error('quota');});
    const outcome=await cash.remove('movements','m1',{announce:'Gasto eliminado',debounceMs:60000});
    expect(outcome).toMatchObject({localOk:true,queuedOffline:false});
});
