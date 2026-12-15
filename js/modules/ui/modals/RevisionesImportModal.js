/**
 * 📥 RevisionesImportModal.js
 *
 * Modal para consultar e importar asistencias confirmadas desde Revisiones
 * (`sa-api` -> `pull_confirmed_days`) hacia SA con vista previa obligatoria,
 * protección de periodos cerrados y control explícito sobre conflictos locales.
 */

import { Modal } from '../../components/Modal.js';
import { html, safeJoin } from '../../utils/SafeHtml.js';
import { saApiClient } from '../../services/SaApiClient.js';
import { planRevisionesImport, applyRevisionesImportPlan } from '../../features/attendance/RevisionesImportService.js';

function defaultRangeFor(selectedDateKey) {
    const end = /^\d{4}-\d{2}-\d{2}$/.test(String(selectedDateKey || ''))
        ? selectedDateKey
        : new Date().toISOString().slice(0, 10);
    const endDate = new Date(`${end}T00:00:00Z`);
    const startDate = new Date(endDate.getTime() - 6 * 86400000);
    const start = startDate.toISOString().slice(0, 10);
    return { desde: start, hasta: end };
}

function describeRecordHours(record) {
    if (!record || record.present !== true) return 'Ausente (0h)';
    const ot = Number(record.overtimeHours || 0);
    return ot > 0 ? `${record.hoursWorked}h + ${ot}h extra` : `${record.hoursWorked}h`;
}

