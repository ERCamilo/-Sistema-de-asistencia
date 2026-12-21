import { normalizeMiniAttendanceName, normalizeMiniAttendanceNumber } from '../../features/attendance/MiniAttendanceDraft.js';
import { placeConnectionFooter } from './SaConnectionsView.js';
import { Modal } from '../../components/Modal.js';
import { renderPositionIconSvg, resolvePositionIcon, safePositionColor } from '../../features/employees/PositionVisuals.js';
import { html, unsafeHtml } from '../../utils/SafeHtml.js';
import { ensureAttendanceRange } from '../../services/PersistenceService.js';
import { saApiClient } from '../../services/SaApiClient.js';
import { requireConnection } from '../../services/SaLinkReview.js';
import {
    applyRevisionesImportPlan, comparisonState, planRevisionesImport, reviewAllocation, validDate
} from '../../features/attendance/RevisionesImportService.js';

const id = row => String(row.id);
const dayMs = 86400000;
const hours = record => duration(record.hoursWorked) + (record.overtimeHours ? ' + ' + duration(record.overtimeHours) + ' extra' : '');
const formatDay = value => validDate(value) ? value.split('-').reverse().join('/') : 'Fecha no válida';
const disabled = condition => condition ? 'disabled' : '';
const employeeName = item => '#' + (item.employee?.number || item.day.number || '—') + ' · ' +
    (item.employee?.name || item.day.name || 'Ficha sin vincular');

function recordView(record, jobs) {
    if (!record) return html`<small>Sin registro</small>`;
    if (record.deletedAt != null) return html`<small>Eliminado en SA</small>`;
    if (!record.present) return html`<strong>Ausencia</strong>`;
    const name = pid => jobs.find(p => id(p) === String(pid))?.name || pid || 'Sin puesto confirmado';
    return html`<strong>${hours(record)}</strong>
        <small>${record.positionHours?.length ? record.positionHours.map(part =>
            name(part.positionId || part.position_id) + (record.positionHours.length > 1 ? ' · ' + hours({ ...part, hoursWorked: part.hours }) : '')).join(' / ') : name(record.selectedPosition)}</small>`;
}

const pageSize = 12;
const groups = {
    conflicts: 'Por decidir', toApply: 'Para importar', kept: 'Conservar SA', unchanged: 'Sin cambios',
    blockedClosed: 'Período cerrado', unmatched: 'Sin ficha', skippedRejected: 'Sin aprobación u horas inválidas'
};
const decimal = new Intl.NumberFormat('es-DO', { maximumFractionDigits: 2 });
function duration(value) {
    if (!Number.isFinite(value)) return 'Sin dato';
    const minutes = Math.round(value * 60);
    const time = [Math.floor(minutes / 60) + ' h', minutes % 60 ? (minutes % 60) + ' min' : ''].filter(Boolean);
    return value % 1 ? time.join(' ') + ' (' + decimal.format(value) + ' h)' : time[0];
}
function excluded(item) {
    const n = item.day.horasExtraSinAutorizar;
    return Number.isFinite(n) && n > 0 ? n : 0;
}
function sumHours(rows, field) {
    return duration(rows.reduce((n, item) => n + Math.round(item.record[field] * 100), 0) / 100);
}

function differences(item) {
    const { existing: a, record: b, needsPosition } = item;
    const reasons = [];
    if (a?.deletedAt != null) reasons.push('Eliminada en SA');
    else if (a) {
        if (a.present !== b.present) reasons.push('Asistencia');
        if (a.hoursWorked !== b.hoursWorked) reasons.push('Horas normales');
        if ((a.overtimeHours || 0) !== b.overtimeHours) reasons.push('Horas extra');
        if (b.present && !needsPosition) {
            const parts = r => (r.positionHours?.length ? r.positionHours : [{
                positionId: r.selectedPosition || (item.jobs.length === 1 && id(item.jobs[0])),
                hours: r.hoursWorked, overtimeHours: r.overtimeHours
            }]).map(p => [p.positionId || p.position_id, p.hours, p.overtimeHours || 0].join('|')).sort().join(';');
            if (a.selectedPosition !== b.selectedPosition && a.selectedPosition) reasons.push('Puesto');
            else if ((a.multiPosition || b.multiPosition) && parts(a) !== parts(b)) reasons.push('Reparto por puesto');
        }
        if ((a.notes || '') !== b.notes) reasons.push('Nota nueva');
    }
    if (needsPosition) reasons.push(item.resolved ? 'Puesto revisado' : item.jobs.length ? 'Confirmar puesto' : 'Falta asignar puesto');
    return reasons.length ? reasons : ['Revisar puesto'];
}

