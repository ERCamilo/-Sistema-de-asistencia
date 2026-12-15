/**
 * ☁️ SaPublicationModal.js
 *
 * Modal para publicar un respaldo de SA hacia Supabase:
 * 1) Bloque operativo (`sa-publicacion-api`): personal (sin sueldos), calendario
 *    y cierres de periodo → alimenta Revisiones, Mini y NFC.
 * 2) Bloque financiero privado (`sa-api -> publish_finances`, solo admin):
 *    sueldos por día/hora y préstamos (capital + interés) → solo visible para
 *    propietario/admin y cada empleado en Mi Asistencia (Mini y revisores NO lo ven).
 */

import { Modal } from '../../components/Modal.js';
import { html } from '../../utils/SafeHtml.js';
import {
    buildSaPublicationPayload,
    buildSaFinancesPayload,
    saPublicationClient
} from '../../services/SaPublicationService.js';
import { saApiClient } from '../../services/SaApiClient.js';

export class SaPublicationModal {
    constructor({
        saProjectId,
        employees = [],
        positions = [],
        settings = {},
        dayHoursConfig = {},
        payrollClosures = [],
        scope = null,
        client = saPublicationClient,
        financesClient = saApiClient,
        notify = null
    } = {}) {
        this.origenSaId = saProjectId ? String(saProjectId).trim() : '';
        this.targetProjectId = this.origenSaId;
        this.employees = employees;
        this.positions = positions;
        this.settings = settings;
        this.dayHoursConfig = dayHoursConfig;
        this.payrollClosures = payrollClosures;
        this.scope = scope;
        this.client = client;
        this.financesClient = financesClient;
        this.notify = notify;

        this.includePersonal = true;
        this.includeCalendar = true;
        this.includeClosures = true;
        this.includeSalaries = true;
        this.includeLoans = true;
        this.publishing = false;
        this.errorMessage = '';
        this.result = null;
        this.financesResult = null;
        this.modal = null;
    }

    open() {
        this.modal = new Modal({
            title: 'Publicar respaldo en Supabase',
            subtitle: this.origenSaId ? `Obra origen SA: ${this.origenSaId}` : 'Sin obra activa',
            size: 'medium',
            content: this._buildMarkup()
        });
        this.modal.open();
        this._bindEvents();
        return this;
    }

    close() {
        this.modal?.close();
    }

    _previewOperational() {
        if (!this.targetProjectId) return null;
        if (!this.includePersonal && !this.includeCalendar && !this.includeClosures) return null;
        try {
            return buildSaPublicationPayload({
                saProjectId: this.targetProjectId,
                origenSaId: this.origenSaId || this.targetProjectId,
                employees: this.employees,
                positions: this.positions,
                settings: this.settings,
                dayHoursConfig: this.dayHoursConfig,
                payrollClosures: this.payrollClosures,
                scope: this.scope,
                includePersonal: this.includePersonal,
                includeCalendar: this.includeCalendar,
                includeClosures: this.includeClosures
            });
        } catch {
            return null;
        }
    }

    _previewFinances() {
        if (!this.targetProjectId) return null;
        if (!this.includeSalaries && !this.includeLoans) return null;
        try {
            return buildSaFinancesPayload({
                saProjectId: this.targetProjectId,
                origenSaId: this.origenSaId || this.targetProjectId,
                employees: this.employees,
                positions: this.positions,
                settings: this.settings,
                scope: this.scope,
                includeSalaries: this.includeSalaries,
                includeLoans: this.includeLoans
            });
        } catch {
            return null;
        }
    }

    _renderBody() {
        const body = this.modal?.element?.querySelector('.modal-body');
        if (!body) return;
        body.innerHTML = String(this._buildMarkup());
        this._bindEvents();
    }

