import { html } from '../../utils/SafeHtml.js';
import { normalizeMiniAttendanceName as normalized } from '../../features/attendance/MiniAttendanceDraft.js';
import { batchRows, estimatePay, prepareSuggestions } from '../../features/attendance/RevisionesWorkspace.js';
import { decimal, disabled, employeeName, formatDay, id, jobColor, jobIcon, pencil } from './RevisionesViewUtils.js';
import { editorView } from './RevisionesAllocationEditor.js';

const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const money = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP', maximumFractionDigits: 2 });
const shortHours = (n, extra) => decimal.format(n) + ' h' + (extra ? ' + ' + decimal.format(extra) + ' HE' : '');

export function employeeButtons(s, matches) {
    const w = s.work;

    return matches.length ? matches.map(g => html`<button type="button" data-person="${g.employeeId}"
        aria-pressed="${String(w.person === g.employeeId)}">
        <span><small>Ficha #${g.employee.number || '—'}</small>${g.employee.name}</span>
        <span class="sc-badge ${g.pending ? 'sc-warn' : 'sc-ok'}">${g.pending || '✓'}</span>
    </button>`) : html`<small>Sin coincidencias.</small>`;
}

function impact(s, group) {
    if (s.project.rol !== 'admin' || !group.rows.some(r => !r.unresolved && r.choice?.action !== 'local')) return '';
    return html`<details class="sc-fold" data-impact>
        <summary>Impacto en nómina · Ver estimación</summary>
        <div data-estimate></div>
    </details>`;
}

export function renderEstimate(s, panel) {
    const target = panel.querySelector('[data-estimate]');
    if (target && panel.open && !target.childElementCount) target.innerHTML = String(estimate(s, s.work.group));
}

function estimate(s, group) {
    if (s.project.rol !== 'admin') return '';
    let cost;
    try { cost = estimatePay(s.local, group, s.project.rol); }
    catch { cost = { missing: true }; }
    if (!cost) return '';
    if (cost.missing) return html`<small>No se pudo calcular el importe. Revisa las tarifas y la configuración.</small>`;
    return html`<div class="sc-stack">
            <small>Solo ${cost.count} jornadas elegidas en esta tabla. Importe bruto con recargos, antes de bonos y descuentos.</small>
            <div class="sc-list">${cost.breakdown.map(p => html`<p><span>${p.positionName} · ${money.format(p.hourlyRate)}/h</span>
                <strong>${money.format(p.subtotal)}</strong></p>`)}
                <p>Antes en SA <strong>${money.format(cost.previous)}</strong></p>
                <p>Con la selección <strong>${money.format(cost.proposed)}</strong></p>
                <p>Diferencia <strong>${cost.delta > 0 ? '+' : ''}${money.format(cost.delta)}</strong></p>
            </div>
        </div>`;
}

function partsOf(row) {
    if (row.unresolved || row.choice?.action === 'local') return [];
    return row.item.record.positionHours;
}

function positionCell(row, job, editing) {
    const { item, suggestion, review } = row;
    const part = partsOf(row).find(p => p.positionId === id(job));
    const hint = suggestion?.positionId === id(job);
    const label = part ? shortHours(part.hours, part.overtimeHours) : hint ? suggestion.reason : '';
    const source = suggestion?.reason === 'Mini' ? 'Mini' : 'SA';
    const title = job.name + ' · ' + formatDay(item.date) + (hint ? ' · Sugerencia de ' + source + ' · ' + label : label ? ' · ' + label : '');
    return html`<td><button type="button" class="rv-slot ${hint ? 'rv-hint' : ''}" data-rv-color="${jobColor(job)}"
        aria-pressed="${String(!!part)}" aria-label="${title}" title="${title}" data-cell="${item.key}" data-job="${id(job)}"
        ${disabled(review || editing)}>
        ${jobIcon(job, 20)}
        ${part ? html`<span>${label}</span>` : hint ? html`<span>${source}</span>` : ''}
    </button></td>`;
}

function recordRow(s, row, group) {
    const { item, review, choice } = row;
    const { key, date, source, record } = item;
    const shown = item.manual ? record : source;
    const dateLabel = formatDay(date);
    const label = choice?.action === 'pending' ? 'Pendiente' : choice?.action === 'local' ? 'Conservar SA' :
        item.manual ? 'Manual' : s.confirmed.has(date) ? 'Confirmado' : review ? row.unresolved ? 'Comparar' : 'Revisiones' : '';
    const edit = s.editor?.item.key === key;
    return html`<tr data-job-row="${key}" class="${s.work.marked.has(key) ? 'rv-marked' : ''}">
        <th scope="row">
            <label class="rv-date"><input type="checkbox" data-mark="${key}" aria-label="Marcar ${dateLabel}"
                ${disabled(!!s.editor || review || !group.jobs.length)} ${s.work.marked.has(key) ? 'checked' : ''}>
                <span><small>${days[new Date(date).getUTCDay()]}</small>${dateLabel.slice(0, 5)}</span>
            </label>
        </th>
        <td><button type="button" class="rv-hours" data-edit="${key}" data-mode="${item.manual || !item.needsPosition ? 'manual' : 'remote'}"
            aria-label="${shortHours(shown.hoursWorked, shown.overtimeHours)} · Editar reparto del ${dateLabel}">
            ${shortHours(shown.hoursWorked, shown.overtimeHours)}
        </button>
        ${label ? html`<small>${label}</small>` : ''}
        ${review ? html`<small>SA · ${item.existing?.present ? shortHours(item.existing.hoursWorked, item.existing.overtimeHours) : 'Ausencia'}</small>` : ''}
        </td>
        ${group.jobs.map(job => positionCell(row, job, !!s.editor))}
        <td><div class="rv-tools">
            <button type="button" data-edit="${key}" data-mode="manual" title="Modificar asistencia" aria-label="Modificar asistencia del ${dateLabel}">${pencil()}</button>
            <button type="button" data-inspect="${key}" class="${review && row.unresolved ? 'sc-warn' : ''}"
                title="Comparar con SA" aria-label="⇄ Comparar ${dateLabel} con SA">⇄</button>
        </div></td>
    </tr>
    ${edit ? html`<tr><td class="rv-inset" colspan="${group.jobs.length + 3}">${editorView(s.editor)}</td></tr>` : ''}`;
}