function jobLabel(job) {
    const svg = renderPositionIconSvg(resolvePositionIcon(job), { size: 22 });
    return html`<span style="color:${safePositionColor(job.color)}">${unsafeHtml(svg, 'SVG del catálogo fijo de puestos')}</span>${job.name}`;
}

function badge(manual) {
    return html`<span class="sc-badge ${manual ? 'sc-ok' : 'sc-warn'}">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        ${manual ? html`<path d="M6 13V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-7a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-13 4l-3-6q0-3 4 0Z"/>` :
            html`<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>`}
        </svg>${manual ? 'Modificada manualmente' : 'Pendiente de revisión'}</span>`;
}

function outline(active, color) {
    return active ? 'border-color:' + color + ';box-shadow:0 0 0 1px ' + color + ',0 0 12px ' + color + '55' : '';
}

function positionWatermark(row, jobs, local) {
    const worked = row?.present && row.deletedAt == null;
    const parts = worked ? row.positionHours || [] : [];
    const ids = parts.length ? parts.filter(p => p.hours > 0 || p.overtimeHours > 0)
        .map(p => p.positionId ?? p.position_id) : [worked && row.selectedPosition];
    const positions = [...new Set(ids.filter(pid => pid != null && pid !== false).map(String))]
        .map(pid => jobs.find(job => id(job) === pid)).filter(Boolean);
    if (local && !positions.length) return '';
    return html`<span aria-hidden="true" data-watermark
        style="position:absolute;right:5px;top:6px;max-width:78%;display:flex;justify-content:flex-end;pointer-events:none;z-index:-1;opacity:.22">
        ${positions.length ? positions.map(job => html`<span style="color:${safePositionColor(job.color)};display:flex">
            ${unsafeHtml(renderPositionIconSvg(resolvePositionIcon(job), { size: 60 }), 'Icono del catálogo fijo de puestos')}
        </span>`) : html`<span style="font:bold 64px/1 sans-serif;color:#b8ffda;padding-right:6px">?</span>`}
    </span>`;
}

function decisionRow(item, choice) {
    const { jobs, key, day, existing, record, source, needsPosition } = item;
    const action = choice?.action;
    const mini = day.puestosMini?.map(p => p.name || p.id).join(' / ');
    function card(local) {
        const value = local ? 'local' : 'remote';
        const active = action === value;
        const color = local ? '#48acff' : '#58edaa';
        const shown = local ? existing : active ? record : source;
        const note = local ? existing?.notes : day.nota;
        return html`<button type="button" data-rev-choice="${key}" data-value="${value}" aria-pressed="${String(active)}"
            style="position:relative;isolation:isolate;display:grid;align-content:start;justify-content:stretch;text-align:left;${outline(active, color)}">
            ${positionWatermark(shown, jobs, local)}
            <span class="sc-kicker" style="color:${color}">${local ? 'SA' : 'Revisiones'} ${active ? '✓' : ''}</span>
            ${recordView(shown, jobs)}
            ${note ? html`<small>${note}</small>` : ''}
            ${local && !existing ? html`<small>Omitir jornada</small>` : ''}
        </button>`;
    }
    return html`<div class="sc-inline">${differences({ ...item, record: source, resolved: !!record.selectedPosition || item.manual || action === 'local' }).map(label => html`<span class="sc-badge sc-warn">${label}</span>`)}</div>
        <div class="sc-compare" role="group" aria-label="Elegir asistencia de ${employeeName(item)}">${card(true)}${card(false)}</div>
        ${needsPosition ? html`<p>${mini ? 'Mini indicó ' + mini + '. ' : ''}${jobs.length
            ? 'Elige un puesto para todas las horas de Revisiones o repártelas.'
            : 'Asigna un puesto en SA y vuelve a consultar.'}</p>
            <div class="sc-inline">${jobs.map(job => {
                const active = action === 'remote' && record.positionHours.length === 1 && record.selectedPosition === id(job);
                return html`<button type="button" data-rev-job="${key}" data-position="${id(job)}" aria-pressed="${String(active)}"
                    style="${outline(active, safePositionColor(job.color))}">${jobLabel(job)}${active ? ' ✓' : ''}</button>`;
            })}
            ${jobs.length > 1 ? html`<button type="button" data-edit="${key}" data-mode="remote">Repartir horas</button>` : ''}</div>` : ''}
        ${action === 'pending' ? html`<div>${badge(false)}<small>Esta jornada no se guardará en SA.</small></div>` : ''}
        ${item.manual ? html`<div class="sc-list">
            ${badge(true)}${recordView(record, jobs)}</div>` : ''}
        <div class="sc-inline">
            <button type="button" data-rev-choice="${key}" data-value="pending">Dejar pendiente</button>
            <button type="button" data-edit="${key}" data-mode="manual">Modificar asistencia</button>
            ${choice ? html`<button type="button" class="sc-text" data-rev-choice="${key}" data-value="undo">Deshacer elección</button>` : ''}
        </div>`;
}

