import { buildSaPublicationPayload, buildSaStructure, buildSaFinancesPayload } from './SaPublicationService.js';

const text = value => String(value ?? '').trim();
const key = value => text(value).toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
const ticket = value => text(value) && Number.isFinite(Number(value)) ? String(Number(value)) : key(value);
const label = row => '#' + (row.number || '—') + ' · ' + row.name;
const jobNames = row => (row.positions?.map(p => p.name).join(', ') || row.position || 'Sin puesto');
const describe = row => jobNames(row) + (row.paused ? ' · En pausa' : '');

export function connectionFor(projects, origin) {
    if (!origin || !Array.isArray(projects)) throw new Error('No se pudo comprobar el proyecto activo.');
    const hits = projects.filter(p => p.sa_project_id === origin || p.origenes?.includes(origin));
    if (hits.some(p => !['admin', 'revisor', 'revision'].includes(p.rol))) {
        throw new Error('Tu cuenta no puede administrar ni revisar esta obra.');
    }
    if (hits.length > 1 || hits.some(p => !Array.isArray(p.origenes) || p.origenes.some(id => id !== origin))) {
        throw new Error('Hay varias obras asociadas. Revisa los vínculos en Revisiones antes de continuar.');
    }
    return hits[0] || null;
}

export async function requireConnection(api, origin, signal) {
    const account = await api.me({ signal });
    const project = connectionFor(account?.proyectos, origin);
    if (!project) {
        throw new Error('Vincula la obra activa desde General → Conexiones antes de continuar.');
    }
    return project;
}

async function readLegacyRoster(api, revision, project, signal) {
    const params = { sa_project_id: project.sa_project_id };
    try {
        const employees = await revision.request('list_roster', params, { signal });
        return { employees, identitiesOnly: false };
    } catch (error) {
        // Algunas versiones de Revisiones solo admiten su propio dominio.
        // La consulta de SA exige al propietario y no incluye los puestos.
        if (error.code !== 'NETWORK_ERROR' || signal?.aborted || project.rol !== 'admin') throw error;
        const data = await api.request('employee_access', params, { signal });
        const employees = Array.isArray(data?.empleados) && data.empleados.map(e => ({
            employee_id: e?.employee_id, name: text(e?.nombre), number: text(e?.numero)
        }));
        return { employees, identitiesOnly: true };
    }
}

// Un despliegue escalonado puede dejar la API anterior en servicio.
// Usa sus permisos de lectura y no generes una versión que permita escribir.
export async function readOnlyComparison({ api, revision, local, project, signal }) {
    const target = project.sa_project_id;
    const history = await api.listLinkRequests({ saProjectId: target, signal });
    const { employees, identitiesOnly } = await readLegacyRoster(api, revision, project, signal);
    if (!Array.isArray(employees) || employees.some(e => !e?.employee_id || !text(e.name) || !text(e.number)) || !Array.isArray(history)) {
        throw new Error('No se pudo comprobar el personal de Supabase.');
    }
    const aliases = history.filter(r => r.saProjectId === target && r.origenSaId === local.saProjectId &&
        ['aprobada', 'aplicada_directa'].includes(r.estado)).reverse().flatMap(r => r.mapeoEmpleados || []);
    const { personal } = buildConnectionChanges(local, { saProjectId: target }, 'vincular', {});
    const people = personal?.employees || [];
    if (!identitiesOnly) return { rows: compareEmployees(people, employees, aliases) };
    const identities = people.map(({ saEmployeeId, name, number }) => ({ saEmployeeId, name, number }));
    const rows = compareEmployees(identities, employees, aliases);
    return { identitiesOnly, rows: rows.map(row => ({ ...row, localDetail: '', remoteDetail: '' })) };
}

export function assertComparison(remote, origin, id, linked) {
    if (!remote || remote.saProjectId !== id || remote.origenSaId !== origin ||
        !['admin', 'revisor', 'revision'].includes(remote.rol) ||
        !Array.isArray(remote.empleados) || !Array.isArray(remote.pares) ||
        remote.empleados.some(e => !e?.employee_id) || !remote.version) {
        throw new Error('No se pudo verificar el destino para esta cuenta.');
    }
    if (remote.ocupada || linked !== remote.vinculada) throw new Error('La vinculación cambió. Actualiza tus obras.');
    if (remote.pendiente) throw new Error('Ya hay una solicitud pendiente. Revísala antes de continuar.');
}

