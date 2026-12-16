import { MainSyncStore as q } from '../modules/services/MainSyncStore.js';
import db from '../modules/services/IndexedDBService.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { drainMainSyncOutboxUntilEmpty } from '../modules/services/PersistenceService.js';

let uid, rows, guards;
const entry=(key,ownerUid='A')=>({key,ownerUid,kind:'daily',dateKey:'day'+key,records:{},status:'pending'});
const transient=Object.assign(new Error('network'),{code:'unavailable'});
beforeEach(()=>{
    jest.useFakeTimers();
    uid='A';
    claimLocalOwnership(uid);
    q.bindAuthOwner(()=>uid);
    q.resumeForOwner(uid);
    rows=new Map([[1,entry(1)]]);
    db.getAll.mockImplementation(async()=>[...rows.values()]);
    db.delete.mockImplementation(async(_,key)=>rows.delete(key));
    db.clear.mockImplementation(async()=>rows.clear());
    db.update.mockImplementation(async(_,row)=>rows.set(row.key,row));
    db.atomicMutate.mockImplementation(async(_,key,mutate)=>{
        const result=mutate(rows.get(key));
        if(result.write) rows.set(key,result.value);
        return result.value;
    });
    guards={hasSession:()=>!!uid,isApplyingRemote:()=>false,isPaused:()=>false,
        saveDaily:jest.fn().mockRejectedValue(transient),onCloudResult:jest.fn()};
});
afterEach(()=>{q.pauseForAuthChange();jest.useRealTimers();});

test('sin nueva edición se recupera tras 5 y 15 s sin agotar intentos al sondear',async()=>{
    await q.flush(guards);
    await q.flush(guards);
    await jest.advanceTimersByTimeAsync(4999);
    expect(guards.saveDaily).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(guards.saveDaily).toHaveBeenCalledTimes(2);
    guards.saveDaily.mockResolvedValue(undefined);
    await jest.advanceTimersByTimeAsync(15000);
    expect(rows.size).toBe(0);
    expect(guards.saveDaily).toHaveBeenCalledTimes(3);
});
test.each(['logout','switch','pause','wipe','permanent'])('sin reintentos indebidos tras %s',async reason=>{
    if(reason==='permanent') guards.saveDaily.mockRejectedValue({code:'permission-denied'});
    await q.flush(guards);
    if(reason==='logout') q.pauseForAuthChange();
    if(reason==='switch') uid='B';
    if(reason==='pause') guards.isPaused=()=>true;
    if(reason==='wipe') await q.clearAll();
    await jest.advanceTimersByTimeAsync(300000);
    expect(guards.saveDaily).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(reason==='wipe'?0:1);
});
test('recargar y sondear tampoco adelanta un reintento ni lo incluye en lote',async()=>{
    rows.set(2,{...entry(2),retryAt:Date.now()+5000,attempts:1});
    guards.saveDailyBatch=jest.fn();
    guards.saveDaily.mockResolvedValue(undefined);
    await q.flush(guards);
    expect(guards.saveDailyBatch).not.toHaveBeenCalled();
    expect(rows.has(2)).toBe(true);
    await jest.advanceTimersByTimeAsync(5000);
    expect(rows.size).toBe(0);
});
test('cinco fallos conservan el registro hasta el reintento manual',async()=>{
    await q.flush(guards);
    await jest.advanceTimersByTimeAsync(300000);
    expect(guards.saveDaily).toHaveBeenCalledTimes(5);
    expect(rows.get(1).status).toBe('dead');
    guards.saveDaily.mockResolvedValue(undefined);
    await q.requeueDeadEntries();
    await q.flush(guards);
    expect(rows.size).toBe(0);
});
test('no resucita una entrada sustituida mientras esperaba la respuesta',async()=>{
    guards.saveDaily.mockImplementation(async()=>{rows.delete(1);rows.set(2,entry(2));throw transient;});
    await q.flush(guards);
    expect([...rows.keys()]).toEqual([2]);
});
test('el resumen separa fallos, pendientes y registros sin dueño sin contar a B',async()=>{
    rows.set(2,entry(2,'B'));
    rows.set(3,entry(3,null));
    rows.set(4,{...entry(4),status:'dead'});
    expect(await q.summary()).toMatchObject({pending:1,failed:1,unassigned:1});
    db.getAll.mockRejectedValueOnce(new Error('unreadable'));
    await expect(q.summary()).rejects.toThrow('unreadable');
});
test('una cola con fallos no se declara vacía durante una restauración',async()=>{
    rows.set(1,{...entry(1),status:'dead'});
    expect(await drainMainSyncOutboxUntilEmpty({maxAttempts:1})).toBe(false);
});


import { queueStatus, refreshQueueView } from '../modules/services/SyncQueueView.js';

const ready = {online:true,signedIn:true,verified:true,paused:false,syncing:false};
test('no se presenta como sincronizado un fallo o una cola ilegible',()=>{
    expect(queueStatus(null,ready).label).toBe('Estado desconocido');
    const totals={pending:2,failed:1,unassigned:3};
    const view=queueStatus(totals,ready);
    expect(view.detail).toBe('2 envíos pendientes · 1 envío fallido · 3 sin cuenta verificada');
    expect(view.retry).toBe(true);
    for(const context of [{online:false},{signedIn:false},{verified:false},{paused:true}]){
        expect(queueStatus(totals,{...ready,...context}).retry).toBe(false);
    }
});
test('un resultado antiguo no sustituye una lectura nueva del centro',async()=>{
    document.body.innerHTML='<div data-sync-outbox><strong></strong><span data-counts></span><button hidden></button></div>';
    let finish;
    const old=refreshQueueView({summary:()=>new Promise(r=>{finish=r;})},()=>ready);
    await refreshQueueView(q,()=>ready);
    finish({pending:0,failed:0,unassigned:0});
    await old;
    expect(document.querySelector('[data-counts]').textContent).toBe('1 envío pendiente');
    document.body.innerHTML='';
});
test('un fallo permanente detiene los envíos hasta una decisión manual',async()=>{
    guards.saveDaily.mockRejectedValue({code:'permission-denied'});
    await q.flush(guards);
    expect((await q.summary()).failed).toBe(1);
    await jest.advanceTimersByTimeAsync(300000);
    expect(guards.saveDaily).toHaveBeenCalledTimes(1);
});
test('el reemplazo no debe purgar cambios invisibles de otra cuenta',async()=>{
    rows.set(2,entry(2,'B'));
    await expect(q.summary({forReplacement:true})).rejects.toThrow('otra cuenta');
});
test('sin conexión real los guardados repetidos no gastan intentos',async()=>{
    const online=jest.spyOn(navigator,'onLine','get').mockReturnValue(false);
    try {
        for(let i=0;i<6;i++) await q.flush(guards);
        expect(guards.saveDaily).not.toHaveBeenCalled();
        expect(rows.get(1).status).toBe('pending');
    } finally {online.mockRestore();}
});