function editorView({ item, manual }) {
    const { jobs, source, record } = item;
    return html`<div class="sc-stack">
        <h3>${manual ? 'Modificar asistencia' : 'Repartir horas'}</h3>
        <strong>${employeeName(item)} · ${formatDay(item.date)}</strong>
        <p>Revisiones · ${hours(source)}</p>
        <small>Usa horas decimales (3.5 = 3 h 30 min). ${manual ?
            'Puedes cambiar las horas normales o marcar ausencia. Las extras no pueden superar las autorizadas.' :
            'El reparto debe sumar exactamente las horas normales y extras recibidas.'}</small>
        ${manual ? html`<label><input type="checkbox" data-absent ${!record.present ? 'checked' : ''}> Marcar ausencia</label>` : ''}
        <div class="sc-stack" data-parts>${jobs.map(job => {
            const part = record.positionHours.find(p => p.positionId === id(job));
            return html`<div class="sc-day" data-part="${id(job)}">
                <strong class="sc-inline">${jobLabel(job)}</strong>
                <div class="sc-compare">
                <label>Normales<input type="number" inputmode="decimal" min="0" max="24" step="0.01" value="${part?.hours || 0}" data-regular></label>
                <label>Extras<input type="number" inputmode="decimal" min="0" max="${source.overtimeHours}" step="0.01" value="${part?.overtimeHours || 0}" data-overtime ${disabled(!source.overtimeHours)}></label>
                </div></div>`;
        })}</div>
        <p role="status" data-balance></p>
        <div class="sc-actions"><button type="button" data-cancel-edit>Cancelar</button>
            <button type="button" class="sc-primary" data-save-edit disabled>Confirmar</button></div></div>`;
}

function readEditor(el, { item, manual }) {
    const absent = el.querySelector('[data-absent]')?.checked;
    el.querySelector('[data-parts]').hidden = !!absent;
    const parts = absent ? [] : [...el.querySelectorAll('[data-part]')].map(row => ({
        positionId: row.dataset.part, hours: row.querySelector('[data-regular]').valueAsNumber,
        overtimeHours: row.querySelector('[data-overtime]').valueAsNumber
    }));
    const allocation = reviewAllocation(parts, item.jobs, item.source, manual);
    const valid = allocation && (allocation.present || absent);
    const total = field => decimal.format(parts.reduce((sum, p) => sum + (p[field] || 0), 0));
    const status = el.querySelector('[data-balance]');
    status.textContent = absent ? 'Se guardará una ausencia.' :
        `${total('hours')} h normales · ${total('overtimeHours')} h extra` + (valid ? ' ✓' :
            manual ? ' · Revisa las horas o marca ausencia.' : ' · El reparto debe coincidir con Revisiones.');
    el.querySelector('[data-save-edit]').disabled = !valid;
    return valid ? { action: manual ? 'manual' : 'remote', parts } : null;
}

