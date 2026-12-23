/**
 * 🧹 ProjectCleanupCandidates.js
 *
 * Detecta y elimina (solo tras confirmación explícita del usuario):
 * 1. Datos de prueba (`DemoSeed.js`): empleados demo, puestos demo, líder demo
 *    y asistencias ligadas exclusivamente a empleados demo.
 * 2. Elementos de catálogo sin ninguna referencia (`unusedPositions`,
 *    `unusedLeaders`): puestos o líderes que no están asociados a ningún
 *    empleado, asistencia, cierre de nómina ni relación cruzada entre ellos.
 *
 * Garantías de seguridad:
 * - Nunca propone ni elimina nada referenciado en `payrollClosures`.
 * - Nunca propone eliminar puestos/líderes demo usados por empleados reales.
 * - Solo borra los IDs confirmados en IndexedDB; no toca `projects`,
 *   `payrollClosures`, `projectPayrollConfigs` ni `pettyCash`.
 */

import { isDemoEmployeeId } from '../../data/DemoSeed.js';

export const DEMO_POSITION_IDS = new Set([
    'pos-albanil',
    'pos-carpintero',
    'pos-ayudante',
    'pos-gerente'
]);

export const DEMO_LEADER_IDS = new Set(['lead-001']);

function toId(value) {
    if (value == null) return null;
    const t = String(value).trim();
    return t || null;
}

function collectAttendanceEntries(attendance) {
    if (!attendance || typeof attendance !== 'object' || Array.isArray(attendance)) return [];
    return Object.entries(attendance).filter(([, rec]) => rec && typeof rec === 'object');
}

function collectClosureRefs(payrollClosures = []) {
    const employeeIds = new Set();
    const positionIds = new Set();
    const leaderIds = new Set();
    for (const closure of (Array.isArray(payrollClosures) ? payrollClosures : [])) {
        for (const row of (Array.isArray(closure?.rows) ? closure.rows : [])) {
            const eid = toId(row?.employeeId);
            if (eid) employeeIds.add(eid);
            const pid = toId(row?.positionId);
            if (pid) positionIds.add(pid);
            const lid = toId(row?.leaderId);
            if (lid) leaderIds.add(lid);
            if (Array.isArray(row?.leaderRefs)) {
                for (const ref of row.leaderRefs) {
                    const r = toId(typeof ref === 'object' ? ref?.id : ref);
                    if (r) leaderIds.add(r);
                }
            }
        }
    }
    return { employeeIds, positionIds, leaderIds };
}

function collectEmployeeRefs(employees = []) {
    const positionIds = new Set();
    const leaderIds = new Set();
    for (const emp of employees) {
        if (!emp || typeof emp !== 'object') continue;
        const p = toId(emp.position);
        if (p) positionIds.add(p);
        const pId = toId(emp.positionId);
        if (pId) positionIds.add(pId);
        if (Array.isArray(emp.positions)) {
            for (const x of emp.positions) {
                const px = toId(typeof x === 'object' ? x?.id : x);
                if (px) positionIds.add(px);
            }
        }
        if (Array.isArray(emp.positionAssignments)) {
            for (const a of emp.positionAssignments) {
                const pa = toId(a?.positionId || a?.id);
                if (pa) positionIds.add(pa);
            }
        }
        const lid = toId(emp.leaderId);
        if (lid) leaderIds.add(lid);
        const lObj = toId(typeof emp.leader === 'object' ? emp.leader?.id : emp.leader);
        if (lObj) leaderIds.add(lObj);
    }
    return { positionIds, leaderIds };
}

function collectAttendanceRefs(attendanceEntries = []) {
    const positionIds = new Set();
    const leaderIds = new Set();
    for (const [, rec] of attendanceEntries) {
        const pid = toId(rec.positionId);
        if (pid) positionIds.add(pid);
        const lid = toId(rec.leaderId);
        if (lid) leaderIds.add(lid);
        if (Array.isArray(rec.positionHours)) {
            for (const ph of rec.positionHours) {
                const phId = toId(ph?.positionId);
                if (phId) positionIds.add(phId);
            }
        }
    }
    return { positionIds, leaderIds };
}

/**
 * Encuentra registros de prueba (`DemoSeed.js`) seguros de eliminar.
 * Cualquier elemento referenciado en `payrollClosures` o por empleados reales
 * se excluye y se cuenta en `protectedCount`.
 */
