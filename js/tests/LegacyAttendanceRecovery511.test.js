import { reviewLegacy, recoverDay } from '../modules/services/LegacyAttendanceRecovery.js';
const day='2026-12-15', key='e1-'+day;
const record={date:day,employeeId:'e1',projectId:'p1',hoursWorked:0,overtimeHours:0,updatedAt:123};
let row, local, project, employee, cloud, api, rows, current;
beforeEach(()=>{
    row={key:1,status:'pending',kind:'daily',scope:{enabled:true,projectId:'p1'},dateKey:day,records:{[key]:{...record}}};
    rows=[row];
    local={key,...record};
    project={id:'p1',status:'active'};
    employee={id:'e1',projectId:'p1'};
    cloud={records:{other:{hoursWorked:10}}};
    current=true;
    api={
        projectId:'p1',valid:()=>current,
        list:async()=>JSON.parse(JSON.stringify(rows)),
        local:async()=>local,
        confirm:jest.fn(async()=>true),
        transaction:jest.fn(async fn=>fn({project,employee:()=>employee,cloud,write:api.write})),
        write:jest.fn(),
        finish:jest.fn(async mutate=>mutate(row))
    };
});
test('un cero confirmado completa solo la clave ausente',async()=>{
    const result=await recoverDay(api,day);
    expect(result).toBe('recovered');
    expect(api.write).toHaveBeenCalledWith({[key]:record});
    expect(api.finish).toHaveBeenCalledTimes(1);
});
test('si ya existe exactamente la misma asistencia no vuelve a escribir',async()=>{
    cloud.records[key]={...record};
    expect(await recoverDay(api,day)).toBe('matched');
    expect(api.write).not.toHaveBeenCalled();
});
test.each(['cancel','logout','local','newQueue','otherProject','deleted','missingEmployee','changedRemote','alternateKey','paused','retry'])('protege los datos ante %s',async reason=>{
    if(reason==='cancel') api.confirm.mockResolvedValue(false);
    if(reason==='logout') api.confirm.mockImplementation(async()=>{current=false;return true;});
    if(reason==='local') local.hoursWorked=8;
    if(reason==='newQueue') rows.push({...row,key:2,ownerUid:'A'});
    if(reason==='otherProject') employee.projectId='p2';
    if(reason==='deleted') employee.deletedAt=10;
    if(reason==='missingEmployee') employee=null;
    if(reason==='changedRemote') cloud.records[key]={...record,hoursWorked:8};
    if(reason==='alternateKey') cloud.records['e1_'+day]={...record,hoursWorked:10};
    if(reason==='paused') project.status='closed';
    if(reason==='retry') api.transaction.mockImplementation(async fn=>{current=false;return fn({project,employee:()=>employee,cloud,write:api.write});});
    const outcome=await recoverDay(api,day);
    expect(['cancelled','blocked','conflict','stale']).toContain(outcome);
    if(['cancel','logout','local','newQueue'].includes(reason)) expect(api.transaction).not.toHaveBeenCalled();
    expect(api.write).not.toHaveBeenCalled();
    expect(api.finish).not.toHaveBeenCalled();
});
test('una versión modificada durante la confirmación permanece intacta',async()=>{
    api.confirm.mockImplementation(async()=>{row.records[key].hoursWorked=7;local.hoursWorked=7;return true;});
    expect(await recoverDay(api,day)).toBe('stale');
    expect(api.transaction).not.toHaveBeenCalled();
});
test('no ofrece registros financieros, borrados, cuentas ajenas, reparaciones ni entradas nuevas sin sesión',async()=>{
    rows=[{...row,kind:'payrollClosure'},{...row,kind:'delete'},{...row,ownerUid:null},
        {...row,ownerUid:'B'},{...row,source:'ownership-repair'},{...row,status:'dead'}];
    expect((await reviewLegacy(api)).days).toEqual([]);
});
test('si cambia la cola tras confirmar en la nube no se marca la nueva versión',async()=>{
    api.finish.mockImplementation(async mutate=>mutate({...row,ts:999}));
    expect(await recoverDay(api,day)).toBe('stale');
});
test('un fallo de lectura no se confunde con un día vacío',async()=>{
    api.transaction.mockRejectedValue(new Error('offline'));
    await expect(recoverDay(api,day)).rejects.toThrow('offline');
    expect(api.finish).not.toHaveBeenCalled();
});