function viewRow({ item, group, review }, s) {
    const { day, record, key, jobs } = item;
    const reason = {
        blockedClosed: 'Un cierre de nómina en SA o Supabase protege esta jornada.',
        unmatched: 'Revisa la equivalencia de la ficha en Conexiones → Actualizar obra → Personal.',
        skippedRejected: 'Comprueba la decisión y las horas en Revisiones antes de volver a consultar.'
    }[group];
    return html`<article class="sc-day">
        <div class="sc-split"><strong>${employeeName(item)}</strong><small>${formatDay(day.fecha)}</small></div>
        <div class="sc-inline"><span class="sc-badge ${group === 'toApply' ? 'sc-ok' : group === 'conflicts' ? 'sc-warn' : ''}">${groups[group]}</span>
            ${group === 'toApply' && item.existing?.deletedAt != null ? html`<span class="sc-badge sc-ok">Se restaurará en SA</span>` : ''}
            ${item.notesOnly ? html`<span class="sc-badge sc-ok">Solo notas · Automático</span>` : ''}
            ${day.ausencia ? html`<span class="sc-badge">Ausencia</span>` : ''}</div>
        ${excluded(item) ? html`<p class="sc-notice sc-warn">${duration(excluded(item))} extra sin autorizar. No se suman al importar.</p>` : ''}
        ${review ? decisionRow(item, s.choices.get(key)) : reason ? html`<p>${reason}</p>` :
            html`<div>${recordView(record, jobs)}${record.notes ? html`<small style="white-space:pre-line">${record.notes}</small>` : ''}</div>`}
    </article>`;
}

