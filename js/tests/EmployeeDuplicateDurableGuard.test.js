import 'fake-indexeddb/auto';
import { IndexedDBService as RealIndexedDBService } from 'actual/services/IndexedDBService.js';
import indexedDBService from '../modules/services/IndexedDBService.js';
import * as persistence from '../modules/services/PersistenceService.js';
import { state } from '../modules/core/AppState.js';
import { EmployeesLiveSync } from '../modules/services/EmployeesLiveSync.js';
import { Employee } from '../modules/features/employees/Employee.js';
import { mergeIncomingEmployees, resetIncomingMergeBaseline } from '../modules/services/EmployeesIncomingMerge.js';
import * as duplicates from '../modules/features/employees/EmployeeDuplicateService.js';
import { EMPLOYEE_MERGE_REGISTRY_KEY, mergedTargetOf, withoutMergedAway } from '../modules/features/employees/EmployeeMergeRegistry.js';
import { createLoan, recordPayment } from '../modules/features/loans/LoansService.js';

if(typeof globalThis.structuredClone!=='function')globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
let serial=0, before, real;
const clone=x=>JSON.parse(JSON.stringify(x));
const fields=['employees','positions','leaders','attendance','settings','isDataLoaded','useIndexedDB'];
function wire(){
    real=new RealIndexedDBService('duplicate-incoming-safe-'+(++serial));
    Object.assign(indexedDBService,{dbName:real.dbName,version:real.version,db:null,isInitialized:false,_epochFlightGuard:null});
    for(const name of Object.getOwnPropertyNames(RealIndexedDBService.prototype)){
        if(name!=='constructor')indexedDBService[name]=RealIndexedDBService.prototype[name];
    }
}
async function fixture(tag){
    const master={id:tag+'-master',number:'031',name:'Maestro',loans:[],updatedAt:1};
    const dup={id:tag+'-dup',number:'004',name:'Copia',loans:[],updatedAt:1};
    const loan=createLoan(dup,{principal:123,interestRate:0,startDate:'2026-08-01'});
    const oldKey=dup.id+'-2026-08-01', newKey=master.id+'-2026-08-01';
    const attendance={key:oldKey,employeeId:dup.id,date:'2026-08-01',present:true,hoursWorked:8,updatedAt:10};
    state.employees=[master,dup];state.positions=[];state.leaders=[];state.attendance={[oldKey]:attendance};
    state.isDataLoaded=true;state.useIndexedDB=true;state.settings={...state.settings};
    await indexedDBService.batchUpdate('employees',[clone(master),clone(dup)]);
    await indexedDBService.batchUpdate('attendance',[clone(attendance)]);
    const records=[{...clone(master),updatedAt:10},{id:dup.id,mergedIntoId:master.id,deletedAt:10,updatedAt:10}];
    return {master,dup,loan,oldKey,newKey,records};
}
function apply(records){
    window._isApplyingRemoteData=true;
    const resolution=duplicates.absorbIncomingMergeMarkers(records);
    const merged=mergeIncomingEmployees(state.employees,resolution.incoming);
    state.employees=merged.map(e=>new Employee(e));
    return resolution;
}
const hasLoan=(value,id)=>value?.loans?.some(l=>l.id===id);
beforeEach(()=>{
    before=Object.fromEntries(fields.map(k=>[k,state[k]]));wire();
    localStorage.removeItem(EMPLOYEE_MERGE_REGISTRY_KEY);resetIncomingMergeBaseline();duplicates.resetIncomingMergeQuarantineForTests();
});
afterEach(()=>{
    EmployeesLiveSync.stop();window._isApplyingRemoteData=false;globalThis._isApplyingRemoteData=false;
    localStorage.removeItem(EMPLOYEE_MERGE_REGISTRY_KEY);resetIncomingMergeBaseline();
    indexedDBService.db?.close();for(const k of fields)state[k]=before[k];jest.restoreAllMocks();
});

test('recepción de lápida bajo guard de eco: persiste maestro y asistencia ANTES de purgar',async()=>{
    const f=await fixture('incoming-ok'), resolution=apply(f.records);
    const normalSave=jest.spyOn(persistence,'saveApplicationData');
    await duplicates.persistIncomingDuplicateResolution(resolution);
    const saved=await indexedDBService.get('employees',f.master.id);
    expect(hasLoan(saved,f.loan.id)).toBe(true);
    expect(await indexedDBService.get('employees',f.dup.id)).toBeFalsy();
    const newAttendance=await indexedDBService.get('attendance',f.newKey);
    expect(newAttendance).toEqual(expect.objectContaining({employeeId:f.master.id,hoursWorked:8,present:true}));
    expect(mergedTargetOf(f.dup.id)).toBe(f.master.id);
    expect(window._isApplyingRemoteData).toBe(true);
    expect(normalSave).not.toHaveBeenCalled();
});

test.each(['storage failure','false commit'])('no purga ni oculta la copia si %s impide demostrar maestro durable',async failure=>{
    const f=await fixture(failure==='storage failure'?'incoming-error':'incoming-false'), resolution=apply(f.records);
    if(failure==='storage failure')jest.spyOn(indexedDBService,'saveState').mockRejectedValue(new Error('QuotaExceededError'));
    else jest.spyOn(indexedDBService,'saveState').mockResolvedValue({employees:0,orphanWritesSkipped:1});
    const deletion=jest.spyOn(indexedDBService,'delete');
    await expect(duplicates.persistIncomingDuplicateResolution(resolution)).rejects.toThrow(/guard|persist|confirm/i);
    expect(deletion).not.toHaveBeenCalled();
    const durable=await indexedDBService.getAll('employees');
    expect(withoutMergedAway(durable).some(e=>hasLoan(e,f.loan.id))).toBe(true);
    expect(mergedTargetOf(f.dup.id)).toBeNull();
});

