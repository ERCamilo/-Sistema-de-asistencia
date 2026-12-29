import { MainSyncStore as queue } from '../modules/services/MainSyncStore.js';
import db from '../modules/services/IndexedDBService.js';
import { claimLocalOwnership } from '../modules/services/LocalDataOwner.js';

let rows, sdk, calls, guards;
function login(uid) {
    queue.pauseForAuthChange();
    sdk=uid;
    claimLocalOwnership(uid);
    queue.resumeForOwner(uid);
}
beforeEach(()=>{
    rows=new Map();
    calls=[];
    let next=1;
    db.getAll.mockImplementation(async()=>[...rows.values()]);
    db.update.mockImplementation(async (_,item)=>{
        const key=item.key ?? next++;
        rows.set(key,{...item,key});
        return key;
    });
    db.delete.mockImplementation(async (_,key)=>rows.delete(key));
    db.clear.mockImplementation(async ()=>rows.clear());
    guards={
        hasSession:()=>!!sdk, isPaused:()=>false, isApplyingRemote:()=>false,
        saveDaily:async (_,records)=>calls.push([sdk,records]),
        onCloudResult:jest.fn()
    };
    queue.bindAuthOwner(()=>sdk);
    login('A');
});

test('A → desconexión → B → A, misma obra y fecha, sin mezclar envíos', async()=>{
    await queue.enqueueDaily('day',{A:8});
    queue.pauseForAuthChange();
    sdk=null;
    await queue.flush(guards);
    expect(rows.size).toBe(1);
    login('B');
    expect(await queue.pendingCount()).toBe(0);
    await queue.enqueueDaily('day',{B:4});
    await queue.flush(guards);
    expect(calls).toEqual([['B',{B:4}]]);
    login('A');
    await queue.flush(guards);
    expect(calls).toEqual([['B',{B:4}],['A',{A:8}]]);
    expect(rows.size).toBe(0);
});
test('una recarga bloquea envíos hasta verificar al propietario',async()=>{
    await queue.enqueueDaily('day',{A:1});
    queue.bindAuthOwner(()=>sdk);
    await queue.flush(guards);
    expect(calls).toEqual([]);
    queue.resumeForOwner('A');
    await queue.flush(guards);
    expect(calls).toHaveLength(1);
});
test('sesión SDK o dueño local diferente detiene el drenado', async()=>{
    await queue.enqueueDaily('day',{A:8});
    sdk='B';
    await queue.flush(guards);
    sdk='A';
    claimLocalOwnership('B');
    await queue.flush(guards);
    expect(calls).toEqual([]);
    expect(rows.size).toBe(1);
});
test('pendientes sin propietario quedan retenidos sin atribuirlos al usuario actual',async()=>{
    rows.set(21,{key:21,kind:'daily',dateKey:'day',records:{legacy:1},status:'pending'});
    await queue.enqueueDaily('day',{A:1});
    await queue.flush(guards);
    expect(calls).toEqual([['A',{A:1}]]);
    expect(await queue.unassignedCount()).toBe(1);
    expect(rows.has(21)).toBe(true);
});
test('una respuesta anterior al cambio de usuario no confirma ni elimina la operación',async()=>{
    await queue.enqueueDaily('day',{A:1});
    guards.saveDaily=async()=>login('B');
    await queue.flush(guards);
    expect(rows.size).toBe(1);
    expect(guards.onCloudResult).not.toHaveBeenCalled();
});
test('la cuenta se captura antes de esperar IndexedDB',async()=>{
    db.getAll.mockImplementationOnce(async()=>{login('B');return [];});
    await queue.enqueueDaily('day',{A:1});
    await queue.flush(guards);
    expect(calls).toEqual([]);
    expect([...rows.values()][0].ownerUid).toBe('A');
});
test('la purga explícita sigue disponible',async()=>{
    await queue.enqueueDaily('day',{A:1});
    await queue.clearAll();
    expect(rows.size).toBe(0);
});
test('fallo de lectura no informa falsamente cero pendientes',async()=>{
    db.getAll.mockRejectedValueOnce(new Error('read failed'));
    await expect(queue.pendingCount()).rejects.toThrow('read failed');
});


test('si cambia la cuenta durante el pago no se sube el cierre en la siguiente sesión',async()=>{
    rows.set(31,{key:31,ownerUid:'A',kind:'payrollClosureBundle',schemaVersion:2,
        employees:[],closure:{id:'x'},status:'pending'});
    guards.savePayrollEmployees=async()=>login('B');
    guards.savePayrollClosure=jest.fn();
    await queue.flush(guards);
    expect(guards.savePayrollClosure).not.toHaveBeenCalled();
    expect(rows.has(31)).toBe(true);
});

test('el espejo diferido mantiene al propietario que programó el guardado',async()=>{
    const {syncFirebaseMirrorDebounced:mirror}=require('../modules/services/PersistenceService.js');
    await mirror({settings:{localUpdatedAt:10}},{force:true});
    await mirror({settings:{localUpdatedAt:11}});
    login('B');
    await mirror.flush();
    expect([...rows.values()].map(e=>[e.ownerUid,e.snapshot.settings.localUpdatedAt])).toEqual([['A',11]]);
});