// Cada jornada tiene un único estado. Los avisos de extras y puesto pueden coincidir.
function queue(plan) {
    const reviews = new Set(plan.review);
    const rows = Object.keys(groups).flatMap(group => plan[group].map(item => ({
        item, group, review: reviews.has(item)
    })));
    return rows.sort((a, b) => Number(b.review) - Number(a.review) || a.item.date.localeCompare(b.item.date)
        || employeeName(a.item).localeCompare(employeeName(b.item), 'es', { numeric: true }) || a.item.key.localeCompare(b.item.key));
}
function matches(row, s) {
    const { item, group } = row;
    if (s.filter === 'extra' ? !excluded(item) : s.filter === 'job' ? group !== 'conflicts' || !item.needsPosition :
        s.filter && s.filter !== group) return false;
    if (s.dateFilter && s.dateFilter !== item.date) return false;
    const term = normalizeMiniAttendanceName(s.query);
    const number = normalizeMiniAttendanceNumber(s.query);
    return !term || normalizeMiniAttendanceName(employeeName(item)).includes(term) ||
        (number !== null && number === normalizeMiniAttendanceNumber(item.employee?.number ?? item.day.number));
}
function listView(s, rows = s.rows) {
    const filtered = rows.filter(row => matches(row, s));
    const pages = Math.ceil(filtered.length / pageSize);
    const page = Math.max(0, Math.min(pages - 1, s.page));
    const start = page * pageSize;
    return html`<div class="sc-stack">
        <div class="sc-split"><small role="status">${filtered.length ? (start + 1) + '–' + Math.min(start + pageSize, filtered.length) + ' de ' + filtered.length : 'Sin coincidencias'}</small>
            ${s.query || s.filter || s.dateFilter ? html`<button type="button" class="sc-text" data-clear>Quitar filtros</button>` : ''}</div>
        ${filtered.slice(start, start + pageSize).map(row => viewRow(row, s))}
        ${pages > 1 ? html`<div class="sc-split">
            <button type="button" data-page="${page - 1}" ${disabled(!page)}>Anterior</button>
            <small>${page + 1} de ${pages}</small>
            <button type="button" data-page="${page + 1}" ${disabled(page + 1 === pages)}>Siguiente</button></div>` : ''}
    </div>`;
}
function preview(s) {
    const p = s.plan, n = p.toApply.length;
    const changed = p.toApply.filter(i => !i.notesOnly);
    const omitted = changed.reduce((sum, i) => sum + Math.round(excluded(i) * 100), 0) / 100;
    const updates = p.toApply.filter(i => i.existing).length;
    const notes = p.toApply.filter(i => i.notesOnly).length;
    const restored = changed.filter(i => i.existing?.deletedAt != null).length;
    const absences = changed.filter(i => !i.record.present).length;
    return html`<div class="sc-stack">
        <h3>Confirmar importación</h3>
        <p>${formatDay(s.desde)} – ${formatDay(s.hasta)} · Se aplicarán todas las jornadas listas del intervalo, incluso las ocultas por filtros.</p>
        <div class="sc-list">
            <p>Jornadas nuevas <strong>${n - updates}</strong></p>
            <p>Solo notas <strong>${notes}</strong></p>
            ${restored ? html`<p>Jornadas que se restaurarán <strong>${restored}</strong></p>` : ''}
            <p>Asistencias que se actualizarán <strong>${updates - notes - restored}</strong></p>
            <p>Ediciones manuales <strong>${changed.filter(i => i.manual).length}</strong></p>
            <p>Ausencias incluidas <strong>${absences}</strong></p>
            <p>Horas normales <strong>${sumHours(changed, 'hoursWorked')}</strong></p>
            <p>Extras autorizadas <strong>${sumHours(changed, 'overtimeHours')}</strong></p>
        </div>
        ${omitted ? html`<p class="sc-notice sc-warn">Quedan fuera ${duration(omitted)} de extras sin autorizar de estas jornadas.</p>` : ''}
        <p>${p.conflicts.length} por decidir · ${p.kept.length} conservadas en SA. Esas jornadas no se modificarán.</p>
        <button type="button" data-included>Ver jornadas incluidas</button>
        <div class="sc-actions"><button type="button" data-back>Volver</button>
            <button type="button" class="sc-primary" data-rev-apply>Importar ${n} ${n === 1 ? 'jornada' : 'jornadas'}</button></div>
    </div>`;
}
function resultView(s) {
    const p = s.plan;
    if (!p) return '';
    if (s.editor) return editorView(s.editor);
    if (s.preview) return preview(s);
    const rows = s.rows;
    const extra = rows.filter(r => excluded(r.item));
    const excludedHours = extra.reduce((sum, r) => sum + Math.round(excluded(r.item) * 100), 0) / 100;
    const counts = Object.entries(groups).map(([key, label]) => [key, label, p[key].length]);
    counts.push(['job','Puesto por confirmar', p.conflicts.filter(item => item.needsPosition).length], ['extra','Extras sin autorizar',extra.length]);
    const dates = [...new Set(rows.map(r => r.item.date))].sort();
    const blocked = p.blockedClosed.length + p.unmatched.length + p.skippedRejected.length;
    return html`<div class="sc-stack">
        <div class="sc-split"><h3>${s.response.dias.length} jornadas recibidas</h3>
            ${s.imported.size ? html`<small>${s.imported.size} ya guardadas en esta consulta</small>` : ''}</div>
        <div class="sc-stats" role="status">
            <span><strong>${p.toApply.length}</strong>Para importar</span>
            <span><strong>${p.conflicts.length}</strong>Por decidir</span>
            <span><strong>${p.unchanged.length}</strong>Sin cambios</span>
        </div>
        ${blocked || p.kept.length ? html`<small>${p.blockedClosed.length} cerradas · ${p.unmatched.length} sin ficha · ${p.skippedRejected.length} inválidas o sin aprobación · ${p.kept.length} conservadas</small>` : ''}
        ${extra.length ? html`<button type="button" class="sc-warn" data-extra>Ver ${extra.length} con extras sin autorizar · ${duration(excludedHours)}</button>` : ''}
        <small>Solo se reciben jornadas revisadas. Las pendientes o con un cálculo posterior se revisan en Revisiones.</small>
        ${rows.length ? html`<label>Buscar empleado<input type="search" data-rev-search placeholder="Nombre o número de ficha" value="${s.query}"></label>
        <div class="sc-stack">
            <label>Mostrar<select data-filter><option value="">Todas (${rows.length})</option>
                ${counts.filter(([key,,n]) => n || key === s.filter).map(([key,label,n]) => html`<option value="${key}" ${key === s.filter ? 'selected' : ''}>${label} (${n})</option>`)}
            </select></label>
            <label>Día<select data-date-filter><option value="">Todo el período</option>
                ${dates.map(date => html`<option value="${date}" ${date === s.dateFilter ? 'selected' : ''}>${formatDay(date)}</option>`)}
            </select></label>
        </div><div data-queue>${listView(s, rows)}</div>` : ''}
        <div class="sc-actions"><button type="button" class="sc-primary" data-preview-import ${disabled(!p.toApply.length)}>Revisar importación · ${p.toApply.length}</button></div>
    </div>`;
}

