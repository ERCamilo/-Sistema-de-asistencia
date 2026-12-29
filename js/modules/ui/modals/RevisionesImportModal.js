import { normalizeMiniAttendanceName, normalizeMiniAttendanceNumber } from '../../features/attendance/MiniAttendanceDraft.js';
import { placeConnectionFooter } from './SaConnectionsView.js';
import { Modal } from '../../components/Modal.js';
import { renderPositionIconSvg, resolvePositionIcon, safePositionColor } from '../../features/employees/PositionVisuals.js';
import { html, unsafeHtml } from '../../utils/SafeHtml.js';
import { ensureAttendanceRange } from '../../services/PersistenceService.js';
import { saApiClient } from '../../services/SaApiClient.js';
import { requireConnection } from '../../services/SaLinkReview.js';
import {
    applyRevisionesImportPlan, comparisonDays, comparisonState, dailyComparison, planRevisionesImport, validDate
} from '../../features/attendance/RevisionesImportService.js';

import { id, hours, formatDay, disabled, employeeName, duration, jobLabel, applyReviewColors } from './RevisionesViewUtils.js';
import { editorView, readEditor, handleEditorAction } from './RevisionesAllocationEditor.js';

import { selectedPlan } from '../../features/attendance/RevisionesWorkspace.js';
import { RevisionesWorkspaceController } from './RevisionesWorkspaceController.js';
import { renderEstimate, employeeButtons, matrix } from './RevisionesPositionsView.js';
import { workspaceView, patchSummary, measureReview } from './RevisionesPanels.js';
import { RevisionesDraftStore, draftIndex } from '../../services/RevisionesDraftStore.js';
import { offerResume, loadProgress, persistProgress, draftView, cloudProgress } from './RevisionesProgress.js';

const dayMs = 86400000;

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
function excluded(item) {
    const n = item.day.horasExtraSinAutorizar;
    return Number.isFinite(n) && n > 0 ? n : 0;
}
function sumHours(rows, field) {
    return duration(rows.reduce((n, item) => n + Math.round(item.record[field] * 100), 0) / 100);
}