// Una coincidencia de nombre o número solo es una sugerencia. Los pares ya
// confirmados en el servidor se aplican incluso si ambas fichas cambiaron.
export function compareEmployees(local, remote, pairs = [], choices = new Map()) {
    const aliases = new Map(pairs.map(p => [p.origenEmployeeId, p.saEmployeeId]));
    const index = new Map(remote.map(e => [e.employee_id, e]));
    const owners = new Map(pairs.map(p => [p.saEmployeeId, p.origenEmployeeId]));
    const used = new Set(), suggestions = new Set();
    const byNumber = new Map(), byName = new Map();
    function add(map, id, value) {
        if (!id) return;
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(value);
    }
    for (const e of remote) {
        add(byNumber, ticket(e.number), e);
        add(byName, key(e.name), e);
    }
    for (const e of local) {
        const id = aliases.get(e.saEmployeeId) || e.saEmployeeId;
        if (index.has(id)) used.add(id);
    }
    const rows = local.map(e => {
        const id = e.saEmployeeId;
        const saved = aliases.get(id) || id;
        const confirmed = index.get(saved);
        const chosen = choices.get(id);
        const match = confirmed || (chosen ? index.get(chosen) : null);
        const sameNumber = byNumber.get(ticket(e.number)) || [];
        const candidates = [...new Set([...sameNumber, ...(byName.get(key(e.name)) || [])])];
        const conflict = (aliases.has(id) && !confirmed) || (chosen && !match)
            || (match && owners.has(match.employee_id) && owners.get(match.employee_id) !== id)
            || (match && sameNumber.some(r => r !== match))
            || (!confirmed && match && used.has(match.employee_id));
        const changed = match && (e.name !== match.name || e.number !== match.number || describe(e) !== describe(match)
            || (match.positions?.length && e.positions?.some((p,i) => p.id !== match.positions[i]?.id)));
        const ambiguous = !match && candidates.length > 0 && (chosen !== '' || sameNumber.length > 0);
        const title = conflict ? 'Identidad duplicada' : match ? (changed ? 'Datos distintos' : 'Coincide')
            : ambiguous ? 'Posible coincidencia' : 'Solo en SA';
        if (match) used.add(match.employee_id);
        if (ambiguous) for (const candidate of candidates) suggestions.add(candidate.employee_id);
        return {
            id, title, local: label(e), localDetail: describe(e),
            remote: match ? label(match) : '', remoteDetail: match ? describe(match) : '',
            manual: !confirmed, selected: chosen, numberMatched: sameNumber.length > 0,
            candidates, blocked: Boolean(conflict || ambiguous),
            pair: !confirmed && match ? { origenEmployeeId: id, saEmployeeId: match.employee_id } : null
        };
    });
    for (const e of remote) {
        if (!used.has(e.employee_id) && !suggestions.has(e.employee_id)) rows.push({ title: 'Solo en Supabase', remote: label(e), remoteDetail: describe(e) });
    }
    return rows;
}

export function buildConnectionChanges(local, remote, mode, blocks, exportedAt) {
    const base = { ...local, origenSaId: local.saProjectId, saProjectId: remote.saProjectId, exportedAt };
    const linking = mode !== 'actualizar';
    const changes = {};
    if ((linking || blocks.name) && local.projectName?.trim()) changes.nombre = local.projectName.trim();
    const includePersonal = (linking || blocks.people) && local.employees.length > 0;
    const includeCalendar = !linking && blocks.calendar;
    const includeClosures = !linking && blocks.closures;
    if (includePersonal || includeCalendar || includeClosures) {
        const { payload } = buildSaPublicationPayload({ ...base, includePersonal, includeCalendar, includeClosures });
        if (payload.personal) changes.personal = payload.personal;
        if (payload.personal && !linking) changes.estructura = buildSaStructure(local);
        if (payload.calendario) {
            changes.calendario = payload.calendario;
            changes.reglas = {
                overtimeFactor: Number(local.settings?.overtimeFactor ?? 1),
                holidayFactor: Number(local.settings?.holidayFactor ?? 2),
                defaultDeductionPercentage: Number(local.settings?.defaultDeductionPercentage ?? 0)
            };
        }
        if (includeClosures && !payload.cierres) throw new Error('No hay cierres válidos en esta obra. Desmarca ese bloque.');
        if (payload.cierres) changes.cierres = payload.cierres;
    }
    if (!linking && (blocks.salary || blocks.loans)) {
        if (remote.rol !== 'admin') throw new Error('Solo el administrador puede enviar finanzas.');
        const { payload } = buildSaFinancesPayload({ ...base, includeSalaries: blocks.salary, includeLoans: blocks.loans });
        if (!changes.personal) {
            // Aunque el bloque sea privado, cada ID debe apuntar a una ficha confirmada.
            const targets = new Set(remote.empleados.map(e => e.employee_id));
            const aliases = new Map(remote.pares.map(p => [p.origenEmployeeId, p.saEmployeeId]));
            const reserved = new Set(aliases.values());
            const records = [...(payload.sueldos || []), ...(payload.prestamos || [])];
            if (records.some(({ saEmployeeId: id }) => !targets.has(aliases.get(id) || id) || reserved.has(id))) {
                throw new Error('Hay fichas sin vincular. Marca Personal, puestos y líderes para comprobarlas antes de enviar las finanzas.');
            }
        }
        changes.moneda = payload.moneda;
        if (payload.sueldos?.length) changes.sueldos = payload.sueldos;
        if (payload.prestamos?.length) changes.prestamos = payload.prestamos;
        if (!changes.sueldos && !changes.prestamos) throw new Error('No hay sueldos ni préstamos para enviar.');
    }
    if (!linking && !Object.keys(changes).length) throw new Error('Elige al menos un bloque que tenga datos.');
    if (mode === 'solicitar' && !changes.personal) throw new Error('Se requiere personal para solicitar revisión.');
    return changes;
}

export function prepareConnection(local, remote, mode, blocks, choices, exportedAt = new Date().toISOString()) {
    assertComparison(remote, local.saProjectId, remote.saProjectId, mode === 'actualizar');
    const cambios = buildConnectionChanges(local, remote, mode, blocks, exportedAt);
    const rows = cambios.personal ? compareEmployees(cambios.personal.employees, remote.empleados, remote.pares, choices) : [];
    const pairs = rows.filter(r => r.pair).map(r => r.pair);
    if (pairs.length && mode !== 'solicitar') cambios.pares = pairs;
    const payload = { sa_project_id: remote.saProjectId, origen_sa_id: local.saProjectId,
        operacion: mode, version: remote.version, exportado_en: exportedAt, cambios };
    return { payload, rows, blocked: mode !== 'solicitar' && rows.some(r => r.blocked) };
}
