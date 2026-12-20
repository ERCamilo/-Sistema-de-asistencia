const approved = r => ['aprobada', 'aplicada_directa'].includes(r.estado);
const key = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const label = e => '#' + (e.number ?? '—') + ' · ' + (e.name || 'Sin nombre');

export function compareEmployees(local, remote, history) {
    // Only confirmed aliases and exact IDs establish identity. Never infer a link from a name.
    const aliases = new Map();
    for (const request of history.filter(approved).reverse()) {
        for (const pair of request.mapeoEmpleados || []) {
            aliases.set(pair.origenEmployeeId, pair.saEmployeeId);
        }
    }
    const index = new Map(remote.map(e => [e.employee_id, e]));
    const counts = new Map();
    const resolve = e => aliases.get(e.saEmployeeId) || e.saEmployeeId;
    for (const e of local) counts.set(resolve(e), (counts.get(resolve(e)) || 0) + 1);
    const used = new Set();
    const rows = local.map(e => {
        const id = resolve(e);
        const match = index.get(id);
        if (match) {
            used.add(id);
            const same = key(e.name) === key(match.name) && key(e.number) === key(match.number);
            const title = counts.get(id) > 1 ? 'Identidad duplicada' : same ? 'Coincide' : 'Datos distintos';
            return { title, local: label(e), remote: label(match) };
        }
        const candidates = remote.filter(r => key(e.name) === key(r.name) || key(e.number) === key(r.number));
        for (const candidate of candidates) used.add(candidate.employee_id);
        return { title: candidates.length ? 'Posible coincidencia' : 'Solo en SA',
            local: label(e), remote: candidates.map(label).join(' / ') };
    });
    for (const e of remote) {
        if (!used.has(e.employee_id)) rows.push({ title: 'Solo en Supabase', remote: label(e) });
    }
    return rows;
}

export async function reviewLink(client, revision, roster, target, readOnly = false) {
    const origin = roster.saProjectId;
    const { proyectos } = await client.me();
    const project = proyectos.find(p => p.sa_project_id === target);
    if (!project || !Array.isArray(project.origenes)) throw new Error('Selecciona una obra autorizada.');
    const linked = target === origin || project.origenes.includes(origin);
    if (readOnly && !linked) throw new Error('La vinculación cambió. Abre de nuevo la conexión.');
    if (!readOnly && (project.origenes.length || proyectos.some(p =>
        p.sa_project_id === origin || p.origenes?.includes(origin)))) {
        throw new Error('Ya existe una vinculación para una de estas obras. Revisa los orígenes en Revisiones.');
    }
    const [remote, requests] = await Promise.all([
        revision.request('list_roster', { sa_project_id: target }),
        client.listLinkRequests({ saProjectId: target })
    ]);
    if (!Array.isArray(remote) || remote.some(e => !e.employee_id) || !Array.isArray(requests)) {
        throw new Error('No se pudo verificar el personal de la obra.');
    }
    if (!readOnly && (project.vinculaciones_pendientes > 0 || requests.some(r => r.estado === 'pendiente'))) {
        throw new Error('Ya hay una solicitud pendiente en esta obra. Resuélvela en Revisiones antes de continuar.');
    }
    const history = requests.filter(r => r.saProjectId === target && r.origenSaId === origin);
    const rows = compareEmployees(roster.employees, remote, history);
    // In-memory only. A second read must still match both sides before staging.
    const signature = JSON.stringify([origin, target, project.nombre, project.empresa, roster.employees, remote, rows]);
    return { rows, signature, target, name: project.nombre || target, count: roster.employees.length };
}