export class RevisionesImportModal {
    constructor({ saProjectId, destination, selectedDate, readCurrent, assertCurrent, observe,
        client = saApiClient, ensureRange = ensureAttendanceRange, apply = applyRevisionesImportPlan, onApplied, notify } = {}) {
        this.origin = saProjectId;
        this.project = destination;
        this.readCurrent = readCurrent;
        this.assertCurrent = assertCurrent;
        this.observe = observe;
        this.client = client;
        this.ensureRange = ensureRange;
        this.apply = apply;
        this.onApplied = onApplied;
        this.notify = notify;
        this.hasta = validDate(selectedDate) ? selectedDate : new Date().toISOString().slice(0, 10);
        this.desde = new Date(Date.parse(this.hasta) - 6 * dayMs).toISOString().slice(0, 10);
        this.abort = new AbortController();
        this.signal = this.abort.signal;
        this.choices = new Map();
        this.imported = new Set();
        this._reset();
    }

    open() {
        this.modal = new Modal({
            title: 'Recibir asistencia revisada', size: 'large', content: this._markup(),
            onClose: () => { this.abort.abort(); this.unsubscribe?.(); this._reset(); }
        }).open();
        const el = this.modal.element;
        el.classList.add('sa-connect-layer');
        this.unsubscribe = this.observe?.(() => this.close());
        el.addEventListener('input', e => {
            if (this.editor && !this.busy) return readEditor(el, this.editor);
            if (e.target.matches('[data-rev-search]') && this.plan && !this.busy) {
                this.query = e.target.value;
                this.page = 0;
                el.querySelector('[data-queue]').innerHTML = String(listView(this));
                return;
            }
            if (!e.target.matches('[data-rev-desde], [data-rev-hasta]') || this.busy) return;
            const field = e.target.hasAttribute('data-rev-desde') ? 'desde' : 'hasta';
            this[field] = e.target.value;
            this._reset();
            el.querySelector('[data-rev-results]')?.replaceChildren();
            el.querySelector('.sc-actions')?.remove();
            el.querySelector('[data-rev-feedback]')?.replaceChildren();
        });
        el.addEventListener('change', e => {
            if (this.busy || !this.plan) return;
            const control = e.target;
            if (control.matches('[data-filter], [data-date-filter]')) {
                this[control.matches('[data-filter]') ? 'filter' : 'dateFilter'] = control.value;
                this.page = 0;
                el.querySelector('[data-queue]').innerHTML = String(listView(this));
            }
        });
        el.addEventListener('click', e => {
            const btn = e.target.closest('button');
            if (!btn || btn.disabled || this.busy) return;
            if (btn.hasAttribute('data-rev-fetch')) this._handleFetch();
            if (!this.plan) return;
            if (btn.hasAttribute('data-edit')) {
                const item = this.plan.review.find(i => i.key === btn.dataset.edit);
                this.editor = { item, manual: btn.dataset.mode === 'manual' };
                this.listTop = el.querySelector('.modal-body').scrollTop;
                this._render();
                readEditor(el, this.editor);
                el.querySelector('[data-regular], [data-absent]')?.focus();
            } else if (btn.matches('[data-save-edit], [data-cancel-edit]') && this.editor) {
                const key = this.editor.item.key;
                const save = btn.hasAttribute('data-save-edit');
                const choice = save && readEditor(el, this.editor);
                if (save && !choice) return;
                this.editor = null;
                if (save) this._choose(key, choice);
                else this._render(key);
                el.querySelector('.modal-body').scrollTop = this.listTop;
            } else if (btn.hasAttribute('data-rev-job')) {
                this._choose(btn.dataset.revJob, { action: 'remote', positionId: btn.dataset.position });
            } else if (btn.hasAttribute('data-rev-choice')) {
                const { revChoice, value } = btn.dataset;
                if (value !== 'remote' || this.choices.get(revChoice)?.action !== 'remote') {
                    this._choose(revChoice, value === 'undo' ? null : { action: value });
                }
            } else if (btn.hasAttribute('data-rev-apply') && this.preview) this._handleApply();
            else if (btn.matches('[data-preview-import], [data-back]')) {
                this.preview = !this.preview;
                this._render();
                el.querySelector(this.preview ? '[data-back]' : '[data-preview-import]')?.focus({ preventScroll: true });
            } else if (btn.matches('[data-clear], [data-extra], [data-included], [data-page]')) {
                if (!btn.hasAttribute('data-page')) {
                    this.preview = false;
                    this.filter = btn.hasAttribute('data-extra') ? 'extra' : btn.hasAttribute('data-included') ? 'toApply' : '';
                    this.dateFilter = this.query = '';
                }
                this.page = Number(btn.dataset.page || 0);
                this._render();
                el.querySelector('[data-filter]')?.focus();
                el.querySelector('[data-queue]')?.scrollIntoView?.({ block: 'start' });
            }
        });
        return this;
    }