test('un conflicto en el segundo empleado impide escribir incluso el primero',async()=>{
    const other='e2-'+day;
    row.records[other]={...record,employeeId:'e2'};
    api.local=async k=>({key:k,...row.records[k]});
    api.transaction=async fn=>fn({project,employee:id=>({...employee,id}),cloud,write:api.write});
    cloud.records[other]={...row.records[other],hoursWorked:8};
    expect(await recoverDay(api,day)).toBe('conflict');
    expect(api.write).not.toHaveBeenCalled();
    expect(api.finish).not.toHaveBeenCalled();
    cloud.records[other]={...row.records[other]};
    expect(await recoverDay(api,day)).toBe('recovered');
    expect(api.write).toHaveBeenCalledWith({[key]:record});
});
test.each([{notes:'privado'},{voiceNoteRequests:[{}]},{unknownField:10},{overtimeHours:-1},
    {deletedAt:12},{hoursWorked:25}])('excluye datos sensibles o inválidos %p',async fields=>{
    Object.assign(row.records[key],fields);
    Object.assign(local,fields);
    expect((await reviewLegacy(api)).days).toEqual([]);
    expect(await recoverDay(api,day)).toBe('blocked');
    expect(api.confirm).not.toHaveBeenCalled();
});
test('un día borrado o mal formado no equivale a un día ausente',async()=>{
    cloud.deletedAt=12;
    expect(await recoverDay(api,day)).toBe('conflict');
    cloud={};
    expect(await recoverDay(api,day)).toBe('conflict');
    expect(api.write).not.toHaveBeenCalled();
});
test('no recupera un empleado con borrado pendiente',async()=>{
    rows.push({kind:'delete',entity:'employee',id:'e1',status:'pending'});
    expect(await recoverDay(api,day)).toBe('blocked');
    expect(api.transaction).not.toHaveBeenCalled();
});
test('una obra fusionada ya no es destino válido aunque figure activa',async()=>{
    project.mergedIntoId='p2';
    expect(await recoverDay(api,day)).toBe('blocked');
    expect(api.write).not.toHaveBeenCalled();
});
test('si la transacción se repite, una edición concurrente bloquea el segundo intento',async()=>{
    api.transaction=async fn=>{
        const staged=jest.fn();
        await fn({project,employee:()=>employee,cloud,write:staged});
        expect(staged).toHaveBeenCalledTimes(1);
        cloud.records[key]={...record,hoursWorked:9};
        return fn({project,employee:()=>employee,cloud,write:api.write});
    };
    expect(await recoverDay(api,day)).toBe('conflict');
    expect(api.write).not.toHaveBeenCalled();
    expect(api.finish).not.toHaveBeenCalled();
});
const source={voiceActorUid:'A',voiceRequestId:'4b41c783-3271-44f3-ad9c-7b9370ce468d'};
function addNote(patch={}) {
    api.uid='A';
    const fields={notes:'Texto de prueba',noteUpdatedAt:222,voiceNoteRequests:[source],
        noteCard:{folder:'archive',pinned:true,updatedAt:223},...patch};
    Object.assign(local,fields);
    Object.assign(row.records[key],fields);
}
test('recupera el texto y conserva el archivo y fijación sin divulgar el contenido en el diálogo',async()=>{
    addNote({_isDirty:true});
    expect((await reviewLegacy(api)).days).toEqual([day]);
    expect(await recoverDay(api,day)).toBe('recovered');
    const info=api.confirm.mock.calls[0][0];
    expect(info).toMatchObject({voiceCount:1,verifyCount:0});
    expect(JSON.stringify(info)).not.toContain(local.notes);
    const {_isDirty,...payload}=row.records[key];
    expect(api.write).toHaveBeenCalledWith({[key]:payload});
    expect(row.records[key]._isDirty).toBe(true);
});
test('nota escrita sin autor permite verificar una copia idéntica sin subir el texto',async()=>{
    addNote({voiceNoteRequests:[]});
    expect(await recoverDay(api,day)).toBe('unverified');
    expect(api.finish).not.toHaveBeenCalled();
    cloud.records[key]={...row.records[key]};
    expect(await recoverDay(api,day)).toBe('matched');
    expect(api.confirm).toHaveBeenCalledWith(expect.objectContaining({voiceCount:0,verifyCount:1}));
    expect(api.write).not.toHaveBeenCalled();
});
test.each([
    {voiceNoteRequests:[{...source,voiceActorUid:'B'}]},
    {voiceNoteRequests:[source,{...source,voiceActorUid:'B'}]},
    {voiceNoteRequests:[source,source]},
    {voiceNoteRequests:[{...source,audio:'privado'}]},
    {voiceNoteRequests:[{...source,voiceRequestId:' '}]},
    {noteCard:{folder:'trash',updatedAt:223,pinned:false}},
    {noteCard:{folder:'active',updatedAt:223,pinned:false,extra:1}},
    {notes:''},{notes:42},{noteUpdatedAt:0},{audio:'privado'}
])('bloquea la nota insegura %p antes de abrir Firebase',async patch=>{
    addNote(patch);
    expect((await reviewLegacy(api)).days).toEqual([]);
    expect(await recoverDay(api,day)).toBe('blocked');
    expect(api.transaction).not.toHaveBeenCalled();
});
test('un cambio de texto en la nube bloquea todo el día',async()=>{
    addNote();
    cloud.records[key]={...row.records[key],notes:'otra versión'};
    expect(await recoverDay(api,day)).toBe('conflict');
    expect(api.write).not.toHaveBeenCalled();
});
test('una grabación ya usada por otra persona ese día nunca se duplica',async()=>{
    addNote();
    cloud.records.other.voiceNoteRequests=[source];
    expect(await recoverDay(api,day)).toBe('conflict');
    expect(api.write).not.toHaveBeenCalled();
});
test('cancelar el envío con notas conserva el pendiente',async()=>{
    addNote();
    api.confirm.mockResolvedValue(null);
    expect(await recoverDay(api,day)).toBe('cancelled');
    expect(api.transaction).not.toHaveBeenCalled();
    expect(api.finish).not.toHaveBeenCalled();
});
test('una nota nueva sin marcaje preserva la versión especial -1',async()=>{
    addNote({updatedAt:-1,present:false,multiPosition:false,positionHours:[],isHoliday:false});
    expect(await recoverDay(api,day)).toBe('recovered');
    expect(api.write.mock.calls[0][0][key]).toMatchObject({present:false,updatedAt:-1,hoursWorked:0});
});
test.each([{present:true},{hoursWorked:8},{overtimeHours:1},{positionHours:[8]}])('la versión -1 no admite horas ni marcaje %p',async patch=>{
    addNote({updatedAt:-1,present:false,multiPosition:false,positionHours:[],isHoliday:false,...patch});
    expect(await recoverDay(api,day)).toBe('blocked');
    expect(api.transaction).not.toHaveBeenCalled();
});
test('no permite audio anidado en los datos de una posición',async()=>{
    addNote({positionAssignments:[{audio:'data:audio/webm;base64,AAAA'}]});
    expect(await recoverDay(api,day)).toBe('blocked');
    expect(api.transaction).not.toHaveBeenCalled();
});