function readStoredSupabaseBinding(origenSaId) {
    if (!origenSaId || typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(`sa_supabase_binding_v1:${origenSaId}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed.targetProjectId === 'string' && parsed.targetProjectId.trim()
            ? parsed
            : null;
    } catch {
        return null;
    }
}

export class RevisionesImportModal {
    constructor({
        saProjectId,
        selectedDate,
        employees = [],
        positions = [],
        attendance = {},
        localClosures = [],
        client = saApiClient,
        onApplied = null,
        notify = null
    } = {}) {
        const range = defaultRangeFor(selectedDate);
        this.origenSaId = saProjectId ? String(saProjectId).trim() : '';
        const binding = readStoredSupabaseBinding(this.origenSaId);
        this.saProjectId = binding?.targetProjectId || this.origenSaId;
        this.projectDisplayName = binding?.nombre || this.saProjectId;
        this.desde = range.desde;
        this.hasta = range.hasta;
        this.employees = employees;
        this.positions = positions;
        this.attendance = attendance;
        this.localClosures = localClosures;
        this.client = client;
        this.onApplied = onApplied;
        this.notify = notify;

        this.loading = false;
        this.applying = false;
        this.errorMessage = '';
        this.overwriteExisting = false;
        this.pullResult = null;
        this.plan = null;
        this.modal = null;
    }

    open() {
        this.modal = new Modal({
            title: 'Importar desde Revisiones',
            subtitle: this.projectDisplayName ? `Obra: ${this.projectDisplayName}` : 'Sin obra activa',
            size: 'large',
            content: this._buildMarkup()
        });
        this.modal.open();
        this._bindEvents();
        return this;
    }

    close() {
        this.modal?.close();
    }

    _recomputePlan() {
        if (!this.pullResult) {
            this.plan = null;
            return;
        }
        this.plan = planRevisionesImport({
            days: this.pullResult.dias || [],
            cierres: this.pullResult.cierres || [],
            localClosures: this.localClosures,
            employees: this.employees,
            positions: this.positions,
            attendance: this.attendance,
            overwriteExisting: this.overwriteExisting
        });
    }

    _renderBody() {
        const body = this.modal?.element?.querySelector('.modal-body');
        if (!body) return;
        body.innerHTML = String(this._buildMarkup());
        this._bindEvents();
    }

    _buildMarkup() {
        const plan = this.plan;
        const canFetch = Boolean(this.saProjectId) && !this.loading && !this.applying;
        const canApply = Boolean(plan && plan.toApply.length > 0 && !this.loading && !this.applying);

        return html`
            <div class="rev-import-root" style="display:flex;flex-direction:column;gap:14px;">
                <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;">
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:0.85rem;color:#cbd5e1;">
                        <span>Desde</span>
                        <input type="date" data-rev-desde value="${this.desde}"
                               style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                    </label>
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:0.85rem;color:#cbd5e1;">
                        <span>Hasta</span>
                        <input type="date" data-rev-hasta value="${this.hasta}"
                               style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                    </label>
                    <button type="button" class="btn-primary" data-rev-fetch ${canFetch ? '' : 'disabled'}
                            style="padding:8px 14px;border-radius:8px;">
                        ${this.loading ? 'Consultando...' : 'Consultar Revisiones'}
                    </button>
                </div>

                ${!this.saProjectId ? html`
                    <p style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(245,158,11,0.12);color:#fbbf24;font-size:0.88rem;">
                        Selecciona una obra activa para consultar asistencias confirmadas.
                    </p>
                ` : ''}

                ${this.errorMessage ? html`
                    <p role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#fca5a5;font-size:0.88rem;">
                        ${this.errorMessage}
                    </p>
                ` : ''}

                ${plan ? this._buildSummaryMarkup(plan) : html`
                    <p style="margin:0;color:#94a3b8;font-size:0.88rem;">
                        Elige el rango de fechas y pulsa <strong>Consultar Revisiones</strong> para previsualizar los días confirmados antes de aplicarlos a SA.
                    </p>
                `}

                <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:8px;border-top:1px solid #1e293b;">
                    <button type="button" class="btn-secondary" data-rev-close style="padding:8px 14px;border-radius:8px;">
                        Cerrar
                    </button>
                    <button type="button" class="btn-primary" data-rev-apply ${canApply ? '' : 'disabled'}
                            style="padding:8px 14px;border-radius:8px;">
                        ${this.applying ? 'Aplicando...' : `Aplicar a SA (${plan ? plan.toApply.length : 0})`}
                    </button>
                </div>
            </div>
        `;
    }

    _buildSummaryMarkup(plan) {
        const previewRows = plan.toApply.slice(0, 15).map(item => html`
            <tr style="border-top:1px solid #1e293b;">
                <td style="padding:6px 8px;white-space:nowrap;">${item.date}</td>
                <td style="padding:6px 8px;">#${String(item.employee.number || '')} ${item.employee.name}</td>
                <td style="padding:6px 8px;white-space:nowrap;">${describeRecordHours(item.record)}</td>
                <td style="padding:6px 8px;color:#94a3b8;">${item.day.estado}</td>
            </tr>
        `);

        const totalConflicts = this.overwriteExisting
            ? plan.toApply.filter(item => item.existing && item.existing.present === true).length
            : plan.conflicts.length;

        return html`
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;">
                <div style="padding:10px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                    <div style="font-size:0.75rem;color:#94a3b8;">Listos para aplicar</div>
                    <div style="font-size:1.25rem;font-weight:700;color:#4ade80;">${plan.toApply.length}</div>
                </div>
                <div style="padding:10px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                    <div style="font-size:0.75rem;color:#94a3b8;">Sin cambios</div>
                    <div style="font-size:1.25rem;font-weight:700;color:#cbd5e1;">${plan.unchanged.length}</div>
                </div>
                <div style="padding:10px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                    <div style="font-size:0.75rem;color:#94a3b8;">Conflictos locales</div>
                    <div style="font-size:1.25rem;font-weight:700;color:#fbbf24;">${plan.conflicts.length}</div>
                </div>
                <div style="padding:10px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                    <div style="font-size:0.75rem;color:#94a3b8;">Periodo cerrado</div>
                    <div style="font-size:1.25rem;font-weight:700;color:#f87171;">${plan.blockedClosed.length}</div>
                </div>
            </div>

            ${totalConflicts > 0 ? html`
                <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;color:#fbbf24;cursor:pointer;">
                    <input type="checkbox" data-rev-overwrite ${this.overwriteExisting ? 'checked' : ''}>
                    <span>Sobrescribir días ya registrados en SA (${totalConflicts})</span>
                </label>
            ` : ''}

            ${plan.unmatched.length > 0 ? html`
                <p style="margin:0;font-size:0.84rem;color:#fbbf24;">
                    ${plan.unmatched.length} registro(s) omitidos porque el empleado no existe en el catálogo actual de esta obra.
                </p>
            ` : ''}

            ${plan.toApply.length > 0 ? html`
                <div style="max-height:240px;overflow:auto;border:1px solid #1e293b;border-radius:8px;">
                    <table style="width:100%;border-collapse:collapse;font-size:0.84rem;color:#e2e8f0;">
                        <thead style="background:#0f172a;color:#94a3b8;text-align:left;">
                            <tr>
                                <th style="padding:6px 8px;">Fecha</th>
                                <th style="padding:6px 8px;">Empleado</th>
                                <th style="padding:6px 8px;">Asistencia</th>
                                <th style="padding:6px 8px;">Estado</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${safeJoin(previewRows)}
                        </tbody>
                    </table>
                    ${plan.toApply.length > 15 ? html`
                        <div style="padding:6px 8px;font-size:0.8rem;color:#94a3b8;border-top:1px solid #1e293b;">
                            Mostrando 15 de ${plan.toApply.length} registros listos para aplicar.
                        </div>
                    ` : ''}
                </div>
            ` : html`
                <p style="margin:0;color:#94a3b8;font-size:0.88rem;">
                    No hay cambios pendientes por aplicar para este rango.
                </p>
            `}
        `;
    }

    _bindEvents() {
        const root = this.modal?.element?.querySelector('.rev-import-root');
        if (!root) return;

        root.querySelector('[data-rev-desde]')?.addEventListener('change', (e) => {
            this.desde = e.target.value;
        });
        root.querySelector('[data-rev-hasta]')?.addEventListener('change', (e) => {
            this.hasta = e.target.value;
        });
        root.querySelector('[data-rev-fetch]')?.addEventListener('click', () => {
            this._handleFetch();
        });
        root.querySelector('[data-rev-overwrite]')?.addEventListener('change', (e) => {
            this.overwriteExisting = Boolean(e.target.checked);
            this._recomputePlan();
            this._renderBody();
        });
        root.querySelector('[data-rev-apply]')?.addEventListener('click', () => {
            this._handleApply();
        });
        root.querySelector('[data-rev-close]')?.addEventListener('click', () => {
            this.close();
        });
    }

    async _handleFetch() {
        if (!this.saProjectId || this.loading) return;
        if (!this.desde || !this.hasta || this.desde > this.hasta) {
            this.errorMessage = 'El rango de fechas no es válido (Desde debe ser anterior o igual a Hasta).';
            this._renderBody();
            return;
        }
        this.loading = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            this.pullResult = await this.client.pullConfirmedDays({
                saProjectId: this.saProjectId,
                ...(this.origenSaId && this.origenSaId !== this.saProjectId ? { origenSaId: this.origenSaId } : {}),
                desde: this.desde,
                hasta: this.hasta
            });
            this._recomputePlan();
        } catch (error) {
            this.pullResult = null;
            this.plan = null;
            this.errorMessage = error?.message || 'No se pudieron consultar las asistencias confirmadas.';
        } finally {
            this.loading = false;
            this._renderBody();
        }
    }

    async _handleApply() {
        if (!this.plan || this.plan.toApply.length === 0 || this.applying) return;
        this.applying = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            const result = await applyRevisionesImportPlan(this.plan);
            this.close();
            if (typeof this.onApplied === 'function') {
                await this.onApplied(result);
            }
            if (typeof this.notify === 'function') {
                this.notify(`Se importaron ${result.appliedCount} asistencia(s) confirmadas desde Revisiones.`, 'success');
            }
        } catch (error) {
            this.applying = false;
            this.errorMessage = error?.message || 'No se pudieron guardar las asistencias importadas.';
            this._renderBody();
        }
    }
}

export default RevisionesImportModal;