    close() { this.modal.close(); }

    _choose(key, choice) {
        if (choice) this.choices.set(key, choice);
        else this.choices.delete(key);
        this._plan();
        this._render(key);
    }

    _reset() {
        this.query = this.filter = this.dateFilter = '';
        this.preview = false;
        this.editor = null;
        this.choices.clear();
        this.imported.clear();
        this.page = 0;
        this.rows = [];
        this.response = this.plan = this.local = this.signature = null;
        this.message = this.error = '';
    }

    _markup() {
        return html`<div class="sa-connect">
            <div class="sc-split"><h3>${this.project.nombre || this.project.sa_project_id}</h3><span class="sc-badge sc-ok">Obra vinculada</span></div>
            <div class="sc-dates" ${(this.preview || this.editor) ? 'hidden' : ''}>
                <label>Desde<input type="date" data-rev-desde value="${this.desde}" ${disabled(this.busy)}></label>
                <label>Hasta<input type="date" data-rev-hasta value="${this.hasta}" ${disabled(this.busy)}></label>
                <button type="button" data-rev-fetch ${disabled(this.busy)}>Consultar días</button>
            </div>
            <div data-rev-feedback>
                ${this.error ? html`<p role="alert" class="sc-notice sc-error">${this.error}</p>` : ''}
                ${this.message && !this.editor ? html`<p role="status" class="sc-notice sc-ok">${this.message}</p>` : ''}
                ${this.busy ? html`<div class="sc-busy" role="status"><i></i>${this.busy}</div>` : ''}
            </div>
            <div data-rev-results>${this.busy ? '' : resultView(this)}</div>
        </div>`;
    }

    _render(key) {
        if (this.signal.aborted) return;
        const body = this.modal.element.querySelector('.modal-body');
        const top = body.scrollTop;
        body.tabIndex = 0;
        body.innerHTML = String(this._markup());
        placeConnectionFooter(body);
        body.scrollTop = key ? top : 0;
        if (key) {
            const controls = [...body.querySelectorAll('[data-rev-choice], [data-rev-job]')]
                .filter(el => (el.dataset.revChoice || el.dataset.revJob) === key);
            const target = controls.find(el => el.matches('[aria-pressed=true], select')) || controls[0];
            if (target) target.focus({ preventScroll: true });
            else body.querySelector('[data-filter]')?.focus();
        }
    }

