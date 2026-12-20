import { placeConnectionFooter } from './SaConnectionsView.js';
import { Modal } from '../../components/Modal.js';
import { html } from '../../utils/SafeHtml.js';
import { ensureAttendanceRange } from '../../services/PersistenceService.js';
import { saApiClient } from '../../services/SaApiClient.js';
import { requireConnection } from '../../services/SaLinkReview.js';
import {
    applyRevisionesImportPlan, comparisonState, planRevisionesImport, validDate
} from '../../features/attendance/RevisionesImportService.js';

const id = row => String(row.id);
const dayMs = 86400000;
const hours = record => record.hoursWorked + ' h' + (record.overtimeHours ? ' + ' + record.overtimeHours + ' h extra' : '');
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
            name(part.positionId) + ' · ' + hours({ ...part, hoursWorked: part.hours })).join(' / ') : name(record.selectedPosition)}</small>`;
}

function decisionRow(item, selected) {
    const remote = selected?.action === 'remote';
    const mini = item.day.puestosMini?.map(p => p.name || p.id).join(' / ');
    const localNote = item.existing?.notes;
    const split = item.day.positionHours?.map(p => p.positionId || p.position_id).filter(Boolean).join(' / ');
    return html`<div class="sc-day">
        <div class="sc-split"><strong>${employeeName(item)}</strong><small>${formatDay(item.date)}</small></div>
        <div class="sc-compare">
            <div><span class="sc-kicker">SA</span>${recordView(item.existing, item.jobs)}
                ${localNote ? html`<small>${localNote}</small>` : ''}</div>
            <div><span class="sc-kicker">Revisiones</span>${recordView(item.record, item.jobs)}
                ${item.day.nota ? html`<small>${item.day.nota}</small>` : ''}</div>
        </div>
        ${item.needsPosition ? html`<small>El reparto por puesto requiere confirmación.
            ${mini ? 'Mini indicó ' + mini + '.' : ''} ${split ? 'Puestos recibidos · ' + split : ''}
            ${!item.jobs.length ? 'Asigna un puesto válido en SA antes de importar.' : ''}</small>` : ''}
        <label>Decisión para esta jornada
            <select data-rev-choice="${item.key}" aria-label="Decisión para ${employeeName(item)} del ${item.date}">
                <option value="">Dejar pendiente</option>
                <option value="local" ${selected?.action === 'local' ? 'selected' : ''}>Conservar SA</option>
                ${item.needsPosition ? item.jobs.map(job => html`<option value="job:${job.id}"
                    ${remote && selected.positionId === id(job) ? 'selected' : ''}>Usar las horas revisadas en ${job.name}</option>`)
                    : html`<option value="remote" ${remote ? 'selected' : ''}>Usar Revisiones</option>`}
            </select>
        </label>
    </div>`;
}

function report(title, plan, group) {
    if (!plan[group].length) return '';
    return html`<details class="sc-fold" data-report="${group}">
        <summary>${title} · ${plan[group].length}</summary>
        <div class="sc-report"></div>
    </details>`;
}

// Las listas de una quincena grande se montan al desplegarlas y en grupos pequeños.
function showReport(node, plan, page = 0) {
    const group = node.dataset.report;
    const rows = plan?.[group];
    if (!Array.isArray(rows)) return;
    const start = page * 50, pages = Math.ceil(rows.length / 50);
    if (!Number.isInteger(page) || page < 0 || page >= pages) return;
    const panel = node.querySelector('.sc-report');
    panel.innerHTML = String(html`
        ${rows.slice(start, start + 50).map(item => html`<div>
            <small>${formatDay(item.date)} · ${employeeName(item)}</small>
            ${group === 'toApply' ? recordView(item.record, item.jobs) : ''}
        </div>`)}
        ${pages > 1 ? html`<div class="sc-split">
            <button type="button" data-report-page="${page - 1}" ${disabled(!page)}>Anterior</button>
            <small role="status">${page + 1} de ${pages}</small>
            <button type="button" data-report-page="${page + 1}" ${disabled(page + 1 === pages)}>Siguiente</button>
        </div>` : ''}
    `);
    panel.scrollTop = 0;
}

function resultView(s) {
    const plan = s.plan;
    const page = s.page;
    if (!plan) return '';
    const last = Math.max(0, Math.ceil(plan.review.length / 20) - 1);
    return html`<div class="sc-stack">
        <div class="sc-stats" role="status">
            <span><strong>${plan.toApply.length}</strong>Para importar</span>
            <span><strong>${plan.conflicts.length}</strong>Por decidir</span>
            <span><strong>${plan.unchanged.length}</strong>Sin cambios</span>
        </div>
        ${plan.review.length ? html`<h3>Revisar diferencias</h3>
            <p>Solo se aplicarán las jornadas nuevas sin conflictos y las que elijas. Las pendientes conservan sus datos en SA.</p>
            ${plan.review.slice(page * 20, page * 20 + 20).map(item => decisionRow(item, s.choices.get(item.key)))}
            ${last ? html`<div class="sc-split">
                <button type="button" data-page="${page - 1}" ${disabled(page === 0)}>Anterior</button>
                <small>${page + 1} de ${last + 1}</small><button type="button" data-page="${page + 1}" ${disabled(page === last)}>Siguiente</button>
            </div>` : ''}` : ''}
        ${!s.response.dias.length ? html`<p>Sin jornadas revisadas en este intervalo.</p>` : ''}
        ${report('Listas para importar', plan, 'toApply')}
        ${report('Ya coinciden', plan, 'unchanged')}
        ${report('Período cerrado', plan, 'blockedClosed')}
        ${report('Conservar SA', plan, 'kept')}
        ${report('Sin ficha en la obra activa', plan, 'unmatched')}
        ${plan.unmatched.length ? html`<p>Revisa las equivalencias en Conexiones → Actualizar obra → Personal.</p>` : ''}
        ${report('Sin aprobación o con horas inválidas', plan, 'skippedRejected')}
        <div class="sc-actions"><button type="button" class="sc-primary" data-rev-apply ${disabled(!plan.toApply.length)}>
            Importar ${plan.toApply.length} ${plan.toApply.length === 1 ? 'jornada' : 'jornadas'}
        </button></div>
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
        this.page = 0;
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
            if (!e.target.matches('[data-rev-desde], [data-rev-hasta]') || this.busy) return;
            const field = e.target.hasAttribute('data-rev-desde') ? 'desde' : 'hasta';
            this[field] = e.target.value;
            this._reset();
            el.querySelector('[data-rev-results]')?.replaceChildren();
            el.querySelector('.sc-actions')?.remove();
            el.querySelector('[data-rev-feedback]')?.replaceChildren();
        });
        el.addEventListener('change', e => {
            if (!e.target.matches('[data-rev-choice]') || this.busy) return;
            const value = e.target.value, key = e.target.dataset.revChoice;
            if (!value) this.choices.delete(key);
            else this.choices.set(key, { action: value === 'local' ? 'local' : 'remote',
                positionId: value.startsWith('job:') ? value.slice(4) : undefined });
            this._plan();
            this._render(key);
        });
        el.addEventListener('toggle', e => {
            if (e.target.matches('[data-report]') && e.target.open) showReport(e.target, this.plan);
        }, true);
        el.addEventListener('click', e => {
            const btn = e.target.closest('button');
            if (!btn || btn.disabled || this.busy) return;
            if (btn.hasAttribute('data-rev-fetch')) this._handleFetch();
            if (btn.hasAttribute('data-rev-apply')) this._handleApply();
            if (btn.hasAttribute('data-report-page')) showReport(btn.closest('[data-report]'), this.plan, Number(btn.dataset.reportPage));
            if (btn.hasAttribute('data-page')) { this.page = Number(btn.dataset.page); this._render(); }
        });
        return this;
    }

    close() { this.modal.close(); }

    _reset() {
        this.choices.clear();
        this.imported.clear();
        this.page = 0;
        this.response = this.plan = this.local = this.signature = null;
        this.message = this.error = '';
    }

    _markup() {
        return html`<div class="sa-connect">
            <div class="sc-split"><h3>${this.project.nombre || this.project.sa_project_id}</h3><span class="sc-badge sc-ok">Obra vinculada</span></div>
            <div class="sc-dates">
                <label>Desde<input type="date" data-rev-desde value="${this.desde}" ${disabled(this.busy)}></label>
                <label>Hasta<input type="date" data-rev-hasta value="${this.hasta}" ${disabled(this.busy)}></label>
                <button type="button" data-rev-fetch ${disabled(this.busy)}>Consultar días</button>
            </div>
            <div data-rev-feedback>
                ${this.error ? html`<p role="alert" class="sc-notice sc-error">${this.error}</p>` : ''}
                ${this.message ? html`<p role="status" class="sc-notice sc-ok">${this.message}</p>` : ''}
                ${this.busy ? html`<div class="sc-busy" role="status"><i></i>${this.busy}</div>` : ''}
            </div>
            <div data-rev-results>${this.busy ? '' : resultView(this)}</div>
        </div>`;
    }

    _render(key) {
        if (this.signal.aborted) return;
        const body = this.modal.element.querySelector('.modal-body');
        const top = body.scrollTop;
        body.innerHTML = String(this._markup());
        placeConnectionFooter(body);
        body.scrollTop = key ? top : 0;
        if (key) [...body.querySelectorAll('[data-rev-choice]')].find(el => el.dataset.revChoice === key)?.focus({ preventScroll: true });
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