function differences(item) {
    const { existing: a, record: b, needsPosition } = item;
    if (item.missingMark) return ['Sin marca recibida'];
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

function badge(manual) {
    return html`<span class="sc-badge ${manual ? 'sc-ok' : 'sc-warn'}">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        ${manual ? html`<path d="M6 13V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-7a1.5 1.5 0 0 1 3 0v8-5a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-13 4l-3-6q0-3 4 0Z"/>` :
            html`<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>`}
        </svg>${manual ? 'Modificada manualmente' : 'Pendiente de revisión'}</span>`;
}

function positionWatermark(row, jobs, local) {
    const worked = row?.present && row.deletedAt == null;
    const parts = worked ? row.positionHours || [] : [];
    const ids = parts.length ? parts.filter(p => p.hours > 0 || p.overtimeHours > 0)
        .map(p => p.positionId ?? p.position_id) : [worked && row.selectedPosition];
    const positions = [...new Set(ids.filter(pid => pid != null && pid !== false).map(String))]
        .map(pid => jobs.find(job => id(job) === pid)).filter(Boolean);
    if (local && !positions.length) return '';
    return html`<span aria-hidden="true" data-watermark>
        ${positions.length ? positions.map(job => html`<span class="rv-job-icon" data-rv-color="${safePositionColor(job.color)}">
            ${unsafeHtml(renderPositionIconSvg(resolvePositionIcon(job), { size: 60 }), 'Icono del catálogo fijo de puestos')}
        </span>`) : html`<span class="rv-unknown">?</span>`}
    </span>`;
}

function decisionRow(item, choice) {
    const { jobs, key, day, existing, record, source, needsPosition } = item;
    const action = choice?.action;
    const mini = day.puestosMini?.map(p => p.name || p.id).join(' / ');
    function card(local) {
        const value = local ? 'local' : 'remote';
        const active = action === value;
        const shown = local ? existing : active ? record : source;
        const note = local ? existing?.notes : day.nota;
        return html`<button type="button" data-rev-choice="${key}" data-value="${value}" aria-pressed="${String(active)}"
            class="rv-source">
            ${!local && item.missingMark ? '' : positionWatermark(shown, jobs, local)}
            <span class="sc-kicker">${local ? 'SA' : 'Revisiones'} ${active ? '✓' : ''}</span>
            ${!local && item.missingMark ? html`<strong>Marcar ausencia · 0 h</strong>` : recordView(shown, jobs)}
            ${note ? html`<small>${note}</small>` : ''}
            ${local && !existing ? html`<small>Omitir jornada</small>` : ''}
        </button>`;
    }
    return html`<div class="sc-inline">${differences({ ...item, record: source, resolved: !!record.selectedPosition || item.manual || action === 'local' }).map(label => html`<span class="sc-badge sc-warn">${label}</span>`)}</div>
        ${item.missingMark ? html`<p>Revisiones no devolvió una marca confirmada. Si la revisión sigue pendiente, deja esta jornada pendiente. Elegir ausencia reemplazará las horas de SA al importar.</p>` : ''}
        <div class="sc-compare" role="group" aria-label="Elegir asistencia de ${employeeName(item)}">${card(true)}${card(false)}</div>
        ${needsPosition ? html`<p>${mini ? 'Mini indicó ' + mini + '. ' : ''}${jobs.length
            ? 'Elige un puesto para todas las horas de Revisiones o repártelas.'
            : 'Asigna un puesto en SA y vuelve a consultar.'}</p>
            <div class="sc-inline">${jobs.map(job => {
                const active = action === 'remote' && record.positionHours.length === 1 && record.selectedPosition === id(job);
                return html`<button type="button" data-rev-job="${key}" data-position="${id(job)}" aria-pressed="${String(active)}"
                    data-rv-color="${safePositionColor(job.color)}">${jobLabel(job)}${active ? ' ✓' : ''}</button>`;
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

function viewRow({ item, group, review }, s) {
    const { day, record, key, jobs } = item;
    if (s.included) return html`<article class="sc-day"><div class="sc-split">
        <strong>${employeeName(item)}</strong><small>${formatDay(day.fecha)}</small></div>
        ${item.notesOnly ? 'Solo notas' : recordView(record, jobs)}
        ${record.notes ? html`<small>${record.notes}</small>` : ''}</article>`;
    const reason = {
        blockedClosed: 'Un cierre de nómina en SA o Supabase protege esta jornada.',
        unmatched: 'Revisa la equivalencia de la ficha en Conexiones → Actualizar obra → Personal.',
        skippedRejected: 'Comprueba la decisión y las horas en Revisiones antes de volver a consultar.'
    }[group];
    return html`<article class="sc-day" data-review-key="${key}">
        <div class="sc-split"><strong>${employeeName(item)}</strong><small>${formatDay(day.fecha)}</small></div>
        <div class="sc-inline"><span class="sc-badge ${group === 'toApply' ? 'sc-ok' : group === 'conflicts' ? 'sc-warn' : ''}">${groups[group]}</span>
            ${group === 'toApply' && item.existing?.deletedAt != null ? html`<span class="sc-badge sc-ok">Se restaurará en SA</span>` : ''}
            ${item.notesOnly ? html`<span class="sc-badge sc-ok">Solo notas · Automático</span>` : ''}
            ${day.ausencia ? html`<span class="sc-badge">Ausencia</span>` : ''}</div>
        ${excluded(item) ? html`<p class="sc-notice sc-warn">${duration(excluded(item))} extra sin autorizar. No se suman al importar.</p>` : ''}
        ${review ? decisionRow(item, s.choices.get(key)) : reason ? html`<p>${reason}</p>` :
            html`<div>${recordView(record, jobs)}${record.notes ? html`<small class="rv-note">${record.notes}</small>` : ''}</div>`}
    </article>`;
}

// Cada jornada tiene un único estado. Los avisos de extras y puesto pueden coincidir.
const collator = new Intl.Collator('es', { numeric: true });
function queue(plan) {
    const reviews = new Set(plan.review);
    const rows = Object.keys(groups).flatMap(group => plan[group].map(item => ({
        item, group, review: reviews.has(item)
    })));
    return rows.sort((a, b) => Number(b.review) - Number(a.review) || a.item.date.localeCompare(b.item.date)
        || collator.compare(employeeName(a.item), employeeName(b.item)) || a.item.key.localeCompare(b.item.key));
}
function matches(row, s) {
    const { item, group } = row;
    if (s.work.inspect && s.work.inspect !== item.key) return false;
    if (s.included && s.confirmed.size && !s.confirmed.has(item.date)) return false;
    if (s.filter === 'missing' ? !item.missingMark : s.filter === 'extra' ? !excluded(item) : s.filter === 'job' ? group !== 'conflicts' || !item.needsPosition :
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
            ${!s.included && !s.work.inspect && (s.query || s.filter || s.dateFilter) ? html`<button type="button" class="sc-text" data-clear>Quitar filtros</button>` : ''}</div>
        ${filtered.slice(start, start + pageSize).map(row => viewRow(row, s))}
        ${pages > 1 ? html`<div class="sc-split">
            <button type="button" data-page="${page - 1}" ${disabled(!page)}>Anterior</button>
            <small>${page + 1} de ${pages}</small>
            <button type="button" data-page="${page + 1}" ${disabled(page + 1 === pages)}>Siguiente</button></div>` : ''}
    </div>`;
}
function preview(s) {
    const p = selectedPlan(s.plan, s.confirmed), n = p.toApply.length;
    const changed = p.toApply.filter(i => !i.notesOnly);
    const omitted = changed.reduce((sum, i) => sum + Math.round(excluded(i) * 100), 0) / 100;
    const updates = p.toApply.filter(i => i.existing).length;
    const notes = p.toApply.filter(i => i.notesOnly).length;
    const restored = changed.filter(i => i.existing?.deletedAt != null).length;
    const absences = changed.filter(i => !i.record.present).length;
    const missing = changed.filter(i => i.missingMark && !i.record.present);
    return html`<div class="sc-stack">
        <h3>Confirmar importación</h3>
        <strong>${s.combineExtras ? 'Extras autorizadas sumadas a normales' : 'Normales y extras autorizadas por separado'}</strong>
        <p>${formatDay(s.desde)} – ${formatDay(s.hasta)} · ${s.confirmed.size ?
            'Solo se importarán las jornadas listas de estos días confirmados.' :
            'Se aplicarán todas las jornadas listas del intervalo, incluso las ocultas por filtros.'}</p>
        ${s.confirmed.size ? html`<div class="sc-inline">${[...s.confirmed].sort().map(date => html`<span class="sc-badge sc-ok">${formatDay(date)}</span>`)}</div>` : ''}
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
        ${missing.length ? html`<p class="sc-notice sc-warn">Asistencias que pasarán a ausencia por falta de marca · ${missing.length}. Comprueba las fechas en «Ver jornadas incluidas».</p>` : ''}
        ${omitted ? html`<p class="sc-notice sc-warn">Quedan fuera ${duration(omitted)} de extras sin autorizar de estas jornadas.</p>` : ''}
        <p>${p.conflicts.length} por decidir · ${p.kept.length} conservadas en SA. Esas jornadas no se modificarán.</p>
        <button type="button" data-included>Ver jornadas incluidas</button>
        <div class="sc-actions"><button type="button" data-back>Volver</button>
            <button type="button" class="sc-primary" data-rev-apply>Importar ${n} ${n === 1 ? 'jornada' : 'jornadas'}</button></div>
    </div>`;
}
function resultView(s) {
    if (!s.plan) return '';
    if (s.editor && s.work.view !== 'positions') return editorView(s.editor);
    if (s.preview) return preview(s);
    if (s.included) return html`<div class="sc-stack">
        <h3>Jornadas incluidas</h3>
        <div data-queue>${listView(s)}</div>
        <div class="sc-actions"><button type="button" data-return-preview>Volver al resumen</button></div>
    </div>`;
    return workspaceView(s, comparisons, draftView);
}

function comparisons(s, controlsOnly = false) {
    const p = s.plan;
    if (s.work.inspect) return html`<div class="sc-stack">
        <button type="button" data-rv-view="positions">← Volver a puestos</button>
        <div data-queue>${listView(s)}</div></div>`;
    const rows = s.rows;
    const missing = rows.filter(r => r.item.missingMark);
    const extra = rows.filter(r => excluded(r.item));
    const excludedHours = extra.reduce((sum, r) => sum + Math.round(excluded(r.item) * 100), 0) / 100;
    const counts = Object.entries(groups).map(([key, label]) => [key, label, p[key].length]);
    counts.push(['missing','Sin marca recibida',missing.length], ['job','Puesto por confirmar', p.conflicts.filter(item => item.needsPosition).length], ['extra','Extras sin autorizar',extra.length]);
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
        ${missing.length ? html`<small class="sc-notice sc-warn">Asistencias de SA sin marca recibida · ${missing.length}. Comprueba si siguen pendientes en Revisiones antes de elegir ausencia.</small>` : ''}
        <small>Solo se reciben jornadas revisadas. Las pendientes o con un cálculo posterior se revisan en Revisiones.</small>
        ${rows.length ? html`<label>Buscar empleado<input type="search" data-rev-search placeholder="Nombre o número de ficha" value="${s.query}"></label>
        <div class="sc-stack">
            <label>Mostrar<select data-filter><option value="">Todas (${rows.length})</option>
                ${counts.filter(([key,,n]) => n || key === s.filter).map(([key,label,n]) => html`<option value="${key}" ${key === s.filter ? 'selected' : ''}>${label} (${n})</option>`)}
            </select></label>
            <label>Día<select data-date-filter><option value="">Todo el período</option>
                ${dates.map(date => html`<option value="${date}" ${date === s.dateFilter ? 'selected' : ''}>${formatDay(date)}</option>`)}
            </select></label>
        </div><div data-queue>${controlsOnly ? '' : listView(s, rows)}</div>` : ''}

    </div>`;
}

export class RevisionesImportModal {
    constructor({ saProjectId, destination, selectedDate, readCurrent, assertCurrent, observe, actorUid, drafts, hash,
        client = saApiClient, ensureRange = ensureAttendanceRange, apply = applyRevisionesImportPlan, onApplied, notify } = {}) {
        this.combineExtras = true;
        this.origin = saProjectId;
        this.project = destination;
        this.readCurrent = readCurrent;
        this.assertCurrent = assertCurrent;
        this.observe = observe;
        this.hash = hash;
        this.drafts = drafts || (actorUid && new RevisionesDraftStore({
            uid: actorUid, origin: saProjectId, target: destination.sa_project_id, assertCurrent
        }));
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
        el.classList.add('sa-connect-layer', 'rv-review');
        this.unsubscribe = this.observe?.(() => this.close());
        offerResume(this);
        el.addEventListener('toggle', e => {
            if (e.target.matches('[data-impact]') && e.target.isConnected) renderEstimate(this, e.target);
        }, true);
        el.addEventListener('input', e => {
            if (this.editor && !this.busy) {
                this.editor.dirty = true;
                return readEditor(el, this.editor, e.target);
            }
            if (e.target.matches('[data-search-person]')) {
                const w = this.work;
                w.search = e.target.value;
                const query = normalizeMiniAttendanceName(w.search);
                const matches = w.groups.filter(g => normalizeMiniAttendanceName(employeeName(g.rows[0].item)).includes(query));
                const people = el.querySelector('[data-people]');
                people.innerHTML = String(employeeButtons(this, matches));
                const content = people.parentElement.nextElementSibling;
                if (!matches.includes(w.group)) {
                    const hint = document.createElement('p');
                    hint.textContent = matches.length ? 'Elige una ficha de los resultados para ver sus jornadas.' : '';
                    content?.remove();
                    people.parentElement.after(hint);
                } else if (!content?.matches('.rv-matrix')) {
                    content?.remove();
                    people.parentElement.insertAdjacentHTML('afterend', String(matrix(this, w.group)));
                    applyReviewColors(people.parentElement.nextElementSibling);
                }
                return;
            }
            if (e.target.matches('[data-rev-search]') && this.plan && !this.busy) {
                this.query = e.target.value;
                this.page = 0;
                el.querySelector('[data-queue]').innerHTML = String(listView(this));
                applyReviewColors(el.querySelector('[data-queue]'));
                return;
            }
            if (!e.target.matches('[data-rev-desde], [data-rev-hasta]') || this.busy) return;
            const field = e.target.hasAttribute('data-rev-desde') ? 'desde' : 'hasta';
            this[field] = e.target.value;
            this._reset();
            el.querySelector('.rv-range summary').hidden = true;
            el.querySelector('[data-rev-results]')?.replaceChildren();
            el.querySelector('.sc-actions')?.remove();
            el.querySelector('[data-rev-feedback]')?.replaceChildren();
        });
        el.addEventListener('change', e => {
            if (this.busy || !this.plan) return;
            const control = e.target;
            if (control.matches('[data-mark]')) return this.work.mark(control);
            if (control.matches('[data-filter], [data-date-filter]')) {
                this[control.matches('[data-filter]') ? 'filter' : 'dateFilter'] = control.value;
                this.page = 0;
                el.querySelector('[data-queue]').innerHTML = String(listView(this));
                applyReviewColors(el.querySelector('[data-queue]'));
            }
        });
        el.addEventListener('click', e => {
            const btn = e.target.closest('button');
            if (!btn || btn.disabled || this.busy) return;
            if (btn.hasAttribute('data-resume') && this.resume) {
                this.desde = this.resume.desde;
                this.hasta = this.resume.hasta;
                return this._handleFetch();
            }
            if (btn.hasAttribute('data-rev-fetch')) return this._handleFetch();
            if (!this.plan) return;
            if (btn.hasAttribute('data-measure-review')) return measureReview(this);
            if (btn.hasAttribute('data-hours-mode')) return this._changeMode(btn.dataset.hoursMode === 'normal');
            if (this.editor && btn.matches('[data-edit], [data-inspect]')) {
                if (this.editor.dirty && !window.confirm('¿Descartar los cambios sin confirmar de este reparto?')) return;
                this._closeInset();
                this.editor = null;
            }
            if (this.editor && btn.matches('[data-even], [data-copy-parts], [data-whole]')) return handleEditorAction(el, this.editor, btn);
            if (this.editor && !btn.matches('[data-save-edit], [data-cancel-edit]')) return;
            if (btn.hasAttribute('data-save-again')) return this.persist();
            if (btn.hasAttribute('data-cloud')) return cloudProgress(this, btn.dataset.cloud);
            if (this.work.handle(btn)) return;
            if (btn.hasAttribute('data-edit')) {
                const item = this.plan.review.find(i => i.key === btn.dataset.edit);
                const previousRow = this.work.group?.rows.filter(row => row.item.employeeId === item.employeeId &&
                    row.item.date < item.date && !row.unresolved && row.choice?.action !== 'local').at(-1);
                const previous = previousRow?.item.record;
                this.editor = { item, manual: btn.dataset.mode === 'manual',
                    previous: previous?.hoursWorked === item.source.hoursWorked && previous?.overtimeHours === item.source.overtimeHours ? previous : null };
                this.listTop = el.querySelector('.modal-body').scrollTop;
                this.tableTop = el.querySelector('.rv-scroll')?.scrollTop || 0;
                this.tableLeft = el.querySelector('.rv-scroll')?.scrollLeft || 0;
                const row = btn.closest('[data-job-row]');
                if (row) this._openInset(row, btn);
                else this._render();
                readEditor(el, this.editor);
                el.querySelector('[data-editor]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
                el.querySelector('[data-regular], [data-absent]')?.focus({ preventScroll:true });
            } else if (btn.matches('[data-save-edit], [data-cancel-edit]') && this.editor) {
                const key = this.editor.item.key;
                const save = btn.hasAttribute('data-save-edit');
                const choice = save && readEditor(el, this.editor);
                if (save && !choice) return;
                const trigger = this._closeInset();
                this.editor = null;
                if (save) this._choose(key, choice);
                else if (!trigger) this._render(key);
                const table = el.querySelector('.rv-scroll');
                if (table) {
                    table.scrollLeft = this.tableLeft;
                    table.scrollTop = this.tableTop;
                    const row = [...table.querySelectorAll('[data-job-row]')].find(r => r.dataset.jobRow === key);
                    (trigger?.isConnected ? trigger : row?.querySelector('.rv-hours'))?.focus({ preventScroll:true });
                }
                el.querySelector('.modal-body').scrollTop = this.listTop;
            } else if (btn.hasAttribute('data-rev-job')) {
                this._choose(btn.dataset.revJob, { action: 'remote', positionId: btn.dataset.position });
            } else if (btn.hasAttribute('data-rev-choice')) {
                const { revChoice, value } = btn.dataset;
                if (value !== 'remote' || this.choices.get(revChoice)?.action !== 'remote') {
                    this._choose(revChoice, value === 'undo' ? null : { action: value });
                }
            } else if (btn.hasAttribute('data-rev-apply') && this.preview) this._handleApply();
            else if (btn.matches('[data-included], [data-return-preview]')) {
                this.included = btn.hasAttribute('data-included');
                this.preview = !this.included;
                if (this.included) {
                    this.savedFilters = [this.query, this.filter, this.dateFilter, this.page, this.work.inspect];
                    this.query = this.dateFilter = this.work.inspect = '';
                    this.filter = 'toApply';
                    this.page = 0;
                } else {
                    [this.query, this.filter, this.dateFilter, this.page, this.work.inspect] = this.savedFilters;
                }
                this._render();
            }
            else if (btn.matches('[data-preview-import], [data-back]')) {
                this.preview = !this.preview;
                this._render();
                el.querySelector(this.preview ? '[data-back]' : '[data-preview-import]')?.focus({ preventScroll: true });
            } else if (btn.matches('[data-clear], [data-extra], [data-page]')) {
                if (!btn.hasAttribute('data-page')) {
                    this.preview = false;
                    this.filter = btn.hasAttribute('data-extra') ? 'extra' : '';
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

    _showEmployee() {
        const root = this.modal.element;
        const people = root.querySelector('[data-people]');
        if (!people || root.querySelector('[data-search-person]').value !== this.work.search) return this._render();
        for (const btn of people.querySelectorAll('[data-person]')) {
            const selected = String(btn.dataset.person === this.work.person);
            if (btn.getAttribute('aria-pressed') !== selected) btn.setAttribute('aria-pressed', selected);
        }
        people.parentElement.nextElementSibling?.remove();
        people.parentElement.insertAdjacentHTML('afterend', String(matrix(this, this.work.group)));
        applyReviewColors(people.parentElement.nextElementSibling);
    }

    _patchList(updates) {
        const root = this.modal.element;
        const queue = root.querySelector('[data-queue]');
        if (this.work.view !== 'list' || !queue || !updates.length) return false;
        const body = root.querySelector('.modal-body');
        const top = body.scrollTop;
        const active = document.activeElement;
        const focus = active?.dataset;
        if (!this.work.inspect) {
            const temp = document.createElement('template');
            temp.innerHTML = String(comparisons(this, true));
            const controls = temp.content.firstElementChild;
            for (const node of [...queue.parentElement.children]) if (node !== queue) node.remove();
            controls.querySelector('[data-queue]').remove();
            queue.before(...controls.children);
        }
        if (this.filter && this.filter !== 'extra') queue.innerHTML = String(listView(this));
        else {
            const visible = new Map([...queue.querySelectorAll('[data-review-key]')].map(el => [el.dataset.reviewKey, el]));
            for (const { item } of updates) {
                const article = visible.get(item.key);
                if (article) article.outerHTML = String(viewRow(this.rowByItem.get(item), this));
            }
        }
        applyReviewColors(queue);
        patchSummary(this);
        body.scrollTop = top;
        if (focus && !active.isConnected) {
            const target = [...queue.querySelectorAll('button')].find(btn =>
                JSON.stringify(btn.dataset) === JSON.stringify(focus));
            target?.focus({ preventScroll:true });
        }
        return true;
    }

    _openInset(row, trigger) {
        const root = this.modal.element;
        const inset = document.createElement('tr');
        const cell = inset.insertCell();
        cell.colSpan = row.cells.length;
        cell.className = 'rv-inset';
        cell.innerHTML = String(editorView(this.editor));
        applyReviewColors(cell);
        const footer = root.querySelector('.rv-footer');
        const actions = cell.querySelector('.sc-actions');
        const previous = [...footer.childNodes];
        footer.replaceChildren(...actions.childNodes);
        actions.remove();
        const locked = root.querySelectorAll('.rv-range, [data-hours-options], .rv-progress, .rv-people, [data-matrix-tools], thead, [data-matrix-bottom], [data-cell], [data-mark]');
        for (const node of locked) node.setAttribute('inert', '');
        row.after(inset);
        this.inset = { inset, trigger, footer, previous, locked };
    }

    _closeInset() {
        if (!this.inset) return;
        const { inset, trigger, footer, previous, locked } = this.inset;
        this.inset = null;
        inset.remove();
        footer.replaceChildren(...previous);
        for (const node of locked) node.removeAttribute('inert');
        return trigger;
    }

    async _changeMode(combine) {
        if (combine === this.combineExtras) return;
        const affected = this.rows.filter(({ item }) => item.day.horasExtraAutorizadas > 0 || item.existing?.overtimeHours > 0);
        const reset = affected.some(({ item }) => this.choices.has(item.key) || this.confirmed.has(item.date));
        if (reset && !window.confirm('Se reabrirán las fechas con extras y se quitarán sus decisiones afectadas. ¿Continuar?')) return;
        for (const { item } of affected) {
            this.choices.delete(item.key);
            this.confirmed.delete(item.date);
        }
        this.combineExtras = combine;
        this.work.history = [];
        this.work.redo = [];
        this.work.clearBatch();
        this.work.inspect = '';
        this.cloudAction = null;
        this._plan();
        if (this.index) {
            this.busy = 'Actualizando horas…';
            this._render();
            try {
                const index = await draftIndex(this.rows, this.hash, combine, this.signal);
                if (this.signal.aborted) return;
                this.index = index;
                await this.persist();
            } catch {
                this.index = null;
                this.saveMessage = 'Sin guardado local. Vuelve a consultar.';
            } finally { this.busy = ''; }
        }
        this._render();
    }

    _choose(key, choice) {
        this.work.choose(key, choice);
    }

    persist() {
        return persistProgress(this);
    }

    _reset() {
        this.query = this.filter = this.dateFilter = '';
        this.preview = false;
        this.editor = null;
        this.confirmed = new Set();
        this.work = new RevisionesWorkspaceController(this);
        this.index = this.saveTicket = this.remoteDraft = this.cloudAction = this.resume = null;
        this.saveMessage = this.resumeMessage = this.cloudMessage = '';
        this.saveFailed = this.cloudError = false;
        this.included = false;
        this.choices.clear();
        this.imported.clear();
        this.page = 0;
        this.rows = [];
        this.rowByItem = null;
        this.compared = null;
        this.response = this.plan = this.local = this.signature = this.daily = null;
        this.message = this.error = '';
    }

    _markup() {
        return html`<div class="sa-connect">
            <div class="sc-split"><h3>${this.project.nombre || this.project.sa_project_id}</h3><span class="sc-badge sc-ok">Obra vinculada</span></div>
            <details class="rv-range" ${this.plan ? '' : 'open'} ${this.preview || this.editor || this.included || this.work.proposal ? 'hidden' : ''}>
            <summary ${this.plan ? '' : 'hidden'}>${formatDay(this.desde)} – ${formatDay(this.hasta)} · Cambiar fechas y diagnóstico</summary>
            <div class="sc-dates" ${(this.preview || this.editor) ? 'hidden' : ''}>
                <label>Desde<input type="date" data-rev-desde value="${this.desde}" ${disabled(this.busy)}></label>
                <label>Hasta<input type="date" data-rev-hasta value="${this.hasta}" ${disabled(this.busy)}></label>
                <button type="button" data-rev-fetch ${disabled(this.busy)}>Consultar días</button>
            </div>
            ${this.plan && !this.busy ? html`<button type="button" class="sc-text" data-measure-review ${disabled(this.measuring)}>Medir rendimiento · 10 s</button>
                <small data-review-report role="status">${this.measurement || 'Medición local, sin enviar datos.'}</small>` : ''}
            </details>
            ${this.plan && !this.busy && !this.preview && !this.editor && !this.included && !this.work.proposal ? html`<div class="sc-stack" data-hours-options>
                <div class="sc-switch" role="group" aria-label="Cómo importar las horas">
                    <button type="button" data-hours-mode="normal" aria-pressed="${String(this.combineExtras)}">Todas como normales</button>
                    <button type="button" data-hours-mode="split" aria-pressed="${String(!this.combineExtras)}">Separar extras</button>
                </div>
                <small>${this.combineExtras ? 'Las extras autorizadas se suman sin recargo. Ejemplo 8 h + 3 HE → 11 h normales.' :
                    'Se conserva el desglose de Revisiones y el recargo de las extras autorizadas.'}</small>
            </div>` : ''}
            ${!this.plan && !this.busy ? html`<div data-resume-area></div>` : ''}
            <div data-rev-feedback>
                ${this.resumeMessage && !this.busy ? html`<p class="sc-notice sc-warn">${this.resumeMessage}</p>` : ''}
                ${this.error ? html`<p role="alert" class="sc-notice sc-error">${this.error}</p>` : ''}
                ${this.message && !this.editor ? html`<p role="status" class="sc-notice sc-ok">${this.message}</p>` : ''}
                ${this.busy ? html`<div class="sc-busy" role="status"><i></i>${this.busy}</div>` : ''}
            </div>
            <div data-rev-results>${this.busy ? '' : resultView(this)}</div>
        </div>`;
    }

    _render(key, preserve = false) {
        if (this.signal.aborted) return;
        const root = this.modal.element;
        const body = root.querySelector('.modal-body');
        const top = body.scrollTop;
        const people = body.querySelector('[data-people]');
        const scroller = body.querySelector('.rv-scroll');
        const left = scroller?.scrollLeft || 0;
        const scrollTop = scroller?.scrollTop || 0;
        const active = document.activeElement;
        const match = preserve && body.contains(active) && active !== body && Object.keys(active.dataset).length
            ? JSON.stringify(active.dataset) : null;
        const impact = preserve && body.querySelector('[data-impact]')?.open;
        root.classList.toggle('rv-wide', this.work.view === 'positions' && !this.preview && !this.included);
        body.tabIndex = 0;
        body.innerHTML = String(this._markup());
        applyReviewColors(body);
        placeConnectionFooter(body);
        const list = body.querySelector('[data-people]');
        if (list && people) {
            list.scrollTop = people.scrollTop;
            list.scrollLeft = people.scrollLeft;
        }
        const table = body.querySelector('.rv-scroll');
        if (table && (key || preserve)) {
            table.scrollLeft = left;
            table.scrollTop = scrollTop;
        }
        if (impact) body.querySelector('[data-impact]')?.setAttribute('open','');
        body.scrollTop = key || preserve ? top : 0;
        const previous = match && [...body.querySelectorAll('button,input')].find(el => JSON.stringify(el.dataset) === match);
        if (previous && !previous.disabled) previous.focus({ preventScroll: true });
        else if (key) {
            const controls = [...body.querySelectorAll('[data-rev-choice], [data-rev-job], [data-cell]')]
                .filter(el => (el.dataset.revChoice || el.dataset.revJob || el.dataset.cell) === key);
            const target = controls.find(el => el.matches('[aria-pressed=true]')) || controls[0];
            target?.focus({ preventScroll: true });
        }
    }

    _remaining(days, excluded = this.imported) {
        return days.filter(d => !excluded.has(String(d.origenEmployeeId || d.saEmployeeId).trim() + '-' + d.fecha));
    }

    _plan() {
        this.plan = planRevisionesImport({
            ...this.local, combineExtras: this.combineExtras, cierres: this.response.cierres, decisions: this.choices,
            reviewProjectId: this.response.saProjectId,
            days: this._remaining(this.compared)
        });
        this.rows = queue(this.plan);
        this.rowByItem = new Map(this.rows.map(row => [row.item, row]));
        this.work.refresh();
    }

    async _fetch() {
        const { desde, hasta, signal } = this;
        if (!validDate(desde) || !validDate(hasta) || desde > hasta) throw new Error('Elige un intervalo de fechas válido.');
        const project = await requireConnection(this.client, this.origin, signal);
        if (project.sa_project_id !== this.project.sa_project_id) throw new Error('Cambió la conexión. Vuelve a abrir la obra.');
        this.assertCurrent();
        this.project = project;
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
        this.assertCurrent();
        try {
            await this.ensureRange(desde, hasta);
        } catch {
            throw new Error('No se pudo comprobar el historial de SA. Revisa la conexión y vuelve a consultar.');
        }
        this.assertCurrent();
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
            if (!this.plan && !this.signal.aborted) offerResume(this);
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
            this.compared = comparisonDays(local, response);
            this.signature = comparisonState(local, this.compared);
            this.daily = dailyComparison(local, this.compared);
            this._plan();
            await loadProgress(this);
            if (this.signal.aborted) return;
            this.assertCurrent();
            this.work.start();
        });
    }

    _handleApply() {
        if (this.busy || this.work.needsDate || !this.plan?.toApply.length) return;
        // Nunca ampliar la selección si se reabre un día durante la comprobación.
        const dates = new Set(this.confirmed);
        const expected = selectedPlan(this.plan, dates).toApply.map(item => item.key);
        if (!expected.length) return;
        return this._perform('Comprobando jornadas y cierres…', async () => {
            const remote = await this._fetch();
            const local = await this.readCurrent();
            if (this.signal.aborted) return;
            const compared = comparisonDays(local, remote);
            const remaining = this._remaining(compared);
            const changed = remote.huella !== this.response.huella || comparisonState(local, remaining) !== this.signature ||
                JSON.stringify(remote.cierres) !== JSON.stringify(this.response.cierres) ||
                JSON.stringify(remote.dias) !== JSON.stringify(this.response.dias);
            const warning = 'Las jornadas, los puestos o los cierres cambiaron. Consulta los días de nuevo.';
            if (changed) {
                if (!dates.size) throw new Error(warning);
                const current = dailyComparison(local, remaining);
                if ([...dates].some(d => !current.has(d) || current.get(d) !== this.daily.get(d))) throw new Error(warning);
            }
            this.local = local;
            this.response = remote;
            this.compared = compared;
            this._plan();
            this.assertCurrent();
            const picked = selectedPlan(this.plan, dates);
            if ([...dates].some(d => !this.confirmed.has(d)) || picked.toApply.length !== expected.length ||
                picked.toApply.some((item, i) => item.key !== expected[i])) throw new Error(warning);
            const pending = this.plan.conflicts.length;
            const more = pending || picked.toApply.length < this.plan.toApply.length;
            const excluded = new Set([...this.imported, ...picked.toApply.map(item => item.key)]);
            const pendingSignature = more ? comparisonState(local, this._remaining(compared, excluded)) : null;
            const result = await this.apply(picked);
            this.onApplied?.(result);
            if (this.signal.aborted) return;
            this.confirmed.clear();
            for (const item of picked.toApply) this.choices.delete(item.key);
            await this.persist();
            if (this.signal.aborted) return;
            const saveWarning = this.saveFailed ? this.saveMessage : '';
            if (more && !changed) {
                this.work = new RevisionesWorkspaceController(this);
                this.preview = false;
                this.query = this.filter = this.dateFilter = '';
                this.imported = excluded;
                this.page = 0;
                this.signature = pendingSignature;
                this._plan();
                if (dates.size) {
                    this.work.byDay = true;
                    this.work.view = 'days';
                }
            } else this._reset();
            this.resumeMessage = [saveWarning, changed ? 'Cambiaron otros datos del período. Consulta otra vez para revisarlos.' : ''].filter(Boolean).join(' ');
            this.message = 'Jornadas guardadas en SA · ' + result.appliedCount +
                (pending ? ' · Por decidir ' + pending : '');
            this.notify?.(this.message, 'success');
        });
    }
}

export default RevisionesImportModal;
