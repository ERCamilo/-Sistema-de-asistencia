/**
 * ☁️ SaPublicationModal.js
 *
 * Modal para publicar un respaldo de SA (personal sin sueldos, calendario y
 * cierres de periodo) hacia Supabase vía `sa-publicacion-api`.
 *
 * Ese mismo respaldo alimenta automáticamente a Revisiones, Mini y NFC.
 */

import { Modal } from '../../components/Modal.js';
import { html } from '../../utils/SafeHtml.js';
import { buildSaPublicationPayload, saPublicationClient } from '../../services/SaPublicationService.js';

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
        this.notify = notify;

        this.includePersonal = true;
        this.includeCalendar = true;
        this.includeClosures = true;
        this.publishing = false;
        this.errorMessage = '';
        this.result = null;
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

    _preview() {
        if (!this.targetProjectId) return null;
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

    _renderBody() {
        const body = this.modal?.element?.querySelector('.modal-body');
        if (!body) return;
        body.innerHTML = String(this._buildMarkup());
        this._bindEvents();
    }

    _buildMarkup() {
        const preview = this._preview();
        const summary = preview?.summary || {
            employeeCount: 0,
            holidayCount: 0,
            dayHoursCount: 0,
            hasPeriod: false,
            closureCount: 0
        };
        const canPublish = Boolean(preview && !this.publishing);

        return html`
            <div class="sa-pub-root" style="display:flex;flex-direction:column;gap:14px;">
                <p style="margin:0;font-size:0.86rem;color:#94a3b8;line-height:1.5;">
                    Actualiza en Supabase el personal (sin sueldos), el calendario y los cierres de periodo de esta obra. Este respaldo alimenta automáticamente a <strong>Revisiones</strong>, <strong>Mini</strong> y <strong>NFC</strong>.
                </p>

                <label style="display:flex;flex-direction:column;gap:4px;font-size:0.82rem;color:#cbd5e1;">
                    <span>Obra destino en Supabase</span>
                    <input type="text" data-pub-target value="${this.targetProjectId}" placeholder="Ej. PRJ-mtrwcg20-24o3"
                           ${this.publishing ? 'disabled' : ''}
                           style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                    <small style="color:#64748b;">Normalmente coincide con tu obra activa; cámbialo solo si tu obra local está vinculada a otro ID en Supabase.</small>
                </label>

                <div style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;">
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

                ${this.errorMessage ? html`
                    <p role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#fca5a5;font-size:0.86rem;">
                        ${this.errorMessage}
                    </p>
                ` : ''}

                ${this.result ? html`
                    <div role="status" style="padding:10px 12px;border-radius:8px;background:rgba(74,222,128,0.12);color:#86efac;font-size:0.86rem;">
                        Respaldo publicado correctamente en Supabase.
                        ${this.result.personal ? html` Personal: ${this.result.personal.insertados ?? 0} nuevos, ${this.result.personal.actualizados ?? 0} actualizados.` : ''}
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
        root.querySelector('[data-pub-submit]')?.addEventListener('click', () => {
            this.handlePublish();
        });
        root.querySelector('[data-pub-close]')?.addEventListener('click', () => {
            this.close();
        });
    }

    async handlePublish() {
        if (this.publishing) return;
        let built;
        try {
            built = buildSaPublicationPayload({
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
        } catch (error) {
            this.errorMessage = error?.message || 'No hay datos válidos para publicar.';
            this._renderBody();
            return;
        }

        this.publishing = true;
        this.errorMessage = '';
        this.result = null;
        this._renderBody();

        try {
            const data = await this.client.publish(built.payload);
            this.result = data || { ok: true };
            if (typeof this.notify === 'function') {
                this.notify('Respaldo publicado en Supabase (Revisiones y Mini actualizados).', 'success');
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