    _buildMarkup() {
        const opPreview = this._previewOperational();
        const finPreview = this._previewFinances();
        const summary = opPreview?.summary || {
            employeeCount: 0,
            holidayCount: 0,
            dayHoursCount: 0,
            hasPeriod: false,
            closureCount: 0
        };
        const finSummary = finPreview?.summary || { salaryCount: 0, loanCount: 0 };
        const canPublish = Boolean((opPreview || finPreview) && !this.publishing);

        return html`
            <div class="sa-pub-root" style="display:flex;flex-direction:column;gap:14px;">
                <p style="margin:0;font-size:0.86rem;color:#94a3b8;line-height:1.5;">
                    Actualiza en Supabase el respaldo operativo (para <strong>Revisiones</strong>, <strong>Mini</strong> y <strong>NFC</strong>) y, opcionalmente, el espejo financiero privado.
                </p>

                <label style="display:flex;flex-direction:column;gap:4px;font-size:0.82rem;color:#cbd5e1;">
                    <span>Obra destino en Supabase</span>
                    <input type="text" data-pub-target value="${this.targetProjectId}" placeholder="Ej. PRJ-mtrwcg20-24o3"
                           ${this.publishing ? 'disabled' : ''}
                           style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                    <small style="color:#64748b;">Normalmente coincide con tu obra activa; cámbialo solo si tu obra local está vinculada a otro ID en Supabase.</small>
                </label>

                <div style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                    <div style="font-size:0.76rem;text-transform:uppercase;letter-spacing:0.04em;color:#64748b;">Operativo (Revisiones, Mini y NFC)</div>
                    <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.86rem;color:#e2e8f0;cursor:pointer;">
                        <span style="display:flex;align-items:center;gap:8px;">
                            <input type="checkbox" data-pub-personal ${this.includePersonal ? 'checked' : ''} ${this.publishing ? 'disabled' : ''}>
                            <span>Personal (sin sueldos)</span>
                        </span>
                        <strong style="color:#38bdf8;">${summary.employeeCount} emp.</strong>
                    </label>
                    <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.86rem;color:#e2e8f0;cursor:pointer;">
                        <span style="display:flex;align-items:center;gap:8px;">
                            <input type="checkbox" data-pub-calendar ${this.includeCalendar ? 'checked' : ''} ${this.publishing ? 'disabled' : ''}>
                            <span>Calendario y jornadas</span>
                        </span>
                        <strong style="color:#38bdf8;">${summary.holidayCount} feriados · ${summary.dayHoursCount} exc.</strong>
                    </label>
                    <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.86rem;color:#e2e8f0;cursor:pointer;">
                        <span style="display:flex;align-items:center;gap:8px;">
                            <input type="checkbox" data-pub-closures ${this.includeClosures ? 'checked' : ''} ${this.publishing ? 'disabled' : ''}>
                            <span>Cierres de periodo</span>
                        </span>
                        <strong style="color:#38bdf8;">${summary.closureCount} cierres</strong>
                    </label>
                </div>

                <div style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
                    <div style="font-size:0.76rem;text-transform:uppercase;letter-spacing:0.04em;color:#fbbf24;">Financiero privado (solo admin y Mi Asistencia · Mini no lo ve)</div>
                    <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.86rem;color:#e2e8f0;cursor:pointer;">
                        <span style="display:flex;align-items:center;gap:8px;">
                            <input type="checkbox" data-pub-salaries ${this.includeSalaries ? 'checked' : ''} ${this.publishing ? 'disabled' : ''}>
                            <span>Sueldos (por día y por hora)</span>
                        </span>
                        <strong style="color:#fbbf24;">${finSummary.salaryCount} emp.</strong>
                    </label>
                    <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.86rem;color:#e2e8f0;cursor:pointer;">
                        <span style="display:flex;align-items:center;gap:8px;">
                            <input type="checkbox" data-pub-loans ${this.includeLoans ? 'checked' : ''} ${this.publishing ? 'disabled' : ''}>
                            <span>Préstamos (capital + interés)</span>
                        </span>
                        <strong style="color:#fbbf24;">${finSummary.loanCount} prést.</strong>
                    </label>
                </div>

                ${this.errorMessage ? html`
                    <p role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#fca5a5;font-size:0.86rem;">
                        ${this.errorMessage}
                    </p>
                ` : ''}

                ${(this.result || this.financesResult) ? html`
                    <div role="status" style="padding:10px 12px;border-radius:8px;background:rgba(74,222,128,0.12);color:#86efac;font-size:0.86rem;">
                        Respaldo publicado correctamente en Supabase.
                        ${this.result?.personal ? html` Personal: ${this.result.personal.insertados ?? 0} nuevos, ${this.result.personal.actualizados ?? 0} actualizados.` : ''}
                        ${this.financesResult ? html` Finanzas privadas: ${this.financesResult.sueldos ?? 0} sueldos, ${this.financesResult.prestamos ?? 0} préstamos.` : ''}
                    </div>
                ` : ''}

                <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:8px;border-top:1px solid #1e293b;">
                    <button type="button" class="btn-secondary" data-pub-close style="padding:8px 14px;border-radius:8px;">
                        Cerrar
                    </button>
                    <button type="button" class="btn-primary" data-pub-submit ${canPublish ? '' : 'disabled'}
                            style="padding:8px 14px;border-radius:8px;">
                        ${this.publishing ? 'Publicando...' : 'Publicar ahora'}
                    </button>
                </div>
            </div>
        `;
    }

