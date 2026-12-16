import { state } from '../modules/core/AppState.js';
import { auth, runTransaction } from '../modules/data/firebase.js';
import db from '../modules/services/IndexedDBService.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';
import { MainSyncStore as queue } from '../modules/services/MainSyncStore.js';
import { saveApplicationData, drainMainSyncOutbox } from '../modules/services/PersistenceService.js';
import { createLoan, recordPayment } from '../modules/features/loans/LoansService.js';
import cash from '../modules/features/pettycash/PettyCashStore.js';
import { EmployeeRepository } from 'actual/services/EmployeeRepository.js';

let writes, emp;
function login(uid){
    auth.currentUser=globalThis.currentUser=uid?{uid}:null;
    queue.pauseForAuthChange();
    if(uid){claimLocalOwnership(uid);queue.resumeForOwner(uid);}
}
beforeEach(()=>{
    jest.clearAllMocks();
    localStorage.clear();
    queue.bindAuthOwner(()=>auth.currentUser?.uid);
    login('A');
    login(null);
    emp={id:'e1',name:'Ana',projectId:'p1',loans:[],salary:99};
    const loan=createLoan(emp,{concept:'Prueba',principal:1000,startDate:'2026-12-01'});
    recordPayment(emp,loan.id,{id:'pago1',amount:250,date:'2026-12-02'});
    Object.assign(state,{isDataLoaded:true,useIndexedDB:true,settings:{schemaVersion:4},
        employees:[emp,{id:'e2',loans:[]}],attendance:{},_lastKnownCloudUpdatedAt:0});
    writes=[];
    db.saveState.mockResolvedValue(true);
    db.getAll.mockImplementation(async name=>writes.filter(x=>x.store===name));
    db.update.mockImplementation(async(store,row)=>{writes.push({...row,store,key:writes.length+1});});
    db.delete.mockImplementation(async(store,key)=>{writes=writes.filter(x=>x.key!==key);});
});
afterEach(()=>{cash.cancelScheduledFlush();queue.pauseForAuthChange();});
const save=()=>saveApplicationData({immediate:true,loanEmployeeIds:['e1']});
test('solo el empleado modificado queda pendiente con préstamo y abono, sin salario',async()=>{
    expect(await save()).toMatchObject({queuedOffline:true,cloudRequested:false});
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({kind:'loanLedger',ownerUid:'A',ledger:{id:'e1',projectId:'p1'}});
    expect(writes[0].ledger.loans[0].payments[0].amount).toBe(250);
    expect(writes[0].ledger.salary).toBeUndefined();
    login('B');
    expect(await queue.pendingCount()).toBe(0);
    login('A');
    expect(await queue.pendingCount()).toBe(1);
});
test('una operación exclusivamente local no se programa para Firebase',async()=>{
    await saveApplicationData({immediate:true,localOnly:true,loanEmployeeIds:['e1']});
    expect(writes).toHaveLength(0);
});
test.each(['deleted','project','missing','switch'])('el reenvío de préstamos se detiene ante %s',async reason=>{
    login('A');
    const set=jest.fn();
    runTransaction.mockImplementationOnce(async(_,fn)=>fn({set,get:async()=>{
        if(reason==='switch') login('B');
        return {exists:()=>reason!=='missing',data:()=>({id:'e1',projectId:reason==='project'?'p2':'p1',
            deletedAt:reason==='deleted'?100:null})};
    }}));
    await expect(EmployeeRepository.saveLoanLedger(emp,'A')).rejects.toThrow();
    expect(set).not.toHaveBeenCalled();
});
test('dos reenvíos conservan el abono remoto y no duplican el local',async()=>{
    login('A');
    const other={...emp.loans[0].payments[0],id:'otro',amount:100};
    let remote={...emp,salary:200,loans:[{...emp.loans[0],payments:[other]}]};
    const set=jest.fn((_,data)=>{remote={...remote,...data};});
    for(let i=0;i<2;i++){
        runTransaction.mockImplementationOnce(async(_,fn)=>fn({set,get:async()=>({exists:()=>true,data:()=>remote})}));
        await EmployeeRepository.saveLoanLedger(emp,'A');
    }
    expect(remote.loans[0].payments.map(p=>p.id).sort()).toEqual(['otro','pago1']);
    expect(remote.salary).toBe(200);
    expect(set.mock.calls[0][1].salary).toBeUndefined();
});
test.each(['save','remove'])('caja chica fija el dueño antes de esperar IndexedDB en %s',async op=>{
    login('A');
    const opts={debounceMs:60000};
    if(op==='save'){
        db.update.mockImplementationOnce(async()=>login('B'));
        await cash.save('movements',{id:'m1',amount:500},opts);
    } else {
        db.get.mockImplementationOnce(async()=>{login('B');return {id:'m1'};});
        await cash.remove('movements','m1',opts);
    }
    expect(writes.map(r=>r.ownerUid)).toEqual(['A','A']);
});
test('una respuesta tardía no borra la corrección más reciente de nómina',async()=>{
    login('A');
    const first={store:'mainSyncOutbox',key:'payroll:a1',ownerUid:'A',status:'pending',kind:'payrollClosureBundle',
        closure:{id:'a1'},schemaVersion:4,employees:[],ts:1,revision:'v1'};
    writes=[first];
    db.atomicMutate.mockImplementation(async(_,key,fn)=>{
        const result=fn(writes[0]);
        if(result.remove) writes=[];
        return result.value;
    });
    await queue.flush({hasSession:()=>true,isPaused:()=>false,isApplyingRemote:()=>false,
        savePayrollEmployees:async()=>{},savePayrollClosure:async()=>{writes=[{...first,revision:'v2'}];},
        onCloudResult:jest.fn()});
    expect(writes[0]?.revision).toBe('v2');
});


