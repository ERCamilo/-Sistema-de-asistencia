/**
 * 👥 MiniOperatorsModal.js
 *
 * Modal para listar, dar de alta, revocar y reactivar operadores de Mini
 * (`asistencia.mini_operators`) en la obra activa mediante `sa-api`.
 *
 * - Listar operadores requiere nivel `revision` (editor o admin).
 * - Dar de alta / revocar requiere nivel `admin` (propietario/administrador).
 */

import { Modal } from '../../components/Modal.js';
import { html, safeJoin } from '../../utils/SafeHtml.js';
import { saApiClient } from '../../services/SaApiClient.js';

export class MiniOperatorsModal {
    constructor({
        saProjectId,
        currentUserUid = null,
        currentUserName = null,
        client = saApiClient,
        notify = null
    } = {}) {
        this.saProjectId = saProjectId;
        this.currentUserUid = currentUserUid ? String(currentUserUid).trim() : null;
        this.currentUserName = currentUserName ? String(currentUserName).trim() : null;
        this.client = client;
        this.notify = notify;

        this.operators = [];
        this.loading = false;
        this.saving = false;
        this.errorMessage = '';
        this.draftUid = '';
        this.draftNombre = '';
        this.modal = null;
    }

    open() {
        this.modal = new Modal({
            title: 'Encargados de Mini',
            subtitle: this.saProjectId ? `Obra: ${this.saProjectId}` : 'Sin obra activa',
            size: 'large',
            content: this._buildMarkup()
        });
        this.modal.open();
        this._bindEvents();
        if (this.saProjectId) {
            this.loadOperators();
        }
        return this;
    }

    close() {
        this.modal?.close();
    }

    _renderBody() {
        const body = this.modal?.element?.querySelector('.modal-body');
        if (!body) return;
        body.innerHTML = String(this._buildMarkup());
        this._bindEvents();
    }

    _buildMarkup() {
        const disabled = !this.saProjectId || this.loading || this.saving;
        const rows = this.operators.map(op => html`
            <tr style="border-top:1px solid #1e293b;">
                <td style="padding:8px;">
                    <div style="font-weight:600;color:#f8fafc;">${op.nombre || 'Sin nombre'}</div>
                    <code style="font-size:0.78rem;color:#94a3b8;">${op.firebaseUid}</code>
                </td>
                <td style="padding:8px;white-space:nowrap;">
                    <span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:600;${op.activo ? 'background:rgba(74,222,128,0.14);color:#4ade80;' : 'background:rgba(248,113,113,0.14);color:#f87171;'}">
                        ${op.activo ? 'Activo' : 'Revocado'}
                    </span>
                </td>
                <td style="padding:8px;text-align:right;white-space:nowrap;">
                    <button type="button"
                            class="btn-secondary"
                            data-mini-op-toggle="${op.firebaseUid}"
                            data-mini-op-next="${op.activo ? 'false' : 'true'}"
                            ${disabled ? 'disabled' : ''}
                            style="padding:5px 10px;border-radius:6px;font-size:0.8rem;">
                        ${op.activo ? 'Revocar' : 'Reactivar'}
                    </button>
                </td>
            </tr>
        `);

        return html`
            <div class="mini-ops-root" style="display:flex;flex-direction:column;gap:14px;">
                <p style="margin:0;font-size:0.86rem;color:#94a3b8;line-height:1.5;">
                    Los usuarios dados de alta aquí pueden descargar el personal de esta obra y enviar asistencias desde <strong>Mini</strong> con su sesión de Firebase.
                </p>

                ${!this.saProjectId ? html`
                    <p style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(245,158,11,0.12);color:#fbbf24;font-size:0.88rem;">
                        Selecciona una obra activa para gestionar los encargados de Mini.
                    </p>
                ` : ''}

                ${this.errorMessage ? html`
                    <p role="alert" style="margin:0;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#fca5a5;font-size:0.88rem;">
                        ${this.errorMessage}
                    </p>
                ` : ''}

                <form data-mini-op-form style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:end;">
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:0.82rem;color:#cbd5e1;">
                        <span>UID de Firebase</span>
                        <input type="text" data-mini-op-uid value="${this.draftUid}" placeholder="Ej. 8kL2xP..."
                               ${disabled ? 'disabled' : ''}
                               style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                    </label>
                    <label style="display:flex;flex-direction:column;gap:4px;font-size:0.82rem;color:#cbd5e1;">
                        <span>Nombre (opcional)</span>
                        <input type="text" data-mini-op-name value="${this.draftNombre}" placeholder="Ej. Capataz Zona Norte"
                               ${disabled ? 'disabled' : ''}
                               style="padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#f8fafc;">
                    </label>
                    <button type="submit" class="btn-primary" data-mini-op-add ${disabled ? 'disabled' : ''}
                            style="padding:8px 14px;border-radius:8px;white-space:nowrap;">
                        ${this.saving ? 'Guardando...' : 'Dar de alta'}
                    </button>
                </form>

                ${this.currentUserUid ? html`
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:8px;background:#0f172a;border:1px solid #1e293b;font-size:0.8rem;color:#94a3b8;">
                        <span>Tu UID actual: <code style="color:#cbd5e1;">${this.currentUserUid}</code></span>
                        <button type="button" class="btn-secondary" data-mini-op-use-self ${disabled ? 'disabled' : ''}
                                style="padding:4px 10px;border-radius:6px;font-size:0.78rem;">
                            Usar mi cuenta
                        </button>
                    </div>
                ` : ''}

                <div style="max-height:260px;overflow:auto;border:1px solid #1e293b;border-radius:8px;">
                    ${this.loading ? html`
                        <p style="margin:0;padding:14px;color:#94a3b8;font-size:0.86rem;">Cargando encargados...</p>
                    ` : (this.operators.length > 0 ? html`
                        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;color:#e2e8f0;">
                            <thead style="background:#0f172a;color:#94a3b8;text-align:left;">
                                <tr>
                                    <th style="padding:8px;">Encargado</th>
                                    <th style="padding:8px;">Estado</th>
                                    <th style="padding:8px;text-align:right;">Acción</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${safeJoin(rows)}
                            </tbody>
                        </table>
                    ` : html`
                        <p style="margin:0;padding:14px;color:#94a3b8;font-size:0.86rem;">
                            Aún no hay encargados de Mini dados de alta en esta obra.
                        </p>
                    `)}
                </div>

                <div style="display:flex;justify-content:space-between;align-items:center;padding-top:8px;border-top:1px solid #1e293b;">
                    <button type="button" class="btn-secondary" data-mini-op-refresh ${disabled ? 'disabled' : ''}
                            style="padding:7px 12px;border-radius:8px;font-size:0.82rem;">
                        Actualizar lista
                    </button>
                    <button type="button" class="btn-secondary" data-mini-op-close
                            style="padding:8px 14px;border-radius:8px;">
                        Cerrar
                    </button>
                </div>
            </div>
        `;
    }