test('resolución manual no purga si el resultado local no confirma guardado',async()=>{
    const f=await fixture('manual-fail');window._isApplyingRemoteData=false;
    duplicates.mergeDuplicateEmployees({masterId:f.master.id,duplicateIds:[f.dup.id]});
    jest.spyOn(persistence,'saveApplicationData').mockResolvedValue({localOk:false});
    const deletion=jest.spyOn(indexedDBService,'delete');
    await expect(duplicates.persistDuplicateResolution()).rejects.toThrow(/guard|confirm/i);
    expect(deletion).not.toHaveBeenCalled();
});


test('LiveSync espera el guardado local antes de aplicar la siguiente lista completa', async()=>{
    let callback, release;
    const pending=new Promise(resolve=>{release=resolve;});
    const applied=[];
    EmployeesLiveSync.stop();
    EmployeesLiveSync.start({subscribe:fn=>{callback=fn;return ()=>{};},onApply:rows=>{
        applied.push(rows[0].id);
        expect(window._isApplyingRemoteData).toBe(true);
        if(rows[0].id==='first')return pending;
    }});
    callback([{id:'first'}]); callback([{id:'middle'}]); callback([{id:'latest'}]);
    expect(applied).toEqual(['first']);
    release(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(applied).toEqual(['first','latest']);
});

test('un guardado rechazado notifica el conflicto y procesa la última lista, no las intermedias',async()=>{
    let callback, reject;
    const pending=new Promise((_resolve,rej)=>{reject=rej;});
    const applied=[], notify=jest.fn();
    EmployeesLiveSync.stop();
    EmployeesLiveSync.start({subscribe:fn=>{callback=fn;return ()=>{};},onConflict:notify,onApply:rows=>{
        applied.push(rows[0].id);if(rows[0].id==='first')return pending;
    }});
    callback([{id:'first'}]);callback([{id:'middle'}]);callback([{id:'latest'}]);
    reject(Object.assign(new Error('Guardado local no confirmado'),{reason:'employee-merge-registry-conflict'}));
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
    expect(notify).toHaveBeenCalledTimes(1);expect(applied).toEqual(['first','latest']);
});

test('stop descarta la lista pendiente de la suscripción anterior',async()=>{
    let callback, release;
    const pending=new Promise(resolve=>{release=resolve;});const applied=[];
    EmployeesLiveSync.stop();
    EmployeesLiveSync.start({subscribe:fn=>{callback=fn;return ()=>{};},onApply:rows=>{applied.push(rows[0].id);return pending;}});
    callback([{id:'first'}]);callback([{id:'old-account'}]);EmployeesLiveSync.stop();release();
    await Promise.resolve();await Promise.resolve();await Promise.resolve();expect(applied).toEqual(['first']);
});

test('maestro remoto más reciente no puede eliminar un préstamo recibido de la copia mediante una lápida antigua',async()=>{
    const f=await fixture('incoming-tombstone');
    const incoming=f.records.map(row=>row.id===f.master.id?{...row,updatedAt:Date.now()+1000000,deletedItemIds:{loans:[f.loan.id]}}:row);
    expect(()=>duplicates.absorbIncomingMergeMarkers(incoming)).toThrow(/movimiento|préstamo|fusión/i);
    expect(mergedTargetOf(f.dup.id)).toBeNull();
    expect(state.employees.find(e=>e.id===f.dup.id).loans.some(l=>l.id===f.loan.id)).toBe(true);
    expect((await indexedDBService.get('employees',f.dup.id)).loans.some(l=>l.id===f.loan.id)).toBe(true);
});

test('maestro remoto simplemente más reciente conserva el préstamo único de la copia',async()=>{
    const f=await fixture('incoming-newer');const incoming=f.records.map(row=>row.id===f.master.id?{...row,updatedAt:Date.now()+1000000,name:'Nombre actualizado'}:row);
    const resolution=apply(incoming);
    await duplicates.persistIncomingDuplicateResolution(resolution);
    const saved=await indexedDBService.get('employees',f.master.id);
    expect(hasLoan(saved,f.loan.id)).toBe(true);expect(saved.name).toBe('Nombre actualizado');
});


test('una unión superficial por ID no puede perder un abono único de la copia',async()=>{
    const f=await fixture('incoming-shared-loan');
    const source=state.employees.find(e=>e.id===f.dup.id);
    const target=state.employees.find(e=>e.id===f.master.id);
    const original=source.loans[0];
    recordPayment(source,original.id,{amount:20,date:'2026-08-02'});
    target.loans=[{...clone(original),payments:[],updatedAt:Date.now()+1000000}];
    const before=clone(state.employees);
    expect(()=>duplicates.absorbIncomingMergeMarkers(f.records)).toThrow(/movimiento financiero/);
    expect(clone(state.employees)).toEqual(before);
    expect(mergedTargetOf(f.dup.id)).toBeNull();
});