    _remaining(days, excluded = this.imported) {
        return days.filter(d => !excluded.has(String(d.origenEmployeeId || d.saEmployeeId).trim() + '-' + d.fecha));
    }

    _plan() {
        this.plan = planRevisionesImport({
            ...this.local, cierres: this.response.cierres, decisions: this.choices,
            reviewProjectId: this.response.saProjectId,
            days: this._remaining(this.response.dias)
        });
        this.rows = queue(this.plan);
    }

    async _fetch() {
        const { desde, hasta, signal } = this;
        if (!validDate(desde) || !validDate(hasta) || desde > hasta) throw new Error('Elige un intervalo de fechas válido.');
        const project = await requireConnection(this.client, this.origin, signal);
        if (project.sa_project_id !== this.project.sa_project_id) throw new Error('Cambió la conexión. Vuelve a abrir la obra.');
        this.assertCurrent();
        const result = await this.client.pullConfirmedDays({
            saProjectId: project.sa_project_id, origenSaId: this.origin, desde, hasta, signal
        });
        if (signal.aborted || result?.saProjectId !== project.sa_project_id || result.desde !== desde || result.hasta !== hasta ||
            !Array.isArray(result.cierres) || !Array.isArray(result.dias) || !result.huella ||
            result.dias.some(row => !validDate(row?.fecha) || row.fecha < desde || row.fecha > hasta)) {
            throw new Error('No se pudo comprobar la obra y el intervalo recibido.');
        }
        // SA puede haber liberado meses históricos de la memoria. Recuperarlos
        // antes de comparar y otra vez antes de guardar evita tratarlos como altas.
        if (result.dias.length) {
            this.assertCurrent();
            try {
                await this.ensureRange(desde, hasta);
            } catch {
                throw new Error('No se pudo comprobar el historial de SA. Revisa la conexión y vuelve a consultar.');
            }
            this.assertCurrent();
        }
        return result;
    }

    async _perform(message, callback) {
        if (this.busy || this.signal.aborted) return;
        this.busy = message;
        this._render();
        try {
            await callback();
        } catch (error) {
            this._reset();
            this.error = error.message || 'No se pudo completar la consulta.';
        } finally {
            this.busy = '';
            this._render();
        }
    }

    _handleFetch() {
        if (this.busy) return;
        this._reset();
        return this._perform('Consultando jornadas…', async () => {
            const response = await this._fetch();
            const local = await this.readCurrent();
            if (this.signal.aborted) return;
            this.response = response;
            this.local = local;
            this.signature = comparisonState(local, response.dias);
            this._plan();
        });
    }

    _handleApply() {
        if (!this.plan?.toApply.length) return;
        return this._perform('Comprobando jornadas y cierres…', async () => {
            const remote = await this._fetch();
            const local = await this.readCurrent();
            if (this.signal.aborted) return;
            if (remote.huella !== this.response.huella || comparisonState(local, this._remaining(remote.dias)) !== this.signature ||
                JSON.stringify(remote.cierres) !== JSON.stringify(this.response.cierres) ||
                JSON.stringify(remote.dias) !== JSON.stringify(this.response.dias)) {
                throw new Error('Las jornadas, los puestos o los cierres cambiaron. Consulta los días de nuevo.');
            }
            this.local = local;
            this._plan();
            this.assertCurrent();
            const pending = this.plan.conflicts.length;
            const excluded = new Set([...this.imported, ...this.plan.toApply.map(item => item.key)]);
            const pendingSignature = pending ? comparisonState(local, this._remaining(remote.dias, excluded)) : null;
            const result = await this.apply(this.plan);
            this.onApplied?.(result);
            if (this.signal.aborted) return;
            if (pending) {
                this.preview = false;
                this.query = this.filter = this.dateFilter = '';
                this.imported = excluded;
                this.page = 0;
                this.signature = pendingSignature;
                this._plan();
            } else this._reset();
            this.message = 'Jornadas guardadas en SA · ' + result.appliedCount +
                (pending ? ' · Por decidir ' + pending : '');
            this.notify?.(this.message, 'success');
        });
    }
}

export default RevisionesImportModal;