    _bindEvents() {
        const root = this.modal?.element?.querySelector('.mini-ops-root');
        if (!root) return;

        root.querySelector('[data-mini-op-uid]')?.addEventListener('input', (e) => {
            this.draftUid = e.target.value;
        });
        root.querySelector('[data-mini-op-name]')?.addEventListener('input', (e) => {
            this.draftNombre = e.target.value;
        });
        root.querySelector('[data-mini-op-use-self]')?.addEventListener('click', () => {
            if (!this.currentUserUid) return;
            this.draftUid = this.currentUserUid;
            if (!this.draftNombre && this.currentUserName) this.draftNombre = this.currentUserName;
            this._renderBody();
        });
        root.querySelector('[data-mini-op-form]')?.addEventListener('submit', (e) => {
            e.preventDefault();
            this.handleAdd();
        });
        root.querySelectorAll('[data-mini-op-toggle]').forEach(btn => {
            btn.addEventListener('click', () => {
                const uid = btn.getAttribute('data-mini-op-toggle');
                const nextActive = btn.getAttribute('data-mini-op-next') === 'true';
                this.handleToggle(uid, nextActive);
            });
        });
        root.querySelector('[data-mini-op-refresh]')?.addEventListener('click', () => {
            this.loadOperators();
        });
        root.querySelector('[data-mini-op-close]')?.addEventListener('click', () => {
            this.close();
        });
    }

    async loadOperators() {
        if (!this.saProjectId || this.loading) return;
        this.loading = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            const list = await this.client.listMiniOperators({ saProjectId: this.saProjectId });
            this.operators = Array.isArray(list) ? list : [];
        } catch (error) {
            this.errorMessage = error?.message || 'No se pudo cargar la lista de encargados de Mini.';
        } finally {
            this.loading = false;
            this._renderBody();
        }
    }

    async handleAdd() {
        const operatorUid = String(this.draftUid || '').trim();
        const nombre = String(this.draftNombre || '').trim() || null;
        if (!this.saProjectId || this.saving) return;
        if (!operatorUid) {
            this.errorMessage = 'Ingresa el UID de Firebase del encargado.';
            this._renderBody();
            return;
        }
        this.saving = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            await this.client.manageMiniOperator({
                saProjectId: this.saProjectId,
                operatorUid,
                nombre,
                activo: true
            });
            this.draftUid = '';
            this.draftNombre = '';
            if (typeof this.notify === 'function') {
                this.notify('Encargado de Mini dado de alta.', 'success');
            }
            this.saving = false;
            await this.loadOperators();
        } catch (error) {
            this.saving = false;
            this.errorMessage = error?.message || 'No se pudo dar de alta al encargado.';
            this._renderBody();
        }
    }

    async handleToggle(operatorUid, activo) {
        if (!this.saProjectId || !operatorUid || this.saving) return;
        this.saving = true;
        this.errorMessage = '';
        this._renderBody();

        try {
            await this.client.manageMiniOperator({
                saProjectId: this.saProjectId,
                operatorUid,
                activo
            });
            if (typeof this.notify === 'function') {
                this.notify(activo ? 'Encargado reactivado.' : 'Acceso de encargado revocado.', 'success');
            }
            this.saving = false;
            await this.loadOperators();
        } catch (error) {
            this.saving = false;
            this.errorMessage = error?.message || 'No se pudo actualizar el acceso del encargado.';
            this._renderBody();
        }
    }
}

export default MiniOperatorsModal;
