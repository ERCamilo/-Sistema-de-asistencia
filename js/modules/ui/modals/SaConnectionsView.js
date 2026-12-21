import { html, unsafeHtml } from '../../utils/SafeHtml.js';
import { settingsIcon } from '../settings/SettingsNavigationModel.js';

const icon = name => unsafeHtml(settingsIcon(name, { size: 19 }), 'Icono SVG del catálogo fijo de Ajustes');
const role = project => project.rol === 'admin' ? 'Administrador' : 'Revisor';
const disabled = value => value ? 'disabled' : '';
const nametag = p => p.nombre || p.sa_project_id;
const company = p => p.empresa || p.owner_nombre || 'Sin empresa registrada';
const count = (n, singular, plural = singular + 's') => n + ' ' + (n === 1 ? singular : plural);
const people = local => count(local.employees.length, 'empleado') + ' · ' + count(local.positions.length, 'puesto');
const leaders = items => count(items.length, 'líder', 'líderes');
const amount = value => Number(value ?? 0).toLocaleString('es-DO', { maximumFractionDigits: 2 });
const day = iso => iso.split('-').reverse().join('/');
const date = stamp => stamp && !Number.isNaN(Date.parse(stamp))
    ? new Date(stamp).toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' }) : 'Sin envíos anteriores';

// El pie es hermano del área desplazable. Así un control enfocado al final
// del formulario nunca queda debajo del botón de confirmación.
export function placeConnectionFooter(body) {
    body.parentElement.querySelector(':scope > .sc-actions')?.remove();
    const footer = body.querySelector('.sc-actions');
    if (!footer) return;
    footer.classList.add('sa-connect');
    body.after(footer);
}

function actions(label, back = false, locked = false) {
    return html`<div class="sc-actions">
        ${back ? html`<button type="button" data-con="back">${icon('arrowLeft')} Volver</button>` : ''}
        <button type="button" data-con="continue" class="sc-primary" ${disabled(locked)}>
            ${label} ${icon('chevronRight')}
        </button>
    </div>`;
}

function endpoints(s) {
    const dest = s.project;
    return html`<div class="sc-route">
        <div><span class="sc-kicker">${icon('building')} Obra activa en SA</span>
            <strong>${s.local.projectName || s.origin}</strong>
            <small>${people(s.local)}</small></div>
        <span class="sc-bridge" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M3 8h17l-4-4M21 16H4l4 4"/></svg></span>
        <div><span class="sc-kicker">${icon('cloud')} Supabase</span>
            <strong>${dest ? nametag(dest) : 'Sin vincular'}</strong>
            <small>${dest ? company(dest) + ' · ' + role(dest) : 'Elige una obra de tu cuenta'}</small></div>
    </div>`;
}

function invitations(s) {
    return html`<details class="sc-fold" ${s.inviteStatus || s.scanningQr ? 'open' : ''}>
        <summary>${icon('camera')} ¿No aparece tu obra? Usa una invitación</summary>
        <div class="sc-stack">
            <label>Código o enlace de Revisiones
                <input type="text" autocomplete="off" data-pub-invite-input placeholder="Pega la invitación" value="${s.inviteCodeDraft}">
            </label>
            <div class="sc-inline">
                <button type="button" data-pub-qr-scan data-con="scan">${icon('camera')} ${s.scanningQr ? 'Detener cámara' : 'Escanear QR'}</button>
                <button type="button" data-con="invite">Solicitar acceso</button>
            </div>
            ${s.scanningQr ? html`<video data-pub-qr-video muted autoplay playsinline></video>` : ''}
            <p role="status">${s.inviteStatus}</p>
        </div>
    </details>`;
}

