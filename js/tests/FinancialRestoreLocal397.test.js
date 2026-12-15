import 'fake-indexeddb/auto';
import {IndexedDBService} from 'actual/services/IndexedDBService.js';
import {buildPayrollClosure,buildPayrollClosureSnapshot,voidPayrollClosure} from '../modules/features/payroll/PayrollClosure.js';
if(!globalThis.structuredClone)globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
let db,seq=0;
const fixture=()=>{
 const opts={periodStart:'2026-08-01',periodEnd:'2026-08-15',closedAt:100,rows:[{_employeeId:'e1',_number:'1',_employeeName:'Synthetic',_brutoOriginal:1000,_loans:250,monto:750}]};
 return buildPayrollClosure({...opts,fingerprint:JSON.stringify(buildPayrollClosureSnapshot(opts))});
};
const main=()=>({employees:[{id:'e1',name:'restored'}],positions:[],leaders:[],attendance:{},settings:{schemaVersion:4}});
const cash=()=>({projects:[{id:'p1',name:'Cash'}],periods:[{id:'period1',projectId:'p1'}],movements:[{id:'m1',projectId:'p1',periodId:'period1',amount:350,hasReceipt:true,receiptStorage:'local-only'}]});
const opts=surface=>({restoreAllProjects:true,entityScope:{enabled:false},ensureRestoreCurrent:()=>true,restoreFinancialSurface:surface});
beforeEach(async()=>{db=new IndexedDBService('financial-restore397-'+(++seq));await db.init();await db.update('employees',{id:'e1',name:'before'});});
afterEach(()=>db.db.close());
test('main and supplied local financial records commit together, preserving omitted records',async()=>{
 const c=fixture();
 await db.update('pettyCashProjects',{id:'other',name:'untouched'});
 await db.update('pettyCashPeriods',{id:'otherperiod',projectId:'other'});
 await db.update('pettyCashMovements',{id:'othermovement',projectId:'other',periodId:'otherperiod',amount:500});
 const result=await db.saveState(main(),opts({pettyCash:cash(),payrollClosures:[c]}));
 expect((await db.get('employees','e1')).name).toBe('restored');
 expect(await db.get('payrollClosures',c.id)).toEqual(c);
 expect(await db.get('pettyCashMovements','m1')).toMatchObject({amount:350,receiptRecovery:'not-recoverable-from-backup'});
 expect((await db.get('pettyCashMovements','othermovement')).amount).toBe(500);
 expect(result.financialRestore).toMatchObject({localOnly:true,unrecoverableReceiptCount:1});
});
test('a divergent cash movement rolls back main, cash and closures together',async()=>{
 const c=fixture();
 await db.update('pettyCashMovements',{...cash().movements[0],amount:999,updatedAt:2000});
 await expect(db.saveState(main(),opts({pettyCash:cash(),payrollClosures:[c]}))).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
 expect(await db.get('payrollClosures',c.id)).toBeUndefined();
 expect((await db.get('pettyCashMovements','m1')).amount).toBe(999);
 expect(await db.get('pettyCashProjects','p1')).toBeUndefined();
});
test('a pending delete cannot be resurrected by local restore',async()=>{
 await db.update('pettyCashOutbox',{col:'movements',id:'m1',op:'delete',status:'pending',ownerUid:null});
 await expect(db.saveState(main(),opts({pettyCash:cash()}))).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
 expect(await db.get('pettyCashMovements','m1')).toBeUndefined();
 expect(await db.getAll('pettyCashOutbox')).toHaveLength(1);
});
test('missing or inconsistent cash period is rejected atomically',async()=>{
 const pc=cash();pc.periods[0].projectId='other';
 await expect(db.saveState(main(),opts({pettyCash:pc}))).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
});
test('an omitted financial store is not interpreted as empty or deletion',async()=>{
 const c=fixture();await db.update('payrollClosures',c);
 await db.update('pettyCashProjects',{id:'other'});
 await db.saveState(main(),opts({pettyCash:{projects:[],periods:[],movements:[]}}));
 expect(await db.get('payrollClosures',c.id)).toEqual(c);
 expect(await db.get('pettyCashProjects','other')).toEqual({id:'other'});
});
test('invalid closure aborts before main writes',async()=>{
 await expect(db.saveState(main(),opts({payrollClosures:[{id:'incomplete'}]}))).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
});
test('retry of identical cash and closure retains original records and does not duplicate amounts',async()=>{
 const c=fixture(),surface={pettyCash:cash(),payrollClosures:[c]};
 await db.saveState(main(),opts(surface));
 await db.saveState(main(),opts(surface));
 expect(await db.getAll('pettyCashMovements')).toHaveLength(1);
 expect(await db.getAll('payrollClosures')).toHaveLength(1);
 expect((await db.get('pettyCashMovements','m1')).amount).toBe(350);
});
test('older closure cannot reopen a voided closure',async()=>{
 const c=fixture(),voided=voidPayrollClosure(c,{voidedAt:200,voidedBy:'fixture',voidReason:'Test'});
 await db.update('payrollClosures',voided);
 await db.saveState(main(),opts({payrollClosures:[c]}));
 expect(await db.get('payrollClosures',c.id)).toEqual(voided);
});
test('pending closure bundle prevents a conflicting restore',async()=>{
 const c=fixture();
 await db.update('mainSyncOutbox',{kind:'payrollClosureBundle',closureId:c.id,closure:c,status:'pending',ownerUid:'fixture-other'});
 await expect(db.saveState(main(),opts({payrollClosures:[c]}))).rejects.toThrow();
 expect(await db.get('payrollClosures',c.id)).toBeUndefined();
 expect((await db.get('employees','e1')).name).toBe('before');
 expect(await db.getAll('mainSyncOutbox')).toHaveLength(1);
});
test('duplicate cash ID and omitted cash subcollection are rejected before writes',async()=>{
 const pc=cash();pc.movements.push({...pc.movements[0]});
 await expect(db.saveState(main(),opts({pettyCash:pc}))).rejects.toThrow();
 const incomplete=cash();delete incomplete.periods;
 await expect(db.saveState(main(),opts({pettyCash:incomplete}))).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
});
test('loss of context mid financial transaction rolls back all writes',async()=>{
 let checks=0;
 const options={...opts({pettyCash:cash(),payrollClosures:[fixture()]}),ensureRestoreCurrent:()=>++checks<6};
 await expect(db.saveState(main(),options)).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
 expect(await db.getAll('payrollClosures')).toEqual([]);
 expect(await db.getAll('pettyCashProjects')).toEqual([]);
});
test('explicit financial restore requires a verified caller context',async()=>{
 const options=opts({pettyCash:cash()});delete options.ensureRestoreCurrent;
 await expect(db.saveState(main(),options)).rejects.toThrow();
 expect((await db.get('employees','e1')).name).toBe('before');
 expect(await db.getAll('pettyCashMovements')).toEqual([]);
});
test('atomic financial admission refuses to overwrite a conflicting durable employee balance even without a pending queue',async()=>{
 const current={id:'e1',name:'before',loans:[{id:'l1',payments:[{id:'a1',amount:900}]}]};
 await db.update('employees',current);
 const restored={...main(),employees:[{...current,loans:[{id:'l1',payments:[{id:'a1',amount:250}]}]}]};
 const plan={state:restored,options:opts({pettyCash:cash()})};
 await expect(db.enqueueRestoreBatch([{kind:'settings',settings:{}}],'fixture-A','finance-conflict',plan)).rejects.toThrow();
 expect(await db.get('employees','e1')).toEqual(current);
 expect(await db.getAll('mainSyncOutbox')).toEqual([]);
 expect(await db.getAll('pettyCashMovements')).toEqual([]);
});