test('un movimiento sin dueño no se incorpora al aplicar los datos de B',async()=>{
    login('B');
    const pending={col:'movements',id:'m1',op:'save',status:'pending',data:{id:'m1',amount:900}};
    db.reconcilePettyCashSnapshot.mockImplementationOnce(async(_,merge)=>merge([], [pending]));
    const merged=await cash.applyRemote('movements',[{id:'m1',amount:45}],{expectedUid:'B'});
    expect(merged).toEqual([{id:'m1',amount:45}]);
});
test('el envío real de la cola remite el préstamo solamente al volver a A',async()=>{
    const {EmployeeRepository:repo}=require('../modules/services/EmployeeRepository.js');
    const send=jest.spyOn(repo,'saveLoanLedger').mockResolvedValue(undefined);
    try {
        await save();
        login('B');
        await drainMainSyncOutbox();
        expect(send).not.toHaveBeenCalled();
        login('A');
        await drainMainSyncOutbox();
        expect(send).toHaveBeenCalledWith(expect.objectContaining({id:'e1'}),'A');
        expect(writes).toHaveLength(0);
    } finally {send.mockRestore();}
});
test('dos cuentas con el mismo número de movimiento mantienen claves de espejo distintas', async()=>{
    for(const uid of ['A','B']){
        login(uid);
        await cash.enqueueMovementMirror('save',{id:'mismo',amount:100});
    }
    expect(writes[0].id).not.toEqual(writes[1].id);
    expect(writes.map(r=>r.movementId)).toEqual(['mismo','mismo']);
});

test('los formularios de préstamo y abono conservan ambos cambios sin conexión', async()=>{
    const {submitNewLoan,submitPayment}=require('../modules/features/loans/LoansController.js');
    state.employees=[{id:'e1',name:'Ana',loans:[]}];
    state.loansLedger={selectedEmployeeId:'e1',newLoanDraft:{
        concept:'Prueba',principal:1000,startDate:'2026-12-01'
    }};
    submitNewLoan();
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(writes).toHaveLength(1);
    const loanId=state.employees[0].loans[0].id;
    state.loansLedger.paymentDraft={date:'2026-12-02',amount:250};
    submitPayment(loanId);
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(writes).toHaveLength(2);
    expect(writes[0].ledger.loans[0].payments).toHaveLength(0);
    expect(writes[1].ledger.loans[0].payments[0].amount).toBe(250);
    expect(writes.map(row=>row.ownerUid)).toEqual(['A','A']);
});

test.each(['cae','vuelve'])('se mantiene el abono si la sesión %s durante el guardado',async mode=>{
    if(mode==='cae') login('A');
    db.saveState.mockImplementationOnce(async()=>login(mode==='cae'?null:'A'));
    const result=await saveApplicationData({immediate:true,requireLocalSuccess:true,loanEmployeeIds:['e1']});
    expect(result.queuedOffline).toBe(true);
    expect(writes.filter(r=>r.kind==='loanLedger').map(r=>[r.ownerUid,r.ledger.loans[0].payments[0].amount])).toEqual([['A',250]]);
});
test('P0-9: a protected online payment includes its durable intent in the local transaction',async()=>{
    login('A');
    await saveApplicationData({immediate:true,loanEmployeeIds:['e1'],requireLocalSuccess:true});
    const opts=db.saveState.mock.calls[0][1];
    expect(opts.__loanIntent?.entries).toEqual([expect.objectContaining({kind:'loanLedger',ownerUid:'A',ledger:expect.objectContaining({id:'e1'})})]);
});
