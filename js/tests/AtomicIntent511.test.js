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