    _bindEvents() {
        const root = this.modal?.element?.querySelector('.sa-pub-root');
        if (!root) return;

        root.querySelector('[data-pub-target]')?.addEventListener('input', (e) => {
            this.targetProjectId = e.target.value.trim();
        });
        root.querySelector('[data-pub-personal]')?.addEventListener('change', (e) => {
            this.includePersonal = Boolean(e.target.checked);
            this._renderBody();
        });
        root.querySelector('[data-pub-calendar]')?.addEventListener('change', (e) => {
            this.includeCalendar = Boolean(e.target.checked);
            this._renderBody();
        });
        root.querySelector('[data-pub-closures]')?.addEventListener('change', (e) => {
            this.includeClosures = Boolean(e.target.checked);
            this._renderBody();
        });
        root.querySelector('[data-pub-salaries]')?.addEventListener('change', (e) => {
            this.includeSalaries = Boolean(e.target.checked);
            this._renderBody();
        });
        root.querySelector('[data-pub-loans]')?.addEventListener('change', (e) => {
            this.includeLoans = Boolean(e.target.checked);
            this._renderBody();
        });
        root.querySelector('[data-pub-submit]')?.addEventListener('click', () => {
            this.handlePublish();
        });
        root.querySelector('[data-pub-close]')?.addEventListener('click', () => {
            this.close();
        });
    }

    async handlePublish() {
        if (this.publishing) return;
        const exportedAt = new Date().toISOString();
        let opBuilt = null;
        let finBuilt = null;

        try {
            if (this.includePersonal || this.includeCalendar || this.includeClosures) {
                opBuilt = buildSaPublicationPayload({
                    saProjectId: this.targetProjectId,
                    origenSaId: this.origenSaId || this.targetProjectId,
                    employees: this.employees,
                    positions: this.positions,
                    settings: this.settings,
                    dayHoursConfig: this.dayHoursConfig,
                    payrollClosures: this.payrollClosures,
                    scope: this.scope,
                    exportedAt,
                    includePersonal: this.includePersonal,
                    includeCalendar: this.includeCalendar,
                    includeClosures: this.includeClosures
                });
            }
            if (this.includeSalaries || this.includeLoans) {
                finBuilt = buildSaFinancesPayload({
                    saProjectId: this.targetProjectId,
                    origenSaId: this.origenSaId || this.targetProjectId,
                    employees: this.employees,
                    positions: this.positions,
                    settings: this.settings,
                    scope: this.scope,
                    exportedAt,
                    includeSalaries: this.includeSalaries,
                    includeLoans: this.includeLoans
                });
            }
            if (!opBuilt && !finBuilt) {
                throw new Error('Selecciona al menos un bloque para publicar.');
            }
        } catch (error) {
            this.errorMessage = error?.message || 'No hay datos válidos para publicar.';
            this._renderBody();
            return;
        }

        this.publishing = true;
        this.errorMessage = '';
        this.result = null;
        this.financesResult = null;
        this._renderBody();

        try {
            if (opBuilt) {
                this.result = (await this.client.publish(opBuilt.payload)) || { ok: true };
            }
            if (finBuilt) {
                this.financesResult = (await this.financesClient.publishFinances(finBuilt.payload)) || { ok: true };
            }
            if (typeof this.notify === 'function') {
                this.notify('Respaldo publicado en Supabase correctamente.', 'success');
            }
        } catch (error) {
            this.errorMessage = error?.message || 'No se pudo publicar el respaldo en Supabase.';
        } finally {
            this.publishing = false;
            this._renderBody();
        }
    }
}

export default SaPublicationModal;
