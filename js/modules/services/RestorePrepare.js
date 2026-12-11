import { captureAttendancePositionAssignments } from '../features/employees/EmployeePositionAssignments.js';
/**
 * 🧰 RestorePrepare.js — prepara un snapshot para que la restauración GANE.
 *
 * Incidente de campo 2026-07-11: restaurar aplicaba el snapshot con sus
 * estampas VIEJAS. Con el portero por-registro (LWW por updatedAt +
 * positionsUpdatedAt + tombstones), el dato restaurado perdía todos los
 * merges contra la nube "más nueva", el watermark de subida lo filtraba y
 * nunca viajaba, y el limpiador de integridad terminaba borrando las
 * posiciones de todos los empleados y propagando el borrado.
 *
 * Restaurar significa "quiero ESTE estado". Este módulo re-estampa todo el
 * snapshot con `now` para que:
 *   - cada entidad gane el LWW entrante (incluida la frescura fina de
 *     puestos) y REVIVA sobre tombstones más viejos;
 *   - el tracker de subida las vea como cambiadas (junto con el reset de
 *     watermarks que hace el caller) y el roster completo re-suba;
 *   - la asistencia viaje entera por el canal dateKeys (el espejo la
 *     excluye — sin fechas explícitas jamás subiría).
 *
 * Puro: no toca state, no muta el snapshot de entrada.
 */

import { stampAttendanceWrite } from '../features/attendance/AttendanceRecordWriter.js';

/**
 * @param {object|null} snapshotState — el `state` guardado dentro del snapshot.
 * @param {{now?: number}} [opts]
 * @returns {{employees: object[], positions: object[], leaders: object[],
 *            attendance: Object<string, object>, dateKeys: string[]}}
 */
// Full replacement of the main local dataset requires explicit coverage.
// Missing fields are not equivalent to intentional empty catalogs.
function validRestoreId(value){
    if(typeof value!=='string'&&!(Number.isSafeInteger(value)&&value!==0))return false;
    const id=String(value);
    if(!id||id!==id.trim()||id.includes('/')||id==='.'||id==='..'||/^__.*__$/.test(id))return false;
    try{return encodeURIComponent(id).replace(/%[0-9A-F]{2}/g,'x').length<=1500;}catch(_){return false;}
}
function attendanceReference(key,record){
    const match=/^(.+)[-_](\d{4}-\d{2}-\d{2})$/.exec(key);
    return {employeeId:record.employeeId??match?.[1],date:record.date??match?.[2],match};
}
function validDate(date){
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
    const parsed=new Date(date+'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
}
export function validateRestorableState(src){
    const fail=()=>{throw Object.assign(Error('El respaldo no contiene un conjunto principal completo y verificable. Revísalo antes de restaurar.'),{code:'failed-precondition'});};
    if(!src||typeof src!=='object'||Array.isArray(src))fail();
    for(const key of ['employees','positions','leaders']){
        const rows=src[key];
        if(!Array.isArray(rows)||rows.some(row=>!row||typeof row!=='object'||Array.isArray(row)||!validRestoreId(row.id))||new Set(rows.map(row=>String(row.id))).size!==rows.length)fail();
    }
    if(!src.attendance||typeof src.attendance!=='object'||Array.isArray(src.attendance))fail();
    const identities=new Set();
    for(const [key,rec] of Object.entries(src.attendance)){
        if(!rec||typeof rec!=='object'||Array.isArray(rec))fail();
        const {employeeId,date,match}=attendanceReference(key,rec);
        if(!match||!validRestoreId(employeeId)||!validDate(date))fail();
        if(match&&(String(employeeId)!==match[1]||date!==match[2]))fail();
        const identity=JSON.stringify([String(employeeId),date]);
        if(identities.has(identity))fail();
        identities.add(identity);
    }
    return true;
}

export function prepareRestoredState(snapshotState, { now = Date.now(), strict=false } = {}) {
    if(strict)validateRestorableState(snapshotState);
    const src = (snapshotState && typeof snapshotState === 'object') ? snapshotState : {};

    const employees = (Array.isArray(src.employees) ? src.employees : []).map(e => ({
        ...e,
        updatedAt: now,
        positionsUpdatedAt: now
    }));
    const positions = (Array.isArray(src.positions) ? src.positions : []).map(p => ({
        ...p,
        updatedAt: now
    }));
    const leaders = (Array.isArray(src.leaders) ? src.leaders : []).map(l => ({
        ...l,
        updatedAt: now
    }));

    const attendance = {};
    const dates = new Set();
    Object.entries(src.attendance || {}).forEach(([key, rec]) => {
        if (!rec || typeof rec !== 'object') return;
        const legacyDate = /\d{4}-\d{2}-\d{2}$/.exec(key)?.[0];
        const reference = { ...rec, date: rec.date || legacyDate,
            employeeId: rec.employeeId || (legacyDate ? key.slice(0, -11) : null) };
        const captured = captureAttendancePositionAssignments(reference,
            { ...src, attendance: { [`${reference.employeeId}-${reference.date}`]: reference } }, now);
        const normalized=strict?{...rec,employeeId:attendanceReference(key,rec).employeeId,date:attendanceReference(key,rec).date}:rec;
        attendance[key] = stampAttendanceWrite(captured.positionAssignments
            ? { ...normalized, positionAssignments: captured.positionAssignments } : normalized, now);
        // Registros legacy sin `date`: derivar del sufijo de la clave
        // (emp-YYYY-MM-DD o emp_YYYY-MM-DD), como AttendanceCleanup y
        // syncHistory. Sin esto ese día queda fuera de dateKeys y jamás
        // sube (el espejo excluye asistencia).
        const date = rec.date ||
            ((/[-_](\d{4}-\d{2}-\d{2})$/.exec(key) || [])[1] || null);
        if (date) dates.add(date);
    });

    return { employees, positions, leaders, attendance, dateKeys: [...dates] };
}

export default prepareRestoredState;
