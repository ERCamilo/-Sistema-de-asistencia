import 'fake-indexeddb/auto';
import { IndexedDBService } from 'actual/services/IndexedDBService.js';
if (!globalThis.structuredClone) globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));

const day='2026-12-15';
const key='e1-'+day;
const edit={employeeId:'e1',date:day,hoursWorked:0,updatedAt:222};
const daily={kind:'daily',dateKey:day,ownerUid:'A',records:{[key]:edit},status:'pending'};
let db, intent;
beforeEach(async()=>{
    db=new IndexedDBService('race-'+Math.random());
    await db.init();
    await db.update('attendance',{...edit,key,hoursWorked:8});
    intent={entries:[daily],valid:()=>true,committed:false};
});
afterEach(()=>db.db.close());
function save(){
    return db.saveState({attendance:{[key]:edit}},{dateKey:day,__dailyIntent:intent});
}

test('al reabrir, el día y la intención de envío ya existen juntos',async()=>{
    await save();
    expect(intent.committed).toBe(true);
    db.db.close();
    db=new IndexedDBService(db.dbName);
    await db.init();
    expect((await db.get('attendance',key)).hoursWorked).toBe(0);
    expect(await db.getAll('mainSyncOutbox')).toEqual([expect.objectContaining(daily)]);
});
test('un fallo de la segunda inserción revierte el día y la primera entrada',async()=>{
    intent.entries=[{...daily,key:1},{...daily,key:1}];
    await expect(save()).rejects.toThrow();
    expect(intent.committed).toBe(false);
    expect((await db.get('attendance',key)).hoursWorked).toBe(8);
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});
test('una identidad obsoleta no modifica la asistencia de la cuenta nueva',async()=>{
    intent.valid=()=>false;
    await expect(save()).rejects.toThrow();
    expect((await db.get('attendance',key)).hoursWorked).toBe(8);
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});
test('el abono y su envío se revierten si falla el alta en la cola',async()=>{
    const emp={id:'e1',number:1,loans:[{id:'l1',payments:[{amount:250}]}]};
    const ledger={kind:'loanLedger',key:1,ownerUid:'A',ledger:emp,status:'pending'};
    intent.entries=[ledger,ledger];
    await expect(db.saveState({employees:[emp],attendance:{}},{__loanIntent:intent})).rejects.toThrow();
    expect(await db.getAll('employees')).toEqual([]);
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});
test('P0-8: committed attendance and queued payload represent the same revision',async()=>{
    const live={attendance:{[key]:{...edit}}};
    const read=db.getAttendanceRecoveryProtectedKeys.bind(db);
    jest.spyOn(db,'getAttendanceRecoveryProtectedKeys').mockImplementationOnce(async()=>{
        live.attendance[key]={...edit,hoursWorked:6,updatedAt:333};
        return read();
    });
    await db.saveState(live,{dateKey:day,__dailyIntent:intent});
    const stored=await db.get('attendance',key);
    const queued=(await db.getAll('mainSyncOutbox'))[0].records[key];
    expect({hours:stored.hoursWorked,revision:stored.updatedAt}).toEqual({hours:queued.hoursWorked,revision:queued.updatedAt});
});

test('una revisión tardía no revierte la edición de otra pestaña',async()=>{
    await db.update('attendance',{...edit,key,hoursWorked:6,updatedAt:333});
    await expect(save()).rejects.toThrow();
    expect((await db.get('attendance',key)).hoursWorked).toBe(6);
    expect(await db.getAll('mainSyncOutbox')).toEqual([]);
});
test('si falla el último envío del guardado mixto se revierte también el abono',async()=>{
    const emp={id:'e1',number:1,loans:[{id:'l1',payments:[{id:'p',amount:250}]}]};
    const loan={entries:[{kind:'loanLedger',ledger:emp,key:1}],valid:()=>true};
    intent.entries=[{...daily,key:1}];
    await expect(db.saveState({employees:[emp],attendance:{[key]:edit}},
        {dateKey:day,__loanIntent:loan,__dailyIntent:intent,loanEmployeeIds:['e1']})).rejects.toThrow();
    expect((await db.get('attendance',key)).hoursWorked).toBe(8);
    expect(await db.getAll('employees')).toHaveLength(0);
    expect(await db.getAll('mainSyncOutbox')).toHaveLength(0);
});
test('si falla la réplica no se aplica el borrado de caja ni su envío',async()=>{
    const name='pettyCashMovements';
    const task={op:'delete',id:'m1',status:'pending',ownerUid:'A'};
    await db.update(name,{id:'m1',amount:250});
    await expect(db.commitPettyCash(name,task,{id:{}},()=>true)).rejects.toThrow();
    expect((await db.get(name,'m1')).amount).toBe(250);
    expect(await db.getAll('pettyCashOutbox')).toHaveLength(0);
    await db.commitPettyCash(name,task,{...task,id:['movement','A','m1']},()=>true);
    expect(await db.get(name,'m1')).toBeUndefined();
    expect((await db.getAll('pettyCashMirrorOutbox'))[0].data.amount).toBe(250);
    expect(await db.queueMetadata()).toHaveLength(2);
});