function choose(s) {
    const creating = s.screen === 'create';
    const canCreate = s.account?.owner?.estado === 'aprobado';
    return html`<div class="sc-stack">
        <div class="sc-switch">
            <button type="button" data-con="existing" aria-pressed="${String(!creating)}">Obra existente</button>
            ${canCreate ? html`<button type="button" data-con="create" aria-pressed="${String(creating)}">Crear obra</button>` : ''}
        </div>
        ${creating ? html`<div class="sc-stack">
            <label>Nombre en Supabase<input data-name maxlength="200" value="${s.newProjectName}" autocomplete="off"></label>
            <p>Se registrará una obra vacía con la identidad de la obra activa. Después podrás elegir los datos que quieres enviar.</p>
            ${actions('Registrar obra nueva', true, !s.newProjectName.trim())}
        </div>` : html`<div class="sc-stack">
            <h3>Elige la obra que ya existe en Supabase</h3>
            ${s.projects.length > 5 ? html`<input type="search" data-search-project aria-label="Buscar obra o empresa" placeholder="Buscar por obra o empresa">` : ''}
            <div class="sc-destinations" role="group" aria-label="Obras disponibles">
                ${s.projects.map(p => {
                    const reason = p.origenes?.length ? 'Vinculada a otra obra' : p.vinculaciones_pendientes ? 'Pendiente en Revisiones' : '';
                    const duplicate = s.projects.some(x => x !== p && nametag(x) === nametag(p) && company(x) === company(p));
                    return html`<button type="button" data-project="${p.sa_project_id}" aria-pressed="${String(p.sa_project_id === s.project?.sa_project_id)}" ${disabled(reason)}>
                        ${icon('building')}<span><strong>${nametag(p)}</strong><small>${company(p)} · ${role(p)}</small>
                        ${duplicate ? html`<small>ID · ${p.sa_project_id}</small>` : ''}</span>
                        <span class="sc-end">${reason || count(p.conteos?.empleados ?? 0, 'empleado')}</span>
                    </button>`;
                })}
            </div>
            <p data-no-matches ${s.projects.length ? 'hidden' : ''}>No hay obras disponibles para esta cuenta.</p>
            ${s.project ? html`<p>Verás una comparación del personal antes de confirmar.</p>` : ''}
            ${actions('Comparar personal', false, !s.project)}
            ${invitations(s)}
        </div>`}
    </div>`;
}

function home(s) {
    const p = s.project;
    return html`<div class="sc-stack">
        <div class="sc-stats">
            <span><strong>${s.remote?.empleados?.length ?? p.conteos?.empleados ?? 0}</strong>Empleados en Supabase</span>
            <span><strong>${p.conteos?.tarjetas ?? 0}</strong>Tarjetas asignadas</span>
            <span><strong>${p.conteos?.dias_pendientes ?? 0}</strong>Jornadas pendientes</span>
        </div>
        <div class="sc-card-actions">
            <button type="button" data-con="update" data-compare-linked>
                <span class="sc-symbol">${icon('refresh')}</span><span><strong>Actualizar obra</strong>
                <small>Compara el personal y elige qué enviar desde SA.</small></span>${icon('chevronRight')}
            </button>
            <button type="button" data-con="receive">
                <span class="sc-symbol">${icon('download')}</span><span><strong>Recibir asistencia</strong>
                <small>Revisa las diferencias de horas y puestos antes de importar.</small></span>${icon('chevronRight')}
            </button>
        </div>
        <div class="sc-last"><span>Último envío</span><span>${date(s.remote?.ultimaSync || p.ultima_sync)}</span></div>
    </div>`;
}

function options(s) {
    const { local, blocks, remote } = s;
    const admin = remote.rol === 'admin';
    const rows = [
        ['people', 'Personal, puestos y líderes', people(local) + ' · ' + leaders(local.leaders), !local.employees.length],
        ['calendar', 'Horario y calendario', (local.settings.regularHoursPerDay || 8) + ' h por día · Feriados, jornadas especiales y período de pago'],
        ['closures', 'Cierres de nómina', count(local.payrollClosures.length, 'registro') + ' · Incluye anulaciones', !local.payrollClosures.length]
    ];
    if (admin && local.projectName && local.projectName !== remote.nombre) {
        rows.push(['name', 'Actualizar nombre de la obra', (remote.nombre || 'Sin nombre') + ' → ' + local.projectName]);
    }
    const field = ([id, title, desc, off]) => html`<label class="sc-option">
        <input type="checkbox" data-block="${id}" ${blocks[id] ? 'checked' : ''} ${disabled(off)}>
        <span><strong>${title}</strong><small>${desc}</small></span>
    </label>`;
    return html`<div class="sc-stack">
        <h3>¿Qué quieres actualizar en Supabase?</h3>
        <div class="sc-options">${rows.map(field)}</div>
        ${admin ? html`<div class="sc-section">${icon('shield')} Datos privados</div>
            <div class="sc-options">
                ${field(['salary','Sueldos por hora y día','Tarifas individuales y por puesto', !local.employees.length])}
                ${field(['loans','Préstamos','Capital e interés pendientes, pagos, estado y notas', !local.employees.some(e => e.loans?.length)])}
            </div>` : html`<p>Solo un administrador puede cambiar el nombre y enviar sueldos o préstamos.</p>`}
        ${actions('Revisar cambios', true, !Object.values(blocks).some(Boolean))}
    </div>`;
}