export function findDemoCleanupCandidates({
    employees = [],
    positions = [],
    leaders = [],
    attendance = {},
    payrollClosures = []
} = {}) {
    const empList = Array.isArray(employees) ? employees : [];
    const posList = Array.isArray(positions) ? positions : [];
    const leadList = Array.isArray(leaders) ? leaders : [];
    const attEntries = collectAttendanceEntries(attendance);
    const closureRefs = collectClosureRefs(payrollClosures);

    let protectedCount = 0;

    const removableEmployees = [];
    const removableEmployeeIds = new Set();
    for (const emp of empList) {
        const eid = toId(emp?.id);
        if (!eid || !isDemoEmployeeId(eid)) continue;
        if (closureRefs.employeeIds.has(eid)) {
            protectedCount += 1;
            continue;
        }
        removableEmployees.push(emp);
        removableEmployeeIds.add(eid);
    }

    const realEmployees = empList.filter((e) => !removableEmployeeIds.has(toId(e?.id)));
    const realEmpRefs = collectEmployeeRefs(realEmployees);
    const nonDemoAttEntries = attEntries.filter(([, rec]) => !removableEmployeeIds.has(toId(rec?.employeeId)));
    const nonDemoAttRefs = collectAttendanceRefs(nonDemoAttEntries);

    const removablePositions = [];
    for (const pos of posList) {
        const pid = toId(pos?.id);
        if (!pid || !DEMO_POSITION_IDS.has(pid)) continue;
        if (closureRefs.positionIds.has(pid) || realEmpRefs.positionIds.has(pid) || nonDemoAttRefs.positionIds.has(pid)) {
            protectedCount += 1;
            continue;
        }
        removablePositions.push(pos);
    }

    const removableLeaders = [];
    for (const lead of leadList) {
        const lid = toId(lead?.id);
        if (!lid || !DEMO_LEADER_IDS.has(lid)) continue;
        if (closureRefs.leaderIds.has(lid) || realEmpRefs.leaderIds.has(lid) || nonDemoAttRefs.leaderIds.has(lid)) {
            protectedCount += 1;
            continue;
        }
        removableLeaders.push(lead);
    }

    const attendanceKeys = attEntries
        .filter(([, rec]) => removableEmployeeIds.has(toId(rec?.employeeId)))
        .map(([key]) => key);

    return {
        employees: removableEmployees,
        positions: removablePositions,
        leaders: removableLeaders,
        attendanceKeys,
        protectedCount,
        totalCount: removableEmployees.length + removablePositions.length + removableLeaders.length + attendanceKeys.length
    };
}

/**
 * Encuentra puestos y líderes que no tienen ninguna referencia asociada
 * (ni empleados, ni asistencias, ni cierres, ni relaciones cruzadas).
 */
export function findUnusedCatalogCandidates({
    employees = [],
    positions = [],
    leaders = [],
    attendance = {},
    payrollClosures = []
} = {}) {
    const empList = Array.isArray(employees) ? employees : [];
    const posList = Array.isArray(positions) ? positions : [];
    const leadList = Array.isArray(leaders) ? leaders : [];
    const attEntries = collectAttendanceEntries(attendance);

    const closureRefs = collectClosureRefs(payrollClosures);
    const empRefs = collectEmployeeRefs(empList);
    const attRefs = collectAttendanceRefs(attEntries);

    const positionIdsFromLeaders = new Set();
    const leaderIdsFromPositions = new Set();
    for (const lead of leadList) {
        const p = toId(lead?.positionId);
        if (p) positionIdsFromLeaders.add(p);
        if (Array.isArray(lead?.positions)) {
            for (const x of lead.positions) {
                const px = toId(typeof x === 'object' ? x?.id : x);
                if (px) positionIdsFromLeaders.add(px);
            }
        }
    }
    for (const pos of posList) {
        const lid = toId(pos?.leaderId);
        if (lid) leaderIdsFromPositions.add(lid);
    }

    const unusedPositions = posList.filter((pos) => {
        const pid = toId(pos?.id);
        if (!pid) return false;
        return !empRefs.positionIds.has(pid)
            && !attRefs.positionIds.has(pid)
            && !closureRefs.positionIds.has(pid)
            && !positionIdsFromLeaders.has(pid);
    });

    const unusedLeaders = leadList.filter((lead) => {
        const lid = toId(lead?.id);
        if (!lid) return false;
        const hasOwnPositions = Boolean(toId(lead?.positionId)) || (Array.isArray(lead?.positions) && lead.positions.length > 0);
        return !hasOwnPositions
            && !empRefs.leaderIds.has(lid)
            && !attRefs.leaderIds.has(lid)
            && !closureRefs.leaderIds.has(lid)
            && !leaderIdsFromPositions.has(lid);
    });

    return {
        unusedPositions,
        unusedLeaders,
        totalCount: unusedPositions.length + unusedLeaders.length
    };
}

/**
 * Elimina de IndexedDB únicamente los IDs/claves seleccionados.
 * Nunca modifica `projects`, `payrollClosures`, `projectPayrollConfigs` ni `pettyCash`.
 */
export async function applyCleanupSelection({
    db,
    employeeIds = [],
    positionIds = [],
    leaderIds = [],
    attendanceKeys = []
} = {}) {
    if (!db || typeof db.delete !== 'function') {
        throw new Error('Se requiere una instancia válida de IndexedDB para limpiar registros.');
    }
    if (typeof db.init === 'function') await db.init();

    const deleted = { employees: 0, positions: 0, leaders: 0, attendance: 0 };

    for (const id of employeeIds) {
        await db.delete('employees', id);
        deleted.employees += 1;
    }
    for (const key of attendanceKeys) {
        await db.delete('attendance', key);
        deleted.attendance += 1;
    }
    for (const id of positionIds) {
        await db.delete('positions', id);
        deleted.positions += 1;
    }
    for (const id of leaderIds) {
        await db.delete('leaders', id);
        deleted.leaders += 1;
    }

    return deleted;
}

export default {
    DEMO_POSITION_IDS,
    DEMO_LEADER_IDS,
    findDemoCleanupCandidates,
    findUnusedCatalogCandidates,
    applyCleanupSelection
};