function totals(group) {
    const sums = new Map(group.jobs.map(j => [id(j), { n: 0, e: 0 }]));
    let regular = 0, extra = 0;
    for (const row of group.rows) {
        for (const part of partsOf(row)) {
            const sum = sums.get(part.positionId);
            if (!sum) continue;
            sum.n += part.hours;
            sum.e += part.overtimeHours;
            regular += part.hours;
            extra += part.overtimeHours;
        }
    }
    return html`<tr><th scope="row">Asignado</th>
        <td>${shortHours(regular, extra)}</td>
        ${group.jobs.map(job => {
            const { n, e } = sums.get(id(job));
            return html`<td>${n || e ? shortHours(n, e) : '—'}</td>`;
        })}<td></td></tr>`;
}

export function matrix(s, group, keys = null) {
    const { jobs, rows } = group;
    const w = s.work;
    prepareSuggestions(group, s.local);
    const batch = batchRows(group, w.marked, w.mode);
    const hints = rows.filter(row => row.suggestion && (!w.marked.size || w.marked.has(row.item.key)));
    const canClear = rows.some(r => r.choice && (!w.marked.size || w.marked.has(r.item.key)));
    const inactive = s.editor ? 'inert' : '';
    const mode = w.marked.size ? 'Marcadas' : w.mode === 'all' ? 'Todas' : 'Pendientes';
    return html`<div class="sc-stack rv-matrix">
        <div class="sc-stack" data-matrix-tools>
        <div class="sc-split" ${inactive}>
            <div><h3>${employeeName(rows[0].item)}</h3>
                <small>${rows.length} ${rows.length === 1 ? 'jornada' : 'jornadas'} · ${group.pending} por decidir · HE = horas extra</small></div>
            <button type="button" data-next-employee ${disabled(!w.groups.some(g => g.pending && g !== group))}>Siguiente pendiente →</button>
        </div>
        <div class="sc-split" ${inactive}>
            ${w.marked.size ? html`<button type="button" data-reset-marks>Quitar selección · ${w.marked.size}</button>` :
                html`<div class="sc-switch" role="group" aria-label="Aplicar columnas a">
                    <button type="button" data-scope="pending" aria-pressed="${String(w.mode === 'pending')}">Pendientes</button>
                    <button type="button" data-scope="all" aria-pressed="${String(w.mode === 'all')}">Todas</button>
                </div>`}
            <button type="button" class="sc-text" data-clear-employee ${disabled(!canClear)}>
                ${w.marked.size ? 'Borrar asignaciones marcadas' : 'Desmarcar todas'}
            </button>
        </div>
        <small>Elige una tarjeta por fecha o pulsa ↓ para aplicar un puesto a varias jornadas. Toca las horas para repartirlas.</small>
        ${rows.some(r => r.review) ? html`<small class="sc-notice sc-warn">Las diferencias de horas o de puestos ya revisados se resuelven de una en una con ⇄.</small>` : ''}
        ${!jobs.length ? html`<small>Asigna un puesto a esta ficha en SA y vuelve a consultar.</small>` : ''}
        </div>
        <div class="rv-scroll" tabindex="0" role="region" aria-label="Tabla de puestos por fecha">
            <table class="rv-table" data-rv-jobs="${jobs.length}" aria-label="Puestos de ${group.employee.name}">
                <thead ${inactive}><tr><th scope="col">Fecha</th><th scope="col">Horas</th>
                ${jobs.map(job => html`<th scope="col">
                    <button type="button" data-batch="${id(job)}" ${disabled(!batch.length)}
                        title="Asignar ${job.name} a ${batch.length} jornadas">
                        <span>${job.name}</span><small>↓ ${mode} · ${batch.length}</small>
                    </button></th>`)}<th scope="col">Ajustar</th></tr>
                </thead>
                <tbody>${rows.filter(row => !keys || keys.has(row.item.key)).map(row => recordRow(s, row, group))}</tbody>
                <tfoot>${totals(group)}</tfoot>
            </table>
        </div>
        <div data-matrix-bottom class="sc-stack">
        ${s.editor ? '' : html`<div class="sc-inline">
            ${hints.length ? html`<button type="button" data-hints>Aceptar sugerencias · ${hints.length}</button>
                <small>El borde discontinuo indica una sugerencia de Mini o del historial de SA.</small>` : ''}
        </div>${impact(s, group)}`}
        </div>
    </div>`;
}

export function positionsView(s) {
    const w = s.work;
    if (!w.group) return html`<p>No hay diferencias de puestos en este intervalo.</p>`;
    const query = normalized(w.search);
    const matches = w.groups.filter(g => normalized(employeeName(g.rows[0].item)).includes(query));
    return html`<div class="rv-columns">
        <div class="rv-people" ${s.editor ? 'inert' : ''}>
            <label>Empleados · ${w.groups.length}
                <input type="search" data-search-person placeholder="Nombre o ficha" value="${w.search}">
            </label>
            <div data-people>${employeeButtons(s, matches)}</div>
        </div>
        ${matches.includes(w.group) ? matrix(s, w.group) : matches.length
            ? html`<p role="status">Elige una ficha de los resultados para ver sus jornadas.</p>` : ''}
    </div>`;
}