function rowView(s, row) {
    const manual = row.manual && s.mode !== 'solicitar' && s.remote?.rol === 'admin';
    const candidates = row.candidates || [];
    const others = manual && s.expanded === row.id
        ? s.remote.empleados.filter(r => !candidates.includes(r)) : [];
    const values = [...candidates, ...others];
    const choice = row.selected && s.remote.empleados.find(r => r.employee_id === row.selected);
    if (choice && !values.includes(choice)) values.push(choice);
    return html`<div class="sc-row" data-kind="${row.title}">
        <div><strong>${row.local || '—'}</strong><small>${row.localDetail}</small></div>
        <div><strong>${row.remote || (row.manual && row.selected !== '' && candidates.length ? candidates.map(e => '#' + e.number + ' · ' + e.name).join(' / ') : '—')}</strong>
            <small>${row.remoteDetail}</small></div>
        <span class="sc-badge ${row.blocked ? 'sc-warn' : row.title === 'Coincide' ? 'sc-ok' : ''}">${row.title}</span>
        ${manual ? html`<div class="sc-pair">
            ${values.length ? html`<select aria-label="Ficha de Supabase para ${row.local}" data-pair="${row.id}">
                <option value="" disabled ${row.selected === undefined ? 'selected' : ''}>Elige la ficha correspondiente</option>
                ${values.map(e => html`<option value="${e.employee_id}" ${row.selected === e.employee_id ? 'selected' : ''}>#${e.number} · ${e.name}</option>`)}
                ${!row.numberMatched ? html`<option value="" ${row.selected === '' ? 'selected' : ''}>Es una persona nueva</option>` : ''}
            </select>` : ''}
            ${s.expanded !== row.id && s.remote.empleados.length > candidates.length ?
                html`<button type="button" class="sc-text" data-more-pairs="${row.id}">Buscar otra ficha</button>` : ''}
        </div>` : ''}
    </div>`;
}

function comparison(s) {
    const { rows } = s.review;
    const differences = rows.filter(row => row.title !== 'Coincide');
    const visible = s.showAll ? rows : differences;
    const maxPage = Math.max(0, Math.ceil(visible.length / 30) - 1);
    const page = Math.min(s.page, maxPage);
    return html`<div class="sc-stack">
        <div class="sc-split">
            <h3>Personal</h3>
            <button type="button" class="sc-text" data-con="filter">${s.showAll ? 'Solo diferencias' : 'Ver todo'} (${s.showAll ? differences.length : rows.length})</button>
        </div>
        <div class="sc-counts">
            ${['Coincide','Datos distintos','Solo en SA','Solo en Supabase','Posible coincidencia','Identidad duplicada'].map(title => {
                const count = rows.filter(row => row.title === title).length;
                return count ? html`<span class="sc-badge">${title} · ${count}</span>` : '';
            })}
        </div>
        ${visible.length ? html`<div class="sc-table">
            <div class="sc-labels"><span>SA · Local</span><span>Supabase</span><span>Resultado</span></div>
            ${visible.slice(page * 30, page * 30 + 30).map(row => rowView(s, row))}
        </div>` : html`<p>${s.review.identitiesOnly ? 'Los nombres y números coinciden en ambas obras.' : 'El personal coincide en ambas obras.'}</p>`}
        ${maxPage > 0 ? html`<div class="sc-split">
            <button type="button" data-page="${page - 1}" ${disabled(page === 0)}>Anterior</button>
            <small>${page + 1} de ${maxPage + 1}</small>
            <button type="button" data-page="${page + 1}" ${disabled(page === maxPage)}>Siguiente</button>
        </div>` : ''}
    </div>`;
}

function preview(s) {
    const { cambios: change } = s.review.payload;
    const update = s.mode === 'actualizar', request = s.mode === 'solicitar';
    const pairs = change.pares?.length ?? 0;
    const period = change.calendario?.periodo;
    const specialDays = Object.keys(change.calendario?.jornadas_sa || {}).length;
    const sum = key => amount(change.prestamos.reduce((n, row) => n + row[key], 0));
    const note = request ? 'Se enviará solo el personal. Cuando se apruebe la solicitud en Revisiones, se aplicarán las fichas revisadas.'
        : update ? 'Se conservan las fichas y los préstamos que no estén en este envío.'
            : 'Se comprobarán los identificadores y números de ficha. Solo se guardarán el vínculo y las equivalencias que elijas.';
    return html`<div class="sc-stack">
        <h3>${update ? 'Revisa lo que vas a enviar' : request ? 'Solicitar revisión del vínculo' : 'Confirma la vinculación'}</h3>
        <p>${note}</p>
        ${update ? html`<div class="sc-list">
            ${change.nombre ? html`<p>Nombre <strong>${s.remote.nombre || 'Sin nombre'} → ${change.nombre}</strong></p>` : ''}
            ${change.estructura ? html`<p>Puestos y líderes <strong>${count(change.estructura.puestos.length, 'puesto')} · ${leaders(change.estructura.lideres)}</strong></p>` : ''}
            ${change.calendario ? html`<p>Horario <strong>${s.remote.calendario?.jornada_horas != null ? s.remote.calendario.jornada_horas + ' h → ' : ''}${change.calendario.jornada_horas} h al día · ${count(specialDays, 'jornada especial', 'jornadas especiales')}</strong></p>
                <p>Feriados <strong>${s.remote.calendario?.feriados?.length ?? 0} → ${change.calendario.feriados.length}</strong></p>
                ${period ? html`<p>Período <strong>${count(period.periodLength, 'día')} desde el ${day(period.periodStart)} · Pago el ${day(period.payDay)}</strong></p>` : ''}` : ''}
            ${change.cierres ? html`<p>Cierres <strong>${count(change.cierres.length, 'registro')} · ${count(change.cierres.filter(c => c.status === 'voided').length, 'anulado')}</strong></p>` : ''}
            ${change.sueldos ? html`<p>Sueldos privados <strong>${count(change.sueldos.length, 'empleado')} · ${change.moneda}</strong></p>` : ''}
            ${change.prestamos ? html`<p>${count(change.prestamos.length, 'préstamo')} <strong>${change.moneda} ${sum('saldoCapital')} de capital · ${sum('saldoInteres')} de interés pendiente</strong></p>` : ''}
        </div>` : ''}
        ${s.review.rows.length ? comparison(s) : ''}
        ${pairs ? html`<p class="sc-notice">SA recordará ${count(pairs, 'equivalencia')} para futuros envíos e importaciones.</p>` : ''}
        ${s.review.blocked ? html`<p class="sc-notice sc-warn">Hay fichas por resolver. ${s.remote.rol === 'admin'
            ? 'Confirma las coincidencias o corrige los números repetidos en SA.' : 'Pide al administrador que confirme las equivalencias.'}</p>` : ''}
        ${s.mode === 'vincular' && change.personal ? html`<button type="button" class="sc-text" data-con="delegate">Prefiero solicitar revisión en Revisiones</button>` : ''}
        ${actions(update ? 'Confirmar actualización' : request ? 'Enviar a Revisiones' : 'Vincular sin publicar', true, s.review.blocked)}
    </div>`;
}

export function renderConnections(s) {
    const linked = s.linkedProject;
    const ready = s.account && !s.busy;
    const pending = s.screen === 'pending';
    const reviewing = s.project && ['preview', 'options', 'readonly'].includes(s.screen);
    const status = linked ? 'Vinculada' : pending ? 'Pendiente de aprobación' : 'Sin vincular';
    return html`<div class="sa-connect">
        ${reviewing ? html`<div class="sc-line">
            <span class="sc-kicker">${icon('building')} ${s.local.projectName || s.origin}</span>
            ${icon('chevronRight')}
            <span class="sc-kicker">${icon('cloud')} ${nametag(s.project)}</span>
        </div>` : html`<div class="sc-split">
            <span class="sc-badge ${linked ? 'sc-ok' : pending ? 'sc-warn' : ''}"><i></i>${s.busy ? 'Consultando…' : s.account ? status : 'Sin conexión'}</span>
            ${!s.problem ? html`<button class="sc-text" type="button" data-con="refresh" ${disabled(s.busy)}>${icon('refresh')} Actualizar estado</button>` : ''}
        </div>`}
        ${s.problem || reviewing ? '' : endpoints(s)}
        ${s.errorMessage ? html`<div role="alert" class="sc-notice sc-error">${s.errorMessage}</div>` : ''}
        ${s.notice ? html`<div role="status" class="sc-notice sc-ok">${s.notice}</div>` : ''}
        ${s.busy ? html`<div role="status" class="sc-busy"><i></i>${s.busy}</div>` : ''}
        ${!s.busy && s.problem ? html`<div class="sc-stack"><p>${s.problem.message}</p>
            ${s.problem.action ? html`<button type="button" class="sc-primary" data-con="fix">${s.problem.label}</button>` : ''}</div>` : ''}
        ${ready && !s.problem ? pending ? html`<div class="sc-stack"><h3>Solicitud en Revisiones</h3>
            <p>El vínculo queda pendiente hasta que se comprueben las fichas. Cuando se apruebe, pulsa Actualizar estado.</p></div>`
            : s.screen === 'readonly' ? html`<div class="sc-stack">
                <p role="status" class="sc-notice sc-warn">Solo lectura. ${s.review.identitiesOnly
                    ? 'Se comparan solo nombres y números de ficha. Los puestos y el estado del personal no están disponibles.'
                    : 'Puedes comparar el personal mientras se actualiza el servidor de Conexiones.'}</p>
                ${comparison(s)}
                <div class="sc-actions"><button type="button" data-con="back">${icon('arrowLeft')} Volver</button></div>
            </div>` : s.screen === 'home' ? home(s) : s.screen === 'options' ? options(s)
                : s.screen === 'preview' ? preview(s) : choose(s) : ''}
    </div>`;
}
