import { state } from '../modules/core/AppState.js';
import { saveApplicationData } from '../modules/services/PersistenceService.js';
import { MainSyncStore as queue } from '../modules/services/MainSyncStore.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import db from '../modules/services/IndexedDBService.js';
import { auth, runTransaction, setDoc } from '../modules/data/firebase.js';
import service from 'actual/services/FirebaseService.js';

const day='2026-12-15', next='2026-12-16';
const save=(opts={})=>saveApplicationData({immediate:true,dateKeys:[day,next],...opts});
beforeEach(()=>{
    jest.clearAllMocks();
    runTransaction.mockReset();
    localStorage.clear();
    Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4},
        attendance:{['1-'+day]:{hours:8},['2_'+next]:{hours:0}},_lastKnownCloudUpdatedAt:0});
    db.saveState.mockResolvedValue(true);
    db.getAll.mockResolvedValue([]);
    db.update.mockResolvedValue(1);
    auth.currentUser={uid:'A'};
    claimLocalOwnership('A');
    queue.bindAuthOwner(()=>auth.currentUser?.uid);
    queue.resumeForOwner('A');
    auth.currentUser=null;
    globalThis.currentUser=null;
    queue.pauseForAuthChange();
});
test('dos días sin sesión quedan en la cola de A, incluso una corrección a cero',async()=>{
    const result=await save();
    expect(result).toMatchObject({localOk:true,cloudRequested:false,queuedOffline:true});
    expect(db.update.mock.calls.map(([,r])=>[r.ownerUid,r.kind,r.dateKey,Object.values(r.records)[0].hours]))
        .toEqual([['A','daily',day,8],['A','daily',next,0]]);
    expect(runTransaction).not.toHaveBeenCalled();
});
test.each(['localOnly','otherOwner','coldStart','wrongSession','remote','empty'])('no atribuye operaciones inseguras: %s',async reason=>{
    if(reason==='otherOwner') claimLocalOwnership('B');
    if(reason==='coldStart') queue.bindAuthOwner(()=>null);
    if(reason==='wrongSession') auth.currentUser={uid:'B'};
    if(reason==='empty') state.attendance={};
    globalThis._isApplyingRemoteData=reason==='remote';
    try { await save({localOnly:reason==='localOnly'}); }
    finally { globalThis._isApplyingRemoteData=false; }
    expect(db.update).not.toHaveBeenCalled();
});
test('una cola llena no convierte el guardado local en una subida confirmada',async()=>{
    db.update.mockRejectedValueOnce(new Error('quota'));
    expect(await save()).toMatchObject({localOk:true,cloudRequested:false,queuedOffline:false});
});
test('una edición posterior no cambia la foto de la operación en curso',async()=>{
    db.saveState.mockImplementationOnce(async()=>{state.attendance['1-'+day].hours=2;});
    await save();
    expect(db.update.mock.calls[0][1].records['1-'+day].hours).toBe(8);
});
test.each(['read','switch','batch'])('no escribe tras una lectura fallida o un cambio de cuenta: %s',async mode=>{
    auth.currentUser={uid:'A'};
    const set=jest.fn();
    runTransaction.mockImplementationOnce(async(_,fn)=>fn({set,get:async()=>{
        if(mode==='read') throw new Error('unavailable');
        auth.currentUser={uid:'B'};
        return {exists:()=>false};
    }}));
    const op=mode==='batch'
        ? service.saveDailyAttendanceBatch([{dateKey:day,records:{a:{hours:8}}}])
        : service.saveDailyAttendance(day,{a:{hours:8}},{requireTransaction:true});
    await expect(op).rejects.toThrow();
    expect(set).not.toHaveBeenCalled();
    expect(setDoc).not.toHaveBeenCalled();
});


test('un cierre solicitado no autoriza enviar las ediciones nuevas',async()=>{
    auth.currentUser={uid:'A'};
    queue.resumeForOwner('A');
    await service.logout();
    auth.currentUser=null;
    queue.pauseForAuthChange();
    await save();
    expect(db.update).not.toHaveBeenCalled();
});
test('cambio de propietario durante el guardado local impide atribuirlo a B',async()=>{
    db.saveState.mockImplementationOnce(async()=>{claimLocalOwnership('B');});
    expect(await save()).toMatchObject({localOk:true,queuedOffline:false});
    expect(db.update).not.toHaveBeenCalled();
});

test('el historial se detiene si cambia la cuenta tras el primer lote de 500 fechas', async()=>{
    const {writeBatch,doc}=require('../modules/data/firebase.js');
    auth.currentUser={uid:'A'};
    const set=jest.fn();
    const commit=jest.fn(async()=>{auth.currentUser={uid:'B'};});
    writeBatch.mockImplementation(()=>({set,commit}));
    const history={};
    for(let i=0;i<501;i++){
        const date=new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10);
        history['1-'+date]={date,hours:8};
    }
    await expect(service.syncHistory(history)).rejects.toThrow(/sesión/);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(500);
    expect(doc.mock.calls.some(args=>args[2]==='B')).toBe(false);
});
test('INDEPENDENT P0: session lost during confirmed local note save retains daily pending',async()=>{
    auth.currentUser=globalThis.currentUser={uid:'A'};
    expect(queue.resumeForOwner('A')).toBe(true);
    db.saveState.mockImplementationOnce(async()=>{
        auth.currentUser=globalThis.currentUser=null;
        queue.pauseForAuthChange();
    });
    const result=await save({requireLocalSuccess:true});
    expect(result.localOk).toBe(true);
    const daily=db.update.mock.calls.filter(([store,row])=>store==='mainSyncOutbox'&&row.kind==='daily');
    expect(daily.map(([,row])=>[row.ownerUid,row.dateKey])).toEqual([['A',day],['A',next]]);
});
test('INDEPENDENT P0: session recovered during offline local save retains daily pending',async()=>{
    db.saveState.mockImplementationOnce(async()=>{
        auth.currentUser=globalThis.currentUser={uid:'A'};
        queue.pauseForAuthChange();
        queue.resumeForOwner('A');
    });
    const result=await save({requireLocalSuccess:true});
    expect(result.localOk).toBe(true);
    const daily=db.update.mock.calls.filter(([store,row])=>store==='mainSyncOutbox'&&row.kind==='daily');
    expect(daily.map(([,row])=>[row.ownerUid,row.dateKey])).toEqual([['A',day],['A',next]]);
});

test('A → B → A durante la escritura no reactiva un vuelo del conjunto anterior',async()=>{
    db.saveState.mockImplementationOnce(async()=>{
        for (const uid of ['B','A']) {
            auth.currentUser=globalThis.currentUser={uid};
            queue.pauseForAuthChange();
            claimLocalOwnership(uid);
            queue.resumeForOwner(uid);
        }
    });
    expect(await save({requireLocalSuccess:true})).toMatchObject({queuedOffline:false});
    expect(db.update).not.toHaveBeenCalled();
});

test('un fallo de cuota al perder la sesión exige conservar el borrador',async()=>{
    auth.currentUser=globalThis.currentUser={uid:'A'};
    queue.resumeForOwner('A');
    db.saveState.mockImplementationOnce(async()=>{
        auth.currentUser=globalThis.currentUser=null;
        queue.pauseForAuthChange();
    });
    db.update.mockRejectedValueOnce(new Error('quota'));
    expect(await save({requireLocalSuccess:true})).toMatchObject({localOk:true,queuedOffline:false,cloudRequested:false});
});
